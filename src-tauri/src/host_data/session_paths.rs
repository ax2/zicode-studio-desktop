//! Discover stored Pi sessions and migrate legacy files into their workspace.
use super::{HostDataError, HostDataPlane};
use std::fs;
use std::path::{Path, PathBuf};

impl HostDataPlane {
    pub(super) fn session_files(&self) -> Result<Vec<PathBuf>, HostDataError> {
        let mut files = Vec::new();
        for root in &self.session_roots {
            collect_session_files(root, &mut files)?;
        }
        for workspace in self
            .workspace_roots
            .read()
            .map_err(|_| HostDataError::Io("workspace registry poisoned".into()))?
            .values()
        {
            let app_dir = crate::app_paths::workspace_app_dir(
                workspace,
                &crate::app_paths::system_root().unwrap_or_default(),
            )
            .join("sessions");
            if app_dir.is_dir() {
                collect_session_files(&app_dir, &mut files)?;
            }
        }
        files.sort();
        files.dedup();
        Ok(files)
    }

    /// One-time migration: move legacy session files (kept under the app data
    /// `instances`/`sessions` roots) into the owning workspace's
    /// `.zicode/sessions` directory. Guarded by a marker file so it only runs
    /// once; legacy files stay untouched when the target already exists.
    pub fn migrate_legacy_sessions(&self, marker: &Path) -> Result<usize, HostDataError> {
        if marker.exists() {
            return Ok(0);
        }
        let system_root = crate::app_paths::system_root().unwrap_or_default();
        let workspace_roots = self
            .workspace_roots
            .read()
            .map_err(|_| HostDataError::Io("workspace registry poisoned".into()))?;
        let mut candidates = Vec::new();
        for root in &self.session_roots {
            collect_session_files(root, &mut candidates)?;
        }
        let mut moved = 0usize;
        for path in candidates {
            let content =
                fs::read_to_string(&path).map_err(|error| HostDataError::Io(error.to_string()))?;
            let Some((_, cwd)) = session_line_identity(&content)? else {
                continue;
            };
            let Ok(cwd) = PathBuf::from(&cwd).canonicalize() else {
                continue;
            };
            let Some((_, workspace_root)) = workspace_roots
                .iter()
                .find(|(_, root)| root.as_path() == cwd.as_path())
            else {
                continue;
            };
            let app_dir =
                crate::app_paths::workspace_app_dir(workspace_root, &system_root).join("sessions");
            let destination = app_dir.join(
                path.file_name()
                    .ok_or_else(|| HostDataError::Io("session file has no name".into()))?,
            );
            if destination.exists() {
                continue;
            }
            fs::create_dir_all(&app_dir).map_err(|error| HostDataError::Io(error.to_string()))?;
            fs::rename(&path, &destination)
                .map_err(|error| HostDataError::Io(error.to_string()))?;
            moved += 1;
        }
        if let Some(parent) = marker.parent() {
            fs::create_dir_all(parent).map_err(|error| HostDataError::Io(error.to_string()))?;
        }
        fs::write(marker, "migrated").map_err(|error| HostDataError::Io(error.to_string()))?;
        Ok(moved)
    }
}

fn collect_session_files(root: &Path, files: &mut Vec<PathBuf>) -> Result<(), HostDataError> {
    if !root.is_dir() {
        return Ok(());
    }
    let mut pending = vec![(root.to_path_buf(), 0_u8)];
    while let Some((directory, depth)) = pending.pop() {
        if depth > 8 {
            continue;
        }
        let entries =
            std::fs::read_dir(&directory).map_err(|error| HostDataError::Io(error.to_string()))?;
        for entry in entries.filter_map(Result::ok) {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if file_type.is_dir() {
                pending.push((entry.path(), depth + 1));
            } else if file_type.is_file()
                && entry.path().extension().and_then(|value| value.to_str()) == Some("jsonl")
            {
                files.push(entry.path());
            }
        }
    }
    Ok(())
}

/// Compare two directories, preferring canonicalized equality but falling back
/// to a raw path comparison when a directory no longer exists on disk (so
/// sessions belonging to deleted projects still group correctly).
pub(super) fn same_dir(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(a), Ok(b)) => a == b,
        _ => left == right,
    }
}

/// Read the session line identity (id + working directory) from backup
/// content without touching the store.
pub(super) fn session_line_identity(
    content: &str,
) -> Result<Option<(String, String)>, HostDataError> {
    let mut identity = None;
    for line in content.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(line) else {
            continue;
        };
        if entry.get("type").and_then(serde_json::Value::as_str) == Some("session") {
            if identity.is_some() {
                return Ok(None);
            }
            identity = Some((
                entry
                    .get("id")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
                entry
                    .get("cwd")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or_default()
                    .to_string(),
            ));
        }
    }
    Ok(identity)
}

#[cfg(test)]
mod tests {
    use super::HostDataPlane;
    use std::collections::HashMap;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn migrates_legacy_session_files_into_the_workspace_zicode_directory() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-host-session-migrate-{nonce}"));
        let workspace = temp.join("workspace");
        let legacy = temp.join("instances/legacy/sessions");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        let session = legacy.join("session-a.jsonl");
        fs::write(
            &session,
            format!(
                "{{\"type\":\"session\",\"id\":\"session-a\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"hello\"}}}}\n",
                serde_json::to_string(&workspace.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace.clone())]))
            .unwrap()
            .with_session_root(temp.join("instances"));
        let marker = temp.join("sessions/.legacy-migrated");

        let moved = data.migrate_legacy_sessions(&marker).unwrap();
        assert_eq!(moved, 1);
        let destination = workspace.join(".zicode/sessions/session-a.jsonl");
        assert!(destination.is_file());
        assert!(!session.exists());
        assert_eq!(data.migrate_legacy_sessions(&marker).unwrap(), 0);

        let listed = data.list_sessions("workspace-a").unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, "session-a");
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn discovers_sessions_recursively_across_isolated_and_legacy_roots() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("pi-desktop-multi-root-{nonce}"));
        let workspace = temp.join("workspace");
        let isolated = temp.join("instances/hash-a/sessions/project");
        let legacy = temp.join("legacy/project");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&isolated).unwrap();
        fs::create_dir_all(&legacy).unwrap();
        fs::write(
            temp.join("instances/hash-a/runtime.json"),
            r#"{"sceneId":"finance"}"#,
        )
        .unwrap();
        for (directory, id) in [(&isolated, "isolated-a"), (&legacy, "legacy-a")] {
            fs::write(
                directory.join(format!("{id}.jsonl")),
                format!(
                    "{{\"type\":\"session\",\"id\":\"{id}\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n\
                     {{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"hello\"}}}}\n",
                    serde_json::to_string(&workspace.to_string_lossy()).unwrap()
                ),
            )
            .unwrap();
        }
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace)]))
            .unwrap()
            .with_session_root(temp.join("instances"))
            .with_session_root(temp.join("legacy"));

        let sessions = data.list_sessions("workspace-a").unwrap();

        assert_eq!(sessions.len(), 2);
        assert!(sessions.iter().any(|session| session.id == "isolated-a"));
        assert!(sessions.iter().any(|session| session.id == "legacy-a"));
        assert_eq!(
            data.scene_id_for_session("workspace-a", "isolated-a")
                .unwrap()
                .as_deref(),
            Some("finance")
        );
        assert_eq!(
            data.scene_id_for_session("workspace-a", "legacy-a")
                .unwrap(),
            None
        );
        fs::remove_dir_all(temp).unwrap();
    }
}
