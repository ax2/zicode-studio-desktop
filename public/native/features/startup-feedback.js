let scheduled = false;

export function reportStartupPresentation() {
  const invoke = globalThis.__TAURI__?.core?.invoke;
  if (scheduled || !globalThis.__zicodeHasStartupFeedback || !invoke) return;
  scheduled = true;

  // Give the shell or its error panel a frame before removing the native hint.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    void invoke("desktop_startup_presented").catch(() => {});
  }));
}
