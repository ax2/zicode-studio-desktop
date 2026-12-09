//! Native commands for automation inventory and worker controls, including the update lease.

use crate::{
    automation_inventory, automation_login_start, automation_worker, require_workspace_window,
    static_dir_for_resource, WorkspaceLauncher,
};
use tauri::{AppHandle, Manager, WebviewWindow};

/// Read-only visibility into automation rules in all registered workspaces.
/// Scanning is bounded and runs off the UI thread; it never dispatches tasks.
#[tauri::command]
pub(crate) async fn list_automation_workspaces(
    app: AppHandle,
) -> Result<Vec<automation_inventory::AutomationWorkspaceStatus>, String> {
    let launcher = app
        .try_state::<WorkspaceLauncher>()
        .ok_or_else(|| "Workspace launcher is not ready".to_string())?;
    let workspaces = launcher
        .metadata
        .lock()
        .map_err(|_| "ZiCode Studio Desktop metadata store is unavailable".to_string())?
        .list_workspaces()?;
    tauri::async_runtime::spawn_blocking(move || {
        automation_inventory::scan_registered_workspaces(workspaces)
    })
    .await
    .map_err(|error| format!("Automation inventory stopped unexpectedly: {error}"))
}

#[derive(Default)]
pub(crate) struct BackgroundWorkerUpdateLease(
    tokio::sync::Mutex<Option<(String, automation_worker::UpdateLease)>>,
);

pub(crate) async fn reserve_background_worker_for_update(
    app: &AppHandle,
    window: &WebviewWindow,
) -> Result<(), String> {
    require_workspace_window(window)?;
    let state = app.state::<BackgroundWorkerUpdateLease>();
    let mut held = state.0.lock().await;
    if held.is_some() {
        return Err("An app update is already in progress".into());
    }
    let lease = automation_worker::stop_for_update().await?;
    *held = Some((window.label().to_owned(), lease));
    Ok(())
}

pub(crate) async fn release_background_worker_update_lease(
    app: &AppHandle,
    window: &WebviewWindow,
    restart_on_failure: bool,
) -> Result<(), String> {
    require_workspace_window(window)?;
    let state = app.state::<BackgroundWorkerUpdateLease>();
    let mut held = state.0.lock().await;
    let lease = if held
        .as_ref()
        .is_some_and(|(owner, _)| owner == window.label())
    {
        held.take().map(|(_, lease)| lease)
    } else {
        None
    };
    drop(held);
    if let Some(lease) = lease {
        let was_running = lease.was_running();
        drop(lease);
        if restart_on_failure && was_running {
            let public_dir = static_dir_for_resource(app.path().resource_dir().ok());
            tauri::async_runtime::spawn_blocking(move || {
                automation_worker::resume_after_update(&public_dir)
            })
            .await
            .map_err(|error| format!("Automation worker restart stopped: {error}"))??;
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn background_automation_worker_status(window: WebviewWindow) -> Result<String, String> {
    require_workspace_window(&window)?;
    automation_worker::status().map(str::to_owned)
}

#[tauri::command]
pub(crate) async fn start_background_automation_worker(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<String, String> {
    require_workspace_window(&window)?;
    let public_dir = static_dir_for_resource(app.path().resource_dir().ok());
    tauri::async_runtime::spawn_blocking(move || automation_worker::start(&public_dir))
        .await
        .map_err(|error| format!("Automation worker launch stopped: {error}"))?
        .map(str::to_owned)
}

#[tauri::command]
pub(crate) async fn background_automation_login_start_enabled(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<bool, String> {
    require_workspace_window(&window)?;
    tauri::async_runtime::spawn_blocking(move || automation_login_start::enabled(&app))
        .await
        .map_err(|error| format!("Background login start check stopped: {error}"))?
}

#[tauri::command]
pub(crate) async fn set_background_automation_login_start(
    app: AppHandle,
    window: WebviewWindow,
    enabled: bool,
) -> Result<bool, String> {
    require_workspace_window(&window)?;
    let public_dir = static_dir_for_resource(app.path().resource_dir().ok());
    if enabled && !public_dir.join("index.html").is_file() {
        return Err("Automation worker resources are unavailable".into());
    }
    tauri::async_runtime::spawn_blocking(move || automation_login_start::set(&app, enabled))
        .await
        .map_err(|error| format!("Background login start update stopped: {error}"))?
}

#[tauri::command]
pub(crate) fn stop_background_automation_worker(window: WebviewWindow) -> Result<String, String> {
    require_workspace_window(&window)?;
    automation_worker::request_stop_explicit()?;
    Ok("stopping".into())
}

#[tauri::command]
pub(crate) async fn prepare_background_automation_worker_for_update(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<(), String> {
    reserve_background_worker_for_update(&app, &window).await
}

#[tauri::command]
pub(crate) async fn finish_background_automation_worker_update(
    app: AppHandle,
    window: WebviewWindow,
    restart_on_failure: bool,
) -> Result<(), String> {
    release_background_worker_update_lease(&app, &window, restart_on_failure).await
}
