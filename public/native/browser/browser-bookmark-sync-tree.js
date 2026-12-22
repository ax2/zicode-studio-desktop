import { t } from "../studio-browser-sdk.js";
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

function folderPath(names) {
  if (!names) return null;
  return names.length ? names.join(" › ") : t("Bookmarks root");
}

// The Host validates parent relationships and resolves the selected destination.
export function createBookmarkSyncTree(
  { folders, bookmarks },
  { selectable = false, restoring = false, selectionExclusions = [], linkChanges = {}, onSelection = () => {} } = {},
) {
  const group = element("fieldset");
  group.className = "browser-bookmark-sync-tree";
  group.append(element("legend", selectable ? "Select bookmarks and folders" : "Bookmarks in this transfer"));
  const entries = new Map(), inputs = new Map();
  const decisions = new Map();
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
        check.onchange = () => {
          for (const choice of Object.values(decisions.get(entry.id) ?? {})) {
            choice.disabled = !check.checked;
            if (!check.checked) choice.value = "";
          }
          onSelection(selection());
        };
        inputs.set(entry.id, check);
        label.append(check);
      }
      const change = linkChanges[entry.id];
      const title = element("span");
      const rename = change?.kind === "folderTitle";
      if (rename) {
        title.append(element("strong", "Review folder name"));
      } else if (change?.kind === "restore") {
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
      row.append(label);
      if (rename || change?.kind === "update") {
        if (rename) row.append(element("small", restoring
          ? "Only the folder name is reviewed. Review the saved version again after the names match."
          : "Only the folder name is reviewed. Transfer blocked children again after the names match."));
        for (const [field, key, previous, next] of [
          ["Title", "title", change.previousTitle, change.title],
          ["URL", "url", change.previousUrl, change.url],
          ["Bookmark location", "destination", folderPath(change.destination?.previous), folderPath(change.destination?.incoming)],
        ]) {
          if (next == null) continue;
          if (rename || key === "destination" || change[`${key}Conflict`]) {
            const block = element("div");
            block.className = "browser-bookmark-conflict";
            const name = element("strong", field);
            const choice = element("select");
            choice.className = "ui-select";
            choice.disabled = true;
            choice.setAttribute("aria-label", `${entry.title} · ${t(field)}`);
            choice.add(new Option(t("Choose a version"), ""));
            choice.add(new Option(t("Keep local value"), "local"));
            choice.add(new Option(t(restoring ? "Use saved value" : "Use incoming value"), "incoming"));
            choice.onchange = () => onSelection(selection());
            if (!decisions.has(entry.id)) decisions.set(entry.id, {});
            decisions.get(entry.id)[key] = choice;
            block.append(name, choice);
            for (const [source, value] of [["Local value", previous], [restoring ? "Saved version" : "Other device", next]]) {
              const line = element("small");
              line.textContent = `${t(source)} · ${value}`;
              block.append(line);
            }
            row.append(block);
            continue;
          }
          const diff = element("small");
          diff.textContent = `${t(field)} · ${previous} → ${next}`;
          label.append(diff);
        }
      }
      const exclusion = exclusionLabels[exclusions.get(entry.id)];
      if (selectable && exclusion) label.append(element("small", exclusion));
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
    const result = reviewedChanges.length ? { bookmarkIds, reviewedChanges } : { bookmarkIds };
    for (const id of reviewedChanges) {
      if (!decisions.has(id)) continue;
      const fields = Object.entries(decisions.get(id));
      if (fields.some(([, choice]) => !choice.value)) return null;
      result.conflictChoices ??= {};
      result.conflictChoices[id] = Object.fromEntries(fields.map(([key, choice]) => [key, choice.value]));
    }
    return result;
  }
  return { element: group, selection, approval };
}
