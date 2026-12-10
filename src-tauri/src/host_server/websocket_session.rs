//! Session handshake and WebSocket/P2P runtime transport.
use super::*;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};

const MAX_WS_MESSAGE_BYTES: usize = 16 * 1024 * 1024;

pub(super) async fn websocket_upgrade(
    State(state): State<Arc<HostState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: axum::http::HeaderMap,
    websocket: WebSocketUpgrade,
) -> Response {
    if state.lifecycle.stopping() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !websocket_origin_allowed(peer.ip(), &headers, &state.allowed_origins) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // A remote UI can reach this loopback listener from the same machine.
    // Its Origin must not grant the desktop role merely because peer_ip is loopback.
    let require_remote_auth = headers
        .get(axum::http::header::ORIGIN)
        .and_then(|origin| origin.to_str().ok())
        .is_some_and(|origin| origin != state.allowed_origin.as_str());
    let lease = state.lifecycle.lease();
    websocket
        .max_message_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            let _lease = lease;
            handle_websocket(socket, state, peer.ip(), require_remote_auth).await;
        })
}

/// WebSocket upgrade for the public tunnel gateway. Tunneled connections
/// arrive from the loopback address, so the normal loopback exemption would
/// let unauthenticated clients in; here a remote device token is always
/// required.
pub(super) async fn websocket_upgrade_public(
    State(state): State<Arc<HostState>>,
    headers: axum::http::HeaderMap,
    websocket: WebSocketUpgrade,
) -> Response {
    if state.lifecycle.stopping() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    if !websocket_origin_allowed_strict(&headers, &state.allowed_origins) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let lease = state.lifecycle.lease();
    websocket
        .max_message_size(MAX_WS_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            let _lease = lease;
            handle_websocket(socket, state, IpAddr::V4(Ipv4Addr::LOCALHOST), true).await;
        })
}

fn websocket_origin_allowed(
    peer_ip: IpAddr,
    headers: &HeaderMap,
    allowed_origins: &HashSet<String>,
) -> bool {
    match headers.get(axum::http::header::ORIGIN) {
        Some(origin) => origin
            .to_str()
            .is_ok_and(|origin| allowed_origins.contains(origin)),
        None => peer_ip.is_loopback(),
    }
}

fn websocket_origin_allowed_strict(headers: &HeaderMap, allowed_origins: &HashSet<String>) -> bool {
    headers
        .get(axum::http::header::ORIGIN)
        .and_then(|origin| origin.to_str().ok())
        .is_some_and(|origin| allowed_origins.contains(origin))
}

