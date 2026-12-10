//! Prepare and finish under the broker lock; execute isolated code without it.
use super::*;
use crate::plugin_registry::PluginOrigin;
use std::io::Read;

const MAX_ACTIVE_WORKERS: usize = 64;
const MAX_ACTIVE_WORKERS_PER_PLUGIN: usize = 8;

fn worker_budget_exceeded(
    reservations: &HashMap<String, WorkerReservation>,
    plugin_id: &str,
) -> bool {
    reservations.len() >= MAX_ACTIVE_WORKERS
        || reservations
            .values()
            .filter(|entry| entry.plugin_id == plugin_id)
            .count()
            >= MAX_ACTIVE_WORKERS_PER_PLUGIN
}

pub(crate) enum Dispatch {
    Complete(Result<Value, CapabilityError>),
    Worker(Box<Invocation>),
    Watch(Box<Invocation>),
}

pub(crate) struct Invocation {
    request: CapabilityInvocation,
    capability: PluginCapabilityDescriptor,
    epoch: (uuid::Uuid, uuid::Uuid),
    input_hash: String,
    request_hash: String,
    key: Option<String>,
    reservation_key: String,
    _reservation: Arc<()>,
    started: Instant,
    target: InvocationTarget,
    launch: Option<worker_launch::WorkerLaunch>,
}

enum InvocationTarget {
    Worker {
        module_hash: String,
    },
    Watch {
        root: PathBuf,
        generation: uuid::Uuid,
        legacy_revision: (uuid::Uuid, uuid::Uuid),
    },
}

pub(super) fn is_detached_watch_operation(
    registry: &PluginRegistry,
    request: &CapabilityInvocation,
) -> bool {
    (request.plugin_id == watch_history_host::LEGACY_PLUGIN_ID
        && request.capability_id == "watch.check"
        && registry.plugin_origin(&request.plugin_id) == Some(PluginOrigin::BuiltIn))
        || watch_history_host::is_detached_package_operation(
            &request.plugin_id,
            &request.capability_id,
        )
}

impl Invocation {
    pub(crate) fn execute(&mut self, cancelled: &AtomicBool) -> Result<Value, CapabilityError> {
        self.launch
            .take()
            .expect("Worker job executes once")
            .run(Some(cancelled))
    }

    pub(crate) fn watch_scope(
        &self,
    ) -> (
        &CapabilityInvocation,
        &std::path::Path,
        uuid::Uuid,
        (uuid::Uuid, uuid::Uuid),
    ) {
        let InvocationTarget::Watch {
            root,
            generation,
            legacy_revision,
        } = &self.target
        else {
            unreachable!("Only Watch jobs have a workspace scope");
        };
        (&self.request, root, *generation, *legacy_revision)
    }

    pub(crate) fn recheck_watch_package(
        &self,
        registry: &PluginRegistry,
    ) -> Result<(), CapabilityError> {
        if watch_history_host::is_detached_package_operation(
            &self.request.plugin_id,
            &self.request.capability_id,
        ) {
            watch_history_host::authorize_package_operation(
                registry,
                &self.request.scene_id,
                &self.request.capability_id,
            )?;
            if registry.execution_revision(&self.request.scene_id, &self.request.plugin_id)
                != self.epoch
            {
                return Err(CapabilityError::new(
                    "capability_changed",
                    "Web Watch package permissions changed during the check",
                ));
            }
        }
        Ok(())
    }

    fn authority(&self) -> cache_authority::Authority {
        match &self.target {
            InvocationTarget::Worker { module_hash } => cache_authority::Authority::new(
                self.epoch,
                &self.capability,
                Some(module_hash.clone()),
            ),
            InvocationTarget::Watch {
                root, generation, ..
            } => cache_authority::Authority::new(self.epoch, &self.capability, None)
                .with_workspace_scope(root.clone(), *generation),
        }
    }
}

