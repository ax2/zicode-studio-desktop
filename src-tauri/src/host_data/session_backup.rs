//! Readable backups and scoped imports of stored Pi sessions.

use super::session_paths::{same_dir, session_line_identity};
use super::{HostDataError, HostDataPlane, SessionBackup, SessionBackupEntry, SessionImportResult};
use chrono::{SecondsFormat, Utc};
use std::io::Write;
use std::path::Path;

const MAX_SESSION_BACKUP_BYTES: usize = 10 * 1024 * 1024;
const MAX_SESSION_BACKUP_TOTAL_BYTES: usize = 50 * 1024 * 1024;

impl HostDataPlane {
    /// Export every readable session belonging to the workspace as a single
    /// JSON backup (message contents included and potentially sensitive).
    /// Read-only — the store is untouched.
    pub fn export_sessions(&self, workspace_id: &str) -> Result<SessionBackup, HostDataError> {
        let current = self.workspace_root(workspace_id).ok();
        let mut sessions = Vec::new();
        for path in self.session_files()? {
            let Ok(Some(summary)) = self.cached_session_summary(&path) else {
                continue;
            };
            if current
                .as_ref()
                .is_some_and(|root| same_dir(root, Path::new(&summary.project_path)))
            {
                let content = std::fs::read_to_string(&path)
                    .map_err(|error| HostDataError::Io(error.to_string()))?;
                if !content.trim().is_empty() {
                    sessions.push(SessionBackupEntry {
                        session_id: summary.id,
                        project_path: summary.project_path,
                        content,
                    });
                }
            }
        }
        sessions.sort_by(|left, right| {
            left.project_path
                .cmp(&right.project_path)
                .then_with(|| left.session_id.cmp(&right.session_id))
        });
        Ok(SessionBackup {
            schema_version: 1,
            exported_at: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
            workspace_id: workspace_id.to_string(),
            sessions,
        })
    }

    /// Restore sessions from a readable backup. Entries are only written for
    /// sessions whose id parses from the content and whose working directory
    /// is inside the current workspace; existing ids are skipped and nothing
    /// is ever overwritten. Per-session and total size caps keep the store
    /// bounded.
    pub fn import_sessions(
        &self,
        workspace_id: &str,
        entries: &[SessionBackupEntry],
    ) -> Result<SessionImportResult, HostDataError> {
        self.import_sessions_with_source(workspace_id, entries, None)
    }

    /// Import a backup after the caller explicitly chooses its source project
    /// path. Only the session header cwd is rebound to the registered workspace.
    pub fn import_sessions_relinked(
        &self,
        workspace_id: &str,
        entries: &[SessionBackupEntry],
        source_path: &str,
    ) -> Result<SessionImportResult, HostDataError> {
        if source_path.is_empty() || source_path.len() > 4096 || source_path.contains('\0') {
            return Err(HostDataError::Io(
                "invalid session backup source path".into(),
            ));
        }
        self.import_sessions_with_source(workspace_id, entries, Some(source_path))
    }

