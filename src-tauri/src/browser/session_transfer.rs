use crate::browser_store::{SavedTab, Store, MAX_SAVED_URL_BYTES};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    io::Write,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    url: String,
    group: Option<String>,
    group_id: Option<String>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    version: u8,
    tabs: Vec<Entry>,
}
struct Pending {
    id: String,
    profile: String,
    revision: i64,
    tabs: Vec<SavedTab>,
    when: Instant,
}
static REVIEWS: LazyLock<Mutex<HashMap<String, Pending>>> = LazyLock::new(Default::default);
const MAX_BYTES: usize = 1024 * 1024;
const MAX_TABS: usize = 256;
const STALE: &str = "The browser window changed. Review the session file again.";
#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Export {
        ids: Vec<String>,
        revision: i64,
        profile: String,
    },
    Preview,
    Apply {
        review_id: String,
        confirmed: bool,
    },
    Cancel {
        review_id: String,
    },
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Skipped {
    unsupported: usize,
    credentials: usize,
    too_long: usize,
}

impl Skipped {
    fn total(&self) -> usize {
        self.unsupported + self.credentials + self.too_long
    }
}

enum SkipReason {
    Unsupported,
    Credentials,
    TooLong,
}

fn portable_url(input: &str) -> Result<String, SkipReason> {
    let mut url = reqwest::Url::parse(input).map_err(|_| SkipReason::Unsupported)?;
    if !matches!(url.scheme(), "https" | "http")
        || url.host_str().is_none()
        || url.host_str() == Some("studio-local-pdf.invalid")
    {
        return Err(SkipReason::Unsupported);
    }
    if !url.username().is_empty() || url.password().is_some() {
        return Err(SkipReason::Credentials);
    }
    url.set_query(None);
    url.set_fragment(None);
    // Check the canonical address that will actually be saved, after stripping query and fragment.
    if url.as_str().len() > MAX_SAVED_URL_BYTES {
        return Err(SkipReason::TooLong);
    }
    Ok(url.to_string())
}
fn save_new(path: &Path, data: &[u8]) -> Result<(), String> {
    if !path
        .extension()
        .is_some_and(|s| s.eq_ignore_ascii_case("json"))
    {
        return Err("Choose a JSON filename".into());
    }
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("Invalid session destination")?)
            .map_err(|_| "Cannot save session file")?;
    file.write_all(data)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| "Cannot save session file")?;
    file.persist_noclobber(path).map_err(|e| {
        if e.error.kind() == std::io::ErrorKind::AlreadyExists {
            "Choose a new filename to preserve the existing file"
        } else {
            "Cannot save session file"
        }
    })?;
    Ok(())
}

pub(super) async fn handle(window: WebviewWindow, request: Request) -> Result<Value, String> {
    crate::require_workspace_window(&window)?;
    let owner = window.label().to_owned();
    if crate::browser_windows::private(&owner) {
        return Err("Session exchange requires a regular window".into());
    }
    let root = crate::app_paths::data_root()?.join("browser");
    tauri::async_runtime::spawn_blocking(move || {
        dispatch(request, &root, owner, |mode| choose_file(&window, mode))
    })
    .await
    .map_err(|_| "Session exchange worker stopped")?
}

enum FileMode {
    Save,
    Open,
}

fn choose_file(window: &WebviewWindow, mode: FileMode) -> Result<Option<PathBuf>, String> {
    let dialog = window
        .dialog()
        .file()
        .set_parent(window)
        .add_filter("JSON", &["json"]);
    let (file, error) = match mode {
        FileMode::Save => (
            dialog
                .set_file_name("browser-session.json")
                .blocking_save_file(),
            "Invalid session destination",
        ),
        FileMode::Open => (dialog.blocking_pick_file(), "Invalid session file"),
    };
    let Some(file) = file else { return Ok(None) };
    crate::require_workspace_window(window)?;
    file.into_path().map(Some).map_err(|_| error.into())
}

