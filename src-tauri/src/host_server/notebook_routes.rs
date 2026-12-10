//! Notebook management through the desktop Host.
use super::{ensure_notes_authorized, notes_api_error, notes_unavailable, HostState};
use axum::{extract::State, http::StatusCode, routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/notes/notebooks", post(create_notebook))
        .route("/v2/notes/notebooks/update", post(update_notebook))
        .route("/v2/notes/notebooks/order", post(save_notebook_order))
        .route("/v2/notes/notebooks/delete", post(delete_notebook))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateNotebookRequest {
    workspace_id: String,
    scene_id: String,
    title: String,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    parent_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateNotebookRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    icon: Option<String>,
    #[serde(default)]
    parent_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteNotebookRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct NotebookOrderRequest {
    workspace_id: String,
    scene_id: String,
    expected_order: Option<Vec<String>>,
    order: Vec<String>,
}

async fn create_notebook(
    State(state): State<Arc<HostState>>,
    Json(request): Json<CreateNotebookRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let notebook = scoped
        .create_notebook(&request.title, request.icon, request.parent_id)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "notebook": notebook })))
}

async fn update_notebook(
    State(state): State<Arc<HostState>>,
    Json(request): Json<UpdateNotebookRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let notebook = scoped
        .update_notebook(
            &request.notebook_id,
            request.title,
            request.icon,
            request.parent_id,
        )
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "notebook": notebook })))
}

async fn save_notebook_order(
    State(state): State<Arc<HostState>>,
    Json(request): Json<NotebookOrderRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    scoped
        .save_notebook_order(request.expected_order.as_deref(), &request.order)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "saved": true })))
}

async fn delete_notebook(
    State(state): State<Arc<HostState>>,
    Json(request): Json<DeleteNotebookRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    scoped
        .delete_notebook(&request.notebook_id)
        .map_err(notes_api_error)?;
    Ok(Json(
        json!({ "deleted": true, "notebookId": request.notebook_id }),
    ))
}
