//! Clipboard inbox HTTP routes and scene-specific plugin authorization.

use super::{plugin_api_error, HostState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/clipboard", get(list_clipboard_http))
        .route("/v2/clipboard/add", post(add_clipboard_http))
        .route("/v2/clipboard/remove", post(remove_clipboard_http))
        .route("/v2/clipboard/clear", post(clear_clipboard_http))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardQuery {
    scene_id: String,
    workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardAddRequest {
    scene_id: String,
    workspace_id: String,
    text: String,
    #[serde(default)]
    source: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardRemoveRequest {
    scene_id: String,
    workspace_id: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClipboardClearRequest {
    scene_id: String,
    workspace_id: String,
}

async fn list_clipboard_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ClipboardQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_clipboard_authorized(&state, &query.scene_id)?;
    let workspace_root = state
        .data
        .workspace_root_path(&query.workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })?;
    let items = crate::clipboard_inbox::list(&workspace_root);
    Ok(Json(json!({ "items": items })))
}

async fn add_clipboard_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ClipboardAddRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_clipboard_authorized(&state, &request.scene_id)?;
    let workspace_root = state
        .data
        .workspace_root_path(&request.workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })?;
    let item = crate::clipboard_inbox::add(
        &workspace_root,
        &request.text,
        request.source.as_deref().unwrap_or("manual"),
    )
    .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "add_failed", &error))?;
    Ok(Json(json!({ "item": item })))
}

async fn remove_clipboard_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ClipboardRemoveRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_clipboard_authorized(&state, &request.scene_id)?;
    let workspace_root = state
        .data
        .workspace_root_path(&request.workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })?;
    let removed = crate::clipboard_inbox::remove(&workspace_root, &request.id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "remove_failed", &error))?;
    Ok(Json(json!({ "removed": removed, "id": request.id })))
}

async fn clear_clipboard_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ClipboardClearRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_clipboard_authorized(&state, &request.scene_id)?;
    let workspace_root = state
        .data
        .workspace_root_path(&request.workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })?;
    let removed = crate::clipboard_inbox::clear(&workspace_root)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "clear_failed", &error))?;
    Ok(Json(json!({ "removed": removed })))
}

