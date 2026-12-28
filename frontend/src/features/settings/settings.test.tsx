import { act, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { t } from "../../shared/i18n";
import { createBackupStore } from "./backupStore";
import { createConfigStore } from "./configStore";
import { createCostDashboardStore } from "./costDashboardStore";
import {
  isSettingsHash,
  normalizeSettingsTabKey,
  settingsHashForTab,
  tabFromSettingsHash,
} from "./logic";
import { createMemoryStore } from "./memoryStore";
import { createPackageBrowseStore } from "./packageBrowseStore";
import { createRemoteAccessStore } from "./remoteAccessStore";
import { SettingsApp, type SettingsController } from "./SettingsPanelApp";
import { createSettingsWidgetsStore } from "./settingsWidgetsStore";
import { createSettingsStore, type SettingsStore } from "./store";
import { BETA_SETTINGS_KEY, betaUpdatesEnabled, windowsChannel } from "./updaterStore";

function controllerStub(): SettingsController {
  return {
    configStore: createConfigStore({
      configGateway: { call: async () => ({ ok: false, error: "unavailable" }) },
      confirmImpl: () => false,
    }),
    memoryStore: createMemoryStore({
      call: async () => ({ ok: false, error: "unavailable" }),
    }),
    remoteAccessStore: createRemoteAccessStore(null),
    backupStore: createBackupStore({ getWorkspaceId: () => "workspace-a" }),
    costDashboardStore: createCostDashboardStore(),
    packageBrowseStore: createPackageBrowseStore({ control: null }),
    widgetsStore: createSettingsWidgetsStore(),
    getWorkspaceId: () => "workspace-a",
    loadForTab: vi.fn(),
    wireVanilla: vi.fn(),
    reloadVisibleConfiguration: vi.fn(),
    setTarget: vi.fn(),
  };
}

function required<T extends Element>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing element: ${selector}`);
  return element;
}

function renderApp(store: SettingsStore = createSettingsStore()) {
  const controller = controllerStub();
  const view = render(<SettingsApp store={store} controller={controller} />);
  return { store, controller, view };
}

function openDisclosure(selector: string) {
  required<HTMLDetailsElement>(selector).open = true;
}

it("keeps frequent settings visible and marks the current category in navigation", () => {
  const { store, view } = renderApp();
  act(() => store.getState().openSettings("general"));
  const navigation = within(view.getByRole("navigation", { name: t("Settings") }));
  expect(navigation.getByRole("button", { name: t("General"), current: "page" })).toBeTruthy();
  expect(view.getByRole("region", { name: t("Appearance") })).toBeTruthy();
  expect(view.getByRole("region", { name: t("Agent") })).toBeTruthy();
  for (const selector of ["#memory-section", "#chat-templates-section", "#settings-data-section"]) {
    expect(required<HTMLDetailsElement>(selector).open).toBe(false);
  }
  fireEvent.click(navigation.getByRole("button", { name: t("Software updates") }));
  expect(navigation.getByRole("button", { name: t("Software updates"), current: "page" })).toBeTruthy();
  expect(navigation.getByRole("button", { name: t("General") }).hasAttribute("aria-current")).toBe(false);
});

describe("memory section", () => {
  it("renders export and import actions", async () => {
    renderApp();
    await waitFor(() => expect(document.getElementById("memory-section")).toBeTruthy());
    openDisclosure("#memory-section");
    const actions = document.querySelector(".memory-actions");
    expect(actions).toBeTruthy();
    const labels = Array.from(actions?.querySelectorAll("button") ?? []).map((button) =>
      button.textContent?.trim(),
    );
    expect(labels).toContain(t("Export memory"));
    expect(labels).toContain(t("Import memory"));
    expect(document.querySelector(".memory-file-input")).toBeTruthy();
  });
});

describe("conversation templates section", () => {
  it("adds and deletes a custom template", async () => {
    renderApp();
    await waitFor(() => expect(document.getElementById("chat-templates-section")).toBeTruthy());
    openDisclosure("#chat-templates-section");
    expect(document.querySelector("#add-chat-template")).toBeTruthy();

    fireEvent.click(required<HTMLButtonElement>("#add-chat-template"));
    const nameInput = document.querySelector(`input[aria-label="${t("Template name")}"]`);
    expect(nameInput).toBeTruthy();
    fireEvent.change(nameInput as HTMLInputElement, {
      target: { value: "周报" },
    });
    const promptInput = document.querySelector(`textarea[aria-label="${t("Template prompt")}"]`);
    fireEvent.change(promptInput as HTMLTextAreaElement, {
      target: { value: "帮我写周报" },
    });

    const saveButton = Array.from(
      document.querySelectorAll(".settings-template-actions button"),
    ).find((button) => button.textContent?.trim() === t("Save template")) as HTMLButtonElement;
    fireEvent.click(saveButton);
    await waitFor(() =>
      expect(document.querySelector('[data-template-id^="custom-"]')).toBeTruthy(),
    );
    expect(document.querySelector(".settings-template-name")?.textContent).toBe("周报");
    expect(globalThis.localStorage?.getItem("zicode-chat-templates-custom")).toContain("周报");

    fireEvent.click(
      required<HTMLButtonElement>(`.settings-template-row [aria-label^="${t("Delete template")}"]`),
    );
    await waitFor(() => expect(document.querySelector('[data-template-id^="custom-"]')).toBeNull());
    expect(globalThis.localStorage?.getItem("zicode-chat-templates-custom")).toBe("[]");
  });

  it("requires a name and prompt before saving", async () => {
    renderApp();
    await waitFor(() => expect(document.getElementById("chat-templates-section")).toBeTruthy());
    openDisclosure("#chat-templates-section");
    fireEvent.click(required<HTMLButtonElement>("#add-chat-template"));
    fireEvent.click(
      Array.from(document.querySelectorAll(".settings-template-actions button")).find(
        (button) => button.textContent?.trim() === t("Save template"),
      ) as HTMLButtonElement,
    );
    expect(document.querySelector(".settings-template-form [role='alert']")?.textContent).toBe(
      t("Template name and prompt are required"),
    );
    expect(globalThis.localStorage?.getItem("zicode-chat-templates-custom")).toBeNull();
  });

  it("focuses the template name and returns to its own edit button after saving", () => {
    globalThis.localStorage.setItem("zicode-chat-templates-custom", JSON.stringify([
      { id: "custom-one", label: "First fixture", icon: "1", prompt: "Original prompt" },
      { id: "custom-two", label: "Second fixture", icon: "2", prompt: "Another prompt" },
    ]));
    const { store } = renderApp();
    act(() => store.getState().openSettings("general"));
    openDisclosure("#chat-templates-section");
    const edit = required<HTMLButtonElement>('[data-template-id="custom-two"] button');
    edit.focus();
    fireEvent.click(edit);
    const name = required<HTMLInputElement>(`input[aria-label="${t("Template name")}"]`);
    const save = required<HTMLButtonElement>(".settings-template-form .ui-button--primary");
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "Updated second fixture" } });
    save.focus();
    fireEvent.click(save);
    expect(document.activeElement).toBe(edit);
    expect(edit.getAttribute("aria-label")).toBe(`${t("Edit template")} Updated second fixture`);
  });

  it("leaves invalid input in the form and respects focus outside it when cancelled", () => {
    const { store } = renderApp();
    act(() => store.getState().openSettings("general"));
    openDisclosure("#chat-templates-section");
    const add = required<HTMLButtonElement>("#add-chat-template");
    add.focus();
    fireEvent.click(add);
    const name = required<HTMLInputElement>(`input[aria-label="${t("Template name")}"]`);
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "Keep this name" } });
    const save = required<HTMLButtonElement>(".settings-template-form .ui-button--primary");
    save.focus();
    fireEvent.click(save);
    expect(document.activeElement).toBe(save);
    expect(name.value).toBe("Keep this name");
    expect(document.querySelector(".settings-template-form [role=alert]")?.textContent).toBe(
      t("Template name and prompt are required"),
    );

    const outside = required<HTMLButtonElement>('[data-settings-tab="general"]');
    outside.focus();
    fireEvent.click(required<HTMLButtonElement>(".settings-template-form .ui-button--ghost"));
    expect(document.activeElement).toBe(outside);
    expect(document.querySelector(".settings-template-form")).toBeNull();
    expect(globalThis.localStorage.getItem("zicode-chat-templates-custom")).toBeNull();
  });

  it("shows template transfer actions with export enabled once templates exist", async () => {
    renderApp();
    await waitFor(() => expect(document.getElementById("chat-templates-section")).toBeTruthy());
    openDisclosure("#chat-templates-section");
    const buttons = Array.from(
      document.querySelectorAll('[aria-label="' + t("Template transfer") + '"] button'),
    ).map((button) => button.textContent?.trim());
    expect(buttons).toContain(t("Export templates"));
    expect(buttons).toContain(t("Import templates"));

    const exportButton = buttons.findIndex((label) => label === t("Export templates"));
    const exportButtons = Array.from(
      document.querySelectorAll('[aria-label="' + t("Template transfer") + '"] button'),
    );
    expect((exportButtons[exportButton] as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(required<HTMLButtonElement>("#add-chat-template"));
    fireEvent.change(
      document.querySelector(`input[aria-label="${t("Template name")}"]`) as HTMLInputElement,
      { target: { value: "周报" } },
    );
    fireEvent.change(
      document.querySelector(
        `textarea[aria-label="${t("Template prompt")}"]`,
      ) as HTMLTextAreaElement,
      { target: { value: "帮我写周报" } },
    );
    fireEvent.click(
      Array.from(document.querySelectorAll(".settings-template-actions button")).find(
        (button) => button.textContent?.trim() === t("Save template"),
      ) as HTMLButtonElement,
    );
    await waitFor(() =>
      expect(document.querySelector('[data-template-id^="custom-"]')).toBeTruthy(),
    );

    const exportButtonsAfter = Array.from(
      document.querySelectorAll('[aria-label="' + t("Template transfer") + '"] button'),
    );
    expect((exportButtonsAfter[0] as HTMLButtonElement).disabled).toBe(false);
  });
});

afterEach(() => {
  document.body.innerHTML = "";
  try {
    globalThis.localStorage?.removeItem("zicode-chat-templates-custom");
  } catch {
    // Best effort cleanup.
  }
  history.replaceState(history.state, "", `${window.location.pathname}${window.location.search}`);
});

describe("settings tab logic", () => {
  it("normalizes tab keys (auth alias, unknown fallback, encoded values)", () => {
    expect(normalizeSettingsTabKey("auth")).toBe("configuration");
    expect(normalizeSettingsTabKey("remote-access")).toBe("remote-access");
    expect(normalizeSettingsTabKey("nope")).toBe("general");
    expect(normalizeSettingsTabKey(undefined)).toBe("general");
    expect(normalizeSettingsTabKey(encodeURIComponent("configuration"))).toBe("configuration");
  });

  it("builds and parses settings hashes", () => {
    expect(settingsHashForTab("configuration")).toBe("#/settings/configuration");
    expect(isSettingsHash("#/settings/remote-access")).toBe(true);
    expect(isSettingsHash("#/settings")).toBe(true);
    expect(isSettingsHash("#/chat")).toBe(false);
    expect(tabFromSettingsHash("#/settings/")).toBe("general");
    expect(tabFromSettingsHash("#/settings/auth")).toBe("configuration");
  });
});

describe("settings store", () => {
  it("opens with hash update and closes clearing the hash", () => {
    const store = createSettingsStore();
    store.getState().openSettings("configuration");
    expect(store.getState().open).toBe(true);
    expect(store.getState().activeTab).toBe("configuration");
    expect(window.location.hash).toBe("#/settings/configuration");
    store.getState().closeSettings();
    expect(store.getState().open).toBe(false);
    expect(window.location.hash).toBe("");
  });

  it("loads versions on open", async () => {
    const loadVersions = vi.fn(async () => ({ piVersion: "v9", appVersion: "v1.2" }));
    const store = createSettingsStore({ loadVersions });
    store.getState().openSettings();
    await waitFor(() => expect(store.getState().piVersion).toBe("v9"));
    expect(store.getState().appVersion).toBe("v1.2");
  });

  it("delegates to the open handler when one is set", () => {
    const store = createSettingsStore();
    const handler = vi.fn();
    store.getState().setOpenHandler(handler);
    store.getState().openSettings("usage");
    expect(handler).toHaveBeenCalledWith("usage");
    expect(store.getState().open).toBe(false);
    store.getState().closeSettings();
    expect(handler).toHaveBeenCalledWith(null);
  });

  it("restores the active tab from the URL hash", () => {
    history.replaceState(history.state, "", "/app#/settings/remote-access");
    const store = createSettingsStore();
    store.getState().restoreFromHash();
    expect(store.getState().open).toBe(true);
    expect(store.getState().activeTab).toBe("remote-access");
  });
});

describe("settings React panel", () => {
  it("opens the panel and switches tabs", () => {
    const store = createSettingsStore();
    renderApp(store);
    const panel = document.getElementById("settings-panel");
    expect(panel).toBeTruthy();
    expect(panel?.classList.contains("hidden")).toBe(true);

    act(() => store.getState().openSettings());
    expect(panel?.classList.contains("hidden")).toBe(false);
    expect(
      document.querySelector('[data-settings-panel="general"]')?.classList.contains("active"),
    ).toBe(true);

    const models = required('[data-settings-tab="configuration"]');
    expect(models.textContent).toBe(t("Models"));
    expect(required('[data-settings-panel="general"] #settings-auth-section').hasAttribute("hidden")).toBe(true);
    const panelModels = required('[data-settings-panel="configuration"]');
    expect(panelModels.querySelector("#toggle-auth")).toBeNull();
    expect(panelModels.querySelector(".settings-section .provider-channel-presets")).toBeTruthy();
    expect(panelModels.querySelector(".settings-section-title")?.textContent).toContain(t("Model channels"));
    fireEvent.click(models);
    expect(
      document.querySelector('[data-settings-panel="configuration"]')?.classList.contains("active"),
    ).toBe(true);
    expect(
      document.querySelector('[data-settings-panel="general"]')?.classList.contains("active"),
    ).toBe(false);
    expect(store.getState().activeTab).toBe("configuration");
  });

  it("keeps the same model controls available on tool routes and in Chat", () => {
    const { store, controller } = renderApp();
    act(() => {
      controller.widgetsStore.getState().setTarget({ runtimeMode: "tools" });
      store.getState().openSettings("auth");
    });
    const models = required<HTMLElement>('[data-settings-panel="configuration"]');
    expect(models.querySelectorAll(".provider-channel-presets button")).toHaveLength(7);
    expect(models.querySelector("#provider-channel-add")).toBeTruthy();
    expect(models.querySelector("#settings-api-keys")).toBeTruthy();
    expect(models.querySelectorAll("details[open]")).toHaveLength(0);
    act(() => controller.widgetsStore.getState().setTarget({ runtimeMode: "ai" }));
    expect(models.querySelector("#provider-channel-add")).toBeTruthy();
    expect(models.querySelector("#settings-api-keys")).toBeTruthy();
  });

  it.each(["stable", "development"])("keeps Windows %s updates in the installed channel", channel => {
    const marker = document.createElement("meta");
    marker.name = "studio-release-channel";
    marker.content = channel;
    const platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
    const preference = localStorage.getItem(BETA_SETTINGS_KEY);
    document.head.append(marker);
    try {
      localStorage.setItem(BETA_SETTINGS_KEY, "true");
      renderApp();
      expect(windowsChannel()).toBe(channel);
      expect(betaUpdatesEnabled()).toBe(false);
      expect(document.getElementById("toggle-beta-updates")).toBeNull();
      expect(document.getElementById("studio-release-channel")?.textContent)
        .toContain(t(channel === "stable" ? "Stable release" : "Development"));
      if (channel === "stable") expect(document.querySelector('a[href$="/releases?q=dev-"]')).toBeTruthy();
      if (channel === "development") expect(document.querySelector('a[href$="/releases/latest"]')).toBeNull();
    } finally {
      marker.remove();
      platform.mockRestore();
      if (preference === null) localStorage.removeItem(BETA_SETTINGS_KEY);
      else localStorage.setItem(BETA_SETTINGS_KEY, preference);
    }
  });

  it("loads Dev data choices only when opening Windows development update settings", async () => {
    const marker = document.createElement("meta");
    marker.name = "studio-release-channel";
    marker.content = "development";
    document.head.append(marker);
    const invoke = vi.fn(async op => op === "desktop_development_data" ? { current: "separate", next: "separate" } : null);
    vi.stubGlobal("__TAURI__", { core: { invoke } });
    try {
      const { store } = renderApp();
      expect(invoke.mock.calls.some(([op]) => op === "desktop_development_data")).toBe(false);
      act(() => store.getState().openSettings("updates"));
      await waitFor(() => expect(document.querySelector("#studio-dev-source")).toBeTruthy());
    } finally {
      marker.remove();
      vi.unstubAllGlobals();
    }
  });

  it("keeps all vanilla sub-panel mount points and widget ids in the DOM", () => {
    renderApp();
    const expectedIds = [
      "theme-select",
      "language-select",
      "toggle-auto-compact",
      "thinking-effort",
      "thinking-effort-name",
      "toggle-show-thinking",
      "toggle-mobile-task-notifications",
      "mobile-draft-storage-row",
      "setting-pi-version-value",
      "setting-app-version-value",
      "btn-check-updates",
      "toggle-beta-updates",
      "pkg-browse-list",
      "settings-api-keys",
      "provider-channel-list",
      "inline-config-textarea",
      "inline-models-textarea",
      "settings-remote-access",
    ];
    for (const id of expectedIds) {
      expect(document.getElementById(id), `missing #${id}`).toBeTruthy();
    }
    expect(document.getElementById("scene-profile-select")).toBeNull();
    expect(document.getElementById("configuration-scene-name")).toBeNull();
    expect(document.getElementById("pkg-browse-search")).toBeNull();
    expect(document.querySelector("chat-settings-panel")).toBeTruthy();
  });

  it("opens GitHub Releases from the update button when auto-updates are unconfigured", () => {
    renderApp();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    fireEvent.click(required("#btn-check-updates"));
    const anchor = clickSpy.mock.instances[0] as HTMLAnchorElement | undefined;
    expect(anchor).toBeTruthy();
    expect(anchor?.href).toBe("https://github.com/ax2/zicode-studio-desktop/releases/latest");
    expect(anchor?.target).toBe("_blank");
    clickSpy.mockRestore();
  });

  it("lazy-loads the active tab through the controller when opened", () => {
    const store = createSettingsStore();
    const { controller } = renderApp(store);
    act(() => store.getState().openSettings());
    fireEvent.click(required('[data-settings-tab="usage"]'));
    expect(controller.loadForTab).toHaveBeenCalledWith("usage");
  });

  it("exports a session backup from the general tab", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({ backup: { workspaceId: "workspace-a", sessions: [] } }),
    } as Response);
    const createObjectUrl = vi.fn(() => "blob:session-backup");
    const revokeObjectUrl = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL: createObjectUrl,
      revokeObjectURL: revokeObjectUrl,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    try {
      const store = createSettingsStore();
      renderApp(store);
      act(() => store.getState().openSettings());
      openDisclosure("#settings-data-section");
      const button = required<HTMLButtonElement>("#export-sessions");
      expect(button).toBeTruthy();
      fireEvent.click(button);
      await waitFor(() =>
        expect(document.querySelector("#session-export-status")?.textContent).toContain(
          t("Session backup exported"),
        ),
      );
      expect(fetchSpy).toHaveBeenCalledWith("/v2/sessions/export?workspaceId=workspace-a");
      expect(createObjectUrl).toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
      vi.unstubAllGlobals();
      clickSpy.mockRestore();
    }
  });

  it.each(["cancel", "change workspace", "leave settings", "approve"])("waits for desktop session import confirmation: %s", async (choice) => {
    let decide!: (accept: boolean) => void;
    const decision = new Promise<boolean>(resolve => { decide = resolve; });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(decision as unknown as boolean);
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue({
      ok: true,
      json: async () => ({
        imported: ["session-a"],
        skipped: ["session-b"],
        errors: [],
      }),
    } as Response);
    const requests = () => fetchSpy.mock.calls.filter(([url]) => url === "/v2/sessions/import");
    try {
      const store = createSettingsStore();
      const { controller } = renderApp(store);
      let workspaceId = "workspace-a";
      controller.getWorkspaceId = () => workspaceId;
      act(() => store.getState().openSettings());
      openDisclosure("#settings-data-section");
      const input = required<HTMLInputElement>("#import-sessions-input");
      const button = required<HTMLButtonElement>("#import-sessions");
      const file = new File(
        [
          JSON.stringify({
            schemaVersion: 1,
            workspaceId: "workspace-a",
            sessions: [
              {
                sessionId: "session-a",
                projectPath: "/workspace",
                content: '{"type":"session","id":"session-a"}',
              },
            ],
          }),
        ],
        "backup.json",
        { type: "application/json" },
      );
      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(requests()).toHaveLength(0);
      expect(button.disabled).toBe(true);
      fireEvent.change(input, { target: { files: [file] } });
      if (choice === "change workspace") workspaceId = "workspace-b";
      if (choice === "leave settings") {
        act(() => {
          store.getState().closeSettings();
          store.getState().openSettings();
        });
      }
      await act(async () => decide(choice !== "cancel"));
      await waitFor(() => expect(button.disabled).toBe(false));
      expect(confirm).toHaveBeenCalledTimes(1);
      if (choice !== "approve") {
        expect(requests()).toHaveLength(0);
        return;
      }
      expect(requests()).toHaveLength(1);
      const expected = t("Imported {imported}, skipped {skipped}, errors {errors}")
        .replace("{imported}", "1")
        .replace("{skipped}", "1")
        .replace("{errors}", "0");
      await waitFor(() =>
        expect(document.querySelector("#session-import-status")?.textContent).toContain(expected),
      );
      expect(fetchSpy).toHaveBeenCalledWith(
        "/v2/sessions/import",
        expect.objectContaining({ method: "POST" }),
      );
      const importCall = fetchSpy.mock.calls.find(([url]) =>
        String(url).includes("/v2/sessions/import"),
      );
      expect(importCall).toBeTruthy();
      const body = JSON.parse(String((importCall?.[1] as RequestInit).body));
      expect(body.sessions[0].sessionId).toBe("session-a");
      expect(body.relinkSourcePath).toBe("/workspace");
      expect(body.workspaceId).toBe("workspace-a");
    } finally {
      fetchSpy.mockRestore();
      confirm.mockRestore();
    }
  });

  it("stays hidden when embedded so plugin-shell owns the layout", () => {
    const store = createSettingsStore();
    renderApp(store);
    act(() => store.getState().setEmbedded(true));
    expect(document.querySelector(".settings-panel")).toBe(null);
  });
});

