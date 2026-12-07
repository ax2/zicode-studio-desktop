import { act, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setupHabitsPluginView } from "./index";

afterEach(() => {
  document.body.innerHTML = "";
});

it("mounts the existing habit view through the injected capability bridge", async () => {
  const invoke = vi.fn(async (id: string) => {
    if (id === "habits.list") return { habits: [], entries: [] };
    throw new Error("Unexpected operation");
  });
  const app = setupHabitsPluginView({
    bridge: { capabilities: { invoke } },
    getTarget: () => ({ sceneId: "scene", workspaceId: "workspace" }),
    notify: vi.fn(),
  });
  const container = document.createElement("div");
  document.body.append(container);
  act(() => app.renderContent(container));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("habits.list", {}));
  expect(container.querySelector(".habits-main")).not.toBeNull();
  act(() => app.destroy());
});

it("renders in an opaque sandbox with no localStorage access", async () => {
  const getter = vi.spyOn(globalThis, "localStorage", "get").mockImplementation(() => {
    throw new DOMException("Access denied", "SecurityError");
  });
  const invoke = vi.fn(async () => ({ habits: [], entries: [] }));
  const app = setupHabitsPluginView({
    bridge: { capabilities: { invoke } },
    getTarget: () => ({ sceneId: "scene", workspaceId: "ignored" }),
    notify: vi.fn(),
    guideStorage: null,
    confirmDelete: vi.fn(async () => false),
  });
  const container = document.createElement("div");
  document.body.append(container);
  try {
    act(() => app.renderContent(container));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("habits.list", {}));
    expect(container.querySelector(".habits-main")).not.toBeNull();
    expect(getter).not.toHaveBeenCalled();
    act(() => app.destroy());
  } finally {
    getter.mockRestore();
  }
});
