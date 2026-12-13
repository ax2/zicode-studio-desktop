import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBackupStore } from "./backupStore";
import { createMemoryStore } from "./memoryStore";
import type { SettingsController } from "./SettingsPanelApp";
import { GeneralTab } from "./SettingsPanelApp";
import { fallbackSceneProfiles, getSelectedSceneId } from "./sceneProfiles";
import { createSettingsWidgetsStore } from "./settingsWidgetsStore";
import { createSettingsStore } from "./store";

const controllerStub = {
  loadForTab: vi.fn(),
  wireVanilla: vi.fn(),
  reloadVisibleConfiguration: vi.fn(),
  setTarget: vi.fn(),
  backupStore: createBackupStore({ getWorkspaceId: () => "workspace-a" }),
  memoryStore: createMemoryStore({
    call: async () => ({ ok: false, error: "unavailable" }),
  }),
} as unknown as SettingsController;

afterEach(() => {
  document.body.innerHTML = "";
  localStorage.clear();
});

function renderGeneral(widgets?: ReturnType<typeof createSettingsWidgetsStore>) {
  localStorage.clear();
  const store = createSettingsStore();
  const widgetsStore = widgets ?? createSettingsWidgetsStore();
  const view = render(
    <GeneralTab store={store} widgets={widgetsStore} controller={controllerStub} />,
  );
  return { store, widgets: widgetsStore, view };
}

describe("settings widgets store", () => {
  it("toggles persist to localStorage and apply body dataset effects", () => {
    const store = createSettingsWidgetsStore();
    act(() => store.getState().toggle("auto-compact"));
    expect(store.getState().toggles["auto-compact"]).toBe(true);
    expect(localStorage.getItem("picot-settings-auto-compact")).toBe("true");
    expect(document.body.dataset.autoCompact).toBe("on");
    expect(document.body.dataset.showThinking).toBe("on");
  });

  it("dispatches the beta channel event when beta updates toggle", () => {
    const dispatched = vi.fn();
    window.addEventListener("picot-update-channel-changed", dispatched);
    const store = createSettingsWidgetsStore();
    act(() => store.getState().toggle("beta-updates"));
    expect(dispatched).toHaveBeenCalledWith(
      expect.objectContaining({ detail: { beta: true } }),
    );
    window.removeEventListener("picot-update-channel-changed", dispatched);
  });

  it("explains how to start an AI session without sending a tool session mutation", async () => {
    const request = vi.fn();
    const onError = vi.fn();
    const store = createSettingsWidgetsStore({
      runtime: { request },
      getTarget: () => ({ runtimeMode: "tools" }),
      onError,
    });
    await store.getState().setThinkingLevel("high");
    expect(request).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
    expect(store.getState().thinkingLevel).toBe("off");
  });

  it("syncs the effective thinking level even when Pi clamps the request", async () => {
    const request = vi.fn()
      .mockResolvedValueOnce({ response: { success: true } })
      .mockResolvedValueOnce({ response: { success: true, data: { thinkingLevel: "minimal" } } });
    const target = { sceneId: "programming" };
    const onThinkingChanged = vi.fn();
    const store = createSettingsWidgetsStore({
      runtime: { request },
      getTarget: () => target,
      onThinkingChanged,
      randomId: () => "id-1",
    });
    await store.getState().setThinkingLevel("off");
    expect(request).toHaveBeenCalledWith(
      { type: "set_thinking_level", level: "off" },
      { sceneId: "programming" },
      { idempotencyKey: "id-1" },
    );
    expect(request).toHaveBeenLastCalledWith({ type: "get_state" }, target);
    expect(onThinkingChanged).toHaveBeenCalledWith("minimal");
    expect(store.getState().thinkingLevel).toBe("minimal");
    store.getState().updateThinkingUI("low");
    expect(store.getState().thinkingLevel).toBe("low");
  });

  it("ignores a thinking level readback after switching sessions", async () => {
    let target = { sceneId: "programming" };
    const request = vi.fn()
      .mockResolvedValueOnce({ response: { success: true } })
      .mockImplementationOnce(async () => {
        target = { sceneId: "programming" };
        return { response: { success: true, data: { thinkingLevel: "high" } } };
      });
    const onThinkingChanged = vi.fn();
    const store = createSettingsWidgetsStore({
      runtime: { request }, getTarget: () => target, onThinkingChanged,
    });
    await store.getState().setThinkingLevel("high");
    expect(request).toHaveBeenCalledTimes(2);
    expect(onThinkingChanged).not.toHaveBeenCalled();
    expect(store.getState().thinkingLevel).toBe("off");
  });

  it("sends the auto-compaction preference to the session runtime", async () => {
    const request = vi.fn(async () => ({}));
    const store = createSettingsWidgetsStore({
      runtime: { request },
      getTarget: () => ({ sceneId: "programming" }),
      randomId: () => "id-auto",
    });
    await store.getState().setAutoCompaction(true);
    expect(request).toHaveBeenCalledWith(
      { type: "set_auto_compaction", enabled: true },
      { sceneId: "programming" },
      { idempotencyKey: "id-auto" },
    );
  });

  it("wires the auto-compaction toggle to the runtime send", async () => {
    localStorage.clear();
    const request = vi.fn(async () => ({}));
    const store = createSettingsWidgetsStore({
      runtime: { request },
      getTarget: () => ({ sceneId: "programming" }),
    });
    act(() => store.getState().toggle("auto-compact"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ type: "set_auto_compaction", enabled: true }),
      { sceneId: "programming" },
      expect.anything(),
    );
  });

  it("loads scene profiles and selects the persisted scene", async () => {
    const store = createSettingsWidgetsStore({
      invoke: vi.fn(async () => [
        ...fallbackSceneProfiles,
        { id: "research", name: "Research", builtin: false },
      ]),
    });
    await store.getState().loadSceneProfiles();
    expect(store.getState().sceneProfiles).toHaveLength(4);
    store.getState().setSceneSelected("research");
    expect(store.getState().sceneSelectedId).toBe("research");
    expect(getSelectedSceneId()).toBe("research");
  });

  it("saves a custom scene profile through invoke", async () => {
    const save = vi.fn(async () => ({ id: "research", name: "Research" }));
    const store = createSettingsWidgetsStore({
      invoke: save,
      getTarget: () => ({ sceneId: "programming" }),
    });
    store.getState().openSceneEditor();
    store.getState().setSceneForm({
      id: "research",
      name: "Research",
      description: "Research workflows",
      allowedTools: "read, grep",
    });
    await store.getState().saveSceneProfile();
    expect(save).toHaveBeenCalledWith(
      "save_scene_profile",
      expect.objectContaining({
        profile: expect.objectContaining({ id: "research", allowedTools: ["read", "grep"] }),
      }),
    );
    expect(store.getState().sceneEditorOpen).toBe(false);
  });

  it("awaits an async confirmation before deleting a custom scene", async () => {
    const deleteProfile = vi.fn(async (_command: string, _params: unknown) => ({}));
    const makeInvoke = () =>
      vi.fn(async (command: string, params: unknown) => {
        if (command === "list_scene_profiles") {
          return [
            ...fallbackSceneProfiles,
            { id: "research", name: "Research", builtin: false },
          ];
        }
        if (command === "delete_scene_profile") {
          deleteProfile(command, params);
          return {};
        }
        return null;
      });

    const declining = createSettingsWidgetsStore({
      invoke: makeInvoke(),
      getTarget: () => ({ sceneId: "programming" }),
      confirmImpl: async () => false,
    });
    await declining.getState().loadSceneProfiles();
    declining.getState().setSceneSelected("research");
    await declining.getState().deleteSceneProfile();
    expect(deleteProfile).not.toHaveBeenCalled();

    const accepting = createSettingsWidgetsStore({
      invoke: makeInvoke(),
      getTarget: () => ({ sceneId: "programming" }),
      confirmImpl: async () => true,
    });
    await accepting.getState().loadSceneProfiles();
    accepting.getState().setSceneSelected("research");
    await accepting.getState().deleteSceneProfile();
    expect(deleteProfile).toHaveBeenCalledWith("delete_scene_profile", {
      sceneId: "research",
    });
  });
});

