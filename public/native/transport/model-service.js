// Shared with the native allowlist. All other commands stay on their original
// transport. A failed desktop call must never fall back to a conversation.
export const modelOperations = new Set([
  "read_studio_settings",
  "list_model_catalog",
  "set_model_visibility",
  "check_model_health",
  "set_api_key",
  "remove_api_key",
  "list_provider_channels",
  "test_provider_channel",
  "sync_qveris_models",
  "configure_provider_preset",
  "discover_provider_models",
  "save_provider_channel",
  "set_provider_channel_enabled",
  "remove_provider_channel",
  "read_agent_config",
  "write_agent_config",
  "read_models_config",
  "write_models_config",
  "get_module_models",
  "save_module_model",
  "browser_model_request",
  "cancel_browser_model_request",
  "studio_model_request",
  "cancel_studio_model_request",
  "list_studio_models",
  "save_studio_model",
]);

const reads = new Set(["list_model_catalog", "list_provider_channels", "read_agent_config", "read_models_config"]);

export function createDesktopModelService(invoke) {
  const batches = new Map();
  const sessionKeys = new Map();
  return async (op, params = {}, sceneId) => {
    const send = (operation, args) => invoke("desktop_model_config", { op: operation, params: args, sceneId });
    if (!reads.has(op) && !(op === "list_studio_models" && params.module === "studio")) {
      const app = op === "browser_model_request" ? "browser" : params.module;
      const keyId = (kind, fingerprint) => JSON.stringify([sceneId, app, kind, fingerprint]);
      const change = op === "save_studio_model" && params.preferences;
      let args = params;
      if (change) {
        const { key: _secret, ...preferences } = change;
        args = { ...params, preferences };
      } else if (op === "studio_model_request" || op === "browser_model_request") {
        const key = sessionKeys.get(keyId(params.purpose === "image" ? "image" : "text",params.expectedModelFingerprint));
        if (key) args = { ...params, sessionKey:key };
      }
      const result = await send(op, args);
      if (result?.ok && change) {
        for (const id of sessionKeys.keys()) {
          const [scope, module, kind] = JSON.parse(id);
          if(scope === (sceneId ?? null) && module === app && kind === change.kind) sessionKeys.delete(id);
        }
        const model = result.data?.resolved?.[change.kind];
        if (change.key && change.choice?.mode === "local" && model?.provider === "app-local") {
          sessionKeys.set(keyId(change.kind,model.fingerprint),change.key);
        }
      }
      if (result?.ok && /^(set_|remove_|save_|write_|configure_|sync_)/.test(op) && typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("zicode:model-settings-changed", { detail: { sceneId } }));
      }
      return result;
    }
    // Only group synchronous reads of the same scene. There is no persistent
    // cache across edits, scene changes, other windows or credential rotation.
    let batch = batches.get(sceneId);
    if (!batch) {
      batch = { names: new Set() };
      batches.set(sceneId, batch);
      batch.result = Promise.resolve().then(() => {
        batches.delete(sceneId);
        return batch.names.size > 1 ? send("read_studio_settings", {}) : send(op, params);
      });
    }
    batch.names.add(op);
    const result = await batch.result;
    return batch.names.size > 1 && result?.ok ? result.data[op] : result;
  };
}
