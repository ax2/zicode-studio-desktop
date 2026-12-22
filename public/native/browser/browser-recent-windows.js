import { t } from "../studio-browser-sdk.js";

export function setupRecentBrowserWindows(menu, section, { available, list, reopen }) {
  const label = "Recently closed windows";
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "ui-button ui-button--secondary browser-regular-option";
  trigger.dataset.i18nText = label;
  trigger.textContent = t(label);
  trigger.setAttribute("aria-expanded", "false");

  const group = document.createElement("div");
  group.className = "browser-recent-windows";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", t(label));
  group.hidden = true;
  section.append(trigger, group);
  let request = 0;

  function dismiss() {
    request++;
    group.replaceChildren();
    group.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
  }
  function feedback(message) {
    const status = document.createElement("p");
    status.className = "ui-muted";
    status.setAttribute("role", "status");
    status.textContent = t(message);
    group.replaceChildren(status);
  }

  trigger.addEventListener("click", async () => {
    if (!menu.open || !available()) return;
    if (!group.hidden) { dismiss(); return; }
    const operation = ++request;
    const current = () => menu.open && request === operation && available();
    group.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    feedback("Loading recently closed windows…");
    let entries;
    try {
      entries = await list();
    } catch {
      if (current()) feedback("Could not read recently closed windows. Close this list and try again.");
      return;
    }
    if (!current()) return;
    if (!Array.isArray(entries) || entries.length === 0) {
      feedback("No recently closed browser windows");
      return;
    }
    group.replaceChildren();
    for (const entry of entries) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ui-button ui-button--ghost";
      const title = entry.activeTitle || t("Browser window");
      const profile = entry.profileAvailable === false
        ? t("Browser profile is unavailable")
        : entry.profileName || t("Default profile");
      const count = Number.isSafeInteger(entry.tabCount) ? entry.tabCount : null;
      button.textContent = [title, profile, count == null ? null : t("{count} tabs").replace("{count}", String(count))].filter(Boolean).join(" · ");
      button.title = button.textContent;
      button.addEventListener("click", async () => {
        if (!current()) return;
        for (const item of group.querySelectorAll("button")) item.disabled = true;
        try {
          if (await reopen(entry.label)) {
            if (current()) menu.open = false;
          } else if (current()) {
            feedback("This closed browser window is no longer available.");
          }
        } catch {
          // The native action reports its exact failure. Keep the list available
          // to retry instead of consuming the record or changing its order.
          if (current()) for (const item of group.querySelectorAll("button")) item.disabled = false;
        }
      });
      group.append(button);
    }
  });

  menu.addEventListener("toggle", () => {
    trigger.hidden = !available();
    if (!menu.open || !available()) dismiss();
  });
}
