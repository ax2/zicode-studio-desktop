import { setupVisualAssetsApp } from "./visual-assets/visual-assets-loader.js";
import { setupWindowChrome } from "./workspace/window-chrome.js";
import { setupBrowserWindowClose } from "./browser/browser-window-close.js";
import { setupCompactHeader } from "./workspace/compact-header.js";
import { setupBrowserApp } from "./browser/browser-app.js";
import { setupSystemInformationShortcut } from "./features/system-information-shortcuts.js";
import { setupTranslationShortcuts } from "./features/translation-shortcuts.js";
import { MULTI_PROJECT_UI_ENABLED } from "./workspace/workspace-mode.js";
import { setupQuickTools } from "./features/quick-tools.js";
import { getLocale, initializeI18n, t } from "../i18n.js";
import { reconcileSnapshotTarget } from "../session/bootstrap-target.js";
import {
  persistDispatchOwnership,
  restoreDispatchOwnership,
} from "../super-agent/dispatch-ownership.js";
import { friendlyTaskDispatchError } from "../super-agent/friendly-errors.js";
import { dispatchSuperAgentTaskNative } from "../super-agent/native-dispatch.js";
import { navigateToArtifact } from "./features/artifact-navigation.js";
import { navigateToNote } from "./features/notes-navigation.js";
import { navigateToBrowserSource } from "./features/browser-source-navigation.js";
import { openExplorerDirectoryTool } from "./features/explorer-directory-tool.js";
import { isSuperAgentProjectPath } from "../super-agent/session.js";
import { isSuperAgentEnabled } from "../super-agent/settings.js";
import { selectSuperAgentStartupAction } from "../super-agent/startup-flow.js";
import {
  buildTaskComposerPrompt,
  findDispatchedTaskByInstanceId,
  looksLikeQuestion,
  markTaskAnswered,
  markTaskChildSessionBound,
  markTaskFinished,
  markTaskNeedsInput,
  shouldCompleteDispatchedRun,
} from "../super-agent/task-state.js";
import { updateSuperAgentTask } from "../super-agent/task-store.js";
import { applyTheme, getCurrentTheme } from "../themes.js";
import { diffLines } from "../ui/diff.js";
import { setupMessagesInsets } from "../ui/layout-insets.js";
import { MOBILE_SHELL_QUERY, setupSidebarToggle } from "../ui/sidebar-toggle.js";
import { buildCommandCatalog, resolveComposerInput } from "./composer/slash-commands.js";
import { ExtensionUiHost } from "./extensions/extension-ui-host.js";
import { createChatDraftHandoff } from "./features/chat-draft-handoff.js";
import { setupDesktopTrayLocale } from "./features/desktop-tray-locale.js";
import { setupMobileDraftRecovery } from "./features/mobile-draft-recovery.js";
import { consumeMobileShareTarget } from "./features/mobile-share-target.js";
import { createNotesChatHandoff } from "./features/notes-chat-handoff.js";
import { createPluginTaskDetailClient, createPluginTaskOverviewClient } from "./features/plugin-task-overview.js";
import { installProjectWorkNavigation } from "./features/project-work-navigation.js";
import {
  createAuthenticatedHostFetch,
  remoteE2eePublicKey,
  resolveRemoteAuth,
} from "./features/remote-auth.js";
import { createToolAccessStore } from "./features/tool-access-store.js";
import { mergeMemoryEntries, parseMemoryExtractAnswer } from "./memory-extract.js";
import { estimateRequestCost } from "./models/model-routing.js";
import { ArtifactGateway } from "./plugins/artifact-gateway.js";
import { NotesGateway } from "./plugins/notes-gateway.js";
import { PluginCapabilityGateway } from "./plugins/plugin-capability-gateway.js";
import { setupChatPluginResultActions } from "./plugins/chat-plugin-result-actions.js";
import { PluginHostGateway } from "./plugins/plugin-host-gateway.js";
import { createBuiltinPluginRegistry } from "./plugins/plugin-registry.js";
import { PLUGIN_HISTORY_STATE_KEY, setupPluginShell } from "./plugins/plugin-shell.js";
import { setupPluginViewHost } from "./plugins/plugin-view-host.js";
import { setupArticlesApp } from "./react/articles.js";
import { setupArtifactApp } from "./react/artifacts.js";
import { setupAutomationApp } from "./react/automation.js";
import { MessageRenderer, ToolCardRenderer, mountQuickTools } from "./react/chat.js";
import { setupClipboardApp } from "./react/clipboard.js";
import { manualToolError, setupCommandPalette } from "./react/command-palette.js";
import {
  createModelDropdownFeed,
  setupComposer,
  setupComposerImageAttachments,
  setupComposerSlashMenu,
} from "./react/composer.js";
import { findLatestAssistantUsage, setupContextUsage } from "./react/context-usage.js";
import { ConvNav } from "./react/conv-nav.js";
import { showNativeDialog } from "./react/dialog.js";
import { confirmPluginDiscard } from "./plugins/plugin-discard-confirmation.js";
import { confirmPluginModelGeneration } from "./plugins/plugin-model-consent.js";
import { confirmPluginHttpGet } from "./plugins/plugin-http-consent.js";
import { setupDocumentsApp } from "./react/documents.js";
import { NativeFileBrowser } from "./react/file-browser.js";
import { setupFinanceWorkbench } from "./react/finance-workbench.js";
import { setupGraphApp } from "./react/graph.js";
import { setupBlogApp } from "./react/blog.js";
import { setupMailApp } from "./react/mail.js";
import { HabitsHttpGateway, setupHabitsApp } from "./react/habits.js";
import { setupHelpCenter } from "./react/help.js";
import { createHistoryWindow } from "./react/history-window.js";
import { setupIdPhotoApp } from "./react/idphoto.js";
import { setupImageToolsApp } from "./react/imagetools.js";
import { showInlineExtensionPrompt } from "./react/inline-extension-prompt.js";
import { refreshLanQrButton, setupLanQr } from "./react/lan-qr.js";
import { setupMobileExperience } from "./react/mobile-experience.js";
import { setupMobileSendLater } from "./react/mobile-send-later.js";
import { setupNotesApp } from "./react/notes.js";
import { createNotificationCenter } from "./react/notification-center.js";
import { setupOcrApp } from "./react/ocr.js";
import { setupProjectHeader } from "./react/project-header.js";
import { readProjectWorkspaceProfile, setupProjectWorkspaceApp } from "./react/projects.js";
import {
  isRpivTodoCommandNotify,
  isRpivTodoWidgetRequest,
  RpivTodoMirrorPanel,
} from "./react/rpiv-todo-mirror.js";
import { setupSceneIndicator } from "./react/scene-indicator.js";
import { setupSessionSearchDialog } from "./react/session-search-dialog.js";
import { SessionSidebar } from "./react/session-sidebar.js";
import { getSelectedSceneId, setupAppUpdater, setupSettingsPanel } from "./react/settings.js";
import { renderStartupFailure } from "./features/startup-failure.js";
import { setupTaskCenterApp } from "./react/tasks.js";
import { setupTranslationApp } from "./react/translate.js";
import { setupWatchApp, WatchHttpGateway } from "./react/watch.js";
import { createSessionSelectionHandler } from "./session/session-navigation.js";
import { createSessionStore, reduceSessionState } from "./session/session-store.js";
import { isFileWritingTool, toolChangeInfo, toolFilePath } from "./tool-guard.js";
import { resolveBootstrapTarget } from "./transport/bootstrap-target.js";
import { ConfigGateway } from "./transport/config-gateway.js";
import {
  setupConfigGatewayConnectionListener,
  signalConfigGatewayReady,
} from "./transport/config-gateway-readiness.js";
import { HostControlGateway } from "./transport/control-gateway.js";
import { HostDataGateway } from "./transport/data-gateway.js";
import { RemoteAccessGateway } from "./transport/remote-access-gateway.js";
import { HostRuntimeAdapter, resolveHostWebSocketUrl } from "./transport/runtime-adapter.js";
import { RuntimeGateway } from "./transport/runtime-gateway.js";
import { setupAppKeyboardShortcuts } from "./utils/keyboard-shortcuts.js";
import { randomId } from "./utils/random-id.js";
import {
  appRoutePath,
  parseAppRoute,
  replaceTemporarySessionRoute,
  resolveHistoryNavigation,
} from "./utils/router.js";
import {
  createSessionInApp,
  findFinanceSession,
  openSessionInProjectViaHost,
  resolveWorkspaceViaHost,
  setupNewSessionButton,
  setupWorkspaceSwitcher,
  spawnSessionViaHost,
} from "./workspace/workspace-actions.js";

const route = parseAppRoute(window.location.pathname);
if (route.name !== "session")
  throw new Error("Native ZiCode Studio Desktop requires a session route");

const desktopEntryMode = globalThis.__TAURI__?.core?.invoke
  ? globalThis.__TAURI__.core.invoke("desktop_entry_mode").catch(() => "regular")
  : Promise.resolve("regular");

initializeI18n();
setupDesktopTrayLocale({ invoke: globalThis.__TAURI__?.core?.invoke, getLocale });
applyTheme(getCurrentTheme());
document.body.dataset.runtime = "native";

const messagesElement = document.getElementById("messages");
const headerElement = document.querySelector(".header");
const scrollBottomBadge = document.getElementById("scroll-bottom-badge");
const convNav = new ConvNav({
  messagesEl: messagesElement,
  headerEl: headerElement,
  badgeEl: scrollBottomBadge,
});
const notifications = createNotificationCenter();

setupMessagesInsets({
  main: document.querySelector(".main"),
  messages: messagesElement,
  header: document.querySelector(".header"),
  inputArea: document.querySelector(".input-area"),
});

