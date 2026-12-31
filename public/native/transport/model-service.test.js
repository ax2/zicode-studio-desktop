import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createAppModels, createBrowserModelAdapter } from "./app-models.js";
import { ConfigGateway } from "./config-gateway.js";
import { modelOperations, createDesktopModelService } from "./model-service.js";

it("scopes session-only keys by scene, app, purpose and exact destination", async () => {
  const invoke=vi.fn(async()=>ok({resolved:{text:{provider:"app-local",fingerprint:"dest"}}}));
  const service=createDesktopModelService(invoke);
  await service("save_studio_model",{module:"notes",preferences:{kind:"text",choice:{mode:"local"},key:"fixture-secret"}},"writing");
  expect(JSON.stringify(invoke.mock.calls)).not.toContain("fixture-secret");
  for (const [scene,module,purpose,id] of [["other","notes","text","dest"],["writing","mail","text","dest"],
    ["writing","notes","image","dest"],["writing","notes","text","other"]]) {
    await service("studio_model_request",{module,purpose,expectedModelFingerprint:id},scene);
  }
  expect(JSON.stringify(invoke.mock.calls)).not.toContain("fixture-secret");
  await service("studio_model_request",{module:"notes",expectedModelFingerprint:"dest"},"writing");
  expect(invoke.mock.lastCall[1].params.sessionKey).toBe("fixture-secret");
});

const tools = { workspaceId: "w", sessionId: "tools-a", instanceId: "i", sceneId: "writing" };
const ok = data => ({ ok: true, data });

describe("desktop model transport", () => {
  it("keeps the worker and native operation list in sync", () => {
    const names = JSON.parse(readFileSync("contracts/studio-model-operations.json", "utf8"));
    expect([...modelOperations]).toEqual(names);
  });

  it("uses the desktop service for every model operation even with no session", async () => {
    const runtime = { request: vi.fn() };
    const invoke = vi.fn(async () => ok({}));
    const gateway = new ConfigGateway({ runtime, getTarget: () => null, invoke });
    for (const op of modelOperations) {
      await gateway.call(op);
      expect(invoke).toHaveBeenLastCalledWith("desktop_model_config", { op, params: {}, sceneId: "programming" });
    }
    expect(runtime.request).not.toHaveBeenCalled();
    await expect(gateway.call("write_project_profile")).rejects.toThrow("No active session");
  });

  it("batches only simultaneous reads in the same scene and discards failed batches", async () => {
    const runtime = { request: vi.fn() };
    const invoke = vi.fn(async (_name, { sceneId, op }) => ok(op === "read_studio_settings"
      ? { list_model_catalog: ok(sceneId), list_studio_models: ok("default") } : sceneId));
    const gateway = new ConfigGateway({ runtime, getTarget: () => tools, invoke });
    const load = () => Promise.all([
      gateway.call("list_model_catalog"),
      gateway.call("list_studio_models", { module: "studio" }),
      gateway.call("list_model_catalog", {}, { target: { ...tools, sceneId: "programming" } }),
    ]);
    expect(await load()).toEqual([ok("writing"), ok("default"), ok("programming")]);
    expect(invoke).toHaveBeenCalledTimes(2);
    invoke.mockRejectedValueOnce(new Error("offline"));
    await expect(load()).rejects.toThrow("offline");
    expect(await gateway.call("list_model_catalog")).toEqual(ok("writing"));
    await expect(gateway.call("list_memories")).rejects.toThrow("TOOL_SESSION_AI_UNAVAILABLE");
    expect(runtime.request).not.toHaveBeenCalled();
  });
});

