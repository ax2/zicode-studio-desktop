//! The approved Finance View gets transient access to the existing Pi readback.
use super::*;
use crate::plugin_registry::PluginRegistry;

pub(in crate::host_server) const PATH: &str = "/v2/finance/session-ledger-view";
pub(super) const PACKAGE_ID: &str = "com.zicode.finance.ledger";
const APPROVED_CONTENT: &[&str] =
    &["0e6c54cb65ac50ec3a1e3642e361db5b67a51402cdac86d1ca84a5480772e332"];
const VIEW_EXPIRY: Duration = Duration::from_secs(30 * 60);

type PackageRevision = (Uuid, Uuid);

#[derive(Default)]
pub(in crate::host_server) struct Grants(HashMap<Uuid, Grant>);

struct Grant {
    target: RuntimeTarget,
    auth: Authorized,
    owner_revision: String,
    package_revision: PackageRevision,
    expires: Instant,
    approved: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ViewRequest {
    target: RuntimeTarget,
    command: ViewCommand,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum ViewCommand {
    Prepare,
    Confirm { id: Uuid, confirmed: bool },
    Check { id: Uuid },
    Observe { id: Uuid },
    Revoke { id: Uuid },
}

pub(super) fn routes() -> Router<Arc<HostState>> {
    Router::new().route(PATH, post(dispatch))
}

fn view_changed() -> ApiError {
    error(StatusCode::CONFLICT, "finance_ledger_view_changed")
}

pub(in crate::host_server) fn authorize_view(
    registry: &PluginRegistry,
    scene: &str,
    plugin: &str,
) -> Result<(), ApiError> {
    if plugin == PACKAGE_ID
        && (scene != "finance"
            || !registry.approved_workspace_view_source(scene, PACKAGE_ID, APPROVED_CONTENT))
    {
        return Err(error(
            StatusCode::FORBIDDEN,
            "finance_ledger_view_unavailable",
        ));
    }
    Ok(())
}

fn owner_in_workspace<'a>(stored: &'a Saved, auth: &Authorized) -> Result<&'a Ownership, ApiError> {
    stored
        .owner
        .as_ref()
        .filter(|owner| owner.scope == auth.scope)
        .ok_or_else(view_changed)
}

fn apply(state: &HostState, request: ViewRequest) -> Result<Value, ApiError> {
    let ViewRequest { target, command } = request;
    if let ViewCommand::Revoke { id } = command {
        let mut grants = state
            .finance_session_views
            .lock()
            .map_err(|_| unavailable())?;
        if grants
            .0
            .get(&id)
            .is_some_and(|grant| grant.target == target)
        {
            grants.0.remove(&id);
        }
        return Ok(json!({}));
    }

    let auth = with_scope(state, &target, Ok)?;
    let initial = saved(state)?;
    let owner = owner_in_workspace(&initial, &auth)?;
    // An idle view may learn that its grant expired, but cannot authorize a
    // read or extend the session. Only actual reads need the locked ledger.
    let observing = matches!(command, ViewCommand::Observe { .. });
    let snapshot = if observing {
        None
    } else {
        let snapshot = read_snapshot(&auth)?.ok_or_else(view_changed)?;
        if snapshot.digest != owner.digest {
            return Err(view_changed());
        }
        Some(snapshot)
    };
    let result = with_scope_context(state, &target, |current, registry| {
        scope_unchanged(&auth, &current)?;
        authorize_view(registry, "finance", PACKAGE_ID)?;
        let owner_revision = initial.revision.ok_or_else(view_changed)?;
        if saved(state)?.revision.as_ref() != Some(&owner_revision) {
            return Err(view_changed());
        }
        let package_revision = registry.execution_revision("finance", PACKAGE_ID);
        let mut grants = state
            .finance_session_views
            .lock()
            .map_err(|_| unavailable())?;
        let now = Instant::now();
        grants.0.retain(|_, grant| grant.expires > now);
        if matches!(command, ViewCommand::Prepare) {
            grants
                .0
                .retain(|_, grant| grant.target != target || grant.approved);
            if grants.0.len() >= MAX_REVIEWS {
                return Err(error(
                    StatusCode::TOO_MANY_REQUESTS,
                    "finance_ledger_view_busy",
                ));
            }
            let id = Uuid::new_v4();
            let workspace = current.workspace_label.clone();
            grants.0.insert(
                id,
                Grant {
                    target: target.clone(),
                    auth: current,
                    owner_revision,
                    package_revision,
                    expires: now + TIMEOUT,
                    approved: false,
                },
            );
            return Ok(json!({"id": id, "workspace": workspace}));
        }
        let (id, confirm) = match command {
            ViewCommand::Confirm {
                id,
                confirmed: true,
            } => (id, true),
            ViewCommand::Confirm {
                confirmed: false, ..
            } => {
                return Err(error(
                    StatusCode::BAD_REQUEST,
                    "finance_owner_confirmation_required",
                ));
            }
            ViewCommand::Check { id } | ViewCommand::Observe { id } => (id, false),
            _ => unreachable!("handled separately"),
        };
        let grant = grants.0.get_mut(&id).ok_or_else(view_changed)?;
        if grant.target != target
            || grant.auth != current
            || grant.owner_revision != owner_revision
            || grant.package_revision != package_revision
            || grant.approved == confirm
        {
            return Err(view_changed());
        }
        if observing {
            return Ok(json!({"active": true}));
        }
        grant.approved = true;
        grant.expires = now + VIEW_EXPIRY;
        if confirm {
            grants
                .0
                .retain(|key, previous| *key == id || previous.target != target);
        }
        Ok(json!({"approved": true}))
    });
    // Windows keeps the validated ledger stable until the authorization check finishes.
    drop(snapshot);
    result
}

async fn dispatch(
    State(state): State<Arc<HostState>>,
    Json(request): Json<ViewRequest>,
) -> Result<Json<Value>, ApiError> {
    tokio::task::spawn_blocking(move || apply(&state, request))
        .await
        .map_err(|_| unavailable())?
        .map(Json)
}