function showSceneSettings() {
  settingsPanel?.openSettings("general");
  requestAnimationFrame(() => {
    document
      .getElementById("scene-profile-section")
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
}

const messageRenderer = new MessageRenderer(messagesElement, {
  onOpenSceneSettings: showSceneSettings,
  onRevealHistory: revealEarlierHistory,
  openApp: (pluginId) => pluginShell?.activate(pluginId),
  // 欢迎页快捷入口只展示已启用的应用；禁用插件不留下无效按钮。
  getEnabledAppIds: () => {
    const registry = pluginShell?.registry;
    if (!registry) return null;
    return registry
      .list()
      .filter((plugin) => plugin.enabled && plugin.hasActivity !== false)
      .sort(
        (left, right) =>
          (left.order ?? 1000) - (right.order ?? 1000) || left.name.localeCompare(right.name),
      )
      .map((plugin) => plugin.id);
  },
});
const toolRenderer = new ToolCardRenderer(messagesElement);
const composer = setupComposer({
  onSubmit: ({ altKey }) => {
    sendComposerInput({ altKey }).catch((error) => {
      if (isRuntimeProcessClosedError(error)) markRuntimeDisconnected();
      showError(error);
    });
  },
});
const {
  input,
  abortButton,
  sendButton,
  composerCard,
  commandButton,
  attachButton,
  imageInput,
  imagePreviews,
  skillSlashMenu,
  modelDropdown,
  modelDropdownBtn,
  modelDropdownLabel,
  modelDropdownMenu,
  thinkingBtn,
} = composer ?? {};
const statusText = document.getElementById("status-text");
const statusIndicator = document.getElementById("status-indicator");
const commandPalette = document.getElementById("command-palette");
const commandPaletteOverlay = document.getElementById("command-palette-overlay");
const commandList = document.getElementById("command-list");
const todoMirrorPanel = new RpivTodoMirrorPanel({
  container: document.querySelector(".input-area"),
});

// ── Composer model dropdown & thinking button ─────────────────────────────────
const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high"];
let currentThinkingLevel = "off";
let currentModelId = null;
let currentModelContextWindow = 0;
let availableModels = [];
let modelsLoading = false;
// Work modes mirror WorkBuddy's Ask / Craft / Plan. Craft (default) runs
// directly; Ask and Plan prepend a behavioral instruction to the message so
// the agent answers without changing files, or proposes before touching
// anything.
const WORK_MODE_PROMPTS = {
  ask: t("Answer only; do not create, modify, or delete any files, and do not run side effects."),
  craft: null,
  plan: t(
    "First propose an execution plan (steps, files to change, expected output). Do not modify any files until the user confirms the plan.",
  ),
};
let modelLoadError = "";
let modelLoadPromise = null;
const modelDropdownFeed = createModelDropdownFeed(
  /** @type {HTMLElement} */ (modelDropdownMenu),
  () => ({
    models: availableModels,
    loading: modelsLoading,
    error: modelLoadError,
    currentModelId,
    currentContextWindow: currentModelContextWindow,
  }),
  {
    onSelect: async (model) => {
      closeModelDropdown();
      try {
        await runtime.request(
          { type: "set_model", provider: model.provider, modelId: model.id },
          target,
          { idempotencyKey: randomId() },
        );
        updateComposerModel(model);
      } catch (error) {
        showError(error);
      }
    },
    onOpenSettings: () => {
      closeModelDropdown();
      settingsPanel?.openSettings("configuration");
    },
    onRetry: () => {
      loadAvailableModels();
    },
    onClose: () => {
      closeModelDropdown();
    },
  },
);
let target = provisionalTargetFromRoute(route);
let currentProjectInfo = null;
let configGatewayTargetReady = false;
let store = createSessionStore(target);
let navigationGeneration = 0;
let commandCatalog = buildCommandCatalog({});
let streamingElement = null;
let pendingOrganizeNote = null;
let pendingMemoryExtract = false;
let sidebar = null;
let workspaceBar = null;
let pluginShell = null;
let activeSearchQuery = "";
let lastRetryableRequest = null;
let mobileDrafts = null;
let mobileSendLater = null;
let imageAttachments = null;
let fileBrowserInstance = null;
let fileResultViews = null;
let historyWindow = null;
let historyWindowTargetKey = "";
let currentHistoryMessages = [];
let historyRevealCompleted = false;
// Auto-launch guard. Stored in sessionStorage (not a module variable) so it
// survives same-window `window.navigate()` reloads: when the user selects
// another project's session the inbox window reloads at the new URL, and
// without a durable guard auto-launch would immediately yank the window back
// to the Agent Inbox. sessionStorage is per-window/tab, so a genuinely new
// window still auto-launches once.
const SUPER_AGENT_LAUNCHED_KEY = "pi-studio-super-agent-launched";
function wasSuperAgentLaunched() {
  try {
    return sessionStorage.getItem(SUPER_AGENT_LAUNCHED_KEY) === "1";
  } catch {
    return false;
  }
}
function markSuperAgentLaunched() {
  try {
    sessionStorage.setItem(SUPER_AGENT_LAUNCHED_KEY, "1");
  } catch {
    // sessionStorage may be unavailable; auto-launch simply repeats.
  }
}
let pendingBoundSessionFirstMessage = null;
let superAgentEnsureInFlight = null;

// Maps a dispatched child runtime instanceId -> Agent Inbox task id, so
// `session_bound` events from the background child can upgrade the task's
// temporary child session id to the persisted one.
//
// Declared before the first `await` below: once `adapter.connect()` runs,
// background runtime events can arrive and call `bindDispatchedChildSession`
// (which reads this map) any time later top-level `await`s yield control
// back to the event loop — before the rest of this module's top-level code
// has finished executing. Declaring it late (as a later top-level `const`)
// caused a "Cannot access 'dispatchedInstances' before initialization" TDZ
// crash that could abort session creation on fresh installs.
const restoredDispatches = restoreDispatchOwnership();
const dispatchedInstances = new Map(
  restoredDispatches.map((item) => [item.child.instanceId, item.taskId]),
);
// The owning task file belongs to the window target at dispatch time, even
// when the child agent runs in another project or this window changes target.
const dispatchedSourceTargets = new Map(
  restoredDispatches.map((item) => [item.child.instanceId, item.source]),
);
// Keep the original dispatch target per child instance so the client can
// re-subscribe after the runtime upgrades its temporary session id (see
// bindDispatchedChildSession).
const dispatchedTargets = new Map(
  restoredDispatches.map((item) => [item.child.instanceId, item.child]),
);
// Sequence of the last end/settled event already processed for a dispatched
// instance. A run emits agent_end followed by agent_settled; processing both
// would re-mark the task (e.g. re-flag needs_input after the user answered).
// The entry is cleared on the next agent_start, so each run is finalized
// exactly once while later runs complete normally.
const dispatchedProcessedEndSequences = new Map();
// Last assistant text per dispatched child instance, used as the completion
// summary when the child runtime ends (`agent_end`).
const dispatchedSummaries = new Map();
// Last model/run error per dispatched child instance. When a run ends with
// errors and produced no assistant text (for example the model gateway was
// unreachable right after the machine woke from sleep), the task must be
// marked failed instead of "done", so the user sees a recoverable failure
// and the automation scheduler can auto-retry it.
const dispatchedErrors = new Map();

const remoteAuth = await resolveRemoteAuth();
const hostFetch = createAuthenticatedHostFetch({
  deviceToken: remoteAuth.deviceToken,
  desktopToken: remoteAuth.desktopToken,
  location: window.location,
  fetchImpl: window.fetch.bind(window),
});
// Shared by standalone viewers (e.g. note attachment preview/download) that
// fetch same-origin host resources without importing this bootstrap module.
window.__zicodeHostFetch = hostFetch;

let iceServers = [];
try {
  const configResponse = await hostFetch("/v2/remote-config");
  if (configResponse.ok) {
    const remoteConfig = await configResponse.json();
    if (Array.isArray(remoteConfig.iceServers)) iceServers = remoteConfig.iceServers;
  }
} catch {
  // Without STUN/TURN the P2P transport still works for host candidates
  // (same LAN); otherwise it falls back to the WebSocket data path.
}

const adapter = new HostRuntimeAdapter({
  url: resolveHostWebSocketUrl(window),
  clientId: `${remoteAuth.clientType}-${randomId()}`,
  clientType: remoteAuth.clientType,
  deviceToken: remoteAuth.deviceToken,
  desktopToken: remoteAuth.desktopToken,
  e2eePublicKey: remoteAuth.clientType === "remote" ? remoteE2eePublicKey() : undefined,
  p2pEnabled: remoteAuth.clientType === "remote",
  iceServers,
});
const mobileExperience = setupMobileExperience({ adapter, clientType: remoteAuth.clientType });
adapter.setFatalErrorListener((error) => renderStartupFailure(error));
adapter.setConnectionListener((connected) => {
  // After the host restarts, the bound runtime instance is gone. Re-resolve
  // the session's live instance as soon as the connection comes back so the
  // client never sends into a dead runtime — no manual refresh needed.
  if (!connected || !target?.sessionId || target.sessionId.startsWith("temporary-")) return;
  void loadBootstrapTarget({
    name: "session",
    workspaceId: target.workspaceId,
    sessionId: target.sessionId,
  })
    .then((nextTarget) => {
      if (nextTarget.instanceId !== target.instanceId) {
        target = { ...target, instanceId: nextTarget.instanceId };
      }
    })
    .catch(() => {});
});
const runtime = new RuntimeGateway(adapter);
const data = new HostDataGateway(adapter, { fetchImpl: hostFetch });
const control = new HostControlGateway(adapter);
const remoteAccessGateway = new RemoteAccessGateway(adapter);
const config = new ConfigGateway({ runtime, getTarget: () => target });
window.__picotConfigCall = (op, params, options) => config.call(op, params, options);

let memoryCache = { enabled: true, entries: [] };
async function refreshMemoryCache() {
  if (target.runtimeMode === "tools") return;
  try {
    const result = await config.call("read_memory");
    const data = result?.data ?? {};
    memoryCache = {
      enabled: data.enabled !== false,
      entries: Array.isArray(data.entries) ? data.entries : [],
    };
  } catch {
    // Memory is best-effort; sending must never depend on it.
  }
}
window.addEventListener("zicode:memory-changed", () => {
  void refreshMemoryCache();
});
const contextUsage = setupContextUsage();
const sessionCostEl = document.getElementById("session-cost");
let sessionTotalCost = 0;

function computeTotalCostFromMessages(messages) {
  if (!Array.isArray(messages)) return 0;
  let total = 0;
  for (const msg of messages) {
    if (msg?.usage?.cost?.total) total += Number(msg.usage.cost.total) || 0;
  }
  return total;
}

function setSessionCost(cost) {
  sessionTotalCost = cost;
  if (!sessionCostEl) return;
  if (!cost || cost <= 0) {
    sessionCostEl.classList.remove("visible");
    sessionCostEl.textContent = "";
    return;
  }
  sessionCostEl.classList.add("visible");
  sessionCostEl.textContent = `$${cost.toFixed(4)}`;
  sessionCostEl.title = `Session cost: $${cost.toFixed(6)}`;
}
const extensionUi = new ExtensionUiHost({
  runtime,
  showDialog: (request, opts) => showNativeDialog(request, undefined, opts),
  showInlinePrompt: (request, opts) =>
    showInlineExtensionPrompt(request, { container: messagesElement, ...opts }),
  hooks: {
    notify: (request) => {
      // Configuration data-plane responses arrive as notify events; swallow
      // them so they don't render as chat messages.
      if (config.consumeNotify(request)) return;
      // rpiv-todo's /todos command emits a centered notify transcript. ZiCode Studio Desktop
      // already mirrors the same state natively, so expand the panel instead
      // of rendering a duplicate system message.
      if (isRpivTodoCommandNotify(request.message)) {
        todoMirrorPanel.expand();
        return;
      }
      const message = request.message || "";
      messageRenderer.renderSystemMessage(
        message === "This model channel is disabled. Select another model in Settings." ||
          message ===
            "Model channel configuration could not be read. Repair it in Settings before chatting." ||
          message === "Cancelling current model activity for the disabled channel."
          ? t(message)
          : message,
      );
    },
    status: (request) => setStatus(request.statusText || "Connected"),
    title: (request) => {
      if (request.title) document.title = request.title;
    },
    editorText: (request) => {
      input.value = request.text || "";
      mobileDrafts?.sync();
      input.focus();
    },
    widget: (request) => {
      // rpiv-todo owns the tool/reducer; ZiCode Studio Desktop renders a native mirror from
      // the persisted todo tool-result snapshots instead of the TUI widget.
      if (isRpivTodoWidgetRequest(request)) return;
    },
  },
});
await extensionUi.setForegroundSession(target.sessionId, { flush: false });
await extensionUi.flushForegroundQueue();

const hydrateFromSnapshot = async (snapshot) => {
  const snapshotTarget = { ...snapshot.target, runtimeMode: snapshot.state.runtimeMode ?? "ai" };
  await adoptTarget(reconcileSnapshotTarget(target, snapshotTarget));
  store = reduceSessionState(store, snapshot);
  mobileExperience?.setTaskRunning(target, store.lifecycle === "working");
  renderHistory(snapshot.state.messages ?? []);
  todoMirrorPanel.hydrateFromMessages(snapshot.state.messages ?? []);
  composer?.setQueue(store.queue);
  convNav.rebuild();
  const pi = snapshot.state.pi ?? {};
  setStatus(pi.isStreaming ? "Working…" : "Connected");
  updateComposerModel(pi.model ?? null);
  updateComposerThinking(pi.thinkingLevel ?? "off");
  contextUsage.setUsage(
    findLatestAssistantUsage(snapshot.state.messages),
    currentModelContextWindow,
  );
  setSessionCost(computeTotalCostFromMessages(snapshot.state.messages ?? []));
  // Flush queued extension prompts after rendering is settled so inline cards
  // are not immediately destroyed by a subsequent renderHistory() clear.
  await extensionUi.flushForegroundQueue();
};

runtime.subscribe((frame) => {
  if (frame.type !== "runtime_event") return;
  mobileExperience?.handleRuntimeEvent(frame.event, frame.target, frame.sequence);
  if (
    frame.target.instanceId !== target.instanceId ||
    (frame.target.sessionId && frame.target.sessionId !== target.sessionId)
  ) {
    handleBackgroundRuntimeEvent(frame).catch(showError);
    return;
  }
  const previous = store;
  store = reduceSessionState(store, frame);
  if (!previous.snapshotRequired && store.snapshotRequired) {
    hydrateSnapshot().catch(showError);
    return;
  }
  if (previous.queue !== store.queue) composer?.setQueue(store.queue);
  handleRuntimeEvent(frame.event).catch(showError);
});
let runtimeDisconnectNotified = false;
setupConfigGatewayConnectionListener({
  adapter,
  isReady: () => configGatewayTargetReady,
  onDisconnected: () => markRuntimeDisconnected(),
});
for (const childTarget of dispatchedTargets.values()) adapter.subscribeTarget(childTarget);
adapter.connect();
window.addEventListener("picot-config-gateway-ready", () => {
  runtimeDisconnectNotified = false;
});

// Wire DOM-only event handlers immediately, before any network awaits, so the
// UI (settings overlay, file browser, composer, abort) stays responsive even
// when the runtime connection is slow, hangs, or fails. Previously these were
// attached after `await adapter.ready()/hydrateSnapshot()/loadCommands()`, so a
// stalled runtime left the settings button dead ("can't open settings").
setupSessionSidebar();
sidebar?.load().catch(showError);
const sidebarToggleController = setupSidebarToggle();
abortButton?.addEventListener("click", abortCurrentRun);
messagesElement.addEventListener("messagefork", async (event) => {
  const { entryId } = event.detail;
  try {
    const result = await runtime.request({ type: "fork", entryId }, target, {
      idempotencyKey: randomId(),
    });
    const data = result?.response?.data;
    if (!data?.cancelled && data?.text != null) {
      input.value = data.text;
      mobileDrafts?.sync();
      input.focus();
    }
  } catch (error) {
    showError(error);
  }
});
document.getElementById("refresh-sessions-btn")?.addEventListener("click", (e) => {
  const btn = /** @type {HTMLButtonElement} */ (e.currentTarget);
  btn.classList.remove("spinning");
  // Force reflow so re-adding the class restarts the animation
  void btn.offsetWidth;
  btn.classList.add("spinning");
  ensureSuperAgentStartupSession({ reloadAfterEnsure: false }).catch(showError);
  sidebar?.load().catch(showError);
});
window.addEventListener("picot-super-agent-autostart-changed", (event) => {
  if (event.detail?.enabled) ensureSuperAgentStartupSession().catch(showError);
  else sidebar?.render();
});
setupFileBrowser();
imageAttachments = setupComposerImageAttachments({
  input,
  attachButton,
  imageInput,
  previewContainer: imagePreviews,
  dropTarget: composerCard,
  onError: showError,
  onBusyChange: (busy) => {
    if (!sendButton) return;
    sendButton.disabled = busy;
    sendButton.setAttribute("aria-busy", String(busy));
  },
  onChange: () => mobileDrafts?.syncImages(),
});
mobileDrafts = setupMobileDraftRecovery({
  clientType: remoteAuth.clientType,
  getImages: () => imageAttachments.getImages(),
  getTarget: () => target,
  input,
  setImages: (images) => imageAttachments.setImages(images),
  onImagesOmitted: () => {
    notifications.notify({
      message: t("Some unsent images are too large to save for recovery."),
      title: t("Some images will need to be selected again"),
      type: "warning",
    });
  },
  onRestored: () => {
    notifications.notify({
      type: "success",
      title: t("Unsent draft restored on this device"),
    });
  },
});
mobileSendLater = setupMobileSendLater({
  adapter,
  clientType: remoteAuth.clientType,
  composerRoot: composerCard,
  drafts: mobileDrafts,
  getTarget: () => target,
  hasContent: () => Boolean(input.value.trim() || imageAttachments.getImages().length),
  input,
  onError: showError,
  onQueued: () => {
    notifications.notify({
      message: t("It will wait for your confirmation after the connection returns."),
      title: t("Encrypted draft saved for reconnect"),
      type: "success",
    });
  },
  onSend: () => sendComposerInput({ altKey: false }),
  sendButton,
});
const slashMenu = setupComposerSlashMenu({
  input,
  container: skillSlashMenu,
  getCommands: () => commandCatalog.values(),
});
mobileDrafts
  .restoreCurrent()
  .then(() => mobileSendLater.restoreCurrent())
  .then(() =>
    consumeMobileShareTarget({
      addImageFiles: imageAttachments.addFiles,
      clientType: remoteAuth.clientType,
      input,
    }),
  )
  .then((sharedComposerContent) => {
    if (sharedComposerContent.status === "imported") {
      notifications.notify({
        type: "success",
        title: t("Shared content added to the composer"),
      });
    } else if (sharedComposerContent.status === "invalid") {
      notifications.notify({
        type: "warning",
        title: t("Shared content expired or could not be read"),
      });
    } else if (sharedComposerContent.status === "partial") {
      notifications.notify({
        type: "warning",
        title: t("Some shared images could not be added"),
      });
    }
  })
  .catch(() => {
    notifications.notify({
      type: "warning",
      title: t("Shared content expired or could not be read"),
    });
  });
const toolAccessStore =
  remoteAuth.clientType === "desktop" ? createToolAccessStore(control) : undefined;
function openVisibleWorkspaceSwitcher() {
  if (!MULTI_PROJECT_UI_ENABLED) return;
  const toolCenterPicker = document.querySelector(".tool-workspace-picker > summary");
  if (toolCenterPicker?.getClientRects().length) {
    if (!toolCenterPicker.parentElement.open) toolCenterPicker.click();
    toolCenterPicker.focus({ preventScroll: true });
    return;
  }
  const switcher = document.getElementById("workspace-switcher-btn");
  const menu = document.getElementById("workspace-switcher-menu");
  if (!switcher || getComputedStyle(switcher).display === "none") {
    notifications.notify({
      title: t("Workspace switcher is unavailable here"),
      message: t(
        "On the mobile web client, open a session from another project in the session list to switch workspaces.",
      ),
      type: "info",
    });
    return;
  }
  if (document.getElementById("sidebar")?.classList.contains("collapsed")) {
    sidebarToggleController?.setCollapsed(false);
  }
  if (menu?.classList.contains("hidden")) switcher.click();
  switcher.focus({ preventScroll: true });
}
const commandPaletteHandle = setupCommandPalette({
  getToolApi: () => (remoteAuth.clientType === "desktop" ? pluginCapabilityGateway : undefined),
  onOpenTool: (tool, revision, scope) => pluginShell?.openManualTool(tool, revision, scope),
  onToolError: (error) => notifications.notify({
    title: t(manualToolError(error)),
    type: "error",
  }),
  accessStore: toolAccessStore,
  getScope: () => ({ sceneId: target.sceneId, workspaceId: target.workspaceId }),
  button: commandButton,
  palette: commandPalette,
  overlay: commandPaletteOverlay,
  list: commandList,
  commands: () => [
    {
      icon: "+",
      id: "studio:new-session",
      label: t("New session"),
      desc: t("Start a new conversation"),
      action: () => document.getElementById("new-session-btn")?.click(),
    },
    ...(MULTI_PROJECT_UI_ENABLED ? [
    {
      icon: "⇄",
      id: "studio:switch-workspace",
      label: t("Switch workspace"),
      desc: t("Open the workspace switcher"),
      action: () => {
        // Defer until the palette's own click has finished bubbling so the
        // switcher's outside-click listener does not close the menu it just
        // opened (target would be the palette item, not the switcher button).
        setTimeout(openVisibleWorkspaceSwitcher, 0);
      },
    }
    ] : []),
    {
      icon: "🗜️",
      id: "studio:compact",
      label: t("Compact"),
      desc: t("Compact context to save tokens"),
      action: () => runtime.request({ type: "compact" }, target, { idempotencyKey: randomId() }),
      disabled: store.lifecycle === "working",
    },
    {
      icon: "⬇️",
      id: "studio:expand-tools",
      label: t("Expand All Tools"),
      desc: t("Expand all tool cards"),
      action: () => toolRenderer.expandAll(),
    },
    {
      icon: "⬆️",
      id: "studio:collapse-tools",
      label: t("Collapse All Tools"),
      desc: t("Collapse all tool cards"),
      action: () => toolRenderer.collapseAll(),
    },
    {
      icon: "⚙️",
      id: "studio:settings",
      label: t("Settings"),
      desc: t("Open ZiCode Studio Desktop settings"),
      action: () => settingsPanel?.openSettings("general"),
    },
    {
      icon: "?",
      id: "studio:help",
      label: t("Help"),
      desc: t("Show composer shortcuts"),
      action: () => runBuiltin("show_help"),
    },
    {
      icon: "📁",
      id: "studio:files",
      label: t("Files"),
      desc: t("Open file browser"),
      action: () => runBuiltin("open_files"),
    },
    ...(pluginShell?.getCommandPaletteEntries() ?? []),
  ],
  onError: showError,
});
const settingsPanel = setupSettingsPanel({
  data,
  control,
  remoteAccessGateway,
  getWorkspaceId: () => target.workspaceId,
  configGateway: config,
  onModelConfigurationChanged: () => loadAvailableModels(),
  runtime,
  getTarget: () => target,
  onError: showError,
  notify: notifications.notify,
});
const helpCenter = setupHelpCenter({
  getLocaleImpl: () => getLocale(),
  translateImpl: (source) => t(source),
});
const sceneIndicator = setupSceneIndicator({
  getTarget: () => target,
  openSettings: showSceneSettings,
  onWelcomeScene: (profile) => messageRenderer.setWelcomeScene(profile),
});
const artifactGateway = new ArtifactGateway({
  fetchImpl: hostFetch,
  location: window.location,
});
async function findExistingFinanceSession() {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5_000);
  try {
    const response = await hostFetch(
      `/v2/sessions?workspaceId=${encodeURIComponent(target.workspaceId)}`,
      { signal: controller.signal },
    );
    if (!response.ok) return null;
    const payload = await response.json();
    return findFinanceSession(payload.sessions, target.sessionId);
  } catch {
    // A slow or unreachable session listing must not block the workbench; the
    // caller falls back to creating a fresh session.
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
const financeWorkbench = setupFinanceWorkbench({
  configGateway: config,
  getTarget: () => target,
  openConfiguration: () => settingsPanel?.openSettings("configuration"),
  openSceneSettings: () => {
    settingsPanel?.openSettings("general");
    settingsPanel?.selectScene?.("finance");
    requestAnimationFrame(() => {
      document
        .getElementById("scene-profile-section")
        ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });
  },
  createFinanceSession: async () => {
    const existing = await findExistingFinanceSession();
    if (existing?.id && existing?.projectPath) {
      try {
        await openSessionInProject({
          id: existing.id,
          projectPath: existing.projectPath,
          workspaceId: existing.workspaceId || target.workspaceId,
        });
        return;
      } catch (error) {
        // A stale/broken session should not block the user from reaching the
        // workbench; fall through and create a fresh one instead.
        showError(error instanceof Error ? error : new Error(String(error)));
      }
    }
    // Only change the persistent "next session" scene when we actually create
    // a finance session. Reopening an existing one should not move the user's
    // default scene out from under them.
    settingsPanel?.selectScene?.("finance");
    return createSessionInApp({
      data,
      workspaceId: target.workspaceId,
      sceneId: "finance",
      pluginId: "com.zicode.finance",
      fetchImpl: hostFetch,
    }).catch(showError);
  },
  openFinanceApp: () => pluginShell?.activate("com.zicode.finance"),
  artifactGateway,
  notify: notifications.notify,
});
const pluginHostGateway = new PluginHostGateway({
  fetchImpl: hostFetch,
  location: window.location,
});
const pluginRegistry = createBuiltinPluginRegistry({
  hostGateway: pluginHostGateway,
});
const pluginCapabilityGateway = new PluginCapabilityGateway({
  fetchImpl: hostFetch,
  location: window.location,
});
const chatPluginResultActions = setupChatPluginResultActions({
  messages: messagesElement,
  gateway: pluginCapabilityGateway,
  getTarget: () => target,
});
const pluginViewHost = setupPluginViewHost({
  gateway: pluginHostGateway,
  allowExternalViews: remoteAuth.clientType === "desktop",
  capabilityGateway: pluginCapabilityGateway,
  toolAccessStore,
  getTarget: () => target,
  notify: notifications.notify,
  executeCommand: (commandId, args) => pluginShell?.executeCommand(commandId, args),
  confirmDiscard: (message) => confirmPluginDiscard(message, showNativeDialog),
  confirmModelGeneration: (preview, pluginName, dismissSignal) =>
    confirmPluginModelGeneration(preview, pluginName, showNativeDialog, undefined, dismissSignal),
  confirmHttpGet: (preview, pluginName, dismissSignal) =>
    confirmPluginHttpGet(preview, pluginName, showNativeDialog, undefined, dismissSignal),
});
const notesGateway = new NotesGateway({
  fetchImpl: hostFetch,
  location: window.location,
});
const openBrowserSource = remoteAuth.clientType === "desktop" && globalThis.__TAURI__?.core?.invoke
  ? (url, scope) => navigateToBrowserSource(url, {
      scope,
      activate: () => pluginShell?.activate("com.zicode.browser", { historyMode: "push" }),
      isActive: () => pluginShell?.getActivePluginId() === "com.zicode.browser",
      open: (source, current) => browserApp.openSource(source, current),
    }).catch((error) => notifications.notify({ type: "error", message: t(error?.message ?? String(error)) }))
  : undefined;
const notesApp = setupNotesApp({
  gateway: notesGateway,
  getTarget: () => target,
  getProject: () => currentProjectInfo,
  notify: notifications.notify,
  invoke: globalThis.__TAURI__?.core?.invoke
    ? (command, params) => globalThis.__TAURI__.core.invoke(command, params)
    : undefined,
  onOpenSource: openBrowserSource,
  onUseInChat: createNotesChatHandoff({
    activate: () => pluginShell?.activate("core.chat"),
    getTarget: () => target,
    isChatActive: () => pluginShell?.getActivePluginId() === "core.chat",
    getInput: () => document.getElementById("message-input"),
    syncDraft: () => mobileDrafts?.sync(),
  }),
});
const artifactApp = setupArtifactApp({
  gateway: artifactGateway,
  getTarget: () => target,
  notify: notifications.notify,
  openApp: (pluginId) => pluginShell?.activate(pluginId),
  onOpenSource: openBrowserSource,
  onUseInChat: (text) => prefillComposer(text),
});
const projectChatDraftHandoff = createChatDraftHandoff({
  activate: () => pluginShell?.activate("core.chat"),
  getTarget: () => target,
  isChatActive: () => pluginShell?.getActivePluginId() === "core.chat",
  getInput: () => document.getElementById("message-input"),
  syncDraft: () => mobileDrafts?.sync(),
});
const projectWorkspaceApp = setupProjectWorkspaceApp({
  openStorageEntry:
    remoteAuth.clientType === "desktop"
      ? (workspaceId, relativePath) => control.openWorkspaceDirectory(workspaceId, relativePath)
      : undefined,
  readStorage:
    remoteAuth.clientType === "desktop" && globalThis.__TAURI__?.core?.invoke
      ? (workspaceId, directory, deep = false) =>
          globalThis.__TAURI__.core.invoke("inspect_project_storage", { workspaceId, directory, deep })
      : undefined,
  onPrepareGitReview: projectChatDraftHandoff,
  onPrepareContextPack: projectChatDraftHandoff,
  onPrepareRunAnalysis: projectChatDraftHandoff,
  controlGateway: control,
  canRunProjectTasks: remoteAuth.clientType === "desktop",
  notesGateway,
  artifactGateway,
  dataGateway: data,
  call: (operation, params, options) => config.call(operation, params, options),
  getTarget: () => target,
  openApp: (pluginId) => pluginShell?.activate(pluginId),
  onManageProjects: openVisibleWorkspaceSwitcher,
  notify: notifications.notify,
});
const taskCenterApp = setupTaskCenterApp({
  call: (operation, params, options) => config.call(operation, params, options),
  listPluginTasks:
    remoteAuth.clientType === "desktop" ? createPluginTaskOverviewClient(hostFetch) : undefined,
  getPluginTaskDetail:
    remoteAuth.clientType === "desktop" ? createPluginTaskDetailClient(hostFetch) : undefined,
  getTarget: () => target,
  runtime,
  cancelRuntimeUi: (runtimeTarget) => extensionUi.cancelSession(runtimeTarget),
  openApp: (pluginId) => pluginShell?.activate(pluginId),
  notify: notifications.notify,
  getCurrentProjectPath: () => {
    const routeMatch = window.location.pathname.match(/^\/app\/workspaces\/([^/]+)\//);
    const workspaceId = routeMatch ? decodeURIComponent(routeMatch[1]) : target?.workspaceId;
    if (!workspaceId) return null;
    return (
      sidebar?.sessions
        ?.find((session) => session.workspaceId === workspaceId && session.projectPath)
        ?.projectPath?.replace(/^\\\\\?\\/, "")
        .replace(/^\\\?\\/, "") ?? null
    );
  },
});
const automationApp = setupAutomationApp({
  call: (operation, params, options) => config.call(operation, params, options),
  getTarget: () => target,
  listWorkspaceStatus: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("list_automation_workspaces")
    : undefined,
  backgroundWorkerStatus: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("background_automation_worker_status")
    : undefined,
  startBackgroundWorker: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("start_background_automation_worker")
    : undefined,
  stopBackgroundWorker: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("stop_background_automation_worker")
    : undefined,
  backgroundWorkerLoginEnabled: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("background_automation_login_start_enabled")
    : undefined,
  setBackgroundWorkerLoginEnabled: globalThis.__TAURI__?.core?.invoke
    ? (enabled) =>
        globalThis.__TAURI__.core.invoke("set_background_automation_login_start", { enabled })
    : undefined,
  openWorkspaceTasks: globalThis.__TAURI__?.core?.invoke
    ? (projectPath) =>
        globalThis.__TAURI__.core.invoke("switch_window_workspace", {
          projectPath,
          pluginId: "com.zicode.tasks",
        })
    : undefined,
  approvePendingTask: (taskId, sourceTarget) => taskCenterApp.approveTaskById(taskId, sourceTarget),
  openApp: (pluginId) => pluginShell?.activate(pluginId),
  notify: notifications.notify,
  notifySystem: (title, message) => notifyDesktop(title, message),
});
const idphotoApp = setupIdPhotoApp({
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
});
const imageToolsApp = setupImageToolsApp({
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
});
const documentsApp = setupDocumentsApp({
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
  onUseInChat: (text) => prefillComposer(text),
  listNotebooks: async () => {
    const { sceneId, workspaceId } = target;
    const list = await notesGateway.list(sceneId, workspaceId);
    return (list?.snapshot?.notebooks ?? []).map((notebook) => ({
      id: notebook.id,
      title: notebook.title,
    }));
  },
  saveToNotes: async (notebookId, fileName, markdown) => {
    const { sceneId, workspaceId } = target;
    let targetId = notebookId;
    if (!targetId) {
      const list = await notesGateway.list(sceneId, workspaceId);
      targetId = list?.snapshot?.notebooks?.[0]?.id;
    }
    if (!targetId) {
      const created = await notesGateway.createNotebook(sceneId, workspaceId, {
        title: "Imported documents",
      });
      targetId = created?.notebook?.id;
    }
    if (!targetId) throw new Error("No notebook available to save the document");
    await notesGateway.importMarkdown(sceneId, workspaceId, targetId, fileName, markdown);
  },
});
const clipboardApp = setupClipboardApp({
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
  onUseInChat: (text) => {
    const prompt = [
      t("Discuss this captured item and continue:"),
      "",
      text,
      "",
      t("I want to continue"),
    ]
      .filter(Boolean)
      .join("\n");
    prefillComposer(prompt);
  },
  saveToNote: async (text) => {
    const { sceneId, workspaceId } = target;
    const list = await notesGateway.list(sceneId, workspaceId);
    let notebookId = list?.snapshot?.notebooks?.[0]?.id;
    if (!notebookId) {
      const created = await notesGateway.createNotebook(sceneId, workspaceId, {
        title: "Clipboard inbox",
      });
      notebookId = created?.notebook?.id;
    }
    if (!notebookId) throw new Error("No notebook available");
    const trimmed = text.trim();
    if (/^https?:\/\//i.test(trimmed)) {
      await notesGateway.capture(sceneId, workspaceId, notebookId, { url: trimmed });
      return;
    }
    const title = trimmed.split("\n")[0].slice(0, 80) || "Captured note";
    await notesGateway.create(sceneId, workspaceId, notebookId, {
      title,
      content: trimmed,
    });
  },
});
const graphApp = setupGraphApp({
  loadKnowledge: async () => {
    const response = await notesGateway.knowledge(target.sceneId, target.workspaceId);
    return response?.snapshot ?? { links: [], similar: [], conflicts: [] };
  },
  notify: notifications.notify,
  openApp: (pluginId) => pluginShell?.activate(pluginId),
});
const habitsApp = setupHabitsApp({
  gateway: new HabitsHttpGateway({ fetchImpl: hostFetch }),
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
});
const clipboardTranslation = globalThis.__TAURI__?.core?.invoke && navigator.platform.startsWith("Win")
  ? request => globalThis.__TAURI__.core.invoke("clipboard_translation", { request })
  : undefined;
const translationApp = setupTranslationApp({
  clipboardTranslation,
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
});
const watchApp = setupWatchApp({
  gateway: new WatchHttpGateway({ fetchImpl: hostFetch }),
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
});
const ocrApp = setupOcrApp({
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
  onUseInChat: (text) => prefillComposer(text),
  saveToNote: async (text) => {
    const { sceneId, workspaceId } = target;
    const list = await notesGateway.list(sceneId, workspaceId);
    let notebookId = list?.snapshot?.notebooks?.[0]?.id;
    if (!notebookId) {
      const created = await notesGateway.createNotebook(sceneId, workspaceId, {
        title: "OCR notes",
      });
      notebookId = created?.notebook?.id;
    }
    if (!notebookId) throw new Error("No notebook available");
    const trimmed = text.trim();
    const title = trimmed.split("\n")[0].slice(0, 80) || "Extracted text";
    await notesGateway.create(sceneId, workspaceId, notebookId, {
      title,
      content: trimmed,
    });
  },
});
const articlesApp = setupArticlesApp({
  getTarget: () => ({
    sceneId: target.sceneId,
    workspaceId: target.workspaceId,
  }),
  notify: notifications.notify,
  openSettings: (tab) => settingsPanel?.openSettings(tab ?? "articles"),
});
setupCompactHeader();
setupWindowChrome({ report: error => notifications.notify({ type: "error", message: String(error?.message ?? error) }) });
async function canOpenBrowserDraftConversation() {
  const invoke = globalThis.__TAURI__?.core?.invoke;
  return remoteAuth.clientType === "desktop" && invoke &&
    (await invoke("desktop_entry_mode").catch(() => null)) === "regular";
}

async function openBrowserDraftConversation({ target: source, isCurrent }) {
  const changed = () => new Error(t("Page or conversation changed. Read the page again."));
  if (!await canOpenBrowserDraftConversation() || !isCurrent()) throw changed();
  const sceneId = source.sceneId || "programming";
  const session = await spawnSessionViaHost(source.workspaceId, sceneId, hostFetch);
  if (!isCurrent() || session.workspaceId !== source.workspaceId) throw changed();
  await switchSession(session.sessionId, { waitForDraft: true });
  // Pi can bind the temporary route to its durable session ID while booting.
  if (target.instanceId !== session.instanceId || target.workspaceId !== source.workspaceId) throw changed();
  configGatewayTargetReady = true;
  signalConfigGatewayReady();
  void loadCommands().then(() => slashMenu.update()).catch(showError);
  void loadAvailableModels().catch(showError);
}

const browserApp = setupBrowserApp({
  modelGateway: config,
  notify: notifications.notify, getTarget: () => target, onPrepareDraft: projectChatDraftHandoff,
  canOpenDraftConversation: canOpenBrowserDraftConversation, openDraftConversation: openBrowserDraftConversation,
  onTranslateSelection: (text, provenance) => translationNavigation.open(text, { historyMode: "push" }, undefined, provenance),
});
pluginShell = setupPluginShell({
  registry: pluginRegistry,
  toolAccessStore,
  canManagePlugins: remoteAuth.clientType === "desktop",
  capabilityGateway: pluginCapabilityGateway,
  commandGateway: pluginHostGateway,
  getTarget: () => target,
  getProject: () => currentProjectInfo,
  openSettings: (tab = "general") => settingsPanel?.openSettings(tab),
  openHelp: () => helpCenter?.open(),
  settingsApp: settingsPanel,
  helpApp: helpCenter,
  notesApp,
  financeApp: financeWorkbench,
  artifactApp,
  builtinApps: {
    "com.zicode.browser": browserApp,
    "com.zicode.visual-assets": setupVisualAssetsApp({ invoke: globalThis.__TAURI__?.core?.invoke, getTarget: () => target }),
    "com.zicode.projects": projectWorkspaceApp,
    "com.zicode.tasks": taskCenterApp,
    "com.zicode.automation": automationApp,
    "com.zicode.idphoto": idphotoApp,
    "com.zicode.imagetools": imageToolsApp,
    "com.zicode.documents": documentsApp,
    "com.zicode.clipboard": clipboardApp,
    "com.zicode.graph": graphApp,
    "com.zicode.blog": setupBlogApp(request => globalThis.__TAURI__.core.invoke("blog_workspace", request)),
    "com.zicode.mail": setupMailApp(
      request => globalThis.__TAURI__.core.invoke("mail_local", { request }),
      request => globalThis.__TAURI__.core.invoke("mail_alibaba", { workspaceId: target.workspaceId, request }),
      ({accountId,...request}) => globalThis.__TAURI__.core.invoke("mail_gmail", {accountId,request}),
    ),
    "com.zicode.habits": habitsApp,
    "com.zicode.translate": translationApp,
    "com.zicode.watch": watchApp,
    "com.zicode.ocr": ocrApp,
    "com.zicode.articles": articlesApp,
  },
  pluginViewHost,
  openCommandPalette: () => commandButton?.click(),
  openFinanceWorkbench: () => financeWorkbench?.openPanel(),
  selectDeveloperPlugin: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("select_developer_plugin_package")
    : null,
  installDeveloperPlugin: globalThis.__TAURI__?.core?.invoke
    ? (sourcePath, contentSha256) =>
        globalThis.__TAURI__.core.invoke("install_previewed_developer_plugin", {
          sourcePath,
          contentSha256,
        })
    : null,
  selectSignedPlugin: globalThis.__TAURI__?.core?.invoke
    ? () => globalThis.__TAURI__.core.invoke("select_signed_plugin_package")
    : null,
  installSignedPlugin: globalThis.__TAURI__?.core?.invoke
    ? (packagePath, manifestSha256, trustPublisher) =>
        globalThis.__TAURI__.core.invoke("install_signed_plugin_package", {
          packagePath,
          manifestSha256,
          trustPublisher,
        })
    : null,
  rollbackSignedPlugin: globalThis.__TAURI__?.core?.invoke
    ? (pluginId, version) =>
        globalThis.__TAURI__.core.invoke("rollback_signed_plugin_package", {
          pluginId,
          version,
        })
    : null,
  revokePublisher: globalThis.__TAURI__?.core?.invoke
    ? (keyId) => globalThis.__TAURI__.core.invoke("revoke_plugin_publisher", { keyId })
    : null,
  notify: notifications.notify,
});
setupBrowserWindowClose({ shell: pluginShell, browser: browserApp, invoke: globalThis.__TAURI__?.core?.invoke, report: showError });
setupSystemInformationShortcut({ listen: globalThis.__TAURI__?.event?.listen, openSettings: tab => settingsPanel.openSettings(tab), onError: showError });
const translationNavigation = setupTranslationShortcuts({
  activate: (id, options) => pluginShell.activate(id, options),
  getActivePluginId: () => pluginShell.getActivePluginId(), getTarget: () => target,
  stageSelection: (text, provenance) => translationApp.stageBrowserSelection(text, provenance),
  takeHandoff: clipboardTranslation ? () => clipboardTranslation({ kind: "takeHandoff" }) : undefined,
  stageHandoff: draft => translationApp.stageClipboardTranslation(draft),
  listenHandoff: clipboardTranslation ? (event, callback) =>
    globalThis.__TAURI__.window.getCurrentWindow().listen(event, callback) : undefined,
  recordRecent: (scope, mutation) => toolAccessStore?.mutate(scope, mutation),
  focusInput: () => translationApp.focusInput(), listen: globalThis.__TAURI__?.event?.listen,
  onError: showError,
});
const quickToolsAnchor = document.getElementById("quick-tools-anchor");
const quickTools = setupQuickTools({
  applications: pluginShell.getApplicationDirectory,
  api: pluginCapabilityGateway, accessStore: toolAccessStore, getTarget: () => target,
  openTool: (tool, revision, scope) => pluginShell.openManualTool(tool, revision, scope),
  manage: async () => {
    await pluginShell.activate("core.tools");
    window.dispatchEvent(new CustomEvent("zicode:tray-tool-view", { detail: "all" }));
  },
  invoke: globalThis.__TAURI__?.core?.invoke,
  onError: error => console.warn("[quick-tools]", error?.message ?? error),
  onOpenError: error => notifications.notify({ title: t(manualToolError(error)), type: "error" }),
});
if (quickToolsAnchor) mountQuickTools(quickToolsAnchor, quickTools.launcher);
// The automation scheduler must run for the whole page lifetime, not only
// while the Automation center is open, so scheduled workflows fire while the
// user stays in Chat or another app.
automationApp.startScheduler?.();

window.addEventListener("popstate", () => {
  const navigation = resolveHistoryNavigation(target, window.location.pathname);
  if (navigation.type === "switch_session") {
    void switchSession(navigation.sessionId, { updateHistory: false }).catch(showError);
  } else if (navigation.type === "reload") {
    window.location.reload();
  }
});

messagesElement.addEventListener("savechattonotes", async (event) => {
  const button = event.target?.closest?.(".message")?.querySelector?.(".message-note-btn");
  if (button) button.disabled = true;
  try {
    await notesApp?.captureChatExchange({
      ...event.detail,
      sessionId: target.sessionId,
    });
    pluginShell?.activate("com.zicode.notes");
  } catch (error) {
    showError(error);
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
});

messagesElement.addEventListener("organizechattonotes", async (event) => {
  const button = event.target?.closest?.(".message")?.querySelector?.(".message-organize-btn");
  if (button) button.disabled = true;
  try {
    if (pendingOrganizeNote) return;
    const skillResponse = await fetch("/skills/conversation-note/SKILL.md", {
      cache: "no-store",
    });
    if (!skillResponse.ok) {
      throw new Error(t("The conversation-note skill could not be loaded"));
    }
    const skillText = await skillResponse.text();
    const transcript = buildConversationTranscript(currentHistoryMessages);
    if (!transcript.trim()) {
      throw new Error(t("There is no conversation to organize"));
    }
    const firstUserMessage =
      [...currentHistoryMessages].reverse().find((message) => message.role === "user")?.content ??
      "";
    const prompt = [
      t("Organize conversation into note"),
      t("Use the conversation-note skill below and output only the note body in Markdown."),
      "",
      `===== SKILL =====\n${skillText}`,
      `===== CONVERSATION =====\n${transcript}`,
    ].join("\n\n");
    pendingOrganizeNote = {
      question: fullMessageText(firstUserMessage),
    };
    await runtime.request({ type: "prompt", message: prompt }, target, {
      idempotencyKey: randomId(),
    });
  } catch (error) {
    pendingOrganizeNote = null;
    showError(error);
  } finally {
    if (button?.isConnected) button.disabled = false;
  }
});
setupAppUpdater({ settingsPanel, notify: notifications.notify, enabled: Boolean(globalThis.__TAURI__?.core?.invoke) });
setupNewSessionButton({
  data,
  workspaceId: target.workspaceId,
  onError: showError,
  fetchImpl: hostFetch,
});
workspaceBar = setupWorkspaceSwitcher({
  onError: showError,
  notify: notifications.notify,
  openPath: (path) => control.openInApp(path),
  resolveWorkspacePath: (workspaceId) =>
    sidebar?.sessions?.find((session) => session.workspaceId === workspaceId && session.projectPath)
      ?.projectPath ?? null,
});
setupLanQr({ control, desktopToken: remoteAuth.desktopToken });
setupAppKeyboardShortcuts({
  input,
  abort: abortCurrentRun,
  isWorking: () => store.lifecycle === "working",
  openCommandPalette: () => commandButton?.click(),
  openModelDropdown: () => openModelDropdown(),
  cycleThinking: () => thinkingBtn?.click(),
  newSession: () => document.getElementById("new-session-btn")?.click(),
  switchWorkspace: MULTI_PROJECT_UI_ENABLED ? () => {
    if (!commandPalette?.classList.contains("hidden")) commandPaletteHandle.close({ restoreFocus: false });
    openVisibleWorkspaceSwitcher();
  } : undefined,
  openSettings: () => settingsPanel?.openSettings("general"),
  toggleFiles: () => {
    const toggle = document.querySelector("[data-file-toggle], #file-sidebar-toggle");
    toggle?.click();
  },
});
window.addEventListener("zicode:open-note", (event) => {
  void navigateToNote(event.detail, {
    getTarget: () => target,
    activate: () => pluginShell?.activate("com.zicode.notes"),
    isActive: () => pluginShell?.getActivePluginId() === "com.zicode.notes",
    open: (notebookId, noteId) => notesApp?.openNote?.(notebookId, noteId),
  }).catch(showError);
});
window.addEventListener("zicode:open-project", () => {
  pluginShell?.activate("com.zicode.projects");
});
window.addEventListener("zicode:open-artifact", (event) => {
  void navigateToArtifact(event.detail, {
    getTarget: () => target,
    activate: () => pluginShell?.activate("com.zicode.artifacts"),
    isActive: () => pluginShell?.getActivePluginId() === "com.zicode.artifacts",
    open: (artifactId) => artifactApp?.openArtifact?.(artifactId),
  }).catch(showError);
});
window.addEventListener("zicode:open-tasks", () => {
  pluginShell?.activate("com.zicode.tasks");
});
installProjectWorkNavigation({
  activate: (id) => pluginShell?.activate(id),
  taskCenter: taskCenterApp,
  automation: automationApp,
});
window.addEventListener("zicode:open-automation", (event) => {
  const workflowId = event.detail?.workflowId;
  if (workflowId != null && typeof workflowId !== "string") return;
  void pluginShell
    .activate("com.zicode.automation")
    .then(() => {
      if (pluginShell.getActivePluginId() === "com.zicode.automation") {
        automationApp.focusWorkflow(workflowId || null);
      }
    })
    .catch(showError);
});
window.addEventListener("zicode:open-task", (event) => {
  const taskId = event.detail?.taskId;
  if (taskId != null && (typeof taskId !== "string" || !taskId)) return;
  void pluginShell
    .activate("com.zicode.tasks")
    .then(() => {
      if (taskId && pluginShell.getActivePluginId() === "com.zicode.tasks") {
        taskCenterApp.focusTask(taskId);
      }
    })
    .catch(showError);
});
window.addEventListener("zicode:restore-file", (event) => {
  const { path, content } = event.detail ?? {};
  if (!path || typeof content !== "string" || !content.trim()) return;
  pluginShell?.activate("core.chat");
  const prompt = `${t(
    "Please restore {path} to its original content before this session (only this file, do not change anything else):",
  ).replace("{path}", path)}\n\n\`\`\`\n${content}\n\`\`\``;
  prefillComposer(prompt);
  notifications.notify({
    title: t("Restore ready for review"),
    message: t("Review the restored content in the input, then send it to apply."),
    type: "info",
  });
});
window.addEventListener("zicode:open-help", (event) => {
  pluginShell?.activate("core.help");
  helpCenter?.open(event.detail?.pageId);
});
window.addEventListener("zicode:extract-memory", () => {
  void extractMemoryFromConversation();
});
window.addEventListener("zicode:open-session", (event) => {
  const { sessionId, workspaceId, projectPath } = event.detail ?? {};
  if (!sessionId) return;
  pluginShell?.activate("core.chat");
  if (workspaceId && workspaceId !== target.workspaceId) {
    openSessionInProject({ id: sessionId, workspaceId, projectPath }).catch(showError);
  } else {
    switchSession(sessionId).catch(showError);
  }
});
window.addEventListener("zicode:open-files", (event) => {
  // The Files panel belongs to the Chat surface, so switch back to Chat
  // first, then reveal the panel and navigate to the requested directory.
  pluginShell?.activate("core.chat");
  const fileSidebar = document.getElementById("file-sidebar");
  if (fileSidebar) fileSidebar.classList.remove("collapsed");
  const relativePath = event.detail?.path ? String(event.detail.path) : null;
  if (relativePath && fileBrowserInstance) {
    const parts = relativePath.split("/").filter(Boolean);
    parts.pop();
    fileBrowserInstance.setHighlight(relativePath);
    fileBrowserInstance.load(parts.join("/")).catch(showError);
  } else if (fileBrowserInstance) {
    fileBrowserInstance.setHighlight(null);
    if (fileBrowserInstance.currentPath === null) {
      fileBrowserInstance.load("").catch(showError);
    }
  }
});
window.addEventListener("zicode:composer-prefill", (event) => {
  // Welcome-screen starter templates and other surfaces prefill the composer
  // instead of sending immediately, so the user can review and edit first.
  const { text } = event.detail ?? {};
  if (typeof text === "string" && text.trim()) prefillComposer(text);
});
convNav.mount();

try {
  const bootstrappedTarget = await withTransientRetry(() => loadBootstrapTarget(route));
  await adoptTarget(bootstrappedTarget, { updateRoute: false });
  if (route.sessionId.startsWith("temporary-") && target.sessionId !== route.sessionId) {
    replaceTemporarySessionRoute(history, route.workspaceId, route.sessionId, target.sessionId);
  }
  await adapter.ready();

  // Two-phase load: render session history from disk immediately while Pi
  // warms up, then overlay the authoritative Pi snapshot when it arrives.
  // Skip the fast path for brand-new (temporary) sessions — they have no
  // saved JSONL file yet and go straight to the Pi snapshot. Focus the
  // composer so the user can start typing right away.
  if (target.runtimeMode !== "tools" && !target.sessionId.startsWith("temporary-")) {
    const diskResult = await data
      .readSessionMessages(target.workspaceId, target.sessionId)
      .catch(() => null);
    const diskMessages = diskResult?.messages ?? [];
    if (diskMessages.length > 0) {
      renderHistory(diskMessages);
      convNav.rebuild();
      setStatus("Connected");
    }
  } else {
    input.focus();
  }

  await hydrateSnapshot();
  if (target.runtimeMode === "tools" && globalThis.__TAURI__?.core?.invoke) {
    const openWidgetNote = async () => {
      const action = await globalThis.__TAURI__.core.invoke("take_notes_widget_action");
      if (!action) return;
      await pluginShell.activate("com.zicode.notes", { focus: false });
      if (pluginShell.getActivePluginId() !== "com.zicode.notes") return;
      await notesApp.openWidgetShortcut(action);
    };
    const openDesktopEntry = async () => {
      try {
        const handled = await openExplorerDirectoryTool({
          entryMode: () => globalThis.__TAURI__.core.invoke("desktop_entry_mode"),
          api: pluginCapabilityGateway, getTarget: () => target,
          openTool: (tool, revision, scope) => pluginShell.openManualTool(tool, revision, scope),
          notify: message => notifications.notify({ type: "warning", message }),
        });
        if (!handled) await openWidgetNote();
      } catch (error) { showError(error); }
    };
    window.addEventListener("zicode:entry-changed", () => void openDesktopEntry());
    await openDesktopEntry();
  }
  await Promise.all([
    loadCommands()
      .then(() => slashMenu.update())
      .catch((error) => {
        console.warn("[Native] Failed to load slash commands:", error);
      }),
    setupProjectHeader({ data, workspaceId: target.workspaceId }).catch((error) => {
      console.warn("[Native] Failed to load project header info:", error);
    }),
    refreshLanQrButton({ desktopToken: remoteAuth.desktopToken }).catch((error) => {
      console.warn("[Native] Failed to refresh LAN QR button:", error);
    }),
    loadAvailableModels().catch((error) => {
      console.warn("[Native] Failed to load available models:", error);
    }),
  ]);
} catch (error) {
  showError(error);
}

function provisionalTargetFromRoute(currentRoute) {
  return {
    workspaceId: currentRoute.workspaceId,
    sessionId: currentRoute.sessionId,
    instanceId: "pending-bootstrap",
  };
}

async function loadBootstrapTarget(currentRoute) {
  return resolveBootstrapTarget({
    route: currentRoute,
    requestTarget: requestBootstrapTarget,
    spawnTemporarySession: spawnSessionViaHost,
  });
}

/** Retry transient bootstrap/connection failures so the client self-heals
 *  without a manual page refresh. Permanent client errors (4xx other than
 *  retryable 408/429) fail fast. */
async function withTransientRetry(resolve, { attempts = 3, baseDelayMs = 800 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await resolve();
    } catch (error) {
      lastError = error;
      const status = error?.status;
      if (status && status >= 400 && status < 500 && status !== 408 && status !== 429) {
        throw error;
      }
      if (attempt < attempts) {
        await new Promise((done) => setTimeout(done, baseDelayMs * attempt));
      }
    }
  }
  throw lastError;
}

async function requestBootstrapTarget(currentRoute) {
  const query = new URLSearchParams({
    workspaceId: currentRoute.workspaceId,
    sessionId: currentRoute.sessionId,
  });
  const response = await hostFetch(`/v2/bootstrap?${query}`);
  if (!response.ok) {
    // A stale route (e.g. a session created by a previous runtime that no
    // longer exists) makes every operation fail. Self-heal by falling back to
    // the most recent session in the workspace instead of leaving the client
    // stuck on a "runtime stopped or unavailable" error.
    if (response.status === 404 && !currentRoute.sessionId?.startsWith("tools-")) {
      try {
        const list = await hostFetch(`/v2/sessions?workspaceId=${currentRoute.workspaceId}`)
          .then((sessionsResponse) => (sessionsResponse.ok ? sessionsResponse.json() : null))
          .catch(() => null);
        const latest = list?.sessions?.[0];
        if (latest?.id && latest.id !== currentRoute.sessionId) {
          return requestBootstrapTarget({
            name: "session",
            workspaceId: currentRoute.workspaceId,
            sessionId: latest.id,
          });
        }
      } catch {
        // Fall through to the generic error below.
      }
    }
    const error = new Error(
      response.status === 503
        ? "ZiCode Studio Desktop is offline. Open it on your computer and retry."
        : "This ZiCode Studio Desktop runtime is stopped or unavailable",
    );
    error.status = response.status;
    if (response.status === 503) error.code = "desktop_offline";
    throw error;
  }
  return response.json();
}

async function hydrateSnapshot() {
  const expectedSessionId = target.sessionId;
  const snapshot = await runtime.snapshot(expectedSessionId);
  if (target.sessionId !== expectedSessionId) return; // stale: session switched while snapshot was in-flight
  await hydrateFromSnapshot(snapshot);
  configGatewayTargetReady = target.runtimeMode !== "tools";
  if (configGatewayTargetReady) signalConfigGatewayReady();
  void refreshMemoryCache();
}

async function loadCommands() {
  if (target.runtimeMode === "tools") {
    commandCatalog = buildCommandCatalog({});
    return;
  }
  const result = await runtime.request({ type: "get_commands" }, target);
  commandCatalog = buildCommandCatalog({
    builtIns: [
      { name: "new", action: "new_session", icon: "+", description: t("Start a new conversation") },
      { name: "settings", action: "open_settings", icon: "⚙", description: t("Open Settings") },
      { name: "help", action: "show_help", icon: "?", description: t("Show composer shortcuts") },
      { name: "files", action: "open_files", icon: "📁", description: t("Open file browser") },
      {
        name: "memory",
        action: "extract_memory",
        icon: "🧠",
        description: t("Extract memory from this conversation"),
      },
      {
        name: "mode",
        action: "cycle_work_mode",
        icon: "🔄",
        description: t("Cycle work mode (Ask / Craft / Plan)"),
      },
    ],
    nativeCommands: result.response?.data?.commands ?? [],
  });
}

function setupSessionSidebar() {
  const container = document.getElementById("session-list");
  if (!container) return;
  const selectSession = createSessionSelectionHandler({
    switchSession,
    openSessionInProject,
    onError: showError,
  });
  sidebar = new SessionSidebar(container, {
    data,
    runtime,
    control,
    getTarget: () => target,
    onSelect: (session) => {
      updateSuperAgentActiveState(session);
      selectSession(session);
    },
    onSessionsLoaded: subscribeToLiveSessions,
    notify: notifications.notify,
  });

  setupSessionSearchDialog({
    triggerInput: document.getElementById("session-search-input"),
    triggerClear: document.getElementById("session-search-clear"),
    overlay: document.getElementById("session-search-overlay"),
    dialog: document.getElementById("session-search-dialog"),
    input: document.getElementById("session-search-dialog-input"),
    list: document.getElementById("session-search-results"),
    data,
    getWorkspaceId: () => target.workspaceId,
    getSessions: () => sidebar.sessions,
    onSelect: (session, { query } = {}) => {
      activeSearchQuery = query || "";
      updateSuperAgentActiveState(session);
      selectSession(session);
      if (session?.id === target.sessionId && !revealHistoryForSearchIfNeeded()) {
        applyActiveSearchHighlight();
      }
    },
    onQueryChange: (query) => {
      activeSearchQuery = query || "";
      if (!revealHistoryForSearchIfNeeded()) {
        applyActiveSearchHighlight({ scrollToFirst: false });
      }
    },
    onError: showError,
  });
}

async function switchSession(sessionId, { updateHistory = true, waitForDraft = false } = {}) {
  if (!sessionId || sessionId === target.sessionId) return;
  const generation = ++navigationGeneration;

  // Keep the current messages visible while the new session loads. The
  // history render below replaces them atomically once the new data is ready.
  setStatus("Loading\u2026");

  // Phase 1: fire bootstrap (spawns Pi if needed) and fast disk message read
  // in parallel. The disk read returns messages without waiting for Pi to start.
  const workspaceId = target.workspaceId;
  const [nextTarget, diskResult] = await Promise.all([
    loadBootstrapTarget({ name: "session", workspaceId, sessionId }),
    data.readSessionMessages(workspaceId, sessionId).catch(() => null),
  ]);
  if (generation !== navigationGeneration) return;

  await adoptTarget(nextTarget, { updateRoute: false, waitForDraft });
  if (generation !== navigationGeneration) return;
  if (updateHistory) {
    // Keep the current query string (the plugin shell's `?app=` deep link)
    // when rewriting the session route, so switching/upgrading the session
    // does not drop the active application from the URL.
    const nextPath = `${appRoutePath({
      name: "session",
      workspaceId: target.workspaceId,
      sessionId: target.sessionId,
    })}${globalThis.location?.search || ""}`;
    history.pushState(
      {
        ...(history.state && typeof history.state === "object" ? history.state : {}),
        [PLUGIN_HISTORY_STATE_KEY]: pluginShell?.getActivePluginId() || "core.chat",
      },
      "",
      nextPath,
    );
  }
  // Authoritative re-check: whatever the caller passed to
  // updateSuperAgentActiveState() before invoking switchSession() may be
  // stale or skipped entirely (new sessions, sa-view-session routing, etc).
  // Recompute from the now-adopted target so a leftover `super-agent-active`
  // class can never survive a navigation and silently disable the header's
  // drag region (-webkit-app-region: drag) for the rest of the session.
  const adoptedSession =
    sidebar?.sessions?.find((session) => session.id === target.sessionId) ?? null;
  updateSuperAgentActiveState(adoptedSession);

  // Phase 2: render history from disk immediately — user sees messages right
  // away without waiting for the Pi process to warm up.
  const diskMessages = diskResult?.messages ?? [];
  renderHistory(diskMessages);
  convNav.rebuild();
  setStatus("Connected");

  // Phase 3: get the authoritative snapshot from Pi (Pi may still be starting).
  // When it arrives, re-render with the live state (model, thinking level,
  // lifecycle) and the authoritative message tree (handles branched sessions).
  try {
    const snapshot = await runtime.snapshot(target.sessionId);
    if (generation !== navigationGeneration) return;
    await hydrateFromSnapshot(snapshot);
  } catch (error) {
    if (generation !== navigationGeneration) return;
    // Pi snapshot failed but disk messages are already showing — degrade
    // gracefully rather than surfacing an error over a readable history.
    console.warn("[switchSession] Pi snapshot failed, showing disk history:", error);
    setStatus("Connected");
    // Still flush any queued extension prompts even when snapshot fails.
    await extensionUi.flushForegroundQueue();
  }
}

async function openSessionInProject(session) {
  const invoke = globalThis.__TAURI__?.core?.invoke;
  if (!invoke) {
    // LAN/mobile: no Tauri window mechanism — resolve the target project's
    // workspace id over HTTP and navigate the current tab to its session
    // route so the page re-bootstraps against that workspace.
    await openSessionInProjectViaHost(session, hostFetch);
    return;
  }
  await invoke("open_session_in_project", {
    projectPath: session.projectPath,
    sessionId: session.id,
  });
}

function subscribeToLiveSessions(sessions) {
  for (const session of sessions ?? []) {
    const liveTarget = session?.target;
    if (liveTarget?.workspaceId && liveTarget?.sessionId && liveTarget?.instanceId) {
      adapter.subscribeTarget(liveTarget);
    }
  }
  updateSuperAgentActiveState((sessions ?? []).find((session) => session.id === target.sessionId));
  // A freshly created Agent Inbox session is not in the list yet, so the
  // id-based active-state check above cannot flag it. Resolve the workspace
  // path from any listed session in the current workspace and specialize the
  // empty welcome when it belongs to the Agent Inbox workspace.
  const workspaceSession = (sessions ?? []).find(
    (session) => session.workspaceId === target.workspaceId && session.projectPath,
  );
  if (
    workspaceSession?.projectPath &&
    currentHistoryMessages.length === 0 &&
    isSuperAgentProjectPath(workspaceSession.projectPath)
  ) {
    messageRenderer.renderWelcome({ workspacePath: workspaceSession.projectPath });
  }
  // LAN/mobile clients have no Tauri list_workspaces; once the session list
  // arrives the workspace label can resolve the current workspace path.
  workspaceBar?.refreshWorkspaceLabel?.().catch?.(() => {});
  handleSuperAgentStartupSessions(sessions).catch(showError);
}

function updateSuperAgentActiveState(session = null) {
  const active = isSuperAgentSessionSummary(session);
  document.body.classList.toggle("super-agent-active", active);
  document.getElementById("super-agent-chat-header")?.classList.toggle("hidden", !active);
  if (active && localStorage.getItem("sa-runtime-collapsed") === "0") {
    document.querySelector("super-agent-runtime")?.classList.remove("collapsed");
  }
  // A freshly adopted Agent Inbox session may render the generic welcome
  // before the session list arrives. Re-render the empty state with the
  // project path so newcomers see the inbox-specific onboarding.
  if (active && currentHistoryMessages.length === 0) {
    messageRenderer.renderWelcome({ workspacePath: session?.projectPath });
  }
}

function isSuperAgentSessionSummary(session) {
  return session?.kind === "super-agent" || isSuperAgentProjectPath(session?.projectPath);
}

function insertTaskPrompt(task) {
  if (!task) return;
  const draft = input.value.trim();
  input.value = `${buildTaskComposerPrompt(task)}${draft ? `\n${draft}` : ""}`;
  mobileDrafts?.sync();
  input.focus();
}

document.addEventListener("sa-prompt-task", (event) => insertTaskPrompt(event.detail));
document.addEventListener("sa-view-session", (event) => {
  const task = event.detail;
  const childSessionId = task?.dispatch?.childSessionId;
  if (!childSessionId) return;
  // Dispatched tasks run inside their target project's own window/port, so a
  // plain in-window switchSession() can't reach them. Route to the owning
  // project's session (opens/focuses that project window) when we know the
  // target project; fall back to an in-window switch for same-project tasks.
  const projectPath = task?.dispatch?.targetProject || task?.targetProject;
  if (projectPath) {
    openSessionInProject({ id: childSessionId, projectPath }).catch(showError);
  } else {
    // Leaving the Agent Inbox session in-window: close its task panel so it
    // doesn't stay pinned over the session we're navigating to.
    updateSuperAgentActiveState(null);
    switchSession(childSessionId).catch(showError);
  }
});

document.addEventListener("sa-dispatch", (event) => {
  const task = event.detail;
  const sourceTarget = event.sourceTarget ?? (target ? { ...target } : null);
  if (!task || !sourceTarget) return;
  const sourceCall = (operation, params) =>
    config.call(operation, params, { target: sourceTarget });
  dispatchSuperAgentTaskNative({
    task,
    resolveWorkspace: (projectPath) => resolveWorkspaceViaHost(projectPath, hostFetch),
    spawnSession: (workspaceId) =>
      spawnSessionViaHost(workspaceId, getSelectedSceneId(), hostFetch),
    sendPrompt: (dispatchTarget, message) =>
      runtime.request({ type: "prompt", message }, dispatchTarget, {
        idempotencyKey: randomId(),
      }),
    resolveBoundTarget: async (dispatchTarget) => {
      const snapshot = await runtime.snapshot(dispatchTarget.sessionId);
      return snapshot.target;
    },
    updateTask: (taskId, updater) => updateSuperAgentTask(sourceCall, taskId, updater),
    registerDispatchTarget: (dispatchTarget, taskId) => {
      dispatchedInstances.set(dispatchTarget.instanceId, taskId);
      dispatchedTargets.set(dispatchTarget.instanceId, dispatchTarget);
      dispatchedSourceTargets.set(dispatchTarget.instanceId, sourceTarget);
      persistDispatchOwnership(dispatchedInstances, dispatchedTargets, dispatchedSourceTargets);
      adapter.subscribeTarget?.(dispatchTarget);
    },
    onDispatchError: (task, error) => {
      const raw = error instanceof Error ? error.message : String(error || "");
      const message = friendlyTaskDispatchError(raw);
      notifications.notify({
        title: t("Task failed"),
        message: `${task.title || t("Untitled task")}：${message}`,
        type: "error",
        action: {
          label: t("Open tasks"),
          run: () => window.dispatchEvent(new CustomEvent("zicode:open-tasks")),
        },
      });
      pluginShell?.setActivityBadge("com.zicode.tasks", {
        count: 1,
        tone: "danger",
      });
    },
  })
    .then((result) => {
      const boundTarget = result?.target;
      if (!boundTarget?.instanceId || !dispatchedTargets.has(boundTarget.instanceId)) return;
      dispatchedTargets.set(boundTarget.instanceId, boundTarget);
      persistDispatchOwnership(dispatchedInstances, dispatchedTargets, dispatchedSourceTargets);
      adapter.subscribeTarget?.(boundTarget);
    })
    .catch(showError);
});

// Re-run a finished automation task from the task center: queue a fresh run
// of the owning workflow (creates a new task instead of resurrecting the old
// one).
document.addEventListener("sa-rerun-workflow", async (event) => {
  const workflowId = event.detail?.workflowId;
  if (!workflowId) return;
  try {
    const workflows = await automationApp.refresh();
    const workflow = workflows.find((item) => item.id === workflowId);
    if (!workflow) {
      notifications.notify({
        title: t("Could not run automation"),
        type: "error",
      });
      return;
    }
    await automationApp.runWorkflow(workflow, "manual");
  } catch (error) {
    showError(error);
  }
});

// Answer a `needs_input` / `blocked` task from the Runtime panel: send the
// reply as a prompt to the already-running child session, then return the
// task to "running" instead of re-dispatching it.
document.addEventListener("sa-answer-task", async (event) => {
  const { task, answer } = event.detail ?? {};
  if (!task?.id || typeof answer !== "string" || !answer.trim()) return;
  const dispatch = task.dispatch || {};
  const sourceTarget =
    dispatchedSourceTargets.get(dispatch.childInstanceId) ?? (target ? { ...target } : null);
  const childTarget =
    dispatch.childWorkspaceId && dispatch.childInstanceId && dispatch.childSessionId
      ? {
          workspaceId: dispatch.childWorkspaceId,
          instanceId: dispatch.childInstanceId,
          sessionId: dispatch.childSessionId,
        }
      : null;
  if (!childTarget) {
    notifications.notify({
      title: t("Task cannot be answered"),
      message: t("The task is not attached to a running session yet."),
      type: "warning",
    });
    return;
  }
  try {
    if (!sourceTarget) throw new Error("No task workspace is available for this answer");
    await runtime.request({ type: "prompt", message: answer.trim() }, childTarget, {
      idempotencyKey: randomId(),
    });
    await updateSuperAgentTask(
      (operation, params) => config.call(operation, params, { target: sourceTarget }),
      task.id,
      (current) => markTaskAnswered(current),
    ).catch((error) => console.warn("[SuperAgent] failed to mark task answered:", error));
    notifications.notify({
      title: t("Answer sent to the project agent."),
      message: task.title || t("Untitled task"),
      type: "success",
    });
  } catch (error) {
    notifications.notify({
      title: t("Could not send the answer"),
      message: error instanceof Error ? error.message : String(error),
      type: "error",
    });
  }
});

async function handleSuperAgentStartupSessions(sessions) {
  if (target.runtimeMode === "tools" || route.sessionId.startsWith("tools-")) return;
  if ((await desktopEntryMode) !== "regular") return;
  const action = selectSuperAgentStartupAction({
    alreadyLaunched: wasSuperAgentLaunched(),
    enabled: isSuperAgentEnabled(),
    sessions,
    currentSessionId: target.sessionId,
  });
  if (action.type === "ensure") {
    await ensureSuperAgentStartupSession();
    return;
  }
  if (action.type === "launch") {
    await openSuperAgentSessionOnce(action.session);
  }
}

function taskCallForDispatchedInstance(instanceId) {
  const sourceTarget = dispatchedSourceTargets.get(instanceId) ?? (target ? { ...target } : null);
  if (!sourceTarget) throw new Error("No task workspace is available for this dispatched run");
  return (operation, params) => config.call(operation, params, { target: sourceTarget });
}

async function ensureSuperAgentStartupSession({ reloadAfterEnsure = true } = {}) {
  if (target.runtimeMode === "tools" || route.sessionId.startsWith("tools-")) return;
  if ((await desktopEntryMode) !== "regular") return;
  const invoke = globalThis.__TAURI__?.core?.invoke;
  if (!invoke || !isSuperAgentEnabled()) return;
  if (!superAgentEnsureInFlight) {
    superAgentEnsureInFlight = invoke("ensure_agent_inbox_session").finally(() => {
      superAgentEnsureInFlight = null;
    });
  }
  await superAgentEnsureInFlight;
  if (reloadAfterEnsure) await sidebar?.load({ quiet: true });
}

async function openSuperAgentSessionOnce(session) {
  const invoke = globalThis.__TAURI__?.core?.invoke;
  if (!invoke || !session) return;
  markSuperAgentLaunched();
  try {
    await invoke("open_session_in_project", {
      projectPath: session.projectPath,
      sessionId: session.id,
    });
  } catch (error) {
    console.warn("[SuperAgent] Failed to auto-launch Agent Inbox:", error);
  }
}

async function handleBackgroundRuntimeEvent(frame) {
  const sessionId = frame.target?.sessionId;
  switch (frame.event?.type) {
    case "agent_start":
      sidebar?.setStreaming(sessionId, true);
      sidebar?.markUnread(sessionId);
      if (pluginShell?.getActivePluginId() !== "core.chat") {
        pluginShell?.setActivityBadge("core.chat", { count: 1, tone: "warning" });
      }
      dispatchedProcessedEndSequences.delete(frame.target?.instanceId);
      break;
    case "agent_settled":
    case "agent_end":
      sidebar?.setStreaming(sessionId, false);
      sidebar?.markUnread(sessionId);
      if (pluginShell?.getActivePluginId() !== "core.chat") {
        pluginShell?.setActivityBadge("core.chat", { count: 1, tone: "success" });
      }
      if (shouldCompleteDispatchedRun(frame.event?.type, frame.event?.willRetry)) {
        await completeDispatchedTask(frame.target?.instanceId, null, frame.sequence);
      }
      break;
    case "message_end":
      if (frame.event.message?.role === "assistant") {
        sidebar?.markUnread(sessionId);
        // Capture the final assistant text as the task summary before any
        // fallible usage bookkeeping: a transient config-call failure must
        // not silently drop the result summary.
        const instanceId = frame.target?.instanceId;
        if (instanceId && dispatchedInstances.has(instanceId)) {
          const blocks = Array.isArray(frame.event.message?.content)
            ? frame.event.message.content
            : [];
          const text = blocks
            .filter((block) => block?.type === "text" && typeof block.text === "string")
            .map((block) => block.text)
            .join("\n")
            .trim();
          if (text) dispatchedSummaries.set(instanceId, text);
          const rawError = frame.event.message?.errorMessage;
          if (rawError) dispatchedErrors.set(instanceId, String(rawError));
        }
        await recordDispatchedTaskUsage(frame).catch((error) =>
          console.warn("[SuperAgent] failed to record dispatched task usage:", error),
        );
      }
      break;
    case "session_bound":
      await bindDispatchedChildSession(frame.target?.instanceId, frame.event?.sessionId);
      break;
  }
}

// Map a child-run error to text the user can act on. Model-gateway failures
// (e.g. the machine just woke up and the network was still coming back) are
// transient and recoverable, so the fail reason tells the user to retry
// instead of showing a raw "502 model_gateway_unreachable".
function friendlyDispatchedRunError(raw) {
  const text = String(raw || "");
  return /model[_ ]gateway[_ ]unreachable|502/i.test(text)
    ? t("The model service was unreachable and the run produced no output. Please retry.")
    : text;
}

// Mark the owning task completed when a dispatched child runtime finishes.
// If the in-memory dispatch map was lost, look for the child instance in the
// current task file. Cross-workspace recovery needs a Host task repository.
async function completeDispatchedTask(instanceId, completionMessage, sequence) {
  if (!instanceId) return;
  if (dispatchedProcessedEndSequences.has(instanceId)) return;
  const taskCall = taskCallForDispatchedInstance(instanceId);
  // Claim the end/settled event synchronously: agent_end is immediately
  // followed by agent_settled, and both handlers run concurrently. Without
  // this, the trailing settled can re-mark the task (or complete it with a
  // stale summary) while the first handler is still awaiting its task write.
  dispatchedProcessedEndSequences.set(instanceId, Number(sequence) || 0);
  const mappedTaskId = dispatchedInstances.get(instanceId);
  const summary = dispatchedSummaries.get(instanceId) || null;
  const runError = dispatchedErrors.get(instanceId) || null;
  const taskId =
    mappedTaskId ||
    (await findDispatchedTaskByInstanceId(() => taskCall("read_super_agent_tasks"), instanceId));
  if (!taskId) {
    dispatchedProcessedEndSequences.delete(instanceId);
    return;
  }
  const failedWithoutOutput = !completionMessage && !summary && runError;
  const completionText =
    completionMessage || summary || t("Project agent ended. Review the child session for details.");
  let marked = false;
  let taskTitle = "";
  let taskTargetProject = "";
  let finalStatus = null;
  let finalFailReason = null;
  let staleOwner = false;
  const updated = await updateSuperAgentTask(taskCall, taskId, (task) => {
    marked = false;
    if (
      task.dispatch?.childInstanceId !== instanceId ||
      (task.status !== "running" && task.status !== "pending")
    ) {
      staleOwner = true;
      return null;
    }
    marked = true;
    taskTitle = task.title || t("Untitled task");
    taskTargetProject = task.targetProject || task.dispatch?.targetProject || "";
    // A dispatched run that finishes by asking the user a question should
    // wait for an answer instead of being marked done: the reply box in the
    // task center / Runtime panel then targets the still-alive child session.
    const next = looksLikeQuestion(completionText)
      ? markTaskNeedsInput(task, { question: completionText })
      : markTaskFinished(
          task,
          failedWithoutOutput
            ? { status: "failed", failReason: friendlyDispatchedRunError(runError) }
            : { summary: completionText },
        );
    // A task waiting for input stays tracked: the user's answer triggers a
    // new run whose message/end events still need the dispatch mapping (for
    // summary capture and the final completion). Only terminal states drop
    // the mapping.
    finalStatus = next.status;
    finalFailReason = next.failReason || next.result?.failReason || null;
    return next;
  }).catch((error) => {
    // Roll back the claim so a later event can retry the completion.
    dispatchedProcessedEndSequences.delete(instanceId);
    console.warn("[SuperAgent] failed to mark dispatched task done:", error);
    return null;
  });
  if (!updated) {
    if (staleOwner) {
      dispatchedInstances.delete(instanceId);
      dispatchedTargets.delete(instanceId);
      dispatchedSourceTargets.delete(instanceId);
      dispatchedSummaries.delete(instanceId);
      dispatchedErrors.delete(instanceId);
      persistDispatchOwnership(dispatchedInstances, dispatchedTargets, dispatchedSourceTargets);
    } else {
      dispatchedProcessedEndSequences.delete(instanceId);
    }
    return;
  }
  if (!marked) return;
  dispatchedSummaries.delete(instanceId);
  dispatchedErrors.delete(instanceId);
  if (finalStatus !== "needs_input" && finalStatus !== "blocked") {
    dispatchedInstances.delete(instanceId);
    dispatchedTargets.delete(instanceId);
    dispatchedSourceTargets.delete(instanceId);
    persistDispatchOwnership(dispatchedInstances, dispatchedTargets, dispatchedSourceTargets);
  }
  const notificationMessage =
    completionText.length > 160 ? `${completionText.slice(0, 160)}…` : completionText;
  const failed = finalStatus === "failed";
  const needsInput = finalStatus === "needs_input";
  const notificationTitle = needsInput
    ? t("Task needs input")
    : failed
      ? t("Task failed")
      : t("Task completed");
  const failedDetail = failed && finalFailReason ? ` ${finalFailReason}` : "";
  // Land in the target project's most recent session so generated output is
  // one click away; fall back to the task center when the project has no
  // session yet.
  const normalize = (value) =>
    String(value || "")
      .replace(/^\\\\\?\\/, "")
      .replace(/^\\\?\\/, "")
      .replace(/[\\/]+/g, "/")
      .replace(/\/+$/, "");
  const normalizedTarget = normalize(taskTargetProject);
  const targetSession =
    taskTargetProject &&
    (sidebar?.sessions ?? [])
      .filter(
        (session) => session.projectPath && normalize(session.projectPath) === normalizedTarget,
      )
      .sort(
        (left, right) => (Number(right.modifiedAtMs) || 0) - (Number(left.modifiedAtMs) || 0),
      )[0];
  notifications.notify({
    title: notificationTitle,
    message: `${taskTitle}：${notificationMessage}${failedDetail}`,
    type: failed ? "error" : "success",
    action: {
      label: targetSession ? t("Open workspace") : t("Open tasks"),
      run: () => {
        if (!targetSession) {
          window.dispatchEvent(new CustomEvent("zicode:open-tasks"));
          return;
        }
        void openSessionInProject({
          id: targetSession.id,
          projectPath: targetSession.projectPath,
          workspaceId: targetSession.workspaceId,
        }).catch(showError);
      },
    },
  });
  notifyDesktop(notificationTitle, `${taskTitle}：${notificationMessage}${failedDetail}`);
  pluginShell?.setActivityBadge("com.zicode.tasks", {
    count: 1,
    tone: failed ? "danger" : "success",
  });
}

// Best-effort desktop notification for background work: surfaces even
// when the window is minimized or hidden. No-op outside the Tauri shell.
function notifyDesktop(title, message) {
  try {
    const invoke = globalThis.__TAURI__?.core?.invoke;
    if (typeof invoke !== "function") return;
    void invoke("send_desktop_notification", {
      title: String(title ?? "").slice(0, 120),
      body: String(message ?? "").slice(0, 240),
    }).catch(() => {});
  } catch {
    // Never let a notification failure affect task processing.
  }
}

// When a dispatched child runtime binds its persisted session id, upgrade the
// owning Agent Inbox task so "View Session ->" navigates to the real session.
async function bindDispatchedChildSession(instanceId, boundSessionId) {
  if (!instanceId || !boundSessionId) return;
  const taskCall = taskCallForDispatchedInstance(instanceId);
  const taskId =
    dispatchedInstances.get(instanceId) ||
    (await findDispatchedTaskByInstanceId(() => taskCall("read_super_agent_tasks"), instanceId));
  if (!taskId) return;
  await updateSuperAgentTask(taskCall, taskId, (task) =>
    task.dispatch?.childInstanceId === instanceId
      ? markTaskChildSessionBound(task, { childSessionId: boundSessionId })
      : null,
  ).catch((error) => console.warn("[SuperAgent] failed to bind child session:", error));
  // The host forwards runtime events only to subscriptions whose target
  // matches the event target exactly. The child runtime upgrades its
  // temporary session id to the persisted one on `session_bound`, so the
  // original temporary-session subscription would miss every later event
  // (agent_end / agent_settled) and the task would stay "running" forever.
  // Re-subscribe with the bound id to keep receiving completion events.
  const dispatchTarget = dispatchedTargets.get(instanceId);
  if (dispatchTarget?.workspaceId && dispatchTarget?.instanceId) {
    const boundTarget = { ...dispatchTarget, sessionId: boundSessionId };
    dispatchedTargets.set(instanceId, boundTarget);
    persistDispatchOwnership(dispatchedInstances, dispatchedTargets, dispatchedSourceTargets);
    adapter.subscribeTarget?.(boundTarget);
  }
}

async function recordDispatchedTaskUsage(frame) {
  const instanceId = frame.target?.instanceId;
  const taskId = dispatchedInstances.get(instanceId);
  const delta = Number(frame.event?.message?.usage?.cost?.total);
  if (!taskId || !Number.isFinite(delta) || delta <= 0) return;
  let exceeded = false;
  let budget = null;
  await updateSuperAgentTask(taskCallForDispatchedInstance(instanceId), taskId, (task) => {
    if (task.dispatch?.childInstanceId !== instanceId) return null;
    const totalCost = Number(task.totalCost || 0) + delta;
    budget = Number(task.budget);
    const next = { ...task, totalCost };
    if (Number.isFinite(budget) && budget > 0 && totalCost >= budget) {
      exceeded = true;
      return markTaskFinished(next, {
        status: "failed",
        failReason: t("Task budget reached; the child run was stopped."),
      });
    }
    return next;
  });
  if (!exceeded) return;
  await runtime.request({ type: "abort" }, frame.target).catch(() => {});
  await extensionUi.cancelSession(frame.target).catch(() => {});
  notifications.notify({
    title: t("Task budget reached"),
    message: `$${Number(budget).toFixed(2)}`,
    type: "warning",
    action: {
      label: t("Open tasks"),
      run: () => window.dispatchEvent(new CustomEvent("zicode:open-tasks")),
    },
  });
  pluginShell?.setActivityBadge("com.zicode.tasks", { count: 1, tone: "warning" });
}

// Switch to Chat and prefill the composer with a prompt built from another
// app (Notes selection, Clipboard Inbox item, …). Activating a plugin view
// can rebuild the composer DOM, so re-resolve the input after the switch
// instead of writing into a stale node.
function prefillComposer(prompt) {
  const apply = () => {
    const target = document.getElementById("message-input");
    if (!target) return false;
    target.value = `${prompt}${target.value.trim() ? `\n${target.value.trim()}` : ""}`;
    mobileDrafts?.sync();
    target.focus();
    return true;
  };
  if (apply()) return;
  void Promise.resolve(pluginShell?.activate("core.chat")).then(() => {
    let attempts = 0;
    const tryFill = () => {
      if (apply()) return;
      attempts += 1;
      if (attempts < 40) setTimeout(tryFill, 50);
    };
    setTimeout(tryFill, 0);
  });
}

function setupFileBrowser() {
  const sidebar = document.getElementById("file-sidebar");
  const fileList = document.getElementById("file-list");
  const pathEl = document.getElementById("file-sidebar-path");
  if (!sidebar || !fileList || !pathEl) return;

  // On the mobile shell the right file panel is an off-canvas drawer toggled
  // from the activity bar; start it collapsed so it never covers the chat.
  if (
    window.matchMedia?.("(max-width: 768px), (max-height: 520px) and (pointer: coarse)")?.matches
  ) {
    sidebar.classList.add("collapsed");
  }

  const upBtn = document.getElementById("file-sidebar-up");
  if (upBtn) upBtn.disabled = true; // disabled until we've navigated into a subdir

  async function openNativePath(relativePath) {
    try {
      await control.openWorkspaceEntry(target.workspaceId, relativePath);
    } catch (error) {
      showError(error);
    }
  }

  const browser = new NativeFileBrowser(fileList, pathEl, data, target.workspaceId, {
    onPathChange(path) {
      // Enable the up button only when we're inside a subdirectory.
      if (upBtn) upBtn.disabled = path === "";
    },
    onOpenFile: (relativePath) => openNativePath(relativePath),
  });
  fileBrowserInstance = browser;

  document.getElementById("file-sidebar-finder")?.addEventListener("click", async () => {
    await openNativePath(browser.currentPath ?? "");
  });
  document.getElementById("file-sidebar-refresh")?.addEventListener("click", () => {
    browser.load(browser.currentPath ?? "").catch(showError);
  });

  // The desktop toggle lives in the header-right; mobile hides that region,
  // so a second toggle button in the header-left keeps files reachable on
  // phones (both share the same open/close behavior).
  for (const toggle of document.querySelectorAll("#file-sidebar-toggle, [data-file-toggle]")) {
    toggle.addEventListener("click", () => {
      const isCollapsed = sidebar.classList.toggle("collapsed");
      if (!isCollapsed && browser.currentPath === null) browser.load().catch(showError);
    });
  }
  document.getElementById("file-sidebar-close")?.addEventListener("click", () => {
    sidebar.classList.add("collapsed");
  });
  upBtn?.addEventListener("click", () => {
    const parent = browser.getParentPath();
    if (parent !== null) browser.load(parent).catch(showError);
  });

  // ─────────────────────────────────────────────────────────────────────
  // Result panel views: Files / Artifacts / Changes. The Files view keeps
  // the original browser; Artifacts lists the session's produced files via
  // the artifact gateway; Changes collects files written by tools in this
  // conversation and lets you jump back to them in the file browser.
  // ─────────────────────────────────────────────────────────────────────
  const fileListEl = fileList;
  const pathElEl = pathEl;
  const artifactsPane = document.getElementById("file-sidebar-artifacts");
  const changesPane = document.getElementById("file-sidebar-changes");
  const tabButtons = Array.from(document.querySelectorAll("[data-result-view]"));
  const changes = new Map();
  let resultView = "files";

  function paneEmpty(message) {
    const wrapper = document.createElement("div");
    wrapper.className = "file-sidebar-empty";
    wrapper.textContent = message;
    return wrapper;
  }

  function renderFilesView() {
    fileListEl.hidden = false;
    pathElEl.hidden = false;
    artifactsPane.hidden = true;
    changesPane.hidden = true;
    for (const element of document.querySelectorAll("[data-files-only]")) {
      element.hidden = false;
    }
    if (browser.currentPath === null) browser.load().catch(showError);
  }

  async function renderArtifactsView() {
    fileListEl.hidden = true;
    pathElEl.hidden = true;
    artifactsPane.hidden = false;
    changesPane.hidden = true;
    for (const element of document.querySelectorAll("[data-files-only]")) {
      element.hidden = true;
    }
    artifactsPane.textContent = "";
    artifactsPane.append(paneEmpty(t("Loading…")));
    try {
      const result = await artifactGateway.list(target.sceneId, target.workspaceId, {});
      const items = Array.isArray(result?.snapshot?.artifacts) ? result.snapshot.artifacts : [];
      artifactsPane.textContent = "";
      if (items.length === 0) {
        artifactsPane.append(paneEmpty(t("No artifacts yet")));
        return;
      }
      for (const item of items.slice(0, 200)) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "file-sidebar-item";
        row.title = item.title || item.handle || item.id;
        const titleEl = document.createElement("span");
        titleEl.className = "file-sidebar-item-title";
        titleEl.textContent = item.title || item.handle || item.id;
        const metaEl = document.createElement("span");
        metaEl.className = "file-sidebar-item-meta";
        const kind = String(item.kind || t("Files"));
        const created = item.createdAt
          ? new Intl.DateTimeFormat(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }).format(new Date(item.createdAt))
          : "";
        metaEl.textContent = [kind, created].filter(Boolean).join(" · ");
        row.append(titleEl, metaEl);
        row.addEventListener("click", () => {
          window.dispatchEvent(
            new CustomEvent("zicode:open-artifact", {
              detail: { artifactId: item.id },
            }),
          );
        });
        artifactsPane.append(row);
      }
    } catch (error) {
      artifactsPane.textContent = "";
      artifactsPane.append(paneEmpty(error instanceof Error ? error.message : t("Failed to load")));
    }
  }

  function renderChangesView() {
    fileListEl.hidden = true;
    pathElEl.hidden = true;
    artifactsPane.hidden = true;
    changesPane.hidden = false;
    for (const element of document.querySelectorAll("[data-files-only]")) {
      element.hidden = true;
    }
    changesPane.textContent = "";
    if (changes.size === 0) {
      changesPane.append(paneEmpty(t("No files changed in this session yet")));
      return;
    }
    const rows = [...changes.values()].reverse();
    for (const change of rows) {
      const wrap = document.createElement("div");
      wrap.className = "file-sidebar-change";
      const head = document.createElement("div");
      head.className = "file-sidebar-change-head";
      const row = document.createElement("button");
      row.type = "button";
      row.className = "file-sidebar-item file-sidebar-change-row";
      row.setAttribute("aria-expanded", "false");
      const fileName = String(change.path).split("/").filter(Boolean).pop() || change.path;
      const titleEl = document.createElement("span");
      titleEl.className = "file-sidebar-item-title";
      titleEl.textContent = fileName;
      const badge = document.createElement("span");
      badge.className = "file-sidebar-change-badge";
      badge.textContent = changeKindLabel(change.kind);
      const metaEl = document.createElement("span");
      metaEl.className = "file-sidebar-item-meta";
      metaEl.textContent = change.path;
      const titleLine = document.createElement("span");
      titleLine.className = "file-sidebar-change-titleline";
      titleLine.append(titleEl, badge);
      row.append(titleLine, metaEl);
      row.addEventListener("click", () => {
        const open = wrap.classList.toggle("is-open");
        row.setAttribute("aria-expanded", String(open));
        const diffEl = wrap.querySelector(".file-sidebar-change-diff");
        if (open && diffEl && !diffEl.dataset.rendered) {
          diffEl.dataset.rendered = "true";
          renderChangeDiff(diffEl, change);
        }
      });
      const locate = document.createElement("button");
      locate.type = "button";
      locate.className = "file-sidebar-change-locate";
      locate.title = t("Locate file");
      locate.setAttribute("aria-label", t("Locate file"));
      locate.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>';
      locate.addEventListener("click", () => {
        setResultView("files");
        const parts = String(change.path).split("/").filter(Boolean);
        parts.pop();
        const dir = parts.join("/");
        browser
          .load(dir)
          .then(() => browser.setHighlight(change.path))
          .catch(showError);
      });
      const openFile = document.createElement("button");
      openFile.type = "button";
      openFile.className = "file-sidebar-change-locate";
      openFile.title = t("Open file");
      openFile.setAttribute("aria-label", t("Open file"));
      openFile.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
      openFile.addEventListener("click", () => {
        openNativePath(change.path);
      });
      const actions = document.createElement("div");
      actions.className = "file-sidebar-change-actions";
      actions.append(openFile, locate);
      if (change.before && String(change.before).trim()) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "file-sidebar-change-restore";
        restore.title = t("Restore original content");
        restore.setAttribute("aria-label", t("Restore original content"));
        restore.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
        restore.addEventListener("click", () => {
          window.dispatchEvent(
            new CustomEvent("zicode:restore-file", {
              detail: { path: change.path, content: change.before },
            }),
          );
        });
        actions.append(restore);
      }
      head.append(row, actions);
      const diff = document.createElement("div");
      diff.className = "file-sidebar-change-diff";
      diff.hidden = true;
      wrap.append(head, diff);
      changesPane.append(wrap);
    }
  }

  function renderChangeDiff(container, change) {
    container.hidden = false;
    if (!change.hasDiff) {
      const note = document.createElement("div");
      note.className = "file-sidebar-change-note";
      note.textContent = t("File changed by {tool}").replace(
        "{tool}",
        String(change.toolName || t("a tool")),
      );
      container.append(note);
      return;
    }
    for (const line of diffLines(change.before || "", change.after || "")) {
      const lineEl = document.createElement("div");
      lineEl.className = `diff-line diff-${line.kind}`;
      lineEl.textContent = line.text;
      container.append(lineEl);
    }
  }

  function changeKindLabel(kind) {
    switch (kind) {
      case "edit":
        return t("File modified");
      case "append":
        return t("File appended");
      case "write":
        return t("File created");
      default:
        return t("File changed");
    }
  }

  function setResultView(view) {
    resultView = view;
    for (const button of tabButtons) {
      const active = button.dataset.resultView === view;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    }
    if (view === "files") renderFilesView();
    else if (view === "artifacts") void renderArtifactsView();
    else renderChangesView();
  }

  for (const button of tabButtons) {
    button.addEventListener("click", () => setResultView(button.dataset.resultView));
  }

  fileResultViews = {
    recordTool(event) {
      const toolName = String(event?.toolName || "");
      if (!isFileWritingTool(toolName)) return;
      const args = event?.args || event?.arguments || {};
      const filePath = toolFilePath(args);
      if (!filePath) return;
      const info = toolChangeInfo(toolName, args);
      const existing = changes.get(filePath);
      changes.set(filePath, {
        path: filePath,
        toolName,
        at: new Date().toISOString(),
        kind: info.kind,
        before: existing?.before || info.before || "",
        after: info.after || existing?.after || "",
        hasDiff: info.hasDiff || Boolean(existing?.hasDiff),
      });
      if (resultView === "changes") renderChangesView();
    },
    openChanges() {
      setResultView("changes");
    },
  };
}

async function sendComposerInput({ altKey, retried = false } = {}) {
  const value = input.value;
  await imageAttachments.whenIdle();
  const images = imageAttachments.getImages();
  if (!value.trim() && images.length === 0) return;
  if (remoteAuth.clientType === "remote" && !mobileSendLater?.isConnected()) {
    const queued = await mobileSendLater?.queueCurrent();
    if (queued?.status !== "queued") {
      throw new Error(
        t("Could not save this draft for reconnect. Keep this page open and try again."),
      );
    }
    input.focus();
    return;
  }
  const intent = resolveComposerInput(value, commandCatalog, {
    working: store.lifecycle === "working",
    altKey,
    images,
  });
  if (intent.kind === "rejected") throw new Error(intent.reason);
  if (intent.kind === "builtin") {
    runBuiltin(intent.action);
    return;
  }
  const mode = document.getElementById("composer-mode")?.value;
  const modePrompt = WORK_MODE_PROMPTS[mode];
  if (modePrompt && intent.command?.message) {
    intent.command.message = `${modePrompt}\n\n${intent.command.message}`;
  }
  const projectInstructions = readProjectWorkspaceProfile({ target }).instructions?.trim();
  if (projectInstructions && intent.command?.message) {
    intent.command.message = `${t("Project instructions")}:\n${projectInstructions}\n\n${intent.command.message}`;
  }
  if (memoryCache.enabled && memoryCache.entries.length > 0 && intent.command?.message) {
    const memoryText = memoryCache.entries.map((entry) => `- ${entry.text}`).join("\n");
    intent.command.message = `${t("Relevant memory")}:\n${memoryText}\n\n${intent.command.message}`;
  }
  await enforceProjectBudget(value);
  lastRetryableRequest = { value, images: [...images], altKey: Boolean(altKey) };
  input.value = "";
  input.scrollTop = 0;
  imageAttachments.clear();
  try {
    await runtime.request(intent.command, target, { idempotencyKey: randomId() });
    await mobileDrafts?.clearAfterSubmit();
    mobileSendLater?.sent();
  } catch (error) {
    const staleInstance =
      !retried &&
      (error?.code === "unknown_instance" ||
        String(error?.message || error).includes("UnknownInstance"));
    if (staleInstance) {
      try {
        // The bound runtime instance died (e.g. the host restarted while this
        // client was connected). Re-resolve the session's live instance and
        // retry the send once instead of failing with UnknownInstance.
        const nextTarget = await loadBootstrapTarget({
          name: "session",
          workspaceId: target.workspaceId,
          sessionId: target.sessionId,
        });
        await adoptTarget(nextTarget, { updateRoute: false });
        await runtime.request(intent.command, target, { idempotencyKey: randomId() });
        await mobileDrafts?.clearAfterSubmit();
        mobileSendLater?.sent();
        return;
      } catch {
        // Fall through to the normal error path below.
      }
    }
    input.value = value;
    imageAttachments.setImages(images);
    mobileDrafts?.sync();
    throw error;
  }
}

async function enforceProjectBudget(prompt) {
  let profile;
  try {
    profile = await projectWorkspaceApp.getProfile();
  } catch {
    profile = readProjectWorkspaceProfile({ target });
  }
  const budget = Number(profile.budget);
  if (!Number.isFinite(budget) || budget <= 0) return;
  const model = availableModels.find((candidate) => candidate.id === currentModelId);
  const estimated = estimateRequestCost(model, {
    inputTokens: Math.ceil(String(prompt || "").length / 4),
    outputTokens: 2000,
  });
  const projected = sessionTotalCost + (estimated ?? 0);
  if (sessionTotalCost >= budget || projected > budget) {
    const error = new Error(
      `${t("Session budget reached")} ($${budget.toFixed(2)}). ${t("Increase the project budget or start a new session.")}`,
    );
    error.code = "session_budget_exceeded";
    throw error;
  }
}

function runBuiltin(action) {
  if (action === "open_settings") settingsPanel?.openSettings("general");
  else if (action === "new_session") document.getElementById("new-session-btn")?.click();
  else if (action === "show_help") {
    void helpCenter?.open();
  } else if (action === "open_files") {
    // The Files panel belongs to the Chat surface; switch back and reveal it.
    pluginShell?.activate("core.chat");
    document.getElementById("file-sidebar")?.classList.remove("collapsed");
  } else if (action === "extract_memory") {
    void extractMemoryFromConversation();
  } else if (action === "cycle_work_mode") {
    const order = ["ask", "craft", "plan"];
    const current = document.getElementById("composer-mode")?.value || "craft";
    const next = order[(order.indexOf(current) + 1) % order.length];
    try {
      globalThis.localStorage?.setItem("picot-work-mode", next);
    } catch {
      // Persisting the preference is best-effort.
    }
    window.dispatchEvent(new CustomEvent("zicode:work-mode-changed"));
    const labels = { ask: t("Ask"), craft: t("Craft"), plan: t("Plan") };
    notifications.notify({
      title: t("Work mode changed"),
      message: labels[next],
      type: "info",
    });
  }
}

async function extractMemoryFromConversation() {
  if (pendingMemoryExtract) return;
  try {
    const skillResponse = await fetch("/skills/memory-extract/SKILL.md", {
      cache: "no-store",
    });
    if (!skillResponse.ok) {
      throw new Error(t("The memory-extract skill could not be loaded"));
    }
    const skillText = await skillResponse.text();
    const transcript = buildConversationTranscript(currentHistoryMessages);
    if (!transcript.trim()) {
      throw new Error(t("There is no conversation to extract memory from"));
    }
    const prompt = [
      t("Extract memory from this conversation"),
      t("Use the memory-extract skill below and output only the JSON array."),
      "",
      `===== SKILL =====\n${skillText}`,
      `===== CONVERSATION =====\n${transcript}`,
    ].join("\n\n");
    pendingMemoryExtract = true;
    await runtime.request({ type: "prompt", message: prompt }, target, {
      idempotencyKey: randomId(),
    });
  } catch (error) {
    pendingMemoryExtract = false;
    showError(error);
  }
}

async function handleRuntimeEvent(event) {
  switch (event.type) {
    case "agent_start":
      setStatus("Working…");
      sidebar?.setStreaming(target.sessionId, true);
      break;
    case "agent_settled":
      setStatus("Connected");
      sidebar?.setStreaming(target.sessionId, false);
      break;
    case "message_start":
      if (event.message?.role === "user") {
        messageRenderer.renderUserMessage(event.message);
        upsertActiveSessionFromUserMessage(event.message);
        appendLiveMessage(event.message);
      } else if (event.message?.role === "assistant") {
        streamingElement = messageRenderer.renderAssistantMessage(event.message, true);
        convNav.notifyStreamingStart();
      }
      break;
    case "message_update":
      if (!streamingElement) {
        streamingElement = messageRenderer.renderAssistantMessage(event.message, true);
      } else {
        messageRenderer.updateStreamingMessage(streamingElement, event.message?.content ?? []);
      }
      break;
    case "message_end":
      if (event.message?.role === "assistant") {
        if (streamingElement) {
          messageRenderer.updateStreamingMessage(streamingElement, event.message.content ?? []);
          messageRenderer.finalizeStreamingMessage(streamingElement, event.message.usage ?? null);
        }
        if (event.message.stopReason === "error" || event.message.errorMessage) {
          messageRenderer.renderAssistantError(event.message);
        }
        contextUsage.setUsage(event.message.usage ?? null, currentModelContextWindow);
        setSessionCost(sessionTotalCost + (event.message.usage?.cost?.total ?? 0));
        appendLiveMessage(event.message);
        streamingElement = null;
        convNav.notifyNewMessage();
        if (pendingOrganizeNote) {
          const pending = pendingOrganizeNote;
          pendingOrganizeNote = null;
          const answer = fullMessageText(event.message?.content ?? []);
          if (answer.trim()) {
            try {
              await notesApp?.captureChatExchange({
                question: pending.question,
                answer,
                sessionId: target.sessionId,
              });
              pluginShell?.activate("com.zicode.notes");
            } catch (error) {
              showError(error);
            }
          }
        }
        if (pendingMemoryExtract) {
          pendingMemoryExtract = false;
          const answer = fullMessageText(event.message?.content ?? []);
          try {
            const entries = parseMemoryExtractAnswer(answer);
            if (entries.length === 0) {
              notifications.notify({
                title: t("No memory worth saving"),
                message: t("Nothing stable was found in this conversation."),
                type: "info",
              });
              break;
            }
            const read = await config.call("read_memory");
            const current = read?.data ?? { enabled: true, entries: [] };
            const merged = mergeMemoryEntries(current.entries ?? [], entries);
            const write = await config.call("write_memory", {
              enabled: current.enabled !== false,
              entries: merged,
            });
            if (!write?.ok) throw new Error(write?.error || t("Could not save memory"));
            await refreshMemoryCache();
            window.dispatchEvent(new CustomEvent("zicode:memory-changed"));
            notifications.notify({
              title: t("Memory updated"),
              message: t("Added {count} memory entries").replace(
                "{count}",
                String(merged.length - (current.entries ?? []).length),
              ),
              type: "success",
            });
          } catch (error) {
            showError(error);
          }
        }
      }
      break;
    case "tool_execution_start":
      toolRenderer.createToolCard({ ...event, status: "pending" });
      fileResultViews?.recordTool(event);
      {
        const workMode = document.getElementById("composer-mode")?.value;
        if (isFileWritingTool(event.toolName) && (workMode === "ask" || workMode === "plan")) {
          notifications.notify({
            title:
              workMode === "ask"
                ? t("Ask mode detected a file write")
                : t("Plan mode detected a file write"),
            message:
              workMode === "ask"
                ? t(
                    "The agent is about to modify files even though Ask mode should only answer. Stop it or switch to Craft.",
                  )
                : t(
                    "The agent is about to modify files before you confirmed the plan. Stop it, review the plan, then switch to Craft.",
                  ),
            type: "warning",
          });
        }
      }
      break;
    case "tool_execution_update":
      toolRenderer.updateToolCard({
        ...event,
        status: "streaming",
        output: textFromResult(event.partialResult),
      });
      break;
    case "tool_execution_end":
      toolRenderer.finalizeToolCard(event.toolCallId, event.result, event.isError);
      if (event.toolName === "todo" && !event.isError)
        todoMirrorPanel.applyToolResult(event.result);
      break;
    case "extension_ui_request":
      await extensionUi.handle(target, event);
      break;
    case "extension_error":
      showError(new Error(event.error || "Extension failed"));
      break;
    case "session_bound":
      await adoptTarget({ ...target, sessionId: event.sessionId });
      upsertActiveSessionFromUserMessage();
      await hydrateSnapshot();
      sidebar?.load({ quiet: true }).catch(showError);
      break;
  }
}

function upsertActiveSessionFromUserMessage(message = null) {
  const firstMessage = message
    ? textFromMessageContent(message.content)
    : pendingBoundSessionFirstMessage;
  if (target?.sessionId?.startsWith("temporary-")) {
    pendingBoundSessionFirstMessage = firstMessage;
    return;
  }
  if (!target?.sessionId) return;
  sidebar?.upsertSession({
    id: target.sessionId,
    firstMessage,
    timestamp: new Date().toISOString(),
    modifiedAtMs: Date.now(),
    isCurrentWorkspace: true,
  });
  pendingBoundSessionFirstMessage = null;
}

async function adoptTarget(nextTarget, { updateRoute = true, waitForDraft = false } = {}) {
  const previousTarget = target;
  const sessionChanged = nextTarget.sessionId !== previousTarget.sessionId;
  const targetChanged =
    sessionChanged ||
    nextTarget.workspaceId !== previousTarget.workspaceId ||
    nextTarget.instanceId !== previousTarget.instanceId ||
    nextTarget.sceneId !== previousTarget.sceneId;
  if (!targetChanged) return;
  configGatewayTargetReady = false;
  if (updateRoute && sessionChanged) {
    replaceTemporarySessionRoute(
      history,
      previousTarget.workspaceId,
      previousTarget.sessionId,
      nextTarget.sessionId,
    );
  }
  target = nextTarget;
  if (
    sessionChanged &&
    previousTarget.workspaceId === nextTarget.workspaceId &&
    previousTarget.instanceId === nextTarget.instanceId
  ) {
    let updatedSource = false;
    for (const [instanceId, source] of dispatchedSourceTargets) {
      if (
        source.workspaceId === previousTarget.workspaceId &&
        source.instanceId === previousTarget.instanceId &&
        source.sessionId === previousTarget.sessionId
      ) {
        dispatchedSourceTargets.set(instanceId, { ...source, sessionId: nextTarget.sessionId });
        updatedSource = true;
      }
    }
    if (updatedSource)
      persistDispatchOwnership(dispatchedInstances, dispatchedTargets, dispatchedSourceTargets);
  }
  // Apply the persisted auto-compaction preference to the freshly adopted
  // session runtime (the toggle also sends it live on change).
  try {
    if (
      target.runtimeMode !== "tools" &&
      localStorage.getItem("picot-settings-auto-compact") === "true"
    ) {
      void runtime
        .request({ type: "set_auto_compaction", enabled: true }, target, {
          idempotencyKey: randomId(),
        })
        .catch(showError);
    }
  } catch {
    // Preference application is best-effort; storage may be unavailable.
  }
  const migrateTemporaryDraft =
    sessionChanged &&
    previousTarget.workspaceId === nextTarget.workspaceId &&
    previousTarget.sessionId?.startsWith("temporary-");
  if (sessionChanged && !migrateTemporaryDraft) imageAttachments?.clear();
  const draftReady = mobileDrafts
    ?.setTarget(target, { preserveInput: migrateTemporaryDraft })
    .then(() => mobileSendLater?.setTarget())
    .catch(() => {});
  settingsPanel?.setTarget(target);
  sceneIndicator?.setTarget(target);
  financeWorkbench?.setTarget(target);
  pluginShell?.setTarget(target);
  chatPluginResultActions.clear();
  if (nextTarget.workspaceId !== previousTarget.workspaceId || !currentProjectInfo) {
    void refreshCurrentProjectInfo();
  }
  store = createSessionStore(target);
  composer?.setQueue(store.queue);
  todoMirrorPanel.clear();
  streamingElement = null;
  adapter.subscribeTarget(target);
  sidebar?.setActive(target.sessionId);
  await extensionUi.setForegroundSession(target.sessionId, { flush: false });
  if (waitForDraft) await draftReady;
}

function projectNameFromPath(path, fallback) {
  const trimmed = String(path ?? "").trim();
  if (!trimmed) return fallback;
  return trimmed.split(/[\\/]/).filter(Boolean).at(-1) || fallback;
}

async function refreshCurrentProjectInfo() {
  const workspaceId = target.workspaceId;
  if (!workspaceId) {
    currentProjectInfo = null;
    notesApp?.setProject?.(null);
    pluginShell?.refreshSidebar?.();
    return;
  }
  let path = "";
  try {
    const info = await data.workspaceInfo(workspaceId);
    path = info?.info?.path ?? "";
  } catch (error) {
    console.warn("[Native] Failed to resolve project info:", error);
  }
  currentProjectInfo = {
    id: workspaceId,
    path,
    name: projectNameFromPath(path, workspaceId),
  };
  notesApp?.setProject?.(currentProjectInfo);
  pluginShell?.refreshSidebar?.();
}

function historyBatchSize() {
  const constrained =
    remoteAuth.clientType === "remote" || window.matchMedia?.(MOBILE_SHELL_QUERY)?.matches;
  return constrained ? 60 : 120;
}

function revealEarlierHistory() {
  if (!historyWindow?.revealPrevious()) return;
  const previousScrollHeight = messagesElement.scrollHeight;
  const previousScrollTop = messagesElement.scrollTop;
  const anchor = messagesElement.querySelector(".message.user[data-entry-id]");
  const anchorId = anchor?.dataset.entryId;
  const anchorTop = anchor?.getBoundingClientRect().top;
  historyRevealCompleted = historyWindow.hiddenCount === 0;
  renderHistory(currentHistoryMessages, { preserveScroll: true });

  requestAnimationFrame(() => {
    const restoredAnchor = anchorId && messagesElement.querySelector(
      `.message.user[data-entry-id="${CSS.escape(anchorId)}"]`,
    );
    const top = restoredAnchor
      ? messagesElement.scrollTop + restoredAnchor.getBoundingClientRect().top - anchorTop
      : previousScrollTop + Math.max(0, messagesElement.scrollHeight - previousScrollHeight);
    messagesElement.scrollTo({ top, behavior: "instant" });
    const focusTarget = messagesElement.querySelector(
      ".history-window-load, .history-window-loaded",
    );
    focusTarget?.focus({ preventScroll: true });
  });
}

function revealHistoryForSearchIfNeeded() {
  if (!activeSearchQuery.trim() || !historyWindow?.hiddenCount) return false;
  historyWindow.revealAll();
  historyRevealCompleted = false;
  renderHistory(currentHistoryMessages, { preserveScroll: true });
  return true;
}

function isInternalConfigPrompt(message) {
  if (!message || typeof message !== "object") return false;
  if (message.role !== "user") return false;
  const blocks = Array.isArray(message.content) ? message.content : [];
  const text = blocks
    .filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text)
    .join("");
  return text.startsWith("/picot-config ");
}

