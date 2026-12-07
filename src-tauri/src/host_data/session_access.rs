//! Saved session lookup and message reconstruction.

use super::session_paths::same_dir;
use super::session_summary::parse_session_summary;
use super::{HostDataError, HostDataPlane};
use std::collections::HashMap;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

fn message_with_entry_id(mut message: serde_json::Value, entry_id: &str) -> serde_json::Value {
    if message.get("role").and_then(serde_json::Value::as_str) != Some("user") {
        return message;
    }
    if let Some(object) = message.as_object_mut() {
        object.insert(
            "entryId".to_owned(),
            serde_json::Value::String(entry_id.to_owned()),
        );
    }
    message
}

impl HostDataPlane {
    /// Resolve the on-disk session file for a saved session that belongs to a
    /// workspace. Used to lazily resume a runtime when a historical session is
    /// opened from the sidebar and no live runtime exists for it yet.
    pub fn resolve_session_path(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> Result<Option<PathBuf>, HostDataError> {
        let workspace = self.workspace_root(workspace_id)?;
        let workspace = workspace.as_path();
        for path in self.session_files()? {
            let Some(summary) = parse_session_summary(&path)? else {
                continue;
            };
            if summary.id == session_id && same_dir(workspace, Path::new(&summary.project_path)) {
                return Ok(Some(path));
            }
        }
        Ok(None)
    }

    pub fn scene_id_for_session(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> Result<Option<String>, HostDataError> {
        let Some(session_path) = self.resolve_session_path(workspace_id, session_id)? else {
            return Ok(None);
        };
        let mut directory = session_path.parent();
        for _ in 0..5 {
            let Some(current) = directory else {
                break;
            };
            let metadata_path = current.join("runtime.json");
            if metadata_path.is_file() {
                let value: serde_json::Value = serde_json::from_slice(
                    &std::fs::read(&metadata_path)
                        .map_err(|error| HostDataError::Io(error.to_string()))?,
                )
                .map_err(|error| HostDataError::Io(error.to_string()))?;
                return Ok(value
                    .get("sceneId")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|scene_id| !scene_id.is_empty())
                    .map(str::to_string));
            }
            directory = current.parent();
        }
        Ok(None)
    }

    /// Read session messages directly from the on-disk JSONL file, bypassing
    /// the Pi runtime process. Returns messages in the same format that Pi's
    /// `get_messages` command returns. This is a fast path for session switching:
    /// the UI can render historical messages immediately while the Pi process
    /// warms up in the background.
    ///
    /// For sessions with branched history (forks), this traces back from the
    /// last message in the file (the tip of the current branch) to reconstruct
    /// the correct message chain.
    pub fn read_session_messages(
        &self,
        workspace_id: &str,
        session_id: &str,
    ) -> Result<Vec<serde_json::Value>, HostDataError> {
        let path = self
            .resolve_session_path(workspace_id, session_id)?
            .ok_or_else(|| HostDataError::Io(format!("session {session_id} not found")))?;

        let file = std::fs::File::open(&path).map_err(|e| HostDataError::Io(e.to_string()))?;

        // Collect all JSONL entries: (id, parentId, message_value_if_type_message)
        let mut all_entries: Vec<(String, Option<String>, Option<serde_json::Value>)> = Vec::new();
        for line in BufReader::new(file).lines() {
            let Ok(line) = line else { continue };
            if line.trim().is_empty() {
                continue;
            }
            let Ok(entry) = serde_json::from_str::<serde_json::Value>(&line) else {
                continue;
            };
            let Some(id) = entry
                .get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned)
            else {
                continue;
            };
            let parent_id = entry
                .get("parentId")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned);
            let message_value =
                if entry.get("type").and_then(serde_json::Value::as_str) == Some("message") {
                    entry
                        .get("message")
                        .cloned()
                        .map(|message| message_with_entry_id(message, &id))
                } else {
                    None
                };
            all_entries.push((id, parent_id, message_value));
        }

        if all_entries.is_empty() {
            return Ok(vec![]);
        }

        // Build id -> index map for parentId traversal
        let id_to_idx: HashMap<&str, usize> = all_entries
            .iter()
            .enumerate()
            .map(|(i, (id, _, _))| (id.as_str(), i))
            .collect();

        // Find the last message entry — the tip of the current branch
        let Some(tip_idx) = all_entries
            .iter()
            .enumerate()
            .rev()
            .find(|(_, (_, _, msg))| msg.is_some())
            .map(|(i, _)| i)
        else {
            return Ok(vec![]);
        };

        // Walk back from the tip through parentId links, collecting message entries.
        // Non-message entries (model_change, thinking_level_change, etc.) are
        // traversed but not collected.
        let mut chain: Vec<serde_json::Value> = Vec::new();
        let mut current = tip_idx;
        let mut visited = std::collections::HashSet::new();
        loop {
            if !visited.insert(current) {
                break; // cycle guard
            }
            if let Some(msg) = &all_entries[current].2 {
                chain.push(msg.clone());
            }
            match all_entries[current].1.as_deref() {
                None => break,
                Some(pid) => match id_to_idx.get(pid) {
                    Some(&idx) => current = idx,
                    None => break,
                },
            }
        }
        chain.reverse();
        Ok(chain)
    }
}
