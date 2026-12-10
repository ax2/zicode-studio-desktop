//! Bind the native startup hint to the first trusted workbench only.
#[cfg(windows)]
mod win32;

use tauri::{AppHandle, WebviewWindow};
#[cfg(windows)]
use {std::sync::Mutex, tauri::Manager};

#[cfg(windows)]
struct Feedback(Mutex<Option<Pending>>);

#[cfg(windows)]
struct Pending {
    _hint: win32::Hint,
    workspace: Option<(String, String)>,
}

#[cfg(windows)]
pub(crate) fn begin(app: &AppHandle) {
    if crate::desktop_profile::is_isolated() {
        return;
    }
    match win32::Hint::start() {
        Ok(hint) => {
            app.manage(Feedback(Mutex::new(Some(Pending {
                _hint: hint,
                workspace: None,
            }))));
        }
        Err(error) => log::warn!("[desktop-startup] Could not start the startup hint: {error}"),
    }
}

#[cfg(windows)]
pub(crate) fn bind_initial(app: &AppHandle, label: &str, workspace: &str) {
    if let Some(state) = app.try_state::<Feedback>() {
        let Ok(mut pending) = state.0.lock() else {
            return;
        };
        if let Some(hint) = pending.as_mut() {
            hint.workspace = Some((label.to_owned(), workspace.to_owned()));
        }
    }
}

pub(crate) fn is_initial_window(app: &AppHandle, label: &str) -> bool {
    #[cfg(windows)]
    {
        app.try_state::<Feedback>().is_some_and(|state| {
            state.0.lock().is_ok_and(|pending| {
                pending
                    .as_ref()
                    .and_then(|hint| hint.workspace.as_ref())
                    .is_some_and(|(initial, _)| initial == label)
            })
        })
    }
    #[cfg(not(windows))]
    {
        let _ = (app, label);
        false
    }
}

#[cfg(windows)]
pub(crate) fn finish(app: &AppHandle) -> bool {
    app.try_state::<Feedback>().is_some_and(|state| {
        state
            .0
            .lock()
            .is_ok_and(|mut pending| pending.take().is_some())
    })
}

#[tauri::command]
pub(crate) fn desktop_startup_presented(window: WebviewWindow) -> Result<(), String> {
    #[cfg(windows)]
    {
        let Some(state) = window.try_state::<Feedback>() else {
            return Ok(());
        };
        let Some((label, workspace)) = state
            .0
            .lock()
            .map_err(|_| "Startup hint unavailable")?
            .as_ref()
            .and_then(|hint| hint.workspace.clone())
        else {
            return Ok(());
        };
        if window.label() != label {
            return Ok(());
        }
        let url = crate::require_workspace_window(&window)?;
        let (actual_workspace, _) = crate::desktop_tools::route_identity(url.path())?;
        if actual_workspace == workspace && finish(window.app_handle()) {
            crate::desktop_startup_timing::mark("startup_feedback_handoff");
        }
    }
    #[cfg(not(windows))]
    let _ = window;
    Ok(())
}
