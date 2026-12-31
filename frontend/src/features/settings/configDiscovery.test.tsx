import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { modelChannelPresets } from "../../../../contracts/model-channel-presets";
import { t } from "../../shared/i18n";
import { ConfigTab } from "./ConfigTab";
import { type ConfigGatewayResult, createConfigStore } from "./configStore";

vi.mock("@earendil-works/pi-coding-agent", () => ({
  createAgentSession: vi.fn(),
  ModelRuntime: { create: vi.fn() },
  SessionManager: { inMemory: vi.fn() },
}));

function isolateConfig(root: string, broker: "" | "system") {
  vi.resetModules();
  vi.stubEnv("PI_CODING_AGENT_DIR", join(root, "agent"));
  vi.stubEnv("PI_DESKTOP_DATA_DIR", root);
  vi.stubEnv("PI_DESKTOP_INSTANCE_DIR", join(root, "instance"));
  vi.stubEnv("PI_DESKTOP_WORKSPACE_DIR", root);
  vi.stubEnv("PI_DESKTOP_SCENE_ID", "programming");
  vi.stubEnv("PI_DESKTOP_CREDENTIAL_BROKER", broker);
}

it("retries a loopback catalog without losing channel name, model details, or settings", async () => {
  const root = mkdtempSync(join(tmpdir(), "studio-model-catalog-"));
  const agent = join(root, "agent");
  mkdirSync(agent);
  const requests: string[] = [];
  let acceptCatalog = false;
  const catalog = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`);
    if (!acceptCatalog) {
      response.writeHead(407).end();
    } else {
      response.writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify({ data: [{ id: "fixture-existing" }, { id: "fixture-added" }] }));
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      catalog.once("error", reject);
      catalog.listen(0, "127.0.0.1", resolve);
    });
    const address = catalog.address();
    if (!address || typeof address === "string") throw new Error("Fixture listener missing");
    isolateConfig(root, "");
    const baseUrl = `http://127.0.0.1:${address.port}/v1`;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url !== `${baseUrl}/models`) throw new Error("Fixture permits only its own local catalog");
      return new Promise<Response>((resolve, reject) => {
        const req = httpRequest(url, { method: init.method, headers: init.headers as Record<string, string> }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", chunk => { chunks.push(chunk); });
          res.on("end", () => resolve(new Response(Buffer.concat(chunks).toString("utf8"), { status: res.statusCode })));
        });
        req.on("error", reject);
        req.end();
      });
    });
    const { handlePicotConfig } = await import("../../../../extensions/picot-config");
    const credentials = vi.fn(async () => { throw new Error("No credential access in this fixture"); });
    const ctx = { modelRegistry: {
      getAll: () => [], getAvailable: () => [], getApiKeyForProvider: credentials,
      getProviderAuthStatus: () => ({ configured: false }),
      getProviderDisplayName: (provider: string) => provider,
      refresh: () => undefined,
    } };
    const provider = "loopback-fixture";
    const existing = { id: "fixture-existing", name: "Existing local model", contextWindow: 32000, maxTokens: 1024,
      cost: { input: 1, output: 3, cacheRead: 0.5 }, reasoning: true };
    const created = await handlePicotConfig("save_provider_channel", {
      provider, displayName: "Retain this channel title", api: "openai-completions",
      baseUrl, authHeader: false, models: [existing],
    }, ctx);
    expect(created.ok).toBe(true);
    const settings = join(agent, "settings.json");
    const defaults = JSON.stringify({ defaultProvider: provider, defaultModel: existing.id });
    writeFileSync(settings, defaults);
    expect((await handlePicotConfig("set_model_visibility", { provider, modelId: existing.id, visible: false }, ctx)).ok).toBe(true);
    const visibility = join(agent, "picot-models.json");
    const originalVisibility = readFileSync(visibility, "utf8");
    const config = join(agent, "models.json");
    const original = readFileSync(config, "utf8");

    const store = createConfigStore({ configGateway: {
      call: (op, params) => handlePicotConfig(op, (params ?? {}) as Record<string, unknown>, ctx) as Promise<ConfigGatewayResult>,
    } });
    await store.getState().loadChannels();
    render(<ConfigTab store={store} />);
    const discover = screen.getByRole<HTMLButtonElement>("button", { name: t("Discover models") });
    fireEvent.click(discover);
    expect((await screen.findByRole("alert")).textContent).toMatch(/代理|proxy/i);
    expect(readFileSync(config, "utf8")).toBe(original);

    await waitFor(() => expect(discover.disabled).toBe(false));
    acceptCatalog = true;
    fireEvent.click(screen.getByRole("button", { name: t("Discover models") }));
    await waitFor(() => expect(requests).toEqual(["GET /v1/models", "GET /v1/models"]));
    const name = await screen.findByLabelText<HTMLInputElement>(t("Display name"));
    const displayedName = name.value;
    const form = name.form;
    const details = form?.querySelector<HTMLTextAreaElement>("#provider-channel-model-details");
    if (!form || !details) throw new Error("Discovery editor fields not found");
    const displayedDetails = details.value;
    fireEvent.submit(form);
    await waitFor(() => expect(store.getState().channelEditor).toBeNull());
    const stored = JSON.parse(readFileSync(config, "utf8")).providers[provider];
    expect(stored.displayName).toBe("Retain this channel title");
    expect(displayedName).toBe(stored.displayName);
    expect(JSON.parse(displayedDetails)[existing.id]).toMatchObject({ contextWindow: 32000, cost: { input: 1, output: 3 } });
    expect(stored.models).toEqual([JSON.parse(original).providers[provider].models[0], { id: "fixture-added" }]);
    expect(readFileSync(settings, "utf8")).toBe(defaults);
    expect(readFileSync(visibility, "utf8")).toBe(originalVisibility);
    expect(requests).toEqual(["GET /v1/models", "GET /v1/models"]);
    expect(credentials).not.toHaveBeenCalled();
  } finally {
    cleanup();
    catalog.closeAllConnections();
    await new Promise<void>((resolve) => catalog.close(() => resolve()));
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(root, { recursive: true, force: true });
  }
});