fn ensure_clipboard_authorized(
    state: &HostState,
    scene_id: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    let plugin = registry
        .execution_plugin(scene_id, "com.zicode.clipboard")
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| {
            plugin_api_error(
                StatusCode::FORBIDDEN,
                "plugin_not_enabled",
                "Clipboard is not enabled in this scene",
            )
        })?;
    if !plugin
        .permission_grants
        .get("storage.plugin")
        .copied()
        .unwrap_or(false)
    {
        return Err(plugin_api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "Clipboard storage permission is not granted",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_server::{HostMode, HostServer};
    use crate::metadata_store::MetadataStore;
    use crate::native_pi_manager::NativePiManager;
    use crate::remote_auth::RemoteAuth;
    use reqwest::RequestBuilder;
    use std::{collections::HashMap, fs, sync::Mutex};

    async fn response_json(request: RequestBuilder, status: StatusCode) -> Value {
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), status, "{}", response.url());
        response.json().await.unwrap()
    }

    #[tokio::test]
    #[ignore = "run alone because the real Host initializes a process-wide isolated profile"]
    async fn clipboard_routes_enforce_scene_grants_and_workspace_isolation() {
        const WORKSPACE: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const OTHER_WORKSPACE: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const PLUGIN: &str = "com.zicode.clipboard";
        const SCENE: &str = "programming";

        let temp = tempfile::Builder::new()
            .prefix("studio-clipboard-http-")
            .tempdir()
            .unwrap();
        let profile = temp.path().join("profile");
        crate::desktop_profile::initialize([
            "--isolated-profile".into(),
            profile.clone().into_os_string(),
        ])
        .unwrap();
        assert_eq!(
            crate::desktop_profile::root().unwrap(),
            profile.canonicalize().unwrap()
        );
        let public = temp.path().join("public");
        let workspace = temp.path().join("workspace");
        let other = temp.path().join("other");
        for path in [&public, &workspace, &other] {
            fs::create_dir(path).unwrap();
        }
        fs::write(public.join("index.html"), "<p>Clipboard HTTP fixture</p>").unwrap();
        let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
        let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
        let host = HostServer::start_with_mode(
            public,
            NativePiManager::new(4),
            auth,
            HashMap::from([
                (WORKSPACE.into(), workspace),
                (OTHER_WORKSPACE.into(), other),
            ]),
            HostMode::IsolatedDesktop,
        )
        .await
        .unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let post = |path: &str, payload: Value| {
            client
                .post(format!("{}{path}", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .json(&payload)
        };
        let list = |workspace| {
            client
                .get(format!("{}/v2/clipboard", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .query(&[("workspaceId", workspace), ("sceneId", SCENE)])
        };
        let permission = |granted| {
            post(
                "/v2/plugins/permission",
                json!({
                    "sceneId": SCENE, "pluginId": PLUGIN, "permission": "storage.plugin", "granted": granted
                }),
            )
        };
        let enablement = |enabled| {
            post(
                "/v2/plugins/enablement",
                json!({"sceneId": SCENE, "pluginId": PLUGIN, "enabled": enabled}),
            )
        };
        let payload = json!({"sceneId": SCENE, "workspaceId": WORKSPACE, "text": " https://example.test/one "});
        response_json(enablement(false), StatusCode::OK).await;
        let rejected = response_json(
            post("/v2/clipboard/add", payload.clone()),
            StatusCode::FORBIDDEN,
        )
        .await;
        assert_eq!(rejected["error"]["code"], "plugin_not_enabled");
        response_json(permission(true), StatusCode::OK).await;
        response_json(enablement(true), StatusCode::OK).await;
        let created =
            response_json(post("/v2/clipboard/add", payload.clone()), StatusCode::OK).await;
        let item = &created["item"];
        let id = item["id"].as_str().unwrap();
        assert_eq!(item["text"], "https://example.test/one");
        assert_eq!(item["source"], "manual");
        assert_eq!(
            response_json(list(WORKSPACE), StatusCode::OK).await["items"],
            json!([item])
        );
        assert_eq!(
            response_json(list(OTHER_WORKSPACE), StatusCode::OK).await["items"],
            json!([])
        );
        let removed = response_json(
            post(
                "/v2/clipboard/remove",
                json!({
                    "sceneId": SCENE, "workspaceId": WORKSPACE, "id": id
                }),
            ),
            StatusCode::OK,
        )
        .await;
        assert_eq!(removed, json!({"removed": true, "id": id}));
        response_json(post("/v2/clipboard/add", payload.clone()), StatusCode::OK).await;
        let cleared = response_json(
            post(
                "/v2/clipboard/clear",
                json!({
                    "sceneId": SCENE, "workspaceId": WORKSPACE
                }),
            ),
            StatusCode::OK,
        )
        .await;
        assert_eq!(cleared, json!({"removed": 1}));
        response_json(permission(false), StatusCode::OK).await;
        // Revoking a required permission also disables the plugin.
        let revoked = response_json(
            post("/v2/clipboard/add", payload.clone()),
            StatusCode::FORBIDDEN,
        )
        .await;
        assert_eq!(revoked["error"]["code"], "plugin_not_enabled");
        let cannot_enable = response_json(enablement(true), StatusCode::UNPROCESSABLE_ENTITY).await;
        assert_eq!(cannot_enable["error"]["code"], "enablement_rejected");
        response_json(permission(true), StatusCode::OK).await;
        let still_disabled = response_json(list(WORKSPACE), StatusCode::FORBIDDEN).await;
        assert_eq!(still_disabled["error"]["code"], "plugin_not_enabled");
        response_json(enablement(true), StatusCode::OK).await;
        assert_eq!(
            response_json(list(WORKSPACE), StatusCode::OK).await["items"],
            json!([])
        );
        response_json(post("/v2/clipboard/add", payload), StatusCode::OK).await;
        host.stop_and_wait().await.unwrap();
    }
}
