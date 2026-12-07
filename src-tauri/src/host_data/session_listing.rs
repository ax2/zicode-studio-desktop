//! Saved session listings and cached summaries.

use super::{
    metadata_modified_at_ms, parse_session_summary_with_metadata, same_dir, CachedSessionSummary,
    HostDataError, HostDataPlane, SessionSummary,
};
use std::path::{Path, PathBuf};

impl HostDataPlane {
    pub fn list_sessions(&self, workspace_id: &str) -> Result<Vec<SessionSummary>, HostDataError> {
        let workspace = self.workspace_root(workspace_id)?;
        let mut sessions = self.collect_sessions(Some(workspace.as_path()))?;
        for session in &mut sessions {
            session.workspace_id = workspace_id.to_owned();
            session.is_current_workspace = true;
        }
        sessions.sort_by_key(|session| std::cmp::Reverse(session.modified_at_ms));
        Ok(sessions)
    }

    /// List saved sessions across *all* projects, not just the current
    /// workspace, so the sidebar can group them by project. Sessions that
    /// belong to `workspace_id` are tagged `is_current_workspace = true` and
    /// carry the live workspace id so the UI can open them in-window; all other
    /// sessions carry an empty workspace id and are opened by project path.
    pub fn list_all_sessions(
        &self,
        workspace_id: &str,
    ) -> Result<Vec<SessionSummary>, HostDataError> {
        let current = self.workspace_root(workspace_id).ok();
        let mut sessions = self.collect_sessions(None)?;
        for session in &mut sessions {
            let project = PathBuf::from(&session.project_path);
            if current
                .as_ref()
                .is_some_and(|root| same_dir(root, &project))
            {
                session.workspace_id = workspace_id.to_owned();
                session.is_current_workspace = true;
            }
        }
        sessions.sort_by_key(|session| std::cmp::Reverse(session.modified_at_ms));
        Ok(sessions)
    }

    /// Walk the session store and parse every `.jsonl` session file. When
    /// `workspace_filter` is `Some`, only sessions whose project directory
    /// matches are returned.
    fn collect_sessions(
        &self,
        workspace_filter: Option<&Path>,
    ) -> Result<Vec<SessionSummary>, HostDataError> {
        let mut sessions = Vec::new();
        for path in self.session_files()? {
            let Ok(Some(summary)) = self.cached_session_summary(&path) else {
                continue;
            };
            if let Some(filter) = workspace_filter {
                if !same_dir(filter, Path::new(&summary.project_path)) {
                    continue;
                }
            }
            sessions.push(summary);
        }
        Ok(sessions)
    }

    pub(super) fn cached_session_summary(
        &self,
        path: &Path,
    ) -> Result<Option<SessionSummary>, HostDataError> {
        let metadata =
            std::fs::metadata(path).map_err(|error| HostDataError::Io(error.to_string()))?;
        let modified_at_ms = metadata_modified_at_ms(&metadata);
        let len = metadata.len();
        if let Some(cached) = self
            .session_summary_cache
            .read()
            .map_err(|_| HostDataError::Io("session summary cache poisoned".into()))?
            .get(path)
            .filter(|cached| cached.modified_at_ms == modified_at_ms && cached.len == len)
            .cloned()
        {
            return Ok(cached.summary);
        }

        let summary = parse_session_summary_with_metadata(path, modified_at_ms)?;
        self.session_summary_cache
            .write()
            .map_err(|_| HostDataError::Io("session summary cache poisoned".into()))?
            .insert(
                path.to_path_buf(),
                CachedSessionSummary {
                    modified_at_ms,
                    len,
                    summary: summary.clone(),
                },
            );
        Ok(summary)
    }
}
