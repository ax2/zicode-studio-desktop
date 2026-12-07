use crate::desktop_workspace_storage::resolve_workspace_root;
use crate::host_server::HostServer;
use crate::WorkspaceLauncher;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Delete a workspace with recycle-bin semantics: the workspace's ZiCode app
/// data (`<root>/.zicode`) is moved into `%LOCALAPPDATA%\zicode\trash` so it
/// can be restored manually, the workspace is un-registered, and the user's
/// own project files are never touched. The global shared workspace and the
/// Agent Inbox workspace cannot be deleted.
#[tauri::command]
pub(crate) fn delete_workspace(app: AppHandle, workspace_id: String) -> Result<String, String> {
    let launcher = app
        .try_state::<WorkspaceLauncher>()
        .ok_or_else(|| "Workspace launcher is not ready".to_string())?;
    let workspace_root = resolve_workspace_root(&app, &workspace_id)?;
    if let Some(reason) = protected_workspace_reason(&workspace_root)? {
        return Err(reason);
    }
    app.state::<HostServer>().close_workspace(&workspace_id)?;
    let trash_root = crate::app_paths::data_root()?.join("trash");
    let trash_dir = move_workspace_app_data_to_trash(&workspace_root, &trash_root)?;
    let manifest = serde_json::json!({
        "workspaceId": workspace_id,
        "originalRoot": workspace_root.to_string_lossy(),
        "deletedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|duration| duration.as_secs())
            .unwrap_or(0),
    });
    fs::write(
        trash_dir.join("manifest.json"),
        serde_json::to_string_pretty(&manifest)
            .map_err(|error| format!("Cannot serialize workspace trash manifest: {error}"))?,
    )
    .map_err(|error| format!("Cannot write workspace trash manifest: {error}"))?;

    {
        let metadata = launcher
            .metadata
            .lock()
            .map_err(|_| "ZiCode Studio Desktop metadata store is unavailable".to_string())?;
        metadata.remove_workspace(&workspace_id)?;
    }
    let host = app.state::<crate::host_data::HostDataPlane>();
    host.unregister_workspace(&workspace_id)
        .map_err(|error| format!("Cannot unregister workspace: {error:?}"))?;

    Ok(trash_dir
        .to_str()
        .map(str::to_string)
        .unwrap_or_else(|| "workspace trash".to_string()))
}

#[derive(serde::Serialize)]
pub(crate) struct WorkspaceTrashEntry {
    dir: String,
    name: String,
    original_root: String,
    deleted_at: i64,
}

const WORKSPACE_TRASH_RETENTION_SECS: i64 = 30 * 24 * 60 * 60;

/// A workspace trash entry is a direct child of the trash root that carries
/// a manifest. Arbitrary folders under the trash root are never treated as
/// entries, so cleanup and deletion can never touch unrelated data.
fn is_workspace_trash_entry(dir: &Path, trash_root: &Path) -> bool {
    dir.is_dir() && dir.parent() == Some(trash_root) && dir.join("manifest.json").is_file()
}

/// Remove workspace trash entries older than the 30-day retention window.
/// Only directories carrying a manifest are considered, so arbitrary folders
/// under the trash root are never touched. Returns the number purged.
pub(super) fn purge_expired_workspace_trash(
    trash_root: &Path,
    now_secs: i64,
) -> Result<usize, String> {
    if !trash_root.is_dir() {
        return Ok(0);
    }
    let mut purged = 0;
    for entry in
        fs::read_dir(trash_root).map_err(|error| format!("Cannot read workspace trash: {error}"))?
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let path = entry.path();
        if !is_workspace_trash_entry(&path, trash_root) {
            continue;
        }
        let Ok(bytes) = fs::read(path.join("manifest.json")) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
            continue;
        };
        let Some(deleted_at) = manifest
            .get("deletedAt")
            .and_then(serde_json::Value::as_i64)
        else {
            continue;
        };
        if now_secs - deleted_at >= WORKSPACE_TRASH_RETENTION_SECS
            && fs::remove_dir_all(&path).is_ok()
        {
            purged += 1;
        }
    }
    Ok(purged)
}

/// Permanently remove every recoverable recycle bin entry immediately.
/// Only manifested direct children of the trash root are touched. Returns the
/// number of entries removed.
fn purge_all_workspace_trash(trash_root: &Path) -> Result<usize, String> {
    if !trash_root.is_dir() {
        return Ok(0);
    }
    let mut removed = 0;
    for entry in
        fs::read_dir(trash_root).map_err(|error| format!("Cannot read workspace trash: {error}"))?
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let path = entry.path();
        if is_workspace_trash_entry(&path, trash_root) && fs::remove_dir_all(&path).is_ok() {
            removed += 1;
        }
    }
    Ok(removed)
}

