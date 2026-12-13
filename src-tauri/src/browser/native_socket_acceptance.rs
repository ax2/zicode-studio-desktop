//! Synthetic loopback service only; no Studio endpoint or account is used.
use super::*;
use axum::{extract::WebSocketUpgrade, response::Html, routing::get, Router};
use std::sync::atomic::{AtomicUsize, Ordering};

#[test]
#[ignore = "Explicit Windows WebView2 acceptance with an owned WebSocket fixture"]
fn isolated_page_cannot_open_excluded_loopback_socket() {
    let requests = Arc::new(AtomicUsize::new(0));
    let count = requests.clone();
    let endpoint = site_with_routes(Router::new().route(
        "/socket",
        get(move |upgrade: WebSocketUpgrade| async move {
            count.fetch_add(1, Ordering::SeqCst);
            upgrade.on_upgrade(|_| async {})
        }),
    ));
    let url = format!("{}/socket", endpoint.origin.replace("http://", "ws://"));
    endpoint._runtime.block_on(async {
        let (_, response) = tokio::time::timeout(
            Duration::from_secs(5),
            tokio_tungstenite::connect_async(url.as_str()),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(response.status().as_u16(), 101);
    });
    assert_eq!(requests.load(Ordering::SeqCst), 1);

    let page = format!(
        r#"<!doctype html><title>waiting</title><script>
        const socket = new WebSocket("{url}");
        socket.onopen = () => {{ document.title = 'socket:open'; socket.close(); }};
        socket.onerror = () => {{ if (document.title === 'waiting') document.title = 'socket:error'; }};
    </script>"#
    );
    let source = site_with_routes(Router::new().route("/", get(move || async move { Html(page) })));
    let profile = tempfile::tempdir().unwrap();
    let owner = HiddenOwner::new();
    let (engine, tab) = open(&owner, profile.path(), &source, |_| {});
    let result = wait(|| {
        let mut title = PWSTR::null();
        unsafe {
            engine
                .view(&tab)
                .unwrap()
                .webview()
                .DocumentTitle(&mut title)
                .unwrap()
        };
        take_pwstr(title).strip_prefix("socket:").map(str::to_owned)
    });
    close_profile(engine, &tab);
    let total = requests.load(Ordering::SeqCst);
    println!("WebSocket control 101; browser {result}; total upgrade requests {total}");
    assert_eq!(total, 1, "only the control may reach the socket service");
    assert_eq!(result, "error");
}
