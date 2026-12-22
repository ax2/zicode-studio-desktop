import { t } from "../studio-browser-sdk.js";
import { showBookmarkOrder } from "./browser-bookmark-order.js";
import { showBookmarkMove } from "./browser-bookmark-move.js";
import { createBookmarkDraftGuard } from "./browser-bookmark-draft.js";
import { createBookmarkTransfer } from "./browser-bookmark-transfer.js";
import { closeOnSearchEscape } from "./browser-manager-keyboard.js";
import { createBackgroundOpenButton } from "./browser-background-open.js";
import { bookmarkUrlKey, createBookmarkFolderIndex, folderOptions, nextBookmarkPosition, orderBookmarkRows, removeBookmarkFolder } from "./browser-bookmarks-data.js";

export function showBrowserBookmarks({ invoke, current, currentSource, bookmarkWindow, editCurrent = false, editShortcut = false, onOpen, onClose }) {
  let library = { revision: 0, folders: [], bookmarks: [] }, editing = null, filter = "*", query = "", busy = false;
  let view = "original";
  let currentPage = current, addCurrent, hasConfirmedWrite = false;
  const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const dialog = el("dialog", "browser-bookmarks-dialog ui-panel"); dialog.setAttribute("aria-label", t("Bookmarks"));
  const guard = createBookmarkDraftGuard(dialog);
  dialog.canCloseBookmarkDraft = async () => {
    if (!guard.dirty() || await guard.confirm()) return true;
    guard.restoreFocus();
    return false;
  };
  const requestClose = async () => {
    if (!guard.dirty() || await dialog.canCloseBookmarkDraft()) dialog.close();
  };
  dialog.addEventListener("cancel", event => { event.preventDefault(); void requestClose(); });
  const beginEdit = async (draft, isCurrent = () => true) => {
    if ((!guard.dirty() || await guard.confirm()) && isCurrent()) { editing = draft; render(); }
  };
  const heading = el("h2", "", t("Bookmarks"));
  const content = el("fieldset", "browser-bookmarks-content");
  const message = el("p"); message.setAttribute("role", "status");
  const run = async action => {
    if (busy) return; busy = true; content.disabled = true; message.textContent = "";
    try { await action(); }
    catch (error) { message.textContent = t(String(error?.message ?? error)); }
    finally { busy = false; content.disabled = false; guard.restoreFocus(); }
  };
  const button = (label, action, className = "ui-button ui-button--secondary") => {
    const node = el("button", className, t(label)); node.type = "button";
    node.addEventListener("click", () => void run(action)); return node;
  };
  // Closing the manager is always possible, including during a slow metadata read.
  const close = el("button", "ui-button ui-button--secondary", t("Close")); close.type = "button"; close.addEventListener("click", () => void requestClose());
  const request = request => invoke("browser_bookmarks", { request });
  const save = async (folders, bookmarks) => {
    const committed = await request({ kind: "save", expectedRevision: library.revision, folders, bookmarks });
    if (!dialog.open) return;
    library = committed;
    hasConfirmedWrite = true;
    editing = null; render(); message.textContent = t("Bookmarks saved");
  };
  const transfer = createBookmarkTransfer({ invoke, getLibrary: () => library, save, isOpen: () => dialog.open, run, report: text => { message.textContent = text; } });
  const newBookmark = () => ({ kind: "bookmark", id: null, title: "", url: "https://", folderId: filter === "*" ? null : filter || null });
  const canBookmarkCurrent = () => Boolean(currentPage) && (currentSource?.isCurrent() ?? true);
  const beginCurrent = (shortcut = false) => {
    if (!canBookmarkCurrent()) {
      if (addCurrent) addCurrent.disabled = true;
      return;
    }
    const found = library.bookmarks.find(item => item.url === currentPage.url);
    const draft = found ? { ...found, kind: "bookmark" } : { ...newBookmark(), title: currentPage.title || currentPage.url, url: currentPage.url };
    return beginEdit(shortcut ? { ...draft, shortcut: true } : draft, canBookmarkCurrent);
  };
  function folderSelect(label, value, excludedId = null, all = false) {
    const select = el("select", "ui-select"); select.setAttribute("aria-label", t(label));
    const add = (id, title) => { const option = el("option", "", title); option.value = id; select.append(option); };
    if (all) add("*", t("All bookmarks")); add("", t("Bookmarks root"));
    for (const folder of folderOptions(library.folders, excludedId)) add(folder.id, folder.title);
    select.value = value ?? ""; return select;
  }
  function renderEditor() {
    if (!editing) return null;
    const draft = { ...editing }, isFolder = draft.kind === "folder";
    const form = el("form", "browser-bookmark-editor"); form.setAttribute("aria-label", t(isFolder ? "Folder editor" : "Bookmark editor"));
    const title = el("input", "ui-input"); title.required = true; title.maxLength = isFolder ? 256 : 4096; title.value = draft.title;
    const titleLabel = el("label", "", t(isFolder ? "Folder name" : "Bookmark name")); titleLabel.append(title);
    const parent = folderSelect(isFolder ? "Parent folder" : "Bookmark folder", isFolder ? draft.parentId : draft.folderId, isFolder ? draft.id : null);
    const parentLabel = el("label", "", t(isFolder ? "Parent folder" : "Bookmark folder")); parentLabel.append(parent);
    form.append(titleLabel);
    let url, shortcut;
    if (!isFolder) {
      url = el("input", "ui-input"); url.type = "url"; url.required = true; url.maxLength = 16384; url.value = draft.url;
      const label = el("label", "", t("Bookmark URL")); label.append(url); form.append(label);
    }
    form.append(parentLabel);
    if (!isFolder) {
      shortcut = el("input"); shortcut.type = "checkbox"; shortcut.checked = !!draft.shortcut;
      const label = el("label", "", t("Show in website shortcuts"));
      label.prepend(shortcut); form.append(label);
    }
    const actions = el("div", "ui-toolbar");
    const submit = el("button", "ui-button ui-button--primary", t("Save")); submit.type = "submit";
    actions.append(submit, button("Cancel", () => beginEdit(null)));
    if (draft.id) actions.append(button(isFolder ? "Delete folder" : "Delete bookmark", async () => {
      if (!await guard.confirm()) return;
      if (isFolder) {
        const next = removeBookmarkFolder(library, draft.id);
        if (filter === draft.id) filter = draft.parentId ?? "";
        await save(next.folders, next.bookmarks);
      } else await save(library.folders, library.bookmarks.filter(item => item.id !== draft.id));
    }, "ui-button ui-button--danger"));
    form.append(actions);
    if (isFolder && draft.id) form.append(el("p", "browser-bookmark-help", t("Deleting this folder moves its bookmarks and subfolders to its parent.")));
    form.addEventListener("submit", event => {
      event.preventDefault(); if (!form.reportValidity()) return;
      void run(async () => {
        const id = draft.id ?? crypto.randomUUID();
        const parentId = parent.value || null;
        const previousParent = isFolder ? draft.parentId : draft.folderId;
        const position = draft.id && previousParent === parentId ? draft.position : nextBookmarkPosition(library, parentId);
        const placement = position === undefined ? {} : { position };
        const item = isFolder
          ? { id, title: title.value.trim(), parentId, ...placement }
          : { id, title: title.value.trim(), url: url.value.trim(), folderId: parentId, ...placement, ...(shortcut.checked ? { shortcut: true } : {}) };
        const list = isFolder ? library.folders : library.bookmarks;
        const next = draft.id ? list.map(old => old.id === id ? item : old) : [...list, item];
        await save(isFolder ? next : library.folders, isFolder ? library.bookmarks : next);
      });
    });
    return form;
  }
  function render() {
    if (!dialog.isConnected) return;
    const toolbar = el("div", "ui-toolbar browser-bookmark-toolbar");
    addCurrent = button("Bookmark this page", beginCurrent);
    addCurrent.disabled = !canBookmarkCurrent();
    toolbar.append(addCurrent, button("New bookmark", () => beginEdit(newBookmark())),
      button("New folder", () => beginEdit({ kind: "folder", id: null, title: "", parentId: filter === "*" ? null : filter || null })));
    if (!editing) {
      if (bookmarkWindow) toolbar.append(button("Bookmark window tabs", () => bookmarkWindow({ owner: dialog, library, save, run })));
      const move = el("button", "ui-button ui-button--secondary", t("Move bookmarks"));
      move.type = "button";
      move.disabled = !library.bookmarks.length || !library.folders.length;
      move.addEventListener("click", () => {
        message.textContent = "";
        showBookmarkMove({ content, library, button, el, folderSelect, save, cancel: render });
      });
      toolbar.append(move, button("Reload bookmarks", async () => { library = await request({ kind: "list" }); render(); }), ...transfer.buttons);
    }
    const search = el("input", "ui-input"); search.type = "search"; search.value = query; search.placeholder = t("Search bookmarks"); search.setAttribute("aria-label", t("Search bookmarks"));
    closeOnSearchEscape(dialog, search, requestClose);
    if (filter !== "*" && filter && !library.folders.some(f => f.id === filter)) filter = "";
    const folders = folderSelect("Show folder", filter, null, true);
    const views = el("select", "ui-select");
    views.setAttribute("aria-label", t("Bookmark view"));
    for (const [id, title] of [["original", t("Original order")], ["title", t("Sort by title")],
      ["url", t("Sort by URL")], ["duplicates", t("Duplicate URLs")]]) {
      const option = el("option", "", title);
      option.value = id;
      views.append(option);
    }
    views.value = view;
    const filters = el("div", "browser-bookmark-filters"); filters.append(search, folders, views);
    const list = el("div", "browser-bookmark-list"); list.setAttribute("role", "list");
    const reorder = el("button", "ui-button ui-button--secondary ui-button--sm", t("Arrange folder"));
    reorder.type = "button";
    reorder.addEventListener("click", () => {
      if (filter === "*" || query.trim() || view !== "original" || editing) return;
      showBookmarkOrder({ library, parent: filter || null, content, save, el, button, cancel: render });
    });
    const location = el("nav", "ui-toolbar browser-bookmark-location");
    location.setAttribute("aria-label", t("Bookmark location"));
    const index = createBookmarkFolderIndex(library.folders);
    const describeLocation = parent => index.path(parent).map(folder => folder.title).join(" / ") || t("Bookmarks root");
    const locationLabel = parent => {
      const label = el("span", "browser-bookmark-path", describeLocation(parent));
      label.title = label.textContent;
      return label;
    };
    const openFolder = id => {
      if (view === "duplicates") view = views.value = "original";
      filter = id;
      query = "";
      search.value = "";
      folders.value = id;
      renderLocation().focus();
      renderList();
    };
    const folderButton = (id, title, className) => {
      const link = el("button", className, title);
      link.type = "button";
      link.addEventListener("click", () => openFolder(id));
      return link;
    };
    function renderLocation() {
      location.replaceChildren();
      const path = [{ id: "*", title: t("All bookmarks") }];
      if (filter !== "*") path.push({ id: "", title: t("Bookmarks root") }, ...index.path(filter));
      const currentFolder = path.pop();
      for (const folder of path) {
        const link = folderButton(folder.id, folder.title, "ui-button ui-button--sm ui-button--ghost");
        link.title = folder.title;
        const divider = el("span", "", "/"); divider.setAttribute("aria-hidden", "true");
        location.append(link, divider);
      }
      const current = el("span", "browser-bookmark-path", currentFolder.title);
      current.title = currentFolder.title;
      current.tabIndex = -1;
      current.setAttribute("aria-current", "location");
      location.append(current);
      return current;
    }
    function renderList() {
      list.replaceChildren();
      const term = query.trim().toLocaleLowerCase();
      const duplicateView = view === "duplicates";
      const showLocation = duplicateView || filter === "*" || term.length > 0;
      const inView = parent => filter === "*" || (parent ?? "") === filter ||
        Boolean(term && (filter === "" || index.path(parent).some(folder => folder.id === filter)));
      const rows = [];
      for (const folder of library.folders.filter(f => !duplicateView && inView(f.parentId) && f.title.toLocaleLowerCase().includes(term))) {
        const row = el("div", "browser-bookmark-row"); row.setAttribute("role", "listitem"); row.dataset.folderId = folder.id;
        const name = folderButton(folder.id, folder.title, "ui-button ui-button--secondary");
        name.setAttribute("aria-label", `${t("Open folder")}: ${folder.title}`);
        const edit = button("Edit", () => beginEdit({ kind: "folder", ...folder })); edit.setAttribute("aria-label", `${t("Edit folder")}: ${folder.title}`);
        const details = el("div", "browser-bookmark-details"); details.append(name);
        if (showLocation) details.append(locationLabel(folder.parentId));
        row.append(details, edit); rows.push({ row, position: folder.position, title: folder.title, url: "" });
      }
      const matches = b => inView(b.folderId) && `${b.title} ${b.url}`.toLocaleLowerCase().includes(term);
      let visible;
      if (duplicateView) {
        // A matching entry brings its whole group into view, including other folders.
        const groups = new Map();
        for (const bookmark of library.bookmarks) {
          const key = bookmarkUrlKey(bookmark);
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(bookmark);
        }
        visible = Array.from(groups.values()).filter(group => group.length > 1 && group.some(matches)).flat();
      } else {
        visible = library.bookmarks.filter(matches);
      }
      for (const bookmark of visible) {
        const row = el("div", "browser-bookmark-row"); row.setAttribute("role", "listitem"); row.dataset.bookmarkId = bookmark.id;
        const details = el("div", "browser-bookmark-details");
        const open = button("", async () => { if (!await guard.confirm()) return; await onOpen(bookmark); dialog.close(); }); open.textContent = bookmark.title; open.setAttribute("aria-label", `${t("Open bookmark")}: ${bookmark.title}`);
        const source = el("span", "browser-bookmark-url", bookmark.url); source.title = bookmark.url; details.append(open, source);
        if (duplicateView) {
          const path = describeLocation(bookmark.folderId);
          const link = folderButton(bookmark.folderId ?? "", path, "browser-bookmark-path ui-button ui-button--sm ui-button--ghost");
          link.setAttribute("aria-label", `${t("Show folder")}: ${path}`);
          link.title = path;
          details.append(link);
        } else if (showLocation) details.append(locationLabel(bookmark.folderId));
        const edit = button("Edit", () => beginEdit({ kind: "bookmark", ...bookmark })); edit.setAttribute("aria-label", `${t("Edit bookmark")}: ${bookmark.title}`);
        const actions = el("div", "ui-toolbar");
        actions.append(createBackgroundOpenButton(bookmark, { onOpen, run, message }), edit);
        row.append(details, actions); rows.push({ row, position: bookmark.position, title: bookmark.title, url: bookmark.url });
      }
      // Positions are relative to a single folder, not a flat search across the library.
      if (!showLocation) rows.sort(orderBookmarkRows);
      if (view === "url" || view === "title") {
        const collator = new Intl.Collator(document.documentElement.lang || undefined, { numeric: true });
        rows.sort((a, b) => collator.compare(a[view], b[view]));
      }
      if (!showLocation && view === "original" && !editing && rows.length > 1) location.append(reorder);
      else reorder.remove();
      list.append(...rows.map(entry => entry.row));
      if (!list.childElementCount) list.append(el("p", "", duplicateView ? t("No duplicate URLs in this view") : t("No bookmarks in this view")));
    }
    views.addEventListener("change", () => { view = views.value; renderList(); });
    search.addEventListener("input", () => { query = search.value; renderList(); });
    folders.addEventListener("change", () => { filter = folders.value; renderLocation(); renderList(); });
    content.replaceChildren(toolbar);
    if (!editing) {
      transfer.refresh();
      content.append(transfer.limits, transfer.preview);
    }
    const editor = renderEditor();
    guard.track(editor);
    if (editor) content.append(editor);
    content.append(filters, location, list);
    renderLocation();
    renderList();
  }
  const header = document.createElement("header");
  header.className = "browser-library-heading";
  header.append(heading, close);
  const retry = el("button", "ui-button ui-button--secondary", t("Reload bookmarks"));
  retry.type = "button";
  retry.addEventListener("click", () => void loadInitial());
  async function loadInitial() {
    if (busy) return;
    const previous = document.activeElement;
    let loaded = false;
    await run(async () => {
      message.textContent = t("Loading…");
      const saved = await request({ kind: "list" });
      if (!dialog.open) return;
      library = saved;
      message.textContent = "";
      if (editShortcut && !current) await beginEdit({ ...newBookmark(), shortcut: true });
      else if ((editShortcut || editCurrent) && canBookmarkCurrent()) await beginCurrent(editShortcut);
      else render();
      loaded = true;
    });
    if (!dialog.open) return;
    const active = document.activeElement;
    const restore = active === previous ||
      (previous === retry && [dialog, document.body].includes(active));
    if (!loaded) {
      if (!retry.isConnected) content.append(retry);
      if (restore) retry.focus({ preventScroll: true });
    } else if (restore) {
      (content.querySelector(".browser-bookmark-editor input") ?? content.querySelector('input[type="search"]'))
        ?.focus({ preventScroll: true });
    }
  }
  dialog.append(header, content, message);
  dialog.addEventListener("close", () => { dialog.remove(); onClose(hasConfirmedWrite ? library : null); }, { once: true });
  document.body.append(dialog); dialog.showModal(); close.focus();
  void loadInitial();
  // Read the optional page details outside the saved-library loading state.
  if (currentSource) void currentSource.read().then(page => {
    if (!page || !dialog.open || !currentSource.isCurrent()) return;
    currentPage = page;
    if (addCurrent) addCurrent.disabled = false;
  });
  return dialog;
}
