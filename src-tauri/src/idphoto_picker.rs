//! The normal Studio window confirms one picker-selected original for the next PNG.
use crate::{
    host_server::{HostServer, IdPhotoOriginal, IDPHOTO_SCOPE_CHANGED},
    idphoto::{IdPhotoRequest, IdPhotoResult},
    resource_export_picker::context,
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

#[tauri::command]
pub(crate) async fn generate_idphoto_from_original(
    window: WebviewWindow,
    workspace_id: String,
    options: serde_json::Value,
) -> Result<Option<IdPhotoResult>, String> {
    let mut args = options
        .as_object()
        .cloned()
        .ok_or("Invalid ID Photo options")?;
    if args.contains_key("image") || args.contains_key("crop") {
        return Err("Original photo layout requires automatic crop and a native selection.".into());
    }
    // Only the legacy input needs this field. The original comes from the native picker.
    args.insert("image".into(), serde_json::Value::String(String::new()));
    let request: IdPhotoRequest = serde_json::from_value(serde_json::Value::Object(args))
        .map_err(|_| "Invalid ID Photo options")?;

    let initial = context(&window, &workspace_id)?;
    let scope = window
        .state::<HostServer>()
        .idphoto_original_scope(&initial)?;
    let root = scope.root.clone();
    #[cfg(windows)]
    let chinese = crate::desktop_tray::translation_locale(window.app_handle()).starts_with("zh");
    #[cfg(not(windows))]
    let chinese = false;
    let check_window = window.clone();
    let workspace = workspace_id.clone();
    let check_scope = move || {
        let current = context(&check_window, &workspace)?;
        if current != initial
            || check_window
                .state::<HostServer>()
                .idphoto_original_scope(&current)?
                != scope
        {
            return Err(IDPHOTO_SCOPE_CHANGED.into());
        }
        Ok(())
    };
    let picker_window = window.clone();
    let directory = root.clone();
    let selected = tauri::async_runtime::spawn_blocking(move || {
        let file = picker_window
            .dialog()
            .file()
            .set_directory(directory)
            .add_filter(
                if chinese { "照片" } else { "Photo" },
                &["png", "jpg", "jpeg", "webp"],
            )
            .blocking_pick_file();
        file.map(|file| {
            let path = file
                .into_path()
                .map_err(|_| "Choose a photo from a local folder.")?;
            IdPhotoOriginal::open(&path)
        })
        .transpose()
    })
    .await
    .map_err(|_| "The ID Photo picker is unavailable.")??;
    let Some(selected) = selected else {
        return Ok(None);
    };
    check_scope()?;
    let name = &selected.name;
    let length = selected.length;
    let (title, message) = if chinese {
        (
            "证件照排版",
            format!("确认读取原图并在本机自动裁剪，生成新的 PNG 排版？\n\n{name}（{length} 字节）"),
        )
    } else {
        ("ID Photo Layout", format!("Read this original photo, crop it automatically and save a new PNG sheet on this device?\n\n{name} ({length} bytes)"))
    };
    let (send, response) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(message)
        .title(title)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |ok| {
            let _ = send.send(ok);
        });
    let confirmed = response.await.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        selected.generate(confirmed, &request, &root, &workspace_id, check_scope)
    })
    .await
    .map_err(|_| "The ID Photo layout is unavailable.")?
}
