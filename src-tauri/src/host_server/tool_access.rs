use super::{host_data_error, HostState};
use crate::metadata_store::tool_access::Mutation;
use serde_json::{json, Value};
#[cfg(test)]
mod tests;

pub(super) async fn dispatch(
    state: &HostState,
    request_id: &str,
    operation: &str,
    frame: &Value,
) -> Result<Value, (&'static str, String)> {
    let scope = |name| {
        frame
            .get(name)
            .and_then(Value::as_str)
            .map(str::to_owned)
            .ok_or((
                "tool_access_invalid_scope",
                "A scene and registered workspace are required".into(),
            ))
    };
    let scene = scope("sceneId")?;
    let workspace = scope("workspaceId")?;
    state
        .data
        .workspace_root_path(&workspace)
        .map_err(host_data_error)?;
    if frame.get("schemaVersion").and_then(Value::as_u64) != Some(1) {
        return Err((
            "tool_access_incompatible",
            "Unsupported tool-access schema".into(),
        ));
    }
    if operation == "tool_filter_presets" {
        use crate::metadata_store::tool_access::FilterRequest;
        let request = frame
            .get("request")
            .cloned()
            .and_then(|value| serde_json::from_value::<FilterRequest>(value).ok())
            .ok_or((
                "tool_filter_presets_invalid",
                "Invalid filter preset request".into(),
            ))?;
        let metadata = state.tool_access.clone();
        let presets = tokio::task::spawn_blocking(move || {
            let mut store = metadata
                .lock()
                .map_err(|_| "tool_filter_presets_unavailable")?;
            store.tool_filter_presets(&scene, &workspace, request)
        })
        .await
        .map_err(|_| {
            (
                "tool_filter_presets_unavailable",
                "Could not open filter presets".into(),
            )
        })?
        .map_err(|code| (code, "Could not load or save filter presets".into()))?;
        return Ok(
            json!({"type":"host_response","operation":operation,"requestId":request_id,"presets":presets}),
        );
    }
    let mutation = if operation == "tool_access_mutate" {
        Some(
            serde_json::from_value::<Mutation>(frame.get("mutation").cloned().ok_or((
                "tool_access_invalid_mutation",
                "Mutation is required".into(),
            ))?)
            .map_err(|_| {
                (
                    "tool_access_invalid_mutation",
                    "Unsupported tool-access mutation".into(),
                )
            })?,
        )
    } else {
        None
    };
    let metadata = state.tool_access.clone();
    let remove_unavailable = matches!(&mutation, Some(Mutation::FavoriteRemoveUnavailable { .. }));
    let plugins = state.plugins.clone();
    let access = tokio::task::spawn_blocking(move || {
        // Keep registry validation and scoped storage mutation in one critical section.
        let _registry = match mutation.as_ref() {
            Some(Mutation::FavoriteRemoveUnavailable {
                id,
                catalog_revision,
                ..
            }) => {
                let registry = plugins
                    .lock()
                    .map_err(|_| "tool_access_storage_unavailable")?;
                if registry.manual_revision(&scene) != *catalog_revision
                    || !registry.can_remove_unavailable_favorite(id)
                {
                    return Err("tool_access_changed".into());
                }
                Some(registry)
            }
            _ => None,
        };
        let mut store = metadata
            .lock()
            .map_err(|_| "tool_access_storage_unavailable")?;
        match mutation {
            Some(mutation) => store.mutate_tool_access(&scene, &workspace, mutation),
            None => store.read_tool_access(&scene, &workspace),
        }
    })
    .await
    .map_err(|_| {
        (
            "tool_access_failed",
            "tool_access_storage_unavailable".into(),
        )
    })?
    .map_err(|message| {
        let code = if remove_unavailable && message == "tool_access_changed" {
            "tool_access_changed"
        } else {
            "tool_access_failed"
        };
        (code, message)
    })?;
    Ok(json!({"type":"host_response","operation":operation,"requestId":request_id,"access":access}))
}
