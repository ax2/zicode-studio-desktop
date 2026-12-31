// One private stdin/stdout request from the desktop. No AgentSession, command
// prompts, workspace loading, extension discovery, shell tools or chat history.
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { imageRoute, imageOperation } from "./studio-images";
import { join } from "node:path";
import operations from "../contracts/studio-model-operations.json";
import { providerKeyReference } from "./model-channels";
import {
  ModuleModelStore, moduleModelErrorCode, moduleModelOperation, studioApps, type StudioApp,
} from "./module-model-routing";
import { handlePicotConfig, sharedModelFilter, type PicotConfigResult } from "./picot-config";

type Request = { op: string; params: Record<string, unknown>; credentials: [string, string][] };
const unavailable = { ok: false, error: "studio_models_unavailable" } as const;

async function run({ op, params, credentials }: Request): Promise<PicotConfigResult> {
  const root = process.env.PI_CODING_AGENT_DIR;
  if (!root || process.env.PI_DESKTOP_MODEL_SERVICE !== "1" || !operations.includes(op)) return unavailable;
  if (op === "read_agent_config" || op === "read_models_config" || op === "write_agent_config") {
    return handlePicotConfig(op, params, {});
  }

  // Custom providers use environment references. Built-ins consult the Pi
  // credential store. Both are populated from the same profile and scene.
  const secrets = new InMemoryCredentialStore();
  for (const [provider, key] of credentials) {
    process.env[providerKeyReference(provider).slice(1)] = key;
    await secrets.modify(provider, async () => ({ type: "api_key", key }));
  }
  const runtime = await ModelRuntime.create({
    credentials: secrets, modelsPath: join(root, "models.json"), allowModelNetwork: false,
  });
  const modelRegistry = new ModelRegistry(runtime);
  if (op === "read_studio_settings") {
    // Load a complete settings panel from one in-memory registry. Return
    // independent results so malformed models.json can still be repaired.
    const results: Record<string, PicotConfigResult> = {};
    for (const name of ["list_model_catalog", "list_provider_channels", "read_agent_config", "read_models_config"]) {
      results[name] = await handlePicotConfig(name, {}, { modelRegistry });
    }
    results.list_studio_models = await routing("list_studio_models", { module: "studio" }, modelRegistry, root)
      .catch(() => unavailable);
    return { ok: true, data: results };
  }
  return routing(op, params, modelRegistry, root);
}

async function routing(op: string, params: Record<string, unknown>, modelRegistry: ModelRegistry, root: string): Promise<PicotConfigResult> {
  const studio = op === "list_studio_models" || op === "save_studio_model" || op === "studio_model_request";
  const browser = op === "get_module_models" || op === "save_module_model" || op === "browser_model_request";
  if (!studio && !browser) return handlePicotConfig(op, params, { modelRegistry });

  const module = browser ? "browser" : params.module;
  const app = studioApps.find(id => id === module);
  if (!app && !(module === "studio" && op !== "studio_model_request")) return unavailable;
  if (params.purpose === "image") {
    if (!studio || app !== "blog") return unavailable;
    return imageOperation(root, app, op, params, () => modelRegistry.getApiKeyForProvider("openai-studio"));
  }
  const settings = SettingsManager.create(root, root);
  if (settings.drainErrors().length) return { ok: false, error: "module_model_config_invalid" };
  const visible = sharedModelFilter();
  const enabled = (provider: string, id: string, refresh = false) =>
    (refresh ? sharedModelFilter() : visible)(provider, id);
  const available = modelRegistry.getAvailable().filter(model => visible(model.provider, model.id));
  const current = () => available.find(model =>
    model.provider === settings.getDefaultProvider() && model.id === settings.getDefaultModel());
  const defaults = () => [settings.getDefaultProvider(), settings.getDefaultModel()];
  const storeFor = (id: StudioApp) => new ModuleModelStore(
    join(root, id === "browser" ? "module-models.json" : `module-models-${id}.json`), id,
  );
  try {
    if (op === "save_studio_model" && module === "studio") {
      const selected = params.selection as { provider?: unknown; modelId?: unknown } | undefined;
      if (params.expectedRevision !== JSON.stringify(defaults())) return { ok: false, error: "module_model_config_changed" };
      const model = available.find(item => item.provider === selected?.provider && item.id === selected?.modelId);
      if (!model) return { ok: false, error: "module_model_selection_unavailable" };
      settings.setDefaultModelAndProvider(model.provider, model.id);
      await settings.flush();
      if (settings.drainErrors().length) return { ok: false, error: "module_model_config_unavailable" };
    }
    const operation = op === "studio_model_request" ? "browser_model_request"
      : op === "save_studio_model" && app ? "save_module_model"
      : studio ? "get_module_models" : op;
    const data = await moduleModelOperation(
      operation, params, { modelRegistry, model: current() }, storeFor(app ?? "browser"), enabled,
    ) as Record<string, unknown>;
    if (!studio || op === "studio_model_request") return { ok: true, data };
    if (app) return { ok: true, data: {
      models: data.models, revision: data.revision, selection: data[app],
      effective: app === "browser" ? data.effectiveBrowserModel : data.effectiveModel,
    } };
    const bindings = Object.fromEntries(studioApps.map(id => {
      const { document, revision } = storeFor(id).read();
      return [id, { selection: document[id], revision }];
    }));
    return { ok: true, data: {
      models: data.models, revision: JSON.stringify(defaults()), effective: data.currentPiModel, bindings, blogImage: imageRoute(root, "blog"),
    } };
  } catch (reason) {
    return { ok: false, error: moduleModelErrorCode(reason) };
  }
}

async function main() {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const request: Request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return run(request);
}

main().catch(() => unavailable).then(result => process.stdout.write(JSON.stringify(result)));
