//! HTTP routes for workspace-scoped web watches.
use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WatchQuery {
    scene_id: String,
    workspace_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct AddWatchRequest {
    scene_id: String,
    workspace_id: String,
    name: String,
    url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WatchIdRequest {
    scene_id: String,
    workspace_id: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct UpdateWatchRequest {
    scene_id: String,
    workspace_id: String,
    id: String,
    name: String,
    url: String,
}

fn watch_workspace_root(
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

pub(super) async fn list_watch_http(
    State(state): State<Arc<HostState>>,
    Query(query): Query<WatchQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &query.scene_id)?;
    let workspace_root = watch_workspace_root(&state, &query.workspace_id)?;
    let items = crate::web_watch::list(&workspace_root);
    Ok(Json(json!({ "items": items })))
}

pub(super) async fn add_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<AddWatchRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let item = crate::web_watch::add(&workspace_root, &request.name, &request.url)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "add_failed", &error))?;
    Ok(Json(json!({ "item": item })))
}

pub(super) async fn update_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<UpdateWatchRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let item = crate::web_watch::update(&workspace_root, &request.id, &request.name, &request.url)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "update_failed", &error))?;
    Ok(Json(json!({ "item": item })))
}

pub(super) async fn check_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<WatchIdRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let result = crate::web_watch::check(&workspace_root, &request.id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "check_failed", &error))?;
    Ok(Json(serde_json::to_value(result).map_err(|_| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Cannot serialize watch result",
        )
    })?))
}

pub(super) async fn remove_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<WatchIdRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let removed = crate::web_watch::remove(&workspace_root, &request.id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "remove_failed", &error))?;
    Ok(Json(json!({ "removed": removed, "id": request.id })))
}
