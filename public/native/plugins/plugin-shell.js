import { isWorkspaceApplicationVisible, MULTI_PROJECT_UI_ENABLED } from "../workspace/workspace-mode.js";
import { t } from "../../i18n.js";
import { loadUpgradeFavorites } from "../features/quick-tool-favorites.js";
import { createPluginSidebarAvailability } from "./plugin-sidebar-availability.js";
import { mountToolCenter } from "../react/tool-center.js";
import { createRetainedToolCenter } from "./retained-tool-center.js";
import { applicationDirectory, primaryActivities, TOOL_CENTER_ID } from "./tool-navigation.js";
import { MOBILE_SHELL_QUERY } from "../../ui/sidebar-toggle.js";
import { renderPluginManagerView } from "../react/plugin-manager-view.js";
import {
  setupPluginActivityBar,
  setupPluginShellSurfaces,
} from "../react/plugin-shell.js";
import { MOBILE_HISTORY_LAYER_KEY, setupMobileHistoryLayer } from "../utils/mobile-history-layer.js";
import { pluginCommandEntries } from "./plugin-command-entries.js";
import { createBuiltinPluginRegistry } from "./plugin-registry.js";
import { resourceViewTarget } from "./plugin-view-resource.js";
import { createHabitsEntry, HABITS_APP_ID, HABITS_PACKAGE_ID } from "./habits-entry.js";
import { IDPHOTO_HISTORY_PACKAGE_ID } from "./idphoto-history-entry.js";
import { FINANCE_LEDGER_PACKAGE_ID } from "./finance-ledger-entry.js";

const CHAT_PLUGIN_ID = "core.chat";
const WATCH_APP_ID = "com.zicode.watch";
const WATCH_HISTORY_PACKAGE_ID = "com.zicode.watch.studio-package";
const WATCH_HISTORY_VIEW_ID = "watch.history";
const WATCH_MANAGED_VIEW_ID = "watch.main";
const WATCH_PACKAGE_VIEWS = new Map([["0.1.0", WATCH_HISTORY_VIEW_ID], ["1.0.0", WATCH_MANAGED_VIEW_ID]]);
const MANAGER_VIEW_ID = "core.pluginManager";
const SETTINGS_VIEW_ID = "core.settings";
const HELP_VIEW_ID = "core.help";
const MANAGER_FILTER_STORAGE_KEY = "zicode.plugin-manager.filter";
const SHELL_VIEW_IDS = new Set([MANAGER_VIEW_ID, SETTINGS_VIEW_ID, HELP_VIEW_ID, TOOL_CENTER_ID]);
const COMPACT_CONTENT_FIRST_IDS = new Set([
  SETTINGS_VIEW_ID,
  "com.zicode.automation",
  "com.zicode.tasks",
  "com.zicode.mail",
]);
const MOBILE_PRIMARY_ACTIVITY_IDS = new Set([
  "com.zicode.mail",
  CHAT_PLUGIN_ID,
  "com.zicode.projects",
  TOOL_CENTER_ID,
]);
export const PLUGIN_HISTORY_STATE_KEY = "zicodePluginId";

