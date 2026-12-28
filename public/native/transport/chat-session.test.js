import { describe, expect, it, vi } from "vitest";
import { createChatSessionGate, isToolSession, runtimeTarget } from "./chat-session.js";

const tools = { workspaceId: "ws", sceneId: "writing", sessionId: "tools-1", instanceId: "tools" };
const ai = { ...tools, sessionId: "temporary-1", instanceId: "pi" };

function setup(target = tools) {
  const state = { target, navigation: 0 };
  const permitted = vi.fn(async () => true);
  const spawn = vi.fn(async () => ai);
  const switchTo = vi.fn(async next => { state.target = { ...next, sessionId: "promoted" }; });
  const open = createChatSessionGate({
    getTarget: () => state.target, getNavigation: () => state.navigation, permitted, spawn, switchTo,
  });
  return { state, open, permitted, spawn, switchTo };
}

describe("Chat session activation", () => {
  it("recognizes both a tool bootstrap and a late mode correction on the same session", () => {
    expect(runtimeTarget(tools).runtimeMode).toBe("tools");
    expect(isToolSession({ ...tools, runtimeMode: "ai" })).toBe(true);
    expect(runtimeTarget({ ...ai, runtimeMode: "tools" }).runtimeMode).toBe("tools");
    expect(runtimeTarget(ai).runtimeMode).toBe("ai");
  });

  it("stays idle until explicit activation and reuses a valid AI session", async () => {
    const { open, spawn, switchTo, permitted } = setup(ai);
    expect(await open()).toBe(true);
    expect(await open(() => false)).toBe(false);
    for (const fn of [spawn, switchTo, permitted]) expect(fn).not.toHaveBeenCalled();
  });

  it("spawns once for repeated clicks and accepts promotion of the new instance", async () => {
    const { open, spawn, switchTo, state } = setup();
    expect(spawn).not.toHaveBeenCalled();
    expect(await Promise.all([open(), open()])).toEqual([true, true]);
    expect(spawn).toHaveBeenCalledExactlyOnceWith("ws", "writing");
    expect(switchTo).toHaveBeenCalledExactlyOnceWith(ai);
    expect(state.target.sessionId).toBe("promoted");
  });

  it("never creates an AI instance in a restricted tool window", async () => {
    const { open, permitted, spawn } = setup();
    permitted.mockResolvedValue(false);
    expect(await open()).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it.each([tools, { ...ai, workspaceId: "other" }, { ...ai, sceneId: "other" }, { ...ai, instanceId: "" }, null])(
    "ignores an invalid or cross-workspace reply %j", async reply => {
      const { open, spawn, switchTo } = setup();
      spawn.mockResolvedValue(reply);
      expect(await open()).toBe(false);
      expect(switchTo).not.toHaveBeenCalled();
    },
  );

  it("drops results when navigation or the source page changes and allows retry", async () => {
    const { open, state, spawn, switchTo } = setup();
    spawn.mockImplementationOnce(async () => { state.navigation++; return ai; });
    expect(await open()).toBe(false);
    expect(await open(() => false)).toBe(false);
    expect(switchTo).not.toHaveBeenCalled();
    spawn.mockRejectedValueOnce(new Error("offline"));
    await expect(open()).rejects.toThrow("offline");
    expect(await open()).toBe(true);
  });
});
