import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { ConfigTab } from "./ConfigTab";
import { type ConfigGatewayLike, type ConfigGatewayResult, createConfigStore } from "./configStore";

function makeGateway(overrides: Record<string, unknown> = {}): {
  gateway: ConfigGatewayLike;
  calls: Array<{ op: string; params?: unknown }>;
} {
  const calls: Array<{ op: string; params?: unknown }> = [];
  const gateway: ConfigGatewayLike = {
    async call(op, params) {
      calls.push({ op, params });
      const handler = overrides[op];
      if (typeof handler === "function") {
        return (handler as (p: unknown) => Promise<ConfigGatewayResult>)(params);
      }
      return { ok: true, data: {} };
    },
  };
  return { gateway, calls };
}

afterEach(cleanup);

describe("settings config store", () => {
  it("loads models from a preset on save, keeps failed input for retry, and uses the vault only on success", async () => {
    let successful = false;
    const { gateway, calls } = makeGateway({
      list_provider_channels: async () => ({ ok: true, data: { channels: [] } }),
      configure_provider_preset: async () => successful
        ? { ok: true }
        : { ok: false, error: "Model catalog request failed (401)." },
    });
    const invoke = vi.fn(async () => null);
    const store = createConfigStore({ configGateway: gateway, invoke });
    await store.getState().loadChannels();
    store.getState().openChannelPreset("openrouter-studio");
    store.getState().setChannelForm({ apiKey: "synthetic-preset-key" });
    await store.getState().saveChannel();
    expect(store.getState().channelEditorError).toContain("401");
    expect(store.getState().channelEditor?.apiKey).toBe("synthetic-preset-key");
    expect(invoke).not.toHaveBeenCalled();
    successful = true;
    await store.getState().saveChannel();
    expect(calls.filter(({ op }) => op === "configure_provider_preset")).toEqual([
      { op: "configure_provider_preset", params: { provider: "openrouter-studio", apiKey: "synthetic-preset-key", expectedRevision: "" } },
      { op: "configure_provider_preset", params: { provider: "openrouter-studio", apiKey: "synthetic-preset-key", expectedRevision: "" } },
    ]);
    expect(invoke).toHaveBeenCalledExactlyOnceWith("store_scene_credential", {
      sceneId: "programming", provider: "openrouter-studio", secret: "synthetic-preset-key",
    });
    expect(store.getState().channelEditor).toBeNull();
  });


  it("reports a saved preset whose runtime credential must be reloaded", async () => {
    const { gateway } = makeGateway({
      list_provider_channels: async () => ({ ok: true, data: { channels: [] } }),
      configure_provider_preset: async () => ({ ok: true, data: { credentialPending: true } }),
    });
    const invoke = vi.fn(async () => null);
    const store = createConfigStore({ configGateway: gateway, invoke });
    await store.getState().loadChannels();
    store.getState().openChannelPreset("openai-studio");
    store.getState().setChannelForm({ apiKey: "synthetic-preset-key" });
    await store.getState().saveChannel();
    expect(store.getState().channelEditor).toBeNull();
    expect(store.getState().channelError).toBe(t("Channel and system credential saved. Reopen this conversation to reload the API key."));
    expect(invoke).toHaveBeenCalledOnce();
  });

  it("loads a legacy empty gateway without syncing and only refreshes its catalog on request", async () => {
    const channel = { provider: "qveris", builtIn: true, catalogSync: "qveris" as const, configured: true, models: [] };
    const { gateway, calls } = makeGateway({ list_provider_channels: async () => ({ ok: true, data: { channels: [channel] } }) });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadChannels();
    expect(calls.map((call) => call.op)).toEqual(["list_provider_channels"]);
    await store.getState().syncChannel(channel);
    expect(calls.filter((call) => call.op === "sync_qveris_models")).toHaveLength(1);
    expect(store.getState().syncingChannel).toBeNull();
  });

  it("retains visible catalog-sync errors and does not retry automatically", async () => {
    const { gateway, calls } = makeGateway({ sync_qveris_models: async () => ({ ok: false, error: "Model channel changed while syncing. Refresh and try again." }) });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().syncChannel({ provider: "qveris", catalogSync: "qveris" });
    expect(store.getState().channelError).toBeTruthy();
    expect(calls).toHaveLength(1);
    expect(store.getState().syncingChannel).toBeNull();
  });
  it("preserves an explicitly unauthenticated local channel when editing and saving", async () => {
    const { gateway, calls } = makeGateway({ list_provider_channels: async () => ({ ok: true, data: { channels: [] } }), list_model_catalog: async () => ({ ok: true, data: { providers: [] } }) });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().openChannelEditor({ provider: "local", revision: "channel-read", baseUrl: "http://127.0.0.1:11434/v1", api: "openai-completions", authHeader: false, models: [{ id: "local-model" }] });
    expect(store.getState().channelEditor?.authHeader).toBe(false);
    await store.getState().saveChannel();
    expect(calls.find((call) => call.op === "save_provider_channel")?.params).toMatchObject({ provider: "local", authHeader: false, apiKey: "" });
  });

  it("loads the model catalog into providers", async () => {
    const { gateway, calls } = makeGateway({
      list_model_catalog: async () => ({
        ok: true,
        data: { providers: [{ provider: "openai", displayName: "OpenAI", configured: true }] },
      }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadApiKeys();
    expect(store.getState().apiStatus).toBe("ready");
    expect(store.getState().providers[0].provider).toBe("openai");
    expect(calls.some((call) => call.op === "list_model_catalog")).toBe(true);
  });

  it("reports catalog load errors with a retry state", async () => {
    const { gateway } = makeGateway({
      list_model_catalog: async () => ({ ok: false, error: "catalog down" }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadApiKeys();
    expect(store.getState().apiStatus).toBe("error");
    expect(store.getState().apiError).toBe("catalog down");
  });

  it("localizes a closed Pi runtime in the catalog error", async () => {
    const { gateway } = makeGateway({
      list_model_catalog: async () => ({
        ok: false,
        error: "Pi RPC request failed: ProcessClosed",
      }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadApiKeys();
    expect(store.getState().apiStatus).toBe("error");
    expect(store.getState().apiError).toBe(
      "Pi 运行时连接已断开。请重试或新建一个会话。",
    );
  });

  it("localizes a closed Pi runtime in the channel error", async () => {
    const { gateway } = makeGateway({
      list_provider_channels: async () => ({
        ok: false,
        error: "Pi RPC request failed: ProcessClosed",
      }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadChannels();
    expect(store.getState().channelStatus).toBe("error");
    expect(store.getState().channelError).toBe(
      "Pi 运行时连接已断开。请重试或新建一个会话。",
    );
  });

  it("summarizes provider health over visible models only", async () => {
    const { gateway } = makeGateway({
      list_model_catalog: async () => ({
        ok: true,
        data: {
          providers: [
            {
              provider: "openai",
              displayName: "OpenAI",
              configured: true,
              models: [
                {
                  id: "ok",
                  name: "OK",
                  available: true,
                  visible: true,
                  health: { status: "healthy", latencyMs: 100 },
                },
                {
                  id: "broken",
                  name: "Broken",
                  available: true,
                  visible: true,
                  health: { status: "unhealthy", error: "boom" },
                },
                {
                  id: "alias",
                  name: "Hidden alias",
                  available: true,
                  visible: false,
                  health: { status: "unhealthy", error: "model_not_found" },
                },
              ],
            },
          ],
        },
      }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadApiKeys();
    render(<ConfigTab store={store} />);

    const summary = document.querySelector(".api-key-row-summary")?.textContent || "";
    const counts = (summary.match(/\d+/g) || []).slice(0, 3);
    expect(counts).toEqual(["2", "1", "1"]);
  });

  it("stores an API key through the gateway and refreshes dependent panels", async () => {
    const { gateway, calls } = makeGateway({
      set_api_key: async () => ({ ok: true }),
      list_model_catalog: async () => ({
        ok: true,
        data: { providers: [{ provider: "openai", configured: true }] },
      }),
      list_provider_channels: async () => ({ ok: true, data: { channels: [] } }),
      read_models_config: async () => ({ ok: true, data: { content: "{}", path: "/m.json" } }),
    });
    const onModelConfigurationChanged = vi.fn();
    const store = createConfigStore({
      configGateway: gateway,
      onModelConfigurationChanged,
      invoke: vi.fn(async () => ({ configured: true, prefix: "sk-" })),
    });
    await store.getState().loadApiKeys();
    await store.getState().openApiKeyEditor(store.getState().providers[0]);
    store.getState().setApiKeyInput("sk-test");
    await store.getState().saveApiKey();
    expect(calls.some((call) => call.op === "set_api_key")).toBe(true);
    expect(store.getState().editingProvider).toBeNull();
    expect(onModelConfigurationChanged).toHaveBeenCalled();
  });

  it("rejects an empty API key without calling the gateway", async () => {
    const { gateway, calls } = makeGateway({});
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().openApiKeyEditor({ provider: "openai" });
    await store.getState().saveApiKey();
    expect(store.getState().apiKeyError).toBeTruthy();
    expect(calls.some((call) => call.op === "set_api_key")).toBe(false);
  });

  it("loads provider channels and opens the editor with existing values", async () => {
    const { gateway } = makeGateway({
      list_provider_channels: async () => ({
        ok: true,
        data: {
          channels: [
            { provider: "team-proxy", baseUrl: "https://proxy/v1", api: "openai-completions", models: [{ id: "gpt-5.2" }] },
          ],
        },
      }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadChannels();
    expect(store.getState().channels).toHaveLength(1);
    await store.getState().openChannelEditor(store.getState().channels[0]);
    const form = store.getState().channelEditor;
    expect(form?.provider).toBe("team-proxy");
    expect(form?.modelsText).toBe("gpt-5.2");
  });

  it("validates that a new channel has at least one model", async () => {
    const { gateway, calls } = makeGateway({});
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().openChannelEditor(null);
    store.getState().setChannelForm({ api: "anthropic-messages" });
    await store.getState().saveChannel();
    expect(store.getState().channelEditorError).toBe("Add at least one model ID.");
    expect(calls.some((call) => call.op === "save_provider_channel")).toBe(false);
  });

  it("saves a provider channel and refreshes the scene configuration", async () => {
    const { gateway, calls } = makeGateway({
      save_provider_channel: async () => ({ ok: true }),
      list_provider_channels: async () => ({ ok: true, data: { channels: [] } }),
      list_model_catalog: async () => ({ ok: true, data: { providers: [] } }),
      read_models_config: async () => ({ ok: true, data: { content: "{}", path: "/m.json" } }),
    });
    const onModelConfigurationChanged = vi.fn();
    const store = createConfigStore({ configGateway: gateway, onModelConfigurationChanged });
    await store.getState().openChannelEditor(null);
    store.getState().setChannelForm({
      provider: "team-proxy",
      baseUrl: "https://proxy/v1",
      api: "openai-completions",
      modelsText: "gpt-5.2",
    });
    await store.getState().saveChannel();
    expect(calls.some((call) => call.op === "save_provider_channel")).toBe(true);
    expect(store.getState().channelEditor).toBeNull();
    expect(onModelConfigurationChanged).toHaveBeenCalled();
  });

  it("loads and saves the inline agent config editor", async () => {
    const { gateway, calls } = makeGateway({
      read_agent_config: async () => ({ ok: true, data: { content: '{"model":"gpt"}', path: "/a.json" } }),
      write_agent_config: async () => ({ ok: true }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadConfigEditor();
    expect(store.getState().configEditor.content).toContain('"model"');
    await store.getState().saveConfigEditor();
    expect(calls.some((call) => call.op === "write_agent_config")).toBe(true);
    expect(store.getState().configEditor.message?.tone).toBe("ok");
  });

  it("validates the models editor JSON before saving", async () => {
    const { gateway, calls } = makeGateway({});
    const store = createConfigStore({ configGateway: gateway });
    store.setState({ modelsEditor: { content: "not json", revision: "models-read", path: "", loading: false, message: null, saving: false } });
    await store.getState().saveModelsEditor();
    expect(store.getState().modelsEditor.message?.message).toContain("JSON");
    expect(calls.some((call) => call.op === "write_models_config")).toBe(false);
  });

  it("rejects a non-object agent config before saving", async () => {
    const { gateway, calls } = makeGateway({});
    const store = createConfigStore({ configGateway: gateway });
    store.setState({ configEditor: { content: '"hello"', path: "", loading: false, message: null, saving: false } });
    await store.getState().saveConfigEditor();
    expect(store.getState().configEditor.message?.message).toContain("JSON");
    expect(calls.some((call) => call.op === "write_agent_config")).toBe(false);
  });

  it("inserts the models example after confirmation", async () => {
    const { gateway } = makeGateway({});
    const store = createConfigStore({ configGateway: gateway, confirmImpl: () => true });
    store.getState().insertModelsExample();
    expect(store.getState().modelsEditor.content).toContain("ollama");
  });

  it("updates the scene context on setTarget", () => {
    const { gateway } = makeGateway({});
    const store = createConfigStore({ configGateway: gateway, getTarget: () => ({ sceneId: "programming" }) });
    store.getState().setTarget({ sceneId: "finance" });
    expect(store.getState().sceneId).toBe("finance");
    expect(store.getState().sceneName).toBe("Finance");
  });
});

describe("settings config React tab", () => {
  it("renders providers, channels, and inline editors from the store", async () => {
    const { gateway } = makeGateway({
      list_model_catalog: async () => ({
        ok: true,
        data: {
          providers: [
            {
              provider: "openai",
              displayName: "OpenAI",
              configured: true,
              models: [{ id: "gpt-5.2", available: true, visible: true }],
            },
          ],
        },
      }),
      list_provider_channels: async () => ({
        ok: true,
        data: { channels: [{ provider: "team-proxy", baseUrl: "https://proxy/v1", api: "openai-completions" }] },
      }),
      read_agent_config: async () => ({ ok: true, data: { content: "{}", path: "/a.json" } }),
      read_models_config: async () => ({ ok: true, data: { content: "{}", path: "/m.json" } }),
    });
    const store = createConfigStore({ configGateway: gateway });
    await store.getState().loadApiKeys();
    await store.getState().loadChannels();
    await store.getState().loadConfigEditor();
    await store.getState().loadModelsEditor();
    render(<ConfigTab store={store} />);
    expect(screen.getAllByText("OpenAI")).toHaveLength(2);
    expect(screen.getByText("team-proxy")).toBeTruthy();
    const presets = screen.getByRole("group", { name: t("Model channel presets") });
    expect(within(presets).getAllByRole("button").map((button) => button.textContent)).toEqual([
      "OpenAI", "DeepSeek", "腾讯云 Token Plan", "Google Gemini", "OpenRouter", "Kimi", "智谱",
    ]);
    expect(document.getElementById("inline-config-textarea")).toBeTruthy();
    expect(document.getElementById("inline-models-textarea")).toBeTruthy();
    expect(document.querySelector(".api-model-row")?.getAttribute("data-model-id")).toBe("gpt-5.2");
  });
});

describe("settings provider filter", () => {

  function renderProviders() {
    const { gateway, calls } = makeGateway();
    const store = createConfigStore({ configGateway: gateway });
    store.setState({
      apiStatus: "ready",
      providers: [
        { provider: "unconfigured", displayName: "Gamma 网络", configured: false },
        { provider: "alpha", displayName: "Alpha", configured: true },
        { provider: "beta", displayName: "Beta", configured: true },
      ],
    });
    const view = render(<ConfigTab store={store} />);
    return { view, calls };
  }

  it("uses one list for configured, all, matching, and empty states", () => {
    const { view, calls } = renderProviders();
    const search = view.getByRole("searchbox");
    const toggle = view.container.querySelector("#provider-auth-show-all");
    if (!(toggle instanceof HTMLButtonElement)) throw new Error("Provider filter toggle missing");
    const names = () => Array.from(view.container.querySelectorAll(".api-key-row-name"), (row) => row.textContent);

    expect(names()).toEqual(["Alpha", "Beta"]);
    fireEvent.click(toggle);
    expect(names()).toEqual(["Alpha", "Beta", "Gamma 网络"]);
    fireEvent.click(toggle);
    expect(names()).toEqual(["Alpha", "Beta"]);

    fireEvent.change(search, { target: { value: "  网络  " } });
    expect(names()).toEqual(["Gamma 网络"]);
    fireEvent.change(search, { target: { value: "  UNCONFIGURED  " } });
    expect(names()).toEqual(["Gamma 网络"]);
    fireEvent.change(search, { target: { value: "no-match" } });
    expect(names()).toEqual([]);
    expect(view.getByText(t("No matches"))).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    expect(names()).toEqual(["Alpha", "Beta"]);
    expect(calls).toEqual([]);
  });

  it("keeps edited input when the provider is filtered out and back in", () => {
    const { view, calls } = renderProviders();
    const search = view.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "gamma" } });
    const setKey = view.container.querySelector('[data-provider="unconfigured"] .api-key-row-actions button');
    if (!setKey) throw new Error("Synthetic provider is missing its action");
    fireEvent.click(setKey);
    const password = view.container.querySelector(".api-key-editor input");
    if (!(password instanceof HTMLInputElement)) throw new Error("Credential editor missing");
    fireEvent.change(password, { target: { value: "local-fixture-input" } });
    fireEvent.change(search, { target: { value: "beta" } });
    expect(view.container.querySelector(".api-key-editor input")).toBeNull();
    fireEvent.change(search, { target: { value: "gamma" } });
    const reopened = view.container.querySelector(".api-key-editor input");
    if (!(reopened instanceof HTMLInputElement)) throw new Error("Credential editor was discarded");
    expect(reopened.value).toBe("local-fixture-input");
    fireEvent.keyDown(reopened, { key: "Escape" });
    expect(view.container.querySelector(".api-key-editor input")).toBeNull();
    expect(calls).toEqual([]);
  });
});

describe("model discovery while changing channels", () => {
  const channel = { provider: "fixture", catalogSync: "openai" as const, configured: true, revision: "old",
    api: "openai-completions", baseUrl: "https://fixture.invalid/v1", models: [{ id: "old" }] };
  const response = { ok: true, data: { channel, revision: "found", models: ["new"] } };
  const setup = async () => {
    const requests: Array<(result: ConfigGatewayResult) => void> = [];
    const { gateway, calls } = makeGateway({
      list_provider_channels: async () => ({ ok: true, data: { channels: [channel] } }),
      discover_provider_models: () => new Promise<ConfigGatewayResult>(resolve => requests.push(resolve)),
    });
    const invoke = vi.fn(async () => null);
    const store = createConfigStore({ configGateway: gateway, invoke });
    await store.getState().loadChannels();
    return { store, requests, calls, invoke };
  };

  it.each([true, false])("preserves the selected preset after late discovery (success: %s)", async success => {
    const { store, requests, calls, invoke } = await setup();
    render(<ConfigTab store={store} />);
    fireEvent.click(screen.getByRole("button", { name: t("Discover models") }));
    fireEvent.click(screen.getByRole("button", { name: t("Set up {provider}").replace("{provider}", "DeepSeek") }));
    const input = screen.getByLabelText<HTMLInputElement>(new RegExp(t("API key"), "i"));
    fireEvent.change(input, { target: { value: "synthetic-input" } });
    await act(async () => requests[0](success ? response : { ok: false, error: "catalog failed" }));
    expect(store.getState().channelEditor?.preset).toBe("deepseek-studio");
    expect(store.getState().channelError).toBeNull();
    expect(input.isConnected).toBe(true);
    expect(input.value).toBe("synthetic-input");
    expect(invoke).not.toHaveBeenCalled();
    expect(calls.map(call => call.op)).toEqual(["list_provider_channels", "discover_provider_models"]);
  });

  it("keeps the next discovery busy when the abandoned request completes", async () => {
    const { store, requests } = await setup();
    const first = store.getState().syncChannel(channel);
    store.getState().duplicateChannel(channel);
    store.getState().closeChannelEditor();
    const retry = store.getState().syncChannel(channel);
    expect(requests).toHaveLength(2);
    requests[0](response);
    await first;
    expect(store.getState().channelEditor).toBeNull();
    expect(store.getState().syncingChannel).toBe(channel.provider);
    requests[1](response);
    await retry;
    expect(store.getState().syncingChannel).toBeNull();
    expect(store.getState().channelEditor).toMatchObject({ modelsText: "old\nnew", expectedRevision: "found" });
  });

  it("keeps reviewed models when an older discovery finishes after a successful retry", async () => {
    const { store, requests } = await setup();
    const first = store.getState().syncChannel(channel);
    await store.getState().openChannelEditor(null);
    store.getState().closeChannelEditor();
    const retry = store.getState().syncChannel(channel);
    requests[1](response);
    await retry;
    store.getState().setChannelForm({ modelsText: "reviewed" });
    requests[0]({ ok: true, data: { channel, revision: "stale", models: ["stale"] } });
    await first;
    expect(store.getState().channelEditor).toMatchObject({ modelsText: "reviewed", expectedRevision: "found" });
    expect(store.getState().syncingChannel).toBeNull();
  });

  it("ignores discovery when the user opens a new editor during the prefix lookup", async () => {
    const { store, requests, invoke } = await setup();
    let finish!: () => void;
    invoke.mockImplementationOnce(() => new Promise<null>(resolve => { finish = () => resolve(null); }));
    const first = store.getState().syncChannel(channel);
    requests[0](response);
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
    await store.getState().openChannelEditor(null);
    store.getState().setChannelForm({ provider: "draft" });
    finish();
    await first;
    expect(store.getState().channelEditor?.provider).toBe("draft");
    expect(store.getState().channelEditorNotice).toBeNull();
  });
});