function renderHistory(messages, { preserveScroll = false } = {}) {
  const source = (Array.isArray(messages) ? messages : []).filter(
    (message) => !isInternalConfigPrompt(message),
  );
  const windowTargetKey = `${target.workspaceId}\u0000${target.sessionId}`;
  const resetWindow = historyWindowTargetKey !== windowTargetKey;
  if (!historyWindow || resetWindow) {
    historyWindow = createHistoryWindow({ batchSize: historyBatchSize() });
    historyWindowTargetKey = windowTargetKey;
    historyRevealCompleted = false;
  }
  currentHistoryMessages = source;
  historyWindow.setMessages(source, { reset: resetWindow });
  if (activeSearchQuery.trim()) historyWindow.revealAll();

  messageRenderer.clear();
  toolRenderer.clear();
  if (source.length === 0) {
    const workspacePath =
      sidebar?.sessions?.find(
        (session) => session.workspaceId === target.workspaceId && session.projectPath,
      )?.projectPath ?? null;
    messageRenderer.renderWelcome({ workspacePath });
    sceneIndicator?.render();
    applyActiveSearchHighlight({ scrollToFirst: false });
    return;
  }

  if (historyWindow.hiddenCount > 0) {
    messageRenderer.appendHistoryWindowNotice(historyWindow.hiddenCount);
  } else if (historyRevealCompleted) {
    messageRenderer.appendHistoryLoadedStatus();
  }

  // Pre-index tool results by toolCallId for O(1) lookup
  const toolResults = new Map();
  for (const message of source) {
    if (message.role === "toolResult") {
      toolResults.set(message.toolCallId, message);
    }
  }

  for (const message of historyWindow.visibleMessages) {
    if (message.role === "user") messageRenderer.renderUserMessage(message, true);
    if (message.role === "assistant") {
      messageRenderer.renderAssistantMessage(message, false, true);
      // Render tool-call cards embedded in this assistant message
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block.type === "toolCall") {
            toolRenderer.createHistoryCard({
              toolCallId: block.id,
              toolName: block.name,
              args: block.arguments ?? {},
            });
            const result = toolResults.get(block.id);
            if (result) {
              toolRenderer.addHistoryResult(block.id, result, result.isError);
            }
          }
        }
      }
      if (message.stopReason === "error" || message.errorMessage) {
        messageRenderer.renderAssistantError(message);
      }
    }
  }
  const highlighted = applyActiveSearchHighlight();
  if (highlighted === 0 && !preserveScroll) messageRenderer.forceScrollToBottom();
}

