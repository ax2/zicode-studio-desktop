use super::profile_backup_files::{preview_file, write_file, Reviews, DEFAULT_FILENAME};
use crate::browser_store::Store;
use serde::Deserialize;
use serde_json::{json, Value};
use std::sync::{LazyLock, Mutex, MutexGuard};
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
    Profiles,
    Export {
        profile_id: String,
    },
    Preview {
        profile_id: String,
    },
    Apply {
        profile_id: String,
        review_id: String,
        confirmed: bool,
    },
    Cancel {
        review_id: String,
    },
}

fn reviews() -> Result<MutexGuard<'static, Reviews>, String> {
    REVIEWS
        .lock()
        .map_err(|_| "Browser profile settings preview is unavailable".into())
}

pub(super) async fn handle(window: WebviewWindow, request: Request) -> Result<Value, String> {
    let owner = window.label().to_owned();
    if crate::browser_windows::private(&owner) {
        return Err("Browser profile backups are unavailable in private windows".into());
    }
    let root = crate::app_paths::data_root()?.join("browser");
    match request {
        Request::Profiles => tauri::async_runtime::spawn_blocking(move || {
            Store::open(&root)?.portable_profile_list(&owner)
        })
        .await
        .map_err(|_| "Browser profile settings worker stopped")?,
        Request::Export { profile_id } => {
            let backup = tauri::async_runtime::spawn_blocking(move || {
                Store::open(&root)?.export_portable_settings(&profile_id)
            })
            .await
            .map_err(|_| "Browser profile settings worker stopped")??;
            let parent = window.clone();
            let selected = tauri::async_runtime::spawn_blocking(move || {
                parent
                    .dialog()
                    .file()
                    .set_parent(&parent)
                    .set_file_name(DEFAULT_FILENAME)
                    .add_filter("JSON", &["json"])
                    .blocking_save_file()
            })
            .await
            .map_err(|_| "Browser profile settings file picker unavailable")?;
            let Some(selected) = selected else {
                return Ok(Value::Null);
            };
            crate::require_workspace_window(&window)?;
            let path = selected
                .into_path()
                .map_err(|_| "Invalid browser profile settings destination")?;
            tauri::async_runtime::spawn_blocking(move || write_file(&path, &backup))
                .await
                .map_err(|_| "Browser profile settings worker stopped")?
        }
        Request::Preview { profile_id } => {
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
            .map_err(|_| "Browser profile settings file picker unavailable")?;
            let Some(selected) = selected else {
                return Ok(Value::Null);
            };
            crate::require_workspace_window(&window)?;
            let path = selected
                .into_path()
                .map_err(|_| "Choose a browser profile settings JSON file")?;
            tauri::async_runtime::spawn_blocking(move || {
                let preview = preview_file(&Store::open(&root)?, profile_id, &path)?;
                reviews()?.insert(owner, preview)
            })
            .await
            .map_err(|_| "Browser profile settings worker stopped")?
        }
        Request::Apply {
            profile_id,
            review_id,
            confirmed,
        } => {
            let preview = reviews()?.take(&owner, &profile_id, &review_id, confirmed)?;
            tauri::async_runtime::spawn_blocking(move || {
                let changed =
                    Store::open(&root)?.apply_portable_settings(&profile_id, preview, confirmed)?;
                Ok(json!({ "profileId": profile_id, "changed": changed }))
            })
            .await
            .map_err(|_| "Browser profile settings worker stopped")?
        }
        Request::Cancel { review_id } => {
            reviews()?.cancel(&owner, &review_id);
            Ok(Value::Null)
        }
    }
}
