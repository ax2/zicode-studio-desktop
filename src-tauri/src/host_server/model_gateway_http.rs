//! Loopback model gateway HTTP endpoint used by the embedded Pi runtime.

use super::{api_error, HostState};
use axum::{
    body::{Body, Bytes},
    extract::{ConnectInfo, DefaultBodyLimit, Path},
    http::{HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::any,
    Router,
};
use serde_json::Value;
use std::{net::SocketAddr, sync::Arc, time::Duration};

const MAX_MODEL_GATEWAY_BODY_BYTES: usize = 16 * 1024 * 1024;
const MODEL_GATEWAY_HEADER_TIMEOUT: Duration = Duration::from_secs(180);
const QVERIS_GATEWAY_TARGET: &str = "https://aigateway.qveris.ai/v1";

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new().route(
        "/v2/model-gateway/{*path}",
        any(model_gateway_proxy).layer(DefaultBodyLimit::max(MAX_MODEL_GATEWAY_BODY_BYTES)),
    )
}

/// Local model gateway proxy. Pi (running on this machine) sends OpenAI-style
/// requests that may use the `developer` role, which the QVeris gateway
/// rejects (it only accepts system/user/assistant/tool/latest_reminder). The
/// proxy normalizes `developer` to `system` and forwards to QVeris, so chat
/// works for both the desktop and mobile clients that share this runtime.
async fn model_gateway_proxy(
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    method: Method,
    Path(path): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Response {
    if !peer.ip().is_loopback() {
        return api_error(StatusCode::FORBIDDEN, "loopback_only").into_response();
    }
    let auth_state = authorization_log_state(&headers);
    log::info!(
        "[model-gateway] {method} auth={auth_state} body={} bytes",
        body.len()
    );
    let target = format!("{QVERIS_GATEWAY_TARGET}/{path}");
    let payload = if method == Method::POST {
        rewrite_developer_roles(&body).unwrap_or(body)
    } else {
        body
    };
    let mut request = reqwest::Client::new()
        .request(method, &target)
        .body(payload);
    for name in ["authorization", "content-type", "accept"] {
        if let Some(value) = headers.get(name) {
            request = request.header(name, value);
        }
    }
    let upstream = match tokio::time::timeout(MODEL_GATEWAY_HEADER_TIMEOUT, request.send()).await {
        Ok(Ok(response)) => response,
        Ok(Err(_)) => {
            return api_error(StatusCode::BAD_GATEWAY, "model_gateway_unreachable").into_response();
        }
        Err(_) => {
            return api_error(StatusCode::GATEWAY_TIMEOUT, "model_gateway_timeout").into_response()
        }
    };
    let status = upstream.status();
    log::info!("[model-gateway] upstream {status}; streaming response body");
    let mut builder = Response::builder().status(status);
    for name in ["content-type", "cache-control", "retry-after"] {
        if let Some(value) = upstream.headers().get(name) {
            builder = builder.header(name, value.clone());
        }
    }
    builder
        .body(Body::from_stream(upstream.bytes_stream()))
        .unwrap_or_else(|_| {
            api_error(StatusCode::INTERNAL_SERVER_ERROR, "model_gateway_stream").into_response()
        })
}

/// Record only presence; even a masked prefix or length can reveal credential details.
fn authorization_log_state(headers: &HeaderMap) -> &'static str {
    if headers.contains_key("authorization") {
        "present"
    } else {
        "absent"
    }
}

fn rewrite_developer_roles(body: &Bytes) -> Result<Bytes, serde_json::Error> {
    let mut value: Value = serde_json::from_slice(body)?;
    if let Some(messages) = value.get_mut("messages").and_then(Value::as_array_mut) {
        for message in messages {
            if message.get("role").and_then(Value::as_str) == Some("developer") {
                message["role"] = Value::String("system".to_owned());
            }
        }
    }
    Ok(Bytes::from(serde_json::to_vec(&value)?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn logs_only_authorization_presence() {
        let mut headers = axum::http::HeaderMap::new();
        assert_eq!(authorization_log_state(&headers), "absent");
        let token = "Bearer sk-0123456789abcdef0123456789abcdef";
        headers.insert("authorization", token.parse().unwrap());
        let state = authorization_log_state(&headers);
        assert_eq!(state, "present");
        assert!(!state.contains("Bearer"));
        assert!(!state.contains(&token.len().to_string()));
    }

    #[test]
    fn rewrites_developer_roles_to_system_before_forwarding() {
        let body = Bytes::from(
            r#"{"model":"deepseek-v4-flash","messages":[{"role":"developer","content":"x"},{"role":"user","content":"hi"}]}"#,
        );
        let rewritten = rewrite_developer_roles(&body).unwrap();
        let value: Value = serde_json::from_slice(&rewritten).unwrap();
        let roles: Vec<&str> = value["messages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|message| message["role"].as_str().unwrap())
            .collect();
        assert_eq!(roles, vec!["system", "user"]);
    }
}
