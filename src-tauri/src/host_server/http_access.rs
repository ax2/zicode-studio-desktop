use super::{api_error, HostState};
use crate::remote_auth::RemoteAuth;
use axum::extract::{ConnectInfo, Request, State};
use axum::http::{HeaderMap, StatusCode};
use axum::middleware::Next;
use axum::response::{IntoResponse, Response};
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

fn public_remote_path(path: &str) -> bool {
    matches!(
        path,
        "/health" | "/v2/ws" | "/v2/auth/exchange" | "/v2/auth/ca.pem"
    ) || !path.starts_with("/v2/")
}

fn remote_http_authorized(
    auth: &Arc<Mutex<RemoteAuth>>,
    peer_ip: IpAddr,
    headers: &HeaderMap,
) -> bool {
    if peer_ip.is_loopback() {
        return true;
    }
    http_bearer_authorized(auth, headers)
}

fn loopback_http_origin_allowed(headers: &HeaderMap, desktop_origin: &str) -> bool {
    let origin_allowed = match headers.get(axum::http::header::ORIGIN) {
        Some(origin) => origin.to_str().is_ok_and(|origin| origin == desktop_origin),
        None => true,
    };
    let fetch_site_allowed = match headers.get("sec-fetch-site") {
        Some(site) => site
            .to_str()
            .is_ok_and(|site| site == "same-origin" || site == "none"),
        None => true,
    };
    origin_allowed && fetch_site_allowed
}

pub(super) fn desktop_http_token_authorized(headers: &HeaderMap, desktop_token: &str) -> bool {
    headers
        .get("x-zicode-desktop-token")
        .and_then(|value| value.to_str().ok())
        == Some(desktop_token)
}

fn desktop_plugin_http_path(path: &str) -> bool {
    matches!(
        path,
        "/v2/habits/implementation"
            | "/v2/idphoto/history"
            | super::notes_shortcut_routes::PATH
            | super::finance_ledger_owner::PATH
            | super::finance_ledger_owner::session_view::PATH
            | "/v2/plugin-views/source"
            | "/v2/plugin-services/models"
            | "/v2/plugin-services/model-generation/prepare"
            | "/v2/plugin-services/model-generation/commit"
            | "/v2/plugin-services/model-generation/cancel"
            | "/v2/plugin-task-center/workspace"
            | "/v2/plugin-task-center/detail"
            | "/v2/plugin-capabilities/call-protocol"
            | "/v2/plugin-capabilities/prepare-call"
            | "/v2/plugin-capabilities/cancel-call"
            | "/v2/plugin-capabilities/call-status"
            | "/v2/plugin-capabilities/reconcile-call"
            | "/v2/plugins/activate-reviewed"
            | "/v2/plugins/enablement"
            | "/v2/plugins/permission"
            | "/v2/plugins/reload"
            | "/v2/plugins/uninstall"
            | "/v2/plugin-commands/invoke"
            | "/v2/plugin-resources/prepare"
            | "/v2/plugin-resources/prepare-local-file"
            | "/v2/plugin-resources/commit-local-file"
            | "/v2/plugin-resources/cancel-local-file"
            | "/v2/plugin-resources/prepare-local-directory"
            | "/v2/plugin-resources/commit-local-directory"
            | "/v2/plugin-resources/cancel-local-directory"
            | "/v2/plugin-resources/status-local-file"
            | "/v2/plugin-resources/append"
            | "/v2/plugin-resources/commit"
            | "/v2/plugin-resources/revoke"
            | "/v2/plugin-resources/read-view"
            | "/v2/plugin-resources/invoke-view"
            | "/v2/plugin-resources/cancel-view"
            | "/v2/plugin-resources/call-status"
            | "/v2/plugin-resources/prepare-call"
            | "/v2/plugin-resources/invoke-call"
            | "/v2/plugin-resources/reconcile-call"
            | "/v2/plugin-resources/worker-audit-view"
            | "/v2/plugin-resources/prepare-transfer"
            | "/v2/plugin-resources/commit-transfer"
            | "/v2/plugin-resources/prepare-save"
            | "/v2/plugin-resources/commit-save"
            | "/v2/plugin-resources/saved-outputs"
            | "/v2/plugin-resources/saved-output"
            | "/v2/plugin-resources/save-attempts"
            | "/v2/plugin-results/save-status"
            | "/v2/plugin-results/cancel-transfer"
            | "/v2/plugin-results/transfer-status"
    )
}

