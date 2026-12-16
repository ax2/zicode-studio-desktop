import { loadQuickToolFavorites } from "./quick-tool-favorites.js";
import { createToolLauncher, launcherInvalidations } from "./tool-launcher.js";
import { toolDirectoryDisplay } from "../plugins/tool-directory-display.js";

const labelBytes = new TextEncoder();
function shortcutTitle({ id, title: displayTitle, sourceLabel, sourceId }) {
  // Keep menu labels single-line and compatible with the native control-character check.
  const title = displayTitle.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ").trim() || id;
  const source = [sourceLabel, sourceId].filter(Boolean).join(" · ");
  const suffix = source.length > 180 ? ` · ${source.slice(0, 94)}… ${id.slice(-64)}` : source ? ` · ${source}` : "";
  if (labelBytes.encode(title + suffix).length <= 256) return title + suffix;
  // Keep the source complete when shortening a long translated title.
  const bytesAvailable = 256 - labelBytes.encode(`…${suffix}`).length;
  let shortTitle = "", bytesUsed = 0;
  for (const character of title) {
    bytesUsed += labelBytes.encode(character).length;
    if (bytesUsed > bytesAvailable) break;
    shortTitle += character;
  }
  return `${shortTitle}…${suffix}`;
}

// Projection of Host-owned favorites. Opening never executes a tool or reads a file.
export function setupQuickTools({ api, accessStore, getTarget, openTool, manage, invoke, applications = () => [], onError = () => {}, onOpenError = onError }) {
  let snapshot = { items: [], error: false, loading: true };
  let tools = [], sequence = 0, opening = 0, generation = 0, disposed = false;
  let nativeRevision = 0, nativeWrites = Promise.resolve();
  const scope = () => { const target = getTarget(); return { sceneId: target.sceneId, workspaceId: target.workspaceId }; };
  const key = owner => JSON.stringify(owner);
  let ownerKey = key(scope());
  const current = owner => !disposed && key(owner) === key(scope());
  const publish = () => window.dispatchEvent(new CustomEvent("zicode:quick-tools-changed", { detail: snapshot }));
  const projectNative = items => {
    const revision = ++nativeRevision;
    nativeWrites = nativeWrites.then(async () => {
      if (disposed || revision !== nativeRevision || !invoke) return;
      const shortcuts = items.map(item => ({ id: item.id, title: shortcutTitle(item) }));
      try { await invoke("set_desktop_tool_shortcuts", { shortcuts }); }
      catch (error) { if (!disposed) onError(error); }
    });
    return nativeWrites;
  };
  async function unavailable(error) {
    sequence++; opening++;
    snapshot = { items: [], error: true, loading: false }; tools = []; publish();
    onError(error);
    await projectNative([]);
  }
  async function refresh() {
    if (disposed || !api || !accessStore) return;
    const request = ++sequence, owner = scope();
    if (ownerKey !== key(owner)) {
      ownerKey = key(owner); opening++;
      tools = []; snapshot = { items: [], error: false, loading: true }; publish();
      void projectNative([]);
    }
    try {
      const page = await loadQuickToolFavorites(api, owner, () => request === sequence && current(owner));
      if (!page || request !== sequence || !current(owner)) return;
      tools = page.items;
      const items = tools.map(tool => {
        const { title, sourceLabel, sourceId } = toolDirectoryDisplay(tool);
        return { id: tool.accessId, title, ...(sourceLabel ? { sourceLabel } : {}), ...(sourceId ? { sourceId } : {}) };
      });
      snapshot = { items, error: false, loading: false };
      publish();
      await projectNative(snapshot.items);
    } catch (error) {
      if (request !== sequence || !current(owner)) return;
      await unavailable(error);
    }
  }
  async function openFavorite(id) {
    if (disposed || typeof id !== "string" || !tools.some(tool => tool.accessId === id)) return false;
    const request = ++opening, owner = scope();
    const isCurrent = () => request === opening && current(owner);
    let page;
    try {
      page = await loadQuickToolFavorites(api, owner, isCurrent, id);
    } catch (error) {
      if (isCurrent()) await unavailable(error);
      return false;
    }
    if (!page || !isCurrent()) return false;
    const tool = page.items.find(tool => tool.accessId === id && tool.enabled);
    if (!tool) {
      await refresh();
      return false;
    }
    // A destination can fail its own validation even with a readable favorites directory.
    try {
      const opened = await openTool(tool, page.revision, owner);
      return isCurrent() && opened !== false;
    } catch (error) {
      if (isCurrent()) throw error;
      return false;
    }
  }
  const open = event => { void openFavorite(event.detail).catch(onOpenError); };
  const openManaged = () => { Promise.resolve().then(() => !disposed && manage()).catch(error => { if (!disposed) onError(error); }); };
  const refreshRequested = event => {
    if (launcherInvalidations.includes(event.type)) { generation++; opening++; }
    void refresh();
  };
  const events = [...launcherInvalidations, "zicode:locale-changed", "zicode:quick-tools-retry"];
  const launcher = createToolLauncher({ api, accessStore, applications, scope, current, openTool, generation: () => generation });
  for (const name of events) window.addEventListener(name, refreshRequested);
  window.addEventListener("focus", refreshRequested);
  window.addEventListener("zicode:quick-tools-request", publish);
  window.addEventListener("zicode:open-quick-tool", open);
  window.addEventListener("zicode:manage-quick-tools", openManaged);
  void refresh();
  return { refresh, launcher: { ...launcher, openFavorite }, destroy() {
    disposed = true; sequence++; opening++; nativeRevision++;
    for (const name of events) window.removeEventListener(name, refreshRequested);
    window.removeEventListener("focus", refreshRequested);
    window.removeEventListener("zicode:quick-tools-request", publish);
    window.removeEventListener("zicode:open-quick-tool", open);
    window.removeEventListener("zicode:manage-quick-tools", openManaged);
  } };
}