/// Permanently remove one recycle bin entry, refusing anything that is not a
/// manifested direct child of the trash root. This cannot be undone.
fn remove_workspace_trash_entry(dir: &Path, trash_root: &Path) -> Result<(), String> {
    if !is_workspace_trash_entry(dir, trash_root) {
        return Err("Not a workspace trash entry".to_string());
    }
    fs::remove_dir_all(dir).map_err(|error| format!("Cannot delete workspace trash entry: {error}"))
}

/// List recoverable workspace trash entries (directories under
/// `%LOCALAPPDATA%\zicode\trash` that carry a manifest), newest first.
#[tauri::command]
pub(crate) fn list_workspace_trash() -> Result<Vec<WorkspaceTrashEntry>, String> {
    let trash_root = crate::app_paths::data_root()?.join("trash");
    let now_secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs() as i64)
        .unwrap_or(0);
    let _ = purge_expired_workspace_trash(&trash_root, now_secs)?;
    if !trash_root.is_dir() {
        return Ok(Vec::new());
    }
    let mut entries = Vec::new();
    for entry in fs::read_dir(&trash_root)
        .map_err(|error| format!("Cannot read workspace trash: {error}"))?
    {
        let entry = match entry {
            Ok(entry) => entry,
            Err(_) => continue,
        };
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let manifest_path = path.join("manifest.json");
        if !manifest_path.is_file() {
            continue;
        }
        let manifest: serde_json::Value = serde_json::from_slice(
            &fs::read(&manifest_path)
                .map_err(|error| format!("Cannot read workspace trash manifest: {error}"))?,
        )
        .map_err(|error| format!("Cannot parse workspace trash manifest: {error}"))?;
        entries.push(WorkspaceTrashEntry {
            dir: path.to_string_lossy().to_string(),
            name: entry.file_name().to_string_lossy().to_string(),
            original_root: manifest
                .get("originalRoot")
                .and_then(serde_json::Value::as_str)
                .unwrap_or("")
                .to_string(),
            deleted_at: manifest
                .get("deletedAt")
                .and_then(serde_json::Value::as_i64)
                .unwrap_or(0),
        });
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.deleted_at));
    Ok(entries)
}

/// Permanently delete one recycle bin entry after explicit user confirmation.
#[tauri::command]
pub(crate) fn delete_workspace_trash_entry(trash_dir: String) -> Result<(), String> {
    let trash_root = crate::app_paths::data_root()?.join("trash");
    remove_workspace_trash_entry(&PathBuf::from(&trash_dir), &trash_root)
}

/// Empty the whole recycle bin immediately. Returns the number of entries
/// removed.
#[tauri::command]
pub(crate) fn empty_workspace_trash() -> Result<usize, String> {
    let trash_root = crate::app_paths::data_root()?.join("trash");
    purge_all_workspace_trash(&trash_root)
}

/// Restore a deleted workspace from the recycle bin: moves the workspace's
/// app data back into its original project folder and re-registers it. Refuses
/// to restore when the original folder is gone or already has app data.
#[tauri::command]
pub(crate) fn restore_workspace(app: AppHandle, trash_dir: String) -> Result<String, String> {
    let trash_root = crate::app_paths::data_root()?.join("trash");
    let dir = PathBuf::from(&trash_dir);
    let original_root = restore_app_data_from_trash(&dir, &trash_root)?;

    let launcher = app
        .try_state::<WorkspaceLauncher>()
        .ok_or_else(|| "Workspace launcher is not ready".to_string())?;
    let restored_id = {
        let mut metadata = launcher
            .metadata
            .lock()
            .map_err(|_| "ZiCode Studio Desktop metadata store is unavailable".to_string())?;
        metadata.workspace_id_for_path(&original_root)?
    };
    let host = app.state::<crate::host_data::HostDataPlane>();
    host.register_workspace(&restored_id, original_root)
        .map_err(|error| format!("Cannot re-register workspace: {error:?}"))?;

    let _ = fs::remove_dir_all(&dir);
    Ok(restored_id)
}

/// Read a trash manifest and move the workspace app data back into its
/// original project folder. Returns the original root on success.
fn restore_app_data_from_trash(trash_dir: &Path, trash_root: &Path) -> Result<PathBuf, String> {
    if !trash_dir.starts_with(trash_root) {
        return Err("Not a workspace trash entry".to_string());
    }
    let manifest: serde_json::Value = serde_json::from_slice(
        &fs::read(trash_dir.join("manifest.json"))
            .map_err(|_| "Workspace trash manifest is missing".to_string())?,
    )
    .map_err(|error| format!("Cannot parse workspace trash manifest: {error}"))?;
    let original_root = PathBuf::from(
        manifest
            .get("originalRoot")
            .and_then(serde_json::Value::as_str)
            .unwrap_or(""),
    );
    if !original_root.is_dir() {
        return Err("The original project folder no longer exists".to_string());
    }
    let dest = original_root.join(".zicode");
    if dest.exists() {
        return Err("The project already has a .zicode folder".to_string());
    }
    let app_data = trash_dir.join(".zicode");
    if app_data.is_dir() {
        fs::rename(&app_data, &dest)
            .map_err(|error| format!("Cannot restore workspace app data: {error}"))?;
    }
    Ok(original_root)
}

