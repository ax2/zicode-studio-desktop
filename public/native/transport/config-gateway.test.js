import { describe, expect, it, vi } from "vitest";
import { ConfigGateway } from "./config-gateway.js";

function createHarness() {
  const requests = [];
  const runtime = {
    request: vi.fn((command, target, options) => {
      requests.push({ command, target, options });
      return Promise.resolve({ acceptance: "accepted" });
    }),
  };
  const target = { workspaceId: "w", sessionId: "s", instanceId: "i" };
  const gateway = new ConfigGateway({ runtime, getTarget: () => target });
  return { requests, runtime, gateway, target };
}

function idFromRequest(request) {
  const message = request.command.message;
  return JSON.parse(message.slice("/picot-config ".length)).id;
}

describe("ConfigGateway", () => {
  it("rejects tool-only configuration before sending or creating pending calls", async () => {
    const runtime = { request: vi.fn() };
    const tools = { workspaceId: "w", sessionId: "tools-a", instanceId: "i", runtimeMode: "tools" };
    const gateway = new ConfigGateway({ runtime, getTarget: () => tools });
    await expect(gateway.call("read_memory")).rejects.toThrow("TOOL_SESSION_AI_UNAVAILABLE");
    const ai = new ConfigGateway({ runtime, getTarget: () => ({ ...tools, runtimeMode: "ai" }) });
    await expect(ai.call("write_agent_config", {}, { target: tools })).rejects.toThrow(
      "TOOL_SESSION_AI_UNAVAILABLE",
    );
    expect(runtime.request).not.toHaveBeenCalled();
  });
  it("invokes /picot-config with an idempotency key and resolves on the matching notify", async () => {
    const { requests, gateway, target } = createHarness();
    const promise = gateway.call("list_model_catalog", { foo: 1 });
    expect(requests).toHaveLength(1);
    const { command, options } = requests[0];
    expect(command.type).toBe("prompt");
    expect(command.message.startsWith("/picot-config ")).toBe(true);
    const payload = JSON.parse(command.message.slice("/picot-config ".length));
    expect(payload).toMatchObject({ op: "list_model_catalog", params: { foo: 1 } });
    expect(options.idempotencyKey).toBe(payload.id);

    const consumed = gateway.consumeNotify(
      {
        message: JSON.stringify({ __picotConfig: payload.id, ok: true, data: { providers: [] } }),
      },
      target,
    );
    expect(consumed).toBe(true);
    await expect(promise).resolves.toEqual({ ok: true, data: { providers: [] } });
  });

  it("ignores notifications that are not config responses", () => {
    const { gateway } = createHarness();
    expect(gateway.consumeNotify({ message: "hello world" })).toBe(false);
    expect(gateway.consumeNotify({ message: undefined })).toBe(false);
    expect(gateway.consumeNotify({ message: '{"__picotConfig":123}' })).toBe(false);
  });

  it("swallows config responses even after the caller settled", async () => {
    const { requests, gateway, target } = createHarness();
    const promise = gateway.call("read_agent_config");
    const id = idFromRequest(requests[0]);
    gateway.consumeNotify({ message: JSON.stringify({ __picotConfig: id, ok: true }) }, target);
    await promise;
    // A duplicate/late notify for the same id is still recognized as ours.
    expect(
      gateway.consumeNotify({ message: JSON.stringify({ __picotConfig: id, ok: true }) }, target),
    ).toBe(true);
  });

  it("rejects when the runtime request fails", async () => {
    const target = { workspaceId: "w", sessionId: "s", instanceId: "i" };
    const runtime = { request: vi.fn(() => Promise.reject(new Error("runtime down"))) };
    const gateway = new ConfigGateway({ runtime, getTarget: () => target });
    await expect(gateway.call("list_model_catalog")).rejects.toThrow("runtime down");
  });

  it("times out when no response arrives", async () => {
    vi.useFakeTimers();
    try {
      const { gateway } = createHarness();
      const promise = gateway.call("list_model_catalog", {}, { timeoutMs: 1000 });
      const assertion = expect(promise).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(1000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects when there is no active session target", async () => {
    const runtime = { request: vi.fn() };
    const gateway = new ConfigGateway({ runtime, getTarget: () => null });
    await expect(gateway.call("list_model_catalog")).rejects.toThrow("No active session");
  });
});

it("accepts the original background runtime reply but rejects a forged sibling target", async () => {
  const { requests, gateway, target } = createHarness();
  const promise = gateway.call("finance_paper_accounts", { action: "list" });
  const id = idFromRequest(requests[0]);
  const event = {
    type: "extension_ui_request",
    method: "notify",
    message: JSON.stringify({ __picotConfig: id, ok: true, data: { accounts: ["right"] } }),
  };
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  expect(
    gateway.consumeRuntimeEvent({
      type: "runtime_event",
      target: { ...target, workspaceId: "other" },
      event,
    }),
  ).toBe(true);
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(
    gateway.consumeRuntimeEvent({
      type: "runtime_event",
      target: { ...target, instanceId: "other" },
      event,
    }),
  ).toBe(true);
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(gateway.consumeRuntimeEvent({ type: "runtime_event", target, event })).toBe(true);
  await expect(promise).resolves.toEqual({ ok: true, data: { accounts: ["right"] } });
});

it("tracks only the Host-announced temporary to formal binding for the pending runtime", async () => {
  const temp = {
    workspaceId: "w",
    sessionId: "temporary-123",
    instanceId: "i",
    sceneId: "finance",
  };
  const requests = [];
  const runtime = {
    request: vi.fn((command, target) => {
      requests.push({ command, target });
      return Promise.resolve();
    }),
  };
  const gateway = new ConfigGateway({ runtime, getTarget: () => temp });
  const promise = gateway.call("finance_paper_accounts", { action: "list" });
  const id = idFromRequest(requests[0]);
  gateway.consumeRuntimeEvent({
    type: "runtime_event",
    target: temp,
    event: { type: "session_bound", sessionId: "formal" },
  });
  const event = {
    type: "extension_ui_request",
    method: "notify",
    message: JSON.stringify({ __picotConfig: id, ok: true }),
  };
  expect(gateway.consumeRuntimeEvent({ type: "runtime_event", target: temp, event })).toBe(true);
  expect(
    gateway.consumeRuntimeEvent({
      type: "runtime_event",
      target: { ...temp, sessionId: "formal" },
      event,
    }),
  ).toBe(true);
  await expect(promise).resolves.toEqual({ ok: true });
});

it("routes an actual RuntimeGateway background event to its original config call", async () => {
  const { createInMemoryRuntimeAdapter, RuntimeGateway } = await import("./runtime-gateway.js");
  const adapter = createInMemoryRuntimeAdapter();
  const runtime = new RuntimeGateway(adapter);
  const a = { workspaceId: "w-a", sessionId: "s-a", instanceId: "i-a", sceneId: "finance" };
  const b = { workspaceId: "w-b", sessionId: "s-b", instanceId: "i-b", sceneId: "finance" };
  let visible = a;
  const gateway = new ConfigGateway({ runtime, getTarget: () => visible });
  runtime.subscribe((frame) => gateway.consumeRuntimeEvent(frame, visible));
  const promise = gateway.call(
    "finance_paper_accounts",
    { action: "list" },
    { allowBackground: true },
  );
  const sent = adapter.takeSent();
  const id = JSON.parse(sent.command.message.slice("/picot-config ".length)).id;
  adapter.receive({ type: "runtime_response", requestId: sent.requestId, acceptance: "accepted" });
  visible = b;
  const event = {
    type: "extension_ui_request",
    method: "notify",
    message: JSON.stringify({ __picotConfig: id, ok: true, data: { accounts: ["a"] } }),
  };
  adapter.receive({ type: "runtime_event", target: b, sequence: 1, event });
  adapter.receive({ type: "runtime_event", target: a, sequence: 2, event });
  await expect(promise).resolves.toEqual({ ok: true, data: { accounts: ["a"] } });
});

it("waits for a matching Host binding when a formal-session reply arrives first", async () => {
  const temp = { workspaceId: "w", sessionId: "temporary-1", instanceId: "i", sceneId: "finance" };
  const requests = [];
  const gateway = new ConfigGateway({
    runtime: {
      request: vi.fn((command, target) => {
        requests.push({ command, target });
        return Promise.resolve();
      }),
    },
    getTarget: () => temp,
  });
  const promise = gateway.call("finance_paper_accounts");
  const id = idFromRequest(requests[0]);
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  const event = {
    type: "extension_ui_request",
    method: "notify",
    message: JSON.stringify({ __picotConfig: id, ok: true }),
  };
  expect(
    gateway.consumeRuntimeEvent(
      {
        type: "runtime_event",
        target: { ...temp, sessionId: "formal" },
        event,
      },
      temp,
    ),
  ).toBe(true);
  await Promise.resolve();
  expect(settled).toBe(false);
  gateway.consumeRuntimeEvent({
    type: "runtime_event",
    target: { ...temp, instanceId: "other" },
    event: { type: "session_bound", sessionId: "formal" },
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  gateway.consumeRuntimeEvent({
    type: "runtime_event",
    target: temp,
    event: { type: "session_bound", sessionId: "formal" },
  });
  await expect(promise).resolves.toEqual({ ok: true });
});

it("does not enable background completion for unrelated configuration writes", async () => {
  const { requests, gateway, target } = createHarness();
  const promise = gateway.call("write_agent_config");
  const id = idFromRequest(requests[0]);
  let settled = false;
  void promise.then(() => {
    settled = true;
  });
  const event = {
    type: "extension_ui_request",
    method: "notify",
    message: JSON.stringify({ __picotConfig: id, ok: true }),
  };
  const foreground = { ...target, sessionId: "different", instanceId: "other" };
  expect(gateway.consumeRuntimeEvent({ type: "runtime_event", target, event }, foreground)).toBe(
    true,
  );
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(gateway.consumeRuntimeEvent({ type: "runtime_event", target, event }, target)).toBe(true);
  await expect(promise).resolves.toEqual({ ok: true });
});
