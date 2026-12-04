#[path = "hugo_build/inputs.rs"]
mod inputs;
#[path = "hugo_build/runner.rs"]
mod runner;
#[cfg(test)]
#[path = "hugo_build/tests.rs"]
mod tests;

use super::{local_publish, site::Layout};
use inputs::Inputs;
use serde::Serialize;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant},
};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const EXPIRES_AFTER: Duration = Duration::from_secs(10 * 60);
const REQUEST_CHANGED: &str = "blog_build_review_changed";

static WORKSPACES: LazyLock<Mutex<HashMap<String, Workspace>>> = LazyLock::new(Default::default);

#[derive(Default)]
struct Workspace {
    pending: Option<Pending>,
    latest: Option<Run>,
    good: Option<Build>,
}

struct Pending {
    id: Uuid,
    root: PathBuf,
    engine: PathBuf,
    inputs: Inputs,
    expires: Instant,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    id: String,
    engine: &'static str,
    executable: PathBuf,
    source: PathBuf,
    config_name: String,
    files: Vec<String>,
}

struct Run {
    id: Uuid,
    root: PathBuf,
    state: &'static str,
    cancel: Option<CancellationToken>,
    error: Option<&'static str>,
    diagnostics: String,
}

struct Build {
    id: Uuid,
    root: PathBuf,
    output: runner::Output,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Status {
    #[serde(skip_serializing_if = "Option::is_none")]
    id: Option<String>,
    state: &'static str,
    error: Option<&'static str>,
    diagnostics: String,
    build_id: Option<String>,
    files: Option<usize>,
}

fn workspaces() -> Result<std::sync::MutexGuard<'static, HashMap<String, Workspace>>, String> {
    WORKSPACES.lock().map_err(|_| "blog_busy".to_owned())
}

fn ready_hugo(root: &Path) -> Result<(), String> {
    if !matches!(Layout::at(root)?, Layout::Hugo(_)) {
        return Err("blog_build_astro_unsupported".to_owned());
    }
    Ok(())
}

pub(super) fn prepare(
    owner: &str,
    root: &Path,
    engine: Option<PathBuf>,
) -> Result<Option<Review>, String> {
    ready_hugo(root)?;
    {
        let mut states = workspaces()?;
        let current = states.entry(owner.into()).or_default();
        if current
            .latest
            .as_ref()
            .is_some_and(|run| run.cancel.is_some())
        {
            return Err("blog_build_busy".into());
        }
        current.pending = None;
    }
    let Some(engine) = engine else {
        return Ok(None);
    };
    if !local_publish::is_local_drive(&engine) {
        return Err("blog_build_engine_unverified".into());
    }
    let engine = fs::canonicalize(engine).map_err(|_| "blog_build_engine_unverified")?;
    let inputs = Inputs::inspect(root)?;
    drop(runner::engine_bytes(&engine)?);
    let id = Uuid::new_v4();
    let review = Review {
        id: id.to_string(),
        engine: runner::ENGINE,
        executable: crate::process_command::working_directory(&engine),
        source: crate::process_command::working_directory(root),
        config_name: inputs.config_name.clone(),
        files: inputs.files.names().cloned().collect(),
    };
    workspaces()?.entry(owner.into()).or_default().pending = Some(Pending {
        id,
        root: root.to_owned(),
        engine,
        inputs,
        expires: Instant::now() + EXPIRES_AFTER,
    });
    Ok(Some(review))
}

pub(super) fn discard(owner: &str, root: &Path, id: &str) -> Result<(), String> {
    let mut states = workspaces()?;
    let current = states.get_mut(owner).ok_or(REQUEST_CHANGED)?;
    take(current, root, id)?;
    Ok(())
}

fn take(current: &mut Workspace, root: &Path, id: &str) -> Result<Pending, &'static str> {
    let id = Uuid::parse_str(id).map_err(|_| REQUEST_CHANGED)?;
    if !current
        .pending
        .as_ref()
        .is_some_and(|plan| plan.id == id && plan.root == root && plan.expires > Instant::now())
    {
        return Err(REQUEST_CHANGED);
    }
    current.pending.take().ok_or(REQUEST_CHANGED)
}

