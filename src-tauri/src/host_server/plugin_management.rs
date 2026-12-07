//! Desktop plugin registry, authorization and lifecycle routes.

use super::*;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PluginEnablementRequest {
    scene_id: String,
    plugin_id: String,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ActivateReviewedPluginRequest {
    scene_id: String,
    plugin_id: String,
    review: crate::plugin_registry::PluginActivationReview,
    grants: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PluginPermissionRequest {
    scene_id: String,
    plugin_id: String,
    permission: String,
    granted: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct PluginUninstallRequest {
    plugin_id: String,
}

pub(super) async fn list_plugins(
    State(state): State<Arc<HostState>>,
    Query(query): Query<PluginsQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    let plugins = if query.summary {
        registry.list_summary(&query.scene_id)
    } else {
        registry
            .list(&query.scene_id)
            .iter()
            .map(|plugin| json!(plugin))
            .collect::<Vec<_>>()
    };
    Ok(Json(json!({
        "schemaVersion": 1,
        "sceneId": query.scene_id,
        "plugins": plugins,
        "diagnostics": registry.diagnostics(),
    })))
}

fn invalidate_plugin_management_grants(state: &HostState, plugin_id: &str) {
    state.archive_page_cursors.invalidate_plugin(plugin_id);
    if let Ok(mut grants) = state.model_generation_grants.lock() {
        grants.invalidate_plugin(plugin_id);
    }
    if let Ok(mut grants) = state.http_get_grants.lock() {
        grants.invalidate_plugin(plugin_id);
    }
}

pub(super) async fn set_plugin_enablement(
    State(state): State<Arc<HostState>>,
    Json(request): Json<PluginEnablementRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    {
        let mut registry = state.plugins.lock().map_err(|_| {
            plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
        })?;
        registry
            .set_enabled(&request.scene_id, &request.plugin_id, request.enabled)
            .map_err(|message| {
                plugin_api_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "enablement_rejected",
                    &message,
                )
            })?;
    }
    invalidate_plugin_management_grants(&state, &request.plugin_id);
    if !request.enabled {
        if let Err(code) = plugin_task_center::revoke_plugin_tasks(
            state.clone(),
            request.plugin_id.clone(),
            Some(request.scene_id.clone()),
        )
        .await
        {
            log::warn!("[plugin-tasks] disable state update failed: {code}");
        }
    }
    Ok(Json(json!({
        "pluginId": request.plugin_id,
        "sceneId": request.scene_id,
        "enabled": request.enabled,
    })))
}

pub(super) async fn activate_reviewed_plugin(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ActivateReviewedPluginRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    state
        .plugins
        .lock()
        .map_err(|_| plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", ""))?
        .activate_reviewed(
            &request.scene_id,
            &request.plugin_id,
            &request.review,
            &request.grants,
        )
        .map_err(|message| {
            plugin_api_error(
                StatusCode::UNPROCESSABLE_ENTITY,
                "activation_rejected",
                &message,
            )
        })?;
    invalidate_plugin_management_grants(&state, &request.plugin_id);
    Ok(Json(json!({
        "pluginId": request.plugin_id,
        "sceneId": request.scene_id,
        "enabled": true,
    })))
}

pub(super) async fn set_plugin_permission(
    State(state): State<Arc<HostState>>,
    Json(request): Json<PluginPermissionRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    {
        let mut registry = state.plugins.lock().map_err(|_| {
            plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
        })?;
        registry
            .set_permission(
                &request.scene_id,
                &request.plugin_id,
                &request.permission,
                request.granted,
            )
            .map_err(|message| {
                plugin_api_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "permission_rejected",
                    &message,
                )
            })?;
    }
    invalidate_plugin_management_grants(&state, &request.plugin_id);
    if !request.granted {
        if let Err(code) = plugin_task_center::revoke_plugin_tasks(
            state.clone(),
            request.plugin_id.clone(),
            Some(request.scene_id.clone()),
        )
        .await
        {
            log::warn!("[plugin-tasks] permission state update failed: {code}");
        }
    }
    Ok(Json(json!({
        "pluginId": request.plugin_id,
        "sceneId": request.scene_id,
        "permission": request.permission,
        "granted": request.granted,
    })))
}

pub(super) async fn reload_plugins(
    State(state): State<Arc<HostState>>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let (reload_result, changed, diagnostics) = {
        let mut registry = state.plugins.lock().map_err(|_| {
            plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
        })?;
        let before = registry.installed_execution_revisions();
        let reload_result = registry.reload_developer_plugins();
        let after = registry.installed_execution_revisions();
        let changed = before
            .into_iter()
            .filter_map(|(plugin_id, revision)| {
                (after.get(&plugin_id) != Some(&revision)).then_some(plugin_id)
            })
            .collect::<Vec<_>>();
        (reload_result, changed, registry.diagnostics().to_vec())
    };
    for plugin_id in changed {
        state.archive_page_cursors.invalidate_plugin(&plugin_id);
        if let Ok(mut grants) = state.model_generation_grants.lock() {
            grants.invalidate_plugin(&plugin_id);
        }
        if let Ok(mut grants) = state.http_get_grants.lock() {
            grants.invalidate_plugin(&plugin_id);
        }
        if let Err(code) =
            plugin_task_center::revoke_plugin_tasks(state.clone(), plugin_id, None).await
        {
            log::warn!("[plugin-tasks] reload state update failed: {code}");
        }
    }
    reload_result.map_err(|message| {
        plugin_api_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            "plugin_reload_failed",
            &message,
        )
    })?;
    Ok(Json(json!({
        "reloaded": true,
        "diagnostics": diagnostics,
    })))
}

pub(super) async fn uninstall_plugin(
    State(state): State<Arc<HostState>>,
    Json(request): Json<PluginUninstallRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    {
        let mut registry = state.plugins.lock().map_err(|_| {
            plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
        })?;
        registry
            .uninstall_developer(&request.plugin_id)
            .map_err(|message| {
                plugin_api_error(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "uninstall_rejected",
                    &message,
                )
            })?;
    }
    state
        .archive_page_cursors
        .invalidate_plugin(&request.plugin_id);
    if let Ok(mut grants) = state.model_generation_grants.lock() {
        grants.invalidate_plugin(&request.plugin_id);
    }
    if let Ok(mut grants) = state.http_get_grants.lock() {
        grants.invalidate_plugin(&request.plugin_id);
    }
    if let Err(code) =
        plugin_task_center::revoke_plugin_tasks(state.clone(), request.plugin_id.clone(), None)
            .await
    {
        log::warn!("[plugin-tasks] uninstall state update failed: {code}");
    }
    Ok(Json(json!({
        "pluginId": request.plugin_id,
        "uninstalled": true,
        "dataPreserved": true,
    })))
}
