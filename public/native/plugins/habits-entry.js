import { resourceViewTarget } from "./plugin-view-resource.js";

export const HABITS_APP_ID = "com.zicode.habits";
export const HABITS_PACKAGE_ID = "com.zicode.habits.studio-package";
const HABITS_VIEW_ID = "habits.main";

function matchesSelection(selection, scope) {
  return selection?.kind === "package" &&
    selection.pluginId === HABITS_PACKAGE_ID &&
    selection.viewId === HABITS_VIEW_ID &&
    selection.sceneId === scope.sceneId &&
    selection.workspaceId === scope.workspaceId &&
    typeof selection.revision === "string" &&
    /^[a-f0-9]{64}$/.test(selection.revision);
}

export function createHabitsEntry({ builtin, getTarget, getPackage, gateway, viewHost }) {
  let active = null;

  function candidate() {
    if (!gateway?.habitsImplementation || !viewHost?.renderContent) return null;
    const plugin = getPackage();
    return plugin?.id === HABITS_PACKAGE_ID && plugin.enabled &&
      ["developer", "signed"].includes(plugin.origin) &&
      plugin.permissions?.["storage.plugin"] === true &&
      plugin.views?.some(view =>
        view.id === HABITS_VIEW_ID && view.location === "main" && view.entry === "views/main.html")
      ? plugin : null;
  }

  function candidateKey(plugin) {
    return plugin && JSON.stringify([plugin.origin, plugin.version, plugin.activationReview]);
  }

  function disposePackage(entry) {
    if (!entry?.packageStarted) return;
    entry.packageStarted = false;
    viewHost.deactivate(HABITS_PACKAGE_ID);
  }

  function leave() {
    const previous = active;
    active = null;
    disposePackage(previous);
  }

  function renderBuiltin(entry) {
    disposePackage(entry);
    entry.container.replaceChildren();
    builtin.renderContent(entry.container);
  }

  function render(container, { force = false } = {}) {
    const target = getTarget();
    const targetKey = resourceViewTarget(target);
    const plugin = candidate();
    const key = candidateKey(plugin);
    if (!force && active?.container === container && active.targetKey === targetKey &&
      active.key === key) return;
    leave();
    const entry = { container, targetKey, key, packageStarted: false };
    active = entry;
    renderBuiltin(entry);
    if (!plugin || !target?.sceneId || !target?.workspaceId) return;
    const scope = { sceneId: target.sceneId, workspaceId: target.workspaceId };
    const isCurrent = () => active === entry && container.isConnected &&
      resourceViewTarget(getTarget()) === targetKey && candidateKey(candidate()) === key;
    const fallback = () => {
      if (isCurrent() && entry.packageStarted) renderBuiltin(entry);
    };

    void (async () => {
      try {
        const selection = await gateway.habitsImplementation(scope);
        if (!isCurrent() || !matchesSelection(selection, scope)) return;
        const verify = async () => {
          if (!isCurrent() || !entry.packageStarted) return false;
          try {
            const proof = await gateway.habitsImplementation(scope, selection.revision);
            if (!isCurrent() || !entry.packageStarted) return false;
            if (matchesSelection(proof, scope) && proof.revision === selection.revision) return true;
          } catch {
            // The legacy app remains available when the Host cannot attest the package.
          }
          fallback();
          return false;
        };
        builtin.deactivate?.();
        entry.packageStarted = true;
        viewHost.renderContent(container, plugin, HABITS_VIEW_ID, { verify, onFailure: fallback });
      } catch {
        fallback();
      }
    })();
  }

  return {
    render,
    leave,
    packageActive: () => active?.packageStarted === true,
  };
}