export function setupPluginShell({
  registry = createBuiltinPluginRegistry(),
  canManagePlugins = true,
  capabilityGateway = null,
  commandGateway = null,
  getTarget = () => null,
  prepareChat = null,
  toolModels,
  getProject = () => null,
  openSettings = () => {},
  openHelp = () => {},
  settingsApp = null,
  helpApp = null,
  notesApp = null,
  financeApp = null,
  artifactApp = null,
  builtinApps = {},
  pluginViewHost = null,
  openCommandPalette = () => {},
  toolAccessStore = undefined,
  openFinanceWorkbench = () => {},
  selectDeveloperPlugin = null,
  installDeveloperPlugin = null,
  selectSignedPlugin = null,
  installSignedPlugin = null,
  rollbackSignedPlugin = null,
  revokePublisher = null,
  notify = () => {},
} = {}) {
  const appLayout = document.querySelector(".app-layout");
  const sidebar = document.getElementById("sidebar");
  const main = document.querySelector(".main");
  const header = main?.querySelector(".header");
  if (!appLayout || !sidebar || !main || !header) return null;
  const sidebarAvailability = createPluginSidebarAvailability(sidebar);

  const chatSidebarElements = [
    sidebar.querySelector(".sidebar-header"),
    document.getElementById("session-list"),
    sidebar.querySelector(".sidebar-footer"),
  ].filter(Boolean);
  const chatMainElements = [...main.children].filter((element) => element !== header);
  const sidePanels = [
    document.getElementById("super-agent-runtime"),
    document.getElementById("file-sidebar"),
  ].filter(Boolean);
  const surfaceStates = new WeakMap();
  let pendingDisabledPluginId = null;
  let failedRenderPluginId = null;
  const applicationViews = new Map(
    Object.entries({
      "com.zicode.notes": notesApp,
      "com.zicode.finance": financeApp,
      "com.zicode.artifacts": artifactApp,
      ...builtinApps,
    }).filter(([, app]) => app),
  );
  const habitsApp = applicationViews.get(HABITS_APP_ID);
  const habitsEntry = habitsApp && createHabitsEntry({
    builtin: habitsApp,
    getTarget,
    getPackage: () => registry.get(HABITS_PACKAGE_ID),
    gateway: canManagePlugins ? commandGateway : null,
    viewHost: pluginViewHost,
  });

  function toggleSurface(element, visible) {
    if (!visible) {
      if (!surfaceStates.has(element)) {
        surfaceStates.set(element, {
          ariaHidden: element.getAttribute("aria-hidden"),
          inert: element.hasAttribute("inert"),
        });
      }
      element.classList.add("plugin-surface-hidden");
      element.setAttribute("inert", "");
      element.setAttribute("aria-hidden", "true");
      return;
    }
    element.classList.remove("plugin-surface-hidden");
    const original = surfaceStates.get(element);
    if (!original) return;
    if (original.ariaHidden === null) element.removeAttribute("aria-hidden");
    else element.setAttribute("aria-hidden", original.ariaHidden);
    if (!original.inert) element.removeAttribute("inert");
    surfaceStates.delete(element);
  }

  function showPluginViewFailure(container, location) {
    container.replaceChildren();
    const panel = document.createElement("div");
    panel.className = "plugin-view-error";
    const title = document.createElement("strong");
    title.textContent = t("Plugin view could not be loaded");
    panel.append(title);
    if (location === "main") {
      const frame = document.createElement("section");
      frame.className = "plugin-view-frame-container plugin-view-frame-container--main";
      frame.append(panel);
      container.append(frame);
    } else {
      container.append(panel);
    }
  }

  const activityBarHost = document.createElement("div");
  activityBarHost.className = "plugin-activity-bar-host";
  const activityBarApi = setupPluginActivityBar({
    container: activityBarHost,
    handlers: {
      onActivate: (item) => activateFromNavigation(item.id),
      onSystemActivate: (item) => {
        if (item.onClick) item.onClick();
        else activateFromNavigation(item.id);
      },
      onMoreClick: () => {
        if (mobileActivityMenu.hidden) openMobileActivityMenu();
        else closeMobileActivityMenu({ restoreFocus: true });
      },
      onBackdropClick: () => closeMobileActivityMenu({ restoreFocus: true }),
      onMenuClose: () => closeMobileActivityMenu({ restoreFocus: true }),
      onMenuItemClick: (item) => {
        if (item.id === "core.files" || item.id === "core.commands") {
          closeMobileActivityMenu({ discardHistory: true });
        }
        if (item.onClick) item.onClick();
        else activateFromNavigation(item.id);
      },
    },
  });
  const shellSurfaces = setupPluginShellSurfaces();
  const activityBar = activityBarApi.getBar();
  const mobileMoreButton = activityBar?.querySelector("[data-mobile-activity-more]") ?? null;
  const mobileActivityMenu = activityBar?.querySelector("[data-mobile-activity-menu]") ?? null;
  const pluginSidebar = buildPluginSidebar();
  const pluginMain = buildPluginMain();
  appLayout.insertBefore(activityBarHost, sidebar);
  sidebar.append(pluginSidebar);
  main.append(pluginMain);

  let activePluginId = CHAT_PLUGIN_ID;
  const receiveNoteDraft = notesApp?.receiveIncomingDraft
    ? (input, isCurrent, verify) => notesApp.receiveIncomingDraft(input, isCurrent, verify) : undefined;
  const toolCenter = createRetainedToolCenter(mountToolCenter);
  let catalogRevision = 0;
  let pendingUnavailablePluginId = null;
  const activityBadges = new Map();
  let managerFilter = loadManagerFilter();
  let registrySceneId = null;
  const mobileShellMedia = globalThis.matchMedia?.(MOBILE_SHELL_QUERY);

  function watchHasStorage() {
    const watch = registry.get(WATCH_APP_ID);
    return watch?.enabled === true && watch.permissions?.["storage.plugin"] === true;
  }

  let watchMount = null;

  function watchPackageEntry(plugin = registry.get(WATCH_HISTORY_PACKAGE_ID)) {
    const viewId = WATCH_PACKAGE_VIEWS.get(plugin?.version);
    if (!canManagePlugins || !pluginViewHost || plugin?.origin !== "developer" || !plugin.enabled ||
        !plugin.activationReview?.packageRevision || !plugin.permissions?.["storage.plugin"] ||
        !viewId || !plugin.views?.some(view => view.id === viewId && view.location === "main" &&
          view.entry === "views/main.html") || !watchHasStorage()) return null;
    // The Host verifies the registered content when it serves this View and again on invocation.
    const stamp = JSON.stringify([viewId, plugin.activationReview.packageRevision,
      plugin.permissions["network.fetch"], registry.get(WATCH_APP_ID)?.permissions?.["network.fetch"]]);
    return { plugin, viewId, stamp };
  }

  function unmountWatchPackage() {
    if (!watchMount) return;
    watchMount = null;
    pluginViewHost?.deactivate?.(WATCH_HISTORY_PACKAGE_ID);
  }

  function watchHistoryFallbackId() {
    if (watchHasStorage()) return WATCH_APP_ID;
    return canManagePlugins ? MANAGER_VIEW_ID : CHAT_PLUGIN_ID;
  }

  function pluginAvailableOnClient(plugin) {
    if ([HABITS_PACKAGE_ID, IDPHOTO_HISTORY_PACKAGE_ID, FINANCE_LEDGER_PACKAGE_ID].includes(plugin?.id)) return false;
    if (plugin?.id === WATCH_HISTORY_PACKAGE_ID) return watchPackageEntry(plugin)?.viewId === WATCH_HISTORY_VIEW_ID;
    return (
      canManagePlugins ||
      (plugin?.origin !== "developer" && plugin?.origin !== "signed")
    );
  }

  function historyState(value = globalThis.history?.state) {
    return value && typeof value === "object" && !Array.isArray(value) ? { ...value } : {};
  }

  function requestedAppPluginId() {
    return new URLSearchParams(globalThis.location?.search || "").get("app");
  }

  function writePluginHistory(pluginId, mode = "replace") {
    if (!globalThis.history) return;
    const state = { ...historyState(), [PLUGIN_HISTORY_STATE_KEY]: pluginId };
    const url = new URL(globalThis.location.href);
    if (pluginId !== CHAT_PLUGIN_ID || url.searchParams.has("app")) url.searchParams.set("app", pluginId);
    globalThis.history[mode === "push" ? "pushState" : "replaceState"](state, "", url);
  }

  let mobileMenuUrl;
  let pendingMobileMenuBack;
  const handlePluginPopState = (event) => {
    // Removing the More menu's history entry keeps the current application active.
    if (pendingMobileMenuBack?.url === globalThis.location.href) return;
    const pluginId = event.state?.[PLUGIN_HISTORY_STATE_KEY] || requestedAppPluginId() || CHAT_PLUGIN_ID;
    activate(pluginId, { focus: false });
  };
  globalThis.addEventListener?.("popstate", handlePluginPopState);

  let mobileMenuHistory = null;
  function closeMobileActivityMenu({
    restoreFocus = false,
    fromHistory = false,
    discardHistory = false,
  } = {}) {
    if (!mobileActivityMenu || mobileActivityMenu.hidden) return;
    activityBarApi.commit({ mobileOpen: false });
    if (!fromHistory && !pendingMobileMenuBack) {
      const replace = discardHistory || globalThis.location.href !== mobileMenuUrl;
      if (mobileMenuHistory?.leave({ replace }) && !replace) {
        let finish;
        const done = new Promise((resolve) => { finish = resolve; });
        pendingMobileMenuBack = { url: mobileMenuUrl, done, finish };
      }
    }
    if (restoreFocus) mobileMoreButton.focus({ preventScroll: true });
  }

  function openMobileActivityMenu() {
    if (!mobileActivityMenu) return;
    activityBarApi.commit({ mobileOpen: true });
    mobileMenuUrl = globalThis.location.href;
    if (!pendingMobileMenuBack) mobileMenuHistory?.enter();
    mobileActivityMenu.querySelector("button:not([disabled])")?.focus({ preventScroll: true });
  }

  mobileMenuHistory = setupMobileHistoryLayer({
    id: "application-menu",
    isActive: () => !pendingMobileMenuBack && !mobileActivityMenu.hidden,
    onBack: () => closeMobileActivityMenu({ restoreFocus: true, fromHistory: true }),
  });
  const handleMobileMenuBack = () => {
    const pending = pendingMobileMenuBack;
    if (!pending) return;
    pendingMobileMenuBack = undefined;
    if (!mobileActivityMenu.hidden) {
      if (mobileMenuUrl === pending.url && globalThis.location.href === pending.url) mobileMenuHistory?.enter();
      else closeMobileActivityMenu({ fromHistory: true });
    }
    pending.finish(true);
  };
  globalThis.addEventListener?.("popstate", handleMobileMenuBack);

  // More/backdrop/close/menu-item clicks are wired through the React activity
  // bar handlers; only the focus trap and Escape need a native listener on the
  // (stable) menu element.
  mobileActivityMenu?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeMobileActivityMenu({ restoreFocus: true });
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = [...mobileActivityMenu.querySelectorAll("button:not([disabled])")];
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
  const handleMobileShellChange = () => {
    if (!mobileShellMedia?.matches) closeMobileActivityMenu();
    updateActivitySelection(activePluginId);
  };
  mobileShellMedia?.addEventListener?.("change", handleMobileShellChange);
  window.addEventListener("resize", handleMobileShellChange);

  let activationTail = Promise.resolve();
  let pendingActivation = null;

  function activate(pluginId, { focus = true, historyMode = "none" } = {}) {
    // The settings/help system items route through both activateFromNavigation
    // and the app's open handler, which may re-enter activate for the same
    // target while the first activation is still awaiting its async guard.
    // Share concurrent same-target activation so the second call can await
    // completion without running the switch logic twice.
    if (pendingActivation?.pluginId === pluginId) return pendingActivation.promise;
    const activation = activationTail.then(() => activateInner(pluginId, { focus, historyMode }));
    // Queue distinct requests in arrival order, including after a rejected activation.
    activationTail = activation.then(() => {}, () => {});
    pendingActivation = { pluginId, promise: activation };
    const clearPending = () => {
      if (pendingActivation?.promise === activation) pendingActivation = null;
    };
    void activation.then(clearPending, clearPending);
    return activation;
  }

  function restoreWatchEntry(isCurrent = () => true) {
    const activation = activationTail.then(() => {
      if (activePluginId !== WATCH_HISTORY_PACKAGE_ID || !isCurrent()) return;
      unmountWatchPackage();
      return activateInner(watchHistoryFallbackId(), { focus: false, historyMode: "replace" });
    });
    activationTail = activation.catch(error => notify(error?.message ?? String(error)));
  }

  async function activateInner(pluginId, { focus = true, historyMode = "none" } = {}) {
    if (pluginId === WATCH_HISTORY_PACKAGE_ID) {
      const entry = watchPackageEntry();
      if (entry?.viewId === WATCH_MANAGED_VIEW_ID) pluginId = WATCH_APP_ID;
      else if (!entry) pluginId = watchHistoryFallbackId();
    }
    if (!isWorkspaceApplicationVisible(pluginId)) pluginId = TOOL_CENTER_ID;
    const previousPluginId = activePluginId;
    if (
      !SHELL_VIEW_IDS.has(pluginId) &&
      (!registry.isEnabled(pluginId) || !pluginAvailableOnClient(registry.get(pluginId)))
    ) {
      pluginId = CHAT_PLUGIN_ID;
    }
    const activeApplication = applicationViews.get(activePluginId);
    if (
      pluginId !== activePluginId &&
      (await activeApplication?.canDeactivate?.()) === false
    ) {
      return;
    }
    if (pluginId === CHAT_PLUGIN_ID && prepareChat && !(await prepareChat())) return;
    if (activePluginId === SETTINGS_VIEW_ID && pluginId !== SETTINGS_VIEW_ID) {
      settingsApp?.deactivate?.();
    }
    if (pluginId !== activePluginId && activePluginId === HABITS_APP_ID) {
      if (habitsEntry?.packageActive() &&
          (await pluginViewHost.canDeactivate?.(HABITS_PACKAGE_ID)) === false) return;
      habitsEntry?.leave();
    }
    if (pluginId !== activePluginId && watchMount) {
      if ((await pluginViewHost?.canDeactivate?.(WATCH_HISTORY_PACKAGE_ID)) === false) return;
      unmountWatchPackage();
    }
    if (pluginId !== activePluginId) activeApplication?.deactivate?.();
    const previousPlugin = registry.get(activePluginId);
    if (
      pluginId !== activePluginId &&
      (previousPlugin?.origin === "developer" || previousPlugin?.origin === "signed") &&
      (await pluginViewHost?.canDeactivate?.(activePluginId)) === false
    ) {
      return;
    }
    if (
      pluginId !== activePluginId &&
      (previousPlugin?.origin === "developer" || previousPlugin?.origin === "signed")
    ) {
      pluginViewHost?.deactivate?.(activePluginId);
    }
    activePluginId = pluginId;
    closeMobileActivityMenu();
    if (pluginId === CHAT_PLUGIN_ID) activityBadges.delete(CHAT_PLUGIN_ID);
    const isChat = pluginId === CHAT_PLUGIN_ID;
    sidebarAvailability.sync(registry.get(pluginId));
    document.body.dataset.activePlugin = pluginId;
    for (const element of chatSidebarElements) toggleSurface(element, isChat);
    for (const element of chatMainElements) toggleSurface(element, isChat);
    for (const element of sidePanels) element.classList.toggle("plugin-shell-hidden", !isChat);
    toggleSurface(pluginSidebar, !isChat);
    toggleSurface(pluginMain, !isChat);
    sidebar.classList.toggle("plugin-sidebar-active", !isChat);
    main.classList.toggle("plugin-main-active", !isChat);

    renderActivities();
    if (!isChat) {
      renderSidebar(pluginId);
      renderMain(pluginId);
      if (previousPluginId !== pluginId) pluginMain.scrollTop = 0;
    }
    updateActivitySelection(pluginId);
    if (focus) {
      activityBar
        .querySelector(`[data-plugin-id="${escapeSelector(pluginId)}"]`)
        ?.focus({ preventScroll: true });
    }
    document.dispatchEvent(
      new CustomEvent("zicode:active-plugin-changed", { detail: { pluginId } }),
    );
    if (historyMode !== "none") {
      writePluginHistory(pluginId, previousPluginId === pluginId ? "replace" : historyMode);
    }
  }

  function renderActivities() {
    const activitiesItems = primaryActivities(registry.list(), pluginAvailableOnClient).map((plugin) => ({
      id: plugin.id,
      label: t(plugin.name),
      description: t(plugin.description),
      icon: plugin.icon,
      badge: activityBadges.get(plugin.id) ?? null,
    }));
    // The Files panel belongs to the Chat surface, so its activity button is
    // only offered while Chat is active; other apps keep the panel out of the
    // way instead of offering a shortcut that switches away from the view.
    const systemItems = [
      ...(activePluginId === CHAT_PLUGIN_ID
        ? [
            {
              id: "core.files",
              label: t("Files"),
              icon: "files",
              onClick: () => {
                document.getElementById("file-sidebar-toggle")?.click();
              },
              system: true,
            },
          ]
        : []),
      {
        id: "core.commands",
        label: t("Commands"),
        icon: "command",
        onClick: openCommandPalette,
        system: true,
      },
      {
        id: SETTINGS_VIEW_ID,
        label: t("Settings"),
        icon: "settings",
        onClick: () => {
          activateFromNavigation(SETTINGS_VIEW_ID);
          openSettingsSurface();
        },
        system: true,
      },
      {
        id: HELP_VIEW_ID,
        label: t("Help"),
        icon: "help",
        onClick: () => {
          activateFromNavigation(HELP_VIEW_ID);
          openHelpSurface();
        },
        system: true,
      },
    ];
    const secondaryPlugins = primaryActivities(registry.list(), pluginAvailableOnClient).filter(
      (plugin) => !MOBILE_PRIMARY_ACTIVITY_IDS.has(plugin.id),
    );
    // Keep every system action in the mobile overflow menu, including the
    // Files panel (only present while Chat is active). The desktop bar offers
    // Files as a direct button; on phones the header toggle plus this menu
    // entry make the panel reachable either way.
    const secondarySystemItems = systemItems;
    const secondaryItems = [
      ...secondaryPlugins.map((plugin) => ({
        id: plugin.id,
        label: t(plugin.name),
        description: t(plugin.description),
        icon: plugin.icon,
        onClick: () => activateFromNavigation(plugin.id),
      })),
      ...secondarySystemItems,
    ];
    activityBarApi.commit({ activities: activitiesItems, systemItems, secondaryItems });
  }

  // When the window was navigated to a new workspace in place, the URL keeps
  // `?app=<pluginId>` so the same application (notes, tasks, settings, …)
  // reopens instead of always landing on Chat.
  function initialAppPluginId() {
    // Settings restores its hash before Host catalog hydration finishes. Boot
    // must keep that route instead of replacing the restored view with Chat
    // (or a stale workspace ?app query).
    const hash = globalThis.location?.hash || "";
    if (settingsApp && (hash === "#/settings" || hash.startsWith("#/settings/"))) {
      return SETTINGS_VIEW_ID;
    }
    const requested = requestedAppPluginId();
    if (!requested || requested === HABITS_PACKAGE_ID) return CHAT_PLUGIN_ID;
    if (requested === WATCH_HISTORY_PACKAGE_ID || SHELL_VIEW_IDS.has(requested)) return requested;
    if (registry.isEnabled(requested)) {
      if (pluginAvailableOnClient(registry.get(requested))) return requested;
      pendingUnavailablePluginId = requested;
      return CHAT_PLUGIN_ID;
    }
    // A known-but-disabled plugin deep link silently landing on Chat is
    // confusing; remember it so we can explain what happened after boot.
    if (registry.get(requested)) pendingDisabledPluginId = requested;
    return CHAT_PLUGIN_ID;
  }

  async function activateFromNavigation(pluginId, { showNavigation = !COMPACT_CONTENT_FIRST_IDS.has(pluginId) } = {}) {
    if (pendingMobileMenuBack && !await pendingMobileMenuBack.done) return false;
    // The open More menu already has its own history entry. Turn it into
    // the destination entry so Back returns directly to the prior application.
    const fromMenu = !mobileActivityMenu?.hidden && globalThis.history?.state?.[MOBILE_HISTORY_LAYER_KEY] === "application-menu";
    closeMobileActivityMenu({ discardHistory: true });
    await activate(pluginId, { historyMode: fromMenu ? "replace" : "push" });
    if (activePluginId === pluginId) requestFunctionArea(showNavigation);
    return activePluginId === pluginId && failedRenderPluginId !== pluginId;
  }

  async function openViewOperationFromDirectory(operation, revision, scope) {
    if (operation?.kind !== "view-operation" || !operation.operationId || !operation.viewId ||
      !scope?.sceneId || !scope?.workspaceId || !capabilityGateway || !pluginViewHost) return false;
    const changed = () => Object.assign(new Error(t("Tool changed. Reload its details before retrying.")),
      { code: "catalog_changed" });
    const directoryRevision = catalogRevision;
    const current = () => {
      const target = getTarget();
      const plugin = registry.get(operation.pluginId);
      return target?.sceneId === scope.sceneId && target?.workspaceId === scope.workspaceId &&
        catalogRevision === directoryRevision && plugin?.enabled === true &&
        plugin.version === operation.version && plugin.viewOperationDirectoryProfile === true &&
        plugin.viewOperations?.some(item => item.id === operation.operationId && item.viewId === operation.viewId) &&
        plugin.views?.some(view => view.id === operation.viewId && view.location === "main");
    };
    if (!current()) throw changed();
    const fresh = await capabilityGateway.searchTools(scope.sceneId, { query: operation.operationId,
      pluginId: operation.pluginId, offset: 0, revision, includeViewOperations: true });
    if (!current() || !fresh.items?.some(item => item.kind === "view-operation" &&
      item.accessId === operation.accessId && item.operationId === operation.operationId &&
      item.viewId === operation.viewId && item.version === operation.version)) {
      throw changed();
    }
    if (!(await activateFromNavigation(operation.pluginId))) return false;
    if (!current()) throw changed();
    const mainViews = registry.get(operation.pluginId)?.views?.filter(view => view.location === "main") ?? [];
    if (mainViews[0]?.id !== operation.viewId) {
      pluginViewHost.renderContent(pluginMain, registry.get(operation.pluginId), operation.viewId);
    }
    return pluginViewHost.openViewOperation(registry.get(operation.pluginId), operation.operationId,
      operation.viewId, () => {
        if (!current() || !toolAccessStore) return;
        void toolAccessStore.mutate(scope, { kind: "recentRecord", id: operation.accessId })
          .catch(error => notify(error?.message ?? String(error)));
      }, current);
  }

  function requestFunctionArea(open = true) {
    document.dispatchEvent(
      new CustomEvent("zicode:function-area-request", { detail: { open } }),
    );
  }

  function renderSidebar(pluginId) {
    pluginSidebar.replaceChildren();
    const plugin = registry.get(pluginId);
    sidebarAvailability.sync(plugin);
    const application = applicationViews.get(pluginId);
    const hasOwnNavigation =
      pluginId === SETTINGS_VIEW_ID ||
      pluginId === HELP_VIEW_ID ||
      (application && typeof application.renderNavigation === "function");
    const title =
      pluginId === SETTINGS_VIEW_ID
        ? t("Settings")
        : pluginId === HELP_VIEW_ID
          ? t("Help")
          : t(plugin?.name ?? "Plugins");
    const accordions = [];
    const project = MULTI_PROJECT_UI_ENABLED ? getProject() : null;
    if (pluginId === MANAGER_VIEW_ID) {
      accordions.push(
        {
          title: t("Plugin manager"),
          items: [
            ["Installed", "installed"],
            ["Built-in", "builtIn"],
            ["Disabled", "disabled"],
            ["Developer", "developer"],
          ].map(([label, filter]) => ({
            label: t(label),
            action: () => pluginMain.querySelector(`[data-plugin-filter="${filter}"]`)?.click(),
          })),
          expanded: true,
        },
        {
          title: t("Platform"),
          description: t("Manifest v1 · Host API v1 planning contract"),
        },
      );
    } else if (!hasOwnNavigation) {
      for (const [index, view] of (plugin?.sidebarViews ?? []).entries()) {
        const items = Array.isArray(view.items)
          ? view.items.map((item) =>
              typeof item === "string" ? { label: t(item) } : item,
            )
          : view.items;
        accordions.push({
          title: t(view.title),
          description: t(view.description),
          items,
          action: view.action,
          expanded: index === 0,
        });
      }
    }
    const sidebarShellWrapper = document.createElement("div");
    sidebarShellWrapper.dataset.pluginShellSidebar = "";
    pluginSidebar.append(sidebarShellWrapper);
    shellSurfaces.mountSidebar(sidebarShellWrapper, { title, accordions, project });

    if (pluginId === SETTINGS_VIEW_ID) {
      settingsApp?.renderNavigation?.(pluginSidebar);
      return;
    }
    if (pluginId === HELP_VIEW_ID) {
      helpApp?.renderNavigation?.(pluginSidebar);
      return;
    }
    if (application) {
      application.renderNavigation?.(pluginSidebar);
      return;
    }
    if ((plugin?.origin === "developer" || plugin?.origin === "signed") && pluginViewHost) {
      try {
        pluginViewHost.renderNavigation(pluginSidebar, plugin);
      } catch {
        showPluginViewFailure(pluginSidebar, "sidebar");
      }
      return;
    }
  }

  function installedToolScope(pluginId, packageRevision) {
    const target = getTarget();
    const plugin = registry.get(pluginId);
    if (!target?.sceneId || !target.workspaceId || !plugin?.enabled || plugin.activationReview?.packageRevision !== packageRevision) {
      throw new Error(t("Tool changed. Reload its details before retrying."));
    }
    return { sceneId: target.sceneId, workspaceId: target.workspaceId };
  }

  const installedTools = capabilityGateway && {
    async favorites() {
      const { sceneId, workspaceId } = getTarget();
      if (!sceneId || !workspaceId) throw new Error("missing_workspace");
      return loadUpgradeFavorites(capabilityGateway, { sceneId, workspaceId }, () => {
        const current = getTarget();
        return current?.sceneId === sceneId && current.workspaceId === workspaceId;
      });
    },
    async list(pluginId, packageRevision) {
      const scope = installedToolScope(pluginId, packageRevision);
      const page = await capabilityGateway.searchTools(scope.sceneId, { pluginId, includeViewOperations: true });
      const current = installedToolScope(pluginId, packageRevision);
      if (scope.sceneId !== current.sceneId || scope.workspaceId !== current.workspaceId) {
        throw new Error(t("Tool changed. Reload its details before retrying."));
      }
      return { ...page, items: (page.items ?? []).filter(item => item.pluginId === pluginId && item.enabled) };
    },
    async open(pluginId, packageRevision, tool, revision) {
      const scope = installedToolScope(pluginId, packageRevision);
      if (tool.pluginId !== pluginId || !tool.enabled) return false;
      return openManualTool(tool, revision, scope, packageRevision);
    },
    openDirectory: () => activateFromNavigation(TOOL_CENTER_ID),
  };

  function renderMain(pluginId, preserveState = false) {
    // App views may add their own classes to the shared main container
    // (e.g. finance adds `finance-plugin-main`); without a reset they leak
    // into every subsequent app and alter its layout.
    const wasHidden = pluginMain.classList.contains("plugin-surface-hidden");
    pluginMain.className = "plugin-main-view";
    pluginMain.classList.toggle("plugin-surface-hidden", wasHidden);
    if (pluginId === HABITS_APP_ID && habitsEntry) {
      habitsEntry.render(pluginMain);
      return;
    }
    if (pluginId !== MANAGER_VIEW_ID || !preserveState) pluginMain.replaceChildren();
    if (pluginId === TOOL_CENTER_ID) {
      const target = getTarget();
      const directoryTarget = resourceViewTarget(target);
      const directoryRevision = catalogRevision;
      toolCenter.show(pluginMain, {
        models: toolModels,
        entries: getApplicationDirectory(),
        onOpenViewOperation: openViewOperationFromDirectory,
        onOpenToolApplication: async (pluginId, capabilityId, version, entry) => {
          try {
            const currentDirectoryTarget = () => resourceViewTarget(getTarget()) === directoryTarget;
            const currentPluginVersion = () => registry.get(pluginId)?.version === version;
            const currentDirectoryRevision = () => catalogRevision === directoryRevision;
            if (!currentDirectoryTarget() || !currentPluginVersion() || !currentDirectoryRevision()) {
              notify(t("Tool changed. Reload its details before retrying."));
              return;
            }
            if (!(await activateFromNavigation(pluginId, { showNavigation: false }))) return;
            if (!currentDirectoryTarget() || !currentPluginVersion() || !currentDirectoryRevision()) {
              notify(t("Tool changed. Reload its details before retrying."));
              return;
            }
            pluginViewHost?.openTool?.(registry.get(pluginId), capabilityId, () => {
              const target = getTarget();
              if (!entry.id || !target?.workspaceId || !toolAccessStore ||
                resourceViewTarget(target) !== directoryTarget || !currentPluginVersion() ||
                !currentDirectoryRevision()) return;
              void toolAccessStore.mutate({ sceneId: target.sceneId ?? "programming", workspaceId: target.workspaceId },
                { kind: "recentRecord", id: entry.id }).catch((error) => notify(error?.message ?? String(error)));
            });
          } catch {
            notify(t("Could not open this application. Try again."));
          }
        },
        accessStore: toolAccessStore,
        toolApi: capabilityGateway,
        catalogRevision,
        getResourceTarget: getTarget,
        receiveNoteDraft,
        scope: target ? { sceneId: target.sceneId, workspaceId: target.workspaceId } : undefined,
        workspaceApi: MULTI_PROJECT_UI_ENABLED && globalThis.__TAURI__?.core?.invoke ? {
          list: () => globalThis.__TAURI__.core.invoke("list_workspaces"),
          switchTo: projectPath => globalThis.__TAURI__.core.invoke("switch_window_workspace", { projectPath, pluginId: TOOL_CENTER_ID }),
          openFolder: () => globalThis.__TAURI__.core.invoke("open_folder_as_workspace", { pluginId: TOOL_CENTER_ID }),
        } : undefined,
        onManage: () => activateFromNavigation(MANAGER_VIEW_ID),
        onCommands: openCommandPalette,
        onError: error => notify(String(error?.message ?? error)),
      });
      return;
    }
    if (pluginId === SETTINGS_VIEW_ID) {
      settingsApp?.renderContent?.(pluginMain);
      return;
    }
    if (pluginId === HELP_VIEW_ID) {
      helpApp?.renderContent?.(pluginMain);
      return;
    }
    const application = applicationViews.get(pluginId);
    if (pluginId === WATCH_APP_ID || pluginId === WATCH_HISTORY_PACKAGE_ID) {
      unmountWatchPackage();
      const entry = watchPackageEntry();
      if (entry && (pluginId === WATCH_HISTORY_PACKAGE_ID || entry.viewId === WATCH_MANAGED_VIEW_ID)) {
        const scope = resourceViewTarget(getTarget());
        watchMount = entry;
        application?.deactivate?.();
        const current = () => watchMount === entry && activePluginId === pluginId &&
          resourceViewTarget(getTarget()) === scope;
        const restore = () => {
          if (!current()) return;
          if (pluginId === WATCH_HISTORY_PACKAGE_ID) {
            restoreWatchEntry(current);
            return;
          }
          unmountWatchPackage();
          pluginMain.replaceChildren();
          application?.renderContent?.(pluginMain);
        };
        const verify = () => current() && watchPackageEntry()?.stamp === entry.stamp;
        try {
          pluginViewHost.renderContent(pluginMain, entry.plugin, entry.viewId, { verify, onFailure: restore });
        } catch {
          restore();
        }
        return;
      }
    }
    if (application) {
      application.renderContent?.(pluginMain);
      return;
    }
    const plugin = registry.get(pluginId);
    if ((plugin?.origin === "developer" || plugin?.origin === "signed") && pluginViewHost) {
      failedRenderPluginId = null;
      try {
        pluginViewHost.renderContent(pluginMain, plugin);
      } catch {
        failedRenderPluginId = pluginId;
        try { pluginViewHost.deactivate?.(pluginId); } catch { /* Keep shell navigation available. */ }
        showPluginViewFailure(pluginMain, "main");
        notify(t("Plugin view could not be loaded"));
      }
      return;
    }
    if (pluginId === MANAGER_VIEW_ID) {
      renderPluginManagerView({
        container: pluginMain,
        preserveState,
        registry,
        canManagePlugins,
        getTarget,
        notify,
        renderIcon: iconSvg,
        selectDeveloperPlugin,
        installDeveloperPlugin,
        selectSignedPlugin,
        installSignedPlugin,
        installedTools: installedTools || undefined,
        rollbackSignedPlugin,
        revokePublisher,
        confirmUninstall: (message) => globalThis.confirm?.(message) ?? false,
        confirmPublisher: (message) => globalThis.confirm?.(message) ?? false,
        openHelp: (pageId) => {
          document.dispatchEvent(
            new CustomEvent("zicode:open-help", { detail: { pageId } }),
          );
        },
        initialFilter: managerFilter,
        onFilterChange: (filter) => {
          managerFilter = filter;
          try {
            globalThis.sessionStorage?.setItem(MANAGER_FILTER_STORAGE_KEY, filter);
          } catch {
            // Session UI persistence is optional in restricted webviews and tests.
          }
        },
      });
      return;
    }
    if (!plugin) return;
    const financeTarget = getTarget?.() ?? null;
    const mainShellWrapper = document.createElement("div");
    mainShellWrapper.dataset.pluginShellMain = "";
    pluginMain.append(mainShellWrapper);
    shellSurfaces.mountMain(mainShellWrapper, {
      plugin: {
        id: plugin.id,
        name: plugin.name,
        description: plugin.description,
        origin: plugin.origin,
      },
      target: financeTarget,
      previewStatus:
        plugin.id === "com.zicode.finance" && financeTarget?.sceneId !== "finance"
          ? t("Open the Finance Workbench in its dedicated session.")
          : t("This area is ready for plugin data and actions."),
      onOpenWorkbench: () => executeCommand("finance.openWorkbench"),
      onOpenConfiguration: () => executeCommand("finance.configuration"),
    });
  }

  async function executeCommand(commandId, args = {}) {
    switch (commandId) {
      case "habits.open":
        return activate(HABITS_APP_ID, { historyMode: "push" });
      case "finance.openWorkbench":
        activate("com.zicode.finance", { focus: false });
        financeApp?.selectView?.("overview");
        if (!financeApp) openFinanceWorkbench();
        return;
      case "finance.configuration":
        openSettingsSurface("configuration");
        return;
      case "notes.new":
        activate("com.zicode.notes", { focus: false });
        void notesApp?.newNote?.();
        return;
      case "notes.captureUrl":
        activate("com.zicode.notes", { focus: false });
        notesApp?.startCapture?.();
        return;
      case "artifacts.export":
        activate("com.zicode.artifacts", { focus: false });
        artifactApp?.exportSelected?.();
        return;
      default: {
        const application = [...applicationViews.values()].find((candidate) =>
          candidate?.handlesCommand?.(commandId),
        );
        if (application) return application.executeCommand(commandId, args);
        if (!commandGateway) throw new Error("Plugin command gateway is unavailable");
        const providers = registry
          .list()
          .filter(
            (plugin) =>
              plugin.enabled &&
              pluginAvailableOnClient(plugin) &&
              (plugin.commands ?? []).some((command) => command.id === commandId),
          );
        if (providers.length !== 1) throw new Error(`Plugin command is unavailable: ${commandId}`);
        const response = await commandGateway.invokeCommand(
          getTarget?.()?.sceneId ?? "programming",
          commandId,
          args,
        );
        if (response?.result?.message) notify(String(response.result.message));
        setPreviewStatus(commandId);
        return response?.result;
      }
    }
  }

  // The initial deep link and activity bar must see the host's real
  // enablement state. In host-backed mode, boot waits for the async
  // scene hydration; without a gateway the registry resolves synchronously
  // so existing unit tests keep their immediate assertions.
  let booted = false;
  let pendingNotesSyncLink = false;
  async function openNotesSyncLink() {
    const originalHash = globalThis.location.hash;
    await activate("com.zicode.notes", { focus: false });
    if (activePluginId !== "com.zicode.notes" || globalThis.location.hash !== originalHash) return;
    await notesApp?.openSyncSettings?.();
    if (activePluginId !== "com.zicode.notes" || globalThis.location.hash !== originalHash) return;
    const url = new URL(globalThis.location.href);
    if (url.hash.startsWith("#/settings/")) url.hash = "";
    url.searchParams.set("app", activePluginId);
    globalThis.history.replaceState({ ...historyState(), [PLUGIN_HISTORY_STATE_KEY]: activePluginId }, "", url);
  }
  let hydrationPending = false;
  function finishBoot() {
    if (booted) return;
    booted = true;
    renderActivities();
    if (pendingNotesSyncLink) {
      pendingNotesSyncLink = false;
      void openNotesSyncLink();
      return;
    }
    const initialPlugin = initialAppPluginId();
    void activate(initialPlugin, { focus: false }).then(() => writePluginHistory(activePluginId));
    if (pendingDisabledPluginId) {
      const plugin = registry.get(pendingDisabledPluginId);
      notify({
        type: "warning",
        title: t("Plugin not enabled"),
        message: `${t(plugin?.name ?? pendingDisabledPluginId)} · ${t(
          "This plugin is disabled. Enable it in Plugin Manager to use this link.",
        )}`,
        action: {
          label: t("Open Plugin Manager"),
          run: () => activateFromNavigation(MANAGER_VIEW_ID),
        },
      });
      pendingDisabledPluginId = null;
    }
    if (pendingUnavailablePluginId) {
      notify({
        type: "warning",
        title: t("Plugin unavailable on this device"),
        message: t("External plugin views are available in the desktop app."),
      });
      pendingUnavailablePluginId = null;
    }
  }

  function setTarget(nextTarget = getTarget?.()) {
    toolCenter.setScope(nextTarget);
    window.dispatchEvent(new Event("zicode:tool-target-changed"));
    if (activePluginId === HABITS_APP_ID) habitsEntry?.leave();
    for (const application of applicationViews.values()) application.setTarget?.(nextTarget);
    pluginViewHost?.setTarget?.(nextTarget);
    if (activePluginId !== CHAT_PLUGIN_ID) renderMain(activePluginId);
    const sceneId = nextTarget?.sceneId || "programming";
    if (sceneId === registrySceneId) {
      // A second setTarget for the same scene (e.g. the app bootstrap after
      // setupPluginShell) must not finish the boot while the initial host
      // hydration is still in flight, or the deep link would be resolved
      // against catalog defaults instead of the host's real enablement.
      if (!hydrationPending) finishBoot();
      return;
    }
    registrySceneId = sceneId;
    hydrationPending = true;
    const scenePromise = registry.setScene?.(sceneId) ?? Promise.resolve();
    const completeHydration = () => {
      hydrationPending = false;
      finishBoot();
    };
    if (registry.hostBacked) {
      Promise.resolve(scenePromise)
        .then(completeHydration)
        .catch((error) => {
          notify(`Plugin Host unavailable: ${error?.message ?? String(error)}`);
          completeHydration();
        });
    } else {
      completeHydration();
    }
  }

  function getApplicationDirectory() {
    return applicationDirectory(registry.list(), pluginAvailableOnClient, t, id => activateFromNavigation(id, { showNavigation: false }));
  }

  function getCommandPaletteEntries() {
    return pluginCommandEntries(registry.list(), {
      isAvailable: pluginAvailableOnClient,
      translate: t,
      icon: commandPaletteIcon,
      openPlugin: activateFromNavigation,
      execute: (id) => executeCommand(id),
      isDisabled: (plugin, command) => plugin.id === "com.zicode.finance" &&
        command.id === "finance.openWorkbench" && getTarget?.()?.sceneId !== "finance",
    });
  }

  function setActivityBadge(pluginId, badge) {
    if (!badge || !(Number(badge.count) > 0)) {
      activityBadges.delete(pluginId);
    } else {
      activityBadges.set(pluginId, {
        count: Math.min(99, Number(badge.count)),
        tone: badge.tone || "info",
      });
    }
    renderActivities();
    updateActivitySelection(activePluginId);
  }

  function incrementActivityBadge(pluginId, tone = "info") {
    const count = activityBadges.get(pluginId)?.count || 0;
    setActivityBadge(pluginId, { count: count + 1, tone });
  }

  const unsubscribe = registry.subscribe(() => {
    catalogRevision += 1;
    window.dispatchEvent(new Event("zicode:plugin-catalog-changed"));
    if (activePluginId === WATCH_HISTORY_PACKAGE_ID || activePluginId === WATCH_APP_ID) {
      const entry = watchPackageEntry();
      if (!entry && activePluginId === WATCH_HISTORY_PACKAGE_ID) {
        restoreWatchEntry();
        return;
      }
      if (!watchHasStorage() && watchMount) {
        unmountWatchPackage();
        activate(watchHistoryFallbackId(), { focus: false, historyMode: "replace" });
        return;
      }
      const shouldMount = entry && (activePluginId === WATCH_HISTORY_PACKAGE_ID || entry.viewId === WATCH_MANAGED_VIEW_ID);
      if (watchMount?.stamp !== (shouldMount ? entry.stamp : undefined)) renderMain(activePluginId, true);
    }
    if (!SHELL_VIEW_IDS.has(activePluginId) && !registry.isEnabled(activePluginId)) {
      if (activePluginId === HABITS_APP_ID) habitsEntry?.leave();
      activate(CHAT_PLUGIN_ID, { focus: false });
      return;
    }
    renderActivities();
    if (activePluginId === MANAGER_VIEW_ID || activePluginId === TOOL_CENTER_ID ||
        activePluginId === HABITS_APP_ID) renderMain(activePluginId, true);
    updateActivitySelection(activePluginId);
  });
  const handleLocaleChange = () => {
    renderActivities();
    if (activePluginId !== CHAT_PLUGIN_ID) {
      renderSidebar(activePluginId);
      // Views that update their own labels can keep their focused control mounted.
      if (activePluginId === HABITS_APP_ID && habitsEntry) {
        habitsEntry.render(pluginMain, { force: true });
      } else if (!applicationViews.get(activePluginId)?.handlesLocaleChange || !pluginMain.firstChild) {
        renderMain(activePluginId);
      }
    }
    updateActivitySelection(activePluginId);
  };
  window.addEventListener("zicode:locale-changed", handleLocaleChange);
  const handleTrayToolView = event => {
    const view = event.detail;
    if (view !== "favorites" && view !== "recent") return;
    void activateFromNavigation(TOOL_CENTER_ID).then(opened => {
      if (opened) window.dispatchEvent(new CustomEvent("zicode:tool-view", { detail: view }));
    }).catch(error => notify(String(error?.message ?? error)));
  };
  window.addEventListener("zicode:tray-tool-view", handleTrayToolView);

  // Ctrl/Cmd+1..9 switch to the first nine activity-bar applications in their
  // visible order (Chat first). Ignored while typing in a field so numeric
  // input is never hijacked, and skipped for modified digits (Shift+digit).
  function activityPluginForDigit(digit) {
    const visible = primaryActivities(registry.list(), pluginAvailableOnClient);
    return visible[digit - 1]?.id ?? null;
  }

  function handleActivityShortcut(event) {
    if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
    if (!/^[1-9]$/.test(event.key)) return;
    const target = event.target;
    const editable = target instanceof HTMLElement ? target.closest("[contenteditable]") : null;
    const editableValue = editable?.getAttribute("contenteditable")?.toLowerCase();
    if (
      target instanceof HTMLElement &&
      (target.closest("input, textarea, select") || target.isContentEditable ||
        editableValue === "" || editableValue === "true" || editableValue === "plaintext-only")
    ) {
      return;
    }
    const pluginId = activityPluginForDigit(Number(event.key));
    if (!pluginId) return;
    event.preventDefault();
    void activateFromNavigation(pluginId);
  }
  document.addEventListener("keydown", handleActivityShortcut);

  settingsApp?.setOpenHandler?.((tab) => {
    pendingNotesSyncLink = tab === "notes-sync" && !booted;
    if (tab === "notes-sync") {
      if (booted) void openNotesSyncLink();
      return;
    }
    if (tab === null) {
      activate(CHAT_PLUGIN_ID, { focus: false });
      if (globalThis.history?.state?.[PLUGIN_HISTORY_STATE_KEY] === SETTINGS_VIEW_ID) {
        globalThis.history.back();
      }
    }
    else if (tab === "articles") {
      const url = new URL(globalThis.location.href);
      url.searchParams.set("app", "com.zicode.blog");
      url.hash = "/blog/publishing/library";
      globalThis.history.replaceState({ ...historyState(), [PLUGIN_HISTORY_STATE_KEY]: "com.zicode.blog" }, "", url);
      globalThis.dispatchEvent(new Event("zicode:blog-publishing"));
      void activate("com.zicode.blog");
    } else activate(SETTINGS_VIEW_ID);
  });
  helpApp?.setOpenHandler?.((pageId) => {
    if (pageId === null) {
      activate(CHAT_PLUGIN_ID, { focus: false });
      if (globalThis.history?.state?.[PLUGIN_HISTORY_STATE_KEY] === HELP_VIEW_ID) {
        globalThis.history.back();
      }
    }
    else activate(HELP_VIEW_ID);
  });
  setTarget();

  async function openManualTool(tool, revision, scope, packageRevision = null) {
    if (tool?.kind === "view-operation") return openViewOperationFromDirectory(tool, revision, scope);
    const matchesScope = () => {
      const target = getTarget();
      return target?.sceneId === scope.sceneId && target?.workspaceId === scope.workspaceId &&
        (!packageRevision || registry.get(tool.pluginId)?.activationReview?.packageRevision === packageRevision &&
          registry.isEnabled(tool.pluginId));
    };
    if (!matchesScope()) throw new Error(t("Tool changed. Reload its details before retrying."));
    if (activePluginId !== TOOL_CENTER_ID) await activateFromNavigation(TOOL_CENTER_ID);
    if (!matchesScope()) throw new Error(t("Tool changed. Reload its details before retrying."));
    if (activePluginId !== TOOL_CENTER_ID || !toolCenter) return false;
    toolCenter.openTool(tool, revision);
    requestFunctionArea();
    return true;
  }

  return {
    activate,
    openManualTool,
    getCommandPaletteEntries,
    getApplicationDirectory,
    getActivePluginId: () => activePluginId,
    registry,
    listCapabilities: () => {
      const sceneId = getTarget()?.sceneId ?? "programming";
      return capabilityGateway?.list(sceneId) ?? Promise.resolve({ capabilities: [] });
    },
    invokeCapability: (pluginId, capabilityId, input = {}) => {
      if (!capabilityGateway) {
        return Promise.reject(new Error("Plugin capability gateway is unavailable"));
      }
      const sceneId = getTarget()?.sceneId ?? "programming";
      const workspaceId = getTarget()?.workspaceId ?? "";
      return capabilityGateway.invoke(sceneId, workspaceId, pluginId, capabilityId, input);
    },
    executeCommand,
    setActivityBadge,
    incrementActivityBadge,
    setTarget,
    refreshSidebar() {
      if (activePluginId !== CHAT_PLUGIN_ID) renderSidebar(activePluginId);
    },
    destroy() {
      toolCenter?.destroy();
      unsubscribe();
      habitsEntry?.leave();
      for (const application of new Set(applicationViews.values())) application.destroy?.();
      pluginViewHost?.destroy?.();
      window.removeEventListener("zicode:locale-changed", handleLocaleChange);
      window.removeEventListener("zicode:tray-tool-view", handleTrayToolView);
      window.removeEventListener("resize", handleMobileShellChange);
      document.removeEventListener("keydown", handleActivityShortcut);
      globalThis.removeEventListener?.("popstate", handlePluginPopState);
      globalThis.removeEventListener?.("popstate", handleMobileMenuBack);
      pendingMobileMenuBack?.finish(false);
      pendingMobileMenuBack = undefined;
      mobileShellMedia?.removeEventListener?.("change", handleMobileShellChange);
      mobileMenuHistory?.dispose();
      activityBarApi.destroy();
      shellSurfaces.destroy();
      activityBarHost.remove();
      sidebarAvailability.destroy();
      pluginSidebar.remove();
      pluginMain.remove();
      for (const element of [...chatSidebarElements, ...chatMainElements])
        toggleSurface(element, true);
      for (const element of sidePanels) element.classList.remove("plugin-shell-hidden");
      delete document.body.dataset.activePlugin;
    },
  };

  function updateActivitySelection(pluginId) {
    const mobile =
      globalThis.matchMedia?.(MOBILE_SHELL_QUERY)?.matches ?? globalThis.innerWidth <= 768;
    let secondarySelected = false;
    let selectedSecondaryLabel = "";
    for (const item of activityBarApi.getState().secondaryItems) {
      if (item.id === pluginId) {
        secondarySelected = true;
        selectedSecondaryLabel = item.label;
      }
    }
    const moreLabel = secondarySelected
      ? `${t("More")}: ${selectedSecondaryLabel}`
      : t("More");
    const navigationId = pluginId === MANAGER_VIEW_ID ||
      (!SHELL_VIEW_IDS.has(pluginId) && !primaryActivities(registry.list(), pluginAvailableOnClient).some(plugin => plugin.id === pluginId))
      ? TOOL_CENTER_ID : pluginId;
    activityBarApi.commit({
      activePluginId: navigationId,
      secondarySelected,
      moreLabel,
    });
    if (mobile) {
      const reduceMotion =
        globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
      activityBar
        ?.querySelector(`[data-plugin-id="${escapeSelector(pluginId)}"]`)
        ?.scrollIntoView?.({
          behavior: reduceMotion ? "instant" : "smooth",
          block: "nearest",
          inline: "center",
        });
    }
  }

  function setPreviewStatus(commandId) {
    shellSurfaces.setPreviewStatus(`${t(commandLabel(commandId))} ${t("command dispatched")}`);
  }

  function openSettingsSurface(tab = "general") {
    if (settingsApp) {
      settingsApp.openSettings?.(tab);
      return;
    }
    openSettings(tab);
  }

  function openHelpSurface(pageId) {
    if (helpApp) {
      void helpApp.open?.(pageId);
      return;
    }
    openHelp(pageId);
  }
}