fn http_bearer_authorized(auth: &Arc<Mutex<RemoteAuth>>, headers: &HeaderMap) -> bool {
    let token = headers
        .get(axum::http::header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "))
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .or_else(|| device_token_cookie(headers));
    let Some(token) = token else {
        return false;
    };
    auth.lock()
        .ok()
        .and_then(|mut auth| auth.authorize(&token).ok())
        .unwrap_or(false)
}

/// Read the paired device token from the `zicode_device_token` cookie. The
/// mobile client mirrors its bearer token there so `<img>`/`<a>` resource loads
/// (which cannot attach an Authorization header) still authenticate.
fn device_token_cookie(headers: &HeaderMap) -> Option<String> {
    let value = headers
        .get(axum::http::header::COOKIE)
        .and_then(|value| value.to_str().ok())?;
    value.split(';').find_map(|pair| {
        let (name, value) = pair.trim().split_once('=')?;
        (name == "zicode_device_token" && !value.is_empty()).then(|| value.to_string())
    })
}

pub(super) async fn authorize_remote_http(
    State(state): State<Arc<HostState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
    next: Next,
) -> Response {
    if desktop_plugin_http_path(request.uri().path())
        && (!peer.ip().is_loopback()
            || !desktop_http_token_authorized(request.headers(), &state.desktop_token))
    {
        return api_error(StatusCode::FORBIDDEN, "desktop_only").into_response();
    }
    // Browsers can reach the loopback listener while displaying a LAN or
    // public page. Do not treat their HTTP requests as desktop-owned solely
    // because the TCP peer is loopback. Native local clients remain supported.
    if peer.ip().is_loopback()
        && !loopback_http_origin_allowed(request.headers(), &state.allowed_origin)
    {
        let path = request.uri().path();
        if path == "/v2/lan-qr" || path.starts_with("/v2/model-gateway/") {
            return api_error(StatusCode::FORBIDDEN, "desktop_only").into_response();
        }
        if !http_bearer_authorized(&state.auth, request.headers()) {
            return api_error(StatusCode::UNAUTHORIZED, "device_auth_required").into_response();
        }
    }
    if public_remote_path(request.uri().path())
        || remote_http_authorized(&state.auth, peer.ip(), request.headers())
    {
        return next.run(request).await;
    }
    api_error(StatusCode::UNAUTHORIZED, "device_auth_required").into_response()
}

/// Strict authentication for the public tunnel gateway. Unlike the LAN
/// server, a loopback peer is never trusted: every tunneled connection looks
/// like 127.0.0.1 to the desktop, so requests must present a valid device
/// token. Desktop-only endpoints (pairing issuance and the local model
/// gateway) are hidden entirely.
pub(super) async fn authorize_public_http(
    State(state): State<Arc<HostState>>,
    request: Request,
    next: Next,
) -> Response {
    let path = request.uri().path();
    if path == "/v2/lan-qr"
        || path.starts_with("/v2/model-gateway/")
        || desktop_plugin_http_path(path)
    {
        return api_error(StatusCode::FORBIDDEN, "desktop_only").into_response();
    }
    if public_remote_path(path) || http_bearer_authorized(&state.auth, request.headers()) {
        return next.run(request).await;
    }
    api_error(StatusCode::UNAUTHORIZED, "device_auth_required").into_response()
}

#[cfg(test)]
mod tests {
    use super::{public_remote_path, remote_http_authorized};
    use crate::metadata_store::MetadataStore;
    use crate::remote_auth::RemoteAuth;
    use std::fs;
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::{Arc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn idphoto_history_requires_desktop_without_changing_legacy_routes() {
        assert!(super::desktop_plugin_http_path("/v2/idphoto/history"));
        assert!(!super::desktop_plugin_http_path("/v2/idphoto/layout"));
        assert!(!super::desktop_plugin_http_path("/v2/idphoto/file"));
    }

    #[test]
    fn habit_implementation_is_desktop_only_without_changing_legacy_routes() {
        assert!(super::desktop_plugin_http_path("/v2/habits/implementation"));
        for path in [
            "/v2/habits",
            "/v2/habits/upsert",
            "/v2/habits/toggle",
            "/v2/habits/remove",
        ] {
            assert!(!super::desktop_plugin_http_path(path));
        }
    }

    #[test]
    fn requires_a_paired_device_token_for_non_loopback_http_api_requests() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-http-auth-{nonce}"));
        fs::create_dir_all(&temp).unwrap();
        let metadata = MetadataStore::open(&temp.join("picot.sqlite3")).unwrap();
        let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
        let pairing = auth.lock().unwrap().create_pairing(1_000);
        let token = auth
            .lock()
            .unwrap()
            .exchange(&pairing.token, "phone", "Phone", 1_001)
            .unwrap();
        let remote = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 20));
        let loopback = IpAddr::V4(Ipv4Addr::LOCALHOST);
        let mut headers = axum::http::HeaderMap::new();

        assert!(!remote_http_authorized(&auth, remote, &headers));
        assert!(remote_http_authorized(&auth, loopback, &headers));
        headers.insert(
            axum::http::header::AUTHORIZATION,
            format!("Bearer {token}").parse().unwrap(),
        );
        assert!(remote_http_authorized(&auth, remote, &headers));
        // The paired device-token cookie authenticates resource loads (e.g.
        // <img src="/v2/...">) that cannot attach an Authorization header.
        let mut cookie_headers = axum::http::HeaderMap::new();
        cookie_headers.insert(
            axum::http::header::COOKIE,
            format!("zicode_device_token={token}").parse().unwrap(),
        );
        assert!(remote_http_authorized(&auth, remote, &cookie_headers));
        cookie_headers.insert(
            axum::http::header::COOKIE,
            "zicode_device_token=wrong".parse().unwrap(),
        );
        assert!(!remote_http_authorized(&auth, remote, &cookie_headers));
        assert!(public_remote_path("/health"));
        assert!(public_remote_path("/v2/auth/exchange"));
        assert!(!public_remote_path("/v2/bootstrap"));

        drop(auth);
        fs::remove_dir_all(temp).unwrap();
    }
}
