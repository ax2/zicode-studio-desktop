import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [repo, debuggerUrl, hostUrl, command, inputJson = "{}"] = process.argv.slice(2);
const { inspectMatchingInstalledShell, inspectStartingInstalledShell } = await import(pathToFileURL(resolve(repo, "scripts/verify-windows-installed-shell.mjs")));
const input = JSON.parse(inputJson);
const startupRead = command === "startup-registrations";
if (startupRead && Object.keys(input).length) throw new Error("Startup registration probe accepts no mutation arguments");
const phase = startupRead ? "registrations" : command;
const inspect = startupRead ? inspectStartingInstalledShell : inspectMatchingInstalledShell;
const expectToolsWindow = phase !== "registrations";
const workspacePath = /^\/app\/workspaces\/[^/]+\/sessions\/[^/]+$/;
const primaryPath = input.primaryShellPath;
if ((primaryPath !== undefined || expectToolsWindow) && !workspacePath.test(primaryPath)) {
  throw new Error("Expected the verified primary workspace path");
}
const matches = (url) => {
  if (!workspacePath.test(url.pathname)) return false;
  // The normal Browser start also uses a tools session. Only the native Explorer label
  // identifies the dedicated window, after excluding the already verified primary route.
  return expectToolsWindow ? url.pathname !== primaryPath && /\/sessions\/tools-[0-9a-f]{32}$/.test(url.pathname)
    : !primaryPath || url.pathname === primaryPath;
};
const result = await inspect(debuggerUrl, hostUrl, matches, async (phase, input, expectToolsWindow, startupRead) => {
  const label = globalThis.__TAURI__?.window?.getCurrentWindow?.()?.label;
  if (startupRead && !label) return { startupPending: "native-api" };
  if (!label?.startsWith("native-workspace-") || (label === "native-workspace-tools-center") !== expectToolsWindow) {
    return { error: "Installed shell did not match the expected native window" };
  }
  try {
    const invoke = globalThis.__TAURI__?.core?.invoke;
    if (typeof invoke !== "function") return startupRead
      ? { startupPending: "native-api" }
      : { error: "Missing trusted installed Studio invoke" };
    if (phase === "registrations") {
      const states = {};
      for (const group of ["browser", "pdf", "notes-backup", "notes-text"]) {
        if (input.group && group !== input.group) continue;
        for (const surface of ["association", "contextMenu"]) {
          if (input.surface && surface !== input.surface) continue;
          const args = { group, surface };
          if (typeof input.enabled === "boolean") args.enabled = input.enabled;
          try {
            states[group + "/" + surface] = await invoke("desktop_file_association", args);
          } catch (cause) {
            const message = typeof cause === "string" ? cause : cause?.message;
            return {
              registrationFailure: {
                group,
                surface,
                detail: typeof message === "string" && message.trim()
                  ? message.replace(/[\r\n\t]+/g, " ").slice(0, 300)
                  : "Windows registration command rejected without a message",
              },
            };
          }
        }
      }
      return { states, workspacePath: location.pathname };
    }
    if (phase === "window-close") {
      await invoke("desktop_window_control", { action: "close" });
      return { closed: true };
    }

    const pause = () => new Promise(resolve => setTimeout(resolve, 100));
    const until = async (observe, description) => {
      const end = Date.now() + 14000;
      do {
        const value = await observe();
        if (value) return value;
        await pause();
      } while (Date.now() < end);
      throw new Error(description);
    };
    const buttons = node => Array.from(node.querySelectorAll("button"));
    const notePreview = (name) => Array.from(document.querySelectorAll("section.notes-state-panel")).find(
      el => !el.closest("[hidden], .hidden, .plugin-surface-hidden") && el.textContent.includes(name)
        && /^(Notes import preview|笔记导入预览)$/.test(el.getAttribute("aria-label") ?? ""),
    );

    if (phase === "html") {
      const dialog = await until(() => Array.from(document.querySelectorAll("dialog.browser-associated-html-dialog[open]"))
        .find(el => el.getAttribute("aria-label")?.includes(input.name)), "Missing associated HTML dialog");
      const preview = dialog.querySelector("article");
      const details = dialog.querySelector("details.browser-html-source");
      const source = details?.querySelector("pre");
      const summary = details?.querySelector("summary");
      if (!preview?.checkVisibility() || preview.querySelector("h1")?.textContent !== "本地预览"
        || preview.querySelector("p strong")?.textContent !== input.mark
        || preview.querySelector(".markdown-output-link")?.textContent !== "链接"
        || dialog.querySelector("script, a, [href], [src]") || document.documentElement.dataset.shellProof === input.mark) {
        return { error: "Expected a visible inert HTML preview" };
      }
      if (!summary?.checkVisibility() || details.open || !source || source.textContent !== input.source) {
        return { error: "Expected exact HTML source in a closed disclosure" };
      }
      summary.click();
      if (!details.open || !source.checkVisibility()) return { error: "HTML source did not expand" };
      summary.click();
      if (details.open || !preview.checkVisibility()) return { error: "HTML preview did not survive collapsing source" };
      buttons(dialog)[0]?.click();
      await until(() => !dialog.isConnected || !dialog.open, "HTML preview did not close");
      return { file: input.name, exactFixtureMarker: true, renderedPreview: true, sourceToggled: true, inert: true, dismissed: true };
    }
    if (phase === "pdf") {
      await until(() => Array.from(document.querySelectorAll("button.browser-tab-title")).some(button =>
        button.title === input.name && button.getAttribute("aria-selected") === "true"), "Associated PDF did not activate its named viewer tab");
      return { file: input.name, activeViewerTab: true };
    }
    if (phase === "browser-address") {
      await until(() => Array.from(document.querySelectorAll("button.browser-tab-title")).some(button =>
        button.title === input.url && button.getAttribute("aria-selected") === "true"), "Associated web shortcut did not activate its exact address");
      return { url: input.url, activeAddress: true, documentLoadChecked: false };
    }

    if (phase === "notes-append") {
      const preview = await until(() => notePreview(input.name), "Missing Markdown preview emitted by Shell");
      const notebooks = () => Array.from(document.querySelectorAll("details.notes-notebook-branch"));
      const titlesOf = (book) => Array.from(book.querySelectorAll(":scope > .notes-notebook-children > .notes-tree-note strong[title]")).map(node => node.title);
      const target = notebooks().find(book =>
        book.querySelector(":scope > .notes-notebook-summary .notes-notebook-title")?.title === input.targetNotebook);
      if (!target) throw new Error("The original target notebook is missing");
      const targetId = target.dataset.notebookId;
      const beforeBooks = notebooks().map(book => book.dataset.notebookId).sort();
      const beforeNotes = titlesOf(target);
      if (!targetId || !beforeNotes.includes(input.previousTitle) || beforeNotes.includes(input.appendTitle)) {
        throw new Error("The original note or unique append baseline is missing in the selected notebook");
      }
      const select = preview.querySelector("select");
      const option = Array.from(select?.options ?? []).find(item => item.value === targetId && item.textContent.trim() === input.targetNotebook);
      if (!option) throw new Error("The import preview did not offer the original notebook as a destination");
      select.value = option.value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
      await until(() => select.value === targetId && /A new note will be added to the selected notebook|将在所选笔记本中新增一条笔记/.test(preview.textContent),
        "The selected append destination did not take effect");
      const confirm = buttons(preview).find(button => ["Import the selected notes", "导入所选笔记"].includes(button.textContent.trim()));
      if (!confirm || confirm.disabled) throw new Error("Append import was unavailable");
      confirm.click();
      await until(() => !notePreview(input.name), "Append import did not complete");
      const storedTarget = await until(() => notebooks().find(book => book.dataset.notebookId === targetId && titlesOf(book).includes(input.appendTitle)),
        "The imported note was not reloaded under the destination ID");
      if (notebooks().map(book => book.dataset.notebookId).sort().join("|") !== beforeBooks.join("|")) {
        throw new Error("Append unexpectedly changed the notebook list");
      }
      const afterNotes = titlesOf(storedTarget);
      if (afterNotes.length !== beforeNotes.length + 1 || !beforeNotes.every(title => afterNotes.includes(title))) {
        throw new Error("Append did not retain the existing notes and add exactly one");
      }
      if (!storedTarget.open) {
        storedTarget.querySelector(":scope > summary")?.click();
        await until(() => storedTarget.open, "Could not display the destination notebook's notes");
      }
      const checkBody = async (title, expected) => {
        const row = Array.from(storedTarget.querySelectorAll(":scope > .notes-notebook-children > .notes-tree-note"))
          .find(item => item.querySelector("strong[title]")?.title === title);
        if (!row) throw new Error("Destination note was not selectable");
        row.click();
        await until(() => row.classList.contains("active"), "The destination note did not become active");
        // Selecting a note opens Preview. Verify the saved Markdown in Edit mode.
        const edit = await until(() => document.querySelector("button.notes-edit-tab"), "The active note had no Edit action");
        edit.click();
        await until(() => document.querySelector("textarea.notes-content-input")?.value === expected,
          `Reloaded fixture ${title} did not contain the exact source body`);
      };
      await checkBody(input.previousTitle, input.previousBody);
      await checkBody(input.appendTitle, input.appendBody);
      return { file: input.name, targetNotebookId: targetId, notesBefore: beforeNotes.length, notesAfter: afterNotes.length,
        sameNotebookCount: true, previousAndAppendedBodiesVerified: true };
    }

    if (phase === "notes-cancel" || phase === "notes-confirm") {
      const preview = await until(() => notePreview(input.name), "Missing Notes preview with exact Shell filename");
      const labels = phase === "notes-confirm" ? ["Import the selected notes", "导入所选笔记"] : ["Cancel", "取消"];
      const action = buttons(preview).find(button => labels.includes(button.textContent.trim()));
      if (!action) return { error: "Missing expected Notes preview action" };
      action.click();
      await until(() => !notePreview(input.name), "Notes preview did not close");
      if (phase === "notes-confirm") {
        await until(() => Array.from(document.querySelectorAll("[title], [aria-label]")).some(element =>
          !element.closest("[hidden], .hidden, .plugin-surface-hidden") &&
          [element.getAttribute("title"), element.getAttribute("aria-label")].includes(input.importTitle)),
        "Notes did not reload with the imported synthetic notebook");
      } else {
        if (Array.from(document.querySelectorAll("[title], [aria-label]")).some(element =>
          [element.getAttribute("title"), element.getAttribute("aria-label")].includes(input.importTitle))) {
          return { error: "Cancelled notebook is present in the Notes tree" };
        }
      }
      return { file: input.name, previewMatched: true, confirmed: phase === "notes-confirm" };
    }
    return { error: "Unknown shell proof phase" };
  } catch (cause) {
    const message = typeof cause === "string" ? cause : cause?.message;
    return { error: typeof message === "string" && message.trim() ? message.replace(/[\r\n\t]+/g, " ").slice(0, 300)
      : "Installed file integration probe failed without a message" };
  }
}, phase, input, expectToolsWindow, startupRead);
console.log(JSON.stringify(result));
