import { t } from "../../i18n.js";
import { diffLines } from "../../ui/diff.js";
import { NativeFileBrowser } from "../react/file-browser.js";
import { isFileWritingTool, toolChangeInfo, toolFilePath } from "../tool-guard.js";

export function setupFileResultPanel({
  data,
  workspaceId,
  openWorkspaceEntry,
  listArtifacts,
  onError,
}) {
  const sidebar = document.getElementById("file-sidebar");
  const fileList = document.getElementById("file-list");
  const pathEl = document.getElementById("file-sidebar-path");
  if (!sidebar || !fileList || !pathEl) return null;

  // On the mobile shell the right file panel is an off-canvas drawer toggled
  // from the activity bar; start it collapsed so it never covers the chat.
  if (
    window.matchMedia?.("(max-width: 768px), (max-height: 520px) and (pointer: coarse)")?.matches
  ) {
    sidebar.classList.add("collapsed");
  }

  const upBtn = document.getElementById("file-sidebar-up");
  if (upBtn) upBtn.disabled = true; // disabled until we've navigated into a subdir

  async function openNativePath(relativePath) {
    try {
      await openWorkspaceEntry(relativePath);
    } catch (error) {
      onError(error);
    }
  }

  const browser = new NativeFileBrowser(fileList, pathEl, data, workspaceId, {
    onPathChange(path) {
      // Enable the up button only when we're inside a subdirectory.
      if (upBtn) upBtn.disabled = path === "";
    },
    onOpenFile: (relativePath) => openNativePath(relativePath),
  });

  document.getElementById("file-sidebar-finder")?.addEventListener("click", async () => {
    await openNativePath(browser.currentPath ?? "");
  });
  document.getElementById("file-sidebar-refresh")?.addEventListener("click", () => {
    browser.load(browser.currentPath ?? "").catch(onError);
  });

  // The desktop toggle lives in the header-right; mobile hides that region,
  // so a second toggle button in the header-left keeps files reachable on
  // phones (both share the same open/close behavior).
  for (const toggle of document.querySelectorAll("#file-sidebar-toggle, [data-file-toggle]")) {
    toggle.addEventListener("click", () => {
      const isCollapsed = sidebar.classList.toggle("collapsed");
      if (!isCollapsed && browser.currentPath === null) browser.load().catch(onError);
    });
  }
  document.getElementById("file-sidebar-close")?.addEventListener("click", () => {
    sidebar.classList.add("collapsed");
  });
  upBtn?.addEventListener("click", () => {
    const parent = browser.getParentPath();
    if (parent !== null) browser.load(parent).catch(onError);
  });

  // ─────────────────────────────────────────────────────────────────────
  // Result panel views: Files / Artifacts / Changes. The Files view keeps
  // the original browser; Artifacts lists the session's produced files via
  // the artifact gateway; Changes collects files written by tools in this
  // conversation and lets you jump back to them in the file browser.
  // ─────────────────────────────────────────────────────────────────────
  const artifactsPane = document.getElementById("file-sidebar-artifacts");
  const changesPane = document.getElementById("file-sidebar-changes");
  const tabButtons = Array.from(document.querySelectorAll("[data-result-view]"));
  const changes = new Map();
  let resultView = "files";

  function paneEmpty(message) {
    const wrapper = document.createElement("div");
    wrapper.className = "file-sidebar-empty";
    wrapper.textContent = message;
    return wrapper;
  }

  function renderFilesView() {
    fileList.hidden = false;
    pathEl.hidden = false;
    artifactsPane.hidden = true;
    changesPane.hidden = true;
    for (const element of document.querySelectorAll("[data-files-only]")) {
      element.hidden = false;
    }
    if (browser.currentPath === null) browser.load().catch(onError);
  }

  async function renderArtifactsView() {
    fileList.hidden = true;
    pathEl.hidden = true;
    artifactsPane.hidden = false;
    changesPane.hidden = true;
    for (const element of document.querySelectorAll("[data-files-only]")) {
      element.hidden = true;
    }
    artifactsPane.textContent = "";
    artifactsPane.append(paneEmpty(t("Loading…")));
    try {
      const result = await listArtifacts();
      const items = Array.isArray(result?.snapshot?.artifacts) ? result.snapshot.artifacts : [];
      artifactsPane.textContent = "";
      if (items.length === 0) {
        artifactsPane.append(paneEmpty(t("No artifacts yet")));
        return;
      }
      for (const item of items.slice(0, 200)) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "file-sidebar-item";
        row.title = item.title || item.handle || item.id;
        const titleEl = document.createElement("span");
        titleEl.className = "file-sidebar-item-title";
        titleEl.textContent = item.title || item.handle || item.id;
        const metaEl = document.createElement("span");
        metaEl.className = "file-sidebar-item-meta";
        const kind = String(item.kind || t("Files"));
        const created = item.createdAt
          ? new Intl.DateTimeFormat(undefined, {
              month: "short",
              day: "numeric",
              hour: "2-digit",
              minute: "2-digit",
            }).format(new Date(item.createdAt))
          : "";
        metaEl.textContent = [kind, created].filter(Boolean).join(" · ");
        row.append(titleEl, metaEl);
        row.addEventListener("click", () => {
          window.dispatchEvent(
            new CustomEvent("zicode:open-artifact", {
              detail: { artifactId: item.id },
            }),
          );
        });
        artifactsPane.append(row);
      }
    } catch (error) {
      artifactsPane.textContent = "";
      artifactsPane.append(paneEmpty(error instanceof Error ? error.message : t("Failed to load")));
    }
  }

  function renderChangesView() {
    fileList.hidden = true;
    pathEl.hidden = true;
    artifactsPane.hidden = true;
    changesPane.hidden = false;
    for (const element of document.querySelectorAll("[data-files-only]")) {
      element.hidden = true;
    }
    changesPane.textContent = "";
    if (changes.size === 0) {
      changesPane.append(paneEmpty(t("No files changed in this session yet")));
      return;
    }
    const rows = [...changes.values()].reverse();
    for (const change of rows) {
      const wrap = document.createElement("div");
      wrap.className = "file-sidebar-change";
      const head = document.createElement("div");
      head.className = "file-sidebar-change-head";
      const row = document.createElement("button");
      row.type = "button";
      row.className = "file-sidebar-item file-sidebar-change-row";
      row.setAttribute("aria-expanded", "false");
      const fileName = String(change.path).split("/").filter(Boolean).pop() || change.path;
      const titleEl = document.createElement("span");
      titleEl.className = "file-sidebar-item-title";
      titleEl.textContent = fileName;
      const badge = document.createElement("span");
      badge.className = "file-sidebar-change-badge";
      badge.textContent = changeKindLabel(change.kind);
      const metaEl = document.createElement("span");
      metaEl.className = "file-sidebar-item-meta";
      metaEl.textContent = change.path;
      const titleLine = document.createElement("span");
      titleLine.className = "file-sidebar-change-titleline";
      titleLine.append(titleEl, badge);
      row.append(titleLine, metaEl);
      row.addEventListener("click", () => {
        const open = wrap.classList.toggle("is-open");
        row.setAttribute("aria-expanded", String(open));
        const diffEl = wrap.querySelector(".file-sidebar-change-diff");
        if (open && diffEl && !diffEl.dataset.rendered) {
          diffEl.dataset.rendered = "true";
          renderChangeDiff(diffEl, change);
        }
      });
      const locate = document.createElement("button");
      locate.type = "button";
      locate.className = "file-sidebar-change-locate";
      locate.title = t("Locate file");
      locate.setAttribute("aria-label", t("Locate file"));
      locate.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.35-4.35"/></svg>';
      locate.addEventListener("click", () => {
        setResultView("files");
        const parts = String(change.path).split("/").filter(Boolean);
        parts.pop();
        const dir = parts.join("/");
        browser
          .load(dir)
          .then(() => browser.setHighlight(change.path))
          .catch(onError);
      });
      const openFile = document.createElement("button");
      openFile.type = "button";
      openFile.className = "file-sidebar-change-locate";
      openFile.title = t("Open file");
      openFile.setAttribute("aria-label", t("Open file"));
      openFile.innerHTML =
        '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
      openFile.addEventListener("click", () => {
        openNativePath(change.path);
      });
      const actions = document.createElement("div");
      actions.className = "file-sidebar-change-actions";
      actions.append(openFile, locate);
      if (change.before && String(change.before).trim()) {
        const restore = document.createElement("button");
        restore.type = "button";
        restore.className = "file-sidebar-change-restore";
        restore.title = t("Restore original content");
        restore.setAttribute("aria-label", t("Restore original content"));
        restore.innerHTML =
          '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
        restore.addEventListener("click", () => {
          window.dispatchEvent(
            new CustomEvent("zicode:restore-file", {
              detail: { path: change.path, content: change.before },
            }),
          );
        });
        actions.append(restore);
      }
      head.append(row, actions);
      const diff = document.createElement("div");
      diff.className = "file-sidebar-change-diff";
      diff.hidden = true;
      wrap.append(head, diff);
      changesPane.append(wrap);
    }
  }

  function renderChangeDiff(container, change) {
    container.hidden = false;
    if (!change.hasDiff) {
      const note = document.createElement("div");
      note.className = "file-sidebar-change-note";
      note.textContent = t("File changed by {tool}").replace(
        "{tool}",
        String(change.toolName || t("a tool")),
      );
      container.append(note);
      return;
    }
    for (const line of diffLines(change.before || "", change.after || "")) {
      const lineEl = document.createElement("div");
      lineEl.className = `diff-line diff-${line.kind}`;
      lineEl.textContent = line.text;
      container.append(lineEl);
    }
  }

  function changeKindLabel(kind) {
    switch (kind) {
      case "edit":
        return t("File modified");
      case "append":
        return t("File appended");
      case "write":
        return t("File created");
      default:
        return t("File changed");
    }
  }

  function setResultView(view) {
    resultView = view;
    for (const button of tabButtons) {
      const active = button.dataset.resultView === view;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", String(active));
    }
    if (view === "files") renderFilesView();
    else if (view === "artifacts") void renderArtifactsView();
    else renderChangesView();
  }

  for (const button of tabButtons) {
    button.addEventListener("click", () => setResultView(button.dataset.resultView));
  }

  return {
    revealFile(path) {
      sidebar.classList.remove("collapsed");
      const relativePath = path ? String(path) : null;
      if (relativePath) {
        const parts = relativePath.split("/").filter(Boolean);
        parts.pop();
        browser.setHighlight(relativePath);
        browser.load(parts.join("/")).catch(onError);
      } else {
        browser.setHighlight(null);
        if (browser.currentPath === null) {
          browser.load("").catch(onError);
        }
      }
    },
    recordTool(event) {
      const toolName = String(event?.toolName || "");
      if (!isFileWritingTool(toolName)) return;
      const args = event?.args || event?.arguments || {};
      const filePath = toolFilePath(args);
      if (!filePath) return;
      const info = toolChangeInfo(toolName, args);
      const existing = changes.get(filePath);
      changes.set(filePath, {
        path: filePath,
        toolName,
        at: new Date().toISOString(),
        kind: info.kind,
        before: existing?.before || info.before || "",
        after: info.after || existing?.after || "",
        hasDiff: info.hasDiff || Boolean(existing?.hasDiff),
      });
      if (resultView === "changes") renderChangesView();
    },
    openChanges() {
      setResultView("changes");
    },
  };
}