describe("settings widgets React render", () => {
  it("changes the default work mode and notifies the composer", async () => {
    localStorage.removeItem("picot-work-mode");
    const onEvent = vi.fn();
    window.addEventListener("zicode:work-mode-changed", onEvent);
    const { view } = renderGeneral();
    const select = view.container.querySelector(
      "#setting-default-work-mode",
    ) as HTMLButtonElement;
    expect(select).toBeTruthy();
    select.click();
    await waitFor(() => {
      expect(
        view.container.querySelector("#setting-default-work-mode-listbox"),
      ).toBeTruthy();
    });
    const option = Array.from(
      view.container.querySelectorAll<HTMLElement>(
        "#setting-default-work-mode-listbox button",
      ),
    ).find(
      (node) =>
        node.textContent === "Plan" ||
        node.textContent === "想一想",
    );
    expect(option).toBeTruthy();
    option?.click();
    expect(localStorage.getItem("picot-work-mode")).toBe("plan");
    expect(onEvent).toHaveBeenCalledTimes(1);
    window.removeEventListener("zicode:work-mode-changed", onEvent);
  });

  it("renders toggles and thinking effort without the retired scene selector", async () => {
    const { widgets } = renderGeneral();
    expect(document.getElementById("toggle-auto-compact")).toBeTruthy();
    expect(document.getElementById("toggle-show-thinking")?.classList.contains("on")).toBe(true);
    expect(document.getElementById("toggle-auto-compact")?.getAttribute("aria-label")).toBeTruthy();
    expect(document.getElementById("toggle-show-thinking")?.getAttribute("aria-label")).toBeTruthy();
    expect(document.querySelectorAll(".thinking-effort-dot").length).toBe(5);
    expect(document.getElementById("scene-profile-select")).toBeNull();
    await waitFor(() =>
      expect(widgets.getState().sceneProfiles.length).toBeGreaterThan(0),
    );
    act(() => widgets.getState().toggle("auto-compact"));
    expect(
      document.getElementById("toggle-auto-compact")?.classList.contains("on"),
    ).toBe(true);
  });

  it("keeps retained scene configuration internal without exposing an editor", async () => {
    const { widgets } = renderGeneral();
    await waitFor(() =>
      expect(widgets.getState().sceneProfiles.length).toBeGreaterThan(0),
    );
    act(() => widgets.getState().openSceneEditor());
    expect(document.getElementById("scene-profile-editor")).toBeNull();
    act(() => widgets.getState().setSceneForm({ name: "Research" }));
    expect(widgets.getState().sceneForm.name).toBe("Research");
    expect(document.getElementById("scene-profile-name")).toBeNull();
    expect(document.getElementById("scene-profile-save")).toBeNull();
  });
});
