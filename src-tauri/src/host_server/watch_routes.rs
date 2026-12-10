//! HTTP routes for workspace-scoped web watches.
use super::*;
use crate::plugin_capabilities::detached_worker::Invocation;
use crate::web_watch;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

pub(super) const WATCH_PLUGIN_ID: &str = "com.zicode.watch";
type WatchApiError = (StatusCode, Json<Value>);

pub(super) fn watch_package_api_error(error: CapabilityError) -> WatchApiError {
    let status = match error.code {
        "permission_denied" => StatusCode::FORBIDDEN,
        "capability_changed" => StatusCode::CONFLICT,
        "add_failed" | "update_failed" => StatusCode::BAD_REQUEST,
        _ => return capability_api_error(error),
    };
    plugin_api_error(status, error.code, &error.message)
}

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

enum WatchAccess {
    Local,
    Network,
}

fn ensure_watch_authorized(
    state: &HostState,
    scene_id: &str,
    access: WatchAccess,
) -> Result<bool, (StatusCode, Json<Value>)> {
    let registry = watch_registry(state)?;
    watch_registry_access(&registry, scene_id, access)
}

fn watch_registry(
    state: &HostState,
) -> Result<std::sync::MutexGuard<'_, PluginRegistry>, WatchApiError> {
    state
        .plugins
        .lock()
        .map_err(|_| plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", ""))
}

fn watch_registry_access(
    registry: &PluginRegistry,
    scene_id: &str,
    access: WatchAccess,
) -> Result<bool, WatchApiError> {
    let plugin = registry
        .execution_plugin(scene_id, WATCH_PLUGIN_ID)
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| {
            plugin_api_error(
                StatusCode::FORBIDDEN,
                "plugin_not_enabled",
                "Web Watch is not enabled in this scene",
            )
        })?;
    if plugin.permission_grants.get("storage.plugin") != Some(&true) {
        return Err(plugin_api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "Web Watch storage permission is not granted",
        ));
    }
    let network_allowed = plugin.permission_grants.get("network.fetch") == Some(&true);
    if matches!(access, WatchAccess::Network) && !network_allowed {
        return Err(plugin_api_error(
            StatusCode::FORBIDDEN,
            "permission_denied",
            "Web Watch network permission is not granted",
        ));
    }
    Ok(network_allowed)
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
    let network_allowed = ensure_watch_authorized(&state, &query.scene_id, WatchAccess::Local)?;
    let workspace_root = watch_workspace_root(&state, &query.workspace_id)?;
    let items = crate::web_watch::list(&workspace_root).map_err(|error| {
        plugin_api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "watch_history_unavailable",
            &error,
        )
    })?;
    Ok(Json(
        json!({ "items": items, "networkAllowed": network_allowed }),
    ))
}

pub(super) async fn add_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<AddWatchRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id, WatchAccess::Network)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let item = crate::web_watch::add(&workspace_root, &request.name, &request.url)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "add_failed", &error))?;
    Ok(Json(json!({ "item": item })))
}

pub(super) async fn update_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<UpdateWatchRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id, WatchAccess::Network)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let item = crate::web_watch::update(&workspace_root, &request.id, &request.name, &request.url)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "update_failed", &error))?;
    Ok(Json(json!({ "item": item })))
}

pub(super) async fn check_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<WatchIdRequest>,
) -> Result<Json<Value>, WatchApiError> {
    let fetch_state = state.clone();
    run_watch_check(state, request, move |url| {
        fetch_watch_page(&fetch_state, url)
    })
    .await
}

struct WatchCheckScope {
    scene_id: String,
    workspace_id: String,
    root: PathBuf,
    workspace_generation: uuid::Uuid,
    execution_revision: (uuid::Uuid, uuid::Uuid),
}

fn watch_scope_changed() -> WatchApiError {
    plugin_api_error(
        StatusCode::CONFLICT,
        "watch_scope_changed",
        "The watch workspace or authorization changed. Check again.",
    )
}

pub(super) fn watch_workspace_gate(
    state: &HostState,
    workspace_id: &str,
) -> Result<Arc<Mutex<WorkspaceWriteState>>, WatchApiError> {
    // A request for an unregistered ID must not reserve a write gate.
    watch_workspace_root(state, workspace_id)?;
    state
        .workspace_write_gates
        .gate(workspace_id)
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "workspace_unavailable"))
}

pub(super) fn lock_watch_workspace(
    gate: &Mutex<WorkspaceWriteState>,
) -> Result<std::sync::MutexGuard<'_, WorkspaceWriteState>, WatchApiError> {
    let workspace = gate
        .lock()
        .map_err(|_| api_error(StatusCode::SERVICE_UNAVAILABLE, "workspace_unavailable"))?;
    if workspace.closed {
        return Err(watch_scope_changed());
    }
    Ok(workspace)
}

