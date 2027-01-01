import { createHash } from "node:crypto";
import { join } from "node:path";
import { ModuleModelStore, requestFailure, type StudioApp } from "./module-model-routing";
import { openAIImageIds, sharedModelFilter } from "./picot-config";

const provider = "openai-studio";
const endpoint = "https://api.openai.com/v1/images/generations";
const failed = (error: string) => ({ ok: false as const, error });
const changed = "module_model_config_changed";

export function imageRoute(root: string, app: StudioApp) {
  const store = new ModuleModelStore(join(root, "module-images-" + app + ".json"), app);
  const { document, revision } = store.read();
  const selection = document[app] ?? null;
  const visible = sharedModelFilter();
  const models = openAIImageIds().filter(id => visible(provider, id)).map(modelId => ({
    provider, modelId, name: modelId, supportsImages: false,
    fingerprint: createHash("sha256").update(JSON.stringify([endpoint, provider, modelId])).digest("hex"),
  }));
  const effective = models.find(m => selection?.provider === provider && selection.modelId === m.modelId) ?? null;
  return { selection, revision, models, effective };
}

export async function imageOperation(root: string, app: StudioApp, op: string, params: Record<string, unknown>,
  getKey: () => Promise<string | undefined>, selectedId?:string) {
  const read = () => {
    const route = imageRoute(root,app);
    if (selectedId) route.effective = route.models.find(m=>m.modelId===selectedId) ?? null;
    return route;
  };
  const state = read();
  if (op === "list_studio_models") return { ok: true as const, data: state };
  if (params.expectedRevision !== state.revision) return failed(changed);
  if (op === "save_studio_model") {
    const requested = params.selection as { provider?: string; modelId?: string } | null;
    const selected = state.models.find(m => requested?.provider === provider && requested.modelId === m.modelId);
    if (requested !== null && !selected) return failed("module_model_selection_unavailable");
    new ModuleModelStore(join(root, "module-images-" + app + ".json"), app)
      .save(state.revision, selected ? { provider, modelId: selected.modelId } : null);
    return { ok: true as const, data: imageRoute(root, app) };
  }
  if (op !== "studio_model_request" || params.confirmed !== true) return failed("module_model_confirmation_required");
  const model = state.effective;
  if (!model || params.expectedModelFingerprint !== model.fingerprint) return failed(changed);
  const prompt = params.prompt;
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 4000 || prompt.includes("\0")) return failed("module_model_prompt_invalid");
  const key = await getKey();
  if (!key) return failed("studio_models_vault_unavailable");
  const signal = AbortSignal.timeout(115000);
  const invalid = "module_model_response_invalid";
  try {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ model: model.modelId, prompt, size: "1536x1024", quality: "low", n: 1, output_format: "png" }),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      return failed(requestFailure("", endpoint, response.status));
    }
    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 7 * 1024 * 1024) { await reader.cancel(); return failed(invalid); }
      chunks.push(Buffer.from(part.value));
    }
    const data = JSON.parse(Buffer.concat(chunks).toString("utf8")).data;
    const b64 = Array.isArray(data) && data.length === 1 && data[0]?.b64_json;
    if (typeof b64 !== "string" || !b64.startsWith("iVBORw0KGgo") || Buffer.from(b64, "base64").toString("base64") !== b64) return failed(invalid);
    const latest = read();
    if (latest.revision !== state.revision || latest.effective?.fingerprint !== model.fingerprint) return failed(changed);
    return { ok: true as const, data: { text: "data:image/png;base64," + b64, model, inherited: false } };
  } catch (e) {
    return failed(signal.aborted ? "module_model_request_timeout" : e instanceof SyntaxError ? invalid : requestFailure(e, endpoint));
  }
}
