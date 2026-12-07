import { describe, expect, it, vi } from "vitest";
import { createHabitsPluginGateway } from "./habitsPluginGateway";

describe("habits view capability gateway", () => {
  it("sends only the four operations, never a caller-selected scope", async () => {
    const invoke = vi.fn(async () => ({}));
    const gateway = createHabitsPluginGateway({ capabilities: { invoke } });
    const scope = { sceneId: "untrusted-scene", workspaceId: "untrusted-workspace" };
    await gateway.list(scope);
    await gateway.upsert(scope, { id: "h1", name: "Read", emoji: "📖", color: "#123456" });
    await gateway.toggle(scope, "h1", "2026-12-08");
    await gateway.remove(scope, "h1");
    expect(invoke.mock.calls).toEqual([
      ["habits.list", {}],
      ["habits.upsert", { id: "h1", name: "Read", emoji: "📖", color: "#123456" }],
      ["habits.toggle", { habitId: "h1", date: "2026-12-08" }],
      ["habits.remove", { habitId: "h1" }],
    ]);
  });

  it("propagates rejected permissions and never retries as an HTTP call", async () => {
    const denied = Object.assign(new Error("Permission denied"), { code: "permission_denied" });
    const invoke = vi.fn().mockRejectedValue(denied);
    const gateway = createHabitsPluginGateway({ capabilities: { invoke } });
    await expect(gateway.toggle({ sceneId: "s", workspaceId: "w" }, "h1", "2026-12-08"))
      .rejects.toBe(denied);
    expect(invoke).toHaveBeenCalledTimes(1);
  });
});
