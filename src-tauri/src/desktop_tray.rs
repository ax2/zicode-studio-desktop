//! Desktop lifecycle only; hiding never stops a workspace or starts a tool.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::menu::{IconMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

#[cfg(windows)]
pub(crate) mod pinned_notes;
#[cfg(windows)]
mod windows_menu;

#[cfg(not(windows))]
#[tauri::command]
pub(crate) fn set_desktop_pinned_notes(
    window: tauri::WebviewWindow,
    snapshot: serde_json::Value,
) -> Result<(), String> {
    crate::require_workspace_window(&window)?;
    let _ = snapshot;
    Err("Pinned Notes tray is available only on Windows".into())
}

struct DesktopTray {
    icon: TrayIcon,
    tools: IconMenuItem<tauri::Wry>,
    translation: IconMenuItem<tauri::Wry>,
    system_information: IconMenuItem<tauri::Wry>,
    project_tools: MenuItem<tauri::Wry>,
    favorite_tools: Submenu<tauri::Wry>,
    recent_tools: IconMenuItem<tauri::Wry>,
    show: IconMenuItem<tauri::Wry>,
    hide: MenuItem<tauri::Wry>,
    exit: MenuItem<tauri::Wry>,
    focused_window: Mutex<Option<String>>,
    locale: Mutex<String>,
    exit_prompt_open: AtomicBool,
    #[cfg(windows)]
    _menu_bitmaps: Vec<windows_menu::MenuBitmap>,
}

fn exit_prompt_labels(locale: &str) -> (&'static str, &'static str, &'static str) {
    if locale == "en" {
        (
            "Quit Studio? Running tools will stop and unsaved results may be lost.",
            "Quit Studio",
            "Keep running",
        )
    } else {
        (
            "退出 Studio？正在运行的工具将停止，尚未保存的结果可能丢失。",
            "退出 Studio",
            "继续运行",
        )
    }
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn finish_confirmed_quit(app: AppHandle, offered: Option<(String, String)>) {
    let Some(offered) = offered else {
        app.exit(0);
        return;
    };
    tauri::async_runtime::spawn(async move {
        // The preference or staged version can change while the confirmation is open.
        let window = crate::stable_update::pending_quit_update()
            .filter(|current| current == &offered)
            .and_then(|(owner, _)| app.get_webview_window(&owner));
        let error = match window {
            Some(window) => match crate::stable_update::handoff(&app, &window, false).await {
                Ok(true) => return,
                Ok(false) => None,
                Err(error) => Some(error),
            },
            None => None,
        };
        report_quit_update_failure(app, error);
    });
}

#[cfg(all(windows, target_arch = "x86_64"))]
fn report_quit_update_failure(app: AppHandle, error: Option<String>) {
    let locale = app
        .try_state::<DesktopTray>()
        .and_then(|tray| tray.locale.lock().ok().map(|locale| locale.clone()))
        .unwrap_or_default();
    let (message, quit) = if locale == "en" {
        (
            "Studio could not start the update. Keep Studio running to retry from Software updates.",
            "Quit without installing",
        )
    } else {
        (
            "Studio 未能启动安装。保持运行后可在软件更新中重试。",
            "退出但不安装",
        )
    };
    let message = if let Some(error) = error {
        log::warn!("Update on quit failed: {error}");
        format!("{message}\n\n{error}")
    } else {
        message.to_owned()
    };
    let (_, _, keep) = exit_prompt_labels(&locale);
    let callback_app = app.clone();
    app.dialog()
        .message(message)
        .title(crate::application_context::PRODUCT)
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom(quit.into(), keep.into()))
        .show(move |quit_confirmed| {
            if quit_confirmed {
                callback_app.exit(0);
            } else if let Some(tray) = callback_app.try_state::<DesktopTray>() {
                tray.exit_prompt_open.store(false, Ordering::Release);
            }
        });
}