    fn import_sessions_with_source(
        &self,
        workspace_id: &str,
        entries: &[SessionBackupEntry],
        source_path: Option<&str>,
    ) -> Result<SessionImportResult, HostDataError> {
        let mut result = SessionImportResult::default();
        // Prefer an archive-style root (e.g. `sessions`) over live runtime
        // instance dirs (`instances`) for restored files.
        let Some(root) = self
            .session_roots
            .iter()
            .find(|candidate| {
                candidate.file_name().and_then(|name| name.to_str()) != Some("instances")
            })
            .or_else(|| self.session_roots.first())
            .cloned()
        else {
            return Ok(result);
        };
        let workspace = self.workspace_root(workspace_id)?;
        let workspace_canonical = workspace
            .canonicalize()
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        let mut total_bytes = 0usize;
        for entry in entries {
            let id = entry.session_id.trim();
            if id.is_empty()
                || id.len() > 128
                || !id
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
                || entry.content.trim().is_empty()
            {
                result.errors.push(entry.session_id.clone());
                continue;
            }
            if entry.content.len() > MAX_SESSION_BACKUP_BYTES {
                result.errors.push(id.to_string());
                continue;
            }
            total_bytes = total_bytes.saturating_add(entry.content.len());
            if total_bytes > MAX_SESSION_BACKUP_TOTAL_BYTES {
                result.errors.push(id.to_string());
                continue;
            }
            let Ok(Some((parsed_id, parsed_cwd))) = session_line_identity(&entry.content) else {
                result.skipped.push(id.to_string());
                continue;
            };
            let source_matches = source_path.map_or_else(
                || {
                    entry.project_path == parsed_cwd
                        && same_dir(&workspace_canonical, Path::new(&parsed_cwd))
                },
                |source| entry.project_path == source && parsed_cwd == source,
            );
            if parsed_id != id || !source_matches {
                result.skipped.push(id.to_string());
                continue;
            }
            if self.resolve_session_path(workspace_id, id)?.is_some() {
                result.skipped.push(id.to_string());
                continue;
            }
            let directory = root.join("restored").join(workspace_id);
            std::fs::create_dir_all(&directory)
                .map_err(|error| HostDataError::Io(error.to_string()))?;
            let content = if source_path.is_some() {
                rebind_session_cwd(&entry.content, &workspace_canonical)
                    .ok_or_else(|| HostDataError::Io("invalid session backup header".into()))?
            } else {
                entry.content.clone()
            };
            if content.len() > MAX_SESSION_BACKUP_BYTES {
                result.errors.push(id.to_string());
                continue;
            }
            let target = directory.join(format!("{id}.jsonl"));
            let mut file = match std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target)
            {
                Ok(file) => file,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    result.skipped.push(id.to_string());
                    continue;
                }
                Err(error) => return Err(HostDataError::Io(error.to_string())),
            };
            if let Err(error) = file.write_all(content.as_bytes()) {
                drop(file);
                let _ = std::fs::remove_file(&target);
                return Err(HostDataError::Io(error.to_string()));
            }
            result.imported.push(id.to_string());
        }
        Ok(result)
    }
}

