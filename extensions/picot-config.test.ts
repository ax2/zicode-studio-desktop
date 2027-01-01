// @vitest-environment node

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: vi.fn(),
  ModelRuntime: { create: vi.fn() },
  SessionManager: { inMemory: vi.fn() },
}));

const tempHomes: string[] = [];

async function taskRevision(handle: typeof import("./picot-config").handlePicotConfig): Promise<string> {
  const result = await handle("read_super_agent_tasks", {}, {});
  return (result as { data: { revision: string } }).data.revision;
}

async function automationRevision(handle: typeof import("./picot-config").handlePicotConfig): Promise<string> {
  const result = await handle("automation_workspace", { action: "list" }, {});
  if (!result.ok) throw new Error("Could not read workflow revision");
  return (result.data as { revision: string }).revision;
}


async function loadConfigWithTempHome() {
  const home = mkdtempSync(join(tmpdir(), "picot-config-auth-"));
  tempHomes.push(home);
  vi.resetModules();
  vi.stubEnv("PI_CODING_AGENT_DIR", "");
  vi.stubEnv("PI_DESKTOP_INSTANCE_DIR", "");
  vi.stubEnv("PI_DESKTOP_DATA_DIR", home);
  process.env.HOME = home;
  const module = await import("./picot-config.ts");
  return {
    home,
    handlePicotConfig: module.handlePicotConfig,
  };
}