fn confirm_exit(app: &AppHandle) {
    let Some(tray) = app.try_state::<DesktopTray>() else {
        return;
    };
    if tray.exit_prompt_open.swap(true, Ordering::AcqRel) {
        return;
    }
    let locale = tray
        .locale
        .lock()
        .map(|value| value.clone())
        .unwrap_or_default();
    let (message, quit, keep) = exit_prompt_labels(&locale);
    #[cfg(all(windows, target_arch = "x86_64"))]
    let offered = crate::stable_update::pending_quit_update();
    #[cfg(all(windows, target_arch = "x86_64"))]
    let message = if let Some((_, version)) = &offered {
        if locale == "en" {
            format!("{message} Verified update v{version} will install after you quit.")
        } else {
            format!("{message} 退出后将安装已校验的 v{version} 更新。")
        }
    } else {
        message.to_owned()
    };
    let callback_app = app.clone();
    app.dialog()
        .message(message)
        .title(crate::application_context::PRODUCT)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            quit.into(),
            keep.into(),
        ))
        .show(move |confirmed| {
            if confirmed {
                #[cfg(all(windows, target_arch = "x86_64"))]
                finish_confirmed_quit(callback_app, offered);
                #[cfg(not(all(windows, target_arch = "x86_64")))]
                callback_app.exit(0);
            } else if let Some(tray) = callback_app.try_state::<DesktopTray>() {
                tray.exit_prompt_open.store(false, Ordering::Release);
            }
        });
}

