import { resourceViewTarget } from "./plugin-view-resource.js";

export const IDPHOTO_HISTORY_PACKAGE_ID = "com.zicode.idphoto.history";
const IDPHOTO_APP_ID = "com.zicode.idphoto";
const HISTORY_VIEW_ID = "idphoto.history";

export function mountIdPhotoHistoryPackage({ registry, viewHost, getTarget, container, onMounted }) {
  const scope = resourceViewTarget(getTarget());
  let entry = null;
  let rejectedStamp = null;
  let closed = false;

  function legacyAvailable() {
    const original = registry.get(IDPHOTO_APP_ID);
    return original?.enabled && original.permissions?.["storage.plugin"];
  }

  function candidate() {
    const plugin = registry.get(IDPHOTO_HISTORY_PACKAGE_ID);
    if (!plugin?.enabled || plugin.origin !== "developer" || plugin.version !== "0.1.0" ||
        !plugin.permissions?.["storage.plugin"] || !plugin.activationReview?.packageRevision ||
        !legacyAvailable() ||
        !plugin.views?.some(view => view.id === HISTORY_VIEW_ID && view.location === "main" &&
          view.entry === "views/main.html")) return null;
    return plugin;
  }

  function dispose() {
    if (!entry) return;
    entry = null;
    viewHost.deactivate(IDPHOTO_HISTORY_PACKAGE_ID);
    container.replaceChildren();
  }

  function render() {
    const plugin = candidate();
    const stamp = plugin?.activationReview.packageRevision;
    if (closed || resourceViewTarget(getTarget()) !== scope) return;
    if (stamp && (entry?.stamp === stamp || rejectedStamp === stamp)) return;
    dispose();
    if (!plugin) {
      rejectedStamp = null;
      onMounted(legacyAvailable() ? "builtin" : "denied");
      return;
    }
    const mount = { stamp };
    entry = mount;
    const current = () => !closed && entry === mount && container.isConnected &&
      resourceViewTarget(getTarget()) === scope;
    const restore = () => {
      if (!current()) return;
      rejectedStamp = mount.stamp;
      dispose();
      onMounted(legacyAvailable() ? "builtin" : "denied");
    };
    const verify = () => current() && candidate()?.activationReview.packageRevision === stamp;
    try {
      onMounted("package");
      viewHost.renderContent(container, plugin, HISTORY_VIEW_ID, { verify, onFailure: restore });
    } catch {
      restore();
    }
  }

  const unsubscribe = registry.subscribe(render);
  render();
  return () => {
    closed = true;
    unsubscribe();
    dispose();
  };
}
