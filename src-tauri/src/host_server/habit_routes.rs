//! Workspace habit and check-in endpoints installed by the shared Host router.

use super::{plugin_api_error, HostState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc};

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/habits/implementation", get(habits_implementation_http))
        .route("/v2/habits", get(list_habits_http))
        .route("/v2/habits/upsert", post(upsert_habit_http))
        .route("/v2/habits/toggle", post(toggle_habit_http))
        .route("/v2/habits/remove", post(remove_habit_http))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HabitsQuery {
    scene_id: String,
    workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HabitsImplementationQuery {
    scene_id: String,
    workspace_id: String,
    revision: Option<String>,
}

async fn habits_implementation_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<HabitsImplementationQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let root = habits_workspace_root(&state, &query.workspace_id)?;
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    crate::plugin_capabilities::habits_host::select_entry(
        &registry,
        &query.scene_id,
        &query.workspace_id,
        &root,
        query.revision.as_deref(),
    )
    .map(Json)
    .map_err(|_| {
        plugin_api_error(
            StatusCode::CONFLICT,
            "habits_selection_stale",
            "Habits selection changed. Reopen it.",
        )
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertHabitRequest {
    scene_id: String,
    workspace_id: String,
    #[serde(default)]
    id: Option<String>,
    name: String,
    #[serde(default)]
    emoji: Option<String>,
    #[serde(default)]
    color: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HabitToggleRequest {
    scene_id: String,
    workspace_id: String,
    habit_id: String,
    date: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoveHabitRequest {
    scene_id: String,
    workspace_id: String,
    habit_id: String,
}

fn habits_workspace_root(
    state: &HostState,
    workspace_id: &str,
) -> Result<PathBuf, (StatusCode, Json<Value>)> {
    state
        .data
        .workspace_root_path(workspace_id)
        .map_err(|error| {
            plugin_api_error(
                StatusCode::BAD_REQUEST,
                "workspace_unavailable",
                &format!("{error:?}"),
            )
        })
}

async fn list_habits_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<HabitsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_habits_authorized(&state, &query.scene_id)?;
    let workspace_root = habits_workspace_root(&state, &query.workspace_id)?;
    let (habits, entries) = crate::habit_tracker::list(&workspace_root).map_err(|error| {
        plugin_api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "habits_unavailable",
            &error,
        )
    })?;
    Ok(Json(json!({ "habits": habits, "entries": entries })))
}

async fn upsert_habit_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<UpsertHabitRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_habits_authorized(&state, &request.scene_id)?;
    let workspace_root = habits_workspace_root(&state, &request.workspace_id)?;
    let habit = crate::habit_tracker::upsert(
        &workspace_root,
        request.id.as_deref(),
        &request.name,
        request.emoji.as_deref().unwrap_or("✅"),
        request.color.as_deref().unwrap_or("#4f8cff"),
    )
    .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "upsert_failed", &error))?;
    Ok(Json(json!({ "habit": habit })))
}

async fn toggle_habit_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<HabitToggleRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_habits_authorized(&state, &request.scene_id)?;
    let workspace_root = habits_workspace_root(&state, &request.workspace_id)?;
    let entry = crate::habit_tracker::toggle(&workspace_root, &request.habit_id, &request.date)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "toggle_failed", &error))?;
    Ok(Json(json!({ "entry": entry })))
}

async fn remove_habit_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<RemoveHabitRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_habits_authorized(&state, &request.scene_id)?;
    let workspace_root = habits_workspace_root(&state, &request.workspace_id)?;
    let removed = crate::habit_tracker::remove(&workspace_root, &request.habit_id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "remove_failed", &error))?;
    Ok(Json(
        json!({ "removed": removed, "habitId": request.habit_id }),
    ))
}

