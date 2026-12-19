use super::*;
use crate::notes_sync_task::{Request, Status};

impl HostServer {
    pub(crate) fn can_enable_notes_schedule(
        &self,
        workspace: &str,
        scene: &str,
        revision: &str,
    ) -> Result<bool, String> {
        ensure_notes_authorized(&self.state, scene, true)
            .map_err(|_| "notes_sync_permission_denied".to_owned())?;
        self.state
            .notes_sync_runs
            .completed_for(workspace, scene, revision)
    }

    pub(crate) async fn notes_sync_task(
        &self,
        request: Request,
        root: PathBuf,
        test_name: Option<String>,
        enabled: bool,
        on_local_change: impl FnOnce(&str) + Send + 'static,
    ) -> Result<Status, String> {
        let (workspace, _) = request.scope();
        if self.state.lifecycle.stopping() {
            return Err("notes_sync_task_unavailable".into());
        }
        let gate = self.state.workspace_write_gates.gate(workspace)?;
        if gate
            .lock()
            .map_err(|_| "notes_sync_workspace_unavailable")?
            .closed
        {
            return Err("notes_sync_workspace_unavailable".into());
        }
        let (workspace_id, scene_id, revision, generation) = match request {
            Request::Status { workspace_id, .. } => {
                return self.state.notes_sync_runs.status(&workspace_id);
            }
            Request::Cancel {
                workspace_id,
                run_id,
                ..
            } => return self.state.notes_sync_runs.cancel(&workspace_id, &run_id),
            Request::Tick {
                workspace_id,
                scene_id,
            } => {
                let status = self.state.notes_sync_runs.status(&workspace_id)?;
                if !enabled || !status.can_schedule() {
                    return Ok(status);
                }
                let scope = (
                    root.clone(),
                    test_name.clone(),
                    workspace_id.clone(),
                    scene_id.clone(),
                );
                let policy = self
                    .state
                    .lifecycle
                    .blocking(move || {
                        crate::notes_sync_settings::schedule::status(
                            &scope.0,
                            scope.1.as_deref(),
                            &scope.2,
                            &scope.3,
                        )
                    })
                    .await
                    .map_err(|_| "notes_sync_task_unavailable")??;
                let Some(policy) = policy
                    .filter(|p| p.mode == crate::notes_sync_settings::schedule::Mode::Enabled)
                else {
                    return Ok(status);
                };
                if !self.state.notes_sync_timers.due(
                    &policy.generation,
                    policy.interval_minutes,
                    std::time::Instant::now(),
                )? {
                    return Ok(status);
                }
                (
                    workspace_id,
                    scene_id,
                    policy.revision,
                    Some(policy.generation),
                )
            }
            Request::Start {
                workspace_id,
                scene_id,
                revision,
                confirmed,
            } => {
                ensure_notes_authorized(&self.state, &scene_id, true)
                    .map_err(|_| "notes_sync_permission_denied".to_owned())?;
                if !confirmed {
                    return Err("notes_sync_confirmation_required".into());
                }
                (workspace_id, scene_id, revision, None)
            }
        };
        ensure_notes_authorized(&self.state, &scene_id, true)
            .map_err(|_| "notes_sync_permission_denied".to_owned())?;
        let scheduled = generation.is_some();
        let review_context = crate::notes_sync_task::ReviewContext {
            scene: scene_id.clone(),
            revision: revision.clone(),
        };
        let repository = super::notes_sync_repository::resolve(
            &self.state,
            super::notes_sync_repository::Context {
                root,
                test_name,
                workspace: workspace_id.clone(),
                scene: scene_id.clone(),
                revision,
                enabled,
                generation,
            },
        )
        .await
        .map_err(|_| "notes_sync_task_unavailable")??;
        if scheduled {
            let status = self.state.notes_sync_runs.status(&workspace_id)?;
            if !status.can_schedule() {
                return Ok(status);
            }
        }
        self.launch_notes_sync_with_context(
            &workspace_id,
            &scene_id,
            repository,
            Some(review_context),
            on_local_change,
        )
    }

    #[cfg(test)]
    fn launch_notes_sync(
        &self,
        workspace: &str,
        scene: &str,
        repository: crate::notes_sync::repository::SyncRepository,
    ) -> Result<Status, String> {
        self.launch_notes_sync_with_context(workspace, scene, repository, None, |_| {})
    }

    pub(super) fn launch_notes_sync_with_context(
        &self,
        workspace_id: &str,
        scene: &str,
        repository: crate::notes_sync::repository::SyncRepository,
        context: Option<crate::notes_sync_task::ReviewContext>,
        on_local_change: impl FnOnce(&str) + Send + 'static,
    ) -> Result<Status, String> {
        ensure_notes_authorized(&self.state, scene, true)
            .map_err(|_| "notes_sync_permission_denied".to_owned())?;
        if self.state.lifecycle.stopping() {
            return Err("notes_sync_task_unavailable".into());
        }
        let gate = self.state.workspace_write_gates.gate(workspace_id)?;
        if gate
            .lock()
            .map_err(|_| "notes_sync_workspace_unavailable")?
            .closed
        {
            return Err("notes_sync_workspace_unavailable".into());
        }
        // A competing start cannot send requests before acquiring the run slot.
        let run = self.state.notes_sync_runs.begin(workspace_id)?;
        if let Some(context) = context {
            run.review_context(context);
        }
        let cancel = run.token();
        let storage = self.notes_vault()?;
        let lifecycle = self.state.lifecycle.clone();
        let shutdown = lifecycle.clone();
        let scope = workspace_id.to_owned();
        // Return this run's identity, even if it finishes and another window
        // starts a replacement before the caller receives its acceptance.
        let receipt = run.status()?;
        lifecycle.spawn(async move {
            let outcome = tokio::select! {
                biased;
                () = shutdown.cancelled() => Err(crate::notes_sync::SyncError::Cancelled),
                result = repository.synchronize_saved(&storage, &scope, &cancel) => result,
            };
            let local_changed = matches!(
                &outcome,
                Ok(crate::notes_sync::SyncOutcome::Synced {
                    local_changed: true,
                    ..
                })
            );
            run.finish(outcome);
            if local_changed {
                on_local_change(&scope);
            }
        });
        Ok(receipt)
    }
}

#[cfg(test)]
mod tests;