async function loadConfigWithIsolatedAgentRoot(sceneId = "programming") {
  const root = mkdtempSync(join(tmpdir(), "picot-config-isolated-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });
  tempHomes.push(root);
  vi.resetModules();
  vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "scene-agent"));
  vi.stubEnv("PI_DESKTOP_INSTANCE_DIR", join(root, "instance"));
  vi.stubEnv("LOCALAPPDATA", join(root, "local-app-data"));
  vi.stubEnv("PI_DESKTOP_WORKSPACE_DIR", workspace);
  vi.stubEnv("PI_DESKTOP_SCENE_ID", sceneId);
  const module = await import("./picot-config.ts");
  return {
    root,
    workspace,
    handlePicotConfig: module.handlePicotConfig,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  for (const home of tempHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

describe("standard model channel presets", () => {
  const catalogRegistry = () => ({
    getApiKeyForProvider: vi.fn(async () => "fixture-access"),
    getAll: () => [],
    getAvailable: () => [],
    getProviderAuthStatus: () => ({ configured: true }),
    getProviderDisplayName: (provider: string) => provider,
    refresh: () => undefined,
  });
  it("uses the official GET, appends only chat IDs, and preserves the existing model and other channels", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    await handle("save_provider_channel", {
      provider: "openai-studio",
      baseUrl: "https://api.openai.com/v1",
      api: "openai-completions",
      displayName: "My OpenAI",
      models: [{ id: "gpt-5.2", contextWindow: 200000 }],
    }, {});
    await handle("save_provider_channel", {
      provider: "separate",
      baseUrl: "https://example.invalid/v1",
      api: "openai-completions",
      models: [{ id: "other" }],
    }, {});
    const listed = await handle("list_provider_channels", {}, {});
    const revision = (listed.data as { channels: Array<{ provider: string; revision: string }> })
      .channels.find(({ provider }) => provider === "openai-studio")?.revision;
    expect(revision).toBeTruthy();
    const catalog = vi.fn(async () => Response.json({
      data: [ "gpt-5.2", "gpt-5.3", "text-embedding-3-small", "gpt-image-1", "gpt-4o-transcribe" ].map((id) => ({ id })),
    }));
    vi.stubGlobal("fetch", catalog);
    const settings = join(root, "scene-agent", "settings.json");
    const serialized = '{"defaultProvider":"separate","defaultModel":"other"}';
    writeFileSync(settings, serialized);
    expect(await handle("configure_provider_preset", {
      provider: "openai-studio", expectedRevision: revision, apiKey: "synthetic-preset-key",
    }, {})).toMatchObject({ ok: true, data: { provider: "openai-studio" } });
    expect(catalog).toHaveBeenCalledExactlyOnceWith("https://api.openai.com/v1/models", expect.objectContaining({
      method: "GET", headers: { Accept: "application/json", Authorization: "Bearer synthetic-preset-key" },
      redirect: "error",
    }));
    const config = JSON.parse(readFileSync(join(root, "scene-agent", "models.json"), "utf8"));
    expect(config.providers["openai-studio"]).toMatchObject({
      displayName: "My OpenAI", api: "openai-completions", apiKey: "$OPENAI_STUDIO_API_KEY",
      imageModels: ["gpt-image-1"],
      models: [{ id: "gpt-5.2", contextWindow: 200000 }, { id: "gpt-5.3" }],
    });
    expect(config.providers.separate.models).toEqual([{ id: "other" }]);
    expect(readFileSync(settings, "utf8")).toBe(serialized);
  });

  it("discovers only image outputs and checks separate consent, selection and channel state", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const dir = join(root, "scene-agent");
    mkdirSync(dir, { recursive: true });
    const file = join(dir, "models.json");
    const provider = "openai-studio";
    const channel = { api: "openai-responses", baseUrl: "https://api.openai.com/v1", models: [{ id: "gpt-5.4-mini" }] };
    writeFileSync(file, JSON.stringify({ providers: { [provider]: channel } }));
    const modelId = "gpt-image-2.5-flare";
    const key = async () => "only-a-fixture";
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: modelId }, { id: "gpt-5.4-mini" }] }));
    vi.stubGlobal("fetch", fetch);
    expect(await handle("discover_provider_models", { provider, imagesOnly: true }, {
      modelRegistry: { getApiKeyForProvider: key },
    })).toMatchObject({ ok: true, data: { count: 1 } });
    const { imageOperation, imageRoute } = await import("./studio-images");
    const route = imageRoute(dir, "blog");
    expect(route.models.map(m => m.modelId)).toEqual([modelId]);
    expect(route.effective).toBeNull();
    expect((await imageOperation(dir, "blog", "save_studio_model", {
      expectedRevision: route.revision, selection: { provider, modelId },
    }, key)).ok).toBe(true);
    expect(existsSync(join(dir, "module-models-blog.json"))).toBe(false);
    const selected = imageRoute(dir, "blog");
    const params = { prompt: "test", expectedRevision: selected.revision, expectedModelFingerprint: selected.effective!.fingerprint };
    const send = (extra: object) => imageOperation(dir, "blog", "studio_model_request", { ...params, ...extra }, key);
    expect(await send({})).toMatchObject({ error: "module_model_confirmation_required" });
    expect(await send({ confirmed: true, expectedRevision: route.revision })).toMatchObject({ error: "module_model_config_changed" });
    expect(fetch).toHaveBeenCalledTimes(1);
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jSQ0AAAAASUVORK5CYII=";
    fetch.mockResolvedValueOnce(Response.json({ data: [{ b64_json: png }] }));
    expect(await send({ confirmed: true })).toMatchObject({ ok: true, data: { text: "data:image/png;base64," + png } });
    expect(fetch.mock.calls[1][0]).toBe("https://api.openai.com/v1/images/generations");
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ model: modelId, prompt: "test", n: 1 });
    fetch.mockResolvedValueOnce(Response.json({ data: [{ url: "https://invalid.local/" }] }));
    expect(await send({ confirmed: true })).toMatchObject({ error: "module_model_response_invalid" });
    writeFileSync(file, JSON.stringify({ providers: { [provider]: { ...channel, enabled: false } } }));
    expect(await send({ confirmed: true })).toMatchObject({ error: "module_model_config_changed" });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["tencent-token-plan-studio", "https://tokenhub.tencentmaas.com/plan/v3"],
    ["zhipu-studio", "https://open.bigmodel.cn/api/paas/v4"],
  ])("stores just the chosen ID without a network call for %s", async (provider, baseUrl) => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const params = { provider, expectedRevision: "", apiKey: "synthetic-placeholder" };
    for (const modelId of ["", "bad\nid", "x".repeat(257)]) {
      expect(await handle("configure_provider_preset", { ...params, modelId }, {})).toMatchObject({ ok: false });
    }
    expect(await handle("configure_provider_preset", { ...params, modelId: "test/chat" }, {})).toMatchObject({ ok: true });
    const raw = readFileSync(join(root, "scene-agent", "models.json"), "utf8");
    expect(raw).not.toContain(params.apiKey);
    expect(JSON.parse(raw).providers[provider]).toMatchObject({
      baseUrl, api: "openai-completions", models: [{ id: "test/chat" }],
    });
    expect(await handle("list_provider_channels", {}, {})).toMatchObject({
      data: { channels: expect.arrayContaining([expect.objectContaining({ provider, catalogSync: null })]) },
    });
    expect(await handle("discover_provider_models", { provider }, {})).toMatchObject({ ok: false });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["gemini-studio", "https://generativelanguage.googleapis.com/v1beta/openai"],
    ["kimi-studio", "https://api.moonshot.cn/v1"],
  ])("only requests the compatible catalog for %s and retries rejected keys", async (provider, baseUrl) => {
    const { handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ data: [{ id: "test-chat" }] }));
    vi.stubGlobal("fetch", fetch);
    const params = { provider, expectedRevision: "", apiKey: "synthetic-placeholder" };
    expect(await handle("configure_provider_preset", params, {})).toMatchObject({ ok: false, error: expect.stringContaining("401") });
    expect(await handle("configure_provider_preset", params, {})).toMatchObject({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [url, init] of fetch.mock.calls) {
      expect(url).toBe(baseUrl + "/models");
      expect(init).toMatchObject({ method: "GET", redirect: "error" });
    }
  });

  it("validates and refreshes OpenRouter through its authenticated user catalog", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const provider = "openrouter-studio";
    await handle("save_provider_channel", {
      provider, baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions",
      displayName: "Personalized label", models: [{ id: "example/existing-chat", contextWindow: 32000, maxTokens: 1024 }],
    }, {});
    const listed = await handle("list_provider_channels", {}, {});
    const revision = (listed.data as { channels: Array<{ provider: string; revision: string }> })
      .channels.find((entry) => entry.provider === provider)?.revision;
    expect(revision).toBeTruthy();
    const modelFile = join(root, "scene-agent", "models.json");
    const original = readFileSync(modelFile, "utf8");
    const fetchUser = vi.fn(async (_url: string, request: RequestInit) => {
      const accepted = new Headers(request.headers).get("Authorization") === "Bearer fixture-access";
      return accepted ? Response.json({ data: [{ id: "example/new-chat" }, { id: "example/existing-chat" }] })
        : new Response(null, { status: 401 });
    });
    vi.stubGlobal("fetch", fetchUser);
    expect(await handle("configure_provider_preset", {
      provider, expectedRevision: revision, apiKey: "fixture-rejected",
    }, {})).toMatchObject({ ok: false, error: expect.stringContaining("401") });
    expect(readFileSync(modelFile, "utf8")).toBe(original);

    expect(await handle("configure_provider_preset", {
      provider, expectedRevision: revision, apiKey: "fixture-access",
    }, {})).toMatchObject({ ok: true });
    const configured = readFileSync(modelFile, "utf8");
    expect(JSON.parse(configured).providers[provider]).toMatchObject({
      displayName: "Personalized label", baseUrl: "https://openrouter.ai/api/v1", api: "openai-completions",
      models: [{ id: "example/existing-chat", contextWindow: 32000, maxTokens: 1024 }, { id: "example/new-chat" }],
    });

    expect(await handle("discover_provider_models", { provider }, { modelRegistry: catalogRegistry() }))
      .toMatchObject({ ok: true, data: { models: ["example/existing-chat", "example/new-chat"] } });
    expect(readFileSync(modelFile, "utf8")).toBe(configured);
    expect(fetchUser).toHaveBeenCalledTimes(3);
    for (const [url, options] of fetchUser.mock.calls) {
      expect(url).toBe("https://openrouter.ai/api/v1/models/user");
      expect(options).toMatchObject({ method: "GET", redirect: "error" });
    }
  });

  it.each([
    ["kimi-studio", "https://api.moonshot.cn/v1", 404],
    ["gemini-studio", "https://generativelanguage.googleapis.com/v1beta/openai", 405],
  ] as const)("requires explicit manual entry after an unavailable %s catalog", async (provider, baseUrl, status) => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const registry = { ...catalogRegistry(), authStorage: { set: vi.fn() }, streamSimple: vi.fn() };
    const ctx = { modelRegistry: registry };
    const fetch = vi.fn(async () => new Response(null, { status }));
    vi.stubGlobal("fetch", fetch);
    const existing = { id: "local/chat", contextWindow: 32000, maxTokens: 1024,
      cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.3 } };
    expect(await handle("save_provider_channel", {
      provider, baseUrl, displayName: "Personal label", api: "openai-completions", models: [existing],
    }, ctx)).toMatchObject({ ok: true });
    const listed = await handle("list_provider_channels", {}, ctx);
    const expectedRevision = (listed.data as { channels: { revision: string }[] }).channels[0].revision;
    const file = join(root, "scene-agent", "models.json");
    const before = readFileSync(file, "utf8");
    const params = { provider, expectedRevision, apiKey: "synthetic-only", modelId: "chosen/chat" };
    expect(await handle("configure_provider_preset", params, ctx)).toMatchObject({
      ok: false, error: "Model catalog request failed (" + status + ").",
    });
    for (const modelId of ["", "bad id", "x".repeat(257)]) {
      expect(await handle("configure_provider_preset", { ...params, manual: true, modelId }, ctx)).toMatchObject({ ok: false });
    }
    expect(readFileSync(file, "utf8")).toBe(before);
    expect(registry.authStorage.set).not.toHaveBeenCalled();
    expect(await handle("configure_provider_preset", { ...params, manual: true }, ctx)).toMatchObject({ ok: true });
    expect(JSON.parse(readFileSync(file, "utf8")).providers[provider]).toEqual({
      ...JSON.parse(before).providers[provider], models: [existing, { id: params.modelId }],
    });
    expect(registry.authStorage.set).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledExactlyOnceWith(baseUrl + "/models", expect.objectContaining({ method: "GET" }));
    expect(registry.streamSimple).not.toHaveBeenCalled();
    expect(await handle("configure_provider_preset", { ...params, manual: true }, ctx)).toMatchObject({ ok: false });
    expect(registry.authStorage.set).toHaveBeenCalledTimes(1);
  });

  it("keeps manual discovery on the configured custom origin and refuses it as a preset", async () => {
    const { handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const provider = "openrouter-studio";
    await handle("save_provider_channel", {
      provider, baseUrl: "https://example.invalid/v1", api: "openai-completions",
      models: [{ id: "custom-chat" }],
    }, {});
    const fixture = vi.fn(async () => Response.json({ data: [{ id: "custom-chat" }] }));
    vi.stubGlobal("fetch", fixture);
    expect(await handle("configure_provider_preset", {
      provider, apiKey: "fixture-access",
    }, {})).toMatchObject({ ok: false, error: expect.stringContaining("custom endpoint") });
    expect(fixture).not.toHaveBeenCalled();
    expect(await handle("discover_provider_models", { provider }, { modelRegistry: catalogRegistry() }))
      .toMatchObject({ ok: true, data: { models: ["custom-chat"] } });
    expect(fixture).toHaveBeenCalledExactlyOnceWith("https://example.invalid/v1/models", expect.objectContaining({ method: "GET" }));
  });

  it("reports a proxy failure without exposing upstream messages or saving the key", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    vi.stubEnv("PI_DESKTOP_MODEL_PROXY_CONFIGURED", "1");
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("Proxy refused Bearer synthetic-do-not-disclose");
    }));
    expect(await handle("configure_provider_preset", {
      provider: "openai-studio", apiKey: "synthetic-do-not-disclose",
    }, {})).toEqual({ ok: false, error: "model_catalog_proxy_unreachable" });
    expect(existsSync(join(root, "scene-agent", "models.json"))).toBe(false);
    expect(existsSync(join(root, "scene-agent", "auth.json"))).toBe(false);
  });

  it("refuses a custom alias, and leaves a new channel untouched on failed discovery", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    await handle("save_provider_channel", {
      provider: "openai-studio", baseUrl: "https://example.invalid/v1",
      api: "openai-completions", models: [{ id: "custom" }],
    }, {});
    const names = join(root, "scene-agent", "models.json");
    const before = readFileSync(names, "utf8");
    const catalog = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", catalog);
    expect(await handle("configure_provider_preset", {
      provider: "openai-studio", apiKey: "synthetic-preset-key",
    }, {})).toMatchObject({ ok: false, error: expect.stringContaining("custom endpoint") });
    expect(catalog).not.toHaveBeenCalled();
    expect(await handle("configure_provider_preset", {
      provider: "deepseek-studio", apiKey: "synthetic-preset-key",
    }, {})).toMatchObject({ ok: false, error: expect.stringContaining("401") });
    expect(catalog).toHaveBeenCalledExactlyOnceWith("https://api.deepseek.com/models", expect.anything());
    expect(readFileSync(names, "utf8")).toBe(before);
  });
});

