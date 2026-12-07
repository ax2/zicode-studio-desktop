//! Incremental note change records and bounded compaction.

use super::{
    atomic_write, now_iso, NoteChange, NoteSummary, NotesChangeSnapshot, NotesError, NotesVault,
    MAX_CHANGE_LOG_BYTES, RETAINED_CHANGE_RECORDS,
};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::Path;
use uuid::Uuid;

impl NotesVault {
    pub fn changes(
        &self,
        cursor: Option<&str>,
        limit: usize,
    ) -> Result<NotesChangeSnapshot, NotesError> {
        let path = self.change_log_path();
        if !path.exists() {
            return Ok(NotesChangeSnapshot {
                changes: Vec::new(),
                next_cursor: cursor.map(str::to_string),
                reset_required: cursor.is_some(),
            });
        }
        let metadata = fs::metadata(&path)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot read note changes"))?;
        if metadata.len() > MAX_CHANGE_LOG_BYTES {
            compact_change_log(&path, MAX_CHANGE_LOG_BYTES, RETAINED_CHANGE_RECORDS)?;
        }
        let text = fs::read_to_string(path)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot read note changes"))?;
        let all = text
            .lines()
            .filter_map(|line| serde_json::from_str::<NoteChange>(line).ok())
            .collect::<Vec<_>>();
        let (start, reset_required) = match cursor {
            None => (0, false),
            Some(cursor) => match all.iter().position(|change| change.cursor == cursor) {
                Some(index) => (index + 1, false),
                None => (0, true),
            },
        };
        let changes = all
            .into_iter()
            .skip(start)
            .take(limit.clamp(1, 500))
            .collect::<Vec<_>>();
        let next_cursor = changes
            .last()
            .map(|change| change.cursor.clone())
            .or_else(|| cursor.map(str::to_string));
        Ok(NotesChangeSnapshot {
            changes,
            next_cursor,
            reset_required,
        })
    }

    pub(super) fn append_change(
        &self,
        operation: &str,
        summary: &NoteSummary,
        version: Option<&str>,
    ) -> Result<(), NotesError> {
        let path = self.change_log_path();
        let parent = path.parent().ok_or_else(|| {
            NotesError::new("storage_unavailable", "Cannot create note change log")
        })?;
        fs::create_dir_all(parent)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot create note change log"))?;
        compact_change_log(&path, MAX_CHANGE_LOG_BYTES, RETAINED_CHANGE_RECORDS)?;
        let change = NoteChange {
            cursor: Uuid::new_v4().to_string(),
            operation: operation.to_string(),
            notebook_id: summary.notebook_id.clone(),
            note_id: summary.id.clone(),
            version: version.map(str::to_string),
            changed_at: now_iso(),
        };
        let line = serde_json::to_string(&change)
            .map_err(|_| NotesError::new("serialization_failed", "Cannot encode note change"))?;
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(path)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot write note change log"))?;
        writeln!(file, "{line}")
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot write note change log"))
    }
}

pub(super) fn compact_change_log(
    path: &Path,
    max_bytes: u64,
    retain: usize,
) -> Result<(), NotesError> {
    if !path
        .metadata()
        .is_ok_and(|metadata| metadata.len() > max_bytes)
    {
        return Ok(());
    }
    let text = fs::read_to_string(path)
        .map_err(|_| NotesError::new("storage_unavailable", "Cannot compact note change log"))?;
    let records = text
        .lines()
        .filter_map(|line| serde_json::from_str::<NoteChange>(line).ok())
        .collect::<Vec<_>>();
    let start = records.len().saturating_sub(retain.max(1));
    let mut compacted = Vec::new();
    for change in &records[start..] {
        serde_json::to_writer(&mut compacted, change)
            .map_err(|_| NotesError::new("serialization_failed", "Cannot compact note changes"))?;
        compacted.push(b'\n');
    }
    atomic_write(path, &compacted)
}
