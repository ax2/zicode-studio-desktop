//! Notes trash routes in the desktop Host.
use super::{ensure_notes_authorized, notes_api_error, notes_unavailable, HostState};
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
        .route("/v2/notes/trash", get(list_trash))
        .route("/v2/notes/trash/restore", post(restore_trashed_note))
        .route("/v2/notes/trash/purge", post(purge_trashed_note))
        .route("/v2/notes/trash/empty", post(empty_trash))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashQuery {
    workspace_id: String,
    scene_id: String,
    #[serde(default)]
    notebook_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TrashNoteRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
    expected_version: Option<String>,
    expected_deleted_at: Option<String>,
    expected_trash_token: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EmptyTrashRequest {
    workspace_id: String,
    scene_id: String,
    #[serde(default)]
    notebook_id: Option<String>,
}

async fn list_trash(
    State(state): State<Arc<HostState>>,
    Query(query): Query<TrashQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let trash = scoped
        .list_trash(query.notebook_id.as_deref())
        .map_err(notes_api_error)?;
    Ok(Json(json!({
        "schemaVersion": 1,
        "sceneId": query.scene_id,
        "trash": trash,
    })))
}

async fn restore_trashed_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<TrashNoteRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    scoped
        .validate_trash_entry(
            &request.notebook_id,
            &request.note_id,
            request.expected_version.as_deref(),
            request.expected_deleted_at.as_deref(),
            request.expected_trash_token.as_deref(),
        )
        .map_err(notes_api_error)?;
    let note = scoped
        .restore_note(&request.notebook_id, &request.note_id)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "restored": true, "note": note })))
}

async fn purge_trashed_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<TrashNoteRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    scoped
        .validate_trash_entry(
            &request.notebook_id,
            &request.note_id,
            request.expected_version.as_deref(),
            request.expected_deleted_at.as_deref(),
            request.expected_trash_token.as_deref(),
        )
        .map_err(notes_api_error)?;
    scoped
        .purge_note(&request.notebook_id, &request.note_id)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "purged": true, "noteId": request.note_id })))
}

async fn empty_trash(
    State(state): State<Arc<HostState>>,
    Json(request): Json<EmptyTrashRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let emptied = scoped
        .empty_trash(request.notebook_id.as_deref())
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "emptied": emptied })))
}