describe("picot config auth operations", () => {
  it("persists a readable project profile inside the active workspace", async () => {
    const { handlePicotConfig } = await loadConfigWithTempHome();
    const workspace = mkdtempSync(join(tmpdir(), "picot-project-profile-"));
    tempHomes.push(workspace);
    const initial = await handlePicotConfig("read_project_profile", {}, { cwd: workspace });
    expect(initial.ok).toBe(true);
    const expectedRevision = (initial.data as { revision: string }).revision;

    const written = await handlePicotConfig(
      "write_project_profile",
      {
        profile: {
          instructions: "Keep decisions traceable",
          defaultScene: "finance",
          budget: "12.5",
        },
        expectedRevision,
      },
      { cwd: workspace },
    );

    expect(written).toMatchObject({
      ok: true,
      data: {
        profile: { instructions: "Keep decisions traceable", defaultScene: "finance", budget: 12.5 },
        path: join(workspace, ".zicode", "project.json"),
      },
    });
    expect(JSON.parse(readFileSync(join(workspace, ".zicode", "project.json"), "utf8"))).toMatchObject({
      version: 1,
      instructions: "Keep decisions traceable",
      budget: 12.5,
    });

    await expect(handlePicotConfig("read_project_profile", {}, { cwd: workspace })).resolves.toMatchObject({
      ok: true,
      data: { profile: { instructions: "Keep decisions traceable", budget: 12.5 } },
    });
  });

  it("uses the scene-isolated agent directory when supplied by the desktop host", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const authPath = join(root, "scene-agent", "auth.json");

    await handlePicotConfig("set_api_key", { provider: "openai", apiKey: "sk-isolated" }, {});

    expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "sk-isolated" },
    });
    expect(existsSync(join(root, ".pi", "agent", "auth.json"))).toBe(false);
  });

  it("checks QVeris model health through the live gateway credential", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const agentDir = join(root, "scene-agent");
    const authPath = join(agentDir, "auth.json");
    const modelsPath = join(agentDir, "models.json");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      authPath,
      JSON.stringify({ qveris: { type: "api_key", key: "sk-health-test" } }),
    );
    writeFileSync(
      modelsPath,
      JSON.stringify({
        providers: {
          qveris: {
            baseUrl: "http://127.0.0.1:57620/v2/model-gateway",
            api: "openai-completions",
            authHeader: true,
            models: [{ id: "deepseek-v4-flash" }],
          },
        },
      }),
    );
    const model = { provider: "qveris", id: "deepseek-v4-flash", name: "deepseek-v4-flash" };
    const registry = {
      getAll: () => [model],
      getAvailable: () => [model],
      getProviderAuthStatus: () => ({ configured: true, source: "system" }),
      getProviderDisplayName: () => "QVeris Model Gateway",
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => '{"choices":[{"message":{"role":"assistant","content":"OK"}}]}',
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await handlePicotConfig(
      "check_model_health",
      { provider: "qveris" },
      { modelRegistry: registry },
    );

    expect(result.ok).toBe(true);
    const results = (result as { data: { results: Array<{ status: string }> } }).data.results;
    expect(results[0]?.status).toBe("healthy");
    expect(fetchMock).toHaveBeenCalledWith(
      "http://127.0.0.1:57620/v2/model-gateway/chat/completions",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer sk-health-test" }),
        body: expect.stringContaining('"max_tokens":128'),
      }),
    );
  });

  it("hides catalog entries the gateway definitively rejects with model_not_found", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const agentDir = join(root, "scene-agent");
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(
      join(agentDir, "auth.json"),
      JSON.stringify({ qveris: { type: "api_key", key: "sk-health-test" } }),
    );
    writeFileSync(
      join(agentDir, "models.json"),
      JSON.stringify({
        providers: {
          qveris: {
            baseUrl: "http://127.0.0.1:57620/v2/model-gateway",
            api: "openai-completions",
            authHeader: true,
            models: [{ id: "deepseek-chat" }, { id: "deepseek-v4-flash" }],
          },
        },
      }),
    );
    const catalog = [
      { provider: "qveris", id: "deepseek-chat", name: "deepseek-chat" },
      { provider: "qveris", id: "deepseek-v4-flash", name: "deepseek-v4-flash" },
    ];
    const registry = {
      getAll: () => catalog,
      getAvailable: () => catalog,
      getProviderAuthStatus: () => ({ configured: true, source: "system" }),
      getProviderDisplayName: () => "QVeris Model Gateway",
    };
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 404,
      text: async () =>
        JSON.stringify({
          error: { code: "model_not_found", message: "the requested model is not available" },
        }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await handlePicotConfig(
      "check_model_health",
      { provider: "qveris" },
      { modelRegistry: registry },
    );

    expect(result.ok).toBe(true);
    const prefsPath = join(agentDir, "picot-models.json");
    const prefs = JSON.parse(readFileSync(prefsPath, "utf8"));
    expect(prefs.visibility).toEqual({
      "qveris/deepseek-chat": false,
      "qveris/deepseek-v4-flash": false,
    });
  });

  it("does not rewrite existing model configuration while listing the catalog", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const agentDir = join(root, "scene-agent");
    mkdirSync(agentDir, { recursive: true });
    const modelsPath = join(agentDir, "models.json");
    writeFileSync(
      modelsPath,
      JSON.stringify({
        providers: {
          qveris: {
            baseUrl: "http://127.0.0.1:57620/v2/model-gateway",
            api: "openai-completions",
            authHeader: true,
            models: [{ id: "deepseek-v4-flash" }],
          },
        },
      }),
    );
    const model = { provider: "qveris", id: "deepseek-v4-flash", name: "deepseek-v4-flash" };
    const registry = {
      getAll: () => [model],
      getAvailable: () => [model],
      getProviderAuthStatus: () => ({ configured: false }),
      getProviderDisplayName: () => "QVeris Model Gateway",
    };

    await handlePicotConfig("list_model_catalog", {}, { modelRegistry: registry });

    const document = JSON.parse(readFileSync(modelsPath, "utf8"));
    expect(document.providers.qveris.apiKey).toBeUndefined();
  });

  it("stores and removes API keys without requiring registry authStorage", async () => {
    vi.stubEnv("HOME", "");
    const { home, handlePicotConfig } = await loadConfigWithTempHome();
    const authPath = join(home, "agent", "auth.json");

    await expect(
      handlePicotConfig("set_api_key", { provider: "openai", apiKey: "sk-test" }, {}),
    ).resolves.toEqual({ ok: true, data: { provider: "openai" } });

    expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "sk-test" },
    });

    await expect(handlePicotConfig("remove_api_key", { provider: "openai" }, {})).resolves.toEqual({
      ok: true,
      data: { provider: "openai" },
    });

    expect(existsSync(authPath)).toBe(true);
    expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({});
  });

  it("updates the active registry credential store before refreshing", async () => {
    const { handlePicotConfig } = await loadConfigWithTempHome();
    const credentials = {
      modify: vi.fn(async () => undefined),
      delete: vi.fn(async () => undefined),
    };
    const registry = {
      runtime: { credentials },
      refresh: vi.fn(async () => undefined),
    };

    await expect(
      handlePicotConfig(
        "set_api_key",
        { provider: "anthropic", apiKey: "sk-ant-test" },
        { modelRegistry: registry },
      ),
    ).resolves.toEqual({ ok: true, data: { provider: "anthropic" } });

    expect(credentials.modify).toHaveBeenCalledWith("anthropic", expect.any(Function));
    await expect(credentials.modify.mock.calls[0][1](undefined)).resolves.toEqual({
      type: "api_key",
      key: "sk-ant-test",
    });
    expect(registry.refresh).toHaveBeenCalledTimes(1);

    await expect(
      handlePicotConfig("remove_api_key", { provider: "anthropic" }, { modelRegistry: registry }),
    ).resolves.toEqual({ ok: true, data: { provider: "anthropic" } });

    expect(credentials.delete).toHaveBeenCalledWith("anthropic");
    expect(registry.refresh).toHaveBeenCalledTimes(2);
  });
});

