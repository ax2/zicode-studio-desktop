//! Cache hits retain the original authority and never turn into implicit retries.
use super::*;

#[derive(Clone, PartialEq)]
pub(super) struct Authority {
    revision: (uuid::Uuid, uuid::Uuid),
    capability: String,
    module_hash: Option<String>,
    workspace: Option<(PathBuf, uuid::Uuid)>,
}

impl Authority {
    pub(super) fn new(
        revision: (uuid::Uuid, uuid::Uuid),
        capability: &PluginCapabilityDescriptor,
        module_hash: Option<String>,
    ) -> Self {
        Self {
            revision,
            capability: hex_sha256(
                &serde_json::to_vec(capability).expect("Capability is serializable"),
            ),
            module_hash,
            workspace: None,
        }
    }

    pub(super) fn with_workspace_scope(mut self, root: PathBuf, generation: uuid::Uuid) -> Self {
        self.workspace = Some((root, generation));
        self
    }

    fn current(
        broker: &CapabilityBroker,
        registry: &PluginRegistry,
        request: &CapabilityInvocation,
        capability: &PluginCapabilityDescriptor,
        watch_generation: Option<uuid::Uuid>,
    ) -> Result<Self, CapabilityError> {
        let external = registry
            .plugin_origin(&request.plugin_id)
            .is_some_and(|origin| origin != crate::plugin_registry::PluginOrigin::BuiltIn);
        let authority = Self::new(
            registry.execution_revision(&request.scene_id, &request.plugin_id),
            capability,
            if external {
                Some(detached_worker::module_hash(registry, request)?)
            } else {
                None
            },
        );
        Ok(
            if detached_worker::is_detached_watch_operation(registry, request) {
                let generation = watch_generation.ok_or_else(|| {
                    CapabilityError::new(
                        "workspace_unavailable",
                        "Web Watch requires an open workspace scope",
                    )
                })?;
                authority
                    .with_workspace_scope(broker.workspace_root(&request.workspace_id)?, generation)
            } else {
                authority
            },
        )
    }
}

impl CapabilityBroker {
    pub(super) fn invoke_cached(
        &mut self,
        registry: &PluginRegistry,
        request: &CapabilityInvocation,
        key: &str,
        request_hash: &str,
        cancelled: Option<&AtomicBool>,
        watch_generation: Option<uuid::Uuid>,
    ) -> Result<Value, CapabilityError> {
        let capability = Self::current_capability(registry, request)?;
        if let Some(cached) = self.idempotency.get(key) {
            if cached.request_hash != request_hash {
                return Err(CapabilityError::new(
                    "idempotency_conflict",
                    "toolCallId was already used for a different invocation",
                ));
            }
            validate_value(&capability.input_schema, &request.input, "$")?;
            let authority =
                Authority::current(self, registry, request, &capability, watch_generation)?;
            if authority != cached.authority {
                return Err(CapabilityError::new("idempotency_authority_changed", "Previous call cannot be replayed after plugin or permission changes; review its effect before a new call"));
            }
            output_contract::validate_result(&capability, &cached.result)?;
            return Ok(cached.result.clone());
        }
        let authority = Authority::current(self, registry, request, &capability, watch_generation)?;
        let result = self.invoke_uncached(registry, request, cancelled)?;
        let current = Self::current_capability(registry, request)?;
        if Authority::current(self, registry, request, &current, watch_generation)? != authority {
            return Err(CapabilityError::new(
                "capability_changed",
                "Plugin changed during execution; review its effect before a new call",
            ));
        }
        self.insert_idempotency(
            key.to_string(),
            CachedInvocation {
                request_hash: request_hash.to_string(),
                authority,
                result: result.clone(),
            },
        );
        Ok(result)
    }
}