function buildPluginSidebar() {
  const surface = document.createElement("div");
  surface.className = "plugin-sidebar-surface plugin-surface-hidden";
  surface.setAttribute("aria-label", t("Plugin views"));
  return surface;
}

function buildPluginMain() {
  const surface = document.createElement("main");
  surface.className = "plugin-main-view plugin-surface-hidden";
  surface.tabIndex = -1;
  return surface;
}

function commandLabel(commandId) {
  return (
    {
      "notes.new": "New note",
      "notes.captureUrl": "Capture URL",
      "artifacts.export": "Export",
    }[commandId] ?? commandId
  );
}

function loadManagerFilter() {
  try {
    const saved = globalThis.sessionStorage?.getItem(MANAGER_FILTER_STORAGE_KEY);
    if (["installed", "builtIn", "disabled", "developer"].includes(saved)) return saved;
  } catch {
    // Session UI persistence is optional in restricted webviews and tests.
  }
  return "installed";
}

function commandPaletteIcon(icon) {
  return (
    {
      add: "+",
      clip: "↗",
      open: "↗",
      settings: "⚙",
      export: "⇧",
    }[icon] ?? "•"
  );
}

function escapeSelector(value) {
  return globalThis.CSS?.escape?.(value) ?? value.replaceAll(".", "\\.");
}

