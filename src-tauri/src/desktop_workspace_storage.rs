use crate::{backup_store, project_storage, WorkspaceLauncher};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Manager};

/// Read-only logical sizes for common generated directories in a registered workspace.
static PROJECT_STORAGE_SCAN_LIMIT: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();

#[tauri::command]
pub(crate) async fn inspect_project_storage(
    app: AppHandle,
    workspace_id: String,
    directory: String,
    deep: Option<bool>,
) -> Result<project_storage::StorageReport, String> {
    let root = resolve_workspace_root(&app, &workspace_id)?;
    let gate = PROJECT_STORAGE_SCAN_LIMIT
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(1)))
        .clone();
    let permit = gate
        .try_acquire_owned()
        .map_err(|_| "project_storage_busy".to_string())?;
    let worker = tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        project_storage::inspect(&root, &directory, deep.unwrap_or(false))
    });
    let timeout = if deep.unwrap_or(false) { 190 } else { 8 };
    match tokio::time::timeout(std::time::Duration::from_secs(timeout), worker).await {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("project_storage_unavailable".into()),
        Err(_) => Err("project_storage_timeout".into()),
    }
}

/// Snapshot the workspace's `.zicode` app data into `~/.zicode/backups`.
#[tauri::command]
pub(crate) fn create_workspace_backup(
    app: AppHandle,
    workspace_id: String,
) -> Result<backup_store::WorkspaceBackup, String> {
    let workspace_root = resolve_workspace_root(&app, &workspace_id)?;
    backup_store::create_workspace_backup(&workspace_id, &workspace_root)
}

pub(crate) fn resolve_workspace_root(
    app: &AppHandle,
    workspace_id: &str,
) -> Result<PathBuf, String> {
    let launcher = app
        .try_state::<WorkspaceLauncher>()
        .ok_or_else(|| "Workspace launcher is not ready".to_string())?;
    let metadata = launcher
        .metadata
        .lock()
        .map_err(|_| "ZiCode Studio Desktop metadata store is unavailable".to_string())?;
    let workspace_root = metadata
        .list_workspaces()?
        .into_iter()
        .find(|(id, _)| id == workspace_id)
        .map(|(_, path)| path)
        .ok_or_else(|| "Workspace is not registered".to_string())?;
    Ok(PathBuf::from(workspace_root))
}

/// List available workspace snapshots, newest first.
#[tauri::command]
pub(crate) fn list_workspace_backups(
    workspace_id: String,
) -> Result<Vec<backup_store::WorkspaceBackup>, String> {
    backup_store::list_workspace_backups(&workspace_id)
}

/// Permanently remove one workspace snapshot.
#[tauri::command]
pub(crate) fn delete_workspace_backup(
    workspace_id: String,
    backup_id: String,
) -> Result<(), String> {
    backup_store::delete_workspace_backup(&workspace_id, &backup_id)
}

/// Queue a confirmed restore for the next startup, before workspace writers open.
#[tauri::command]
pub(crate) fn restore_workspace_backup(
    app: AppHandle,
    workspace_id: String,
    backup_id: String,
) -> Result<backup_store::RestoreRequest, String> {
    resolve_workspace_root(&app, &workspace_id)?;
    backup_store::enqueue_workspace_restore(&workspace_id, &backup_id)
}

#[tauri::command]
pub(crate) fn workspace_restore_outcome(
    app: AppHandle,
    workspace_id: String,
) -> Result<Option<backup_store::WorkspaceRestoreStatus>, String> {
    resolve_workspace_root(&app, &workspace_id)?;
    backup_store::workspace_restore_outcome(&workspace_id)
}