async fn handle_websocket(
    mut socket: WebSocket,
    state: Arc<HostState>,
    peer_ip: IpAddr,
    require_remote_auth: bool,
) {
    let Some(Some(Ok(Message::Text(first)))) = state.lifecycle.until_stopped(socket.next()).await
    else {
        return;
    };
    let hello = match serde_json::from_str::<Value>(&first) {
        Ok(frame) => frame,
        Err(_) => {
            let _ = send_error(&mut socket, None, "invalid_json", "Invalid JSON frame").await;
            return;
        }
    };
    if !hello
        .get("clientId")
        .and_then(Value::as_str)
        .is_some_and(|value| !value.is_empty() && value.len() <= 128)
    {
        let _ = send_error(
            &mut socket,
            None,
            "invalid_client_id",
            "clientId is required and must be at most 128 bytes",
        )
        .await;
        return;
    }
    // A client-supplied ID can be reused on reconnect or by another device.
    // Keep routing and dialog ownership tied to this socket instead.
    let client_id = uuid::Uuid::new_v4().to_string();
    let client_type = hello.get("clientType").and_then(Value::as_str);
    let remote_device_token = (client_type == Some("remote"))
        .then(|| {
            hello
                .get("deviceToken")
                .and_then(Value::as_str)
                .map(str::to_owned)
        })
        .flatten();
    if (!peer_ip.is_loopback() || require_remote_auth) && client_type != Some("remote") {
        let _ = send_error(
            &mut socket,
            None,
            "remote_auth_required",
            "Remote clients must authenticate as remote devices",
        )
        .await;
        return;
    }
    if client_type == Some("desktop")
        && hello.get("desktopToken").and_then(Value::as_str) != Some(state.desktop_token.as_str())
    {
        let _ = send_error(
            &mut socket,
            None,
            "desktop_auth_required",
            "Desktop window credential rejected",
        )
        .await;
        return;
    }
    if client_type == Some("remote") {
        let authorized = remote_device_token
            .as_deref()
            .and_then(|token| state.auth.lock().ok()?.authorize(token).ok())
            .unwrap_or(false);
        if !authorized {
            let _ = send_error(
                &mut socket,
                None,
                "unauthorized_device",
                "Device token rejected",
            )
            .await;
            return;
        }
    }
    let handshake = state
        .router
        .lock()
        .map_err(|_| "Host router unavailable".to_string())
        .and_then(|mut router| {
            router
                .connect(&client_id, &hello)
                .map_err(|error| error.message)
        });
    if let Err(message) = handshake {
        let _ = send_error(&mut socket, None, "handshake_rejected", &message).await;
        return;
    }
    if !matches!(
        state
            .lifecycle
            .until_stopped(
                socket.send(Message::Text(
                    json!({ "type": "hello_ack", "protocolVersion": PROTOCOL_VERSION })
                        .to_string()
                        .into(),
                ))
            )
            .await,
        Some(Ok(()))
    ) {
        if let Ok(mut router) = state.router.lock() {
            router.disconnect(&client_id);
        }
        return;
    }

    let mut runtime_events = state.runtimes.subscribe();
    let mut subscriptions = HashSet::new();
    let mut remote_auth_check = tokio::time::interval(Duration::from_secs(5));
    remote_auth_check.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // M2 P2P session state: the answerer peer, its outbound signaling frames,
    // and DataChannel messages (routed back into the runtime pipeline).
    let mut p2p_answerer: Option<Arc<crate::p2p::P2pAnswerer>> = None;
    let mut p2p_signals: Option<mpsc::UnboundedReceiver<Value>> = None;
    let mut p2p_inbound: Option<mpsc::UnboundedReceiver<Value>> = None;
    let mut p2p_forwarder: Option<tokio::task::JoinHandle<()>> = None;
    state.lifecycle.until_stopped(async {
    loop {
        tokio::select! {
            _ = remote_auth_check.tick(), if remote_device_token.is_some() => {
                let authorized = remote_device_token
                    .as_deref()
                    .and_then(|token| state.auth.lock().ok()?.authorize(token).ok())
                    .unwrap_or(false);
                if !authorized {
                    let _ = send_error(
                        &mut socket,
                        None,
                        "device_access_revoked",
                        "This device no longer has access",
                    )
                    .await;
                    break;
                }
            }
            incoming = socket.next() => {
                let Some(Ok(message)) = incoming else { break };
                let Message::Text(text) = message else {
                    if matches!(message, Message::Close(_)) { break; }
                    continue;
                };
                let frame = match serde_json::from_str::<Value>(&text) {
                    Ok(frame) => frame,
                    Err(_) => {
                        let _ = send_error(&mut socket, None, "invalid_json", "Invalid JSON frame").await;
                        continue;
                    }
                };
                if crate::p2p::is_p2p_signal(&frame) {
                    if frame.get("type").and_then(Value::as_str) == Some("p2p_offer") {
                        if let Some(previous) = &p2p_answerer { previous.close().await; }
                        if let Some(forwarder) = p2p_forwarder.take() { forwarder.abort(); let _ = forwarder.await; }
                        match crate::p2p::P2pAnswerer::new() {
                            Ok((answerer, handle)) => {
                                let answerer = Arc::new(answerer);
                                let (inbound_tx, inbound_rx) = mpsc::unbounded_channel();
                                let mut messages = handle.messages;
                                p2p_forwarder = Some(state.lifecycle.spawn(async move {
                                    while let Some(bytes) = messages.recv().await {
                                        if let Ok(frame) = serde_json::from_slice::<Value>(&bytes) {
                                            if inbound_tx.send(frame).is_err() {
                                                break;
                                            }
                                        }
                                    }
                                }));
                                p2p_answerer = Some(answerer.clone());
                                p2p_signals = Some(handle.signals);
                                p2p_inbound = Some(inbound_rx);
                                if let Err(error) = answerer.handle_signal(frame).await {
                                    answerer.close().await;
                                    let _ = send_error(&mut socket, None, "p2p_signal_failed", &error)
                                        .await;
                                }
                            }
                            Err(error) => {
                                let _ =
                                    send_error(&mut socket, None, "p2p_unavailable", &error).await;
                            }
                        }
                    } else if let Some(answerer) = &p2p_answerer {
                        if let Err(error) = answerer.handle_signal(frame).await {
                            let _ =
                                send_error(&mut socket, None, "p2p_signal_failed", &error).await;
                        }
                    }
                    continue;
                }
                if process_runtime_frame(
                    &state,
                    &client_id,
                    &mut subscriptions,
                    frame,
                    &mut socket,
                    &p2p_answerer,
                )
                .await
                .is_err()
                {
                    break;
                }
            }
            signal = async {
                match p2p_signals.as_mut() {
                    Some(receiver) => receiver.recv().await,
                    None => futures_util::future::pending().await,
                }
            } => {
                if let Some(signal) = signal {
                    if socket.send(Message::Text(signal.to_string().into())).await.is_err() {
                        break;
                    }
                }
            }
            message = async {
                match p2p_inbound.as_mut() {
                    Some(receiver) => receiver.recv().await,
                    None => futures_util::future::pending().await,
                }
            } => {
                if let Some(frame) = message {
                    if process_runtime_frame(
                        &state,
                        &client_id,
                        &mut subscriptions,
                        frame,
                        &mut socket,
                        &p2p_answerer,
                    )
                    .await
                    .is_err()
                    {
                        break;
                    }
                }
            }
            event = runtime_events.recv() => {
                match event {
                    Ok(event) if subscriptions.contains(&event.target) => {
                        if extension_ui_requires_owner(&event.event) {
                            let is_owner = state
                                .session_owners
                                .lock()
                                .ok()
                                .and_then(|owners| owners.get(&event.target).cloned())
                                .as_deref()
                                == Some(client_id.as_str());
                            if !is_owner { continue; }
                        }
                        let outgoing = runtime_event_frame(event);
                        if !send_runtime_frame(&mut socket, &p2p_answerer, &outgoing).await {
                            break;
                        }
                    }
                    Ok(_) => {}
                    Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => {
                        let outgoing = structured_error(
                            None,
                            "event_sequence_gap",
                            "Runtime events were missed; request a snapshot",
                        );
                        if !send_runtime_frame(&mut socket, &p2p_answerer, &outgoing).await {
                            break;
                        }
                    }
                    Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
    }).await;
    if let Some(forwarder) = p2p_forwarder {
        forwarder.abort();
        let _ = forwarder.await;
    }
    if let Some(answerer) = p2p_answerer {
        answerer.close().await;
    }
    if let Ok(mut owners) = state.session_owners.lock() {
        owners.retain(|_, owner| owner != &client_id);
    }
    if let Ok(mut router) = state.router.lock() {
        router.disconnect(&client_id);
    }
}

/// Send one runtime frame to the session: over the P2P DataChannel when a
/// P2P connection is live, otherwise over the WebSocket. Signaling frames
/// (`p2p_*`) always stay on the WebSocket.
async fn send_runtime_frame(
    socket: &mut WebSocket,
    p2p: &Option<Arc<crate::p2p::P2pAnswerer>>,
    value: &Value,
) -> bool {
    let text = value.to_string();
    if let Some(answerer) = p2p {
        if answerer.is_connected() {
            return answerer.send(text.into_bytes()).await.is_ok();
        }
    }
    socket.send(Message::Text(text.into())).await.is_ok()
}

/// Route one inbound runtime frame (from the WebSocket or a P2P DataChannel)
/// through the host router and send the response back over the active data
/// sink. Returns `Err(())` when the sink is gone.
async fn process_runtime_frame(
    state: &Arc<HostState>,
    client_id: &str,
    subscriptions: &mut HashSet<RuntimeTarget>,
    frame: Value,
    socket: &mut WebSocket,
    p2p: &Option<Arc<crate::p2p::P2pAnswerer>>,
) -> Result<(), ()> {
    let request_id = frame
        .get("requestId")
        .and_then(Value::as_str)
        .map(str::to_owned);
    let routed = state
        .router
        .lock()
        .map_err(|_| ("router_unavailable", "Host router unavailable".to_string()))
        .and_then(|router| {
            router
                .route(client_id, &frame)
                .map_err(|error| (error.code, error.message))
        });
    let mut after_response = Vec::new();
    let response = match routed {
        Ok(RoutedAction::Subscribe {
            request_id, target, ..
        }) => match serde_json::from_value::<RuntimeTarget>(target) {
            Ok(target) => {
                subscriptions.insert(target.clone());
                let owns_session = state
                    .session_owners
                    .lock()
                    .map(|mut owners| {
                        owners
                            .entry(target.clone())
                            .or_insert_with(|| client_id.to_string())
                            == client_id
                    })
                    .unwrap_or(false);
                if owns_session {
                    if let Ok(pending) = state.runtimes.pending_extension_ui(&target) {
                        after_response.extend(pending.into_iter().map(runtime_event_frame));
                    }
                }
                Ok(json!({ "type": "runtime_subscribed", "requestId": request_id }))
            }
            Err(_) => Err(("invalid_target", "Runtime target is invalid".into())),
        },
        Ok(action) => dispatch(action, state).await,
        Err((code, message)) => Err((code, message)),
    };
    let outgoing = match response {
        Ok(value) => value,
        Err((code, message)) => structured_error(request_id.as_deref(), code, &message),
    };
    if !send_runtime_frame(socket, p2p, &outgoing).await {
        return Err(());
    }
    for replay in after_response {
        if !send_runtime_frame(socket, p2p, &replay).await {
            return Err(());
        }
    }
    Ok(())
}

fn extension_ui_requires_owner(event: &Value) -> bool {
    if event.get("type").and_then(Value::as_str) != Some("extension_ui_request") {
        return false;
    }
    matches!(
        event.get("method").and_then(Value::as_str),
        Some("select" | "confirm" | "input" | "editor")
    )
}

fn runtime_event_frame(event: crate::native_pi_manager::NativeRuntimeEvent) -> Value {
    json!({
        "type": "runtime_event",
        "target": event.target,
        "sequence": event.sequence,
        "event": event.event,
    })
}

async fn send_error(
    socket: &mut WebSocket,
    request_id: Option<&str>,
    code: &'static str,
    message: &str,
) -> Result<(), axum::Error> {
    socket
        .send(Message::Text(
            structured_error(request_id, code, message)
                .to_string()
                .into(),
        ))
        .await
}

fn structured_error(request_id: Option<&str>, code: &'static str, message: &str) -> Value {
    json!({
        "type": "error",
        "requestId": request_id,
        "error": { "code": code, "message": message },
    })
}

#[cfg(test)]
mod tests;
