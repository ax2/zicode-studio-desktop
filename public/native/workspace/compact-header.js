import { t } from "../../i18n.js";

const paths = {
  connected: '<path d="M8 12a4 4 0 0 1 4-4h4a4 4 0 0 1 0 8h-1"/><path d="M16 12a4 4 0 0 1-4 4H8a4 4 0 0 1 0-8h1"/>',
  disconnected: '<path d="m3 3 18 18M10 8h6a4 4 0 0 1 2.8 6.8M14 16H8a4 4 0 0 1-2.8-6.8"/>',
  waiting: '<path d="M12 4a8 8 0 1 1-8 8"/><path d="M12 8v4l3 2"/>',
};

// Only an explicit connection acknowledgement should display the green link.
export function updateConnectionIndicator(indicator, text) {
  if (!indicator) return;
  indicator.classList.toggle("streaming", text === "Working…");
  indicator.classList.toggle("disconnected", text === "Disconnected");
  indicator.classList.toggle("connected", text === "Connected");
}

// The browser may leave a focused action almost entirely outside a scrollable
// toolbar if even one pixel is visible. Move just that row, never the editor.
function revealHeaderAction({ target, currentTarget }) {
  if (!target.matches?.("button, [role=button]")) return;
  for (let row = target.parentElement; row && row !== currentTarget; row = row.parentElement) {
    if (row.scrollWidth <= row.clientWidth || getComputedStyle(row).overflowX !== "auto") continue;
    const action = target.getBoundingClientRect();
    const bounds = row.getBoundingClientRect();
    if (action.right > bounds.right) row.scrollLeft += Math.ceil(action.right - bounds.right);
    else if (action.left < bounds.left) row.scrollLeft -= Math.ceil(bounds.left - action.left);
    break;
  }
}

export function setupCompactHeader(doc = document) {
  const slot = doc.getElementById("page-header-actions");
  const text = doc.getElementById("status-text");
  const indicator = doc.getElementById("status-indicator");
  const status = text?.parentElement;
  const syncStatus = () => {
    if (!status || !indicator || !text) return;
    const label = t(text.textContent || "Connecting...");
    status.title = label; status.setAttribute("aria-label", label);
    const state = indicator.classList.contains("disconnected") ? "disconnected"
      : indicator.classList.contains("connected") ? "connected" : "waiting";
    if (indicator.dataset.icon === state) return;
    indicator.dataset.icon = state;
    indicator.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths[state]}</svg>`;
  };
  const syncActions = () => {
    if (!slot) return;
    const owner = doc.body.dataset.activePlugin;
    for (const child of slot.children) child.hidden = child.dataset.pageHeaderOwner !== owner;
    slot.hidden = ![...slot.children].some(child => !child.hidden);
  };
  if (status) { status.setAttribute("role", "status"); status.tabIndex = 0; }
  const statusObserver = new MutationObserver(syncStatus);
  if (text) statusObserver.observe(text, { childList: true, characterData: true, subtree: true });
  if (indicator) statusObserver.observe(indicator, { attributes: true, attributeFilter: ["class"] });
  const slotObserver = new MutationObserver(syncActions);
  slot?.addEventListener("focusin", revealHeaderAction);
  if (slot) slotObserver.observe(slot, { childList: true });
  slotObserver.observe(doc.body, { attributes: true, attributeFilter: ["data-active-plugin"] });
  syncStatus(); syncActions();
  return () => {
    statusObserver.disconnect();
    slotObserver.disconnect();
    slot?.removeEventListener("focusin", revealHeaderAction);
  };
}