const model = { provider: "test", modelId: "alpha", name: "Alpha", supportsImages: false, fingerprint: "f" };
const ref = { provider: "test", modelId: "alpha" };
const request = { prompt: "ok", revision: "r", fingerprint: "f", confirmed: true };
const list = { revision: "r", selection: null, effective: model, models: [model] };
function setup() {
  const state = { target: tools, active: true };
  const reply = { ...model, apiKey: "must not pass", baseUrl: "internal" };
  const call = vi.fn(async op => ok(op === "studio_model_request"
    ? { text: "response", model: reply, inherited: true, usage: { input: 1, private: true }, raw: "private" }
    : { ...list, effective: reply, models: [reply], bindings: {} }));
  const gateway = { standaloneModels: true, call };
  const app = createAppModels("mail", {
    gateway, getTarget: () => state.target, openSettings: vi.fn(), isActive: () => state.active,
  });
  return { call, app, state, gateway };
}

describe("application model capability", () => {
  it("keeps text and image selections separate for blog", async () => {
    const { gateway, call, app } = setup();
    expect(app.imageV1).toBeUndefined();
    const visual = createAppModels("visual-assets", {gateway,getTarget:()=>tools,isActive:()=>true});
    await visual.imageV1.load();
    await visual.imageV1.request(request);
    expect(call).toHaveBeenLastCalledWith("studio_model_request",
      expect.objectContaining({module:"visual-assets",purpose:"image",prompt:"ok"}),{target:tools});
    const blog = createAppModels("blog", { gateway, getTarget: () => tools, isActive: () => true });
    await blog.imageV1.load();
    await blog.imageV1.request(request);
    expect(call).toHaveBeenLastCalledWith("studio_model_request",
      expect.objectContaining({ module: "blog", purpose: "image", prompt: "ok" }), { target: tools });
    await expect(blog.request(request)).rejects.toThrow("config_changed");
  });
  it("binds the module, exposes only public data, and strips unknown fields from selections", async () => {
    const { app, call } = setup();
    expect(await app.load()).toEqual(list);
    await app.select({ ...ref, endpoint: "no" }, "r");
    expect(call).toHaveBeenLastCalledWith("save_studio_model",
      { module: "mail", selection: ref, expectedRevision: "r" }, { target: tools });
    expect(await app.request({ ...request, module: "blog" })).toEqual({
      text: "response", model, inherited: true, usage: { input: 1 },
    });
    expect(call.mock.lastCall[1].module).toEqual("mail");
  });

  it("requires an explicit send and a current scene, revision, model and active app", async () => {
    const { app, call, state } = setup();
    await app.load();
    await expect(app.request({ ...request, confirmed: false })).rejects.toThrow("confirmation_required");
    await expect(app.request({ ...request, fingerprint: "older" })).rejects.toThrow("config_changed");
    state.active = false;
    await expect(app.request(request)).rejects.toThrow("confirmation_required");
    state.active = true;
    state.target = { ...tools, sceneId: "other" };
    await expect(app.select(null, "r")).rejects.toThrow("config_changed");
    await expect(app.request(request)).rejects.toThrow("config_changed");
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("cancels by the original request id and never returns the late response", async () => {
    const { app, call } = setup();
    await app.load();
    const ctrl = new AbortController();
    const pending = app.request({ ...request, signal: ctrl.signal });
    ctrl.abort();
    await expect(pending).rejects.toThrow("request_cancelled");
    await expect(app.request({ ...request, signal: ctrl.signal })).rejects.toThrow("request_cancelled");
    expect(call).toHaveBeenCalledTimes(3);
    expect(call).toHaveBeenLastCalledWith("cancel_studio_model_request",
      { module: "mail", requestId: call.mock.calls[1][1].requestId }, { target: tools });
  });

  it("the browser adapter cannot forward administrative commands", async () => {
    const { gateway, call } = setup();
    const browser = createBrowserModelAdapter(gateway, vi.fn());
    await expect(browser.call("write_models_config", {})).rejects.toThrow("operation_invalid");
    expect(call).not.toHaveBeenCalled();
    await browser.call("get_module_models", {});
    expect(call).toHaveBeenCalledTimes(1);
    expect(createAppModels("mail", { gateway: {} })).toBeUndefined();
  });
});
