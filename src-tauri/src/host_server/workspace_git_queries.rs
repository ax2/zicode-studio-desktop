//! Read Git information for registered workspaces through Host data requests.
use super::{host_data_error, HostState};
use serde_json::{json, Value};

pub(super) async fn diff(
    state: &HostState,
    request_id: &str,
    frame: &Value,
) -> Result<Value, (&'static str, String)> {
    let workspace_id = frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
    let mode = frame
        .get("mode")
        .and_then(Value::as_str)
        .ok_or(("git_invalid_diff_mode", "Git diff mode is required".into()))?;
    let root = state
        .data
        .workspace_root_path(workspace_id)
        .map_err(host_data_error)?;
    let diff = crate::host_data::git_diff::inspect(&root, mode)
        .await
        .map_err(|message| ("git_diff_failed", message))?;
    Ok(json!({
        "type": "data_response", "requestId": request_id,
        "operation": "workspace_git_diff", "diff": diff,
    }))
}

pub(super) async fn history(
    state: &HostState,
    request_id: &str,
    frame: &Value,
) -> Result<Value, (&'static str, String)> {
    let workspace_id = frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
    let root = state
        .data
        .workspace_root_path(workspace_id)
        .map_err(host_data_error)?;
    let cursor = frame
        .get("cursor")
        .filter(|value| !value.is_null())
        .map(|value| {
            serde_json::from_value::<crate::host_data::git_history::HistoryCursor>(value.clone())
        })
        .transpose()
        .map_err(|_| {
            (
                "git_history_invalid_cursor",
                "Invalid history cursor".into(),
            )
        })?;
    let history = crate::host_data::git_history::inspect(&root, cursor)
        .await
        .map_err(|message| ("git_history_failed", message))?;
    Ok(json!({
        "type": "data_response", "requestId": request_id,
        "operation": "workspace_git_history", "history": history,
    }))
}

pub(super) async fn commit_diff(
    state: &HostState,
    request_id: &str,
    frame: &Value,
) -> Result<Value, (&'static str, String)> {
    let workspace_id = frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
    let oid = frame
        .get("oid")
        .and_then(Value::as_str)
        .ok_or(("git_invalid_commit", "Commit ID is required".into()))?;
    let root = state
        .data
        .workspace_root_path(workspace_id)
        .map_err(host_data_error)?;
    let diff = crate::host_data::commit_diff::inspect(&root, oid)
        .await
        .map_err(|message| ("git_commit_diff_failed", message))?;
    Ok(json!({
        "type": "data_response", "requestId": request_id,
        "operation": "workspace_commit_diff", "diff": diff,
    }))
}

pub(super) async fn status(
    state: &HostState,
    request_id: &str,
    frame: &Value,
) -> Result<Value, (&'static str, String)> {
    let workspace_id = frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
    let root = state
        .data
        .workspace_root_path(workspace_id)
        .map_err(host_data_error)?;
    let status = crate::host_data::git_status::inspect(&root)
        .await
        .map_err(|message| ("git_status_failed", message))?;
    Ok(json!({
        "type": "data_response", "requestId": request_id,
        "operation": "workspace_git_status", "status": status,
    }))
}