fn with_current_watch_scope<T>(
    state: &HostState,
    scope: &WatchCheckScope,
    action: impl FnOnce(&PluginRegistry) -> Result<T, WatchApiError>,
) -> Result<T, WatchApiError> {
    let unavailable = || api_error(StatusCode::SERVICE_UNAVAILABLE, "workspace_unavailable");
    // The captured workspace already has a gate, even after it is closed or removed.
    // Keep the gate through the commit so the same workspace cannot reopen.
    let gate = state
        .workspace_write_gates
        .gate(&scope.workspace_id)
        .map_err(|_| unavailable())?;
    let workspace = lock_watch_workspace(&gate)?;
    if workspace.generation != scope.workspace_generation {
        return Err(watch_scope_changed());
    }
    let registry = watch_registry(state)?;
    watch_registry_access(&registry, &scope.scene_id, WatchAccess::Network)?;
    let roots = state.data.workspace_roots();
    let roots = roots.read().map_err(|_| unavailable())?;
    if roots.get(&scope.workspace_id) != Some(&scope.root)
        || registry.execution_revision(&scope.scene_id, WATCH_PLUGIN_ID) != scope.execution_revision
    {
        return Err(watch_scope_changed());
    }
    action(&registry)
}

fn watch_check_failed(error: String) -> WatchApiError {
    plugin_api_error(StatusCode::BAD_REQUEST, "check_failed", &error)
}

async fn run_watch_check(
    state: Arc<HostState>,
    request: WatchIdRequest,
    fetch: impl FnOnce(&reqwest::Url) -> Result<(Vec<u8>, Option<String>), String> + Send + 'static,
) -> Result<Json<Value>, WatchApiError> {
    ensure_watch_authorized(&state, &request.scene_id, WatchAccess::Network)?;
    let scope = {
        let gate = watch_workspace_gate(&state, &request.workspace_id)?;
        let workspace = lock_watch_workspace(&gate)?;
        let registry = watch_registry(&state)?;
        watch_registry_access(&registry, &request.scene_id, WatchAccess::Network)?;
        WatchCheckScope {
            scene_id: request.scene_id.clone(),
            workspace_id: request.workspace_id.clone(),
            root: watch_workspace_root(&state, &request.workspace_id)?,
            workspace_generation: workspace.generation,
            execution_revision: registry.execution_revision(&request.scene_id, WATCH_PLUGIN_ID),
        }
    };
    let result = tokio::task::spawn_blocking(move || {
        let before = with_current_watch_scope(&state, &scope, |_| {
            web_watch::prepare_check(&scope.root, &request.id).map_err(watch_check_failed)
        })?;

        // Resolving and fetching the URL can block, and must run without any of the scope locks.
        let url = web_watch::validate_url(&before.url).map_err(watch_check_failed)?;
        let (bytes, title) = fetch(&url).map_err(watch_check_failed)?;
        with_current_watch_scope(&state, &scope, |_| {
            web_watch::record_check(&scope.root, &before, &bytes, title).map_err(watch_check_failed)
        })
    })
    .await
    .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "check_failed"))??;
    Ok(Json(serde_json::to_value(result).map_err(|_| {
        api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Cannot serialize watch result",
        )
    })?))
}

#[cfg(test)]
pub(super) type WatchFetch =
    Arc<dyn Fn(&reqwest::Url) -> Result<(Vec<u8>, Option<String>), String> + Send + Sync>;

fn fetch_watch_page(
    _state: &HostState,
    url: &reqwest::Url,
) -> Result<(Vec<u8>, Option<String>), String> {
    #[cfg(test)]
    {
        let fetch = _state.watch_fetch.lock().unwrap().clone();
        if let Some(fetch) = fetch {
            return fetch(url);
        }
    }
    web_watch::fetch_page(url)
}

enum WatchAction {
    Check(String),
    Set {
        id: Option<String>,
        name: String,
        url: String,
    },
}

enum PreparedWatchAction {
    Check {
        before: web_watch::WatchItem,
        bytes: Vec<u8>,
        title: Option<String>,
    },
    Set {
        id: Option<String>,
        target: web_watch::PreparedWatchTarget,
    },
}

impl PreparedWatchAction {
    fn apply(self, root: &Path) -> Result<Value, CapabilityError> {
        match self {
            Self::Check {
                before,
                bytes,
                title,
            } => {
                let result = web_watch::record_check(root, &before, &bytes, title)
                    .map_err(|message| CapabilityError::new("check_failed", message))?;
                serde_json::to_value(result).map_err(|error| {
                    CapabilityError::new("serialization_failed", error.to_string())
                })
            }
            Self::Set { id, target } => {
                let item = if let Some(id) = id {
                    web_watch::update_prepared(root, &id, target)
                        .map_err(|message| CapabilityError::new("update_failed", message))?
                } else {
                    web_watch::add_prepared(root, target)
                        .map_err(|message| CapabilityError::new("add_failed", message))?
                };
                Ok(json!({ "item": item }))
            }
        }
    }
}