/// Change only the session header's working directory. Message bodies and
/// historical file references remain untouched so the archive stays readable.
fn rebind_session_cwd(content: &str, workspace: &Path) -> Option<String> {
    let destination = workspace.to_str()?;
    let mut offset = 0;
    for line in content.split_inclusive('\n') {
        let Ok(mut header) = serde_json::from_str::<serde_json::Value>(line.trim()) else {
            offset += line.len();
            continue;
        };
        if header.get("type").and_then(serde_json::Value::as_str) != Some("session") {
            offset += line.len();
            continue;
        }
        header["cwd"] = serde_json::Value::String(destination.to_owned());
        let ending = if line.ends_with("\r\n") {
            "\r\n"
        } else if line.ends_with('\n') {
            "\n"
        } else {
            ""
        };
        return Some(format!(
            "{}{}{}{}",
            &content[..offset],
            serde_json::to_string(&header).ok()?,
            ending,
            &content[offset + line.len()..]
        ));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::{HostDataPlane, SessionBackupEntry};
    use std::collections::HashMap;
    use std::fs;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn exports_workspace_sessions_as_a_readable_backup() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-host-session-export-{nonce}"));
        let workspace = temp.join("workspace");
        let other = temp.join("other");
        let sessions_a = temp.join("sessions/project-a");
        let sessions_b = temp.join("sessions/project-b");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::create_dir_all(&sessions_a).unwrap();
        fs::create_dir_all(&sessions_b).unwrap();
        let write_session = |path: &std::path::Path, id: &str, cwd: &std::path::Path| {
            let cwd_json = serde_json::to_string(&cwd.to_string_lossy()).unwrap();
            fs::write(
                path,
                format!(
                    "{{\"type\":\"session\",\"id\":\"{id}\",\"timestamp\":\"2026-01-01\",\"cwd\":{cwd_json}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"body {id}\"}}}}\n"
                ),
            )
            .unwrap();
        };
        write_session(&sessions_a.join("session-a.jsonl"), "session-a", &workspace);
        write_session(&sessions_b.join("session-b.jsonl"), "session-b", &other);
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace.clone())]))
            .unwrap()
            .with_session_root(temp.join("sessions"));

        let backup = data.export_sessions("workspace-a").unwrap();
        assert_eq!(backup.workspace_id, "workspace-a");
        assert!(!backup.exported_at.is_empty());
        assert_eq!(backup.sessions.len(), 1);
        assert_eq!(backup.sessions[0].session_id, "session-a");
        assert_eq!(
            backup.sessions[0].project_path,
            workspace
                .canonicalize()
                .unwrap()
                .to_string_lossy()
                .to_string()
        );
        assert!(backup.sessions[0].content.contains("body session-a"));
        assert!(!backup.sessions[0].content.contains("session-b"));
        fs::remove_dir_all(temp).unwrap();
    }

    #[test]
    fn imports_workspace_sessions_with_conflict_and_scope_guards() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let temp = std::env::temp_dir().join(format!("picot-host-session-import-{nonce}"));
        let workspace = temp.join("workspace");
        let other = temp.join("other");
        let sessions = temp.join("sessions");
        fs::create_dir_all(&workspace).unwrap();
        fs::create_dir_all(&other).unwrap();
        fs::create_dir_all(sessions.join("project-a")).unwrap();
        fs::write(
            sessions.join("project-a/existing.jsonl"),
            format!(
                "{{\"type\":\"session\",\"id\":\"existing\",\"timestamp\":\"2026-01-01\",\"cwd\":{}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"old\"}}}}\n",
                serde_json::to_string(&workspace.to_string_lossy()).unwrap()
            ),
        )
        .unwrap();
        let data = HostDataPlane::new(HashMap::from([("workspace-a".into(), workspace.clone())]))
            .unwrap()
            .with_session_root(sessions.clone());
        let workspace_json = serde_json::to_string(&workspace.to_string_lossy()).unwrap();
        let other_json = serde_json::to_string(&other.to_string_lossy()).unwrap();
        let entries = vec![
            SessionBackupEntry {
                session_id: "restored-new".into(),
                project_path: workspace.to_string_lossy().to_string(),
                content: format!(
                    "{{\"type\":\"session\",\"id\":\"restored-new\",\"timestamp\":\"2026-01-01\",\"cwd\":{workspace_json}}}\n{{\"type\":\"message\",\"message\":{{\"role\":\"user\",\"content\":\"hi\"}}}}\n"
                ),
            },
            SessionBackupEntry {
                session_id: "existing".into(),
                project_path: workspace.to_string_lossy().to_string(),
                content: format!(
                    "{{\"type\":\"session\",\"id\":\"existing\",\"timestamp\":\"2026-01-01\",\"cwd\":{workspace_json}}}\n"
                ),
            },
            SessionBackupEntry {
                session_id: "foreign".into(),
                project_path: other.to_string_lossy().to_string(),
                content: format!(
                    "{{\"type\":\"session\",\"id\":\"foreign\",\"timestamp\":\"2026-01-01\",\"cwd\":{other_json}}}\n"
                ),
            },
            SessionBackupEntry {
                session_id: "mismatch".into(),
                project_path: workspace.to_string_lossy().to_string(),
                content: format!(
                    "{{\"type\":\"session\",\"id\":\"different\",\"timestamp\":\"2026-01-01\",\"cwd\":{workspace_json}}}\n"
                ),
            },
        ];

        let result = data.import_sessions("workspace-a", &entries).unwrap();
        assert_eq!(result.imported, vec!["restored-new".to_string()]);
        assert_eq!(
            result.skipped,
            vec![
                "existing".to_string(),
                "foreign".to_string(),
                "mismatch".to_string()
            ]
        );
        assert!(result.errors.is_empty());
        assert!(sessions
            .join("restored/workspace-a/restored-new.jsonl")
            .is_file());
        assert!(!sessions.join("restored/workspace-a/foreign.jsonl").exists());
        fs::remove_dir_all(temp).unwrap();
    }
}
