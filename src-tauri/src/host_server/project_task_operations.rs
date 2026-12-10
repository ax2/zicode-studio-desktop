use super::{host_data_error, HostState};
use serde_json::Value;

pub(super) fn dispatch(
    state: &HostState,
    request_id: &str,
    operation: &str,
    frame: &Value,
) -> Result<Value, (&'static str, String)> {
    let workspace = frame
        .get("workspaceId")
        .and_then(Value::as_str)
        .ok_or(("invalid_workspace", "workspaceId is required".into()))?;
    let root = state
        .data
        .workspace_root_path(workspace)
        .map_err(host_data_error)?;
    let environment = if matches!(operation, "project_task_catalog" | "start_project_task") {
        state
            .project_environment
            .resolve(&root, workspace)
            .map_err(|message| ("project_environment_failed", message))?
    } else {
        Default::default()
    };
    crate::project_tasks::protocol::dispatch_environment(
        &state.project_tasks,
        &root,
        workspace,
        request_id,
        operation,
        frame,
        &environment,
    )
    .map_err(|message| ("project_task_failed", message))
}