describe("workspace backup feedback", () => {
  function renderBackup() {
    const record = {
      id: "backup-a",
      workspaceId: "workspace-a",
      workspaceRoot: "D:/isolated",
      createdAt: "2026-11-25T00:00:00Z",
      sizeBytes: 10,
      apps: ["notes"],
    };
    const invoke = vi.fn(async (command: string) => {
      if (command === "list_workspace_backups") return [record];
      if (command === "workspace_restore_outcome") return null;
      throw new Error("Cannot delete backup: fixture");
    });
    const controller = controllerStub();
    controller.backupStore = createBackupStore({ getWorkspaceId: () => record.workspaceId, invoke });
    controller.backupStore.setState({
      workspaceId: record.workspaceId,
      status: t("Workspace backup created"),
      backups: [record],
    });
    render(<SettingsApp store={createSettingsStore()} controller={controller} />);
    openDisclosure("#settings-data-section");
    return {
      invoke,
      buttons: document.querySelectorAll<HTMLButtonElement>(".workspace-backup-item button"),
      status: required("#workspace-backup-status"),
    };
  }

  it("identifies the queued backup even when it is older than the seven newest", async () => {
    const workspaceId = "workspace-a";
    const backups = Array.from({ length: 8 }, (_, index) => ({
      id: `backup-${index}`,
      workspaceId,
      workspaceRoot: "D:/isolated",
      createdAt: new Date(Date.UTC(2026, 10, 25 - index)).toISOString(),
      sizeBytes: index + 1,
      apps: ["notes"],
    }));
    let outcome: object | null = {
      pending: {
        requestId: "0123456789abcdef0123456789abcdef",
        workspaceId,
        backupId: "backup-7",
      },
    };
    const invoke = vi.fn(async (command: string) => {
      if (command === "list_workspace_backups") return backups;
      if (command === "workspace_restore_outcome") return outcome;
      throw new Error("Unexpected mutation");
    });
    const controller = controllerStub();
    const backupStore = createBackupStore({ getWorkspaceId: () => workspaceId, invoke });
    controller.backupStore = backupStore;
    render(<SettingsApp store={createSettingsStore()} controller={controller} />);
    openDisclosure("#settings-data-section");

    await act(() => backupStore.getState().load());
    const rows = () => [...document.querySelectorAll(".workspace-backup-item")];
    const queuedRows = () =>
      rows().filter((row) => row.textContent?.includes(t("Queued for restore")));
    expect(rows()).toHaveLength(8);
    expect(queuedRows()).toEqual([rows()[7]]);
    const [queuedDelete, queuedRestore] = rows()[7].querySelectorAll("button");
    expect(queuedDelete.disabled).toBe(true);
    expect(queuedRestore.disabled).toBe(true);
    expect(rows()[0].querySelector("button")?.disabled).toBe(false);

    outcome = null;
    await act(() => backupStore.getState().load());
    expect(rows()).toHaveLength(7);
    expect(queuedRows()).toHaveLength(0);
    expect(invoke.mock.calls.map(([command]) => command)).toEqual([
      "list_workspace_backups", "workspace_restore_outcome",
      "list_workspace_backups", "workspace_restore_outcome",
    ]);
  });
  it("shows the refresh action and protects the snapshot while restore status is unknown", async () => {
    const workspaceId = "workspace-a";
    const backups = ["pending", "other"].map(id => ({
      id, workspaceId, workspaceRoot: "D:/isolated",
      createdAt: "2026-12-01T00:00:00.000Z", sizeBytes: 12, apps: ["notes"],
    }));
    let outcomeAvailable = false;
    const invoke = vi.fn(async (command: string) => {
      if (command === "list_workspace_backups") return backups;
      if (command === "restore_workspace_backup") throw Error("Restore response lost");
      if (command === "workspace_restore_outcome" && outcomeAvailable) return null;
      throw Error("Restore status unavailable");
    });
    const controller = controllerStub();
    controller.backupStore = createBackupStore({ getWorkspaceId: () => workspaceId, invoke });
    const view = render(<SettingsApp store={createSettingsStore()} controller={controller} />);
    openDisclosure("#settings-data-section");
    await act(() => controller.backupStore.getState().restoreBackup("pending"));
    expect(view.getByText(t("Restore status is unknown. Refresh before trying again."))).toBeTruthy();
    const section = view.container.querySelector("#workspace-backup-section") as HTMLElement;
    const rows = [...section.querySelectorAll(".workspace-backup-item")];
    const [pendingDelete, pendingRestore] = rows[0].querySelectorAll("button");
    const [otherDelete, otherRestore] = rows[1].querySelectorAll("button");
    expect(pendingDelete.disabled).toBe(true);
    expect(pendingRestore.disabled).toBe(true);
    expect(otherDelete.disabled).toBe(false);
    expect(otherRestore.disabled).toBe(true);
    outcomeAvailable = true;
    fireEvent.click(within(section).getByRole("button", { name: t("Refresh") }));
    await waitFor(() => expect(pendingRestore.disabled).toBe(false));
    expect(view.queryByText(t("Restore status is unknown. Refresh before trying again."))).toBeNull();
  });

  it("announces a later delete error instead of the previous success", async () => {
    const { buttons, status } = renderBackup();
    const confirm = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    try {
      expect(status.textContent).toBe(t("Workspace backup created"));
      fireEvent.click(buttons[0]);
      await waitFor(() => expect(status.getAttribute("role")).toBe("alert"));
      expect(status.textContent).toBe(t("Could not delete the backup."));
    } finally {
      confirm.mockRestore();
    }
  });

  it("keeps both workspace backup actions idle when confirmation is unavailable", async () => {
    const { buttons, invoke } = renderBackup();
    vi.stubGlobal("confirm", undefined);
    try {
      await act(async () => { fireEvent.click(buttons[0]); });
      await act(async () => { fireEvent.click(buttons[1]); });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