function applyActiveSearchHighlight({ scrollToFirst = true } = {}) {
  const query = activeSearchQuery.trim();
  if (!query) {
    messageRenderer.clearSearchHighlights();
    return 0;
  }
  return messageRenderer.highlightSearchQuery(query, { scrollToFirst });
}

function textFromResult(result) {
  return (result?.content ?? [])
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

function textFromMessageContent(content) {
  const text =
    typeof content === "string"
      ? content
      : Array.isArray(content)
        ? content
            .filter((block) => block?.type === "text")
            .map((block) => block.text ?? "")
            .join("\n")
        : "";
  const trimmed = text.trim();
  return trimmed ? trimmed.slice(0, 120) : null;
}

function fullMessageText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((block) => block?.type === "text")
      .map((block) => block.text ?? "")
      .join("\n");
  }
  return "";
}

function buildConversationTranscript(messages) {
  const lines = [];
  for (const message of [...(messages ?? [])].slice(-60)) {
    const text = fullMessageText(message?.content ?? "").trim();
    if (!text) continue;
    const role =
      message.role === "user" ? "User" : message.role === "assistant" ? "Assistant" : null;
    if (!role) continue;
    lines.push(`${role}: ${text.slice(0, 3000)}`);
  }
  return lines.join("\n\n");
}