describe("structured provider channels", () => {
  it("does not create a models file or contact a service when reading an empty scene", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
    expect(await handlePicotConfig("list_provider_channels", {}, {})).toMatchObject({ ok: true, data: { channels: [] } });
    expect(existsSync(join(root, "scene-agent", "models.json"))).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("saves keys and channels without network calls, syncs explicitly, and keeps deletion permanent", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    const fetch = vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [{ id: "example-chat", capabilities: ["chat"] }] }) }));
    vi.stubGlobal("fetch", fetch);
    expect(await handle("set_api_key", { provider: "qveris", apiKey: "fixture-key" }, {})).toMatchObject({ ok: true });
    expect(existsSync(join(root, "scene-agent", "models.json"))).toBe(false);
    expect(await handle("save_provider_channel", { provider: "qveris", baseUrl: "https://example.invalid/v1", models: [] }, {})).toMatchObject({ ok: true });
    expect(fetch).not.toHaveBeenCalled();
    expect(await handle("sync_qveris_models", {}, {})).toMatchObject({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await handle("remove_provider_channel", { provider: "qveris" }, {})).toMatchObject({ ok: true });
    expect(await handle("list_provider_channels", {}, {})).toMatchObject({ ok: true, data: { channels: [] } });
    const before = readFileSync(join(root, "scene-agent", "models.json"), "utf8");
    expect(await handle("sync_qveris_models", {}, {})).toMatchObject({ ok: false });
    expect(readFileSync(join(root, "scene-agent", "models.json"), "utf8")).toBe(before);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("does not resurrect a channel changed or removed while its catalog request is in flight", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    await handle("set_api_key", { provider: "qveris", apiKey: "fixture-key" }, {});
    await handle("save_provider_channel", { provider: "qveris", baseUrl: "https://example.invalid/v1", models: [] }, {});
    const file = join(root, "scene-agent", "models.json");
    vi.stubGlobal("fetch", vi.fn(async () => {
      writeFileSync(file, JSON.stringify({ providers: { personal: { baseUrl: "http://localhost:11434/v1", models: [{ id: "local" }] } } }));
      return { ok: true, status: 200, text: async () => '{"data":[{"id":"remote","capabilities":["chat"]}]}' };
    }));
    expect(await handle("sync_qveris_models", {}, {})).toMatchObject({ ok: false, error: "Model channel changed while syncing. Refresh and try again." });
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).providers)).toEqual(["personal"]);
  });

  it("retains unrelated channel changes made during an explicit catalog request", async () => {
    const { root, handlePicotConfig: handle } = await loadConfigWithIsolatedAgentRoot();
    await handle("set_api_key", { provider: "qveris", apiKey: "fixture-key" }, {});
    await handle("save_provider_channel", { provider: "qveris", baseUrl: "https://example.invalid/v1", models: [] }, {});
    const file = join(root, "scene-agent", "models.json");
    vi.stubGlobal("fetch", vi.fn(async () => {
      const document = JSON.parse(readFileSync(file, "utf8"));
      document.providers.personal = { baseUrl: "http://localhost:11434/v1", models: [{ id: "local" }] };
      writeFileSync(file, JSON.stringify(document));
      return { ok: true, status: 200, text: async () => '{"data":[{"id":"remote","capabilities":["chat"]}]}' };
    }));
    expect(await handle("sync_qveris_models", {}, {})).toMatchObject({ ok: true });
    expect(Object.keys(JSON.parse(readFileSync(file, "utf8")).providers).sort()).toEqual(["personal", "qveris"]);
  });
  it("does not inject a provider into an empty scene catalog", async () => {
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot("finance");
    const registry = {
      getAll: () => [],
      getAvailable: async () => [],
      getProviderAuthStatus: () => ({ configured: false }),
      getProviderDisplayName: (provider: string) => provider,
      refresh: vi.fn(),
    };

    await expect(
      handlePicotConfig("list_model_catalog", {}, { modelRegistry: registry }),
    ).resolves.toMatchObject({
      ok: true,
      data: {
        providers: [],
      },
    });
  });

  it("hydrates the live credential store and removes the auth document when the system broker is active", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    vi.stubEnv("PI_DESKTOP_CREDENTIAL_BROKER", "system");
    const authPath = join(root, "scene-agent", "auth.json");
    const credentials = { modify: vi.fn(async () => undefined) };
    const registry = { runtime: { credentials }, refresh: vi.fn(async () => undefined) };

    await expect(
      handlePicotConfig(
        "set_api_key",
        { provider: "openai", apiKey: "sk-brokered" },
        { modelRegistry: registry },
      ),
    ).resolves.toEqual({ ok: true, data: { provider: "openai" } });

    expect(existsSync(authPath)).toBe(false);
    expect(credentials.modify).toHaveBeenCalledWith("openai", expect.any(Function));
    await expect(credentials.modify.mock.calls[0][1](undefined)).resolves.toEqual({
      type: "api_key",
      key: "sk-brokered",
    });
  });

  it("keeps the auth document when no live credential store is available", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    vi.stubEnv("PI_DESKTOP_CREDENTIAL_BROKER", "system");
    const authPath = join(root, "scene-agent", "auth.json");

    await expect(
      handlePicotConfig("set_api_key", { provider: "openai", apiKey: "sk-brokered" }, {}),
    ).resolves.toEqual({ ok: true, data: { provider: "openai" } });

    expect(JSON.parse(readFileSync(authPath, "utf8"))).toEqual({
      openai: { type: "api_key", key: "sk-brokered" },
    });
  });

  it("persists baseUrl, API type, models, and credentials in scene-local files", async () => {
    const { root, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();

    await expect(
      handlePicotConfig(
        "save_provider_channel",
        {
          provider: "team-proxy",
          baseUrl: "https://models.example.com/v1/",
          api: "openai-responses",
          apiKey: "secret-value",
          authHeader: true,
          models: [
            {
              id: "reasoning-model",
              name: "Reasoning Model",
              reasoning: true,
              contextWindow: 200000,
              maxTokens: 32000,
            },
          ],
        },
        {},
      ),
    ).resolves.toEqual({
      ok: true,
      data: { provider: "team-proxy", refreshed: false },
    });

    const agentRoot = join(root, "scene-agent");
    const models = JSON.parse(readFileSync(join(agentRoot, "models.json"), "utf8"));
    expect(models.providers["team-proxy"]).toMatchObject({
      baseUrl: "https://models.example.com/v1",
      api: "openai-responses",
      authHeader: true,
      models: [{ id: "reasoning-model", reasoning: true }],
    });
    expect(JSON.parse(readFileSync(join(agentRoot, "auth.json"), "utf8"))).toEqual({
      "team-proxy": { type: "api_key", key: "secret-value" },
    });

    const listed = await handlePicotConfig("list_provider_channels", {}, {});
    expect(listed).toMatchObject({
      ok: true,
      data: {
        channels: expect.arrayContaining([
          expect.objectContaining({
            provider: "team-proxy",
            baseUrl: "https://models.example.com/v1",
          }),
        ]),
      },
    });
    expect(JSON.stringify(listed)).not.toContain("secret-value");
  });

  it("rejects unsafe provider identifiers and URLs with embedded credentials", async () => {
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();

    await expect(
      handlePicotConfig(
        "save_provider_channel",
        {
          provider: "../escape",
          baseUrl: "https://user:pass@example.com/v1",
          models: [{ id: "model" }],
        },
        {},
      ),
    ).resolves.toMatchObject({ ok: false });
  });
});