it.each([
  ["腾讯云 Token Plan", "tencent-token-plan-studio", "hy3"],
  ["智谱", "zhipu-studio", "glm-5.4"],
])("offers examples but only submits the typed ID for %s", async (name, provider, example) => {
  const call = vi.fn(async (op: string) => op === "list_provider_channels"
    ? { ok: true, data: { channels: [] } }
    : { ok: false, error: "test rejection" });
  const store = createConfigStore({ configGateway: { call } });
  try {
    await store.getState().loadChannels();
    render(<ConfigTab store={store} />);
    fireEvent.click(screen.getByRole("button", { name: t("Set up {provider}").replace("{provider}", name) }));
    expect(screen.getByText(new RegExp(example))).toBeTruthy();
    const input = screen.getByLabelText(new RegExp(t("Choose or enter a model ID")));
    fireEvent.change(input, { target: { value: "my/custom" } });
    const key = screen.getByLabelText(new RegExp(t("API key"), "i"));
    fireEvent.change(key, { target: { value: "synthetic-placeholder" } });
    if (!key.closest("form")) throw new Error("Missing preset form");
    fireEvent.submit(key.closest("form") as HTMLFormElement);
    await screen.findByText("test rejection");
    expect(call).toHaveBeenCalledWith("configure_provider_preset", expect.objectContaining({
      provider, modelId: "my/custom",
    }), expect.anything());
  } finally {
    cleanup();
  }
});