// Keep the live conversation in sync with the history list used by
// organize-to-note. renderHistory() seeds currentHistoryMessages from the
// snapshot, but messages that arrive after load are only rendered through the
// feed; without this the transcript would miss every live exchange.
function appendLiveMessage(message) {
  if (!message?.role) return;
  const id = message.id ?? message.entryId ?? message.entry_id ?? null;
  if (
    id &&
    currentHistoryMessages.some(
      (candidate) => (candidate.id ?? candidate.entryId ?? candidate.entry_id) === id,
    )
  ) {
    return;
  }
  currentHistoryMessages.push(message);
}

function setStatus(text) {
  statusText.textContent = text;
  const isWorking = text === "Working…";
  // Keep Stop visible while an extension question is open/queued for this
  // session even if a stale status frame briefly reports "Connected" (e.g.
  // right after a session switch) — otherwise the only way to unblock a
  // wedged tool call becomes unreachable.
  const showAbort = isWorking || extensionUi.hasPending(target.sessionId);
  statusIndicator?.classList.toggle("streaming", isWorking);
  composerCard?.classList.toggle("streaming", isWorking);
  abortButton?.classList.toggle("hidden", !showAbort);
  sendButton?.classList.toggle("hidden", showAbort);
  statusIndicator?.classList.toggle("disconnected", text === "Disconnected");
  statusIndicator?.classList.toggle("connected", !isWorking && text !== "Disconnected");
}

