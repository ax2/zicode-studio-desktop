import { t } from "../studio-browser-sdk.js";
import { createBookmarkFolderIndex, nextBookmarkPosition, orderBookmarkRows } from "./browser-bookmarks-data.js";

export function showBookmarkMove({ content, library, button, el, folderSelect, save, cancel }) {
  const index = createBookmarkFolderIndex(library.folders);
  const path = id => index.path(id).map(entry => entry.title).join(" / ") || t("Bookmarks root");
  const selected = new Set();
  const target = folderSelect("Destination folder", "");
  const query = el("input", "ui-input");
  query.type = "search";
  query.setAttribute("aria-label", t("Search bookmarks"));
  query.placeholder = t("Search bookmarks");
  const list = el("div", "browser-bookmark-list");
  const actions = el("div", "ui-toolbar");
  const summary = el("p");
  summary.setAttribute("role", "status");
  const groups = new Map();
  for (const entry of library.bookmarks) {
    const id = entry.folderId ?? null;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  const ordered = Array.from(groups.values()).flatMap(group => group.sort(orderBookmarkRows));
  const review = el("button", "ui-button ui-button--primary", t("Review move"));
  review.type = "button";
  const destination = () => target.value || null;
  function update() {
    review.disabled = !selected.size;
    summary.textContent = selected.size
      ? t("Move {count} bookmarks to {folder}").replace("{count}", String(selected.size)).replace("{folder}", () => path(destination()))
      : t("Bookmarks already in the destination cannot be selected.");
  }
  function render(preview = false) {
    list.replaceChildren();
    const term = query.value.trim().toLocaleLowerCase();
    for (const entry of ordered) {
      const source = path(entry.folderId);
      if (preview ? !selected.has(entry.id) : !`${entry.title} ${entry.url} ${source}`.toLocaleLowerCase().includes(term)) continue;
      const row = el(preview ? "div" : "label", "browser-bookmark-row");
      const details = el("span", "browser-bookmark-details");
      details.append(el("span", "browser-bookmark-path", source), el("span", "browser-bookmark-move-title", entry.title),
        el("span", "browser-bookmark-url", entry.url));
      row.append(details);
      if (!preview) {
        const check = el("input");
        check.type = "checkbox";
        check.disabled = (entry.folderId ?? null) === destination();
        check.checked = selected.has(entry.id);
        check.addEventListener("change", () => {
          if (check.checked) selected.add(entry.id);
          else selected.delete(entry.id);
          update();
        });
        row.append(check);
      }
      list.append(row);
    }
    update();
  }
  const filters = el("div", "browser-bookmark-move-filters");
  const label = el("label", "", t("Destination folder"));
  label.append(target);
  filters.append(label, query);
  const dismiss = button("Cancel", cancel);
  target.addEventListener("change", () => {
    for (const entry of ordered) if ((entry.folderId ?? null) === destination()) selected.delete(entry.id);
    render();
  });
  query.addEventListener("input", () => render());
  review.addEventListener("click", () => {
    const folderId = destination();
    const moved = ordered.filter(entry => selected.has(entry.id));
    let position = nextBookmarkPosition(library, folderId);
    const replacements = new Map(moved.map(entry => [entry.id, { ...entry, folderId, position: position++ }]));
    const confirm = button("Confirm move", () => save(library.folders,
      library.bookmarks.map(entry => replacements.get(entry.id) ?? entry)), "ui-button ui-button--primary");
    render(true);
    actions.replaceChildren(confirm, dismiss);
    content.replaceChildren(summary, list, actions);
    dismiss.focus();
  });
  actions.append(review, dismiss);
  content.replaceChildren(filters, summary, list, actions);
  render();
  target.focus();
}
