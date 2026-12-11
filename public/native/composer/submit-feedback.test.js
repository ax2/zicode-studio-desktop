import { expect, it, vi } from "vitest";
import { createSessionStore, reduceSessionState } from "../session/session-store.js";
import { createInMemoryRuntimeAdapter, RuntimeGateway } from "../transport/runtime-gateway.js";
import { resolveComposerInput } from "./slash-commands.js";
import { createComposerSubmitFeedback, dispatchComposerRequest } from "./submit-feedback.js";

it("keeps a rejected send actionable and renders only the Host's acknowledged queue on retry", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const runtime = new RuntimeGateway(adapter);
  const target = { workspaceId: "demo", sessionId: "chat", instanceId: "owned" };
  const notice = document.createElement("span");
  let state = { ...createSessionStore(target), lifecycle: "working" };
  const draft = "Review the selected output";
  const images = [{ mimeType: "image/png", data: "fixture" }];
  let attempt = 0;
  runtime.subscribe((frame) => { state = reduceSessionState(state, frame); });
  const feedback = createComposerSubmitFeedback(notice, ({ altKey }) => {
    const intent = resolveComposerInput(draft, new Map(), { working: state.lifecycle === "working", altKey, images });
    return runtime.request(intent.command, target, { idempotencyKey: String(++attempt) });
  }, () => target);

  const failed = feedback.submit({ altKey: true });
  const first = adapter.takeSent();
  expect(first.command).toEqual({ type: "follow_up", message: draft, images });
  expect(notice.hidden).toBe(true);
  adapter.receive({ requestId: first.requestId, error: { message: "synthetic failure" } });
  await expect(failed).rejects.toThrow("synthetic failure");
  expect(notice.hidden).toBe(false);
  expect(state.queue.followUp).toEqual([]);

  const retried = feedback.submit({ altKey: true });
  const second = adapter.takeSent();
  expect(notice.hidden).toBe(true);
  expect(second.command).toEqual(first.command);
  expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  adapter.receive({ requestId: second.requestId, response: { success: true } });
  adapter.receive({ type: "runtime_event", target, sequence: 1, event: { type: "queue_update", followUp: [draft] } });
  await retried;
  expect(state.queue.followUp).toEqual([draft]);
  expect(notice.hidden).toBe(true);
});

it("shows feedback when the Host rejects the retry from a new instance of the same session", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const runtime = new RuntimeGateway(adapter);
  const notice = document.createElement("span");
  let target = { sceneId: "desk", workspaceId: "demo", sessionId: "chat", instanceId: "old" };
  const command = { type: "prompt", message: "Keep this draft" };
  let attempt = 0;
  const feedback = createComposerSubmitFeedback(notice, (_options, isCurrent) => dispatchComposerRequest({
    target,
    command,
    isCurrent,
    request: (content, destination) => runtime.request(content, destination, { idempotencyKey: String(++attempt) }),
    refresh: async (original) => ({ ...original, instanceId: "rebound" }),
    adopt: (next) => {
      feedback.targetChanged(next);
      target = next;
    },
  }), () => target);

  const pending = feedback.submit({});
  const first = adapter.takeSent();
  adapter.receive({ requestId: first.requestId, error: { message: "UnknownInstance" } });
  let retry;
  await vi.waitFor(() => { retry = adapter.takeSent(); expect(retry).toBeTruthy(); });
  expect(retry.target.instanceId).toBe("rebound");
  expect(retry.command).toEqual(first.command);
  expect(notice.hidden).toBe(true);
  adapter.receive({ requestId: retry.requestId, error: { message: "retry failed" } });
  await expect(pending).rejects.toThrow("retry failed");
  expect(notice.hidden).toBe(false);
});

it("does not surface an older failed submission in the new session", async () => {
  const notice = document.createElement("span");
  let target = { sceneId: "desk", workspaceId: "demo", sessionId: "first", instanceId: "run" };
  let fail;
  const response = new Promise((_, reject) => { fail = reject; });
  const feedback = createComposerSubmitFeedback(notice, () => response, () => target);
  const pending = feedback.submit({});
  const next = { ...target, sessionId: "second" };
  feedback.targetChanged(next);
  target = next;
  fail(new Error("first session failed"));
  await expect(pending).resolves.toBeUndefined();
  expect(notice.hidden).toBe(true);
});