function abortCurrentRun() {
  runtime.request({ type: "abort" }, target).catch(showError);
  // A tool call blocked on ctx.ui.select/confirm/input/editor won't be
  // unblocked by "abort" alone — pi is waiting on an extension_ui_response
  // that only the UI can send. Without this, an unanswered/cancelled prompt
  // leaves the run wedged forever with Stop appearing to do nothing.
  extensionUi.cancelForeground();
}

function showError(error) {
  // Keep the status reflecting the actual connection state; the adapter's
  // connection listener owns "Connected"/"Disconnected". Showing an error
  // must not pretend the WebSocket went down.
  const message = isRuntimeProcessClosedError(error)
    ? t("Pi runtime is disconnected. Try again or start a new session.")
    : t(error?.message || String(error));
  messageRenderer.renderError(message);
}

function isRuntimeProcessClosedError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return /ProcessClosed|process\s+(is\s+)?closed/i.test(message);
}

function markRuntimeDisconnected() {
  setStatus("Disconnected");
  if (!runtimeDisconnectNotified) {
    runtimeDisconnectNotified = true;
    notifications.notify({
      title: t("Runtime disconnected"),
      message: t("Start a new session to reconnect"),
      type: "warning",
      action: {
        label: t("New session"),
        run: () => document.getElementById("new-session-btn")?.click(),
      },
    });
  }
}

