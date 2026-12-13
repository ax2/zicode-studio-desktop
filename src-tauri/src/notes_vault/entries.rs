//! Versioned note operations. Moves and trash retain their own transactions.
#[cfg(test)]
mod tests;

use super::{
    atomic_write, move_update, normalize_newlines, normalize_tags, now_iso, read_note_file,
    serialize_note, trash_metadata, validate_content, validate_icon, validate_opaque_id,
    validate_source, validate_title, version_for, NoteDocument, NoteSource, NoteSummary,
    NotesError, NotesVault,
};
use std::{fs, path::PathBuf};
use uuid::Uuid;

impl NotesVault {
    pub fn create_note(
        &self,
        notebook_id: &str,
        title: &str,
        content: &str,
        tags: Vec<String>,
        icon: Option<String>,
        source: Option<NoteSource>,
    ) -> Result<NoteDocument, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        self.read_notebook(&notebook_id)?;
        let title = validate_title(title)?;
        validate_content(content)?;
        let tags = normalize_tags(tags)?;
        let icon = validate_icon(icon)?;
        if let Some(source) = &source {
            validate_source(source)?;
        }
        let id = Uuid::new_v4().to_string();
        let now = now_iso();
        let summary = NoteSummary {
            id: id.clone(),
            notebook_id: notebook_id.clone(),
            title,
            icon,
            created_at: now.clone(),
            updated_at: now,
            tags,
            source,
            snippet: None,
            version: String::new(),
        };
        let document = NoteDocument {
            summary,
            content: normalize_newlines(content),
            previous_notebook_ids: Vec::new(),
        };
        let written = self.write_note(&document, None)?;
        self.touch_notebook(&notebook_id)?;
        self.append_change("created", &written.summary, Some(&written.summary.version))?;
        Ok(written)
    }

    pub fn get_note(&self, notebook_id: &str, note_id: &str) -> Result<NoteDocument, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let note_id = validate_opaque_id(note_id)?;
        let path = self.note_path(&notebook_id, &note_id)?;
        read_note_file(&path, &notebook_id)
    }

    // Each parameter is a distinct field of the note document (identity,
    // content, metadata and optimistic-concurrency version); grouping them
    // into a struct would hide the expected_version invariant, so keep the
    // explicit signature.
    #[allow(clippy::too_many_arguments)]
    pub fn save_note(
        &self,
        notebook_id: &str,
        note_id: &str,
        title: &str,
        content: &str,
        tags: Vec<String>,
        icon: Option<String>,
        expected_version: &str,
    ) -> Result<NoteDocument, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let note_id = validate_opaque_id(note_id)?;
        let existing = self.note_at_version(&notebook_id, &note_id, expected_version)?;
        let document = NoteDocument {
            previous_notebook_ids: existing.previous_notebook_ids,
            summary: NoteSummary {
                id: note_id,
                notebook_id: notebook_id.clone(),
                title: validate_title(title)?,
                icon: match icon {
                    Some(icon) => validate_icon(Some(icon))?,
                    None => existing.summary.icon.clone(),
                },
                created_at: existing.summary.created_at,
                updated_at: now_iso(),
                tags: normalize_tags(tags)?,
                source: existing.summary.source,
                snippet: None,
                version: String::new(),
            },
            content: {
                validate_content(content)?;
                normalize_newlines(content)
            },
        };
        let written = self.write_note(&document, Some(expected_version))?;
        self.touch_notebook(&notebook_id)?;
        self.append_change("updated", &written.summary, Some(&written.summary.version))?;
        Ok(written)
    }

    pub fn move_note(
        &self,
        notebook_id: &str,
        note_id: &str,
        target_notebook_id: &str,
        expected_version: &str,
    ) -> Result<NoteDocument, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let note_id = validate_opaque_id(note_id)?;
        let target_notebook_id = validate_opaque_id(target_notebook_id)?;
        if notebook_id == target_notebook_id {
            return Err(NotesError::new(
                "invalid_parameters",
                "The note is already in that notebook",
            ));
        }
        let existing = self.note_at_version(&notebook_id, &note_id, expected_version)?;
        self.read_notebook(&target_notebook_id)?;
        let mut moved = existing;
        if !moved.previous_notebook_ids.contains(&notebook_id) {
            moved.previous_notebook_ids.push(notebook_id.clone());
        }
        moved.summary.notebook_id = target_notebook_id.clone();
        moved.summary.updated_at = now_iso();
        moved.summary.version = String::new();
        let target_path = self.note_path(&target_notebook_id, &note_id)?;
        if target_path.exists() {
            return Err(NotesError::new(
                "conflict",
                "A note with this ID already exists in the target notebook",
            ));
        }
        let bytes = serialize_note(&moved)?;
        move_update::commit(self, &notebook_id, moved, bytes, expected_version)
    }

    pub fn delete_note(
        &self,
        notebook_id: &str,
        note_id: &str,
        expected_version: &str,
    ) -> Result<(), NotesError> {
        let existing = self.note_at_version(notebook_id, note_id, expected_version)?;
        let path = self.note_path(notebook_id, note_id)?;
        let trash_dir = self.vault_root(notebook_id)?.join(".trash");
        fs::create_dir_all(&trash_dir).map_err(|_| {
            NotesError::new("storage_unavailable", "Cannot prepare the Notes trash")
        })?;
        let trash_path = trash_dir.join(format!("{}.md", validate_opaque_id(note_id)?));
        trash_metadata::move_to_trash(&path, &trash_path)?;
        self.touch_notebook(notebook_id)?;
        self.append_change("deleted", &existing.summary, None)?;
        Ok(())
    }

    fn note_at_version(
        &self,
        notebook_id: &str,
        note_id: &str,
        expected_version: &str,
    ) -> Result<NoteDocument, NotesError> {
        let existing = self.get_note(notebook_id, note_id)?;
        if expected_version.is_empty() || existing.summary.version != expected_version {
            return Err(NotesError::new(
                "version_conflict",
                "The note changed after it was opened",
            ));
        }
        Ok(existing)
    }

    pub(super) fn write_note(
        &self,
        document: &NoteDocument,
        expected_version: Option<&str>,
    ) -> Result<NoteDocument, NotesError> {
        let path = self.note_path(&document.summary.notebook_id, &document.summary.id)?;
        if let Some(expected) = expected_version {
            let current = fs::read(&path)
                .map_err(|_| NotesError::new("note_not_found", "Note does not exist"))?;
            if version_for(&current) != expected {
                return Err(NotesError::new(
                    "version_conflict",
                    "The note changed after it was opened",
                ));
            }
        } else if path.exists() {
            return Err(NotesError::new("conflict", "Note already exists"));
        }
        let bytes = serialize_note(document)?;
        atomic_write(&path, &bytes)?;
        let mut written = document.clone();
        written.summary.version = version_for(&bytes);
        Ok(written)
    }

    pub(super) fn note_path(
        &self,
        notebook_id: &str,
        note_id: &str,
    ) -> Result<PathBuf, NotesError> {
        let note_id = validate_opaque_id(note_id)?;
        Ok(self
            .vault_root(notebook_id)?
            .join("src")
            .join("content")
            .join("notes")
            .join(format!("{note_id}.md")))
    }
}
