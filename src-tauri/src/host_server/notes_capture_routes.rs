//! Notes web imports. Preview and save share the same storage and network grants.
mod source;
#[cfg(test)]
mod tests;

use super::{
    ensure_notes_authorized, notes_api_error, notes_unavailable, plugin_api_error, HostState,
};
use crate::notes_vault::{content_hash, now_iso, NoteSource};
use axum::{extract::State, http::StatusCode, routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use source::{fetch_capture_source, CapturedPage};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route("/v2/notes/capture", post(capture_note))
        .route("/v2/notes/capture-preview", post(capture_preview_note))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptureNoteRequest {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    url: String,
    #[serde(default)]
    title: Option<String>,
    #[serde(default)]
    tags: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapturePreviewRequest {
    workspace_id: String,
    scene_id: String,
    url: String,
}

fn ensure_notes_network_permission(
    state: &HostState,
    scene_id: &str,
) -> Result<(), (StatusCode, Json<Value>)> {
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    let granted = registry
        .execution_plugin(scene_id, "com.zicode.notes")
        .filter(|plugin| plugin.enabled)
        .and_then(|plugin| plugin.permission_grants.get("network.fetch").copied())
        .unwrap_or(false);
    if !granted {
        return Err(plugin_api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "Grant Notes network access in Plugin Manager before capturing a web page",
        ));
    }
    Ok(())
}

async fn capture_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<CaptureNoteRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    ensure_notes_network_permission(&state, &request.scene_id)?;
    let captured = fetch_capture_source(&request.url)
        .await
        .map_err(notes_api_error)?;
    save_capture(&state, request, captured)
}

fn save_capture(
    state: &HostState,
    request: CaptureNoteRequest,
    captured: CapturedPage,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let hash = content_hash(&captured.markdown);
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    if let Some(existing) = scoped
        .find_source_duplicate(&hash)
        .map_err(notes_api_error)?
    {
        return Ok(Json(json!({
            "duplicate": true,
            "note": existing,
        })));
    }
    let title = request
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(&captured.title);
    let mut tags = request.tags;
    if !tags.iter().any(|tag| tag == "web-clip") {
        tags.push("web-clip".into());
    }
    let note = scoped
        .create_note(
            &request.notebook_id,
            title,
            &captured.markdown,
            tags,
            Some("🌐".to_string()),
            Some(NoteSource {
                document_revision: None,
                url: captured.final_url,
                captured_at: now_iso(),
                content_hash: hash,
                author: captured.author,
                published_at: captured.published_at,
                site_name: captured.site_name,
                image: captured.image,
            }),
        )
        .map_err(notes_api_error)?;
    Ok(Json(json!({ "duplicate": false, "note": note })))
}

async fn capture_preview_note(
    State(state): State<Arc<HostState>>,
    Json(request): Json<CapturePreviewRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_notes_authorized(&state, &request.scene_id, true)?;
    ensure_notes_network_permission(&state, &request.scene_id)?;
    let captured = fetch_capture_source(&request.url)
        .await
        .map_err(notes_api_error)?;
    let hash = content_hash(&captured.markdown);
    let notes = state.notes.lock().map_err(|_| notes_unavailable())?;
    let scoped = notes
        .scoped(&request.workspace_id)
        .map_err(notes_api_error)?;
    let duplicate = scoped
        .find_source_duplicate(&hash)
        .map_err(notes_api_error)?
        .is_some();
    Ok(Json(json!({
        "title": captured.title,
        "markdown": captured.markdown,
        "finalUrl": captured.final_url,
        "author": captured.author,
        "publishedAt": captured.published_at,
        "siteName": captured.site_name,
        "image": captured.image,
        "duplicate": duplicate,
    })))
}
