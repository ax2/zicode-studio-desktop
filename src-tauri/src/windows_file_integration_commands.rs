//! Trusted workspace commands for Windows shell registration.
fn unavailable_reason() -> Option<&'static str> {
    if !cfg!(windows) {
        return Some("windows-only");
    }
    crate::desktop_profile::is_isolated().then_some("isolated-profile")
}

#[tauri::command]
pub async fn desktop_file_association(
    window: tauri::WebviewWindow,
    group: String,
    surface: String,
    enabled: Option<bool>,
) -> Result<serde_json::Value, String> {
    crate::require_workspace_window(&window)?;
    if let Some(reason) = unavailable_reason() {
        return if enabled.is_none() {
            Ok(serde_json::json!({ "supported": false, "reason": reason }))
        } else {
            Err(format!("Windows file integration is unavailable: {reason}"))
        };
    }
    #[cfg(windows)]
    {
        use crate::windows_file_integration::{configure, Group, Surface};
        let group = Group::parse(&group).ok_or("Unknown file integration group")?;
        let surface = match surface.as_str() {
            "association" => Surface::Association,
            "contextMenu" => Surface::ContextMenu,
            _ => return Err("Unknown file integration surface".into()),
        };
        let state =
            tauri::async_runtime::spawn_blocking(move || configure(group, surface, enabled))
                .await
                .map_err(|error| error.to_string())??;
        Ok(serde_json::json!({ "supported": true, "state": state }))
    }
    #[cfg(not(windows))]
    {
        let _ = (group, surface);
        Err("Windows file integration is unavailable".into())
    }
}

#[tauri::command]
pub fn desktop_open_default_apps(window: tauri::WebviewWindow) -> Result<(), String> {
    crate::require_workspace_window(&window)?;
    if let Some(reason) = unavailable_reason() {
        return Err(format!("Windows Default Apps is unavailable: {reason}"));
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::Shell::ShellExecuteW;

        let uri: Vec<u16> = "ms-settings:defaultapps"
            .encode_utf16()
            .chain([0])
            .collect();
        // The target URI is fixed and the renderer supplies no path or arguments.
        let result = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                std::ptr::null(),
                uri.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                1, // SW_SHOWNORMAL
            )
        };
        if result as isize <= 32 {
            return Err("Cannot open Windows Default Apps".into());
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        Err("Windows Default Apps is unavailable".into())
    }
}