pub(super) fn run_watch_capability(
    state: &HostState,
    job: Invocation,
    cancelled: &AtomicBool,
    authorize: impl Fn(&PluginRegistry) -> Result<(), WatchApiError>,
) -> Result<Value, WatchApiError> {
    let (call, root, workspace_generation, execution_revision) = job.watch_scope();
    let scope = WatchCheckScope {
        scene_id: call.scene_id.clone(),
        workspace_id: call.workspace_id.clone(),
        root: root.to_path_buf(),
        workspace_generation,
        execution_revision,
    };
    // The detached broker validated the fields against the registered capability.
    let text = |key| {
        call.input[key]
            .as_str()
            .expect("Watch input was validated")
            .to_owned()
    };
    let action = match call.capability_id.as_str() {
        "watch.check" => WatchAction::Check(text("id")),
        "watch.add" | "watch.update" => WatchAction::Set {
            id: (call.capability_id == "watch.update").then(|| text("id")),
            name: text("name"),
            url: text("url"),
        },
        _ => unreachable!("Only detached Web Watch operations enter this path"),
    };
    let check_failed =
        |message| capability_api_error(CapabilityError::new("check_failed", message));
    let authorize_job = |registry: &PluginRegistry, job: &Invocation| {
        authorize(registry)?;
        job.recheck_watch_package(registry)
            .map_err(watch_package_api_error)?;
        if cancelled.load(Ordering::Acquire) {
            return Err(capability_api_error(CapabilityError::new(
                "worker_cancelled",
                "Plugin call was cancelled before writing",
            )));
        }
        Ok(())
    };
    let mut job = Some(job);
    let result = (|| {
        let before = with_current_watch_scope(state, &scope, |registry| {
            authorize_job(registry, job.as_ref().expect("Watch operation is pending"))?;
            match &action {
                WatchAction::Check(id) => web_watch::prepare_check(&scope.root, id)
                    .map(Some)
                    .map_err(check_failed),
                WatchAction::Set { .. } => Ok(None),
            }
        })?;
        // DNS and any HTTP fetch run outside the workspace, registry and broker locks.
        let prepared = match action {
            WatchAction::Check(_) => {
                let before = before.expect("Watch check loaded the saved target");
                let url = web_watch::validate_url(&before.url).map_err(check_failed)?;
                let (bytes, title) = fetch_watch_page(state, &url).map_err(check_failed)?;
                PreparedWatchAction::Check {
                    before,
                    bytes,
                    title,
                }
            }
            WatchAction::Set { id, name, url } => {
                let code = if id.is_some() {
                    "update_failed"
                } else {
                    "add_failed"
                };
                let target = web_watch::prepare_target(&name, &url).map_err(|message| {
                    watch_package_api_error(CapabilityError::new(code, message))
                })?;
                PreparedWatchAction::Set { id, target }
            }
        };
        with_current_watch_scope(state, &scope, |registry| {
            authorize_job(registry, job.as_ref().expect("Watch operation is pending"))?;
            let mut broker = state.capability_broker.lock().map_err(|_| {
                api_error(
                    StatusCode::SERVICE_UNAVAILABLE,
                    "capability_broker_unavailable",
                )
            })?;
            broker
                .finish_watch_invocation(
                    registry,
                    job.take().expect("Write back once"),
                    cancelled,
                    || prepared.apply(&scope.root),
                )
                .map_err(watch_package_api_error)
        })
    })();
    if let (Some(job), Err((_, response))) = (job, &result) {
        if let Ok(mut broker) = state.capability_broker.lock() {
            let code = response.0["error"]["code"]
                .as_str()
                .unwrap_or("capability_unavailable");
            broker.fail_detached(&job, code);
        }
    }
    result
}

pub(super) async fn remove_watch_http(
    State(state): State<Arc<HostState>>,
    Json(request): Json<WatchIdRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    ensure_watch_authorized(&state, &request.scene_id, WatchAccess::Local)?;
    let workspace_root = watch_workspace_root(&state, &request.workspace_id)?;
    let removed = crate::web_watch::remove(&workspace_root, &request.id)
        .map_err(|error| plugin_api_error(StatusCode::BAD_REQUEST, "remove_failed", &error))?;
    Ok(Json(json!({ "removed": removed, "id": request.id })))
}

#[cfg(test)]
mod tests;
