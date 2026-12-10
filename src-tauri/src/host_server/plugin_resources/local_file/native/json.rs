//! Trusted selection for the JSON format tool. Only an explicit commit reads bytes.
use super::*;
use crate::desktop_tools::route_identity;
use crate::plugin_resource_execution::json_transform;

fn check_owner(context: &Context, owner: &Owner) -> Result<(), ApiError> {
    let (workspace, session) =
        route_identity(&context.route).map_err(|_| rejected("resource_scope_invalid"))?;
    if workspace != context.workspace || session != owner.session_id || !json_format_owner(owner) {
        return Err(rejected("resource_scope_invalid"));
    }
    Ok(())
}

fn scope(
    state: &HostState,
    context: &Context,
    owner: &Owner,
) -> Result<(PathBuf, String), ApiError> {
    check_owner(context, owner)?;
    let (root, proof) = scope_in_workspace(state, owner, Some(&context.workspace))?;
    let (current, presentation) = transfer::target_identity(state, owner, None)?;
    if proof != current
        || presentation["executionProfile"].as_str() != Some(json_transform::PROFILE)
    {
        return Err(rejected("resource_authorization_changed"));
    }
    Ok((root, proof))
}

impl HostServer {
    pub(crate) fn json_original_scope(
        &self,
        context: &Context,
        value: Value,
    ) -> Result<(PathBuf, String), String> {
        scope(&self.state, context, &owner(value)?).map_err(error_code)
    }

    pub(crate) async fn prepare_native_json_original(
        &self,
        context: Context,
        value: Value,
        expected: (PathBuf, String),
        path: PathBuf,
    ) -> Result<Value, String> {
        let owner = owner(value)?;
        let state = self.state.clone();
        blocking(state.clone(), move || {
            if scope(&state, &context, &owner)? != expected {
                return Err(rejected("resource_authorization_changed"));
            }
            let directory = path
                .parent()
                .ok_or_else(|| rejected("resource_file_path_invalid"))?;
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .filter(|name| {
                    !name.chars().any(|ch| {
                        ch.is_control()
                            || matches!(ch, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
                    })
                })
                .ok_or_else(|| rejected("resource_file_path_invalid"))?;
            let file = local_directory::open_picked_file(directory, name)?;
            let (stamp, length) = files::stamp(&file)?;
            if length > json_transform::MAX_FILE {
                return Err(rejected("resource_input_too_large"));
            }
            drop(file);
            if scope(&state, &context, &owner)? != expected {
                return Err(rejected("resource_authorization_changed"));
            }
            let id = state
                .plugin_resources
                .lock()
                .map_err(|_| rejected("resource_store_unavailable"))?
                .file_imports
                .insert(Grant {
                    owner: owner.clone(),
                    proof: expected.1,
                    root: expected.0,
                    relative: name.to_owned(),
                    stamp,
                    expires: Instant::now() + TTL,
                    picked: Some(PickedFile { context, directory: directory.to_owned() }),
                })?;
            Ok(json!({"schemaVersion":1,"profile":PROFILE,"owner":owner,"expiresInSeconds":120,
                "contentRead":false,"confirmed":false,"files":[{"grantId":id,"name":name,"byteLength":length}]}))
        })
        .await
        .map(|Json(value)| value)
        .map_err(error_code)
    }

    pub(crate) async fn commit_native_json_original(
        &self,
        context: Context,
        value: Value,
        grant_id: String,
        confirmed: bool,
    ) -> Result<Value, String> {
        let owner = owner(value)?;
        check_owner(&context, &owner).map_err(error_code)?;
        let request = FileGrant {
            schema_version: 1,
            owner,
            grant_id,
            confirmed,
        };
        commit_grant(self.state.clone(), request, Some(context))
            .await
            .map(|Json(value)| value)
            .map_err(error_code)
    }

    pub(crate) fn cancel_native_json_original(
        &self,
        context: &Context,
        value: Value,
        grant_id: String,
    ) -> Result<Value, String> {
        let owner = owner(value)?;
        check_owner(context, &owner).map_err(error_code)?;
        let request = FileGrant {
            schema_version: 1,
            owner,
            grant_id,
            confirmed: false,
        };
        self.state
            .plugin_resources
            .lock()
            .map_err(|_| "resource_store_unavailable".to_owned())?
            .file_imports
            .cancel(&request, Some(context))
            .map_err(error_code)
    }
}
