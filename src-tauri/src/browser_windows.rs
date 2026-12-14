use crate::{
    browser_store::{ClosedWindow, Store},
    HostServer, NativePiManagerState, RuntimeTarget,
};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, WebviewWindow};

const PREFIX: &str = "native-workspace-browser-window-";
const RECENT_WINDOW_LIMIT: u32 = 20;
pub(crate) const PRIVATE: &str = "native-workspace-private-browser-";

fn regular(label: &str) -> bool {
    label
        .strip_prefix(PREFIX)
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok_and(|uuid| uuid.to_string() == id))
}

pub(crate) fn private(label: &str) -> bool {
    label
        .strip_prefix(PRIVATE)
        .is_some_and(|id| uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id))
}

pub(crate) fn secondary(label: &str) -> bool {
    regular(label) || private(label)
}

fn catalog() -> Result<Store, String> {
    Store::open(&crate::app_paths::data_root()?.join("browser"))
}

fn open(
    app: &AppHandle,
    host: &HostServer,
    target: &RuntimeTarget,
    label: &str,
) -> Result<(), String> {
    if !secondary(label) {
        return Err("Invalid browser window identity".into());
    }
    if app.get_webview_window(label).is_some() {
        return Ok(());
    }
    crate::open_native_workspace_window_named(app, host, target, Some("com.zicode.browser"), label)
}

pub(crate) fn restore(
    app: &AppHandle,
    host: &HostServer,
    target: &RuntimeTarget,
    parent: &str,
) -> Result<(), String> {
    crate::browser_private::cleanup_previous();
    for label in catalog()?.open_browser_windows(parent)? {
        if regular(&label) {
            if let Err(e) = open(app, host, target, &label) {
                log::warn!("Cannot restore browser window {label}: {e}");
            }
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Action {
    New,
    Private,
    OpenProfile,
    CreateProfile,
    Reopen,
    CanReopen,
    Closed,
    ReopenReady,
    Close,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum WindowResult {
    Done(bool),
    Closed(Vec<ClosedWindow>),
}

#[tauri::command]
pub(crate) async fn browser_window_command(
    window: WebviewWindow,
    action: Action,
    profile_id: Option<String>,
    profile_name: Option<String>,
    window_id: Option<String>,
) -> Result<WindowResult, String> {
    crate::require_workspace_window(&window)?;
    let app = window.app_handle().clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        let _ = send.send(execute(
            &handle,
            &window,
            action,
            profile_id,
            profile_name,
            window_id,
        ));
    })
    .map_err(|e| e.to_string())?;
    receive
        .await
        .map_err(|_| "Browser window request interrupted".to_owned())?
}

fn recent(store: &Store, parent: &str) -> Result<Vec<ClosedWindow>, String> {
    let mut entries = store.closed_browser_windows(parent, RECENT_WINDOW_LIMIT)?;
    entries.retain(|entry| regular(&entry.label));
    Ok(entries)
}

fn execute(
    app: &AppHandle,
    window: &WebviewWindow,
    action: Action,
    profile_id: Option<String>,
    profile_name: Option<String>,
    window_id: Option<String>,
) -> Result<WindowResult, String> {
    // Both the owner and the workspace route come from the authenticated caller.
    crate::require_workspace_window(window)?;
    let caller = window.label();
    let is_private = private(caller);
    if is_private {
        match action {
            Action::Closed => return Ok(WindowResult::Closed(Vec::new())),
            Action::CanReopen | Action::ReopenReady => return Ok(WindowResult::Done(false)),
            _ => {}
        }
    }
    let store = catalog()?;
    let parent = if regular(caller) {
        store.browser_parent(caller)?
    } else {
        caller.to_owned()
    };
    match action {
        Action::Closed => return Ok(WindowResult::Closed(recent(&store, &parent)?)),
        Action::CanReopen => return Ok(WindowResult::Done(!recent(&store, &parent)?.is_empty())),
        Action::ReopenReady => {
            // Only the reopened window can acknowledge its own successful startup.
            return Ok(WindowResult::Done(
                regular(caller) && store.finish_browser_window_reopen(caller)?,
            ));
        }
        Action::Close => {
            if !secondary(caller) {
                return Err("Only additional browser windows can be closed here".into());
            }
            let was_open = regular(caller) && !store.is_closed_browser_window(caller)?;
            if was_open {
                store.mark_browser_window(caller, false)?;
            }
            if let Err(e) = window.destroy() {
                if was_open {
                    store.mark_browser_window(caller, true)?;
                }
                return Err(e.to_string());
            }
            return Ok(WindowResult::Done(true));
        }
        _ => {}
    }
    let url = window.url().map_err(|e| e.to_string())?;
    let (workspace, session) = crate::desktop_tools::route_identity(url.path())?;
    let target = app
        .state::<NativePiManagerState>()
        .statuses()?
        .into_iter()
        .find(|s| s.target.workspace_id == workspace && s.target.session_id == session)
        .ok_or("Browser workspace is unavailable")?
        .target;
    let host = app.state::<HostServer>();
    if matches!(action, Action::Private) || (is_private && matches!(action, Action::New)) {
        let label = format!("{PRIVATE}{}", uuid::Uuid::new_v4());
        crate::browser_private::begin(&label)?;
        if let Err(error) = open(app, &host, &target, &label) {
            crate::browser_private::finish(&label);
            return Err(error);
        }
        return Ok(WindowResult::Done(true));
    }
    if is_private {
        return Err("Open browser profiles from a regular window".into());
    }
    if matches!(action, Action::Reopen) {
        let label = match window_id {
            Some(label) => label,
            None => match recent(&store, &parent)?.into_iter().next() {
                Some(entry) => entry.label,
                None => return Ok(WindowResult::Done(false)),
            },
        };
        if !regular(&label) || !store.closed_browser_window_for(&parent, &label)? {
            return Ok(WindowResult::Done(false));
        }
        // Do not fall back to a blank/default profile or consume a record on a
        // failed attempt. The reopened shell completes the transition itself.
        store.state(&label)?;
        if let Some(pending) = app.get_webview_window(&label) {
            // Focus an existing attempt so its Browser retry panel is reachable.
            pending.show().map_err(|e| e.to_string())?;
            pending.set_focus().map_err(|e| e.to_string())?;
        } else {
            open(app, &host, &target, &label)?;
        }
        return Ok(WindowResult::Done(true));
    }

    let label = format!("{PREFIX}{}", uuid::Uuid::new_v4());
    let profile = match action {
        Action::CreateProfile => None,
        Action::OpenProfile => profile_id,
        _ => store.profile_for_window(caller)?.map(|p| p.id),
    };
    let name =
        matches!(action, Action::CreateProfile).then(|| profile_name.as_deref().unwrap_or(""));
    store.register_profile_window(&parent, &label, profile.as_deref(), name)?;
    if let Err(e) = open(app, &host, &target, &label) {
        store.remove_unopened_browser_window(&label)?;
        return Err(e);
    }
    Ok(WindowResult::Done(true))
}