pub(super) fn start(owner: &str, root: &Path, id: &str, storage: &Path) -> Result<Status, String> {
    let runtime = tokio::runtime::Handle::try_current().map_err(|_| "blog_build_start_failed")?;
    let mut states = workspaces()?;
    let current = states.get_mut(owner).ok_or(REQUEST_CHANGED)?;
    if current
        .latest
        .as_ref()
        .is_some_and(|run| run.cancel.is_some())
    {
        return Err("blog_build_busy".into());
    }
    let Pending {
        id,
        root,
        engine,
        inputs,
        ..
    } = take(current, root, id)?;
    let cancel = CancellationToken::new();
    current.latest = Some(Run {
        id,
        root: root.clone(),
        state: "running",
        cancel: Some(cancel.clone()),
        error: None,
        diagnostics: String::new(),
    });
    let state = current.status(&root);
    let storage = storage.to_owned();
    let owner = owner.to_owned();
    runtime.spawn(async move {
        let result = runner::run(storage, root.clone(), engine, inputs, cancel.clone()).await;
        let Ok(mut states) = workspaces() else { return };
        let Some(current) = states.get_mut(&owner) else {
            return;
        };
        let Some(active) = current.latest.as_mut().filter(|run| run.id == id) else {
            return;
        };
        active.cancel = None;
        if cancel.is_cancelled() {
            active.state = "cancelled";
            return;
        }
        match result {
            Ok(output) => {
                active.state = "completed";
                active.diagnostics = output.diagnostics.clone();
                current.good = Some(Build { id, root, output });
            }
            Err((error, diagnostics)) => {
                active.state = if error == runner::CANCELLED {
                    "cancelled"
                } else {
                    "failed"
                };
                active.error = Some(error);
                active.diagnostics = diagnostics;
            }
        }
    });
    Ok(state)
}

pub(super) fn status(owner: &str, root: &Path) -> Result<Status, String> {
    Ok(workspaces()?.get(owner).map_or_else(
        || Workspace::default().status(root),
        |entry| entry.status(root),
    ))
}

pub(super) fn cancel(owner: &str, root: &Path, id: &str) -> Result<Status, String> {
    let id = Uuid::parse_str(id).map_err(|_| REQUEST_CHANGED)?;
    let mut states = workspaces()?;
    let current = states.get_mut(owner).ok_or(REQUEST_CHANGED)?;
    let latest = current
        .latest
        .as_mut()
        .filter(|run| run.id == id && matches_site(&run.root, root))
        .ok_or(REQUEST_CHANGED)?;
    if let Some(cancel) = latest.cancel.as_ref() {
        cancel.cancel();
        latest.state = "cancelling";
    }
    Ok(current.status(root))
}

impl Workspace {
    fn status(&self, root: &Path) -> Status {
        let run = self
            .latest
            .as_ref()
            .filter(|run| matches_site(&run.root, root));
        let good = self
            .good
            .as_ref()
            .filter(|build| matches_site(&build.root, root));
        Status {
            id: run.map(|run| run.id.to_string()),
            state: run.map_or("idle", |run| run.state),
            error: run.and_then(|run| run.error),
            diagnostics: run.map_or_else(String::new, |run| run.diagnostics.clone()),
            build_id: good.map(|build| build.id.to_string()),
            files: good.map(|build| build.output.files),
        }
    }
}

fn matches_site(canonical: &Path, presented: &Path) -> bool {
    canonical == presented || crate::process_command::working_directory(canonical) == presented
}

pub(super) fn detach(owner: &str) {
    if let Ok(mut states) = workspaces() {
        if let Some(workspace) = states.remove(owner) {
            if let Some(cancel) = workspace.latest.and_then(|run| run.cancel) {
                cancel.cancel();
            }
        }
    }
}

pub(super) fn output(owner: &str, root: &Path, id: &str) -> Result<Arc<tempfile::TempDir>, String> {
    let id = Uuid::parse_str(id).map_err(|_| REQUEST_CHANGED)?;
    workspaces()?
        .get(owner)
        .and_then(|workspace| workspace.good.as_ref())
        .filter(|build| build.id == id && build.root == root)
        .map(|build| build.output.directory.clone())
        .ok_or_else(|| REQUEST_CHANGED.into())
}

pub(super) fn shutdown() {
    if let Ok(mut states) = workspaces() {
        for workspace in states.values() {
            if let Some(cancel) = workspace
                .latest
                .as_ref()
                .and_then(|run| run.cancel.as_ref())
            {
                cancel.cancel();
            }
        }
        states.clear();
    }
}