impl CapabilityBroker {
    pub(crate) fn prepare_worker_invocation(
        &mut self,
        registry: &PluginRegistry,
        request: CapabilityInvocation,
        cancelled: &AtomicBool,
        watch_generation: Option<uuid::Uuid>,
    ) -> Dispatch {
        // Web Watch releases the locks while it reads the public page.
        let watch = is_detached_watch_operation(registry, &request);
        if watch && watch_generation.is_none() {
            return Dispatch::Complete(Err(CapabilityError::new(
                "workspace_unavailable",
                "Web Watch requires an open workspace scope",
            )));
        }
        let watch_generation = watch_generation.filter(|_| watch);
        let external = registry
            .plugin_origin(&request.plugin_id)
            .is_some_and(|origin| origin != PluginOrigin::BuiltIn);
        let key = request
            .idempotency_scope
            .as_ref()
            .zip(request.tool_call_id.as_ref())
            .map(|pair| serde_json::to_string(&pair).expect("String tuple is serializable"));
        self.worker_reservations
            .retain(|_, entry| entry.lease.strong_count() > 0);
        if (!external && !watch)
            || habits_host::handles_host_operation(&request.plugin_id, &request.capability_id)
            || watch_history_host::handles_host_operation(
                &request.plugin_id,
                &request.capability_id,
            )
            || key.as_ref().is_some_and(|key| {
                self.idempotency.contains_key(key)
                    || (!watch && self.worker_reservations.contains_key(key))
            })
        {
            return Dispatch::Complete(self.invoke_cancellable(
                registry,
                request,
                Some(cancelled),
                watch_generation,
            ));
        }
        let started = Instant::now();
        let input = match serde_json::to_vec(&request.input) {
            Ok(input) => input,
            Err(_) => {
                return Dispatch::Complete(Err(CapabilityError::new(
                    "invalid_parameters",
                    "Capability input is not serializable",
                )))
            }
        };
        let input_hash = hex_sha256(&input);
        let request_hash = hex_sha256(
            &serde_json::to_vec(&json!([
                request.caller,
                request.scene_id,
                request.workspace_id,
                request.plugin_id,
                request.capability_id,
                input_hash,
            ]))
            .expect("String tuple is serializable"),
        );
        let prepared = (|| {
            if cancelled.load(Ordering::Acquire) {
                return Err(CapabilityError::new(
                    "worker_cancelled",
                    "Plugin call cancelled before execution",
                ));
            }
            if input.len() > MAX_CAPABILITY_INPUT_BYTES {
                return Err(CapabilityError::new(
                    "payload_too_large",
                    "Capability input is too large",
                ));
            }
            if watch
                && key
                    .as_ref()
                    .is_some_and(|key| self.worker_reservations.contains_key(key))
            {
                return Err(CapabilityError::new(
                    "plugin_call_in_progress",
                    "This invocation is already running",
                ));
            }
            if worker_budget_exceeded(&self.worker_reservations, &request.plugin_id) {
                return Err(CapabilityError::new(
                    "plugin_call_budget_exceeded",
                    "Too many active plugin Workers",
                ));
            }
            let capability = Self::current_capability(registry, &request)?;
            validate_value(&capability.input_schema, &request.input, "$")?;
            let (target, launch) = if let Some(generation) = watch_generation {
                if watch_history_host::is_detached_package_operation(
                    &request.plugin_id,
                    &request.capability_id,
                ) {
                    watch_history_host::authorize_package_operation(
                        registry,
                        &request.scene_id,
                        &request.capability_id,
                    )?;
                }
                (
                    InvocationTarget::Watch {
                        root: self.workspace_root(&request.workspace_id)?,
                        generation,
                        legacy_revision: registry.execution_revision(
                            &request.scene_id,
                            watch_history_host::LEGACY_PLUGIN_ID,
                        ),
                    },
                    None,
                )
            } else {
                let target = InvocationTarget::Worker {
                    module_hash: module_hash(registry, &request)?,
                };
                let launch = worker_launch::WorkerLaunch::prepare(
                    self,
                    registry,
                    &request.scene_id,
                    &request.plugin_id,
                    json!({"capabilityId":request.capability_id}),
                    request.input.clone(),
                )?;
                (target, Some(launch))
            };
            Ok((capability, target, launch))
        })();
        match prepared {
            Ok((capability, target, launch)) => {
                let reservation = Arc::new(());
                let reservation_key = key
                    .clone()
                    .unwrap_or_else(|| format!("unkeyed:{}", uuid::Uuid::new_v4()));
                self.worker_reservations.insert(
                    reservation_key.clone(),
                    WorkerReservation {
                        plugin_id: request.plugin_id.clone(),
                        lease: Arc::downgrade(&reservation),
                    },
                );
                let epoch = registry.execution_revision(&request.scene_id, &request.plugin_id);
                let job = Box::new(Invocation {
                    request,
                    capability,
                    epoch,
                    input_hash,
                    request_hash,
                    key,
                    reservation_key,
                    _reservation: reservation,
                    started,
                    target,
                    launch,
                });
                if watch {
                    Dispatch::Watch(job)
                } else {
                    Dispatch::Worker(job)
                }
            }
            Err(error) => {
                self.audit_detached(&request, &input_hash, started, Some(error.code));
                Dispatch::Complete(Err(error))
            }
        }
    }

