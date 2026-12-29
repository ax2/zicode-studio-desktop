// Desktop is the only writer. Keep startup and model configuration independent
// of publishing an optional view for local development.
export function shareStandaloneSettings({ invoke, getScene, getLocale }) {
  if (!invoke) return () => {};
  const pending = new Map();
  const root = document.documentElement;
  const refresh = (sceneId = getScene() || "programming") => {
    clearTimeout(pending.get(sceneId));
    pending.set(sceneId, setTimeout(() => {
      pending.delete(sceneId);
      void invoke("publish_studio_settings", {
        sceneId, locale: getLocale(), theme: root.dataset.theme || "clean",
      }).catch(() => {});
    }, 300));
  };
  const changed = event => refresh(event.detail?.sceneId);
  const observer = new MutationObserver(() => refresh());
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  window.addEventListener("zicode:locale-changed", changed);
  window.addEventListener("zicode:model-settings-changed", changed);
  window.addEventListener("pagehide", () => {
    observer.disconnect();
    window.removeEventListener("zicode:locale-changed", changed);
    window.removeEventListener("zicode:model-settings-changed", changed);
    for (const timer of pending.values()) clearTimeout(timer);
    pending.clear();
  }, { once: true });
  return refresh;
}
