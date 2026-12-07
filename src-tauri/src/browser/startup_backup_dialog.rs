//! Native file selection and owner-bound review for the global startup setting.
use super::profile_backup_files::{read_file, write_file};
use super::startup_backup_review::Reviews;
use crate::browser_store::Store;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{LazyLock, Mutex};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;

static REVIEWS: LazyLock<Mutex<Reviews>> = LazyLock::new(Default::default);

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Export,
    Preview,
    Apply { review_id: String, confirmed: bool },
    Cancel { review_id: String },
}

pub(super) async fn handle(window: WebviewWindow, request: Request) -> Result<Value, String> {
    let owner = window.label().to_owned();
    if crate::browser_windows::private(&owner) {
        return Err("Startup settings backup is unavailable in private windows".into());
    }
    let root = crate::app_paths::data_root()?.join("browser");
    match request {
        Request::Export => {
            let backup = tauri::async_runtime::spawn_blocking(move || {
                Store::open(&root)?.export_startup_backup()
            })
            .await
            .map_err(|_| "Startup settings worker stopped")??;
            let parent = window.clone();
            let selected = tauri::async_runtime::spawn_blocking(move || {
                parent
                    .dialog()
                    .file()
                    .set_parent(&parent)
                    .set_file_name("studio-startup-settings.json")
                    .add_filter("JSON", &["json"])
                    .blocking_save_file()
            })
            .await
            .map_err(|_| "Startup settings file picker unavailable")?;
            let Some(selected) = selected else {
                return Ok(Value::Null);
            };
            crate::require_workspace_window(&window)?;
            let path = selected
                .into_path()
                .map_err(|_| "Invalid startup settings destination")?;
            tauri::async_runtime::spawn_blocking(move || {
                write_file(&path, &backup)
                    .map_err(|_| "Could not save startup settings backup".to_owned())
            })
            .await
            .map_err(|_| "Startup settings worker stopped")?
        }
        Request::Preview => {
            let parent = window.clone();
            let selected = tauri::async_runtime::spawn_blocking(move || {
                parent
                    .dialog()
                    .file()
                    .set_parent(&parent)
                    .add_filter("JSON", &["json"])
                    .blocking_pick_file()
            })
            .await
            .map_err(|_| "Startup settings file picker unavailable")?;
            let Some(selected) = selected else {
                return Ok(Value::Null);
            };
            crate::require_workspace_window(&window)?;
            let path = selected
                .into_path()
                .map_err(|_| "Choose a startup settings JSON file")?;
            tauri::async_runtime::spawn_blocking(move || {
                let text =
                    read_file(&path).map_err(|_| "Could not read startup settings backup")?;
                let preview = Store::open(&root)?.preview_startup_backup(&text)?;
                let mut reviews = REVIEWS
                    .lock()
                    .map_err(|_| "Startup settings preview unavailable")?;
                Ok(reviews.insert(owner, preview))
            })
            .await
            .map_err(|_| "Startup settings worker stopped")?
        }
        Request::Apply {
            review_id,
            confirmed,
        } => {
            let preview = {
                let mut reviews = REVIEWS
                    .lock()
                    .map_err(|_| "Startup settings preview unavailable")?;
                reviews.take(&owner, &review_id, confirmed)?
            };
            tauri::async_runtime::spawn_blocking(move || {
                let changed = Store::open(&root)?.apply_startup_backup(preview)?;
                Ok(json!({"changed":changed}))
            })
            .await
            .map_err(|_| "Startup settings worker stopped")?
        }
        Request::Cancel { review_id } => {
            let mut reviews = REVIEWS
                .lock()
                .map_err(|_| "Startup settings preview unavailable")?;
            reviews.cancel(&owner, &review_id);
            Ok(Value::Null)
        }
    }
}
