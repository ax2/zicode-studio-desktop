import { t } from "../../i18n.js";

export function showStartupBackup({ request, onRestore, onClose }) {
  const dialog = document.createElement("dialog");
  dialog.className = "browser-tab-search-dialog browser-profile-backup ui-panel";
  dialog.setAttribute("aria-label", t("Startup settings backup"));
  const make = (tag, label) => { const node = document.createElement(tag); node.textContent = t(label); return node; };
  const button = label => { const node = make("button", label); node.type = "button"; node.className = "ui-button ui-button--secondary"; return node; };
  const title = make("h2", "Startup settings backup");
  const exportButton = button("Export startup setting…");
  const choose = button("Choose backup file…");
  const apply = button("Restore settings");
  const close = button("Close");
  const reviewPanel = document.createElement("section");
  const status = document.createElement("p"); status.setAttribute("role", "status");
  const error = document.createElement("p"); error.setAttribute("role", "alert");
  let review = null, pending = "";
  const update = () => { exportButton.disabled = choose.disabled = Boolean(pending); apply.disabled = Boolean(pending) || !review; close.disabled = pending === "apply"; };
  function clear(value = review) {
    if (value) void request({ kind: "cancel", reviewId: value.reviewId }).catch(() => {});
    if (value === review) { review = null; reviewPanel.replaceChildren(); }
    update();
  }
  async function perform(kind, task) {
    if (pending || !dialog.open) return;
    pending = kind; status.textContent = error.textContent = ""; update();
    try { await task(); } catch (cause) { if (dialog.open) error.textContent = t(String(cause?.message ?? cause)); }
    finally { pending = ""; if (dialog.open) update(); }
  }
  exportButton.onclick = () => void perform("export", async () => {
    const saved = await request({ kind: "export" });
    if (saved && dialog.open) status.textContent = `${t("Startup setting backup saved")} · ${saved.name}`;
  });
  choose.onclick = () => void perform("preview", async () => {
    clear();
    const result = await request({ kind: "preview" });
    if (!result) return;
    if (!dialog.open) { clear(result); return; }
    review = result;
    const label = value => t(value === "workspace" ? "Start with workspace" : "Start with browser");
    const before = make("p", "Current value"); before.append(`: ${label(result.preview.current)}`);
    const after = make("p", "After restore"); after.append(`: ${label(result.preview.replacement)}`);
    reviewPanel.replaceChildren(before, after);
  });
  apply.onclick = () => void perform("apply", async () => {
    if (!review) return;
    const value = review;
    try {
      const result = await request({ kind: "apply", reviewId: value.reviewId, confirmed: true });
      let refreshed = true;
      if (result?.changed) { try { await onRestore(); } catch { refreshed = false; } }
      if (dialog.open) status.textContent = t(!refreshed ? "Startup setting restored. Reopen the menu to refresh." : result?.changed ? "Startup setting restored" : "Startup setting already matches");
    } finally { clear(value); }
  });
  close.onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (pending === "apply") event.preventDefault(); });
  dialog.addEventListener("close", () => { clear(); dialog.remove(); onClose(); }, { once: true });
  const actions = document.createElement("div"); actions.className = "ui-toolbar browser-profile-backup-actions"; actions.append(close, apply);
  dialog.append(title, exportButton, choose, reviewPanel, status, error, actions);
  update(); document.body.append(dialog); dialog.showModal(); choose.focus();
  return dialog;
}