it.each(["tencent-token-plan-studio", "zhipu-studio"] as const)(
  "rotates only the credential for %s and refuses a custom endpoint under the same ID",
  async provider => {
    const root = mkdtempSync(join(tmpdir(), "studio-manual-channel-"));
    const agent = join(root, "agent");
    const config = join(agent, "models.json");
    const read = (name: string) => readFileSync(join(agent, name), "utf8");
    try {
      mkdirSync(agent);
      isolateConfig(root, "system");
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      const { handlePicotConfig } = await import("../../../../extensions/picot-config");
      const { providerKeyReference } = await import("../../../../extensions/model-channels");
      const models = [
        { id: "custom/primary", name: "Custom", input: ["text"], reasoning: true, contextWindow: 32000,
          maxTokens: 2048, cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.3 } },
        { id: "custom/browser", input: ["text", "image"] },
      ];
      const channel = { ...modelChannelPresets[provider], displayName: "Personal label", models,
        authHeader: true, apiKey: providerKeyReference(provider) };
      writeFileSync(config, JSON.stringify({ providers: { [provider]: channel } }));
      const defaults = JSON.stringify({ defaultProvider: provider, defaultModel: models[0].id });
      writeFileSync(join(agent, "settings.json"), defaults);
      const browser = { provider, modelId: models[1].id };
      const routing = JSON.stringify({ schemaVersion: 1, browser });
      writeFileSync(join(agent, "module-models.json"), routing);
      const available = () => models.map(model => ({ ...model, provider, api: channel.api, baseUrl: channel.baseUrl }));
      const registry = {
        getAll: available, getAvailable: available, getProviderAuthStatus: () => ({ configured: true }),
        getProviderDisplayName: () => channel.displayName, getApiKeyForProvider: vi.fn(),
        authStorage: { set: vi.fn() }, refresh: vi.fn(), streamSimple: vi.fn(),
      };
      const call = (op: string, params = {}) => handlePicotConfig(op, params, { modelRegistry: registry });
      const invoke = vi.fn(async () => null);
      const store = createConfigStore({ invoke, configGateway: {
        call: (op, params) => call(op, params ?? {}) as Promise<ConfigGatewayResult>,
      } });
      expect(await call("set_model_visibility", { provider, modelId: models[0].id, visible: false })).toMatchObject({ ok: true });
      await store.getState().loadChannels();
      store.getState().openChannelPreset(provider);
      expect(store.getState().channelEditor?.modelsText).toBe(models[0].id);
      const apiKey = "synthetic-replacement";
      store.getState().setChannelForm({ apiKey });
      await store.getState().saveChannel();
      expect(store.getState().channelEditor).toBeNull();
      expect(registry.authStorage.set).toHaveBeenCalledExactlyOnceWith(provider, { type: "api_key", key: apiKey });
      expect(invoke).toHaveBeenCalledExactlyOnceWith("store_scene_credential", { sceneId: "programming", provider, secret: apiKey });
      expect(existsSync(join(agent, "auth.json"))).toBe(false);
      expect(JSON.parse(read("models.json")).providers[provider]).toEqual(channel);
      expect(read("settings.json")).toBe(defaults);
      expect(read("module-models.json")).toBe(routing);
      expect(await call("get_module_models")).toMatchObject({ ok: true, data: { browser, effectiveBrowserModel: browser } });
      expect(JSON.parse(read("picot-models.json")).visibility).toEqual({ [provider + "/" + models[0].id]: false });

      const custom = JSON.stringify({ providers: { [provider]: { ...channel, baseUrl: "https://custom.invalid/v1" } } });
      writeFileSync(config, custom);
      await store.getState().loadChannels();
      store.getState().openChannelPreset(provider);
      expect(store.getState().channelEditor).toBeNull();
      expect(await call("configure_provider_preset", { provider, apiKey, modelId: models[0].id,
        expectedRevision: store.getState().channels[0].revision })).toMatchObject({
        ok: false, error: expect.stringContaining("custom endpoint"),
      });
      expect(read("models.json")).toBe(custom);
      expect(registry.authStorage.set).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(registry.getApiKeyForProvider).not.toHaveBeenCalled();
      expect(registry.streamSimple).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.each([
  ["kimi-studio", 404], ["kimi-studio", 405], ["gemini-studio", 404], ["gemini-studio", 405],
] as const)("lets the user explicitly enter a model for %s after HTTP %s", async (provider, status) => {
  const invoke = vi.fn(async () => null);
  const save = vi.fn(async (params: unknown) => (params as { manual?: boolean }).manual
    ? { ok: true } : { ok: false, error: "Model catalog request failed (" + status + ")." });
  const store = createConfigStore({ invoke, configGateway: {
    call: async (op, params) => op === "configure_provider_preset" ? save(params) : { ok: true, data: { channels: [] } },
  } });
  try {
    await store.getState().loadChannels();
    render(<ConfigTab store={store} />);
    fireEvent.click(screen.getByRole("button", { name: t("Set up {provider}").replace("{provider}", modelChannelPresets[provider].displayName) }));
    const key = screen.getByLabelText<HTMLInputElement>(new RegExp(t("API key"), "i"));
    const form = within(key.form!);
    const button = (name: string) => form.getByRole("button", { name: t(name) });
    const manual = () => button("Enter model ID manually");
    fireEvent.change(key, { target: { value: "synthetic-only" } });
    fireEvent.click(button("Save and load models"));
    await screen.findByText(new RegExp(String(status)));
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(manual());
    const model = () => screen.getByLabelText<HTMLInputElement>(new RegExp(t("Enter a model ID")));
    expect(document.activeElement).toBe(model());
    expect(screen.getByText(t("Saving manually does not verify the key or model access."))).toBeTruthy();
    fireEvent.change(model(), { target: { value: "bad id" } });
    fireEvent.click(button("Save"));
    expect(screen.getByText(t("Enter a valid model ID for this channel."))).toBeTruthy();
    expect(save).toHaveBeenCalledTimes(1);
    fireEvent.change(model(), { target: { value: "chosen/chat" } });
    fireEvent.click(button("Back to catalog"));
    fireEvent.click(button("Save and load models"));
    await screen.findByText(new RegExp(String(status)));
    expect(save.mock.calls[1]).toEqual(save.mock.calls[0]);
    expect(invoke).not.toHaveBeenCalled();
    fireEvent.click(manual());
    expect(model().value).toBe("chosen/chat");
    expect(key.value).toBe("synthetic-only");
    fireEvent.click(button("Save"));
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    expect(save).toHaveBeenLastCalledWith({ provider, manual: true, modelId: "chosen/chat", apiKey: "synthetic-only", expectedRevision: "" });
  } finally {
    cleanup();
  }
});

it.each(["Model catalog request failed (401).", "Model catalog request failed (403).", "model_catalog_proxy_unreachable",
  "Model catalog request failed.", "Model catalog request timed out."])("withdraws the manual option on retry after %s", async error => {
  const invoke = vi.fn(async () => null);
  let retry = false;
  const store = createConfigStore({ invoke, configGateway: {
    call: async op => op === "configure_provider_preset"
      ? { ok: false, error: retry ? error : "Model catalog request failed (404)." } : { ok: true, data: { channels: [] } },
  } });
  await store.getState().loadChannels();
  store.getState().openChannelPreset("kimi-studio");
  store.getState().setChannelForm({ apiKey: "synthetic-only" });
  await store.getState().saveChannel();
  expect(store.getState().channelEditor?.catalogFallback).toBe("available");
  retry = true;
  await store.getState().saveChannel();
  expect(store.getState().channelEditor?.catalogFallback).toBeUndefined();
  expect(store.getState().channelEditor?.apiKey).toBe("synthetic-only");
  expect(invoke).not.toHaveBeenCalled();
});

it("keeps the OpenAI credential draft while navigating from a timeout to model proxy settings", async () => {
  const invoke = vi.fn(async () => null);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  let failure = "Model catalog request timed out.";
  const store = createConfigStore({ configGateway: {
    call: async op => op === "configure_provider_preset" ? { ok: false, error: failure } : { ok: true, data: { channels: [] } },
  } });
  try {
    await store.getState().loadChannels();
    store.getState().openChannelPreset("openai-studio");
    render(<ConfigTab store={store} />);
    const key = screen.getByLabelText<HTMLInputElement>(new RegExp(t("API key"), "i"));
    fireEvent.change(key, { target: { value: "synthetic-key" } });
    const submit = () => fireEvent.click(screen.getByRole("button", { name: t("Save and load models") }));
    submit();
    fireEvent.click(await screen.findByRole("button", { name: t("Check model proxy") }));
    const proxy = screen.getByLabelText(t("HTTP proxy address"));
    expect(proxy.closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(proxy);
    expect(key.value).toBe("synthetic-key");
    for (const status of ["401", "403"]) {
      failure = "Model catalog request failed (" + status + ").";
      submit();
      await screen.findByText(new RegExp(status));
      expect(screen.queryByRole("button", { name: t("Check model proxy") })).toBeNull();
    }
    expect(invoke).toHaveBeenCalledExactlyOnceWith("desktop_model_proxy_get");
  } finally {
    cleanup();
    vi.unstubAllGlobals();
  }
});

it("allows replacing an existing preset key and keeps distinct retry errors without writing credentials", async () => {
  const syntheticKey = "synthetic-rejected-key";
  const channel = { provider: "deepseek-studio", baseUrl: "https://api.deepseek.com", api: "openai-completions",
    authHeader: true, revision: "existing-fixture-revision", configured: true };
  const attempts: unknown[] = [];
  const invoke = vi.fn(async () => null);
  const store = createConfigStore({ invoke, configGateway: {
    async call(op, params) {
      if (op === "list_provider_channels") return { ok: true, data: { channels: [channel] } };
      if (op !== "configure_provider_preset") throw new Error("Unexpected network operation");
      attempts.push(params);
      return { ok: false, error: attempts.length === 1 ? "Model catalog request failed (401)." : "model_catalog_proxy_unreachable" };
    },
  } });
  try {
    await store.getState().loadChannels();
    render(<ConfigTab store={store} />);
    fireEvent.click(screen.getByRole("button", { name: t("Set up {provider}").replace("{provider}", "DeepSeek") }));
    const key = screen.getByLabelText<HTMLInputElement>(new RegExp(t("API key"), "i"));
    expect(key.type).toBe("password");
    expect(key.required).toBe(true);
    expect(key.value).toBe("");
    fireEvent.change(key, { target: { value: syntheticKey } });
    const submit = () => screen.getByRole<HTMLButtonElement>("button", { name: t("Save and load models") });
    fireEvent.click(submit());
    await screen.findByText(/401/);
    expect(key.value).toBe(syntheticKey);
    await waitFor(() => expect(submit().disabled).toBe(false));
    fireEvent.click(submit());
    await screen.findByText(t("The model catalog could not connect through the proxy. Check model settings and start a new Pi session after changing the proxy."));
    expect(key.value).toBe(syntheticKey);
    expect(attempts).toEqual(Array.from({ length: 2 }, () => ({
      provider: channel.provider, apiKey: syntheticKey, expectedRevision: channel.revision,
    })));
    expect(invoke).not.toHaveBeenCalled();
    expect(store.getState().channels).toEqual([channel]);
  } finally {
    cleanup();
  }
});
