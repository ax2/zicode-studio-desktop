//! Archival exports for a single notebook or an entire workspace.
use super::{
    backup_note_files, now_iso, trash_metadata, validate_opaque_id, NotesError, NotesVault,
    TrashNoteExport, VaultExport, VaultExportAttachment, MAX_EXPORT_ATTACHMENT_BYTES,
    MAX_NOTEBOOKS, MAX_NOTES, VAULT_SCHEMA_VERSION,
};
use base64::Engine;
use std::fs;

impl NotesVault {
    pub fn export_notebook(&self, notebook_id: &str) -> Result<VaultExport, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let notebook = self.read_notebook(&notebook_id)?;
        let vault = self.vault_root(&notebook_id)?;
        let notes = backup_note_files::read(&vault.join("src/content/notes"), &notebook_id, false)?
            .into_iter()
            .map(|(_, document)| document)
            .collect::<Vec<_>>();
        let mut trashed_notes = Vec::new();
        for (path, document) in backup_note_files::read(&vault.join(".trash"), &notebook_id, true)?
        {
            let stamp = trash_metadata::read_or_initialize(&path)?;
            trashed_notes.push(TrashNoteExport {
                note: document,
                deleted_at: stamp.deleted_at,
                deletion_time_known: stamp.deletion_time_known,
            });
        }
        if notes.len().saturating_add(trashed_notes.len()) > MAX_NOTES {
            return Err(NotesError::new(
                "quota_exceeded",
                "Notes backup contains too many notes",
            ));
        }
        let mut attachments = Vec::new();
        let mut total_attachment_bytes = 0usize;
        let attachment_root = self
            .vault_root(&notebook_id)?
            .join("public")
            .join("attachments");
        let note_directories = match fs::read_dir(attachment_root) {
            Ok(entries) => Some(entries),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(_) => {
                return Err(NotesError::new(
                    "storage_unavailable",
                    "Cannot read attachment",
                ))
            }
        };
        if let Some(note_directories) = note_directories {
            for note_directory in note_directories {
                let note_directory = note_directory.map_err(|_| {
                    NotesError::new("storage_unavailable", "Cannot read attachment")
                })?;
                let Some(note_id) = note_directory.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                if validate_opaque_id(&note_id).is_err() {
                    continue;
                }
                let files = fs::read_dir(note_directory.path()).map_err(|_| {
                    NotesError::new("storage_unavailable", "Cannot read attachment")
                })?;
                for file in files {
                    let file = file.map_err(|_| {
                        NotesError::new("storage_unavailable", "Cannot read attachment")
                    })?;
                    let Some(file_name) = file.file_name().to_str().map(str::to_string) else {
                        continue;
                    };
                    // An archival export must be restorable, never silently partial.
                    let (bytes, mime_type) =
                        self.read_attachment(&notebook_id, &note_id, &file_name)?;
                    if bytes.is_empty() {
                        return Err(NotesError::new(
                            "payload_too_large",
                            "Backup attachment size is invalid",
                        ));
                    }
                    total_attachment_bytes = total_attachment_bytes.saturating_add(bytes.len());
                    if total_attachment_bytes > MAX_EXPORT_ATTACHMENT_BYTES {
                        return Err(NotesError::new(
                            "quota_exceeded",
                            "Notebook attachments exceed the 50 MiB export limit",
                        ));
                    }
                    attachments.push(VaultExportAttachment {
                        note_id: note_id.clone(),
                        file_name,
                        mime_type,
                        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
                    });
                }
            }
        }
        Ok(VaultExport {
            schema_version: VAULT_SCHEMA_VERSION,
            exported_at: now_iso(),
            notebook,
            notes,
            trashed_notes,
            attachments,
        })
    }

    /// Export every notebook in this vault as one archival bundle so users can
    /// back up an entire workspace without exporting notebooks one by one.
    pub fn export_all_notebooks(&self) -> Result<Vec<VaultExport>, NotesError> {
        let vaults = self.vaults_dir();
        let unavailable = |_| {
            NotesError::new(
                "storage_unavailable",
                "Cannot enumerate notebooks for backup",
            )
        };
        fs::create_dir_all(&vaults).map_err(unavailable)?;
        let mut exports = Vec::new();
        for entry in fs::read_dir(vaults).map_err(unavailable)? {
            let entry = entry.map_err(unavailable)?;
            let name = entry.file_name();
            let Some(id) = name.to_str().filter(|id| validate_opaque_id(id).is_ok()) else {
                continue;
            };
            let kind = entry.file_type().map_err(unavailable)?;
            if kind.is_symlink() {
                return Err(NotesError::new(
                    "vault_corrupt",
                    "Notebook backup cannot follow a linked notebook",
                ));
            }
            if !kind.is_dir() {
                continue;
            }
            if exports.len() == MAX_NOTEBOOKS {
                return Err(NotesError::new(
                    "quota_exceeded",
                    "Too many notebooks to export",
                ));
            }
            exports.push(self.export_notebook(id)?);
        }
        exports.sort_by_cached_key(|item| item.notebook.title.to_lowercase());
        Ok(exports)
    }
}
