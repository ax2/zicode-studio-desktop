use super::*;

#[test]
fn requires_an_exact_allowed_origin_for_remote_websockets() {
    let allowed = HashSet::from([
        "http://127.0.0.1:57620".to_string(),
        "https://192.168.1.20:57621".to_string(),
    ]);
    let remote = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42));
    let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
    let mut headers = axum::http::HeaderMap::new();

    assert!(websocket_origin_allowed(loopback, &headers, &allowed));
    assert!(!websocket_origin_allowed(remote, &headers, &allowed));
    headers.insert(
        axum::http::header::ORIGIN,
        "https://192.168.1.20:57621".parse().unwrap(),
    );
    assert!(websocket_origin_allowed(remote, &headers, &allowed));
    headers.insert(
        axum::http::header::ORIGIN,
        "https://192.168.1.20:57621.evil.example".parse().unwrap(),
    );
    assert!(!websocket_origin_allowed(remote, &headers, &allowed));
}

#[test]
fn only_blocking_extension_ui_requests_require_the_session_owner() {
    assert!(extension_ui_requires_owner(&json!({
        "type": "extension_ui_request",
        "method": "select"
    })));
    assert!(!extension_ui_requires_owner(&json!({
        "type": "extension_ui_request",
        "method": "notify",
        "message": "{\"__picotConfig\":\"cfg-1\",\"ok\":true}"
    })));
    assert!(!extension_ui_requires_owner(&json!({
        "type": "agent_start"
    })));
}
