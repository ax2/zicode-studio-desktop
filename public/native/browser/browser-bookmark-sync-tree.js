import { t } from "../../i18n.js";
import { orderBookmarkRows } from "./browser-bookmarks-data.js";

const exclusionLabels = {
  changedOnBothDevices: "Both devices changed the same field. This bookmark will stay unchanged.",
  existingBookmark: "An entry with this ID already exists in this window.",
  existingParent: "This existing folder stays in place. You can select new entries inside it.",
  incompatibleFolder: "A folder conflict with an existing entry prevents adding this item.",
};

function element(tag, label) {
  const node = document.createElement(tag);
  if (label) node.textContent = t(label);
  return node;
}

// The Host validates parent relationships. Render static text and checkbox controls only.
export function createBookmarkSyncTree(
  { folders, bookmarks },
  { selectable = false, selectionExclusions = [], linkChanges = {}, onSelection = () => {} } = {},
) {
  const group = element("fieldset");
  group.className = "browser-bookmark-sync-tree";
  group.append(element("legend", selectable ? "Select bookmarks and folders" : "Bookmarks in this transfer"));
  const entries = new Map(), inputs = new Map();
  const exclusions = new Map(selectionExclusions.map(({ id, reason }) => [id, reason]));
  function add(entry, parent) {
    if (!entries.has(parent)) entries.set(parent, []);
    entries.get(parent).push(entry);
  }
  for (const folder of folders) add(folder, folder.parentId);
  for (const bookmark of bookmarks) add(bookmark, bookmark.folderId);
  const selection = () => [...inputs].filter(([, input]) => input.checked && !input.disabled).map(([id]) => id);
  function children(parent) {
    const list = element("ul");
    for (const entry of (entries.get(parent) ?? []).sort(orderBookmarkRows)) {
      const row = element("li");
      const label = element(selectable ? "label" : "div");
      if (selectable) {
        const check = document.createElement("input");
        check.type = "checkbox";
        check.disabled = exclusions.has(entry.id);
        check.onchange = () => onSelection(selection());
        inputs.set(entry.id, check);
        label.append(check);
      }
      const change = linkChanges[entry.id];
      const title = element("span");
      if (change?.kind === "restore") {
        title.append(element("strong", "Restore a locally deleted bookmark"));
      } else if (change?.kind === "update") {
        title.append(element("strong", "Update this bookmark"));
      }
      title.append(document.createTextNode(entry.title));
      label.append(title);
      if (entry.url && !change?.url) {
        const url = element("code");
        url.textContent = entry.url;
        label.append(url);
      }
      if (change?.kind === "update") {
        for (const [field, previous, next] of [
          ["Title", change.previousTitle, change.title],
          ["URL", change.previousUrl, change.url],
        ]) {
          if (next == null) continue;
          const diff = element("small");
          diff.textContent = `${t(field)} · ${previous} → ${next}`;
          label.append(diff);
        }
      }
      const exclusion = exclusionLabels[exclusions.get(entry.id)];
      if (selectable && exclusion) label.append(element("small", exclusion));
      row.append(label);
      if (entries.has(entry.id)) row.append(children(entry.id));
      list.append(row);
    }
    return list;
  }
  if (folders.length || bookmarks.length) {
    if (selectable) group.append(element("p", "Parent folders are included with selected entries."));
    group.append(children(null));
  } else {
    group.append(element("p", "This browser window has no bookmarks."));
  }
  function approval() {
    const bookmarkIds = selection();
    const reviewedChanges = bookmarkIds.filter(id => Object.hasOwn(linkChanges, id));
    return reviewedChanges.length ? { bookmarkIds, reviewedChanges } : { bookmarkIds };
  }
  return { element: group, selection, approval };
}
