use super::HostDataError;
use std::path::{Path, PathBuf};

pub(super) fn collect_session_files(
    root: &Path,
    files: &mut Vec<PathBuf>,
) -> Result<(), HostDataError> {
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
