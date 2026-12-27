//! Notebook hierarchy, metadata and subtree deletion within a scoped vault.
#[cfg(test)]
mod tests;

use super::{
    atomic_json_write, create_astro_vault, notebook_trash_transaction, now_iso, validate_icon,
    validate_opaque_id, validate_title, NotebookDescriptor, NotesError, NotesVault, VaultMetadata,
    MAX_NOTEBOOKS, VAULT_SCHEMA_VERSION,
};
use std::fs;
use uuid::Uuid;

impl NotesVault {
    pub fn create_notebook(
        &self,
        title: &str,
        icon: Option<String>,
        parent_id: Option<String>,
    ) -> Result<NotebookDescriptor, NotesError> {
        let title = validate_title(title)?;
        let icon = validate_icon(icon)?;
        if let Some(parent) = &parent_id {
            self.read_notebook(parent)?;
        }
        if self.list_notebooks()?.len() >= MAX_NOTEBOOKS {
            return Err(NotesError::new(
                "quota_exceeded",
                "The maximum number of notebooks has been reached",
            ));
        }
        let id = Uuid::new_v4().to_string();
        let now = now_iso();
        let descriptor = NotebookDescriptor {
            id: id.clone(),
            workspace_id: self.workspace_id.clone().unwrap_or_default(),
            title,
            icon,
            parent_id,
            created_at: now.clone(),
            updated_at: now,
            note_count: 0,
        };
        let root = self.vault_root(&id)?;
        create_astro_vault(&root, &descriptor)?;
        Ok(descriptor)
    }