#[tauri::command]
pub fn set_desktop_tray_locale(window: tauri::WebviewWindow, locale: String) -> Result<(), String> {
    crate::require_workspace_window(&window)?;
    let labels = match locale.as_str() {
        "zh-CN" => [
            "打开工具中心",
            "打开当前项目工具",
            "快捷工具",
            "最近使用的工具",
            "显示 ZiCode Studio",
            "隐藏所有窗口（继续运行）",
            "退出 ZiCode Studio",
            "ZiCode Studio Desktop · 关闭窗口后继续运行",
            "系统信息…",
        ],
        "en" => [
            "Open tool center",
            "Open current project tools",
            "Quick tools",
            "Recently used tools",
            "Show ZiCode Studio",
            "Hide all windows (keep running)",
            "Quit ZiCode Studio",
            "ZiCode Studio Desktop · Runs after windows close",
            "System information…",
        ],
        _ => return Err("Unsupported tray locale".into()),
    };
    let tray = window
        .try_state::<DesktopTray>()
        .ok_or("Desktop tray is unavailable")?;
    tray.translation.set_text(if locale == "en" { "Translate" } else { "翻译" }).map_err(|error| error.to_string())?;
    tray.tools
        .set_text(labels[0])
        .map_err(|error| error.to_string())?;
    tray.project_tools
        .set_text(labels[1])
        .map_err(|error| error.to_string())?;
    tray.favorite_tools
        .set_text(labels[2])
        .map_err(|error| error.to_string())?;
    tray.recent_tools
        .set_text(labels[3])
        .map_err(|error| error.to_string())?;
    tray.show
        .set_text(labels[4])
        .map_err(|error| error.to_string())?;
    tray.hide
        .set_text(labels[5])
        .map_err(|error| error.to_string())?;
    tray.exit
        .set_text(labels[6])
        .map_err(|error| error.to_string())?;
    tray.icon
        .set_tooltip(Some(labels[7].replace(
            "ZiCode Studio Desktop",
            crate::application_context::PRODUCT,
        )))
        .map_err(|error| error.to_string())?;
    crate::desktop_tool_shortcuts::set_locale(window.app_handle(), &locale)?;
    #[cfg(windows)]
    pinned_notes::set_locale(window.app_handle(), &locale).map_err(|error| error.to_string())?;
    tray.system_information
        .set_text(labels[8])
        .map_err(|error| error.to_string())?;
    *tray
        .locale
        .lock()
        .map_err(|_| "Desktop tray locale is unavailable")? = locale;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn translation_locale(app: &AppHandle) -> String {
    app.try_state::<DesktopTray>()
        .and_then(|tray| tray.locale.lock().ok().map(|locale| locale.clone()))
        .unwrap_or_else(|| "zh-CN".into())
}

fn available(app: &AppHandle) -> bool {
    let Some(tray) = app.try_state::<DesktopTray>() else {
        return false;
    };
    #[cfg(windows)]
    return tray
        .icon
        .with_inner_tray_icon(|icon| icon.ensure_registered())
        .unwrap_or(false);
    #[cfg(not(windows))]
    {
        let _ = tray;
        true
    }
}

pub(crate) fn dismiss_window(window: &tauri::Window, api: &tauri::CloseRequestApi) {
    if available(window.app_handle()) {
        api.prevent_close();
        if let Err(error) = window.hide() {
            log::warn!("[desktop-tray] could not hide window: {error}");
        }
        return;
    }
    #[cfg(windows)]
    {
        // Keep the taskbar button available while Explorer cannot host the icon.
        api.prevent_close();
        if let Err(error) = window.minimize() {
            log::warn!("[desktop-tray] could not minimize window: {error}");
        }
    }
}

pub fn remember_focus(app: &AppHandle, label: &str) {
    #[cfg(windows)]
    pinned_notes::focus(app, label);
    if let Some(tray) = app.try_state::<DesktopTray>() {
        if let Ok(mut focused) = tray.focused_window.lock() {
            *focused = Some(label.to_string());
        }
        let _ = tray
            .project_tools
            .set_enabled(crate::desktop_tools::project_context_window(label));
    }
}

pub fn forget_window(app: &AppHandle, label: &str) {
    #[cfg(windows)]
    pinned_notes::forget(app, label);
    if let Some(tray) = app.try_state::<DesktopTray>() {
        let removed = tray.focused_window.lock().ok().is_some_and(|mut focused| {
            if focused.as_deref() != Some(label) {
                return false;
            }
            *focused = None;
            true
        });
        if removed {
            let _ = tray.project_tools.set_enabled(false);
        }
    }
}

fn focus_index(labels: &[String], preferred: Option<&str>) -> Option<usize> {
    preferred
        .and_then(|label| labels.iter().position(|candidate| candidate == label))
        .or_else(|| {
            labels
                .iter()
                .position(|label| label.starts_with("native-workspace-"))
        })
        .or_else(|| (!labels.is_empty()).then_some(0))
}

fn managed_window(label: &str) -> bool {
    label.starts_with("native-workspace-") || label == "bootstrap"
}

pub(crate) fn show_workspaces(app: &AppHandle) {
    let preferred = app.try_state::<DesktopTray>().and_then(|tray| {
        tray.focused_window
            .lock()
            .ok()
            .and_then(|focused| focused.clone())
    });
    let mut windows: Vec<_> = app
        .webview_windows()
        .into_iter()
        .filter(|(label, _)| managed_window(label))
        .collect();
    windows.sort_by(|a, b| a.0.cmp(&b.0));
    // Restore every project window; do not navigate or replace its current state.
    for (_, window) in &windows {
        if let Err(error) = window.show().and_then(|_| window.unminimize()) {
            log::warn!("[desktop-tray] restore failed: {error}");
        }
    }
    let labels: Vec<_> = windows.iter().map(|(label, _)| label.clone()).collect();
    if let Some(index) = focus_index(&labels, preferred.as_deref()) {
        if let Err(error) = windows[index].1.set_focus() {
            log::warn!("[desktop-tray] focus failed: {error}");
        }
    }
}

fn open_workspace_feature(app: &AppHandle, event: &'static str) {
    show_workspaces(app);
    let focused = app.try_state::<DesktopTray>().and_then(|tray| tray.focused_window.lock().ok().and_then(|value| value.clone()));
    let window = focused.and_then(|label| app.get_webview_window(&label)).filter(|window| window.label().starts_with("native-workspace-"))
        .or_else(|| app.webview_windows().into_iter().find(|(label, _)| label.starts_with("native-workspace-")).map(|(_, window)| window));
    if let Some(window) = window {
        if let Err(error) = window.emit(event, ()) { log::warn!("Could not open workspace feature from tray: {error}"); }
    }
}

const DEFAULT_MENU_ICON_SIZE: u32 = 16;
const TRANSLATION_ICON: &[u8] = include_bytes!("../../public/icons/activity/chat.png");
const SYSTEM_ICON: &[u8] = include_bytes!("../../public/icons/activity/settings.png");
const TOOLS_ICON: &[u8] = include_bytes!("../../public/icons/activity/tools.png");
const FAVORITES_ICON: &[u8] = include_bytes!("../../public/icons/activity/quick-tools.png");
const RECENT_ICON: &[u8] = include_bytes!("../../public/icons/activity/tasks.png");
const STUDIO_ICON: &[u8] = include_bytes!("../icons/32x32.png");

fn menu_icon(bytes: &[u8], size: u32) -> Option<tauri::image::Image<'static>> {
    let source = image::load_from_memory_with_format(bytes, image::ImageFormat::Png)
        .inspect_err(|error| log::warn!("[desktop-tray] menu icon unavailable: {error}"))
        .ok()?;
    let pixels = source
        .resize_exact(size, size, image::imageops::FilterType::Lanczos3)
        .into_rgba8();
    Some(tauri::image::Image::new_owned(pixels.into_raw(), size, size))
}

