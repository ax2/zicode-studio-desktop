// Client for the ZiCode Studio Desktop Configuration data plane.
//
// Desktop models use a separate local service. Other operations and older hosts are
// served by the `picot-config` command registered in the picot-bridge
// extension. We invoke it by sending a native RPC `prompt` of the form
// `/picot-config <json>` — extension commands execute immediately without
// hitting the LLM or session history. The handler returns its result through
// `ctx.ui.notify(JSON)`, which arrives here as a `notify` extension-UI event.
// We correlate requests and responses by a per-call id.
//
// `consumeRuntimeEvent(frame)` handles replies from foreground and background
// sessions and returns true for config notifications that should not be rendered.

import { randomId } from "../utils/random-id.js";
import { isToolSession } from "./chat-session.js";
import { createDesktopModelService, modelOperations } from "./model-service.js";

const DEFAULT_TIMEOUT_MS = 30_000;

export class ConfigGateway {
  #runtime;
  #getTarget;
  #models;
  #pending = new Map();

  constructor({ runtime, getTarget, invoke }) {
    this.#runtime = runtime;
    this.#getTarget = getTarget;
    this.#models = invoke ? createDesktopModelService(invoke) : null;
  }

  get standaloneModels() { return Boolean(this.#models); }

  // A fixed target keeps multi-step credential and configuration writes in
  // the scene where the user started them, even if the visible scene changes.
  // Resolves with the handler payload
  // `{ ok: boolean, data?, error? }`. Rejects only on transport/timeout errors.
  call(
    op,
    params = {},
    { timeoutMs = DEFAULT_TIMEOUT_MS, target: fixedTarget, allowBackground = false } = {},
  ) {
    const selected = fixedTarget ?? this.#getTarget();
    const target = selected ? { ...selected } : null;
    if (this.#models && modelOperations.has(op)) {
      return this.#models(op, params, target?.sceneId || "programming");
    }
    if (!target) return Promise.reject(new Error("No active session for configuration request"));
    if (isToolSession(target)) {
      return Promise.reject(
        new Error("TOOL_SESSION_AI_UNAVAILABLE: Open an AI session to change AI configuration"),
      );
    }
    const id = `cfg-${randomId()}`;
    const message = `/picot-config ${JSON.stringify({ id, op, params })}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error(`Configuration request "${op}" timed out`));
      }, timeoutMs);
      this.#pending.set(id, { resolve, reject, timer, target, allowBackground });
      this.#runtime
        .request({ type: "prompt", message }, target, { idempotencyKey: id })
        .catch((error) => {
          const pending = this.#pending.get(id);
          if (!pending) return;
          clearTimeout(pending.timer);
          this.#pending.delete(id);
          reject(error);
        });
    });
  }

  // Runtime events carry their source from the Host, including background sessions.
  // Rebind only the Host-announced transition of this exact temporary instance.
  consumeRuntimeEvent(frame, foreground = frame?.target) {
    const source = frame?.target;
    if (frame?.type !== "runtime_event" || !source) return false;
    if (
      frame.event?.type === "session_bound" &&
      source.sessionId?.startsWith("temporary-") &&
      typeof frame.event.sessionId === "string" &&
      frame.event.sessionId &&
      !frame.event.sessionId.startsWith("temporary-")
    ) {
      for (const pending of this.#pending.values()) {
        if (sameTarget(pending.target, source)) {
          pending.target = { ...pending.target, sessionId: frame.event.sessionId };
          if (pending.early && sameTarget(pending.target, pending.early.source)) {
            const foreground = sameTarget(pending.early.foreground, source)
              ? pending.target
              : pending.early.foreground;
            this.consumeNotify(pending.early.request, pending.early.source, foreground);
          }
        }
      }
      return false;
    }
    if (frame.event?.type !== "extension_ui_request" || frame.event.method !== "notify")
      return false;
    return this.consumeNotify(frame.event, source, foreground);
  }

  consumeNotify(request, source, foreground = source) {
    const message = request?.message;
    if (typeof message !== "string" || !message.includes("__picotConfig")) return false;
    let payload;
    try {
      payload = JSON.parse(message);
    } catch {
      return false;
    }
    const id = payload?.__picotConfig;
    if (typeof id !== "string") return false;
    const pending = this.#pending.get(id);
    if (!pending) return true;
    const foregroundBinding =
      sameTarget(pending.target, foreground) &&
      foreground.sessionId.startsWith("temporary-") &&
      source?.sessionId &&
      !source.sessionId.startsWith("temporary-") &&
      sameOwner(foreground, source);
    if (!sameTarget(source, foreground) && !foregroundBinding && !pending.allowBackground)
      return true;
    if (!sameTarget(pending.target, source)) {
      // The Host sequences binding before subsequent events, but the two
      // producers may deliver the formal reply first. Wait for the actual
      // binding event; never accept an unannounced session change.
      if (
        pending.target.sessionId?.startsWith("temporary-") &&
        source?.sessionId &&
        !source.sessionId.startsWith("temporary-") &&
        sameOwner(pending.target, source) &&
        message.length <= 1024 * 1024
      ) {
        pending.early = {
          request: { message },
          source: { ...source },
          foreground: { ...foreground },
        };
      }
      return true;
    }
    clearTimeout(pending.timer);
    this.#pending.delete(id);
    const { __picotConfig, ...result } = payload;
    pending.resolve(result);
    return true;
  }
}

function sameTarget(a, b) {
  return sameOwner(a, b) && Boolean(a.sessionId && a.sessionId === b.sessionId);
}

function sameOwner(a, b) {
  return Boolean(
    a &&
      b &&
      a.workspaceId &&
      a.instanceId &&
      a.workspaceId === b.workspaceId &&
      a.instanceId === b.instanceId &&
      (a.sceneId ?? "programming") === (b.sceneId ?? "programming"),
  );
}
