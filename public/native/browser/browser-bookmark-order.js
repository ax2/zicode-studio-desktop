import { t } from "../studio-browser-sdk.js";
import { orderBookmarkRows } from "./browser-bookmarks-data.js";

export function showBookmarkOrder({ library, parent, content, save, el, button, cancel }) {
  const entries = [
    ...library.folders.filter(entry => (entry.parentId ?? null) === parent),
    ...library.bookmarks.filter(entry => (entry.folderId ?? null) === parent),
  ].sort(orderBookmarkRows);
  const original = entries.slice();
  const list = el("div", "browser-bookmark-list");
  list.setAttribute("role", "list");
  const submit = button("Save", () => {
    const positions = new Map(entries.map((entry, position) => [entry, position]));
    const update = entry => positions.has(entry) ? { ...entry, position: positions.get(entry) } : entry;
    return save(library.folders.map(update), library.bookmarks.map(update));
  }, "ui-button ui-button--primary");
  const actions = el("div", "ui-toolbar");
  actions.append(submit, button("Cancel", cancel));
  const hint = el("p", "browser-bookmark-help", t("Move entries with the arrows or Alt + Shift + ↑ / ↓, then save."));
  content.replaceChildren(hint, list, actions);

  function move(index, delta) {
    const next = index + delta;
    if (!entries[next]) return;
    [entries[index], entries[next]] = [entries[next], entries[index]];
    render(next, delta);
  }

  function render(active, direction) {
    list.replaceChildren();
    submit.disabled = original.every((entry, index) => entry === entries[index]);
    entries.forEach((entry, index) => {
      const row = el("div", "browser-bookmark-row");
      row.setAttribute("role", "listitem");
      const details = el("span", "browser-bookmark-details");
      const description = entry.url || t("Folder");
      details.append(el("span", "browser-bookmark-move-title", entry.title), el("span", "browser-bookmark-url", description));
      const controls = el("div", "ui-toolbar");
      for (const delta of [-1, 1]) {
        const control = el("button", "ui-icon-button ui-icon-button--sm ui-icon-button--secondary", delta < 0 ? "↑" : "↓");
        control.type = "button";
        control.disabled = !entries[index + delta];
        control.title = delta < 0 ? t("Move earlier") : t("Move later");
        control.setAttribute("aria-label", `${control.title}: ${index + 1}. ${entry.title}`);
        control.addEventListener("click", () => move(index, delta));
        controls.append(control);
      }
      controls.addEventListener("keydown", event => {
        if (!event.altKey || !event.shiftKey || !["ArrowUp", "ArrowDown"].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        move(index, event.key === "ArrowUp" ? -1 : 1);
      });
      row.append(details, controls);
      list.append(row);
      if (index === active) {
        const preferred = direction < 0 ? controls.firstChild : controls.lastChild;
        (preferred.disabled ? controls.querySelector("button:enabled") : preferred)?.focus();
      }
    });
  }
  render(0, 1);
}
