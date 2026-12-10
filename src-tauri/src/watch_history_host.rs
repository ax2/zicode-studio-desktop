//! Scoped access to existing Web Watch data for reviewed independent Views.
use super::{CapabilityBroker, CapabilityError, CapabilityInvocation};
use crate::{plugin_registry::PluginRegistry, web_watch};
use serde::Deserialize;
use serde_json::{json, Value};

pub(crate) const LEGACY_PLUGIN_ID: &str = "com.zicode.watch";
const PACKAGE_ID: &str = "com.zicode.watch.studio-package";
const HISTORY_CONTENT: &[&str] =
    &["a5097a32c0168d3949b2bc5c1ef6528099f0030e9d8a1330c80b71c1d09f42e0"];
const MANAGED_CONTENT: &[&str] =
    &["9c1bb625448008ca72154a163b707a663183e01fdb12cc4e78f13488fe626519"];

pub(crate) fn handles_host_operation(plugin: &str, capability: &str) -> bool {
    plugin == PACKAGE_ID && matches!(capability, "watch.list" | "watch.remove")
}

pub(crate) fn is_detached_package_operation(plugin: &str, capability: &str) -> bool {
    plugin == PACKAGE_ID && matches!(capability, "watch.check" | "watch.add" | "watch.update")
}

pub(crate) struct PackageAccess {
    pub(crate) manages_watches: bool,
    network: bool,
}

fn access(registry: &PluginRegistry, scene: &str) -> Result<PackageAccess, CapabilityError> {
    let manages_watches =
        registry.approved_workspace_view_source(scene, PACKAGE_ID, MANAGED_CONTENT);
    if !manages_watches
        && !registry.approved_workspace_view_source(scene, PACKAGE_ID, HISTORY_CONTENT)
    {
        return Err(CapabilityError::new(
            "plugin_not_trusted",
            "The Web Watch package source is not approved",
        ));
    }
    let legacy = registry
        .execution_plugin(scene, LEGACY_PLUGIN_ID)
        .filter(|plugin| {
            plugin.enabled && plugin.permission_grants.get("storage.plugin") == Some(&true)
        })
        .ok_or_else(|| {
            CapabilityError::new(
                "capability_unavailable",
                "Web Watch must have local storage access to show its history",
            )
        })?;
    let network = manages_watches
        && legacy.permission_grants.get("network.fetch") == Some(&true)
        && registry
            .execution_plugin(scene, PACKAGE_ID)
            .is_some_and(|plugin| plugin.permission_grants.get("network.fetch") == Some(&true));
    Ok(PackageAccess {
        manages_watches,
        network,
    })
}

pub(crate) fn authorize_package_operation(
    registry: &PluginRegistry,
    scene: &str,
    capability: &str,
) -> Result<PackageAccess, CapabilityError> {
    let access = access(registry, scene)?;
    if capability != "watch.list" && !access.manages_watches {
        return Err(CapabilityError::new(
            "capability_unavailable",
            "This Web Watch package only reads history",
        ));
    }
    if matches!(capability, "watch.add" | "watch.update" | "watch.check") && !access.network {
        return Err(CapabilityError::new(
            "permission_denied",
            "Allow network access for both Web Watch and its package to check public pages",
        ));
    }
    Ok(access)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WatchId {
    id: String,
}

fn parameters<T: serde::de::DeserializeOwned>(input: &Value) -> Result<T, CapabilityError> {
    serde_json::from_value(input.clone()).map_err(|_| {
        CapabilityError::new("invalid_parameters", "Invalid Web Watch operation input")
    })
}

impl CapabilityBroker {
    pub(crate) fn authorize_watch_history_view(
        registry: &PluginRegistry,
        scene: &str,
        plugin_id: &str,
    ) -> Result<(), CapabilityError> {
        if plugin_id == PACKAGE_ID {
            access(registry, scene)?;
        }
        Ok(())
    }

    pub(super) fn dispatch_watch_package(
        &self,
        registry: &PluginRegistry,
        invocation: &CapabilityInvocation,
    ) -> Result<Value, CapabilityError> {
        let operation = invocation.capability_id.as_str();
        let access = authorize_package_operation(registry, &invocation.scene_id, operation)?;
        let root = self.workspace_root(&invocation.workspace_id)?;
        match operation {
            "watch.list" => {
                let _: List = parameters(&invocation.input)?;
                let items = web_watch::list(&root)
                    .map_err(|error| CapabilityError::new("watch_history_unavailable", error))?;
                Ok(json!({ "items": items, "networkAllowed": access.network }))
            }
            "watch.remove" => {
                let input: WatchId = parameters(&invocation.input)?;
                let removed = web_watch::remove(&root, &input.id)
                    .map_err(|error| CapabilityError::new("remove_failed", error))?;
                Ok(json!({ "removed": removed, "id": input.id }))
            }
            _ => Err(CapabilityError::new(
                "capability_unavailable",
                "Web Watch operation is unavailable",
            )),
        }
    }
}
