//! Read saved ID Photo outputs without giving a package access to its originals.
use super::*;
use crate::idphoto::output;
use std::{
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

pub(super) const PACKAGE_ID: &str = "com.zicode.idphoto.history";
const LEGACY_ID: &str = "com.zicode.idphoto";
const PACKAGE_DIGEST: &[&str] =
    &["87ad55b803d08f5df3571a5d7224319b9671c77b8d6f1154433c0ff0edc35e56"];

type ApiError = (StatusCode, Json<Value>);

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new().route("/v2/idphoto/history", get(builtin_history))
}

fn denied(code: &'static str, message: &str) -> ApiError {
    plugin_api_error(StatusCode::FORBIDDEN, code, message)
}

fn unavailable() -> ApiError {
    plugin_api_error(
        StatusCode::SERVICE_UNAVAILABLE,
        "idphoto_history_unavailable",
        "",
    )
}

fn check_legacy(registry: &PluginRegistry, scene: &str) -> Result<(), ApiError> {
    let plugin = registry
        .execution_plugin(scene, LEGACY_ID)
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| denied("plugin_not_enabled", "ID Photo is not enabled"))?;
    if plugin.permission_grants.get("storage.plugin") != Some(&true) {
        return Err(denied(
            "permission_denied",
            "ID Photo storage permission is not granted",
        ));
    }
    Ok(())
}

pub(super) fn authorize_view(
    registry: &PluginRegistry,
    scene: &str,
    plugin: &str,
) -> Result<(), ApiError> {
    if plugin == PACKAGE_ID {
        if !registry.approved_workspace_view_source(scene, PACKAGE_ID, PACKAGE_DIGEST) {
            return Err(denied(
                "plugin_not_trusted",
                "The ID Photo history package is not approved",
            ));
        }
        check_legacy(registry, scene)?;
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct HistoryQuery {
    scene_id: String,
    workspace_id: String,
    file_name: Option<String>,
    offset: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    offset: Option<usize>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Preview {
    file_name: String,
}

#[derive(PartialEq, Eq)]
struct ReadScope {
    root: PathBuf,
    generation: uuid::Uuid,
    legacy: (uuid::Uuid, uuid::Uuid),
    package: Option<(uuid::Uuid, uuid::Uuid)>,
}

fn changed() -> ApiError {
    plugin_api_error(
        StatusCode::CONFLICT,
        "idphoto_history_changed",
        "Open ID Photo history again",
    )
}

fn current_scope(
    state: &HostState,
    scene: &str,
    workspace: &str,
    package: bool,
) -> Result<ReadScope, ApiError> {
    // Refuse unknown workspaces before allocating a lifecycle gate for their ID.
    state
        .data
        .workspace_root_path(workspace)
        .map_err(|_| plugin_api_error(StatusCode::BAD_REQUEST, "workspace_unavailable", ""))?;
    let gate = state
        .workspace_write_gates
        .gate(workspace)
        .map_err(|_| unavailable())?;
    let workspace_state = gate.lock().map_err(|_| unavailable())?;
    if workspace_state.closed {
        return Err(changed());
    }
    let registry = state.plugins.lock().map_err(|_| unavailable())?;
    let package = if package {
        authorize_view(&registry, scene, PACKAGE_ID)?;
        Some(registry.execution_revision(scene, PACKAGE_ID))
    } else {
        check_legacy(&registry, scene)?;
        None
    };
    let root = state
        .data
        .workspace_root_path(workspace)
        .map_err(|_| changed())?;
    Ok(ReadScope {
        root,
        generation: workspace_state.generation,
        legacy: registry.execution_revision(scene, LEGACY_ID),
        package,
    })
}

fn history_error(error: std::io::Error) -> ApiError {
    use std::io::ErrorKind;
    let (status, code) = match error.kind() {
        ErrorKind::InvalidInput => (StatusCode::BAD_REQUEST, "invalid_file_name"),
        ErrorKind::NotFound => (StatusCode::NOT_FOUND, "file_not_found"),
        ErrorKind::InvalidData => (StatusCode::UNPROCESSABLE_ENTITY, "idphoto_preview_invalid"),
        _ => (
            StatusCode::SERVICE_UNAVAILABLE,
            "idphoto_history_unavailable",
        ),
    };
    plugin_api_error(status, code, "Cannot read the saved ID Photo layout")
}

fn run_read(
    state: &HostState,
    query: &HistoryQuery,
    package: bool,
    cancelled: Option<&AtomicBool>,
) -> Result<Value, ApiError> {
    let scope = current_scope(state, &query.scene_id, &query.workspace_id, package)?;
    let check_cancelled = || {
        if cancelled.is_some_and(|flag| flag.load(Ordering::Acquire)) {
            Err(plugin_api_error(
                StatusCode::CONFLICT,
                "worker_cancelled",
                "ID Photo history read cancelled",
            ))
        } else {
            Ok(())
        }
    };
    check_cancelled()?;
    let result = read(
        &scope.root,
        query.file_name.as_deref(),
        query.offset.unwrap_or_default(),
    )?;
    check_cancelled()?;
    if scope != current_scope(state, &query.scene_id, &query.workspace_id, package)? {
        return Err(changed());
    }
    Ok(result)
}

fn read(root: &Path, file: Option<&str>, offset: usize) -> Result<Value, ApiError> {
    if let Some(file) = file {
        let bytes = output::preview(root, file).map_err(history_error)?;
        Ok(
            json!({ "fileName": file, "png": base64::engine::general_purpose::STANDARD.encode(bytes) }),
        )
    } else {
        let page = output::history(root, offset).map_err(history_error)?;
        serde_json::to_value(page).map_err(|_| unavailable())
    }
}

async fn builtin_history(
    State(state): State<Arc<HostState>>,
    Query(query): Query<HistoryQuery>,
) -> Result<Json<Value>, ApiError> {
    tokio::task::spawn_blocking(move || run_read(&state, &query, false, None).map(Json))
        .await
        .map_err(|_| unavailable())?
}

pub(super) fn handles(plugin: &str, capability: &str) -> bool {
    plugin == PACKAGE_ID
        && matches!(
            capability,
            "idphoto.history.list" | "idphoto.history.preview"
        )
}

pub(super) fn invoke(
    state: &HostState,
    request: &CapabilityInvokeRequest,
    desktop: bool,
    cancelled: &AtomicBool,
) -> Result<Json<Value>, ApiError> {
    if !desktop {
        return Err(denied(
            "desktop_only",
            "ID Photo history package requires the desktop View",
        ));
    }
    let invalid = |_| {
        plugin_api_error(
            StatusCode::BAD_REQUEST,
            "invalid_parameters",
            "Invalid ID Photo history input",
        )
    };
    // The regular View bridge may request result capture. These responses remain transient.
    let (file_name, offset) = if request.capability_id == "idphoto.history.preview" {
        let preview: Preview = serde_json::from_value(request.input.clone()).map_err(invalid)?;
        (Some(preview.file_name), None)
    } else {
        let list: List = serde_json::from_value(request.input.clone()).map_err(invalid)?;
        (None, list.offset)
    };
    let query = HistoryQuery {
        scene_id: request.scene_id.clone(),
        workspace_id: request.workspace_id.clone(),
        file_name,
        offset,
    };
    let result = run_read(state, &query, true, Some(cancelled))?;
    Ok(Json(json!({ "result": result })))
}

#[cfg(test)]
#[path = "idphoto_history_tests.rs"]
mod tests;
