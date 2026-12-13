//! Shared scene authorization, workspace query and HTTP errors for Notes storage.
use super::{plugin_api_error, HostState};
use crate::notes_vault::NotesError;
use axum::{http::StatusCode, Json};
use serde::Deserialize;
use serde_json::Value;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ExportAllNotesQuery {
    pub(super) workspace_id: String,
    pub(super) scene_id: String,
}

pub(super) fn ensure_notes_authorized(
    state: &HostState,
    scene_id: &str,
    _write: bool,
) -> Result<(), (StatusCode, Json<Value>)> {
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    let notes = registry
        .execution_plugin(scene_id, "com.zicode.notes")
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| {
            plugin_api_error(
                StatusCode::FORBIDDEN,
                "plugin_not_enabled",
                "Notes is not enabled in this scene",
            )
        })?;
    if !notes
        .permission_grants
        .get("storage.plugin")
        .copied()
        .unwrap_or(false)
    {
        return Err(plugin_api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "Notes storage permission is not granted",
        ));
    }
    Ok(())
}

pub(super) fn notes_unavailable() -> (StatusCode, Json<Value>) {
    notes_api_error(NotesError {
        code: "storage_unavailable",
        message: "Notes vault is unavailable".into(),
    })
}

pub(super) fn notes_api_error(error: NotesError) -> (StatusCode, Json<Value>) {
    let status = match error.code {
        "invalid_parameters" => StatusCode::BAD_REQUEST,
        "notebook_not_found" | "note_not_found" | "attachment_not_found" => StatusCode::NOT_FOUND,
        "version_conflict" | "conflict" | "notes_storage_busy" | "notebook_order_changed" => {
            StatusCode::CONFLICT
        }
        "payload_too_large" | "quota_exceeded" => StatusCode::PAYLOAD_TOO_LARGE,
        "permission_denied" => StatusCode::FORBIDDEN,
        "capture_blocked" => StatusCode::FORBIDDEN,
        "capture_failed" => StatusCode::BAD_GATEWAY,
        _ => StatusCode::INTERNAL_SERVER_ERROR,
    };
    plugin_api_error(status, error.code, &error.message)
}
