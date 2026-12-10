//! Parent-window picker for the existing JSON format tool.
use crate::{host_server::HostServer, resource_export_picker::context};
use serde_json::Value;
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[tauri::command]
pub(crate) async fn select_json_original(
    window: WebviewWindow,
    workspace_id: String,
    owner: Value,
) -> Result<Option<Value>, String> {
    let original = context(&window, &workspace_id)?;
    let host = window.state::<HostServer>();
    let expected = host.json_original_scope(&original, owner.clone())?;
    let directory = expected.0.clone();
    let picker = window.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        picker
            .dialog()
            .file()
            .set_directory(directory)
            .add_filter("JSON", &["json"])
            .blocking_pick_file()
    })
    .await
    .map_err(|_| "resource_file_picker_unavailable")?;
    if context(&window, &workspace_id).ok().as_ref() != Some(&original) {
        return Err("resource_authorization_changed".into());
    }
    let Some(selected) = selected else {
        return Ok(None);
    };
    let path = selected
        .into_path()
        .map_err(|_| "resource_file_path_invalid")?;
    let preview = host
        .prepare_native_json_original(original.clone(), owner.clone(), expected, path)
        .await?;
    if context(&window, &workspace_id).ok().as_ref() != Some(&original) {
        if let Some(id) = preview["files"][0]["grantId"].as_str() {
            let _ = host.cancel_native_json_original(&original, owner, id.to_owned());
        }
        return Err("resource_authorization_changed".into());
    }
    Ok(Some(preview))
}

#[tauri::command]
pub(crate) async fn commit_json_original(
    window: WebviewWindow,
    workspace_id: String,
    owner: Value,
    grant_id: String,
    confirmed: bool,
) -> Result<Value, String> {
    let original = context(&window, &workspace_id)?;
    let host = window.state::<HostServer>();
    let result = host
        .commit_native_json_original(original.clone(), owner, grant_id, confirmed)
        .await?;
    if context(&window, &workspace_id).ok().as_ref() != Some(&original) {
        host.discard_native_resource(&result);
        return Err("resource_authorization_changed".into());
    }
    Ok(result)
}

#[tauri::command]
pub(crate) fn cancel_json_original(
    window: WebviewWindow,
    workspace_id: String,
    owner: Value,
    grant_id: String,
) -> Result<Value, String> {
    window.state::<HostServer>().cancel_native_json_original(
        &context(&window, &workspace_id)?,
        owner,
        grant_id,
    )
}