fn menu_action(
    app: &tauri::App,
    id: &str,
    label: &str,
    icon: &[u8],
) -> tauri::Result<IconMenuItem<tauri::Wry>> {
    let image = if cfg!(windows) {
        None
    } else {
        menu_icon(icon, DEFAULT_MENU_ICON_SIZE)
    };
    IconMenuItem::with_id(app, id, label, true, image, None::<&str>)
}

pub fn install(app: &tauri::App) -> tauri::Result<()> {
    let translation = menu_action(app, "studio.translation", "翻译", TRANSLATION_ICON)?;
    // Sampling belongs to the system information page. A tray menu can stay
    // open indefinitely without hardware reads or menu updates from a sampler.
    let system_information = menu_action(app, "studio.system.open", "系统信息…", SYSTEM_ICON)?;
    let tools = menu_action(app, "studio.tools", "打开工具中心", TOOLS_ICON)?;
    let project_tools = MenuItem::with_id(
        app,
        "studio.project.tools",
        "打开当前项目工具",
        false,
        None::<&str>,
    )?;
    let favorite_tools = crate::desktop_tool_shortcuts::install(app)?;
    #[cfg(not(windows))]
    favorite_tools.set_icon(menu_icon(FAVORITES_ICON, DEFAULT_MENU_ICON_SIZE))?;
    let recent_tools = menu_action(app, "studio.tools.recent", "最近使用的工具", RECENT_ICON)?;
    #[cfg(windows)]
    let pinned_notes_menu = pinned_notes::install(app)?;
    let show = menu_action(app, "studio.show", "显示 ZiCode Studio", STUDIO_ICON)?;
    let hide = MenuItem::with_id(
        app,
        "studio.hide",
        "隐藏所有窗口（继续运行）",
        true,
        None::<&str>,
    )?;
    let utilities_end = PredefinedMenuItem::separator(app)?;
    let windows_end = PredefinedMenuItem::separator(app)?;
    let exit = MenuItem::with_id(app, "studio.exit", "退出 ZiCode Studio", true, None::<&str>)?;
    let mut items: Vec<&dyn IsMenuItem<tauri::Wry>> = vec![&translation];
    if !crate::workspace_mode::single_default() {
        items.push(&project_tools);
    }
    items.extend_from_slice(&[
        &tools,
        &favorite_tools,
        &recent_tools,
        #[cfg(windows)]
        &pinned_notes_menu,
        &utilities_end,
        &system_information,
        &show,
        &hide,
        &windows_end,
        &exit,
    ]);
    let menu = Menu::with_items(app, &items)?;
    #[cfg(windows)]
    let menu_bitmaps = windows_menu::install(
        &menu,
        &items,
        &[
            ("studio.translation", TRANSLATION_ICON),
            ("studio.system.open", SYSTEM_ICON),
            ("studio.tools", TOOLS_ICON),
            (favorite_tools.id().as_ref(), FAVORITES_ICON),
            ("studio.tools.recent", RECENT_ICON),
            ("studio.show", STUDIO_ICON),
        ],
    )
    .unwrap_or_else(|error| {
        log::warn!("[desktop-tray] popup icons unavailable: {error}");
        Vec::new()
    });
    let icon = tauri::image::Image::from_bytes(STUDIO_ICON)?;
    let tray = TrayIconBuilder::with_id("zicode-studio-desktop")
        .icon(icon)
        .tooltip(format!(
            "{} · 关闭窗口后继续运行",
            crate::application_context::PRODUCT
        ))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| {
            #[cfg(windows)]
            if pinned_notes::handle_menu(app, event.id.as_ref()) {
                return;
            }
            if crate::desktop_tool_shortcuts::handle_menu(app, event.id.as_ref()) {
                return;
            }

            match event.id.as_ref() {
                "studio.translation" => open_workspace_feature(app, "studio-open-translation"),
                "studio.system.open" => open_workspace_feature(app, "studio-open-system-information"),
                "studio.project.tools" => {
                    let focused = app.try_state::<DesktopTray>().and_then(|tray| {
                        tray.focused_window
                            .lock()
                            .ok()
                            .and_then(|value| value.clone())
                    });
                    let result = focused
                        .and_then(|label| app.get_webview_window(&label))
                        .ok_or("No project window is focused".to_string())
                        .and_then(|window| {
                            crate::desktop_tools::open_for_project_window(app, &window)
                        });
                    if let Err(error) = result {
                        log::warn!("[desktop-tray] current project tools unavailable: {error}");
                        app.dialog()
                            .message("当前项目工具暂时无法打开。请重新打开项目后重试。")
                            .title(crate::application_context::PRODUCT)
                            .kind(MessageDialogKind::Error)
                            .show(|_| {});
                    }
                }
                "studio.tools" => {
                    if let Err(error) = crate::desktop_tools::open(app) {
                        log::warn!("[desktop-tray] tool center unavailable: {error}");
                        show_workspaces(app);
                    }
                }
                "studio.tools.favorites" | "studio.tools.recent" => {
                    let view = if event.id.as_ref() == "studio.tools.favorites" {
                        crate::desktop_tools::ToolDirectoryView::Favorites
                    } else {
                        crate::desktop_tools::ToolDirectoryView::Recent
                    };
                    if let Err(error) = crate::desktop_tools::open_view(app, view) {
                        log::warn!("[desktop-tray] filtered tool center unavailable: {error}");
                        show_workspaces(app);
                    }
                }
                "studio.show" => show_workspaces(app),
                "studio.hide" => {
                    if !available(app) {
                        return;
                    }
                    for (label, window) in app.webview_windows() {
                        if managed_window(&label) {
                            if let Err(error) = window.hide() {
                                log::warn!("[desktop-tray] hide failed: {error}");
                            }
                        }
                    }
                }
                // Confirmation covers all tool types; keep the existing Host shutdown
                // barrier and managed Pi cleanup after an explicit exit decision.
                "studio.exit" => confirm_exit(app),
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            if matches!(
                event,
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
            ) {
                show_workspaces(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(DesktopTray {
        icon: tray,
        tools,
        translation,
        system_information,
        project_tools,
        favorite_tools,
        recent_tools,
        show,
        hide,
        exit,
        focused_window: Mutex::new(None),
        locale: Mutex::new("zh-CN".into()),
        exit_prompt_open: AtomicBool::new(false),
        #[cfg(windows)]
        _menu_bitmaps: menu_bitmaps,
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{exit_prompt_labels, focus_index, managed_window};

    #[test]
    fn tray_restores_recent_window_and_keeps_bootstrap_as_fallback() {
        let labels = vec![
            "bootstrap".to_string(),
            "native-workspace-alpha".to_string(),
            "native-workspace-tools-center".to_string(),
        ];
        assert_eq!(
            focus_index(&labels, Some("native-workspace-tools-center")),
            Some(2)
        );
        assert_eq!(focus_index(&labels, Some("destroyed")), Some(1));
        assert_eq!(focus_index(&labels[..1], None), Some(0));
        assert_eq!(focus_index(&[], None), None);
        assert!(managed_window("bootstrap"));
        assert!(managed_window("native-workspace-tools-center"));
        assert!(!managed_window("plugin-popup"));
        assert!(crate::desktop_tools::project_context_window(
            "native-workspace-alpha"
        ));
        assert!(crate::desktop_tools::project_context_window(
            "native-workspace-tools-center-alpha"
        ));
        assert!(!crate::desktop_tools::project_context_window(
            "native-workspace-tools-center"
        ));
        assert!(!crate::desktop_tools::project_context_window("bootstrap"));
    }

    #[test]
    fn embedded_tray_menu_icons_fit_native_menu_and_keep_color() {
        for asset in [
            super::TRANSLATION_ICON,
            super::SYSTEM_ICON,
            super::TOOLS_ICON,
            super::FAVORITES_ICON,
            super::RECENT_ICON,
            super::STUDIO_ICON,
        ] {
            let icon = super::menu_icon(asset, 24).unwrap();
            assert_eq!((icon.width(), icon.height()), (24, 24));
            let (pixels, _) = icon.rgba().as_chunks::<4>();
            assert!(pixels.iter().any(|pixel| {
                pixel[3] != 0 && (pixel[0] != pixel[1] || pixel[1] != pixel[2])
            }));
        }
    }

    #[test]
    fn exit_prompt_explains_running_work_in_both_languages() {
        let chinese = exit_prompt_labels("zh-CN");
        let english = exit_prompt_labels("en");
        assert!(chinese.0.contains("尚未保存"));
        assert!(english.0.contains("unsaved results"));
        assert_ne!(chinese.1, chinese.2);
        assert_ne!(english.1, english.2);
    }
}