function iconSvg(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.8");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  const paths = {
    blog: [["path",{d:"M4 3h12v4M4 3v18h12v-5 M8 7h4 M8 11h2 M11 17l1-4 7-7 3 3-7 7-4 1z"}]],
    mail: [["path",{d:"M3 5h18v14H3z M3 6l9 7 9-7"}]],
    chat: [
      ["path", { d: "M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z" }],
      ["path", { d: "M8 9h8M8 13h5" }],
    ],
    notes: [
      ["path", { d: "M6 3h9l3 3v15H6z" }],
      ["path", { d: "M14 3v4h4M9 11h6M9 15h6" }],
    ],
    finance: [
      ["path", { d: "M4 19V9M10 19V5M16 19v-7M22 19H2" }],
      ["path", { d: "m3 7 5-4 5 5 7-6" }],
    ],
    projects: [
      ["path", { d: "M3 6h7l2 2h9v11H3z" }],
      ["path", { d: "M7 13h10M7 16h6" }],
    ],
    tasks: [
      ["path", { d: "M6 3h12v18H6z" }],
      ["path", { d: "m9 9 1.5 1.5L14 7M9 15h5" }],
    ],
    automation: [
      ["path", { d: "M4 7h10M14 7l-2-2M14 7l-2 2M20 17H10M10 17l2-2M10 17l2 2" }],
      ["circle", { cx: "6", cy: "17", r: "2" }],
      ["circle", { cx: "18", cy: "7", r: "2" }],
    ],
    files: [
      ["path", { d: "M3 6h7l2 2h9v11H3z" }],
      ["path", { d: "M3 10h18" }],
    ],
    artifacts: [
      ["path", { d: "M4 4h16v16H4z" }],
      ["path", { d: "M8 15l3-3 2 2 3-4 2 3M8 8h3" }],
    ],
    plugins: [
      ["path", { d: "M8 3v4M16 3v4M5 7h14v5a7 7 0 0 1-14 0Z" }],
      ["path", { d: "M9 21v-3M15 21v-3" }],
    ],
    command: [
      [
        "path",
        { d: "M9 6H7a3 3 0 1 0 3 3V7a3 3 0 1 0-3 3H5M15 18h2a3 3 0 1 0-3-3v2a3 3 0 1 0 3-3h2" },
      ],
    ],
    settings: [
      ["circle", { cx: "12", cy: "12", r: "3" }],
      [
        "path",
        {
          d: "M19 12a7 7 0 0 0-.1-1l2-1-2-4-2 1a7 7 0 0 0-2-1l-.3-3h-5L9 6a7 7 0 0 0-2 1L5 6 3 10l2 1a7 7 0 0 0 0 2l-2 1 2 4 2-1a7 7 0 0 0 2 1l.5 3h5l.5-3a7 7 0 0 0 2-1l2 1 2-4-2-1a7 7 0 0 0 .1-1Z",
        },
      ],
    ],
    help: [
      ["circle", { cx: "12", cy: "12", r: "9" }],
      ["path", { d: "M9.8 9a2.4 2.4 0 1 1 4.4 1.3c-.7 1-2.2 1.2-2.2 2.7M12 17h.01" }],
    ],
    more: [
      ["circle", { cx: "5", cy: "12", r: "1" }],
      ["circle", { cx: "12", cy: "12", r: "1" }],
      ["circle", { cx: "19", cy: "12", r: "1" }],
    ],
    close: [
      ["path", { d: "M6 6l12 12M18 6 6 18" }],
    ],
    add: [["path", { d: "M12 5v14M5 12h14" }]],
    clip: [["path", { d: "m10 13 4-4a3 3 0 1 1 4 4l-6 6a5 5 0 0 1-7-7l6-6" }]],
    open: [
      ["path", { d: "M14 4h6v6M20 4l-9 9" }],
      ["path", { d: "M18 13v6H5V6h6" }],
    ],
    export: [
      ["path", { d: "M12 3v12M8 7l4-4 4 4" }],
      ["path", { d: "M5 13v7h14v-7" }],
    ],
    chevron: [["path", { d: "m9 18 6-6-6-6" }]],
  };
  for (const [tag, attributes] of paths[name] ?? paths.artifacts) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, value);
    svg.append(node);
  }
  return svg;
}
