//! Registered workspace roots and safe resolution of existing entries.

use super::{git_status, HostDataError, HostDataPlane, WorkspaceInfo};
use std::path::{Component, Path, PathBuf};

impl HostDataPlane {
    /// Register (or update) a workspace root at runtime. Used when the user
    /// opens a new folder as a workspace after startup.
    pub fn register_workspace(
        &self,
        workspace_id: &str,
        root: PathBuf,
    ) -> Result<(), HostDataError> {
        let root = root
            .canonicalize()
            .map_err(|error| HostDataError::Io(error.to_string()))?;
        self.workspace_roots
            .write()
            .map_err(|_| HostDataError::Io("workspace registry poisoned".into()))?
            .insert(workspace_id.to_string(), root);
        Ok(())
    }

    /// Drop a workspace from the in-memory registry after its app data has
    /// been relocated to the recycle bin.
    pub fn unregister_workspace(&self, workspace_id: &str) -> Result<(), HostDataError> {
        self.workspace_roots
            .write()
            .map_err(|_| HostDataError::Io("workspace registry poisoned".into()))?
            .remove(workspace_id);
        Ok(())
    }

    pub(super) fn workspace_root(&self, workspace_id: &str) -> Result<PathBuf, HostDataError> {
        self.workspace_roots
            .read()
            .map_err(|_| HostDataError::Io("workspace registry poisoned".into()))?
            .get(workspace_id)
            .cloned()
            .ok_or(HostDataError::UnknownWorkspace)
    }

    /// Return the registered filesystem root (working directory) for a
    /// workspace, so a runtime can be lazily resumed with the correct cwd.
    pub fn workspace_root_path(&self, workspace_id: &str) -> Result<PathBuf, HostDataError> {
        self.workspace_root(workspace_id)
    }

    /// Resolve an existing entry inside a registered workspace for a desktop action.
    pub fn workspace_entry_path(
        &self,
        workspace_id: &str,
        relative_path: &str,
    ) -> Result<PathBuf, HostDataError> {
        safe_join(&self.workspace_root(workspace_id)?, relative_path)
    }

    /// Return the workspace path and its current git branch (if any).
    pub async fn workspace_info(&self, workspace_id: &str) -> Result<WorkspaceInfo, HostDataError> {
        let root = self.workspace_root(workspace_id)?;
        let path = root.to_string_lossy().into_owned();
        let git_branch =
            git_status::run_git(&root, &["symbolic-ref", "--quiet", "--short", "HEAD"])
                .await
                .ok()
                .filter(|(success, _, _)| *success)
                .and_then(|(_, stdout, _)| String::from_utf8(stdout).ok())
                .map(|s| s.trim().to_owned())
                .filter(|s| !s.is_empty() && s != "HEAD");
        Ok(WorkspaceInfo { path, git_branch })
    }
}

pub(super) fn safe_join(root: &Path, relative_path: &str) -> Result<PathBuf, HostDataError> {
    let relative = Path::new(relative_path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_) | Component::CurDir))
    {
        return Err(HostDataError::InvalidRelativePath);
    }
    let joined = root.join(relative);
    let canonical = joined
        .canonicalize()
        .map_err(|error| HostDataError::Io(error.to_string()))?;
    if !canonical.starts_with(root) {
        return Err(HostDataError::OutsideWorkspace);
    }
    Ok(canonical)
}