fn ensure_habits_authorized(
    state: &HostState,
    scene_id: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    let plugin = registry
        .execution_plugin(scene_id, "com.zicode.habits")
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| {
            plugin_api_error(
                StatusCode::FORBIDDEN,
                "plugin_not_enabled",
                "Habits is not enabled in this scene",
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
            "Habits storage permission is not granted",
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
    async fn tracks_habits_with_workspace_isolation_and_scene_permission() {
        const WORKSPACE: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        const OTHER_WORKSPACE: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        const PLUGIN: &str = "com.zicode.habits";
        const SCENE: &str = "programming";

        let temp = tempfile::Builder::new()
            .prefix("studio-habits-http-")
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
        let other_workspace = temp.path().join("other");
        for path in [&public, &workspace, &other_workspace] {
            fs::create_dir(path).unwrap();
        }
        fs::write(public.join("index.html"), "<p>Habits HTTP fixture</p>").unwrap();
        let storage = workspace.join(".zicode/habits/habits.json");
        let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
        let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
        let host = HostServer::start_with_mode(
            public,
            NativePiManager::new(4),
            auth,
            HashMap::from([
                (WORKSPACE.into(), workspace),
                (OTHER_WORKSPACE.into(), other_workspace),
            ]),
            HostMode::IsolatedDesktop,
        )
        .await
        .unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let list = |workspace| {
            client
                .get(format!("{}/v2/habits", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .query(&[("workspaceId", workspace), ("sceneId", SCENE)])
        };
        let post = |path: &str, payload: Value| {
            client
                .post(format!("{}{path}", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .json(&payload)
        };
        let permission = |granted| {
            post(
                "/v2/plugins/permission",
                json!({"sceneId": SCENE, "pluginId": PLUGIN, "permission": "storage.plugin", "granted": granted}),
            )
        };
        let new_habit = || {
            post(
                "/v2/habits/upsert",
                json!({"sceneId": SCENE, "workspaceId": WORKSPACE, "name": "  Read a chapter  "}),
            )
        };
        let empty = json!({"habits": [], "entries": []});

        let implementation = |revision: Option<&str>| {
            let mut request = client
                .get(format!("{}/v2/habits/implementation", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .query(&[("workspaceId", WORKSPACE), ("sceneId", SCENE)]);
            if let Some(revision) = revision {
                request = request.query(&[("revision", revision)]);
            }
            request
        };
        assert_eq!(
            response_json(implementation(None), StatusCode::OK).await,
            json!({"kind":"builtin"})
        );
        let stale = response_json(implementation(Some("stale")), StatusCode::CONFLICT).await;
        assert_eq!(stale["error"]["code"], "habits_selection_stale");

        let rejected = response_json(new_habit(), StatusCode::FORBIDDEN).await;
        assert_eq!(rejected["error"]["code"], "plugin_not_enabled");
        assert!(!storage.exists());
        response_json(permission(true), StatusCode::OK).await;
        response_json(
            post(
                "/v2/plugins/enablement",
                json!({"sceneId": SCENE, "pluginId": PLUGIN, "enabled": true}),
            ),
            StatusCode::OK,
        )
        .await;
        assert_eq!(response_json(list(WORKSPACE), StatusCode::OK).await, empty);
        let missing = response_json(list("missing"), StatusCode::BAD_REQUEST).await;
        assert_eq!(missing["error"]["code"], "workspace_unavailable");

        let created = response_json(new_habit(), StatusCode::OK).await;
        let habit = &created["habit"];
        let id = habit["id"].as_str().unwrap();
        assert_eq!(habit["name"], "Read a chapter");
        assert_eq!(habit["emoji"], "✅");
        assert_eq!(habit["color"], "#4f8cff");
        let check_in = |date| {
            post(
                "/v2/habits/toggle",
                json!({"sceneId": SCENE, "workspaceId": WORKSPACE, "habitId": id, "date": date}),
            )
        };
        let bad_date = response_json(check_in("2026-13-01"), StatusCode::BAD_REQUEST).await;
        assert_eq!(bad_date["error"]["code"], "toggle_failed");
        let checked_in = response_json(check_in("2026-12-04"), StatusCode::OK).await;
        assert_eq!(
            checked_in["entry"],
            json!({"habitId": id, "date": "2026-12-04", "value": 1.0})
        );
        let stored = json!({"habits": [habit], "entries": [checked_in["entry"]]});
        assert_eq!(response_json(list(WORKSPACE), StatusCode::OK).await, stored);
        assert_eq!(
            response_json(list(OTHER_WORKSPACE), StatusCode::OK).await,
            empty
        );
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&storage).unwrap()).unwrap(),
            stored
        );

        let remove = || {
            post(
                "/v2/habits/remove",
                json!({"sceneId": SCENE, "workspaceId": WORKSPACE, "habitId": id}),
            )
        };
        assert_eq!(
            response_json(remove(), StatusCode::OK).await,
            json!({"removed": true, "habitId": id}),
        );
        assert_eq!(response_json(list(WORKSPACE), StatusCode::OK).await, empty);

        // A damaged existing file must not be mistaken for a new empty store.
        let damaged = br#"{"habits":["#;
        fs::write(&storage, damaged).unwrap();
        response_json(permission(false), StatusCode::OK).await;
        let denied = response_json(list(WORKSPACE), StatusCode::FORBIDDEN).await;
        assert_eq!(denied["error"]["code"], "plugin_not_enabled");
        let denied = response_json(new_habit(), StatusCode::FORBIDDEN).await;
        assert_eq!(denied["error"]["code"], "plugin_not_enabled");
        assert_eq!(fs::read(&storage).unwrap(), damaged);
        response_json(permission(true), StatusCode::OK).await;
        response_json(
            post(
                "/v2/plugins/enablement",
                json!({"sceneId": SCENE, "pluginId": PLUGIN, "enabled": true}),
            ),
            StatusCode::OK,
        )
        .await;
        let failure = response_json(list(WORKSPACE), StatusCode::INTERNAL_SERVER_ERROR).await;
        assert_eq!(failure["error"]["code"], "habits_unavailable");
        response_json(new_habit(), StatusCode::BAD_REQUEST).await;
        assert_eq!(fs::read(&storage).unwrap(), damaged);
        fs::write(&storage, serde_json::to_vec(&empty).unwrap()).unwrap();

        response_json(permission(false), StatusCode::OK).await;
        let revoked = response_json(new_habit(), StatusCode::FORBIDDEN).await;
        assert_eq!(revoked["error"]["code"], "plugin_not_enabled");
        assert_eq!(
            serde_json::from_slice::<Value>(&fs::read(&storage).unwrap()).unwrap(),
            empty
        );

        host.stop_and_wait().await.unwrap();
    }
}
