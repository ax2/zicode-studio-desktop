//! Desktop commands for workspace navigation and saved sessions.

use crate::{
    app_paths, desktop_tools, open_fresh_session_at_path, open_workspace_at_path, workspace_mode,
    WorkspaceLauncher,
};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// Open the native folder picker and, if the user selects a directory, switch
/// the focused ZiCode Studio Desktop window to that workspace. Returns the chosen path, or
/// `None` if cancelled.
#[tauri::command]
pub(crate) async fn open_folder_as_workspace(
    app: AppHandle,
    window: WebviewWindow,
    plugin_id: Option<String>,
) -> Result<Option<String>, String> {
    if workspace_mode::single_default() {
        return Ok(None);
    }
    let picker_app = app.clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        picker_app.dialog().file().blocking_pick_folder()
    })
    .await
    .map_err(|error| format!("Workspace folder picker task failed: {error}"))?;
    let Some(picked) = picked else {
        return Ok(None);
    };
    let path = picked
        .as_path()
        .ok_or_else(|| "Selected folder is not a local path".to_string())?
        .to_path_buf();
    if desktop_tools::source_is_tools(&window)? {
        desktop_tools::open_project(app.clone(), path.clone(), plugin_id).await?;
    } else {
        open_workspace_at_path(&app, Some(&window), &path, None, plugin_id.as_deref())?;
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Open a brand-new session in the given workspace (identified by its
/// file-system path). If the workspace window is already open, spawn a fresh
/// runtime and navigate that window to the new temporary session; otherwise
/// open a new workspace window at the fresh session.
#[tauri::command]
pub(crate) async fn open_new_session_in_workspace(
    app: AppHandle,
    window: WebviewWindow,
    project_path: String,
    scene_id: Option<String>,
    plugin_id: Option<String>,
) -> Result<(), String> {
    let cwd = if workspace_mode::single_default() {
        app_paths::global_workspace_root()?
    } else {
        PathBuf::from(&project_path)
    };
    if !cwd.is_dir() {
        return Err(format!("Project folder no longer exists: {project_path}"));
    }
    open_fresh_session_at_path(
        &app,
        Some(&window),
        &cwd,
        scene_id.as_deref(),
        plugin_id.as_deref(),
    )
}

/// Switch the current window to another registered workspace without leaving
/// the application the user is in: a fresh runtime is spawned for the target
/// project and the window navigates to the same app route (`?app=` preserves
/// the active plugin) instead of always landing on a new Chat session.
#[tauri::command]
pub(crate) async fn switch_window_workspace(
    app: AppHandle,
    window: WebviewWindow,
    project_path: String,
    plugin_id: Option<String>,
) -> Result<(), String> {
    let cwd = PathBuf::from(&project_path);
    if !cwd.is_dir() {
        return Err(format!("Project folder no longer exists: {project_path}"));
    }
    if desktop_tools::source_is_tools(&window)? {
        return desktop_tools::open_project(app, cwd, plugin_id).await;
    }
    open_fresh_session_at_path(&app, Some(&window), &cwd, None, plugin_id.as_deref())
}

#[derive(serde::Serialize)]
pub(crate) struct WorkspaceInfo {
    id: String,
    path: String,
}

/// List every workspace registered in the metadata store so the desktop
/// workspace switcher can offer one-click navigation between opened projects.
#[tauri::command]
pub(crate) fn list_workspaces(app: AppHandle) -> Result<Vec<WorkspaceInfo>, String> {
    let launcher = app
        .try_state::<WorkspaceLauncher>()
        .ok_or_else(|| "Workspace launcher is not ready".to_string())?;
    let metadata = launcher
        .metadata
        .lock()
        .map_err(|_| "ZiCode Studio Desktop metadata store is unavailable".to_string())?;
    Ok(metadata
        .list_workspaces()?
        .into_iter()
        .filter(|(_, path)| workspace_mode::context_allowed(Path::new(path)))
        .map(|(id, path)| WorkspaceInfo { id, path })
        .collect())
}

/// Switch the focused ZiCode Studio Desktop window to `projectPath` and resume the given saved
/// session in it. Used by the sidebar to jump to a session that belongs to a
/// different project without opening a second project window.
#[tauri::command]
pub(crate) async fn open_session_in_project(
    app: AppHandle,
    window: WebviewWindow,
    project_path: String,
    session_id: String,
) -> Result<(), String> {
    let cwd = PathBuf::from(&project_path);
    if !cwd.is_dir() {
        return Err(format!("Project folder no longer exists: {project_path}"));
    }
    let session = session_id.trim();
    let resume = if session.is_empty() {
        None
    } else {
        Some(session.to_string())
    };
    open_workspace_at_path(&app, Some(&window), &cwd, resume.as_deref(), None)
}
