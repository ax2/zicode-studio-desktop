//! Scene-scoped review, enablement and permission changes.

use super::*;

impl PluginRegistry {
    pub(super) fn activation_review(
        &self,
        scene_id: &str,
        plugin: &InstalledPlugin,
    ) -> Option<PluginActivationReview> {
        if plugin.origin == PluginOrigin::BuiltIn {
            return None;
        }
        let (package_revision, state_revision) =
            self.execution_revision(scene_id, &plugin.manifest.id);
        Some(PluginActivationReview {
            package_revision,
            scene_revision: format!("{scene_id}:{state_revision}"),
        })
    }

    pub(crate) fn activate_reviewed(
        &mut self,
        scene_id: &str,
        plugin_id: &str,
        review: &PluginActivationReview,
        grants: &[String],
    ) -> Result<(), String> {
        validate_scene_id(scene_id)?;
        let plugin = self
            .plugins
            .get(plugin_id)
            .ok_or("Reviewed plugin is no longer installed")?;
        if self.activation_review(scene_id, plugin).as_ref() != Some(review) {
            return Err("Plugin or permissions changed after review; review them again".into());
        }
        if self.plugin_enabled(scene_id, plugin) {
            return Err("Reviewed plugin is already enabled".into());
        }
        let declared = all_permissions(&plugin.manifest);
        if grants.iter().any(|grant| !declared.contains(grant)) {
            return Err("Plugin activation contains an undeclared permission".into());
        }
        for permission in &plugin.manifest.permissions.required {
            if !grants.contains(&permission.name)
                && !self.plugin_permission_granted(scene_id, plugin, &permission.name)
            {
                return Err(format!(
                    "Required permission {} is not granted",
                    permission.name
                ));
            }
        }
        let pi_granted = grants.iter().any(|grant| grant == "pi.tools.register")
            || self.plugin_permission_granted(scene_id, plugin, "pi.tools.register");
        self.ensure_pi_tool_names_available(scene_id, plugin_id, Some(pi_granted))?;

        let mut next = self.state.clone();
        let state = next.bind_scene_plugin(scene_id, plugin);
        state.enabled = Some(true);
        for grant in grants {
            state.permissions.insert(grant.clone(), true);
        }
        self.commit_authorizations(next)
    }

    pub fn set_enabled(
        &mut self,
        scene_id: &str,
        plugin_id: &str,
        enabled: bool,
    ) -> Result<(), String> {
        validate_scene_id(scene_id)?;
        let plugin = self
            .plugins
            .get(plugin_id)
            .ok_or_else(|| format!("Unknown application plugin: {plugin_id}"))?;
        if plugin.core && !enabled {
            return Err(format!(
                "{} is a required core plugin",
                plugin.manifest.name
            ));
        }
        if enabled {
            for permission in &plugin.manifest.permissions.required {
                if !self.plugin_permission_granted(scene_id, plugin, &permission.name) {
                    return Err(format!(
                        "Required permission {} is not granted",
                        permission.name
                    ));
                }
            }
            self.ensure_pi_tool_names_available(scene_id, plugin_id, None)?;
        }
        let mut next = self.state.clone();
        next.bind_scene_plugin(scene_id, plugin).enabled = Some(enabled);
        self.commit_authorizations(next)
    }

    pub fn set_permission(
        &mut self,
        scene_id: &str,
        plugin_id: &str,
        permission: &str,
        granted: bool,
    ) -> Result<(), String> {
        validate_scene_id(scene_id)?;
        let plugin = self
            .plugins
            .get(plugin_id)
            .ok_or_else(|| format!("Unknown application plugin: {plugin_id}"))?;
        if !all_permissions(&plugin.manifest).contains(permission) {
            return Err(format!(
                "Plugin {plugin_id} does not declare permission {permission}"
            ));
        }
        if permission == "pi.tools.register" && granted {
            self.ensure_pi_tool_names_available(scene_id, plugin_id, Some(true))?;
        }
        let required = plugin
            .manifest
            .permissions
            .required
            .iter()
            .any(|candidate| candidate.name == permission);
        let mut next = self.state.clone();
        let state = next.bind_scene_plugin(scene_id, plugin);
        state.permissions.insert(permission.to_string(), granted);
        if required && !granted {
            state.enabled = Some(false);
        }
        self.commit_authorizations(next)
    }
}
