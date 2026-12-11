import { expect, it } from "vitest";
import { createSessionStore, reduceSessionState } from "../session/session-store.js";
import { createInMemoryRuntimeAdapter, RuntimeGateway } from "../transport/runtime-gateway.js";
import { resolveComposerInput } from "./slash-commands.js";
import { createComposerSubmitFeedback } from "./submit-feedback.js";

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
  const feedback = createComposerSubmitFeedback(notice, async () => {
    try {
      await runtime.request(command, target, { idempotencyKey: "first" });
    } catch (error) {
      if (!error.message.includes("UnknownInstance")) throw error;
      const next = { ...target, instanceId: "rebound" };
      feedback.targetChanged(next);
      target = next;
      await runtime.request(command, target, { idempotencyKey: "retry" });
    }
  }, () => target);

  const pending = feedback.submit({});
  const first = adapter.takeSent();
  adapter.receive({ requestId: first.requestId, error: { message: "UnknownInstance" } });
  await Promise.resolve();
  const retry = adapter.takeSent();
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
  await expect(pending).rejects.toThrow("first session failed");
  expect(notice.hidden).toBe(true);
});