messagesElement.addEventListener("openmodelsettings", () => {
  settingsPanel?.openSettings("configuration");
});

messagesElement.addEventListener("openinboxsettings", () => {
  settingsPanel?.openSettings("chat");
});

messagesElement.addEventListener("retrylastrequest", () => {
  if (!lastRetryableRequest || store.lifecycle === "working") {
    notifications.notify({
      type: "warning",
      title: t("Request cannot be retried yet"),
      message: store.lifecycle === "working" ? t("Wait for the current task to finish.") : "",
    });
    return;
  }
  input.value = lastRetryableRequest.value;
  imageAttachments.setImages(lastRetryableRequest.images);
  sendComposerInput({ altKey: lastRetryableRequest.altKey }).catch(showError);
});

// ── Composer model dropdown & thinking button (functions & event wiring) ────────

function updateComposerModel(model) {
  currentModelId = model?.id ?? null;
  currentModelContextWindow =
    Number(model?.contextWindow) || findModelContextWindow(currentModelId);
  contextUsage.setContextWindowSize(currentModelContextWindow);
  if (modelDropdownLabel) {
    modelDropdownLabel.textContent = formatModelName(model) || "model";
  }
}

function updateComposerThinking(level) {
  currentThinkingLevel = level ?? "off";
  if (thinkingBtn) {
    const translatedLevel = t(currentThinkingLevel);
    thinkingBtn.textContent = `${t("Think")} ${translatedLevel}`;
    thinkingBtn.className = `thinking-tag${currentThinkingLevel === "off" ? " off" : ""}`;
    thinkingBtn.title = `${t(
      "Thinking effort controls reasoning depth. Click to cycle.",
    )} (Ctrl+T)`;
    thinkingBtn.setAttribute(
      "aria-label",
      t("Thinking effort: {level}. Click to cycle reasoning depth.").replace(
        "{level}",
        translatedLevel,
      ),
    );
  }
  // Sync settings panel radio group
  settingsPanel?.thinkingControl?.updateUI(level);
}