it("does not let a late send failure replace the draft in another conversation", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const runtime = new RuntimeGateway(adapter);
  const notice = document.createElement("span");
  const editor = document.createElement("textarea");
  const firstTarget = { sceneId: "desk", workspaceId: "demo", sessionId: "first", instanceId: "first-run" };
  const secondTarget = { ...firstTarget, sessionId: "second", instanceId: "second-run" };
  let activeTarget = firstTarget;
  const feedback = createComposerSubmitFeedback(notice, async (_options, isCurrent = () => true) => {
    const original = editor.value;
    editor.value = "";
    try {
      await runtime.request({ type: "prompt", message: original }, activeTarget, { idempotencyKey: "first" });
    } catch (error) {
      if (isCurrent()) editor.value = original;
      throw error;
    }
  }, () => activeTarget);
  editor.value = "First draft";
  const pending = feedback.submit({});
  const first = adapter.takeSent();
  feedback.targetChanged(secondTarget);
  activeTarget = secondTarget;
  editor.value = "Second draft";
  adapter.receive({ requestId: first.requestId, error: { message: "Late failure" } });
  await pending.catch(() => {});
  expect(editor.value).toBe("Second draft");
  expect(notice.hidden).toBe(true);
});

it("does not rebind or republish a request after leaving and returning to its original conversation", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const runtime = new RuntimeGateway(adapter);
  const first = { sceneId: "desk", workspaceId: "demo", sessionId: "first", instanceId: "first-run" };
  const other = { ...first, sessionId: "other", instanceId: "other-run" };
  let active = first;
  const refresh = vi.fn();
  const adopt = vi.fn();
  const feedback = createComposerSubmitFeedback(document.createElement("span"), (_options, isCurrent) => dispatchComposerRequest({
    target: active,
    command: { type: "prompt", message: "Only for the original conversation" },
    isCurrent,
    request: (content, destination) => runtime.request(content, destination, { idempotencyKey: "initial" }),
    refresh,
    adopt,
  }), () => active);

  const pending = feedback.submit({});
  const sent = adapter.takeSent();
  expect(sent.target).toEqual(first);
  feedback.targetChanged(other);
  active = other;
  feedback.targetChanged(first);
  active = first;
  adapter.receive({ requestId: sent.requestId, error: { message: "UnknownInstance" } });
  await expect(pending).resolves.toBe(false);
  expect(refresh).not.toHaveBeenCalled();
  expect(adopt).not.toHaveBeenCalled();
  expect(adapter.takeSent()).toBeUndefined();
});

it("does not adopt or retry if navigation happens while refreshing the original instance", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const runtime = new RuntimeGateway(adapter);
  const first = { sceneId: "desk", workspaceId: "demo", sessionId: "first", instanceId: "first-run" };
  const other = { ...first, sessionId: "other", instanceId: "other-run" };
  let active = first;
  let finish;
  const refresh = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const adopt = vi.fn();
  const feedback = createComposerSubmitFeedback(document.createElement("span"), (_options, isCurrent) => dispatchComposerRequest({
    target: active,
    command: { type: "prompt", message: "Keep this in the first session" },
    isCurrent,
    request: (content, destination) => runtime.request(content, destination, { idempotencyKey: "initial" }),
    refresh,
    adopt,
  }), () => active);

  const pending = feedback.submit({});
  const sent = adapter.takeSent();
  adapter.receive({ requestId: sent.requestId, error: { message: "UnknownInstance" } });
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledWith(first));
  feedback.targetChanged(other);
  active = other;
  finish({ ...first, instanceId: "new-first-run" });
  await expect(pending).resolves.toBe(false);
  expect(adopt).not.toHaveBeenCalled();
  expect(adapter.takeSent()).toBeUndefined();
});
