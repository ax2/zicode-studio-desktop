import { t } from "../studio-browser-sdk.js";
import { searchProviders } from "./browser-address.js";

const fields = [
  ["userAgent", "User-Agent", value => value ?? t("Browser engine default")],
  ["searchEngine", "Search engine", value => t(searchProviders.find(([id]) => id === value)?.[1] ?? value)],
  ["verticalTabs", "Tab layout", value => t(value ? "Vertical tabs" : "Horizontal tabs")],
];

function text(tag, value) {
  const element = document.createElement(tag);
  element.textContent = value;
  return element;
}

function button(label, primary = false) {
  const element = text("button", t(label));
  element.type = "button";
  element.className = `ui-button ui-button--${primary ? "primary" : "secondary"}`;
  return element;
}

function previewTable({ current, replacement, inherited }) {
  const table = document.createElement("table");
  table.className = "browser-profile-backup-preview";
  table.setAttribute("aria-label", t("Profile settings preview"));
  const header = table.createTHead().insertRow();
  for (const label of ["Setting", "Current value", "After restore"]) {
    const cell = text("th", t(label));
    cell.scope = "col";
    header.append(cell);
  }
  const body = table.createTBody();
  for (const [field, label, format] of fields) {
    if (!Object.hasOwn(replacement, field)) continue;
    const row = body.insertRow();
    const heading = text("th", t(label));
    heading.scope = "row";
    row.append(heading);
    for (const value of [current[field], replacement[field]]) {
      const inheritedValue = value === null && inherited && Object.hasOwn(inherited, field);
      const description = inheritedValue ? `${format(inherited[field])} (${t("Inherited default")})` : format(value);
      row.insertCell().textContent = description;
    }
  }
  return table;
}

export function showBrowserProfileBackup({ profiles, request, onRestore, onClose }) {
  const dialog = document.createElement("dialog");
  dialog.className = "browser-tab-search-dialog browser-profile-backup ui-panel";
  dialog.setAttribute("aria-label", t("Browser profile backup"));
  const names = new Map([
    [profiles.defaultProfileId, t("Default browser profile")],
    ...profiles.profiles.map(({ id, name }) => [id, name]),
  ]);
  const heading = text("h2", t("Browser profile backup"));
  const source = text("strong", names.get(profiles.currentProfileId));
  const exportBackup = button("Export current profile…");
  const exportRow = document.createElement("div");
  exportRow.className = "browser-profile-backup-export";
  exportRow.append(source, exportBackup);
  const target = document.createElement("select");
  target.className = "ui-select";
  target.setAttribute("aria-label", t("Restore target profile"));
  target.add(new Option(t("Choose a restore target"), ""));
  for (const [id, name] of names) target.add(new Option(name, id));
  const choose = button("Choose backup file…");
  const restore = button("Restore settings", true);
  const close = button("Close");
  const reviewPanel = document.createElement("section");
  const status = document.createElement("p");
  status.setAttribute("role", "status");
  const error = document.createElement("p");
  error.setAttribute("role", "alert");
  const actions = document.createElement("div");
  actions.className = "ui-toolbar browser-profile-backup-actions";
  actions.append(close, restore);
  let pending = "";
  let review = null;

  function update() {
    target.disabled = exportBackup.disabled = Boolean(pending);
    choose.disabled = Boolean(pending) || !target.value;
    restore.disabled = Boolean(pending) || !review || review.preview.profileId !== target.value;
    close.disabled = pending === "apply";
  }

  function cancelReview(result = review) {
    if (result) void request({ kind: "cancel", reviewId: result.reviewId }).catch(() => {});
    review = null;
    reviewPanel.replaceChildren();
    update();
  }

  async function perform(kind, task) {
    if (pending || !dialog.open) return;
    pending = kind;
    status.textContent = error.textContent = "";
    update();
    try {
      await task();
    } catch (cause) {
      if (dialog.open) error.textContent = t(String(cause?.message ?? cause));
    } finally {
      pending = "";
      if (dialog.open) update();
    }
  }

  exportBackup.onclick = () => void perform("export", async () => {
    const saved = await request({ kind: "export", profileId: profiles.currentProfileId });
    if (saved && dialog.open) status.textContent = `${t("Profile backup saved")} · ${saved.name}`;
  });
  target.onchange = () => {
    cancelReview();
    status.textContent = error.textContent = "";
  };
  choose.onclick = () => void perform("preview", async () => {
    const profileId = target.value;
    cancelReview();
    const result = await request({ kind: "preview", profileId });
    if (!result) return;
    if (!dialog.open || result.preview.profileId !== profileId || target.value !== profileId) {
      cancelReview(result);
      return;
    }
    review = result;
    const caption = text("p", names.get(profileId));
    reviewPanel.append(caption, previewTable(result.preview));
  });
  restore.onclick = () => void perform("apply", async () => {
    if (!review || review.preview.profileId !== target.value) return;
    const { reviewId, preview: { profileId } } = review;
    try {
      const result = await request({ kind: "apply", profileId, reviewId, confirmed: true });
      if (result?.changed) onRestore(profileId);
      if (dialog.open) status.textContent = t(result?.changed ? "Profile settings restored" : "Profile settings already match");
    } finally {
      cancelReview();
    }
  });
  close.onclick = () => dialog.close();
  dialog.addEventListener("cancel", event => { if (pending === "apply") event.preventDefault(); });
  dialog.addEventListener("close", () => { cancelReview(); dialog.remove(); onClose(); }, { once: true });
  dialog.append(heading, exportRow, target, choose, reviewPanel, status, error, actions);
  update();
  document.body.append(dialog);
  dialog.showModal();
  target.focus();
  return dialog;
}
