//! Local note recovery for the trusted desktop workspace.
use serde::Deserialize;
use serde_json::Value;
use tauri::WebviewWindow;

#[cfg(windows)]
mod windows;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) enum Request {
    List { scope: String },
    Put { draft: Value },
    ImportLegacy { draft: Value },
    Remove { id: String, revision: String },
}

#[tauri::command]
pub(crate) async fn note_draft_storage(
    window: WebviewWindow,
    request: Request,
) -> Result<Value, String> {
    #[cfg(windows)]
    {
        let url = crate::require_workspace_window(&window)?;
        if !crate::desktop_tools::project_context_window(window.label()) {
            return Err("note_draft_storage_requires_workspace".into());
        }
        crate::desktop_tools::route_identity(url.path())?;
        // The originating editor can flush after navigation has changed the target.
        let root = crate::app_paths::data_root()?;
        tauri::async_runtime::spawn_blocking(move || windows::run(&root, request))
            .await
            .map_err(|_| "note_draft_storage_unavailable".to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (window, request);
        Err("note_draft_storage_unsupported".into())
    }
}