    pub fn update_notebook(
        &self,
        notebook_id: &str,
        title: Option<String>,
        icon: Option<String>,
        parent_id: Option<String>,
    ) -> Result<NotebookDescriptor, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let mut notebook = self.read_notebook(&notebook_id)?;
        if let Some(title) = title {
            notebook.title = validate_title(&title)?;
        }
        if let Some(icon) = icon {
            notebook.icon = validate_icon(Some(icon))?;
        }
        if let Some(parent) = parent_id {
            let trimmed = parent.trim();
            notebook.parent_id = if trimmed.is_empty() {
                None
            } else {
                let new_parent = validate_opaque_id(trimmed)?;
                self.read_notebook(&new_parent)?;
                // Reject nesting a notebook inside itself or one of its own
                // descendants, which would create an unreachable cycle.
                let notebooks = self.list_notebooks()?;
                let mut cursor = Some(new_parent.as_str());
                while let Some(id) = cursor {
                    if id == notebook_id {
                        return Err(NotesError::new(
                            "invalid_parent",
                            "A notebook cannot be nested inside itself or one of its own children",
                        ));
                    }
                    cursor = notebooks
                        .iter()
                        .find(|entry| entry.id == id)
                        .and_then(|entry| entry.parent_id.as_deref());
                }
                Some(new_parent)
            };
        }
        notebook.updated_at = now_iso();
        let metadata = VaultMetadata {
            schema_version: VAULT_SCHEMA_VERSION,
            id: notebook.id.clone(),
            title: notebook.title.clone(),
            icon: notebook.icon.clone(),
            parent_id: notebook.parent_id.clone(),
            created_at: notebook.created_at.clone(),
            updated_at: notebook.updated_at.clone(),
        };
        atomic_json_write(
            &self
                .vault_root(&notebook_id)?
                .join(".zicode")
                .join("vault.json"),
            &metadata,
        )?;
        Ok(notebook)
    }

    pub fn delete_notebook(&self, notebook_id: &str) -> Result<(), NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let root = self.vault_root(&notebook_id)?;
        if !root.exists() {
            return Err(NotesError::new(
                "notebook_not_found",
                "Notebook does not exist",
            ));
        }
        // Collect the notebook and every descendant (nested notebooks share
        // the parent_id chain) so the whole subtree moves to the trash area
        // instead of being permanently removed.
        let notebooks = self.list_notebooks()?;
        let mut to_delete = Vec::new();
        let mut queue = vec![notebook_id.clone()];
        while let Some(id) = queue.pop() {
            if to_delete.contains(&id) {
                continue;
            }
            to_delete.push(id.clone());
            for candidate in &notebooks {
                if candidate.parent_id.as_deref() == Some(id.as_str()) {
                    queue.push(candidate.id.clone());
                }
            }
        }
        notebook_trash_transaction::apply(self, &to_delete)
    }

    pub(crate) fn list_notebooks(&self) -> Result<Vec<NotebookDescriptor>, NotesError> {
        let (mut notebooks, _) = self.notebook_descriptors(false)?;
        for notebook in &mut notebooks {
            notebook.note_count = self.scan_notebook_notes(&notebook.id)?.len();
        }
        Ok(notebooks)
    }

    // List queries already scan notes for filtering. Let that same scan supply
    // the count and index, so a second read cannot disagree with the first.
    pub(super) fn notebook_descriptors(
        &self,
        for_link_index: bool,
    ) -> Result<(Vec<NotebookDescriptor>, bool), NotesError> {
        let vaults = self.vaults_dir();
        fs::create_dir_all(&vaults)
            .map_err(|_| NotesError::new("storage_unavailable", "Notes storage is unavailable"))?;
        let entries = fs::read_dir(vaults)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot read notebooks"))?;
        let mut notebooks = Vec::new();
        let mut complete = true;
        let mut candidates = 0;
        for (position, entry) in entries.enumerate() {
            if candidates > MAX_NOTEBOOKS {
                break;
            }
            // Allow space for non-notebook metadata without scanning an
            // unbounded number of unrelated entries for a link index.
            if for_link_index && position >= 2 * MAX_NOTEBOOKS {
                complete = false;
                break;
            }
            let Ok(entry) = entry else {
                complete = false;
                continue;
            };
            let Some(id) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if validate_opaque_id(&id).is_err() {
                continue;
            }
            candidates += 1;
            if candidates > MAX_NOTEBOOKS {
                complete = false;
            }
            let Ok(file_type) = entry.file_type() else {
                complete = false;
                continue;
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            match self.read_notebook(&id) {
                Ok(descriptor) => notebooks.push(descriptor),
                Err(_) => complete = false,
            }
        }
        notebooks.sort_by_key(|notebook| notebook.title.to_lowercase());
        Ok((notebooks, complete))
    }

    pub(super) fn read_notebook(
        &self,
        notebook_id: &str,
    ) -> Result<NotebookDescriptor, NotesError> {
        let path = self
            .vault_root(notebook_id)?
            .join(".zicode")
            .join("vault.json");
        let bytes = fs::read(path)
            .map_err(|_| NotesError::new("notebook_not_found", "Notebook does not exist"))?;
        let metadata: VaultMetadata = serde_json::from_slice(&bytes)
            .map_err(|_| NotesError::new("vault_corrupt", "Notebook metadata is damaged"))?;
        if metadata.schema_version != VAULT_SCHEMA_VERSION || metadata.id != notebook_id {
            return Err(NotesError::new(
                "vault_corrupt",
                "Notebook metadata identity is invalid",
            ));
        }
        Ok(NotebookDescriptor {
            id: metadata.id,
            workspace_id: self.workspace_id.clone().unwrap_or_default(),
            title: metadata.title,
            icon: metadata.icon,
            parent_id: metadata.parent_id,
            created_at: metadata.created_at,
            updated_at: metadata.updated_at,
            note_count: 0,
        })
    }

    pub(super) fn touch_notebook(&self, notebook_id: &str) -> Result<(), NotesError> {
        let mut notebook = self.read_notebook(notebook_id)?;
        notebook.updated_at = now_iso();
        let metadata = VaultMetadata {
            schema_version: VAULT_SCHEMA_VERSION,
            id: notebook.id,
            title: notebook.title,
            icon: notebook.icon,
            parent_id: notebook.parent_id,
            created_at: notebook.created_at,
            updated_at: notebook.updated_at,
        };
        atomic_json_write(
            &self
                .vault_root(notebook_id)?
                .join(".zicode")
                .join("vault.json"),
            &metadata,
        )
    }
}