describe("finance workbench operations", () => {
  it("reports scene-local QVeris readiness without exposing the key", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        statusText: "OK",
        text: async () =>
          JSON.stringify({
            object: "list",
            data: [
              {
                id: "qveris-chat",
                context_window: 128000,
                capabilities: ["chat", "tools"],
                pricing: {
                  prompt_usd_per_million_tokens: 1,
                  completion_usd_per_million_tokens: 2,
                  cached_input_usd_per_million_tokens: 0.5,
                  tiers: null,
                },
              },
            ],
          }),
      })),
    );
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot("finance");
    await expect(
      handlePicotConfig(
        "set_api_key",
        { provider: "qveris", apiKey: "qv-finance-secret" },
        {},
      ),
    ).resolves.toMatchObject({
      ok: true,
      data: { provider: "qveris" },
    });
    expect(fetch).not.toHaveBeenCalled();

    const status = await handlePicotConfig("finance_status", {}, {});
    expect(status).toMatchObject({
      ok: true,
      data: {
        sceneId: "finance",
        qveris: { configured: true },
        tools: expect.arrayContaining(["qveris_discover", "finance_backtest"]),
      },
    });
    expect(JSON.stringify(status)).not.toContain("qv-finance-secret");
  });

  it("allows an explicitly created QVeris channel endpoint to be edited", async () => {
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();

    await expect(
      handlePicotConfig(
        "save_provider_channel",
        {
          originalProvider: "qveris",
          provider: "qveris",
          baseUrl: "http://gateway.internal:8080/v1/",
          api: "openai-completions",
          models: [],
        },
        {},
      ),
    ).resolves.toMatchObject({ ok: true, data: { provider: "qveris" } });

    const listed = await handlePicotConfig("list_provider_channels", {}, {});
    expect(listed).toMatchObject({
      ok: true,
      data: {
        channels: expect.arrayContaining([
          expect.objectContaining({
            provider: "qveris",
            baseUrl: "http://gateway.internal:8080/v1",
            builtIn: false,
            catalogSync: "qveris",
          }),
        ]),
      },
    });
  });

  it("runs deterministic backtests only inside the Finance scene", async () => {
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot("finance");
    const result = await handlePicotConfig(
      "finance_backtest",
      {
        input: {
          bars: [
            { date: "2026-01-01", open: 10, close: 10 },
            { date: "2026-01-02", open: 11, close: 11 },
            { date: "2026-01-03", open: 12, close: 12 },
          ],
          strategy: { type: "buy_and_hold" },
          feeBps: 0,
          slippageBps: 0,
        },
      },
      {},
    );

    expect(result).toMatchObject({
      ok: true,
      data: {
        assumptions: { signalTiming: expect.stringContaining("next-bar") },
        metrics: { totalReturn: expect.any(Number) },
      },
    });
  });

  it("runs explainable screening and persists isolated paper accounts", async () => {
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot("finance");
    const screening = await handlePicotConfig(
      "finance_screen",
      {
        input: {
          securities: [
            { symbol: "A", metrics: { roe: 0.2, pe: 10 } },
            { symbol: "B", metrics: { roe: 0.1, pe: 20 } },
          ],
          factors: [
            { field: "roe", direction: "high", weight: 1 },
            { field: "pe", direction: "low", weight: 1 },
          ],
        },
      },
      {},
    );
    expect(screening).toMatchObject({
      ok: true,
      data: {
        results: expect.arrayContaining([
          expect.objectContaining({ symbol: "A", rank: 1 }),
        ]),
      },
    });

    const created = await handlePicotConfig(
      "finance_paper_accounts",
      { action: "create", name: "模拟账户", baseCurrency: "CNY", initialCash: 10_000 },
      {},
    );
    expect(created).toMatchObject({ ok: true, data: { name: "模拟账户", cash: 10_000 } });
    const accountId = created.ok ? (created.data as { id: string }).id : "";
    const order = await handlePicotConfig(
      "finance_paper_order",
      {
        input: {
          accountId,
          symbol: "600000.SH",
          side: "buy",
          quantity: 100,
          snapshot: {
            price: 10,
            asOf: "2026-07-30T07:00:00Z",
            source: "QVeris test snapshot",
          },
          feeBps: 0,
        },
      },
      {},
    );
    expect(order).toMatchObject({
      ok: true,
      data: { account: { cash: 9_000, positions: [{ symbol: "600000.SH", quantity: 100 }] } },
    });

    const snapshot = await handlePicotConfig(
      "finance_market_data",
      {
        action: "save",
        snapshot: {
          kind: "quote",
          symbol: "600000.SH",
          market: "CN",
          currency: "CNY",
          asOf: "2026-07-30T07:30:00Z",
          source: { provider: "QVeris", executionId: "exec_test" },
          payload: { price: 11 },
        },
      },
      {},
    );
    expect(snapshot).toMatchObject({
      ok: true,
      data: { symbol: "600000.SH", source: { executionId: "exec_test" } },
    });

    const marked = await handlePicotConfig(
      "finance_paper_accounts",
      {
        action: "mark",
        accountId,
        quotes: [
          {
            symbol: "600000.SH",
            price: 11,
            asOf: "2026-07-30T07:30:00Z",
            source: "QVeris exec_test",
            currency: "CNY",
          },
        ],
      },
      {},
    );
    expect(marked).toMatchObject({
      ok: true,
      data: { equity: 10_100, marketValue: 1_100, unrealizedPnl: 100, complete: true },
    });

    const limitOrder = await handlePicotConfig(
      "finance_paper_limit_order",
      {
        action: "place",
        accountId,
        symbol: "600000.SH",
        side: "sell",
        quantity: 20,
        limitPrice: 12,
        feeBps: 0,
        currency: "CNY",
      },
      {},
    );
    expect(limitOrder).toMatchObject({
      ok: true,
      data: { order: { type: "limit", status: "pending" } },
    });
    const processed = await handlePicotConfig(
      "finance_paper_limit_order",
      {
        action: "process",
        accountId,
        quotes: [
          {
            symbol: "600000.SH",
            price: 12,
            asOf: "2026-07-30T08:00:00Z",
            source: "QVeris exec_limit",
            currency: "CNY",
          },
        ],
      },
      {},
    );
    expect(processed).toMatchObject({
      ok: true,
      data: {
        processed: [{ status: "filled" }],
        account: { cash: 9_240, positions: [{ symbol: "600000.SH", quantity: 80 }] },
      },
    });
  });

  it("persists watchlist research with opposing evidence and invalidation", async () => {
    const { workspace, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot("finance");
    const created = await handlePicotConfig(
      "finance_research_workspace",
      {
        action: "upsert",
        card: {
          symbol: "aapl",
          title: "Earnings watch",
          thesis: "Services growth supports margins.",
          bullCase: "Recurring revenue is expanding.",
          bearCase: "Hardware demand may weaken.",
          invalidation: "Services growth falls below 5%.",
          sources: ["QVeris exec_123", "https://example.test/filing"],
          eventAt: "2026-10-29T20:00:00.000Z",
        },
      },
      {},
    );
    expect(created).toMatchObject({
      ok: true,
      data: {
        card: {
          symbol: "AAPL",
          bearCase: "Hardware demand may weaken.",
          invalidation: "Services growth falls below 5%.",
        },
      },
    });
    await expect(
      handlePicotConfig("finance_research_workspace", { action: "list" }, {}),
    ).resolves.toMatchObject({ ok: true, data: { cards: [{ symbol: "AAPL" }] } });
    expect(
      existsSync(join(workspace, ".zicode", "finance", "research.json")),
    ).toBe(true);
    expect(
      readFileSync(join(workspace, ".zicode", "finance", "research.json"), "utf8"),
    ).toContain("AAPL");
  });
});

