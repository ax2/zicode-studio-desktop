//! Best-effort removal of saved Pi session files by session ID.

use super::{DeleteSessionsResult, HostDataError, HostDataPlane};
use std::collections::HashSet;
use std::io::{BufRead, BufReader};
use std::path::Path;

impl HostDataPlane {
    /// Permanently delete the on-disk `.jsonl` files for the given session
    /// ids, searching across every project (not just the current workspace) —
    /// archived sessions in the sidebar can belong to any project. Best
    /// effort: each id lands in `deleted` or `errors`, a failure on one id
    /// never aborts the rest.
    pub fn delete_sessions(
        &self,
        session_ids: &[String],
    ) -> Result<DeleteSessionsResult, HostDataError> {
        let mut result = DeleteSessionsResult::default();
        if session_ids.is_empty() {
            return Ok(result);
        }
        if self.session_roots.is_empty() {
            result.errors = session_ids.to_vec();
            return Ok(result);
        }
        let requested: HashSet<&str> = session_ids.iter().map(String::as_str).collect();
        let mut deleted = HashSet::new();
        let mut failed = HashSet::new();
        for path in self.session_files()? {
            let Some(session_id) = parse_session_id(&path)? else {
                continue;
            };
            if !requested.contains(session_id.as_str()) {
                continue;
            }
            match std::fs::remove_file(&path) {
                Ok(()) => {
                    deleted.insert(session_id);
                }
                Err(_) => {
                    failed.insert(session_id);
                }
            }
        }
        for id in session_ids {
            if deleted.contains(id) && !failed.contains(id) {
                result.deleted.push(id.clone());
            } else {
                result.errors.push(id.clone());
            }
        }
        Ok(result)
    }
}

/// Read the first session header ID regardless of listing visibility.
fn parse_session_id(path: &Path) -> Result<Option<String>, HostDataError> {
    let file = std::fs::File::open(path).map_err(|error| HostDataError::Io(error.to_string()))?;
    for line in BufReader::new(file).lines() {
        let Ok(line) = line else { continue };
        if line.trim().is_empty() {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<serde_json::Value>(&line) else {
            continue;
        };
        if entry.get("type").and_then(serde_json::Value::as_str) == Some("session") {
            return Ok(entry
                .get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::to_owned));
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::HostDataPlane;
    use std::collections::HashMap;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn deletes_sessions_by_id_across_projects_and_reports_missing_ids_as_errors() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-host-delete-{nonce}"));
        let workspace = temp.join("workspace");
        let other = temp.join("other");
        let sessions_a = temp.join("sessions/project-a");
        let sessions_b = temp.join("sessions/project-b");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::create_dir_all(&sessions_a).unwrap();
        fs::create_dir_all(&sessions_b).unwrap();
        let file_a = sessions_a.join("a.jsonl");
        let file_b = sessions_b.join("b.jsonl");
        fs::write(
            &file_a,
            format!(
                "{{\"type\":\"session\",\"id\":\"session-a\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"hello\"}}}}\n",
                serde_json::to_string(&workspace.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();
        fs::write(
            &file_b,
            format!(
                "{{\"type\":\"session\",\"id\":\"session-b\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"other project\"}}}}\n",
                serde_json::to_string(&other.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace)]))
            .unwrap()
            .with_session_root(temp.join("sessions"));

        let result = data
            .delete_sessions(&[
                "session-a".to_owned(),
                "session-b".to_owned(),
                "missing".to_owned(),
            ])
            .unwrap();
        assert_eq!(result.deleted, vec!["session-a", "session-b"]);
        assert_eq!(result.errors, vec!["missing"]);
        assert!(!file_a.exists());
        assert!(!file_b.exists());
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn deletes_session_files_that_are_not_visible_session_summaries() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-host-delete-hidden-{nonce}"));
        let workspace = temp.join("workspace");
        let sessions = temp.join("sessions/project");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&sessions).unwrap();
        let file = sessions.join("empty.jsonl");
        fs::write(
            &file,
            format!(
                "{{\"type\":\"session\",\"id\":\"session-empty\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n{{\"type\":\"session_info\",\"name\":\"New thread\"}}\n",
                serde_json::to_string(&workspace.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace)]))
            .unwrap()
            .with_session_root(temp.join("sessions"));

        assert!(data.list_all_sessions("workspace-a").unwrap().is_empty());
        let result = data.delete_sessions(&["session-empty".to_owned()]).unwrap();

        assert_eq!(result.deleted, vec!["session-empty"]);
        assert!(result.errors.is_empty());
        assert!(!file.exists());
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn deletes_every_session_file_with_a_matching_id() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-host-delete-duplicates-{nonce}"));
        let workspace = temp.join("workspace");
        let sessions_a = temp.join("sessions/project-a");
        let sessions_b = temp.join("sessions/project-b");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&sessions_a).unwrap();
        fs::create_dir_all(&sessions_b).unwrap();
        let file_a = sessions_a.join("a.jsonl");
        let file_b = sessions_b.join("b.jsonl");
        let contents = format!(
            "{{\"type\":\"session\",\"id\":\"session-a\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"hello\"}}}}\n",
            serde_json::to_string(&workspace.to_string_lossy()).unwrap()
        );
        fs::write(&file_a, &contents).unwrap();
        fs::write(&file_b, &contents).unwrap();
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace)]))
            .unwrap()
            .with_session_root(temp.join("sessions"));

        let result = data.delete_sessions(&["session-a".to_owned()]).unwrap();

        assert_eq!(result.deleted, vec!["session-a"]);
        assert!(result.errors.is_empty());
        assert!(!file_a.exists());
        assert!(!file_b.exists());
        assert!(data.list_all_sessions("workspace-a").unwrap().is_empty());
        fs::remove_dir_all(temp).unwrap();
    }
}
