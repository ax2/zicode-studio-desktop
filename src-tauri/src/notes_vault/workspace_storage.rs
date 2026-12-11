//! Workspace paths, existing vault claims, and storage recovery.
use super::{
    import_transaction, move_journal, notebook_trash_transaction, sync, validate_opaque_id,
    NotesError, NotesMigrationReport, NotesVault, NOTES_PLUGIN_ID,
};
use std::fs;
use std::path::{Path, PathBuf};

impl NotesVault {
    pub(crate) fn shortcut_database(&self) -> PathBuf {
        self.root.join("shortcuts.sqlite3")
    }

    pub fn new(plugin_root: PathBuf) -> Result<Self, String> {
        let root = plugin_root
            .parent()
            .unwrap_or(&plugin_root)
            .join("plugin-data")
            .join(NOTES_PLUGIN_ID);
        fs::create_dir_all(root.join("vaults"))
            .map_err(|error| format!("Cannot create Notes data directory: {error}"))?;
        Ok(Self {
            root,
            storage_dir: None,
            storage_guard: None,
            workspace_id: None,
            workspace_roots: None,
            system_root: None,
        })
    }

    /// Point workspace-scoped vaults at `<workspace>/.zicode/notes` instead of
    /// the app-data plugin directory. Unregistered workspaces keep the legacy
    /// layout so the store stays readable in tests and during migration.
    pub fn with_workspace_registry(
        mut self,
        workspace_roots: std::sync::Arc<
            std::sync::RwLock<std::collections::HashMap<String, PathBuf>>,
        >,
        system_root: PathBuf,
    ) -> Self {
        self.workspace_roots = Some(workspace_roots);
        self.system_root = Some(system_root);
        self
    }

    /// Return a workspace-scoped view over `vaults/<workspaceId>/`.
    ///
    /// The first scoped access claims legacy vault directories that predate
    /// workspace attribution (one-time migration guarded by a marker file).
    pub fn scoped(&self, workspace_id: &str) -> Result<NotesVault, NotesError> {
        let workspace_id = validate_opaque_id(workspace_id)?;
        let vaults = self.root.join("vaults");
        let vault_dir = self.resolved_vault_dir(&workspace_id, &vaults)?;
        fs::create_dir_all(&vault_dir)
            .map_err(|_| NotesError::new("storage_unavailable", "Notes storage is unavailable"))?;
        let storage_guard = import_transaction::lock_storage(&vault_dir)?;
        move_journal::recover(&vault_dir)?;
        import_transaction::recover(&vault_dir)?;
        sync::recover(&vault_dir)?;
        notebook_trash_transaction::recover(&vault_dir)?;
        self.migrate_legacy(&workspace_id)?;
        Ok(NotesVault {
            root: self.root.clone(),
            storage_dir: Some(vault_dir),
            storage_guard: Some(storage_guard),
            workspace_id: Some(workspace_id),
            workspace_roots: self.workspace_roots.clone(),
            system_root: self.system_root.clone(),
        })
    }

    /// Resolve the on-disk vault directory for a workspace. When the
    /// workspace registry knows the root, data lives in
    /// `<workspace>/.zicode/notes` and the legacy app-data vault is moved
    /// there once. Otherwise the legacy `vaults/<id>` path is used.
    fn resolved_vault_dir(
        &self,
        workspace_id: &str,
        legacy_vaults: &Path,
    ) -> Result<PathBuf, NotesError> {
        let legacy = legacy_vaults.join(workspace_id);
        let Some(registry) = &self.workspace_roots else {
            return Ok(legacy);
        };
        let Some(system_root) = &self.system_root else {
            return Ok(legacy);
        };
        let Ok(roots) = registry.read() else {
            return Ok(legacy);
        };
        let Some(workspace_root) = roots.get(workspace_id) else {
            return Ok(legacy);
        };
        let resolved =
            crate::app_paths::workspace_app_dir(workspace_root, system_root).join("notes");
        if !resolved.exists() && legacy.is_dir() {
            if let Some(parent) = resolved.parent() {
                fs::create_dir_all(parent).map_err(|_| {
                    NotesError::new("storage_unavailable", "Notes storage is unavailable")
                })?;
            }
            fs::rename(&legacy, &resolved).map_err(|_| {
                NotesError::new("storage_unavailable", "Cannot migrate legacy notes")
            })?;
        }
        Ok(resolved)
    }

