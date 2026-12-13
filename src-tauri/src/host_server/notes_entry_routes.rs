//! HTTP routes for individual local Notes entries and their attachments.
#[cfg(test)]
mod attachment_tests;

use super::{ensure_notes_authorized, notes_api_error, notes_create, notes_unavailable, HostState};
use crate::notes_vault::NotesError;
use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Query, State},
    http::StatusCode,
    response::Response,
    routing::{get, post},
    Json, Router,
};
use base64::Engine;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

const MAX_ATTACHMENT_HTTP_BODY_BYTES: usize = 8 * 1024 * 1024;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/notes/move", post(move_note))
        .route("/v2/notes/note", get(get_note))
        .route("/v2/notes/create", post(notes_create::create_note))
        .route("/v2/notes/save", post(save_note))
        .route("/v2/notes/delete", post(delete_note))
        .route(
            "/v2/notes/attachments",
            post(upload_note_attachment)
                .layer(DefaultBodyLimit::max(MAX_ATTACHMENT_HTTP_BODY_BYTES)),
        )
        .route("/v2/notes/attachment", get(read_note_attachment))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteQuery {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveNoteRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
    title: String,
    content: String,
    #[serde(default)]
    tags: Vec<String>,
    #[serde(default)]
    icon: Option<String>,
    expected_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteNoteRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
    expected_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveNoteRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
    target_notebook_id: String,
    expected_version: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
    file_name: String,
    #[serde(default)]
    mime_type: String,
    data_base64: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AttachmentQuery {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    note_id: String,
    attachment_id: String,
}

async fn get_note(
    State(state): State<Arc<HostState>>,
    Query(query): Query<NoteQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let note = scoped
        .resolve_note(&query.notebook_id, &query.note_id)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "note": note })))
}

async fn save_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<SaveNoteRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let note = scoped
        .save_note(
            &request.notebook_id,
            &request.note_id,
            &request.title,
            &request.content,
            request.tags,
            request.icon,
            &request.expected_version,
        )
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "note": note })))
}

async fn delete_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<DeleteNoteRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    scoped
        .delete_note(
            &request.notebook_id,
            &request.note_id,
            &request.expected_version,
        )
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "deleted": true, "noteId": request.note_id })))
}

async fn move_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<MoveNoteRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let note = scoped
        .move_note(
            &request.notebook_id,
            &request.note_id,
            &request.target_notebook_id,
            &request.expected_version,
        )
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "note": note })))
}

async fn upload_note_attachment(
    State(state): State<Arc<HostState>>,
    Json(request): Json<AttachmentRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(request.data_base64)
        .map_err(|_| {
            notes_api_error(NotesError::new(
                "invalid_parameters",
                "Attachment data is not valid base64",
            ))
        })?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let attachment = scoped
        .store_attachment(
            &request.notebook_id,
            &request.note_id,
            &request.file_name,
            &request.mime_type,
            &bytes,
        )
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "attachment": attachment })))
}

async fn read_note_attachment(
    State(state): State<Arc<HostState>>,
    Query(query): Query<AttachmentQuery>,
) -> Result<Response, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let (bytes, mime_type) = scoped
        .read_attachment(&query.notebook_id, &query.note_id, &query.attachment_id)
        .map_err(notes_api_error)?;
    Response::builder()
        .status(StatusCode::OK)
        .header(axum::http::header::CONTENT_TYPE, mime_type)
        .header(
            axum::http::header::CONTENT_DISPOSITION,
            format!("inline; filename=\"{}\"", query.attachment_id),
        )
        .header(axum::http::header::CACHE_CONTROL, "private, max-age=300")
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .body(Body::from(bytes))
        .map_err(|_| notes_unavailable())
}
