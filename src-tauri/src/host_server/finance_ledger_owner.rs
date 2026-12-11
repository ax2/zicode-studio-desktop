//! Desktop-only confirmation of the legacy simulation ledger's workspace.
use super::{plugin_api_error, HostState};
use crate::{
    metadata_store::finance_owner::{self, Ownership, Saved, Scope},
    runtime_coordinator::{RuntimeState, RuntimeTarget},
};
use axum::{extract::State, http::StatusCode, routing::post, Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use uuid::Uuid;

pub(super) mod session_view;
mod snapshot;
#[cfg(test)]
mod tests;

pub(super) const PATH: &str = "/v2/finance/legacy-ledger-ownership";
const FINANCE: &str = "com.zicode.finance";
const TIMEOUT: Duration = Duration::from_secs(300);
const MAX_REVIEWS: usize = 64;
type ApiError = (StatusCode, Json<Value>);

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new()
        .route(PATH, post(dispatch))
        .merge(session_view::routes())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    target: RuntimeTarget,
    command: Command,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Command {
    Status,
    Prepare { kind: Kind },
    Confirm { id: String, confirmed: bool },
    Cancel { id: String },
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Kind {
    Assign,
    Revoke,
}

#[derive(PartialEq, Eq)]
struct Authorized {
    scope: Scope,
    profile: PathBuf,
    workspace_label: String,
    workspace_generation: Uuid,
    permission_revision: (Uuid, Uuid),
}

struct Review {
    target: RuntimeTarget,
    authorized: Authorized,
    expires: Instant,
    revision: Option<String>,
    replacement: Option<Ownership>,
}

#[derive(Default)]
pub(super) struct Reviews(HashMap<Uuid, Review>);

impl Reviews {
    fn insert(&mut self, review: Review) -> Result<Uuid, ApiError> {
        self.0.retain(|_, previous| {
            previous.expires > Instant::now() && previous.target != review.target
        });
        if self.0.len() >= MAX_REVIEWS {
            return Err(error(StatusCode::TOO_MANY_REQUESTS, "finance_owner_busy"));
        }
        let id = Uuid::new_v4();
        self.0.insert(id, review);
        Ok(id)
    }

    fn take(&mut self, target: &RuntimeTarget, id: &str) -> Result<Review, ApiError> {
        let id = Uuid::parse_str(id).map_err(|_| changed())?;
        if !self
            .0
            .get(&id)
            .is_some_and(|review| review.target == *target && review.expires > Instant::now())
        {
            return Err(changed());
        }
        self.0.remove(&id).ok_or_else(changed)
    }
}

fn error(status: StatusCode, code: &'static str) -> ApiError {
    plugin_api_error(status, code, "")
}

fn unavailable() -> ApiError {
    error(StatusCode::SERVICE_UNAVAILABLE, "finance_owner_unavailable")
}

fn changed() -> ApiError {
    error(StatusCode::CONFLICT, "finance_owner_changed")
}

fn storage(error: finance_owner::Error) -> ApiError {
    match error {
        finance_owner::Error::Changed => changed(),
        finance_owner::Error::Storage => unavailable(),
    }
}

fn with_scope<T>(
    state: &HostState,
    target: &RuntimeTarget,
    apply: impl FnOnce(Authorized) -> Result<T, ApiError>,
) -> Result<T, ApiError> {
    with_scope_context(state, target, |authorized, _| apply(authorized))
}

fn with_scope_context<T>(
    state: &HostState,
    target: &RuntimeTarget,
    apply: impl FnOnce(Authorized, &crate::plugin_registry::PluginRegistry) -> Result<T, ApiError>,
) -> Result<T, ApiError> {
    let denied = || error(StatusCode::FORBIDDEN, "finance_owner_scope_denied");
    if target.scene_id != "finance" {
        return Err(denied());
    }
    let roots = state.data.workspace_roots();
    let workspace = roots
        .read()
        .map_err(|_| unavailable())?
        .get(&target.workspace_id)
        .cloned()
        .ok_or_else(denied)?;
    let workspace_gate = state
        .workspace_write_gates
        .gate(&target.workspace_id)
        .map_err(|_| unavailable())?;
    let lifecycle = workspace_gate.lock().map_err(|_| unavailable())?;
    if lifecycle.closed
        || state
            .data
            .workspace_root_path(&target.workspace_id)
            .map_err(|_| denied())?
            != workspace
    {
        return Err(denied());
    }
    let registry = state.plugins.lock().map_err(|_| unavailable())?;
    let plugin = registry
        .execution_plugin("finance", FINANCE)
        .filter(|plugin| plugin.enabled)
        .ok_or_else(|| error(StatusCode::FORBIDDEN, "finance_owner_permission_required"))?;
    if plugin.permission_grants.get("pi.runtime.read") != Some(&true) {
        return Err(error(
            StatusCode::FORBIDDEN,
            "finance_owner_permission_required",
        ));
    }
    let profile = state
        .finance_profile
        .canonicalize()
        .map_err(|_| unavailable())?;
    let workspace = workspace.canonicalize().map_err(|_| denied())?;
    if !profile.is_dir() || !workspace.is_dir() {
        return Err(denied());
    }
    let statuses = state.runtimes.statuses().map_err(|_| unavailable())?;
    if !statuses.iter().any(|status| {
        status.target == *target
            && matches!(
                status.state,
                RuntimeState::Ready | RuntimeState::Working | RuntimeState::Idle
            )
    }) {
        return Err(denied());
    }
    let workspace_label = workspace
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Finance")
        .to_owned();
    apply(
        Authorized {
            scope: Scope {
                profile_key: snapshot::hex_digest(profile.as_os_str().as_encoded_bytes()),
                workspace_key: snapshot::hex_digest(workspace.as_os_str().as_encoded_bytes()),
                workspace_id: target.workspace_id.clone(),
            },
            profile,
            workspace_label,
            workspace_generation: lifecycle.generation,
            permission_revision: registry.execution_revision("finance", FINANCE),
        },
        &registry,
    )
}

fn saved(state: &HostState) -> Result<Saved, ApiError> {
    state
        .tool_access
        .lock()
        .map_err(|_| unavailable())?
        .finance_owner()
        .map_err(storage)
}

fn read_snapshot(authorized: &Authorized) -> Result<Option<snapshot::Snapshot>, ApiError> {
    snapshot::read(&authorized.profile).map_err(|_| {
        error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "finance_owner_ledger_unavailable",
        )
    })
}

fn scope_unchanged(before: &Authorized, now: &Authorized) -> Result<(), ApiError> {
    if before != now {
        return Err(changed());
    }
    Ok(())
}

fn patch(state: &HostState, request: Request) -> Result<Value, ApiError> {
    let Request { target, command } = request;
    if let Command::Cancel { id } = command {
        state
            .finance_reviews
            .lock()
            .map_err(|_| unavailable())?
            .take(&target, &id)?;
        return Ok(json!({"cancelled": true}));
    }
    let authorized = with_scope(state, &target, Ok)?;
    let existing = saved(state)?;
    let owner_here = existing
        .owner
        .as_ref()
        .is_some_and(|owner| owner.scope == authorized.scope);
    match command {
        Command::Status => {
            let status = match &existing.owner {
                Some(_) if !owner_here => "otherWorkspace",
                Some(owner) => match read_snapshot(&authorized)? {
                    Some(current) if current.digest == owner.digest => "assigned",
                    _ => "reviewRequired",
                },
                None if read_snapshot(&authorized)?.is_some() => "unassigned",
                None => "noLedger",
            };
            with_scope(state, &target, |now| {
                scope_unchanged(&authorized, &now)?;
                if saved(state)?.revision != existing.revision {
                    return Err(changed());
                }
                Ok(json!({"status": status}))
            })
        }
        Command::Prepare { kind } => {
            let replacement = match kind {
                Kind::Assign if existing.owner.is_none() || owner_here => {
                    let current = read_snapshot(&authorized)?.ok_or_else(changed)?;
                    Some(Ownership {
                        scope: authorized.scope.clone(),
                        digest: current.digest,
                    })
                }
                Kind::Revoke if owner_here => None,
                _ => return Err(changed()),
            };
            with_scope(state, &target, |now| {
                scope_unchanged(&authorized, &now)?;
                if saved(state)?.revision != existing.revision {
                    return Err(changed());
                }
                let workspace = now.workspace_label.clone();
                let id = state
                    .finance_reviews
                    .lock()
                    .map_err(|_| unavailable())?
                    .insert(Review {
                        target: target.clone(),
                        authorized: now,
                        expires: Instant::now() + TIMEOUT,
                        revision: existing.revision,
                        replacement,
                    })?;
                Ok(json!({"reviewId": id.to_string(), "workspace": workspace}))
            })
        }
        Command::Confirm { id, confirmed } => {
            if !confirmed {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "finance_owner_confirmation_required",
                ));
            }
            let review = state
                .finance_reviews
                .lock()
                .map_err(|_| unavailable())?
                .take(&target, &id)?;
            scope_unchanged(&review.authorized, &authorized)?;
            let snapshot = if let Some(replacement) = &review.replacement {
                let current = read_snapshot(&authorized)?.ok_or_else(changed)?;
                if current.digest != replacement.digest {
                    return Err(changed());
                }
                Some(current)
            } else {
                None
            };
            let assigned = review.replacement.is_some();
            let response = with_scope(state, &target, |now| {
                scope_unchanged(&review.authorized, &now)?;
                state
                    .tool_access
                    .lock()
                    .map_err(|_| unavailable())?
                    .set_finance_owner(review.revision.as_deref(), review.replacement)
                    .map_err(storage)?;
                Ok(json!({"assigned": assigned}))
            });
            drop(snapshot);
            response
        }
        Command::Cancel { .. } => unreachable!("handled before checking live scope"),
    }
}

async fn dispatch(
    State(state): State<Arc<HostState>>,
    Json(request): Json<Request>,
) -> Result<Json<Value>, ApiError> {
    tokio::task::spawn_blocking(move || patch(&state, request))
        .await
        .map_err(|_| unavailable())?
        .map(Json)
}