    pub(crate) fn finish_worker_invocation(
        &mut self,
        registry: &PluginRegistry,
        job: Invocation,
        outcome: Result<Value, CapabilityError>,
        cancelled: &AtomicBool,
    ) -> Result<Value, CapabilityError> {
        match outcome {
            Ok(result) => self.finish_detached(registry, job, cancelled, || Ok(result)),
            Err(error) => {
                self.fail_detached(&job, error.code);
                Err(error)
            }
        }
    }

    pub(crate) fn finish_watch_invocation(
        &mut self,
        registry: &PluginRegistry,
        job: Invocation,
        cancelled: &AtomicBool,
        persist: impl FnOnce() -> Result<Value, CapabilityError>,
    ) -> Result<Value, CapabilityError> {
        self.finish_detached(registry, job, cancelled, persist)
    }

    pub(crate) fn fail_detached(&mut self, job: &Invocation, error_code: &str) {
        self.worker_reservations.remove(&job.reservation_key);
        self.audit_detached(&job.request, &job.input_hash, job.started, Some(error_code));
    }

    fn finish_detached(
        &mut self,
        registry: &PluginRegistry,
        job: Invocation,
        cancelled: &AtomicBool,
        complete: impl FnOnce() -> Result<Value, CapabilityError>,
    ) -> Result<Value, CapabilityError> {
        self.worker_reservations.remove(&job.reservation_key);
        let outcome = (|| {
            if cancelled.load(Ordering::Acquire) {
                return Err(CapabilityError::new(
                    "worker_cancelled",
                    "Plugin call was cancelled",
                ));
            }
            let current = Self::current_capability(registry, &job.request)?;
            if registry.execution_revision(&job.request.scene_id, &job.request.plugin_id)
                != job.epoch
                || serde_json::to_value(&current).ok() != serde_json::to_value(&job.capability).ok()
                || match &job.target {
                    InvocationTarget::Worker {
                        module_hash: expected,
                    } => module_hash(registry, &job.request)? != *expected,
                    InvocationTarget::Watch { .. } => false,
                }
            {
                return Err(CapabilityError::new(
                    "capability_changed",
                    "Plugin changed during execution; reload its tools",
                ));
            }
            let result = complete()?;
            let bytes = serde_json::to_vec(&result).map_err(|_| {
                CapabilityError::new(
                    "serialization_failed",
                    "Capability result is not serializable",
                )
            })?;
            if bytes.len() > MAX_CAPABILITY_OUTPUT_BYTES {
                return Err(CapabilityError::new(
                    "result_too_large",
                    "Capability output exceeds 1 MiB",
                ));
            }
            output_contract::validate_result(&current, &result)?;
            Ok(result)
        })();
        if let (Ok(result), Some(key)) = (&outcome, &job.key) {
            self.insert_idempotency(
                key.clone(),
                CachedInvocation {
                    request_hash: job.request_hash.clone(),
                    authority: job.authority(),
                    result: result.clone(),
                },
            );
        }
        self.audit_detached(
            &job.request,
            &job.input_hash,
            job.started,
            outcome.as_ref().err().map(|error| error.code),
        );
        outcome
    }

    fn audit_detached(
        &self,
        request: &CapabilityInvocation,
        input_hash: &str,
        started: Instant,
        error_code: Option<&str>,
    ) {
        self.write_audit(AuditRecord {
            timestamp_ms: now_millis(),
            caller: &request.caller,
            scene_id: &request.scene_id,
            plugin_id: &request.plugin_id,
            capability_id: &request.capability_id,
            tool_call_id: request.tool_call_id.as_deref(),
            input_hash,
            duration_ms: started.elapsed().as_millis(),
            ok: error_code.is_none(),
            error_code,
        });
    }
}

pub(super) fn module_hash(
    registry: &PluginRegistry,
    request: &CapabilityInvocation,
) -> Result<String, CapabilityError> {
    let (path, _) = registry
        .plugin_runtime_entry(&request.scene_id, &request.plugin_id)
        .map_err(|error| CapabilityError::new("plugin_not_active", error))?;
    let file = fs::File::open(path)
        .map_err(|_| CapabilityError::new("plugin_not_active", "Cannot read Worker module"))?;
    let mut bytes = Vec::new();
    file.take(2 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| CapabilityError::new("plugin_not_active", "Cannot read Worker module"))?;
    if bytes.len() > 2 * 1024 * 1024 {
        return Err(CapabilityError::new(
            "plugin_not_active",
            "Worker module exceeds 2 MiB",
        ));
    }
    Ok(hex_sha256(&bytes))
}

#[cfg(test)]
#[path = "plugin_detached_worker_tests.rs"]
mod tests;