describe("automation workspace operations", () => {
  it("persists schedules, approval policy, cost limits, retries, and run history", async () => {
    const { workspace, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const created = await handlePicotConfig(
      "automation_workspace",
      {
        action: "upsert",
        expectedRevision: await automationRevision(handlePicotConfig),
        workflow: {
          title: "Daily summary",
          prompt: "Summarize the project",
          schedule: "interval",
          intervalMinutes: 30,
          requireApproval: true,
          maxCost: 1.5,
          maxRetries: 3,
          enabled: true,
        },
      },
      {},
    );
    expect(created).toMatchObject({
      ok: true,
      data: {
        workflow: {
          title: "Daily summary",
          intervalMinutes: 30,
          requireApproval: true,
          maxCost: 1.5,
          maxRetries: 3,
        },
      },
    });
    const workflowId = created.ok
      ? (created.data as { workflow: { id: string } }).workflow.id
      : "";
    await expect(
      handlePicotConfig(
        "automation_workspace",
        {
          action: "record_run",
          expectedRevision: await automationRevision(handlePicotConfig),
          id: workflowId,
          approvalPending: true,
          run: { status: "approval_required", message: "Waiting" },
        },
        {},
      ),
    ).resolves.toMatchObject({
      ok: true,
      data: { workflow: { approvalPending: true, history: [{ status: "approval_required" }] } },
    });
    expect(
      existsSync(join(workspace, ".zicode", "automation", "workflows.json")),
    ).toBe(true);
  });
});

describe("workspace-scoped app data", () => {
  it("exposes task versions and rejects unversioned or stale writes", async () => {
    const { handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const revision = await taskRevision(handlePicotConfig);
    expect(await handlePicotConfig("write_super_agent_tasks", { tasks: [] }, {})).toMatchObject({ ok: false, error: "task_revision_required" });
    expect(await handlePicotConfig("write_super_agent_tasks", { tasks: [{ id: "saved" }], revision }, {})).toMatchObject({ ok: true });
    expect(await handlePicotConfig("write_super_agent_tasks", { tasks: [], revision }, {})).toMatchObject({ ok: false, error: "task_conflict" });
  });
  it("stores super-agent tasks under the workspace .zicode directory", async () => {
    const { workspace, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const written = await handlePicotConfig(
      "write_super_agent_tasks",
      { tasks: [{ id: "task-1", title: "Ship round 385" }], revision: await taskRevision(handlePicotConfig) },
      {},
    );
    expect(written).toMatchObject({ ok: true, data: { count: 1 } });
    const tasksPath = join(workspace, ".zicode", "tasks", "tasks.json");
    expect(existsSync(tasksPath)).toBe(true);
    expect(JSON.parse(readFileSync(tasksPath, "utf8")).tasks[0].title).toBe("Ship round 385");
  });

  it("keeps rolling snapshots before overwriting tasks and automations", async () => {
    const { workspace, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const tasksPath = join(workspace, ".zicode", "tasks", "tasks.json");
    const historyDir = join(workspace, ".zicode", "tasks", ".history");
    await handlePicotConfig(
      "write_super_agent_tasks",
      { tasks: [{ id: "task-1", title: "First" }], revision: await taskRevision(handlePicotConfig) },
      {},
    );
    await handlePicotConfig(
      "write_super_agent_tasks",
      { tasks: [{ id: "task-2", title: "Second" }], revision: await taskRevision(handlePicotConfig) },
      {},
    );
    const snapshots = readdirSync(historyDir).filter((name) => name.startsWith("snapshot-"));
    expect(snapshots.length).toBe(1);
    expect(
      JSON.parse(readFileSync(join(historyDir, snapshots[0]), "utf8")).tasks[0].id,
    ).toBe("task-1");

    for (let i = 0; i < 10; i += 1) {
      await handlePicotConfig(
        "write_super_agent_tasks",
        { tasks: [{ id: `task-${i}` }], revision: await taskRevision(handlePicotConfig) },
        {},
      );
    }
    expect(
      readdirSync(historyDir).filter((name) => name.startsWith("snapshot-")).length,
    ).toBeLessThanOrEqual(7);

    const automationPath = join(workspace, ".zicode", "automation", "workflows.json");
    await handlePicotConfig(
      "automation_workspace",
      {
        action: "upsert",
        workflow: { id: "wf-1", title: "First workflow" },
        expectedRevision: await automationRevision(handlePicotConfig),
      },
      {},
    );
    await handlePicotConfig(
      "automation_workspace",
      {
        action: "upsert",
        workflow: { id: "wf-2", title: "Second workflow" },
        expectedRevision: await automationRevision(handlePicotConfig),
      },
      {},
    );
    const automationSnapshots = readdirSync(
      join(workspace, ".zicode", "automation", ".history"),
    ).filter((name) => name.startsWith("snapshot-"));
    expect(automationSnapshots.length).toBe(1);
    expect(
      JSON.parse(readFileSync(join(workspace, ".zicode", "automation", ".history", automationSnapshots[0]), "utf8"))
        .workflows[0].id,
    ).toBe("wf-1");
    expect(existsSync(automationPath)).toBe(true);
  });

  it("persists and reads memory entries with a toggle", async () => {
    const { workspace, handlePicotConfig } = await loadConfigWithIsolatedAgentRoot();
    const written = await handlePicotConfig(
      "write_memory",
      {
        enabled: true,
        entries: [
          { id: "m1", text: "I prefer Chinese replies", updatedAt: "2026-08-21T00:00:00.000Z" },
          { id: "m2", text: "   " },
        ],
      },
      {},
    );
    expect(written).toMatchObject({ ok: true });
    const read = await handlePicotConfig("read_memory", {}, {});
    expect(read).toMatchObject({
      ok: true,
      data: {
        enabled: true,
        entries: [{ id: "m1", text: "I prefer Chinese replies" }],
      },
    });
    await handlePicotConfig(
      "write_memory",
      { enabled: false, entries: [{ id: "m1", text: "I prefer Chinese replies" }] },
      {},
    );
    const disabled = await handlePicotConfig("read_memory", {}, {});
    expect(disabled.data).toMatchObject({ enabled: false });
  });

  it("migrates legacy scene-scoped app data into the workspace on first load", async () => {
    const root = mkdtempSync(join(tmpdir(), "picot-config-migrate-"));
    const workspace = join(root, "workspace");
    const sceneAgent = join(root, "scene-agent");
    mkdirSync(join(sceneAgent, "super-agent"), { recursive: true });
    mkdirSync(join(sceneAgent, "automation"), { recursive: true });
    mkdirSync(workspace, { recursive: true });
    writeFileSync(
      join(sceneAgent, "super-agent", "tasks.json"),
      JSON.stringify({ tasks: [{ id: "legacy-task", title: "Legacy" }] }),
    );
    writeFileSync(
      join(sceneAgent, "automation", "workflows.json"),
      JSON.stringify({ version: 1, workflows: [{ id: "legacy-wf", title: "Legacy workflow" }] }),
    );
    tempHomes.push(root);
    vi.resetModules();
    vi.stubEnv("PI_CODING_AGENT_DIR", sceneAgent);
    vi.stubEnv("PI_DESKTOP_WORKSPACE_DIR", workspace);
    const module = await import("./picot-config.ts");

    const read = await module.handlePicotConfig("read_super_agent_tasks", {}, {});
    expect(read).toMatchObject({ ok: true, data: { tasks: [{ id: "legacy-task" }] } });
    expect(existsSync(join(sceneAgent, "super-agent", "tasks.json"))).toBe(true);
    await module.handlePicotConfig("write_super_agent_tasks", { tasks: (read as { data: { tasks: unknown[] } }).data.tasks, revision: await taskRevision(module.handlePicotConfig) }, {});
    expect(
      JSON.parse(
        readFileSync(join(workspace, ".zicode", "tasks", "tasks.json"), "utf8"),
      ).tasks[0].id,
    ).toBe("legacy-task");

    const automation = await module.handlePicotConfig(
      "automation_workspace",
      { action: "list" },
      {},
    );
    expect(automation).toMatchObject({
      ok: true,
      data: { workflows: [{ id: "legacy-wf" }] },
    });
  });
});
