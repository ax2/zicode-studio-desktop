//! Session listing and backup endpoints installed by the shared Host router.

use super::{
    annotate_live_sessions, api_error, host_data_http_error, HostState, MAX_BACKUP_HTTP_BODY_BYTES,
};
use crate::host_data::SessionBackupEntry;
use axum::{
    extract::{DefaultBodyLimit, Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/sessions", get(list_all_sessions_http))
        .route("/v2/sessions/export", get(export_sessions_http))
        .route(
            "/v2/sessions/import",
            post(import_sessions_http).layer(DefaultBodyLimit::max(MAX_BACKUP_HTTP_BODY_BYTES)),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SessionsQuery {
    workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportSessionsRequest {
    workspace_id: String,
    #[serde(default)]
    sessions: Vec<SessionBackupEntry>,
    #[serde(default)]
    relink_source_path: Option<String>,
}

async fn list_all_sessions_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<SessionsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let sessions = state
        .data
        .list_all_sessions(&query.workspace_id)
        .map_err(host_data_http_error)?;
    let mut sessions = serde_json::to_value(sessions)
        .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "serialization_failed"))?;
    if let Ok(statuses) = state.runtimes.statuses() {
        annotate_live_sessions(&mut sessions, statuses);
    }
    Ok(Json(json!({ "sessions": sessions })))
}

async fn export_sessions_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<SessionsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let backup = state
        .data
        .export_sessions(&query.workspace_id)
        .map_err(host_data_http_error)?;
    Ok(Json(json!({
        "schemaVersion": 1,
        "workspaceId": query.workspace_id,
        "backup": backup,
    })))
}

async fn import_sessions_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ImportSessionsRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let result = match request.relink_source_path.as_deref() {
        Some(source_path) => state.data.import_sessions_relinked(
            &request.workspace_id,
            &request.sessions,
            source_path,
        ),
        None => state
            .data
            .import_sessions(&request.workspace_id, &request.sessions),
    }
    .map_err(host_data_http_error)?;
    Ok(Json(json!({
        "imported": result.imported,
        "skipped": result.skipped,
        "errors": result.errors,
    })))
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::host_server::{HostMode, HostServer, MAX_HTTP_BODY_BYTES};
    use crate::metadata_store::MetadataStore;
    use crate::native_pi_manager::NativePiManager;
    use crate::remote_auth::RemoteAuth;
    use reqwest::RequestBuilder;
    use std::{collections::HashMap, fs, path::Path, sync::Mutex};

    async fn json_response(request: RequestBuilder) -> Value {
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), StatusCode::OK, "{}", response.url());
        response.json().await.unwrap()
    }

    fn entry(id: &str, workspace: &Path, body: &str) -> Value {
        let header =
            json!({"type": "session", "id": id, "timestamp": "2026-01-01", "cwd": workspace});
        let message = json!({"type": "message", "message": {"role": "user", "content": body}});
        json!({
            "sessionId": id,
            "projectPath": workspace,
            "content": format!("{header}\n{message}\n"),
        })
    }

    #[tokio::test]
    #[ignore = "run alone because the real Host initializes a process-wide isolated profile"]
    async fn lists_exports_and_restores_sessions_through_the_host_api() {
        const WORKSPACE: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

        let temp = tempfile::Builder::new()
            .prefix("studio-session-http-")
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
        for path in [&public, &workspace] {
            fs::create_dir(path).unwrap();
        }
        fs::write(public.join("index.html"), "<p>Session HTTP fixture</p>").unwrap();
        let workspace = workspace.canonicalize().unwrap();
        let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
        let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
        let host = HostServer::start_with_mode(
            public,
            NativePiManager::new(4),
            auth,
            HashMap::from([(WORKSPACE.into(), workspace.clone())]),
            HostMode::IsolatedDesktop,
        )
        .await
        .unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let get = |path: &str| {
            client
                .get(format!("{}{path}", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .query(&[("workspaceId", WORKSPACE)])
        };
        let import = |payload: Value| {
            client
                .post(format!("{}/v2/sessions/import", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .json(&payload)
        };

        let body = "session backup 中文\n".repeat(128 * 1024);
        let original = entry("original", &workspace, &body);
        let archived_workspace = temp.path().join("previous-workspace");
        let relocated = entry(
            "relocated",
            &archived_workspace,
            "keep this archived message",
        );
        let payload = json!({
            "workspaceId": WORKSPACE,
            "sessions": [original, relocated],
        });
        assert!(serde_json::to_vec(&payload).unwrap().len() > MAX_HTTP_BODY_BYTES);
        assert_eq!(
            json_response(import(payload.clone())).await,
            json!({"imported": ["original"], "skipped": ["relocated"], "errors": []})
        );
        assert_eq!(
            json_response(import(payload)).await,
            json!({"imported": [], "skipped": ["original", "relocated"], "errors": []})
        );
        assert_eq!(
            json_response(import(json!({
                "workspaceId": WORKSPACE,
                "sessions": [relocated],
                "relinkSourcePath": archived_workspace,
            })))
            .await,
            json!({"imported": ["relocated"], "skipped": [], "errors": []})
        );

        let listed = json_response(get("/v2/sessions")).await;
        let sessions = listed["sessions"].as_array().unwrap();
        assert_eq!(sessions.len(), 2);
        assert!(sessions
            .iter()
            .any(|session| session["id"] == "original" && session["isCurrentWorkspace"] == true));
        assert!(sessions
            .iter()
            .any(|session| session["id"] == "relocated" && session["isCurrentWorkspace"] == true));

        let export = json_response(get("/v2/sessions/export")).await;
        assert_eq!(export["schemaVersion"], 1);
        assert_eq!(export["workspaceId"], WORKSPACE);
        let backup = &export["backup"];
        assert_eq!(backup["schemaVersion"], 1);
        assert_eq!(backup["workspaceId"], WORKSPACE);
        assert!(backup["exportedAt"].is_string());
        let exported = backup["sessions"].as_array().unwrap();
        assert_eq!(exported.len(), 2);
        assert!(exported[0] == original, "original backup bytes changed");
        assert_eq!(
            exported[1],
            entry("relocated", &workspace, "keep this archived message")
        );

        host.stop_and_wait().await.unwrap();
    }
}
