//! Workspace trash listing, retention, and recovery.
use super::{
    read_note_file, trash_metadata, validate_opaque_id, NoteDocument, NotesError, NotesVault,
    TrashEntry,
};
use std::fs;
use std::path::{Path, PathBuf};

const TRASH_RETENTION_DAYS: u64 = 30;

impl NotesVault {
    /// List notes currently in the workspace trash, newest deletion first.
    pub fn list_trash(&self, notebook_id: Option<&str>) -> Result<Vec<TrashEntry>, NotesError> {
        self.list_trash_with_retention(notebook_id, TRASH_RETENTION_DAYS)
    }

    pub(super) fn list_trash_with_retention(
        &self,
        notebook_id: Option<&str>,
        retention_days: u64,
    ) -> Result<Vec<TrashEntry>, NotesError> {
        let selected = notebook_id.map(validate_opaque_id).transpose()?;
        let mut entries = Vec::new();
        // Active notebooks keep their `.trash` directories.
        for notebook in self.list_notebooks()? {
            if selected.as_ref().is_some_and(|id| id != &notebook.id) {
                continue;
            }
            let directory = self.vault_root(&notebook.id)?;
            self.collect_trash_directory(
                &directory,
                &notebook.id,
                &notebook.title,
                retention_days,
                &mut entries,
            )?;
        }
        // Deleted notebooks live under `.deleted/`; their notes were moved
        // into each notebook's `.trash` before the move, so the same
        // collection applies. Once a deleted notebook's trash is empty the
        // whole directory is removed (retention also purges it over time).
        let deleted_root = self.deleted_vaults_dir();
        if deleted_root.is_dir() {
            let mut cleaned = Vec::new();
            for entry in fs::read_dir(&deleted_root)
                .map_err(|_| NotesError::new("storage_unavailable", "Cannot read the notes trash"))?
                .flatten()
            {
                let Ok(file_type) = entry.file_type() else {
                    continue;
                };
                if !file_type.is_dir() || file_type.is_symlink() {
                    continue;
                }
                let Some(id) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if validate_opaque_id(&id).is_err() {
                    continue;
                }
                if selected
                    .as_ref()
                    .is_some_and(|selected_id| selected_id != &id)
                {
                    continue;
                }
                let Ok(notebook) = self.read_notebook(&id) else {
                    continue;
                };
                self.collect_trash_directory(
                    &deleted_root.join(&id),
                    &id,
                    &notebook.title,
                    retention_days,
                    &mut entries,
                )?;
                cleaned.push(id);
            }
            for id in cleaned {
                let directory = deleted_root.join(&id);
                let trash_dir = directory.join(".trash");
                let empty = !trash_dir.is_dir()
                    || fs::read_dir(&trash_dir)
                        .map(|mut read| read.next().is_none())
                        .unwrap_or(true);
                if empty {
                    let _ = fs::remove_dir_all(&directory);
                }
            }
        }
        entries.sort_by(|left, right| right.deleted_at.cmp(&left.deleted_at));
        Ok(entries)
    }

    fn collect_trash_directory(
        &self,
        directory: &Path,
        notebook_id: &str,
        notebook_title: &str,
        retention_days: u64,
        entries: &mut Vec<TrashEntry>,
    ) -> Result<(), NotesError> {
        let trash_dir = directory.join(".trash");
        if !trash_dir.is_dir() {
            return Ok(());
        }
        for entry in fs::read_dir(&trash_dir)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot read trash"))?
            .flatten()
        {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_file() || file_type.is_symlink() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if !name.ends_with(".md") {
                continue;
            }
            let Some(note_id) = name.strip_suffix(".md").map(str::to_string) else {
                continue;
            };
            let stamp = trash_metadata::read_or_initialize(&entry.path())?;
            if stamp.expired(retention_days) && self.purge_note(notebook_id, &note_id).is_ok() {
                continue;
            }
            if let Ok(note) = read_note_file(&entry.path(), notebook_id) {
                entries.push(TrashEntry {
                    notebook_id: notebook_id.to_string(),
                    notebook_title: Some(notebook_title.to_string()),
                    note: note.summary,
                    deleted_at: stamp.deleted_at,
                    deletion_time_known: stamp.deletion_time_known,
                    trash_token: stamp.trash_token,
                });
            }
        }
        Ok(())
    }

    /// Restore a trashed note back into its original notebook.
    pub fn restore_note(
        &self,
        notebook_id: &str,
        note_id: &str,
    ) -> Result<NoteDocument, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let note_id = validate_opaque_id(note_id)?;
        // Restoring a note from a deleted notebook brings the whole notebook
        // back first; the remaining trashed notes stay recoverable.
        let active = self.vaults_dir().join(&notebook_id);
        let deleted = self.deleted_vaults_dir().join(&notebook_id);
        if !active.exists() && deleted.is_dir() {
            fs::rename(&deleted, &active).map_err(|_| {
                NotesError::new("storage_unavailable", "Cannot restore the notebook")
            })?;
        }
        let trash_path = self.trash_path(&notebook_id, &note_id)?;
        if !trash_path.is_file() {
            return Err(NotesError::new(
                "trash_empty",
                "No trashed note with this ID",
            ));
        }
        let restored = read_note_file(&trash_path, &notebook_id)?;
        let target = self.note_path(&notebook_id, &note_id)?;
        if target.exists() {
            return Err(NotesError::new(
                "conflict",
                "A note with this ID already exists in the notebook",
            ));
        }
        fs::rename(&trash_path, &target)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot restore the note"))?;
        trash_metadata::remove(&trash_path);
        self.touch_notebook(&notebook_id)?;
        self.append_change(
            "restored",
            &restored.summary,
            Some(&restored.summary.version),
        )?;
        Ok(restored)
    }

    /// Permanently delete a trashed note and its attachments.
    pub fn purge_note(&self, notebook_id: &str, note_id: &str) -> Result<(), NotesError> {
        let trash_path = self.trash_path(notebook_id, note_id)?;
        if !trash_path.is_file() {
            return Err(NotesError::new(
                "trash_empty",
                "No trashed note with this ID",
            ));
        }
        let summary = read_note_file(&trash_path, notebook_id)?.summary;
        fs::remove_file(&trash_path).map_err(|_| {
            NotesError::new("storage_unavailable", "Cannot permanently delete the note")
        })?;
        trash_metadata::remove(&trash_path);
        let attachment_directory = self
            .vault_root(notebook_id)?
            .join("public")
            .join("attachments")
            .join(validate_opaque_id(note_id)?);
        if attachment_directory.is_dir() {
            fs::remove_dir_all(&attachment_directory).map_err(|_| {
                NotesError::new("storage_unavailable", "Cannot delete note attachments")
            })?;
        }
        self.touch_notebook(notebook_id)?;
        self.append_change("purged", &summary, None)?;
        Ok(())
    }

    /// Permanently delete every trashed note (optionally scoped to one
    /// notebook) and return how many entries were removed.
    pub fn empty_trash(&self, notebook_id: Option<&str>) -> Result<usize, NotesError> {
        let entries = self.list_trash(notebook_id)?;
        let mut purged = 0usize;
        for entry in &entries {
            self.purge_note(&entry.notebook_id, &entry.note.id)?;
            purged += 1;
        }
        Ok(purged)
    }

    pub(super) fn trash_path(
        &self,
        notebook_id: &str,
        note_id: &str,
    ) -> Result<PathBuf, NotesError> {
        Ok(self
            .vault_root(notebook_id)?
            .join(".trash")
            .join(format!("{}.md", validate_opaque_id(note_id)?)))
    }
}
