//! Notes archive import and export through the desktop Host.
use super::{
    ensure_notes_authorized, notes_api_error, notes_unavailable, ExportAllNotesQuery, HostState,
    MAX_BACKUP_HTTP_BODY_BYTES,
};
use crate::notes_vault::{VaultExport, VaultExportBundle};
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
        .route("/v2/notes/export", get(export_notes_backup))
        .route("/v2/notes/export-all", get(export_notes_all))
        .route(
            "/v2/notes/import-backup",
            post(import_notes_backup).layer(DefaultBodyLimit::max(MAX_BACKUP_HTTP_BODY_BYTES)),
        )
        .route(
            "/v2/notes/import-all-backup",
            post(import_notes_all_backup).layer(DefaultBodyLimit::max(MAX_BACKUP_HTTP_BODY_BYTES)),
        )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ExportNotesQuery {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportBackupRequest {
    workspace_id: String,
    scene_id: String,
    backup: VaultExport,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportAllBackupRequest {
    workspace_id: String,
    scene_id: String,
    backup: VaultExportBundle,
}

async fn export_notes_backup(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ExportNotesQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let backup = scoped
        .export_notebook(&query.notebook_id)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "backup": backup })))
}

/// Export every notebook in the workspace as a single archival bundle.
async fn export_notes_all(
    State(state): State<Arc<HostState>>,
    Query(query): Query<ExportAllNotesQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &query.scene_id, false)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes.scoped(&query.workspace_id).map_err(notes_api_error)?;
    let notebooks = scoped.export_all_notebooks().map_err(notes_api_error)?;
    Ok(Json(json!({
        "backup": {
            "schemaVersion": 1,
            "notebooks": notebooks,
        }
    })))
}

async fn import_notes_backup(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ImportBackupRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let notebook = scoped
        .import_export(request.backup)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "notebook": notebook })))
}

/// Restore every notebook from a workspace-level backup bundle.
async fn import_notes_all_backup(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ImportAllBackupRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let notebooks = scoped
        .import_all_export(request.backup)
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "notebooks": notebooks })))
}
