//! Read-only Web Watch history for the approved standalone View.
use super::{CapabilityBroker, CapabilityError, CapabilityInvocation};
use crate::plugin_registry::PluginRegistry;
use serde::Deserialize;
use serde_json::{json, Value};

const PLUGIN_ID: &str = "com.zicode.watch.studio-package";
const CAPABILITY: &str = "watch.list";
const APPROVED_CONTENT: &[&str] =
    &["a5097a32c0168d3949b2bc5c1ef6528099f0030e9d8a1330c80b71c1d09f42e0"];

pub(super) fn handles_host_operation(plugin: &str, capability: &str) -> bool {
    plugin == PLUGIN_ID && capability == CAPABILITY
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {}

fn authorize_history(registry: &PluginRegistry, scene: &str) -> Result<(), CapabilityError> {
    if !registry.approved_workspace_view_source(scene, PLUGIN_ID, APPROVED_CONTENT) {
        return Err(CapabilityError::new(
            "plugin_not_trusted",
            "The Web Watch history package is not approved",
        ));
    }
    // The separately approved package must respect the original Watch storage grant.
    let legacy_allowed = registry
        .execution_plugin(scene, "com.zicode.watch")
        .is_some_and(|plugin| {
            plugin.enabled && plugin.permission_grants.get("storage.plugin") == Some(&true)
        });
    if !legacy_allowed {
        return Err(CapabilityError::new(
            "capability_unavailable",
            "Web Watch must have local storage access to show its history",
        ));
    }
    Ok(())
}

impl CapabilityBroker {
    pub(crate) fn authorize_watch_history_view(
        registry: &PluginRegistry,
        scene: &str,
        plugin_id: &str,
    ) -> Result<(), CapabilityError> {
        if plugin_id == PLUGIN_ID {
            authorize_history(registry, scene)?;
        }
        Ok(())
    }

    pub(super) fn dispatch_watch_history(
        &self,
        registry: &PluginRegistry,
        invocation: &CapabilityInvocation,
    ) -> Result<Value, CapabilityError> {
        authorize_history(registry, &invocation.scene_id)?;
        let _: List = serde_json::from_value(invocation.input.clone())
            .map_err(|_| CapabilityError::new("invalid_parameters", "History takes no input"))?;
        let root = self.workspace_root(&invocation.workspace_id)?;
        let items = crate::web_watch::list(&root)
            .map_err(|error| CapabilityError::new("watch_history_unavailable", error))?;
        Ok(json!({ "items": items, "networkAllowed": false }))
    }
}