fn dispatch(
    request: Request,
    root: &Path,
    owner: String,
    choose: impl FnOnce(FileMode) -> Result<Option<PathBuf>, String>,
) -> Result<Value, String> {
    let mut store = Store::open(root)?;
    let state = store.state(&owner)?;
    // Native file dialogs can outlive the session that opened them. Never hold
    // a database transaction while waiting for the user to pick a file.
    let choose_current = |mode| {
        let Some(file) = choose(mode)? else {
            return Ok(None);
        };
        let current = store.state(&owner)?;
        if current.profile_id != state.profile_id
            || current.session.revision != state.session.revision
        {
            return Err(STALE.to_owned());
        }
        Ok(Some(file))
    };
    match request {
        Request::Export {
            ids,
            revision,
            profile,
        } => {
            if state.profile_id != profile || state.session.revision != revision {
                return Err(STALE.into());
            }
            let ids: HashSet<_> = ids.into_iter().collect();
            let selected = state
                .session
                .tabs
                .iter()
                .filter(|t| ids.contains(&t.id))
                .collect::<Vec<_>>();
            if selected.len() != ids.len() {
                return Err(STALE.into());
            }
            let tabs: Vec<_> = selected
                .iter()
                .filter_map(|t| {
                    Some(Entry {
                        url: portable_url(&t.url).ok()?,
                        group: t.group.as_ref().map(|g| g.name.clone()),
                        group_id: t.group.as_ref().map(|g| g.id.clone()),
                    })
                })
                .collect();
            if tabs.len() > MAX_TABS {
                return Err("Too many tabs in the session file".into());
            }
            if tabs.is_empty() {
                return Err("No supported web addresses selected".into());
            }
            let count = tabs.len();
            let bytes = serde_json::to_vec_pretty(&Archive { version: 1, tabs })
                .map_err(|_| "Cannot save session file")?;
            if bytes.len() > MAX_BYTES {
                return Err("Session file is too large".into());
            }
            let Some(file) = choose_current(FileMode::Save)? else {
                return Ok(Value::Null);
            };
            save_new(&file, &bytes)?;
            Ok(json!({"saved":count,"skipped":ids.len()-count}))
        }
        Request::Preview => {
            let Some(file) = choose_current(FileMode::Open)? else {
                return Ok(Value::Null);
            };
            let raw = super::profile_backup_files::read_file_limited(&file, MAX_BYTES)?;
            let (tabs, skipped) = decode(&raw)?;
            let id = Uuid::new_v4().to_string();
            let response = json!({"reviewId":id,"profile":state.profile_name.as_deref().unwrap_or(&state.profile_id),"tabs":tabs,"skipped":skipped.total(),"skipReasons":skipped});
            let mut reviews = REVIEWS.lock().map_err(|_| STALE)?;
            reviews.retain(|_, r| r.when.elapsed() < Duration::from_secs(300));
            reviews.insert(
                owner,
                Pending {
                    id,
                    profile: state.profile_id,
                    revision: state.session.revision,
                    tabs,
                    when: Instant::now(),
                },
            );
            Ok(response)
        }
        Request::Apply {
            review_id,
            confirmed,
        } => {
            let mut pending = REVIEWS.lock().map_err(|_| STALE)?;
            let review = pending.get(&owner).ok_or(STALE)?;
            if !confirmed
                || review.id != review_id
                || review.when.elapsed() >= Duration::from_secs(300)
                || review.revision != state.session.revision
                || review.profile != state.profile_id
                || review.tabs.is_empty()
            {
                return Err(STALE.into());
            }
            let mut tabs = state.session.tabs;
            tabs.extend(review.tabs.iter().cloned());
            let active = state
                .session
                .active_tab
                .or_else(|| tabs.first().map(|t| t.id.clone()));
            let session = store.save(&owner, review.revision, tabs, active)?;
            pending.remove(&owner);
            Ok(json!(session))
        }
        Request::Cancel { review_id } => {
            let mut pending = REVIEWS.lock().map_err(|_| STALE)?;
            if pending.get(&owner).is_some_and(|r| r.id == review_id) {
                pending.remove(&owner);
            }
            Ok(Value::Null)
        }
    }
}

fn decode(raw: &str) -> Result<(Vec<SavedTab>, Skipped), String> {
    let archive: Archive = serde_json::from_str(raw).map_err(|_| "Invalid session file")?;
    if archive.version != 1 || archive.tabs.len() > MAX_TABS {
        return Err("Invalid session file".into());
    }
    let mut groups = HashMap::new();
    let mut tabs = vec![];
    let mut skipped = Skipped::default();
    for entry in archive.tabs {
        let url = match portable_url(&entry.url) {
            Ok(url) => url,
            Err(reason) => {
                match reason {
                    SkipReason::Unsupported => skipped.unsupported += 1,
                    SkipReason::Credentials => skipped.credentials += 1,
                    SkipReason::TooLong => skipped.too_long += 1,
                }
                continue;
            }
        };
        let group = match (entry.group, entry.group_id) {
            (None, None) => None,
            (Some(name), Some(key))
                if !name.trim().is_empty()
                    && name.trim() == name
                    && name.chars().count() <= 64
                    && !name.chars().any(char::is_control)
                    && Uuid::parse_str(&key).is_ok() =>
            {
                Some(
                    json!({"id":groups.entry((key,name.clone())).or_insert_with(||Uuid::new_v4().to_string()),"name":name}),
                )
            }
            _ => return Err("Invalid session file".into()),
        };
        tabs.push(
            serde_json::from_value::<SavedTab>(
                json!({"id":Uuid::new_v4().to_string(),"url":url,"title":"","group":group}),
            )
            .map_err(|_| "Invalid session file")?,
        );
    }
    Ok((tabs, skipped))
}

#[cfg(test)]
#[path = "session_transfer_tests.rs"]
mod tests;
