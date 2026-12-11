//! Persistent local Notes references, shared by desktop windows and Host ports.
use super::{ensure_notes_authorized, plugin_api_error, HostState};
use axum::{
    extract::{DefaultBodyLimit, State},
    http::StatusCode,
    routing::post,
    Json, Router,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, path::Path, sync::Arc};

pub(super) const PATH: &str = "/v2/notes/shortcuts";
const RECENT_LIMIT: usize = 8;
const PINNED_LIMIT: usize = 16;
type ApiError = (StatusCode, Json<Value>);

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new().route(PATH, post(handle).layer(DefaultBodyLimit::max(96 * 1024)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    scene_id: String,
    workspace_id: String,
    action: Action,
    legacy: Option<Shortcuts>,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Action {
    Read,
    Clear {
        list: List,
    },
    Recent {
        note: Reference,
    },
    Move {
        note: Reference,
        target_notebook_id: String,
    },
    Toggle {
        note: Reference,
        pinned: bool,
    },
    Import {
        recent: Vec<Reference>,
        pinned: Vec<Reference>,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum List {
    Recent,
    Pinned,
}

#[derive(Clone, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reference {
    notebook_id: String,
    id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Shortcuts {
    version: u8,
    recent: Vec<Reference>,
    pinned: Vec<Reference>,
}

impl Default for Shortcuts {
    fn default() -> Self {
        Self {
            version: 1,
            recent: Vec::new(),
            pinned: Vec::new(),
        }
    }
}

#[derive(Default, Deserialize, Serialize)]
struct Stored {
    shortcuts: Shortcuts,
    recent_migrated: bool,
    pinned_migrated: bool,
}

fn valid_id(value: &str) -> bool {
    !value.is_empty() && value.encode_utf16().count() <= 256
}

fn valid_reference(note: &Reference) -> bool {
    valid_id(&note.id) && valid_id(&note.notebook_id)
}

fn valid_lists(recent: &[Reference], pinned: &[Reference]) -> bool {
    recent.len() <= RECENT_LIMIT
        && pinned.len() <= PINNED_LIMIT
        && recent.iter().chain(pinned).all(valid_reference)
}

impl Request {
    fn valid(&self) -> bool {
        valid_id(&self.scene_id)
            && valid_id(&self.workspace_id)
            && self.legacy.as_ref().is_none_or(|legacy| {
                legacy.version == 1 && valid_lists(&legacy.recent, &legacy.pinned)
            })
            && match &self.action {
                Action::Read | Action::Clear { .. } => true,
                Action::Recent { note } | Action::Toggle { note, .. } => valid_reference(note),
                Action::Move {
                    note,
                    target_notebook_id,
                } => valid_reference(note) && valid_id(target_notebook_id),
                Action::Import { recent, pinned } => valid_lists(recent, pinned),
            }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    shortcuts: Shortcuts,
    legacy_accepted: bool,
}

async fn handle(
    State(state): State<Arc<HostState>>,
    Json(mut request): Json<Request>,
) -> Result<Json<Reply>, ApiError> {
    if !request.valid() {
        return Err(plugin_api_error(
            StatusCode::BAD_REQUEST,
            "invalid_parameters",
            "Invalid note shortcuts",
        ));
    }
    let edit = !matches!(request.action, Action::Read);
    ensure_notes_authorized(&state, &request.scene_id, edit)?;
    let legacy_accepted = request
        .legacy
        .as_ref()
        .is_some_and(|legacy| !legacy.recent.is_empty() || !legacy.pinned.is_empty())
        && (edit || ensure_notes_authorized(&state, &request.scene_id, true).is_ok());
    if !legacy_accepted {
        request.legacy = None;
    }
    state
        .data
        .workspace_root_path(&request.workspace_id)
        .map_err(|_| {
            plugin_api_error(
                StatusCode::NOT_FOUND,
                "workspace_not_found",
                "Workspace is unavailable",
            )
        })?;
    let path = state
        .notes
        .lock()
        .map_err(|_| unavailable())?
        .shortcut_database();
    let shortcuts = tokio::task::spawn_blocking(move || update(&path, request))
        .await
        .map_err(|_| unavailable())?
        .map_err(|_| unavailable())?;
    Ok(Json(Reply {
        shortcuts,
        legacy_accepted,
    }))
}

fn unavailable() -> ApiError {
    plugin_api_error(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage_unavailable",
        "Note shortcuts are unavailable",
    )
}

fn update(
    path: &Path,
    request: Request,
) -> Result<Shortcuts, Box<dyn std::error::Error + Send + Sync>> {
    let mut connection = Connection::open(path)?;
    connection.execute_batch(
        "CREATE TABLE IF NOT EXISTS shortcut_scopes (
            scene TEXT NOT NULL, workspace TEXT NOT NULL, record TEXT NOT NULL,
            PRIMARY KEY (scene, workspace)
        );
        CREATE TABLE IF NOT EXISTS pinned_legacy_exclusions (
            scene TEXT NOT NULL, workspace TEXT NOT NULL,
            notebook TEXT NOT NULL, note TEXT NOT NULL,
            PRIMARY KEY (scene, workspace, notebook, note)
        )",
    )?;
    // Turn a read/import or an edit into one atomic change across windows.
    let transaction = connection.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let key = params![request.scene_id, request.workspace_id];
    let previous: Option<String> = transaction
        .query_row(
            "SELECT record FROM shortcut_scopes WHERE scene = ?1 AND workspace = ?2",
            key,
            |row| row.get(0),
        )
        .optional()?;
    let mut stored: Stored = previous
        .as_deref()
        .map(serde_json::from_str)
        .transpose()?
        .unwrap_or_default();
    let mut changed = false;
    if let Some(legacy) = request.legacy {
        // A first launch on a different port can have no legacy row. Keep the
        // migration eligible until a populated source becomes accessible or
        // the user explicitly replaces the list through native controls.
        if !stored.recent_migrated && !legacy.recent.is_empty() {
            stored.shortcuts.recent.extend(legacy.recent);
            deduplicate(&mut stored.shortcuts.recent, RECENT_LIMIT);
            stored.recent_migrated = true;
            changed = true;
        }
        if !stored.pinned_migrated && !legacy.pinned.is_empty() {
            let mut excluded = transaction.prepare_cached(
                "SELECT EXISTS (SELECT 1 FROM pinned_legacy_exclusions
                 WHERE scene = ?1 AND workspace = ?2 AND notebook = ?3 AND note = ?4)",
            )?;
            for note in legacy.pinned {
                let was_unpinned: bool = excluded.query_row(
                    params![
                        request.scene_id,
                        request.workspace_id,
                        note.notebook_id,
                        note.id
                    ],
                    |row| row.get(0),
                )?;
                if !was_unpinned {
                    stored.shortcuts.pinned.push(note);
                }
            }
            deduplicate(&mut stored.shortcuts.pinned, PINNED_LIMIT);
            transaction.execute(
                "DELETE FROM pinned_legacy_exclusions WHERE scene = ?1 AND workspace = ?2",
                key,
            )?;
            stored.pinned_migrated = true;
            changed = true;
        }
    }
    match &request.action {
        Action::Toggle {
            note,
            pinned: false,
        } if !stored.pinned_migrated => {
            // An unpin before the old origin becomes accessible suppresses
            // only that reference, including its notebook identity.
            transaction.execute(
                "INSERT OR IGNORE INTO pinned_legacy_exclusions (scene, workspace, notebook, note)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    request.scene_id,
                    request.workspace_id,
                    note.notebook_id,
                    note.id
                ],
            )?;
        }
        Action::Clear { list: List::Pinned } if !stored.pinned_migrated => {
            transaction.execute(
                "DELETE FROM pinned_legacy_exclusions WHERE scene = ?1 AND workspace = ?2",
                key,
            )?;
        }
        _ => {}
    }
    changed |= stored.apply(request.action);
    if changed {
        transaction.execute(
            "INSERT INTO shortcut_scopes (scene, workspace, record) VALUES (?1, ?2, ?3)
             ON CONFLICT (scene, workspace) DO UPDATE SET record = excluded.record",
            params![
                request.scene_id,
                request.workspace_id,
                serde_json::to_string(&stored)?
            ],
        )?;
    }
    transaction.commit()?;
    Ok(stored.shortcuts)
}

fn deduplicate(notes: &mut Vec<Reference>, limit: usize) {
    let mut seen = HashSet::new();
    notes.retain(|note| seen.insert(note.clone()));
    notes.truncate(limit);
}

impl Stored {
    fn apply(&mut self, action: Action) -> bool {
        match action {
            Action::Read => return false,
            Action::Clear { list: List::Recent } => {
                self.shortcuts.recent.clear();
                self.recent_migrated = true;
            }
            Action::Clear { list: List::Pinned } => {
                self.shortcuts.pinned.clear();
                self.pinned_migrated = true;
            }
            Action::Recent { note } => {
                self.shortcuts.recent.insert(0, note);
                deduplicate(&mut self.shortcuts.recent, RECENT_LIMIT);
            }
            Action::Move {
                note,
                target_notebook_id,
            } => {
                for (list, limit) in [
                    (&mut self.shortcuts.recent, RECENT_LIMIT),
                    (&mut self.shortcuts.pinned, PINNED_LIMIT),
                ] {
                    for reference in list.iter_mut().filter(|reference| **reference == note) {
                        reference.notebook_id.clone_from(&target_notebook_id);
                    }
                    deduplicate(list, limit);
                }
            }
            Action::Toggle { note, pinned } => {
                if pinned {
                    self.shortcuts.pinned.insert(0, note);
                    deduplicate(&mut self.shortcuts.pinned, PINNED_LIMIT);
                } else {
                    self.shortcuts.pinned.retain(|reference| reference != &note);
                }
            }
            Action::Import { recent, pinned } => {
                self.shortcuts.recent.extend(recent);
                self.shortcuts.pinned.extend(pinned);
                deduplicate(&mut self.shortcuts.recent, RECENT_LIMIT);
                deduplicate(&mut self.shortcuts.pinned, PINNED_LIMIT);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests;
