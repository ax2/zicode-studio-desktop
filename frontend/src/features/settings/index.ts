export { openModelPreferences } from "../../../../packages/studio-sdk/app-model-preferences";
import { createElement, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { t } from "../../shared/i18n";
import { createBackupStore } from "./backupStore";
import { type ConfigGatewayLike, createConfigStore } from "./configStore";
import { type CostDashboardData, createCostDashboardStore } from "./costDashboardStore";
import type { SettingsTabKey } from "./logic";
import { createMemoryStore } from "./memoryStore";
import { createPackageBrowseStore, type HostControlGatewayLike } from "./packageBrowseStore";
import { createRemoteAccessStore, type RemoteAccessGateway } from "./remoteAccessStore";
import {
  SettingsApp,
  SettingsContent,
  type SettingsController,
  SettingsNav,
} from "./SettingsPanelApp";
import { createSettingsWidgetsStore } from "./settingsWidgetsStore";
import { createSettingsStore, type SettingsStore } from "./store";
import { createUpdateNotice, observeUpdatesPage, type UpdateNoticeOptions } from "./updateNotice";
import { CHECK_INTERVAL_MS, useAppUpdaterStore } from "./updaterStore";

export interface SettingsPanelOptions {
  data?: unknown;
  getWorkspaceId?: () => string | undefined;
  control?: unknown;
  remoteAccessGateway?: unknown;
  configGateway?: unknown;
  onModelConfigurationChanged?: unknown;
  onThinkingChanged?: (level: string) => void;
  runtime?: unknown;
  getTarget?: () => unknown;
  onError?: (error: unknown) => void;
  notify?: (message: unknown) => void;
}

export interface SettingsPanelHandle {
  openSettings(tabKey?: string, opts?: { updateHash?: boolean }): void;
  closeSettings(opts?: { clearHash?: boolean }): void;
  getActiveTab(): SettingsTabKey;
  observeUpdatesPage(listener: (visible: boolean) => void): () => void;
  setOpenHandler(handler: ((tab: SettingsTabKey | null) => void) | null): void;
  renderNavigation(container: HTMLElement | null | undefined): void;
  renderContent(container: HTMLElement | null | undefined): void;
  deactivate(): void;
  thinkingControl: { updateUI(level: string): void; setLevel(level: string): Promise<void> };
  setTarget(target: unknown): void;
  selectScene(id: string): void;
}

export function setupSettingsPanel(options: SettingsPanelOptions = {}): SettingsPanelHandle {
  const getTarget = options.getTarget ?? (() => null);
  const store: SettingsStore = createSettingsStore();
  const configStore = createConfigStore({
    configGateway:
      (options.configGateway as ConfigGatewayLike | undefined) ??
      ({
        call: async () => ({ ok: false, error: "Configuration gateway unavailable." }),
      } as ConfigGatewayLike),
    getTarget: getTarget as () => { sceneId?: string } | null,
    onModelConfigurationChanged: options.onModelConfigurationChanged as
      | (() => void | Promise<void>)
      | undefined,
    invoke: (
      globalThis as {
        __TAURI__?: {
          core?: {
            invoke?: (command: string, params?: Record<string, unknown>) => Promise<unknown>;
          };
        };
      }
    ).__TAURI__?.core?.invoke,
  });
  const memoryStore = createMemoryStore(
    (options.configGateway as ConfigGatewayLike | undefined) ??
      ({
        call: async () => ({ ok: false, error: "Configuration gateway unavailable." }),
      } as ConfigGatewayLike),
  );
  const remoteAccessStore = createRemoteAccessStore(
    (options.remoteAccessGateway as RemoteAccessGateway | null | undefined) ?? null,
  );
  const backupStore = createBackupStore({
    invoke: (
      globalThis as {
        __TAURI__?: {
          core?: {
            invoke?: (command: string, params?: Record<string, unknown>) => Promise<unknown>;
          };
        };
      }
    ).__TAURI__?.core?.invoke,
    getWorkspaceId: options.getWorkspaceId,
  });
  const costDashboardStore = createCostDashboardStore();
  const packageBrowseStore = createPackageBrowseStore({
    control: (options.control as HostControlGatewayLike | null | undefined) ?? null,
    notify: options.notify as
      | ((message: { type: string; title: string; message: string; detail?: string }) => void)
      | undefined,
  });
  const widgetsStore = createSettingsWidgetsStore({
    onThinkingChanged: options.onThinkingChanged,
    runtime: options.runtime as
      | {
          request(
            operation: { type: string; level: string },
            target: unknown,
            options?: { idempotencyKey?: string },
          ): Promise<unknown>;
        }
      | undefined,
    getTarget: getTarget as () => { sceneId?: string } | null,
    invoke: (
      globalThis as {
        __TAURI__?: {
          core?: {
            invoke?: (command: string, params?: Record<string, unknown>) => Promise<unknown>;
          };
        };
      }
    ).__TAURI__?.core?.invoke,
    onError: options.onError,
  });

  const rootElement = document.getElementById("settings-root");
  let panelRoot: Root | null = null;
  let navRoot: Root | null = null;
  let contentRoot: Root | null = null;
  let embeddedActive = false;

  const controller: SettingsController = {
    configStore,
    memoryStore,
    remoteAccessStore,
    backupStore,
    costDashboardStore,
    packageBrowseStore,
    widgetsStore,
    getWorkspaceId: options.getWorkspaceId,
    getSceneId: () => (getTarget() as { sceneId?: string } | null)?.sceneId ?? "programming",
    wireVanilla() {},
    loadForTab(tab) {
      if (tab === "general") {
        void widgetsStore.getState().loadSceneProfiles();
        void backupStore.getState().load();
        void memoryStore.getState().load();
      } else if (tab === "usage") {
        if (options.data && options.getWorkspaceId) {
          void costDashboardStore
            .getState()
            .load(options.data as CostDashboardData, options.getWorkspaceId);
        }
      } else if (tab === "extensions") {
        void packageBrowseStore.getState().loadInstalled();
      } else if (tab === "configuration") {
        void configStore.getState().loadAll();
      } else if (tab === "remote-access") {
        void remoteAccessStore.getState().load();
      }
    },
    reloadVisibleConfiguration() {
      const state = store.getState();
      if (state.activeTab !== "configuration") return;
      if (!embeddedActive && !state.open) return;
      controller.loadForTab("configuration");
    },
    setTarget(target) {
      widgetsStore.getState().setTarget(target as { sceneId?: string } | null);
      configStore.getState().setTarget(target as { sceneId?: string } | null);
      const previousWorkspace = backupStore.getState().workspaceId;
      backupStore.getState().syncWorkspace();
      const settingsState = store.getState();
      if (
        previousWorkspace !== backupStore.getState().workspaceId &&
        settingsState.activeTab === "general" &&
        (embeddedActive || settingsState.open)
      ) {
        void backupStore.getState().load();
      }
      controller.reloadVisibleConfiguration();
    },
  };

  if (rootElement) {
    panelRoot = createRoot(rootElement);
    flushSync(() => {
      panelRoot?.render(createElement(SettingsApp, { store, controller }));
    });
  }

  store.getState().restoreFromHash();

  // plugin-shell clears and rebuilds the sidebar/main containers on every
  // activation (replaceChildren). Mount each React tree inside a wrapper so a
  // cleared container never leaves React's root referencing destroyed nodes.
  function mountNavRoot(container: HTMLElement, element: ReactNode) {
    if (navRoot) {
      navRoot.unmount();
      navRoot = null;
    }
    container.querySelector('[data-settings-root="nav"]')?.remove();
    const wrapper = document.createElement("div");
    wrapper.dataset.settingsRoot = "nav";
    container.append(wrapper);
    navRoot = createRoot(wrapper);
    navRoot.render(element);
  }

  function mountContentRoot(container: HTMLElement, element: ReactNode) {
    if (contentRoot) {
      contentRoot.unmount();
      contentRoot = null;
    }
    container.querySelector('[data-settings-root="content"]')?.remove();
    const wrapper = document.createElement("div");
    wrapper.dataset.settingsRoot = "content";
    container.append(wrapper);
    contentRoot = createRoot(wrapper);
    contentRoot.render(element);
  }

  return {
    openSettings: (tabKey = "general", opts) => store.getState().openSettings(tabKey, opts),
    closeSettings: (opts) => store.getState().closeSettings(opts),
    getActiveTab: () => store.getState().activeTab,
    observeUpdatesPage: (listener) => observeUpdatesPage(store, listener),
    setOpenHandler(handler) {
      store.getState().setOpenHandler(handler);
    },
    renderNavigation(container) {
      if (!container) return;
      embeddedActive = true;
      store.getState().setEmbedded(true);
      store.getState().hide();
      mountNavRoot(container, createElement(SettingsNav, { store }));
    },
    renderContent(container) {
      if (!container) return;
      embeddedActive = true;
      store.getState().setEmbedded(true);
      store.getState().hide();
      mountContentRoot(container, createElement(SettingsContent, { store, controller }));
      controller.loadForTab(store.getState().activeTab);
      void store.getState().loadVersions();
    },
    deactivate() {
      embeddedActive = false;
      store.getState().setEmbedded(false);
      navRoot?.unmount();
      navRoot = null;
      contentRoot?.unmount();
      contentRoot = null;
    },
    thinkingControl: {
      setLevel: (level) => widgetsStore.getState().setThinkingLevel(level),
      updateUI(level: string) {
        widgetsStore.getState().updateThinkingUI(level);
      },
    },
    setTarget(target) {
      controller.setTarget(target);
    },
    selectScene(id) {
      widgetsStore.getState().setSceneSelected(id);
    },
  };
}

export interface AppUpdaterHandle {
  checkNow(options?: { silent?: boolean }): Promise<unknown>;
  installUpdate(): Promise<void>;
  dispose(): void;
}

export function setupAppUpdater({
  logger = console,
  enabled = false,
  settingsPanel = null,
  notify,
}: UpdateNoticeOptions & {
  logger?: { warn?: (..._args: unknown[]) => void };
  enabled?: boolean;
} = {}): AppUpdaterHandle {
  useAppUpdaterStore.getState().configure(enabled, logger);

  const statusEl = document.getElementById("setting-update-status");
  const checkBtn = document.getElementById("btn-check-updates") as HTMLButtonElement | null;
  const sidebarBtn = document.getElementById("sidebar-update-btn") as HTMLButtonElement | null;

  const notice = createUpdateNotice({ settingsPanel, notify });
  function syncDom() {
    const state = useAppUpdaterStore.getState();
    if (statusEl) statusEl.textContent = state.status || "Click to check";
    if (checkBtn) {
      checkBtn.textContent = state.button || "Check now";
      checkBtn.disabled = state.disabled;
      checkBtn.dataset.mode = state.canInstall ? "install" : "check";
      checkBtn.setAttribute("aria-disabled", state.disabled ? "true" : "false");
      checkBtn.setAttribute("aria-busy", state.disabled ? "true" : "false");
    }
    if (sidebarBtn) sidebarBtn.classList.toggle("hidden", !state.sidebarVisible);
    notice.sync(state);
  }

  const unsubscribe = useAppUpdaterStore.subscribe(syncDom);
  syncDom();

  const listeners = new AbortController();
  const { signal } = listeners;
  let interval: number | undefined;
  if (enabled) {
    const invoke = (globalThis as { __TAURI__?: { core?: { invoke(name: string): Promise<unknown> } } }).__TAURI__?.core?.invoke;
    if (invoke) {
      void invoke("take_desktop_update_result").then((value: unknown) => {
        const receipt = value as { success?: boolean; version?: string; message?: string } | null;
        if (signal.aborted || !receipt?.version || typeof receipt.success !== "boolean") return;
        const summary = t(receipt.success ? "Installed version {version}" : "Could not install version {version}")
          .replace("{version}", receipt.version);
        useAppUpdaterStore.setState({ lastInstallResult: !receipt.success && receipt.message
          ? `${summary} — ${receipt.message}` : summary });
      }).catch(() => {});
    }
    sidebarBtn?.addEventListener("click", () => {
      settingsPanel?.openSettings?.("updates");
    }, { signal });

    function checkIfDue() {
      const state = useAppUpdaterStore.getState();
      if (Date.now() - state.lastCheckMs >= CHECK_INTERVAL_MS) void state.backgroundCheck();
    }
    window.addEventListener("focus", checkIfDue, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") checkIfDue();
    }, { signal });
    interval = window.setInterval(checkIfDue, CHECK_INTERVAL_MS);

    window.addEventListener("picot-update-channel-changed", () => {
      useAppUpdaterStore.getState().showIdle();
      void useAppUpdaterStore.getState().backgroundCheck();
    }, { signal });

    void useAppUpdaterStore.getState().restoreMode().then(() => {
      if (!signal.aborted) return useAppUpdaterStore.getState().backgroundCheck();
    });
  }

  return {
    checkNow: (options) => useAppUpdaterStore.getState().checkNow(options),
    installUpdate: () => useAppUpdaterStore.getState().installUpdate(),
    dispose() {
      listeners.abort();
      window.clearInterval(interval);
      unsubscribe();
      notice.dispose();
    },
  };
}

export {
  isSettingsHash,
  normalizeSettingsTabKey,
  SETTINGS_TABS,
  settingsHashForTab,
  tabFromSettingsHash,
} from "./logic";
export {
  fallbackSceneProfiles,
  getSelectedSceneId,
  normalizeSceneId,
  persistSelectedScene,
} from "./sceneProfiles";
export { createSettingsStore } from "./store";