window.addEventListener("zicode:locale-changed", () => {
  updateComposerThinking(currentThinkingLevel);
  sidebar?.render?.();
});

function loadAvailableModels() {
  if (target.runtimeMode === "tools") return Promise.resolve();
  if (modelLoadPromise) return modelLoadPromise;
  modelsLoading = true;
  modelLoadError = "";
  if (!modelDropdownMenu?.classList.contains("hidden")) modelDropdownFeed.render();
  modelLoadPromise = (async () => {
    try {
      const result = await runtime.request({ type: "get_available_models" }, target);
      const runtimeModels = result?.response?.data?.models ?? [];
      availableModels = await applyConfiguredModelVisibility(runtimeModels);
      if (!currentModelContextWindow) {
        currentModelContextWindow = findModelContextWindow(currentModelId);
        contextUsage.setContextWindowSize(currentModelContextWindow);
      }
    } catch (error) {
      modelLoadError = error?.message || t("Models could not be loaded");
      console.warn("[Native] Failed to load available models:", error);
    } finally {
      modelsLoading = false;
      modelLoadPromise = null;
      if (!modelDropdownMenu?.classList.contains("hidden")) {
        modelDropdownFeed.render();
        requestAnimationFrame(() => modelDropdownFeed.focusSearch());
      }
    }
  })();
  return modelLoadPromise;
}

async function applyConfiguredModelVisibility(models) {
  try {
    const catalog = await config.call("list_model_catalog");
    if (!catalog?.ok) throw new Error(catalog?.error || "Failed to load model catalog");
    const visibleKeys = new Set();
    for (const provider of catalog.data?.providers ?? []) {
      for (const model of provider.models ?? []) {
        if (model.available && model.visible !== false) {
          visibleKeys.add(`${model.provider || provider.provider}/${model.id}`);
        }
      }
    }
    return models.filter((model) => visibleKeys.has(`${model.provider}/${model.id}`));
  } catch (error) {
    console.warn("[Native] Failed to load configured model visibility:", error);
    return models;
  }
}

function findModelContextWindow(modelId) {
  if (!modelId) return 0;
  const model = availableModels.find((candidate) => candidate.id === modelId);
  return Number(model?.contextWindow) || 0;
}

function formatModelName(model) {
  const raw = typeof model === "string" ? model : model?.name || model?.id || "";
  return raw.replace(/^claude-/, "").replace(/-\d{8}$/, "");
}

function openModelDropdown() {
  if (!modelDropdownMenu) return;
  modelDropdownFeed.render();
  modelDropdownMenu.classList.remove("hidden");
  modelDropdown?.classList.add("open");
  modelDropdownBtn?.setAttribute("aria-expanded", "true");
  requestAnimationFrame(() => modelDropdownMenu.querySelector(".model-dropdown-search")?.focus());
}

function closeModelDropdown() {
  modelDropdownMenu?.classList.add("hidden");
  modelDropdown?.classList.remove("open");
  modelDropdownBtn?.setAttribute("aria-expanded", "false");
}

if (modelDropdownBtn) {
  modelDropdownBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const isOpen = !modelDropdownMenu?.classList.contains("hidden");
    if (isOpen) {
      closeModelDropdown();
    } else {
      if (availableModels.length === 0) loadAvailableModels();
      openModelDropdown();
    }
  });
}

document.addEventListener("click", (event) => {
  if (!event.target.closest("#model-dropdown")) closeModelDropdown();
});

// WebView2 blocks target="_blank" navigations (there is no new-window
// handler), so links rendered in markdown (messages, note sources, web
// clips) and attachment links would do nothing on desktop. Route them
// through the host's open_external command into the system browser.
document.addEventListener("click", (event) => {
  if (event.defaultPrevented) return;
  const anchor = event.target?.closest("a[href]");
  if (anchor?.target !== "_blank") return;
  const href = anchor.getAttribute("href") || "";
  if (!href || href.startsWith("#") || href.startsWith("javascript:")) return;
  event.preventDefault();
  const url = /^https?:\/\//i.test(href) ? href : new URL(href, location.origin).href;
  control.openExternal(url).catch(() => {
    globalThis.open(url, "_blank", "noopener,noreferrer");
  });
});

if (thinkingBtn) {
  thinkingBtn.addEventListener("click", async () => {
    const idx = THINKING_LEVELS.indexOf(currentThinkingLevel);
    const nextLevel = THINKING_LEVELS[(idx + 1) % THINKING_LEVELS.length];
    try {
      await runtime.request({ type: "set_thinking_level", level: nextLevel }, target, {
        idempotencyKey: randomId(),
      });
      updateComposerThinking(nextLevel);
    } catch (error) {
      showError(error);
    }
  });
}

window.__picotNative = {
  runtime,
  data,
  adapter,
  get fileResultViews() {
    return fileResultViews;
  },
  get target() {
    return target;
  },
};