    /// One-time migration: move legacy notebook directories (created before
    /// project attribution) under the first workspace that accesses them.
    ///
    /// A marker file makes the claim idempotent across restarts. Directories
    /// that already live under a workspace (or a marker that names a different
    /// workspace) are left untouched.
    pub fn migrate_legacy(&self, workspace_id: &str) -> Result<NotesMigrationReport, NotesError> {
        let workspace_id = validate_opaque_id(workspace_id)?;
        let vaults = self.root.join("vaults");
        if !vaults.exists() {
            return Ok(NotesMigrationReport {
                claimed_workspace_id: workspace_id,
                moved_notebooks: 0,
                skipped: true,
            });
        }
        let marker = vaults.join(".migrated-workspace");
        if marker.exists() {
            return Ok(NotesMigrationReport {
                claimed_workspace_id: workspace_id,
                moved_notebooks: 0,
                skipped: true,
            });
        }
        let workspace_dir = self.resolved_vault_dir(&workspace_id, &vaults)?;
        fs::create_dir_all(&workspace_dir)
            .map_err(|_| NotesError::new("storage_unavailable", "Notes storage is unavailable"))?;
        let mut moved_notebooks = 0usize;
        for entry in fs::read_dir(&vaults)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot read notebooks"))?
            .flatten()
        {
            let Ok(file_type) = entry.file_type() else {
                continue;
            };
            if !file_type.is_dir() || file_type.is_symlink() {
                continue;
            }
            let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                continue;
            };
            if name.starts_with('.') || name == workspace_id {
                continue;
            }
            if validate_opaque_id(&name).is_err() {
                continue;
            }
            let destination = workspace_dir.join(&name);
            if destination.exists() {
                continue;
            }
            fs::rename(entry.path(), &destination).map_err(|_| {
                NotesError::new("storage_unavailable", "Cannot migrate legacy notebook")
            })?;
            moved_notebooks += 1;
        }
        fs::write(&marker, &workspace_id).map_err(|_| {
            NotesError::new("storage_unavailable", "Cannot finalize notes migration")
        })?;
        Ok(NotesMigrationReport {
            claimed_workspace_id: workspace_id,
            moved_notebooks,
            skipped: false,
        })
    }

    pub(super) fn vaults_dir(&self) -> PathBuf {
        if let Some(directory) = &self.storage_dir {
            return directory.clone();
        }
        let vaults = self.root.join("vaults");
        match &self.workspace_id {
            Some(workspace_id) => self
                .resolved_vault_dir(workspace_id, &vaults)
                .unwrap_or_else(|_| vaults.join(workspace_id)),
            None => vaults,
        }
    }

    pub(super) fn vault_root(&self, notebook_id: &str) -> Result<PathBuf, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        let active = self.vaults_dir().join(&notebook_id);
        let deleted = self.deleted_vaults_dir().join(&notebook_id);
        if active.exists() || !deleted.exists() {
            return Ok(active);
        }
        Ok(deleted)
    }

    pub(super) fn deleted_vaults_dir(&self) -> PathBuf {
        self.vaults_dir().join(".deleted")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes_vault::NoteSource;
    use std::collections::HashMap;
    use std::sync::{Arc, RwLock};

    #[test]
    fn registered_workspace_reopens_legacy_vault_without_changing_files() {
        let temp = tempfile::tempdir().unwrap();
        let plugins = temp.path().join("plugins");
        let workspace = temp.path().join("workspace");
        fs::create_dir(&workspace).unwrap();
        let system = temp.path().join("system");
        let owner = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let peer = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let original = NotesVault::new(plugins.clone())
            .unwrap()
            .scoped(owner)
            .unwrap();
        let book = original
            .create_notebook("Legacy notebook", Some("📚".into()), None)
            .unwrap();
        let note = original
            .create_note(
                &book.id,
                "Saved source",
                "Original markdown\n",
                vec!["legacy".into()],
                None,
                Some(NoteSource {
                    url: "https://example.invalid/legacy-note".into(),
                    captured_at: "2026-12-01T00:00:00Z".into(),
                    content_hash: "a".repeat(64),
                    document_revision: Some("legacy-revision".into()),
                    author: None,
                    published_at: None,
                    site_name: None,
                    image: None,
                }),
            )
            .unwrap();
        let attachment = original
            .store_attachment(
                &book.id,
                &note.summary.id,
                "legacy.png",
                "image/png",
                b"original attachment",
            )
            .unwrap();
        let legacy_dir = original.vaults_dir();
        let legacy_book = original.vault_root(&book.id).unwrap();
        let raw_files = [
            PathBuf::from(".zicode/vault.json"),
            PathBuf::from("src/content/notes").join(format!("{}.md", note.summary.id)),
            PathBuf::from("public/attachments")
                .join(&note.summary.id)
                .join(&attachment.id),
        ]
        .map(|relative| {
            let bytes = fs::read(legacy_book.join(&relative)).unwrap();
            (relative, bytes)
        });
        drop(original);

        let registry = Arc::new(RwLock::new(HashMap::from([(
            owner.into(),
            workspace.clone(),
        )])));
        let manager = NotesVault::new(plugins)
            .unwrap()
            .with_workspace_registry(registry, system.clone());
        for _ in 0..2 {
            let reopened = manager.scoped(owner).unwrap();
            assert_eq!(
                reopened.vaults_dir(),
                crate::app_paths::workspace_app_dir(&workspace, &system).join("notes")
            );
            assert!(!legacy_dir.exists());
            let reopened_book = reopened.vault_root(&book.id).unwrap();
            for (relative, bytes) in &raw_files {
                assert_eq!(&fs::read(reopened_book.join(relative)).unwrap(), bytes);
            }
            let read = reopened.get_note(&book.id, &note.summary.id).unwrap();
            assert_eq!(read.summary.version, note.summary.version);
            assert_eq!(
                read.summary.source.unwrap().document_revision.as_deref(),
                Some("legacy-revision")
            );
            let (attached, mime) = reopened
                .read_attachment(&book.id, &note.summary.id, &attachment.id)
                .unwrap();
            assert_eq!(attached, b"original attachment");
            assert_eq!(mime, "image/png");
        }

        let other = manager.scoped(peer).unwrap();
        assert!(other
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .is_empty());
        assert!(other.get_note(&book.id, &note.summary.id).is_err());
    }
}
