//! Desktop commands for plugin package preview, installation, and trust changes.

use crate::host_server::HostServer;
use crate::plugin_package::SignedPluginPreview;
use crate::plugin_registry;
use std::path::Path;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::DialogExt;

/// Select and validate a local developer plugin directory without installing it.
#[tauri::command]
pub(crate) async fn select_developer_plugin_package(
    app: AppHandle,
) -> Result<Option<plugin_registry::DeveloperPluginPreview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = app.dialog().file().blocking_pick_folder() else {
            return Ok(None);
        };
        let source = picked
            .as_path()
            .ok_or_else(|| "Selected plugin folder is not a local path".to_string())?;
        let host = app
            .try_state::<HostServer>()
            .ok_or_else(|| "Host server is not ready".to_string())?;
        host.preview_developer_plugin(source).map(Some)
    })
    .await
    .map_err(|error| format!("Developer plugin preview task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn install_previewed_developer_plugin(
    app: AppHandle,
    source_path: String,
    content_sha256: String,
) -> Result<plugin_registry::PluginInstallReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = app
            .try_state::<HostServer>()
            .ok_or_else(|| "Host server is not ready".to_string())?;
        host.install_previewed_developer_plugin(Path::new(&source_path), &content_sha256)
    })
    .await
    .map_err(|error| format!("Developer plugin installation task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn select_signed_plugin_package(
    app: AppHandle,
) -> Result<Option<SignedPluginPreview>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(picked) = app
            .dialog()
            .file()
            .add_filter("ZiCode plugin", &["zicode-plugin"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = picked
            .as_path()
            .ok_or_else(|| "Selected signed plugin is not a local file".to_string())?;
        let host = app
            .try_state::<HostServer>()
            .ok_or_else(|| "Host server is not ready".to_string())?;
        host.preview_signed_plugin(path).map(Some)
    })
    .await
    .map_err(|error| format!("Signed plugin preview task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn install_signed_plugin_package(
    app: AppHandle,
    package_path: String,
    manifest_sha256: String,
    trust_publisher: bool,
) -> Result<plugin_registry::PluginInstallReceipt, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = app
            .try_state::<HostServer>()
            .ok_or_else(|| "Host server is not ready".to_string())?;
        host.install_previewed_signed_plugin(
            Path::new(&package_path),
            &manifest_sha256,
            trust_publisher,
        )
    })
    .await
    .map_err(|error| format!("Signed plugin installation task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn rollback_signed_plugin_package(
    app: AppHandle,
    plugin_id: String,
    version: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = app
            .try_state::<HostServer>()
            .ok_or_else(|| "Host server is not ready".to_string())?;
        host.rollback_signed_plugin(&plugin_id, &version)
    })
    .await
    .map_err(|error| format!("Signed plugin rollback task failed: {error}"))?
}

#[tauri::command]
pub(crate) async fn revoke_plugin_publisher(app: AppHandle, key_id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let host = app
            .try_state::<HostServer>()
            .ok_or_else(|| "Host server is not ready".to_string())?;
        host.revoke_plugin_publisher(&key_id)
    })
    .await
    .map_err(|error| format!("Plugin publisher revocation task failed: {error}"))?
}
