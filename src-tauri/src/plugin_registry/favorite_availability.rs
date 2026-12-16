//! Favorite cleanup only uses a complete registry snapshot and managed uninstall metadata.
use super::{
    manual_catalog::{tool_access_id, view_operation_access_id},
    PluginManifest, PluginRegistry,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

const MAX_UNINSTALLED_TOOLS: usize = 1024;
const MAX_LABEL_BYTES: usize = 256;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub(super) struct UninstalledTool {
    id: String,
    title: Option<String>,
    source: Option<String>,
}

#[derive(Serialize)]
pub(super) struct UnavailableFavorite<'a> {
    id: &'a str,
    position: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    source: Option<&'a str>,
}

fn tool_entries(manifest: &PluginManifest) -> impl Iterator<Item = (String, &Value)> {
    type AccessId = fn(&str, &str) -> String;
    [
        ("capabilities", tool_access_id as AccessId),
        ("viewOperations", view_operation_access_id as AccessId),
    ]
    .into_iter()
    .flat_map(move |(key, access_id)| {
        manifest.contributes[key]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(move |entry| Some((access_id(&manifest.id, entry["id"].as_str()?), entry)))
    })
}

fn tool_favorite(id: &str) -> bool {
    id.strip_prefix("manual.tool:")
        .or_else(|| id.strip_prefix("view.operation:"))
        .is_some_and(|digest| {
            digest.len() == 64
                && digest
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        })
}

fn safe_label(label: &str) -> Option<&str> {
    let label = label.trim();
    (!label.is_empty() && label.len() <= MAX_LABEL_BYTES && !label.chars().any(char::is_control))
        .then_some(label)
}

impl PluginRegistry {
    pub(super) fn remember_uninstalled_tools(
        &mut self,
        manifest: &PluginManifest,
    ) -> Result<(), String> {
        let source = safe_label(manifest.display_name.as_deref().unwrap_or(&manifest.name));
        let entries: Vec<_> = tool_entries(manifest)
            .map(|(id, entry)| UninstalledTool {
                id,
                title: entry["title"]
                    .as_str()
                    .and_then(safe_label)
                    .map(str::to_owned),
                source: source.map(str::to_owned),
            })
            .collect();
        if entries.is_empty() {
            return Ok(());
        }
        let ids: HashSet<_> = entries.iter().map(|entry| entry.id.as_str()).collect();
        let mut next = self.state.clone();
        next.uninstalled_tools
            .retain(|entry| !ids.contains(entry.id.as_str()));
        next.uninstalled_tools.extend(entries);
        let older = next
            .uninstalled_tools
            .len()
            .saturating_sub(MAX_UNINSTALLED_TOOLS);
        drop(next.uninstalled_tools.drain(..older));
        self.commit_authorizations(next)
    }

    pub(super) fn unavailable_favorites<'a>(
        &'a self,
        favorites: &'a [String],
    ) -> Option<Vec<UnavailableFavorite<'a>>> {
        // An entry that could not be discovered may be temporarily unavailable.
        if !self.diagnostics.is_empty() {
            return None;
        }
        let mut missing: HashSet<_> = favorites
            .iter()
            .map(String::as_str)
            .filter(|id| tool_favorite(id))
            .collect();
        if missing.is_empty() {
            return Some(Vec::new());
        }
        // Check all manifest identities before any permission, query, or page filtering.
        for (id, _) in self
            .plugins
            .values()
            .flat_map(|plugin| tool_entries(&plugin.manifest))
        {
            missing.remove(id.as_str());
        }
        let labels: HashMap<_, _> = self
            .state
            .uninstalled_tools
            .iter()
            .map(|entry| (entry.id.as_str(), entry))
            .collect();
        Some(
            favorites
                .iter()
                .enumerate()
                .filter(|(_, id)| missing.contains(id.as_str()))
                .map(|(index, id)| {
                    let saved = labels.get(id.as_str());
                    UnavailableFavorite {
                        id,
                        position: index + 1,
                        title: saved
                            .and_then(|entry| entry.title.as_deref())
                            .and_then(safe_label),
                        source: saved
                            .and_then(|entry| entry.source.as_deref())
                            .and_then(safe_label),
                    }
                })
                .collect(),
        )
    }

    pub(crate) fn can_remove_unavailable_favorite(&self, id: &str) -> bool {
        self.diagnostics.is_empty()
            && tool_favorite(id)
            && !self
                .plugins
                .values()
                .flat_map(|plugin| tool_entries(&plugin.manifest))
                .any(|(present, _)| present == id)
    }
}
