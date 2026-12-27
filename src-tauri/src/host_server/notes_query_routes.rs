//! Query and rebuild the Notes projections exposed by the desktop Host.
#[cfg(test)]
mod tests;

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
        .route("/v2/notes", get(list_notes))
        .route("/v2/notes/knowledge", get(list_note_knowledge))
        .route("/v2/notes/changes", get(list_note_changes))
        .route("/v2/notes/rebuild", post(rebuild_notes_index))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotesQuery {
    workspace_id: String,
    scene_id: String,
    #[serde(default)]
    notebook_id: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    tag: Option<String>,
    #[serde(default)]
    source_only: bool,
    #[serde(default)]
    include_tag_index: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotesChangesQuery {
    workspace_id: String,
    scene_id: String,
    #[serde(default)]
    cursor: Option<String>,
    #[serde(default = "default_note_changes_limit")]
    limit: usize,
}

fn default_note_changes_limit() -> usize {
    100
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RebuildNotesRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
}

async fn list_notes(
    State(state): State<Arc<HostState>>,
    Query(query): Query<NotesQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let snapshot = scoped
        .list_with_tag_index(
            query.notebook_id.as_deref(),
            query.query.as_deref(),
            query.tag.as_deref(),
            query.source_only,
            query.include_tag_index,
        )
        .map_err(notes_api_error)?;
    Ok(Json(
        json!({ "schemaVersion": 1, "sceneId": query.scene_id, "snapshot": snapshot }),
    ))
}

async fn list_note_knowledge(
    State(state): State<Arc<HostState>>,
    Query(query): Query<NotesQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let snapshot = scoped.knowledge().map_err(notes_api_error)?;
    Ok(Json(json!({
        "schemaVersion": 1,
        "sceneId": query.scene_id,
        "snapshot": snapshot,
    })))
}

async fn list_note_changes(
    State(state): State<Arc<HostState>>,
    Query(query): Query<NotesChangesQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let snapshot = scoped
        .changes(query.cursor.as_deref(), query.limit)
        .map_err(notes_api_error)?;
    Ok(Json(json!({
        "schemaVersion": 1,
        "sceneId": query.scene_id,
        "snapshot": snapshot,
    })))
}

async fn rebuild_notes_index(
    State(state): State<Arc<HostState>>,
    Json(request): Json<RebuildNotesRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let report = scoped
        .rebuild_index(&request.notebook_id)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "report": report })))
}
