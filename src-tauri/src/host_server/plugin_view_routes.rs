//! Serve declared external plugin View documents through the desktop Host.
use super::{plugin_api_error, HostState};
use crate::plugin_capabilities::CapabilityBroker;
use crate::plugin_registry::PluginRegistry;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    routing::get,
    Json, Router,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::Arc;

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new().route("/v2/plugin-views/source", get(read_plugin_view_source))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PluginViewQuery {
    scene_id: String,
    plugin_id: String,
    view_id: String,
}

async fn read_plugin_view_source(
    State(state): State<Arc<HostState>>,
    Query(query): Query<PluginViewQuery>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    let view_error = |message: String| {
        let (status, code) = if message.contains("not enabled") {
            (StatusCode::FORBIDDEN, "plugin_not_enabled")
        } else if message.contains("Unknown") || message.contains("does not declare") {
            (StatusCode::NOT_FOUND, "view_not_found")
        } else if message.contains("Built-in") {
            (StatusCode::BAD_REQUEST, "view_not_external")
        } else {
            (StatusCode::UNPROCESSABLE_ENTITY, "view_invalid")
        };
        plugin_api_error(status, code, &message)
    };
    let authorize_view = |registry: &PluginRegistry| {
        super::idphoto_history::authorize_view(registry, &query.scene_id, &query.plugin_id)?;
        super::finance_ledger_owner::session_view::authorize_view(
            registry,
            &query.scene_id,
            &query.plugin_id,
        )?;
        CapabilityBroker::authorize_watch_history_view(registry, &query.scene_id, &query.plugin_id)
            .map_err(|error| plugin_api_error(StatusCode::FORBIDDEN, error.code, &error.message))
    };
    let (snapshot, revision) = {
        let registry = state.plugins.lock().map_err(|_| {
            plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
        })?;
        authorize_view(&registry)?;
        (
            registry
                .view_snapshot(&query.scene_id, &query.plugin_id, &query.view_id)
                .map_err(view_error)?,
            registry.manual_revision(&query.scene_id),
        )
    };
    let read_snapshot = snapshot.clone();
    let document = tokio::task::spawn_blocking(move || read_snapshot.read())
        .await
        .map_err(|_| {
            plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "view_read_unavailable", "")
        })?
        .map_err(view_error)?;
    let registry = state.plugins.lock().map_err(|_| {
        plugin_api_error(StatusCode::SERVICE_UNAVAILABLE, "registry_unavailable", "")
    })?;
    authorize_view(&registry)?;
    let current = registry
        .view_snapshot(&query.scene_id, &query.plugin_id, &query.view_id)
        .map_err(view_error)?;
    if current != snapshot || registry.manual_revision(&query.scene_id) != revision {
        return Err(plugin_api_error(
            StatusCode::CONFLICT,
            "view_changed",
            "Reload the plugin view",
        ));
    }
    Ok(Json(json!({
        "schemaVersion": 1,
        "sceneId": query.scene_id,
        "catalogRevision": revision,
        "view": document,
    })))
}
