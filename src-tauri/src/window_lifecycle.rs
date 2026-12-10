//! Native workspace windows and the fallback window for a failed launch.

use crate::{
    app_paths, browser_windows, desktop_startup_feedback, desktop_startup_timing, desktop_tools,
    desktop_window_state::{
        apply_window_state, load_window_state, MIN_WINDOW_HEIGHT, MIN_WINDOW_WIDTH,
    },
    explorer_launch_state, FocusedWorkspaceState, HostServer, NativePiManagerState, RuntimeTarget,
    WindowWorkspaceState,
};
use tauri::image::Image;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub(super) fn require_workspace_window(window: &WebviewWindow) -> Result<reqwest::Url, String> {
    if !window.label().starts_with("native-workspace-") {
        return Err("Automation worker controls require a desktop workspace window".into());
    }
    let host = window
        .try_state::<HostServer>()
        .ok_or_else(|| "Desktop host is unavailable".to_string())?;
    let expected = reqwest::Url::parse(host.origin())
        .map_err(|_| "Desktop host origin is invalid".to_string())?;
    let current = window
        .url()
        .map_err(|_| "Cannot inspect desktop window origin".to_string())?;
    if current.origin() != expected.origin() {
        return Err("Automation worker controls require the desktop host origin".into());
    }
    Ok(current)
}

pub(super) fn native_workspace_url(
    host_origin: &str,
    target: &RuntimeTarget,
    app_param: Option<&str>,
) -> Result<tauri::Url, String> {
    let mut url = format!(
        "{}/app/workspaces/{}/sessions/{}",
        host_origin, target.workspace_id, target.session_id
    );
    if let Some(app) = app_param.filter(|value| !value.trim().is_empty()) {
        url.push_str(&format!("?app={}", app.trim()));
    }
    url.parse()
        .map_err(|error| format!("Invalid native Host URL: {error}"))
}

pub(super) fn set_window_workspace(app: &AppHandle, label: &str, workspace_id: &str) {
    if let Some(state) = app.try_state::<WindowWorkspaceState>() {
        if let Ok(mut windows) = state.0.lock() {
            windows.insert(label.to_string(), workspace_id.to_string());
        }
    }
    if let Some(state) = app.try_state::<FocusedWorkspaceState>() {
        if let Ok(mut focused_workspace) = state.0.lock() {
            *focused_workspace = Some(workspace_id.to_string());
        }
    }
}

pub(super) fn navigate_workspace_window(
    app: &AppHandle,
    window: &WebviewWindow,
    host_origin: &str,
    target: &RuntimeTarget,
    app_param: Option<&str>,
    stop_target_on_error: bool,
) -> Result<(), String> {
    let url = native_workspace_url(host_origin, target, app_param)?;
    if let Err(error) = window.navigate(url) {
        if stop_target_on_error {
            if let Some(runtimes) = app.try_state::<NativePiManagerState>() {
                let _ = runtimes.stop(target);
            }
        }
        return Err(error.to_string());
    }
    set_window_workspace(app, window.label(), &target.workspace_id);
    if let Some(entries) = app.try_state::<explorer_launch_state::ExplorerLaunchState>() {
        entries.forget(window.label());
    }
    let _ = window.set_focus();
    Ok(())
}

pub(super) fn open_native_workspace_window(
    app: &AppHandle,
    host: &HostServer,
    target: &RuntimeTarget,
) -> Result<(), String> {
    let label = desktop_tools::project_window_label(app, &target.workspace_id);
    open_native_workspace_window_named(app, host, target, None, &label)
}

pub(super) fn open_native_workspace_window_named(
    app: &AppHandle,
    host: &HostServer,
    target: &RuntimeTarget,
    app_param: Option<&str>,
    label: &str,
) -> Result<(), String> {
    let url = native_workspace_url(host.origin(), target, app_param)?;
    // The script is injected only into the native WebView and never served by
    // the HTTP Host. Guard its origin because WebViews can navigate elsewhere.
    let startup_timing = if desktop_startup_timing::enabled() {
        " Object.defineProperty(window, '__zicodeStartupTiming', { value: true });"
    } else {
        ""
    };
    let startup_feedback = if desktop_startup_feedback::is_initial_window(app, label) {
        " Object.defineProperty(window, '__zicodeHasStartupFeedback', { value: true });"
    } else {
        ""
    };
    let desktop_init = format!(
        "if (window.top === window && window.location.origin === {}) {{ Object.defineProperty(window, '__zicodeDesktopToken', {{ value: {}, configurable: false, writable: false }});{startup_timing}{startup_feedback} }}",
        serde_json::to_string(host.origin()).map_err(|error| error.to_string())?,
        serde_json::to_string(host.desktop_token()).map_err(|error| error.to_string())?,
    );
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
        .map_err(|error| format!("Failed to load window icon: {error}"))?;
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(url))
        .initialization_script(desktop_init)
        .data_directory(app_paths::webview_root()?)
        .title("ZiCode Studio Desktop")
        .enable_clipboard_access()
        .inner_size(1440.0, 900.0)
        .min_inner_size(f64::from(MIN_WINDOW_WIDTH), f64::from(MIN_WINDOW_HEIGHT))
        .icon(icon)
        .map_err(|error| error.to_string())?;

    // On Windows the native handler otherwise intercepts drops before HTML file inputs.
    // Keep this on the trusted Studio view and prevent unhandled drops from navigating it.
    #[cfg(windows)]
    let builder = if browser_windows::secondary(label) {
        builder
    } else {
        let prevent_file_navigation = format!(
            "if (window.top === window && window.location.origin === {}) {{ for (const type of ['dragover', 'drop']) window.addEventListener(type, event => {{ if (event.dataTransfer?.types.includes('Files')) event.preventDefault(); }}); }}",
            serde_json::to_string(host.origin()).map_err(|error| error.to_string())?,
        );
        builder
            .disable_drag_drop_handler()
            .initialization_script(prevent_file_navigation)
    };

    // Shared workspace chrome owns drag and window controls on every view.
    let builder = builder.decorations(false);
    let window = builder.build().map_err(|error| error.to_string())?;
    if let Some(state) = load_window_state() {
        apply_window_state(&window, app, &state);
    }
    set_window_workspace(app, window.label(), &target.workspace_id);
    if !browser_windows::secondary(label) {
        if let Err(error) = browser_windows::restore(app, host, target, label) {
            log::warn!("Cannot restore additional browser windows: {error}");
        }
    }
    Ok(())
}

pub(super) fn open_bootstrap_window(app: &AppHandle, startup_error: &str) -> Result<(), String> {
    let icon = Image::from_bytes(include_bytes!("../icons/32x32.png"))
        .map_err(|error| format!("Failed to load window icon: {error}"))?;
    let encoded_error =
        percent_encoding::utf8_percent_encode(startup_error, percent_encoding::NON_ALPHANUMERIC);
    let url = format!("bootstrap.html?startupError={encoded_error}");
    let builder = WebviewWindowBuilder::new(app, "bootstrap", WebviewUrl::App(url.into()))
        .data_directory(app_paths::webview_root()?)
        .title("ZiCode Studio Desktop")
        .inner_size(900.0, 640.0)
        .min_inner_size(700.0, 480.0)
        .icon(icon)
        .map_err(|error| error.to_string())?;

    // See open_native_workspace_window() — plain native title bar, no overlay.
    let builder = builder.decorations(true);
    builder.build().map_err(|error| error.to_string())?;
    Ok(())
}
