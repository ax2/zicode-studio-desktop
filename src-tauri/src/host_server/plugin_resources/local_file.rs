//! Desktop-only, one-use local-file snapshot grants. No paths cross into a Worker.
use super::*;
use std::path::{Path, PathBuf};
#[cfg(test)]
mod cancellation_http;
pub(super) mod digest_stream;
pub(super) mod files;
mod native;
pub(super) mod reading;
pub(in crate::host_server) mod status;
#[cfg(test)]
mod tests;
const MAX_BYTES: usize = 32 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(120);

// An Explorer filename is only a hint for UTF-8 text. Image types come from
// the bytes; each image receiver still validates the full decoder output.
fn mime_for_local_file(relative: &str, bytes: &[u8]) -> &'static str {
    match image::guess_format(bytes) {
        Ok(image::ImageFormat::Png) => return "image/png",
        Ok(image::ImageFormat::Jpeg) => return "image/jpeg",
        Ok(image::ImageFormat::WebP) => return "image/webp",
        _ => {}
    }
    if std::str::from_utf8(bytes).is_ok() {
        let extension = Path::new(relative)
            .extension()
            .and_then(|part| part.to_str())
            .unwrap_or("");
        if extension.eq_ignore_ascii_case("txt") {
            return "text/plain";
        }
        if extension.eq_ignore_ascii_case("csv") {
            return "text/csv";
        }
        if extension.eq_ignore_ascii_case("md") {
            return "text/markdown";
        }
        if extension.eq_ignore_ascii_case("html") || extension.eq_ignore_ascii_case("htm") {
            return "text/html";
        }
    }
    "application/octet-stream"
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::host_server) struct PrepareFile {
    schema_version: u32,
    owner: Owner,
    relative_path: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(in crate::host_server) struct FileGrant {
    schema_version: u32,
    owner: Owner,
    grant_id: String,
    #[serde(default)]
    confirmed: bool,
}
struct Grant {
    owner: Owner,
    proof: String,
    root: PathBuf,
    relative: String,
    stamp: String,
    expires: Instant,
    picked: Option<native::PickedFile>,
}
#[derive(Default)]
pub(super) struct Grants(
    HashMap<String, Grant>,
    HashMap<String, reading::Active>,
    status::Receipts,
);
impl Grants {
    pub(super) fn invalidate_runtime(&mut self, runtime_id: &str) {
        self.0
            .retain(|_, grant| grant.owner.runtime_id != runtime_id);
        for active in self.1.values() {
            if active.owner.runtime_id == runtime_id {
                active.control.cancel();
            }
        }
    }

    fn prune(&mut self) {
        self.0.retain(|_, g| g.expires > Instant::now());
    }
    fn insert(&mut self, grant: Grant) -> Result<String, ApiError> {
        Ok(self.insert_batch(vec![grant])?.pop().expect("one grant"))
    }

    fn insert_batch(&mut self, grants: Vec<Grant>) -> Result<Vec<String>, ApiError> {
        let Some(first) = grants.first() else {
            return Ok(Vec::new());
        };
        self.prune();
        if self.0.len() + self.1.len() + grants.len() > 32
            || self
                .0
                .values()
                .filter(|g| g.owner.runtime_id == first.owner.runtime_id)
                .count()
                + self
                    .1
                    .values()
                    .filter(|g| g.owner.runtime_id == first.owner.runtime_id)
                    .count()
                + grants.len() > 8
        {
            return Err(rejected("resource_file_grant_budget_exceeded"));
        }
        Ok(grants.into_iter().map(|grant| {
            let id = uuid::Uuid::new_v4().to_string();
            self.0.insert(id.clone(), grant);
            id
        }).collect())
    }
    fn take(&mut self, request: &FileGrant, context: Option<&export::Context>) -> Result<Grant, ApiError> {
        self.prune();
        if !self
            .0
            .get(&request.grant_id)
            .is_some_and(|g| g.owner == request.owner && g.picked.as_ref().map(|file| &file.context) == context)
        {
            return Err(rejected("resource_file_grant_unavailable"));
        }
        self.0
            .remove(&request.grant_id)
            .ok_or_else(|| rejected("resource_file_grant_unavailable"))
    }

    fn begin(&mut self, request: &FileGrant, context: Option<&export::Context>) -> Result<(Grant, Arc<reading::Control>), ApiError> {
        let grant = self.take(request, context)?;
        let control = Arc::new(reading::Control::new(grant.expires));
        self.1.insert(
            request.grant_id.clone(),
            reading::Active {
                owner: request.owner.clone(),
                control: control.clone(),
                context: context.cloned(),
            },
        );
        Ok((grant, control))
    }

    fn cancel(&mut self, request: &FileGrant, context: Option<&export::Context>) -> Result<Value, ApiError> {
        if let Some(active) = self.1.get(&request.grant_id) {
            if active.owner != request.owner || active.context.as_ref() != context {
                return Err(rejected("resource_file_grant_unavailable"));
            }
            active.control.cancel();
            return Ok(
                json!({"schemaVersion":1,"cancelled":false,"cancellationRequested":true,
                "executionFinished":false,"contentRead":null}),
            );
        }
        let grant = self.take(request, context)?;
        if context.is_none() {
            self.2.record(request.grant_id.clone(), grant.owner, "cancelled", Some(false));
        }
        Ok(
            json!({"schemaVersion":1,"cancelled":true,"cancellationRequested":true,
            "executionFinished":true,"contentRead":false}),
        )
    }
}

pub(super) fn scope(state: &HostState, owner: &Owner) -> Result<(PathBuf, String), ApiError> {
    scope_in_workspace(state, owner, None)
}

fn scope_in_workspace(state: &HostState, owner: &Owner, workspace: Option<&str>) -> Result<(PathBuf, String), ApiError> {
    // Reuse current package/module, permission, runtime/session and Broker generation binding.
    let (proof, _) = transfer::target_identity(state, owner, None)?;
    let target = state
        .runtimes
        .statuses()
        .map_err(|_| rejected("runtime_unavailable"))?
        .into_iter()
        .find(|s| {
            s.target.instance_id == owner.runtime_id && s.target.session_id == owner.session_id
        })
        .ok_or_else(|| rejected("runtime_stopped"))?
        .target;
    if workspace.is_some_and(|workspace| workspace != target.workspace_id) {
        return Err(rejected("resource_authorization_changed"));
    }
    let root = state
        .data
        .workspace_roots()
        .read()
        .map_err(|_| rejected("workspace_unavailable"))?
        .get(&target.workspace_id)
        .cloned()
        .ok_or_else(|| rejected("workspace_unavailable"))?;
    let root = root
        .canonicalize()
        .map_err(|_| rejected("workspace_unavailable"))?;
    Ok((root, proof))
}
fn json_format_owner(owner: &Owner) -> bool {
    owner.plugin_id == crate::plugin_resource_execution::json_transform::PLUGIN
        && owner.capability_id == "devtools.json-file.format"
}

fn schema(version: u32) -> Result<(), ApiError> {
    if version != 1 {
        return Err(rejected("resource_schema_unsupported"));
    }
    Ok(())
}

pub(in crate::host_server) async fn prepare(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
    Json(request): Json<PrepareFile>,
) -> Result<Json<Value>, ApiError> {
    desktop(&state, &headers)?;
    schema(request.schema_version)?;
    files::components(&request.relative_path)?;
    blocking(state.clone(), move || {
        let (root, proof) = scope(&state, &request.owner)?;
        let file = files::open(&root, &request.relative_path)?;
        let (stamp, length) = files::stamp(&file)?;
        drop(file); // No content read and no file handle retained while awaiting consent.
        if scope(&state, &request.owner)? != (root.clone(), proof.clone()) { return Err(rejected("resource_authorization_changed")); }
        let grant = Grant { owner: request.owner.clone(), proof, root, relative: request.relative_path.clone(), stamp, expires: Instant::now() + TTL, picked: None };
        let id = state.plugin_resources.lock().map_err(|_| rejected("resource_store_unavailable"))?.file_imports.insert(grant)?;
        Ok(json!({"schemaVersion":1,"profile":"resource.local-file.draft1","grantId":id,"owner":request.owner,
            "relativePath":request.relative_path,"byteLength":length,"expiresInSeconds":120,"contentRead":false,"confirmed":false}))
    }).await
}

pub(in crate::host_server) async fn commit(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
    Json(request): Json<FileGrant>,
) -> Result<Json<Value>, ApiError> {
    desktop(&state, &headers)?;
    schema(request.schema_version)?;
    commit_grant(state, request, None).await
}

async fn commit_grant(state: Arc<HostState>, request: FileGrant, context: Option<export::Context>) -> Result<Json<Value>, ApiError> {
    if !request.confirmed {
        return Err(rejected("resource_confirmation_required"));
    }
    blocking(state.clone(), move || {
        // Consume before reading; failures never authorize automatic retry or replay.
        let (grant, control) = state
            .plugin_resources
            .lock()
            .map_err(|_| rejected("resource_store_unavailable"))?
            .file_imports
            .begin(&request, context.as_ref())?;
        let _lease = reading::Lease {
            state: state.clone(),
            id: request.grant_id.clone(),
        };
        let expected = (grant.root.clone(), grant.proof.clone());
        let workspace = context.as_ref().map(|context| context.workspace.as_str());
        let check_scope = || {
            if scope_in_workspace(&state, &request.owner, workspace)? != expected {
                return Err(rejected("resource_authorization_changed"));
            }
            Ok(())
        };
        check_scope()?;
        let original = file_reference::OriginalFile::new(grant.root, grant.relative, grant.stamp,
            grant.picked.map(|file| file.directory));
        let json_source = (context.is_none() || json_format_owner(&request.owner))
            && crate::plugin_resource_execution::json_transform::input_count(
                &request.owner.plugin_id,
                Some(&request.owner.capability_id),
            )
            .is_some();
        let (bytes, export_identity) = if json_source {
            original.read_with_export_identity(&control)?
        } else {
            (original.read(&control)?, None)
        };
        check_scope()?;
        let mut store = state
            .plugin_resources
            .lock()
            .map_err(|_| rejected("resource_store_unavailable"))?;
        // Serialize publication with cancellation. A request after publication cannot
        // revoke a resource by grant ID; the explicit resource revoke API owns that.
        control.check()?;
        let mime = mime_for_local_file(original.name(), &bytes);
        let file_reference = file_reference::is_source(&request.owner).then_some(original);
        let mut result = store.import_file(request.owner, grant.proof, bytes, mime);
        if let (Ok(value), Some(original)) = (&mut result, file_reference) {
            store.attach_original_file(value, original);
        }
        if let (Ok(value), Some(identity)) = (&result, export_identity) {
            store.attach_export_original(value, identity);
        }
        if result.is_ok() {
            control.published();
        }
        result
    })
    .await
}

pub(in crate::host_server) async fn cancel(
    State(state): State<Arc<HostState>>,
    headers: HeaderMap,
    Json(request): Json<FileGrant>,
) -> Result<Json<Value>, ApiError> {
    desktop(&state, &headers)?;
    schema(request.schema_version)?;
    // This metadata-only control path must remain available when all eight
    // blocking resource operation slots are occupied. No OS access or wait queue.
    let result = state
        .plugin_resources
        .lock()
        .map_err(|_| rejected("resource_store_unavailable"))?
        .file_imports
        .cancel(&request, None)?;
    Ok(Json(result))
}
