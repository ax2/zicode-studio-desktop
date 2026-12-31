import { randomId } from "../utils/random-id.js";

const reference = model => model == null ? null : { provider: model.provider, modelId: model.modelId };
const describeModel = model => model == null ? null : {
  ...reference(model), name: model.name, ...(model.alias && { alias:model.alias }),
  ...(model.kind && { kind:model.kind, primary:model.primary === true }), supportsImages: model.supportsImages, fingerprint: model.fingerprint,
};

// An app only gets its own model choice and public metadata. Never hand
// Settings' credential management or general configuration calls to an app.
export function createAppModels(module, { gateway, getTarget, openSettings, isActive }, purpose) {
  if (!gateway.standaloneModels) return undefined;
  const scope = target => JSON.stringify([target?.sceneId || "programming", target?.workspaceId, target?.instanceId]);
  let snapshot;
  const fail = code => { throw new Error(code); };
  async function call(op, params = {}, target = getTarget()) {
    const result = await gateway.call(op, { ...params, module, ...(purpose && { purpose }) }, { target });
    if (scope(target) !== scope(getTarget())) fail("module_model_config_changed");
    if (!result?.ok) fail(result?.error || "module_model_unavailable");
    return result.data;
  }
  const read = async (op, params) => {
    const target = getTarget();
    const data = await call(op, params, target);
    snapshot = { scope: scope(target), revision: data.revision, fingerprint: data.effective?.fingerprint };
    return {
      revision: data.revision, models: data.models.map(describeModel),
      selection: reference(data.selection), effective: describeModel(data.effective),
    };
  };
  const current = revision => {
    if (!snapshot || snapshot.scope !== scope(getTarget()) || snapshot.revision !== revision) {
      fail("module_model_config_changed");
    }
  };
  return Object.freeze({
    openSettings,
    ...((module === "blog" || module === "visual-assets") && !purpose && {
      imageV1: createAppModels(module, { gateway, getTarget, openSettings, isActive }, "image"),
    }),
    load: () => read("list_studio_models"),
    async select(selection, revision) {
      current(revision);
      return read("save_studio_model", { selection: reference(selection), expectedRevision: revision });
    },
    async request({ prompt, confirmed, revision, fingerprint, signal }) {
      if (confirmed !== true || !isActive()) fail("module_model_confirmation_required");
      current(revision);
      if (!fingerprint || fingerprint !== snapshot.fingerprint) fail("module_model_config_changed");
      if (signal?.aborted) fail("module_model_request_cancelled");
      const target = getTarget();
      const requestId = randomId();
      const cancel = () => void call("cancel_studio_model_request", { requestId }, target).catch(() => {});
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const result = await call("studio_model_request", {
          requestId, prompt, confirmed, expectedRevision: revision, expectedModelFingerprint: fingerprint,
        }, target);
        if (signal?.aborted || !isActive()) fail("module_model_request_cancelled");
        current(revision);
        return {
          text: result.text, model: describeModel(result.model), inherited: result.inherited,
          usage: Object.fromEntries(["input", "output", "totalTokens"].filter(key =>
            Number.isSafeInteger(result.usage?.[key])).map(key => [key, result.usage[key]])),
        };
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
  });
}

export function createBrowserModelAdapter(gateway, openModelSettings) {
  const operations = new Set(["get_module_models", "save_module_model", "browser_model_request", "cancel_browser_model_request"]);
  return Object.freeze({
    standaloneModels: gateway.standaloneModels, openModelSettings,
    call(op, params, options) {
      if (!operations.has(op)) return Promise.reject(new Error("module_model_operation_invalid"));
      return gateway.call(op, params, options);
    },
  });
}
