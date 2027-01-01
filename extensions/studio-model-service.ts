// One private stdin/stdout request from the desktop. No AgentSession, command
// prompts, workspace loading, extension discovery, shell tools or chat history.
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createHash } from "node:crypto";
import { aliasDirectory, appPreferences, describeModels, resolveModel, localCompletion, modelKinds, type Kind } from "../packages/studio-sdk/app-models.js";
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
    const isSave = op === "save_studio_model" || op === "save_module_model";
    const isRequest = op === "studio_model_request" || op === "browser_model_request";
    const image = params.purpose === "image";
    if (image && (!app || !studio)) return unavailable;
    const store = storeFor(app ?? "browser");
    const getList = async () => await moduleModelOperation("get_module_models", {},
      { modelRegistry, model:current() }, store, enabled) as Record<string, unknown>;
    if (isSave && !app && !params.directory) {
      const selected = params.selection as { provider?: unknown; modelId?: unknown } | undefined;
      if (params.expectedRevision !== JSON.stringify(defaults())) return { ok:false, error:"module_model_config_changed" };
      const model = available.find(item => item.provider === selected?.provider && item.id === selected?.modelId);
      if (!model) return { ok:false, error:"module_model_selection_unavailable" };
      settings.setDefaultModelAndProvider(model.provider, model.id);
      await settings.flush();
      if (settings.drainErrors().length) return { ok:false, error:"module_model_config_unavailable" };
    }
    const data = await getList();
    const images = imageRoute(root, app ?? "blog");
    const edit = isSave && !app ? params.directory as ReturnType<typeof aliasDirectory> | undefined : undefined;
    if (edit) {
      const previous = aliasDirectory(root);
      const visibleText = describeModels(data.models, []);
      for (const row of edit.entries) {
        const matches = (m: {provider:string; modelId:string}) =>
          m.provider === row.provider && m.modelId === row.modelId;
        // A hidden row may remain until removed. Never assign it a new role.
        const prior = previous.entries.find(matches);
        if (prior && prior.alias === row.alias && prior.kind === row.kind &&
            (prior.primary || !row.primary)) continue;
        if (!(row.kind === "image" ? images.models : visibleText).some(matches))
          return {ok:false,error:"module_model_selection_unavailable"};
      }
    }
    const directory = aliasDirectory(root, edit);
    const textModels = describeModels(data.models, directory.entries);
    const imageModels = describeModels(images.models, directory.entries, true);
    const models = [...textModels,...imageModels];
    if (!app) {
      const bindings = Object.fromEntries(studioApps.map(id => {
        const { document, revision } = storeFor(id).read();
        return [id, { selection: document[id], revision }];
      }));
      return { ok:true, data:{ models:textModels, directory, revision:JSON.stringify(defaults()),
        effective:data.currentPiModel, bindings, blogImage:{...images,models:imageModels} } };
    }
    const kind = image ? "image" : "text";
    let preferences = appPreferences(root, app);
    const choice = preferences.choices[kind];
    const legacy = image ? images.selection : data[app];
    const candidates = (image ? imageModels : textModels).filter(m => m.kind === kind || (!image && m.kind === "multimodal"));
    const effective = resolveModel(kind, candidates, choice, image ? null : data.currentPiModel, legacy);
    const selection = choice?.mode === "studio" ? {provider:choice.provider,modelId:choice.modelId}
      : choice?.mode === "local" ? {provider:"app-local",modelId:choice.modelId}
      : !choice && legacy ? legacy : image && effective ? {provider:effective.provider,modelId:effective.modelId} : null;
    const baseRevision = image ? images.revision : data.revision as string;
    const revision = !choice && !directory.entries.length ? baseRevision :
      createHash("sha256").update(JSON.stringify([baseRevision,preferences.revision,directory.revision,kind])).digest("hex");
    if (params.preferences && !isRequest) {
      if (isSave) {
        const change = params.preferences as {kind:Kind;choice:Parameters<typeof resolveModel>[2]};
        if (change.choice?.mode === "studio" && !resolveModel(change.kind, models, change.choice)) return unavailable;
        preferences = appPreferences(root,app,change);
      }
      const resolved = Object.fromEntries(modelKinds.map(k => [k,resolveModel(k, models, preferences.choices[k],
        k === "text" ? data.currentPiModel : null,k === "text" ? data[app] : k === "image" ? images.selection : null)]));
      return {ok:true,data:{app,scene:process.env.PI_DESKTOP_SCENE_ID || "programming", status:"shared",
        models,preferences,resolved,selection:data[app],imageSelection:images.selection,defaultModel:data.currentPiModel}};
    }
    if (isSave || isRequest) {
      if (params.expectedRevision !== revision) return {ok:false,error:"module_model_config_changed"};
      if (isSave) {
        const selected = params.selection as {provider:string;modelId:string}|null;
        if (selected !== null && !candidates.some(m=>m.provider===selected?.provider && m.modelId===selected?.modelId))
          return {ok:false,error:"module_model_selection_unavailable"};
        if (choice) {
          appPreferences(root,app,{revision:preferences.revision,kind,choice:selected?{...selected,mode:"studio"}:{mode:"default"}});
        } else if (image) {
          const saved = await imageOperation(root,app,op,{...params,expectedRevision:baseRevision},async()=>undefined);
          if (!saved.ok) return saved;
        } else store.save(baseRevision,selected);
        return routing(browser?"get_module_models":"list_studio_models",{module,...(image&&{purpose:"image"})},modelRegistry,root);
      }
      if (params.confirmed !== true) return {ok:false,error:"module_model_confirmation_required"};
      if (!effective || effective.fingerprint !== params.expectedModelFingerprint)
        return {ok:false,error:"module_model_config_changed"};
      if (choice?.mode === "local") {
        const result = await localCompletion(choice,kind,params,params.sessionKey);
        if (appPreferences(root,app).revision !== preferences.revision) return unavailable;
        return {ok:true,data:result};
      }
      if (image) {
        const result = await imageOperation(root,app,op,{...params,expectedRevision:baseRevision},
          () => modelRegistry.getApiKeyForProvider("openai-studio"), effective.modelId);
        if (appPreferences(root,app).revision !== preferences.revision || aliasDirectory(root).revision !== directory.revision) return unavailable;
        return result;
      }
      const actual = available.find(m=>m.provider===effective.provider && m.id===effective.modelId);
      if (!actual) return unavailable;
      const result = await moduleModelOperation("browser_model_request",{...params,expectedRevision:baseRevision},
        {modelRegistry,model:actual, override:actual},store,enabled);
      if (appPreferences(root,app).revision !== preferences.revision || aliasDirectory(root).revision !== directory.revision) return unavailable;
      return {ok:true,data:result};
    }
    if (browser) return {ok:true,data:{...data,models:candidates,browser:selection,revision,effectiveBrowserModel:effective}};
    return {ok:true,data:{models:candidates,revision,selection,effective}};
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
