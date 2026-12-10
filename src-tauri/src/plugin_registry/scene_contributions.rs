//! Read-only views of the plugin contributions available in a scene.
use super::{resource_input_types, validate_scene_id, InstalledPlugin, PluginRegistry};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginCapabilityDescriptor {
    pub plugin_id: String,
    pub id: String,
    pub title: String,
    pub input_schema: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_input_max: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_input_min: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_input_labels: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resource_input_mime_types: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_profile: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub output_schema: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_result_bytes: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginPiToolDescriptor {
    pub plugin_id: String,
    pub name: String,
    pub title: String,
    pub description: String,
    pub capability: String,
    pub input_schema: Value,
}

impl PluginRegistry {
    fn plugin_tools_enabled(&self, scene_id: &str, plugin: &InstalledPlugin) -> bool {
        // Both Web Watch tools read or validate public URLs. Network permission
        // can be off while the built-in view still lists local check history.
        self.plugin_enabled(scene_id, plugin)
            && (plugin.manifest.id != "com.zicode.watch"
                || (self.plugin_permission_granted(scene_id, plugin, "storage.plugin")
                    && self.plugin_permission_granted(scene_id, plugin, "network.fetch")))
    }

    pub fn capabilities(&self, scene_id: &str) -> Vec<PluginCapabilityDescriptor> {
        self.plugins
            .values()
            .filter(|plugin| self.plugin_tools_enabled(scene_id, plugin))
            .flat_map(|plugin| {
                let plugin_id = plugin.manifest.id.clone();
                plugin
                    .manifest
                    .contributes
                    .get("capabilities")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(move |value| {
                        Some(PluginCapabilityDescriptor {
                            plugin_id: plugin_id.clone(),
                            id: value.get("id")?.as_str()?.to_string(),
                            title: value
                                .get("title")
                                .and_then(Value::as_str)
                                .unwrap_or_else(|| {
                                    value.get("id").and_then(Value::as_str).unwrap_or("")
                                })
                                .to_string(),
                            input_schema: value.get("inputSchema").cloned().unwrap_or_else(
                                || json!({ "type": "object", "additionalProperties": false }),
                            ),
                            resource_input_max: value
                                .get("resourceInputMax")
                                .and_then(Value::as_u64)
                                .map(|n| n as usize),
                            resource_input_min: crate::plugin_resource_regex::selected(
                                value.get("executionProfile").and_then(Value::as_str),
                            )
                            .then_some(2),
                            resource_input_labels: crate::plugin_resource_regex::selected(
                                value.get("executionProfile").and_then(Value::as_str),
                            )
                            .then(|| vec!["Input text".into(), "Replacement template".into()]),
                            resource_input_mime_types: resource_input_types::declared(&value),
                            execution_profile: value
                                .get("executionProfile")
                                .and_then(Value::as_str)
                                .map(str::to_owned),
                            output_schema: value.get("outputSchema").cloned(),
                            max_result_bytes: value
                                .get("maxResultBytes")
                                .and_then(Value::as_u64)
                                .map(|limit| limit as usize),
                        })
                    })
            })
            .collect()
    }

    pub fn pi_tools(&self, scene_id: &str) -> Vec<PluginPiToolDescriptor> {
        self.plugins
            .values()
            .filter(|plugin| {
                self.plugin_tools_enabled(scene_id, plugin)
                    && self.plugin_permission_granted(scene_id, plugin, "pi.tools.register")
            })
            .flat_map(|plugin| {
                let plugin_id = plugin.manifest.id.clone();
                plugin
                    .manifest
                    .contributes
                    .get("piTools")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(move |value| {
                        Some(PluginPiToolDescriptor {
                            plugin_id: plugin_id.clone(),
                            name: value.get("name")?.as_str()?.to_string(),
                            title: value
                                .get("title")
                                .and_then(Value::as_str)
                                .unwrap_or_else(|| {
                                    value.get("name").and_then(Value::as_str).unwrap_or("")
                                })
                                .to_string(),
                            description: value
                                .get("description")
                                .and_then(Value::as_str)
                                .unwrap_or("")
                                .to_string(),
                            capability: value.get("capability")?.as_str()?.to_string(),
                            input_schema: value.get("inputSchema").cloned().unwrap_or_else(
                                || json!({ "type": "object", "additionalProperties": false }),
                            ),
                        })
                    })
            })
            .collect()
    }

    pub fn capability(
        &self,
        scene_id: &str,
        plugin_id: &str,
        capability_id: &str,
    ) -> Option<PluginCapabilityDescriptor> {
        self.capabilities(scene_id)
            .into_iter()
            .find(|item| item.plugin_id == plugin_id && item.id == capability_id)
    }

    pub fn command_plugin(&self, scene_id: &str, command_id: &str) -> Result<String, String> {
        validate_scene_id(scene_id)?;
        let matches: Vec<String> = self
            .plugins
            .values()
            .filter(|plugin| self.plugin_enabled(scene_id, plugin))
            .filter(|plugin| {
                plugin
                    .manifest
                    .contributes
                    .get("commands")
                    .and_then(Value::as_array)
                    .into_iter()
                    .flatten()
                    .any(|command| command.get("id").and_then(Value::as_str) == Some(command_id))
            })
            .map(|plugin| plugin.manifest.id.clone())
            .collect();
        match matches.as_slice() {
            [plugin_id] => Ok(plugin_id.clone()),
            [] => Err(format!("Command {command_id} is unavailable in this scene")),
            _ => Err(format!("Command {command_id} is ambiguous in this scene")),
        }
    }
}