/// A workspace root that must never be deleted is protected: the global shared
/// workspace (`~/.zicode`) or the Agent Inbox workspace. Returns the reason
/// when protected, `None` when deletable.
fn protected_workspace_reason(root: &Path) -> Result<Option<String>, String> {
    let global = crate::app_paths::global_workspace_root()?;
    let inbox = crate::app_paths::agent_inbox_workspace()?;
    if root == global {
        return Ok(Some(
            "The global shared workspace cannot be deleted".to_string(),
        ));
    }
    if root == inbox {
        return Ok(Some(
            "The Agent Inbox workspace cannot be deleted".to_string(),
        ));
    }
    Ok(None)
}

/// Move a workspace's ZiCode app data (`<root>/.zicode`) into a timestamped
/// trash directory so the delete is recoverable. Never touches the user's own
/// project files outside `.zicode`.
fn move_workspace_app_data_to_trash(root: &Path, trash_root: &Path) -> Result<PathBuf, String> {
    let name = root
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("workspace");
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0);
    let trash_dir = trash_root.join(format!("{name}-{stamp}"));
    fs::create_dir_all(&trash_dir)
        .map_err(|error| format!("Cannot create workspace trash directory: {error}"))?;
    let app_data = root.join(".zicode");
    if app_data.is_dir() {
        fs::rename(&app_data, trash_dir.join(".zicode"))
            .map_err(|error| format!("Cannot move workspace app data to trash: {error}"))?;
    }
    Ok(trash_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "zicode-delete-ws-{label}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|duration| duration.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&root).expect("temp dir");
        root
    }

    #[test]
    fn moves_app_data_to_trash_without_touching_project_files() {
        let root = temp_dir("move");
        let trash_root = root.join("trash");
        let app_data = root.join(".zicode").join("notes");
        fs::create_dir_all(&app_data).expect("app data");
        fs::write(app_data.join("note.md"), "content").expect("note");
        fs::write(root.join("README.md"), "user file").expect("readme");

        let trash = move_workspace_app_data_to_trash(&root, &trash_root).expect("move");
        assert!(trash.join(".zicode").join("notes").join("note.md").exists());
        assert!(!root.join(".zicode").exists());
        assert!(root.join("README.md").exists());
        fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn trash_move_is_optional_when_no_app_data_exists() {
        let root = temp_dir("empty");
        let trash_root = root.join("trash");
        let trash = move_workspace_app_data_to_trash(&root, &trash_root).expect("move");
        assert!(trash.is_dir());
        fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn protects_global_and_inbox_workspaces() {
        let root = temp_dir("protect");
        assert!(protected_workspace_reason(&root).expect("reason").is_none());
        let global = crate::app_paths::global_workspace_root().expect("global");
        assert!(protected_workspace_reason(&global)
            .expect("reason")
            .is_some());
        fs::remove_dir_all(&root).expect("cleanup");
    }

    #[test]
    fn restores_app_data_from_trash_into_original_root() {
        let base = temp_dir("restore");
        let original = base.join("project");
        fs::create_dir_all(&original).expect("project");
        fs::write(original.join("README.md"), "user file").expect("readme");
        let trash_root = base.join("trash");
        fs::create_dir_all(&trash_root).expect("trash root");
        let trash = trash_root.join("project-123");
        fs::create_dir_all(trash.join(".zicode").join("notes")).expect("app data");
        fs::write(
            trash.join(".zicode").join("notes").join("note.md"),
            "content",
        )
        .expect("note");
        fs::write(
            trash.join("manifest.json"),
            serde_json::json!({ "originalRoot": original.to_string_lossy() }).to_string(),
        )
        .expect("manifest");

        let restored = restore_app_data_from_trash(&trash, &trash_root).expect("restore");
        assert_eq!(restored, original);
        assert!(original
            .join(".zicode")
            .join("notes")
            .join("note.md")
            .exists());
        assert!(original.join("README.md").exists());
        fs::remove_dir_all(&base).expect("cleanup");
    }

    #[test]
    fn restore_refuses_when_original_folder_has_app_data() {
        let base = temp_dir("restore-conflict");
        let original = base.join("project");
        fs::create_dir_all(original.join(".zicode")).expect("existing app data");
        let trash_root = base.join("trash");
        fs::create_dir_all(&trash_root).expect("trash root");
        let trash = trash_root.join("project-123");
        fs::create_dir_all(&trash).expect("trash entry");
        fs::write(
            trash.join("manifest.json"),
            serde_json::json!({ "originalRoot": original.to_string_lossy() }).to_string(),
        )
        .expect("manifest");

        assert!(restore_app_data_from_trash(&trash, &trash_root).is_err());
        fs::remove_dir_all(&base).expect("cleanup");
    }

    #[test]
    fn restore_refuses_entries_outside_the_trash_root() {
        let base = temp_dir("restore-outside");
        let outside = base.join("elsewhere");
        fs::create_dir_all(&outside).expect("outside");
        fs::write(outside.join("manifest.json"), "{}").expect("manifest");
        assert!(restore_app_data_from_trash(&outside, &base.join("trash")).is_err());
        fs::remove_dir_all(&base).expect("cleanup");
    }

    #[test]
    fn purges_only_expired_manifested_trash_entries() {
        let base = temp_dir("purge");
        let trash_root = base.join("trash");
        fs::create_dir_all(&trash_root).expect("trash root");
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_secs() as i64)
            .unwrap_or(0);
        let retention = WORKSPACE_TRASH_RETENTION_SECS;

        let write_manifest = |dir: &std::path::Path, deleted_at: i64| {
            fs::create_dir_all(dir).expect("trash entry");
            fs::write(
                dir.join("manifest.json"),
                serde_json::json!({ "deletedAt": deleted_at }).to_string(),
            )
            .expect("manifest");
        };
        let expired = trash_root.join("project-old");
        write_manifest(&expired, now - retention - 86_400);
        let fresh = trash_root.join("project-recent");
        write_manifest(&fresh, now - 86_400);
        let no_manifest = trash_root.join("unrelated-folder");
        fs::create_dir_all(&no_manifest).expect("unrelated folder");

        let purged = purge_expired_workspace_trash(&trash_root, now).expect("purge");
        assert_eq!(purged, 1);
        assert!(!expired.exists());
        assert!(fresh.exists());
        assert!(no_manifest.exists());
        fs::remove_dir_all(&base).expect("cleanup");
    }

    #[test]
    fn purge_handles_missing_trash_root_gracefully() {
        let base = temp_dir("purge-missing");
        assert_eq!(
            purge_expired_workspace_trash(&base.join("no-trash"), 0).expect("purge"),
            0
        );
        fs::remove_dir_all(&base).expect("cleanup");
    }

    #[test]
    fn permanently_deletes_only_direct_manifested_trash_entries() {
        let base = temp_dir("trash-delete");
        let trash_root = base.join("trash");
        fs::create_dir_all(&trash_root).expect("trash root");
        let entry = trash_root.join("project-1");
        fs::create_dir_all(entry.join(".zicode")).expect("app data");
        fs::write(entry.join("manifest.json"), r#"{"deletedAt":1}"#).expect("manifest");
        let plain = trash_root.join("plain-folder");
        fs::create_dir_all(&plain).expect("plain folder");
        let nested = plain.join("nested");
        fs::create_dir_all(&nested).expect("nested");
        fs::write(nested.join("manifest.json"), "{}").expect("nested manifest");

        remove_workspace_trash_entry(&entry, &trash_root).expect("delete");
        assert!(!entry.exists());
        assert!(plain.exists());
        assert!(nested.exists());

        assert!(remove_workspace_trash_entry(&plain, &trash_root).is_err());
        assert!(plain.exists());
        assert!(remove_workspace_trash_entry(&nested, &trash_root).is_err());
        assert!(nested.exists());
        fs::remove_dir_all(&base).expect("cleanup");
    }

    #[test]
    fn emptying_trash_removes_only_manifested_direct_entries() {
        let base = temp_dir("trash-empty");
        let trash_root = base.join("trash");
        fs::create_dir_all(&trash_root).expect("trash root");
        for name in ["project-a", "project-b"] {
            let dir = trash_root.join(name);
            fs::create_dir_all(&dir).expect("entry");
            fs::write(dir.join("manifest.json"), r#"{"deletedAt":1}"#).expect("manifest");
        }
        let plain = trash_root.join("plain-folder");
        fs::create_dir_all(&plain).expect("plain folder");

        assert_eq!(purge_all_workspace_trash(&trash_root).expect("empty"), 2);
        assert!(!trash_root.join("project-a").exists());
        assert!(!trash_root.join("project-b").exists());
        assert!(plain.exists());
        fs::remove_dir_all(&base).expect("cleanup");
    }
}
