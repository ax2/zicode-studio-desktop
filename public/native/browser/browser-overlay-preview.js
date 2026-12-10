// Native child views sit above DOM overlays. Preserve their current pixels in
// trusted chrome while a menu is open, then restore the same live page.
export function createBrowserOverlayPreview({ capture, host, current }) {
  let epoch = 0, pending, image;
  function clear() {
    epoch++; pending = null; image?.remove(); image?.removeAttribute("src"); image = null;
  }
  function waitForPreview(request, maxWaitMs) {
    if (maxWaitMs === undefined) return request.promise;
    let timer;
    const expired = new Promise(resolve => {
      timer = setTimeout(() => {
        // Keep the native request tracked until it settles, but discard its
        // pixels if it has not already supplied a paintable preview.
        if (pending === request) {
          request.expired = true;
          epoch++;
        }
        resolve(false);
      }, maxWaitMs);
    });
    return Promise.race([request.promise, expired]).finally(() => clearTimeout(timer));
  }
  return {
    async show(tab, { maxWaitMs, stillNeeded = () => true } = {}) {
      const bounded = maxWaitMs !== undefined;
      if (pending?.tab === tab && pending.bounded === bounded) {
        return pending.expired ? false : waitForPreview(pending, maxWaitMs);
      }
      if (image?.isConnected && image.dataset.tab === tab) { epoch++; return true; }
      const generation = ++epoch;
      const usable = () => epoch === generation && current(tab) && stillNeeded();
      const promise = (async () => {
        const data = await capture(tab);
        if (!usable()) return false;
        if (typeof data !== "string" || !data.startsWith("data:image/jpeg;base64,")) throw Error("Invalid page preview");
        const next = document.createElement("img"); next.className = "browser-overlay-preview";
        next.alt = ""; next.draggable = false; next.dataset.tab = tab; next.src = data;
        if (next.decode) await next.decode();
        if (!usable()) { next.removeAttribute("src"); return false; }
        image = next; host().replaceChildren(next);
        // Decoding gives us pixels, but WebView2 may still be covering the
        // previous DOM frame. Keep it visible until chrome has painted.
        await afterPaint();
        return usable();
      })();
      const request = { tab, promise, bounded, expired: false };
      pending = request;
      const settled = () => { if (pending === request) pending = null; };
      void promise.then(settled, settled);
      return waitForPreview(request, maxWaitMs);
    },
    clear,
    async releaseWhenPresented(stillPresented) {
      if (!image) return;
      const generation = epoch;
      await afterPaint();
      if (generation === epoch && stillPresented()) clear();
    },
  };
}

function afterPaint() {
  if (document.hidden) return Promise.resolve();
  return new Promise(resolve => {
    let frame;
    const finish = () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("visibilitychange", changed);
      resolve();
    };
    const changed = () => { if (document.hidden) finish(); };
    document.addEventListener("visibilitychange", changed);
    frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
  });
}

const launcherOverlaySelector = "[data-mobile-activity-menu]:not([hidden]), #command-palette:not(.hidden)";
const isVisible = element => Boolean(element?.getClientRects().length) && getComputedStyle(element).visibility !== "hidden";

export function browserLauncherOverlayOpen() {
  return Array.from(document.querySelectorAll(launcherOverlaySelector)).some(isVisible);
}

export function browserOverlayOpen() {
  return [...document.querySelectorAll("dialog[open], .quick-tools-menu[open], .browser-options[open], .browser-tab-menu:not([hidden]), [aria-modal='true'], #command-palette-overlay:not(.hidden), #sidebar-overlay.visible, " + launcherOverlaySelector)]
    .some(isVisible);
}
