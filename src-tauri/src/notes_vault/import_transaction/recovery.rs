//! Recover staged notebook imports when their workspace is opened.
use super::{
    recovery_error, regular_directory, remove_stage, sync_directory, Manifest, NotesError, IMPORTS,
    MAX_NOTEBOOKS, OWNER,
};
use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use uuid::Uuid;

fn read_manifest(stage: &Path) -> Result<Option<Manifest>, NotesError> {
    let path = stage.join("manifest.json");
    let metadata = match fs::symlink_metadata(&path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(recovery_error()),
    };
    if !metadata.is_file() || metadata.file_type().is_symlink() || metadata.len() > 65536 {
        return Err(recovery_error());
    }
    let manifest: Manifest = serde_json::from_slice(&fs::read(path).map_err(|_| recovery_error())?)
        .map_err(|_| recovery_error())?;
    let mut ids = BTreeSet::new();
    if manifest.version != 1
        || manifest.notebook_ids.len() > MAX_NOTEBOOKS
        || manifest
            .notebook_ids
            .iter()
            .any(|id| Uuid::parse_str(id).is_err() || !ids.insert(id))
    {
        return Err(recovery_error());
    }
    Ok(Some(manifest))
}

pub(super) fn recover_stage(root: &Path, stage: &Path) -> Result<(), NotesError> {
    regular_directory(stage)?;
    let transaction = stage
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(recovery_error)?;
    let manifest = read_manifest(stage)?;
    let committed = stage.join("committed");
    match fs::symlink_metadata(&committed) {
        Ok(metadata) => {
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || metadata.len() != 10
                || fs::read(&committed).map_err(|_| recovery_error())? != b"committed\n"
            {
                return Err(recovery_error());
            }
            if manifest.is_none() {
                return Err(recovery_error());
            }
            return remove_stage(stage, &root.join(IMPORTS));
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(_) => return Err(recovery_error()),
    }
    if let Some(manifest) = manifest {
        regular_directory(&stage.join("data"))?;
        for id in manifest.notebook_ids {
            let published = root.join(&id);
            match fs::symlink_metadata(&published) {
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => return Err(recovery_error()),
                Ok(_) => regular_directory(&published)?,
            }
            // Recovery can only reclaim directories with this transaction's ownership marker.
            let owner = published.join(OWNER);
            let metadata = fs::symlink_metadata(&owner).map_err(|_| recovery_error())?;
            if !metadata.is_file()
                || metadata.file_type().is_symlink()
                || metadata.len() != transaction.len() as u64
                || fs::read_to_string(&owner).map_err(|_| recovery_error())? != transaction
            {
                return Err(recovery_error());
            }
            let destination = stage.join("data").join(id);
            if destination.try_exists().map_err(|_| recovery_error())? {
                return Err(recovery_error());
            }
            fs::rename(published, destination).map_err(|_| recovery_error())?;
        }
        sync_directory(root)?;
        sync_directory(&stage.join("data"))?;
    }
    remove_stage(stage, &root.join(IMPORTS))
}

pub(in crate::notes_vault) fn recover(root: &Path) -> Result<(), NotesError> {
    let imports = root.join(IMPORTS);
    match fs::symlink_metadata(&imports) {
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(_) => return Err(recovery_error()),
        Ok(_) => regular_directory(&imports)?,
    }
    for (index, entry) in fs::read_dir(&imports)
        .map_err(|_| recovery_error())?
        .enumerate()
    {
        let entry = entry.map_err(|_| recovery_error())?;
        if index >= MAX_NOTEBOOKS
            || entry
                .file_name()
                .to_str()
                .is_none_or(|name| Uuid::parse_str(name).is_err())
        {
            return Err(recovery_error());
        }
        recover_stage(root, &entry.path())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::notes_vault::NotesVault;
    use std::path::PathBuf;

    fn stage_import(
        root: &Path,
        notebook_id: &str,
        owner_matches: bool,
        committed: bool,
    ) -> PathBuf {
        let transaction = Uuid::new_v4().to_string();
        let stage = root.join(IMPORTS).join(&transaction);
        fs::create_dir_all(stage.join("data")).unwrap();
        let manifest = Manifest {
            version: 1,
            notebook_ids: vec![notebook_id.into()],
        };
        fs::write(
            stage.join("manifest.json"),
            serde_json::to_vec(&manifest).unwrap(),
        )
        .unwrap();
        let owner = if owner_matches {
            transaction
        } else {
            Uuid::new_v4().to_string()
        };
        fs::write(root.join(notebook_id).join(OWNER), owner).unwrap();
        if committed {
            fs::write(stage.join("committed"), b"committed\n").unwrap();
        }
        stage
    }

    #[test]
    fn reopening_preserves_committed_imports_and_rolls_back_pending_imports() {
        let temp = tempfile::tempdir().unwrap();
        let manager = NotesVault::new(temp.path().join("plugins")).unwrap();
        let workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let vault = manager.scoped(workspace).unwrap();
        let committed = vault.create_notebook("Committed", None, None).unwrap();
        let in_progress = vault.create_notebook("In progress", None, None).unwrap();
        let note = vault
            .create_note(
                &committed.id,
                "Saved",
                "original markdown",
                vec![],
                None,
                None,
            )
            .unwrap();
        let attachment = vault
            .store_attachment(
                &committed.id,
                &note.summary.id,
                "saved.png",
                "image/png",
                b"original bytes",
            )
            .unwrap();
        let root = vault.vaults_dir();
        let metadata = root.join(&committed.id).join(".zicode/vault.json");
        let markdown = vault.note_path(&committed.id, &note.summary.id).unwrap();
        let original_metadata = fs::read(&metadata).unwrap();
        let original_markdown = fs::read(&markdown).unwrap();
        let committed_stage = stage_import(&root, &committed.id, true, true);
        let uncommitted_stage = stage_import(&root, &in_progress.id, true, false);
        drop(vault);

        for _ in 0..2 {
            let recovered = manager.scoped(workspace).unwrap();
            assert!(!committed_stage.exists());
            assert!(!uncommitted_stage.exists());
            assert!(!root.join(&in_progress.id).exists());
            assert_eq!(fs::read(&metadata).unwrap(), original_metadata);
            assert_eq!(fs::read(&markdown).unwrap(), original_markdown);
            let read = recovered.get_note(&committed.id, &note.summary.id).unwrap();
            assert_eq!(read.summary.version, note.summary.version);
            let (bytes, _) = recovered
                .read_attachment(&committed.id, &note.summary.id, &attachment.id)
                .unwrap();
            assert_eq!(bytes, b"original bytes");
        }
    }

    #[test]
    fn invalid_import_owner_keeps_notebook_and_other_workspace_untouched() {
        let temp = tempfile::tempdir().unwrap();
        let manager = NotesVault::new(temp.path().join("plugins")).unwrap();
        let affected = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        let peer = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
        let vault = manager.scoped(affected).unwrap();
        let foreign = vault
            .create_notebook("Foreign to import", None, None)
            .unwrap();
        let root = vault.vaults_dir();
        let metadata = root.join(&foreign.id).join(".zicode/vault.json");
        let original = fs::read(&metadata).unwrap();
        let stage = stage_import(&root, &foreign.id, false, false);
        drop(vault);

        let other = manager.scoped(peer).unwrap();
        let unaffected = other.create_notebook("Independent", None, None).unwrap();
        let note = other
            .create_note(&unaffected.id, "Peer", "peer markdown", vec![], None, None)
            .unwrap();
        drop(other);

        let error = manager.scoped(affected).err().unwrap();
        assert_eq!(error.code, "import_recovery_required");
        assert!(stage.is_dir());
        assert_eq!(fs::read(metadata).unwrap(), original);

        let other = manager.scoped(peer).unwrap();
        let read = other.get_note(&unaffected.id, &note.summary.id).unwrap();
        assert_eq!(read.summary.version, note.summary.version);
        assert_eq!(read.content.trim_end(), "peer markdown");
    }
}
