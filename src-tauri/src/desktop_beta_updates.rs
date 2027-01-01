//! Beta-channel update checks and installation.

use crate::desktop_automation::{
    release_background_worker_update_lease, reserve_background_worker_for_update,
};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_updater::UpdaterExt;

const BETA_UPDATE_ENDPOINT: &str =
    "https://github.com/ax2/zicode-studio-desktop/releases/download/beta/latest.json";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BetaUpdateInfo {
    version: String,
    date: Option<String>,
    body: Option<String>,
}

fn beta_updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    if cfg!(feature = "studio-development") {
        return Err("Development builds only accept development releases".into());
    }
    let endpoint = reqwest::Url::parse(BETA_UPDATE_ENDPOINT)
        .map_err(|error| format!("Invalid beta updater endpoint: {error}"))?;
    app.updater_builder()
        .endpoints(vec![endpoint])
        .map_err(|error| format!("Invalid beta updater configuration: {error}"))?
        .build()
        .map_err(|error| format!("Failed to initialize beta updater: {error}"))
}

#[tauri::command]
pub async fn check_beta_update(app: AppHandle) -> Result<Option<BetaUpdateInfo>, String> {
    let updater = beta_updater(&app)?;
    let update = updater
        .check()
        .await
        .map_err(|error| format!("Beta update check failed: {error}"))?;
    Ok(update.map(|update| BetaUpdateInfo {
        version: update.version,
        date: update.date.map(|date| date.to_string()),
        body: update.body,
    }))
}

#[tauri::command]
pub async fn install_beta_update(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    let updater = beta_updater(&app)?;
    let update = updater
        .check()
        .await
        .map_err(|error| format!("Beta update check failed: {error}"))?
        .ok_or_else(|| "No beta update is available".to_string())?;
    reserve_background_worker_for_update(&app, &window).await?;
    let result = update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| format!("Beta update installation failed: {error}"));
    if result.is_err() {
        if let Err(error) = release_background_worker_update_lease(&app, &window, true).await {
            log::warn!("[automation-worker] could not resume after beta update failure: {error}");
        }
    }
    result
}
