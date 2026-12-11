//! In-memory projection of a workspace window's pinned Notes.
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    sync::Mutex,
};
use tauri::{
    menu::{MenuItem, Submenu},
    AppHandle, Emitter, Manager, WebviewWindow,
};

const PREFIX: &str = "studio.notes.pinned.";
const LIMIT: usize = 5;

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PinnedNote {
    notebook_id: String,
    id: String,
    title: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PinnedNotes {
    workspace_id: String,
    scene_id: String,
    items: Vec<PinnedNote>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Target {
    workspace_id: String,
    scene_id: String,
    notebook_id: String,
    id: String,
}

#[derive(Default)]
struct MenuProjection {
    focused: Option<String>,
    windows: BTreeMap<String, PinnedNotes>,
    shown: Option<(String, PinnedNotes)>,
    generation: u64,
}

struct PinnedNotesMenu {
    menu: Submenu<tauri::Wry>,
    empty: MenuItem<tauri::Wry>,
    state: Mutex<MenuProjection>,
}

fn valid_text(value: &str, limit: usize) -> bool {
    !value.is_empty()
        && value.trim() == value
        && value.chars().count() <= limit
        && !value.chars().any(char::is_control)
}

fn validate(snapshot: &PinnedNotes) -> Result<(), String> {
    let mut seen = HashSet::new();
    if !valid_text(&snapshot.workspace_id, 256)
        || !valid_text(&snapshot.scene_id, 256)
        || snapshot.items.len() > LIMIT
        || snapshot.items.iter().any(|note| {
            !valid_text(&note.id, 256)
                || !valid_text(&note.notebook_id, 256)
                || !valid_text(&note.title, 96)
                || !seen.insert((&note.notebook_id, &note.id))
        })
    {
        return Err("Invalid pinned Notes tray summary".into());
    }
    Ok(())
}

fn workspace(url: &tauri::Url) -> Option<&str> {
    let mut segments = url.path_segments()?;
    match (
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
        segments.next(),
    ) {
        (Some("app"), Some("workspaces"), Some(id), Some("sessions"), Some(session), None)
            if !id.is_empty() && !session.is_empty() =>
        {
            Some(id)
        }
        _ => None,
    }
}

impl MenuProjection {
    fn current(&self) -> Option<(String, PinnedNotes)> {
        let label = self.focused.as_ref()?;
        Some((label.clone(), self.windows.get(label)?.clone()))
    }

    fn action(&self, id: &str) -> Option<(&str, Target)> {
        let (generation, index) = id.strip_prefix(PREFIX)?.split_once('.')?;
        if generation.parse::<u64>().ok()? != self.generation {
            return None;
        }
        let (label, snapshot) = self.shown.as_ref()?;
        let note = snapshot.items.get(index.parse::<usize>().ok()?)?;
        Some((
            label,
            Target {
                workspace_id: snapshot.workspace_id.clone(),
                scene_id: snapshot.scene_id.clone(),
                notebook_id: note.notebook_id.clone(),
                id: note.id.clone(),
            },
        ))
    }
}

impl PinnedNotesMenu {
    fn refresh(&self, app: &AppHandle, state: &mut MenuProjection) -> tauri::Result<()> {
        let next = state.current();
        if next == state.shown {
            return Ok(());
        }
        state.shown = None;
        state.generation = state.generation.wrapping_add(1);
        let mut entries = Vec::new();
        if let Some((_, snapshot)) = &next {
            for (index, note) in snapshot.items.iter().enumerate() {
                entries.push(MenuItem::with_id(
                    app,
                    format!("{PREFIX}{}.{index}", state.generation),
                    note.title.replace('&', "&&"),
                    true,
                    None::<&str>,
                )?);
            }
        }
        for _ in 0..self.menu.items()?.len() {
            self.menu.remove_at(0)?;
        }
        if entries.is_empty() {
            self.menu.append(&self.empty)?;
        } else {
            for entry in entries {
                self.menu.append(&entry)?;
            }
        }
        state.shown = next;
        Ok(())
    }
}

pub(super) fn install(app: &tauri::App) -> tauri::Result<Submenu<tauri::Wry>> {
    let menu = Submenu::new(app, "置顶笔记", true)?;
    let empty = MenuItem::new(app, "没有置顶笔记", false, None::<&str>)?;
    menu.append(&empty)?;
    app.manage(PinnedNotesMenu {
        menu: menu.clone(),
        empty,
        state: Mutex::default(),
    });
    Ok(menu)
}

pub(super) fn set_locale(app: &AppHandle, locale: &str) -> tauri::Result<()> {
    if let Some(menu) = app.try_state::<PinnedNotesMenu>() {
        let (label, empty) = if locale == "en" {
            ("Pinned notes", "No pinned notes")
        } else {
            ("置顶笔记", "没有置顶笔记")
        };
        menu.menu.set_text(label)?;
        menu.empty.set_text(empty)?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn set_desktop_pinned_notes(
    window: WebviewWindow,
    snapshot: PinnedNotes,
) -> Result<(), String> {
    let url = crate::require_workspace_window(&window)?;
    crate::resource_export_picker::context(&window, &snapshot.workspace_id)?;
    if workspace(&url) != Some(snapshot.workspace_id.as_str()) {
        return Err("Pinned Notes tray workspace changed".into());
    }
    validate(&snapshot)?;
    let app = window.app_handle().clone();
    app.clone()
        .run_on_main_thread(move || {
            if crate::resource_export_picker::context(&window, &snapshot.workspace_id).is_err() {
                return;
            }
            refresh_current(&app, |state| {
                state.windows.insert(window.label().to_owned(), snapshot);
                if state.focused.is_none() {
                    state.focused = Some(window.label().to_owned());
                }
            });
        })
        .map_err(|error| error.to_string())
}

pub(super) fn focus(app: &AppHandle, label: &str) {
    if !label.starts_with("native-workspace-") || label == "native-workspace-tools-center" {
        return;
    }
    let label = label.to_owned();
    update(app, move |state| state.focused = Some(label));
}

pub(super) fn forget(app: &AppHandle, label: &str) {
    let label = label.to_owned();
    update(app, move |state| {
        state.windows.remove(&label);
        if state.focused.as_deref() == Some(label.as_str()) {
            state.focused = state.windows.keys().next().cloned();
        }
    });
}

fn update(app: &AppHandle, change: impl FnOnce(&mut MenuProjection) + Send + 'static) {
    let app = app.clone();
    if let Err(error) = app
        .clone()
        .run_on_main_thread(move || refresh_current(&app, change))
    {
        log::warn!("[desktop-tray] could not schedule pinned Notes menu: {error}");
    }
}

fn refresh_current(app: &AppHandle, change: impl FnOnce(&mut MenuProjection)) {
    if let Some(menu) = app.try_state::<PinnedNotesMenu>() {
        if let Ok(mut state) = menu.state.lock() {
            change(&mut state);
            if let Err(error) = menu.refresh(app, &mut state) {
                log::warn!("[desktop-tray] could not refresh pinned Notes: {error}");
            }
        }
    }
}

pub(super) fn handle_menu(app: &AppHandle, id: &str) -> bool {
    if !id.starts_with(PREFIX) {
        return false;
    }
    let actionable = app.try_state::<PinnedNotesMenu>().and_then(|menu| {
        let state = menu.state.lock().ok()?;
        let (label, target) = state.action(id)?;
        Some((label.to_owned(), target))
    });
    let Some((label, target)) = actionable else {
        unavailable(app);
        return true;
    };
    let Some(window) = app.get_webview_window(&label) else {
        unavailable(app);
        return true;
    };
    if crate::require_workspace_window(&window)
        .ok()
        .and_then(|url| workspace(&url).map(str::to_owned))
        .as_deref()
        != Some(target.workspace_id.as_str())
    {
        unavailable(app);
        return true;
    }
    if let Err(error) = window.show().and_then(|_| window.unminimize()) {
        log::warn!("[desktop-tray] could not restore pinned Notes window: {error}");
        return true;
    }
    if let Err(error) = window.set_focus() {
        log::warn!("[desktop-tray] could not focus pinned Notes window: {error}");
    }
    if let Err(error) = window.emit_to(window.label(), "studio-open-pinned-note", target) {
        log::warn!("[desktop-tray] could not open pinned Notes: {error}");
    }
    true
}

fn unavailable(app: &AppHandle) {
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

    let message = if super::translation_locale(app) == "en" {
        "This pinned note is no longer available."
    } else {
        "这条置顶笔记已取消置顶或被删除。"
    };
    app.dialog()
        .message(message)
        .title("ZiCode Studio Desktop")
        .kind(MessageDialogKind::Warning)
        .show(|_| {});
}
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_title_and_id_can_open_different_notebooks_without_crossing_windows() {
        let snapshot = PinnedNotes {
            workspace_id: "a".into(),
            scene_id: "work".into(),
            items: vec![
                PinnedNote {
                    notebook_id: "first".into(),
                    id: "same".into(),
                    title: "标题".into(),
                },
                PinnedNote {
                    notebook_id: "second".into(),
                    id: "same".into(),
                    title: "标题".into(),
                },
            ],
        };
        assert!(validate(&snapshot).is_ok());
        let mut state = MenuProjection {
            generation: 2,
            shown: Some(("native-workspace-a".into(), snapshot.clone())),
            ..Default::default()
        };
        let (window, target) = state.action(&format!("{PREFIX}2.1")).unwrap();
        assert_eq!(window, "native-workspace-a");
        assert_eq!(target.notebook_id, "second");
        assert_eq!(target.workspace_id, "a");
        assert!(state.action(&format!("{PREFIX}1.1")).is_none());
        state.focused = Some("native-workspace-b".into());
        assert!(state.current().is_none());
        let mut invalid = snapshot.clone();
        invalid
            .items
            .extend(snapshot.items.clone().into_iter().cycle().take(4));
        assert!(validate(&invalid).is_err());
    }
}
