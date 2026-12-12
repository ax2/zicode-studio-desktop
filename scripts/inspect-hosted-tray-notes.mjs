import { probeShortcutRestart } from "./hosted-notes-shortcut-restart.mjs";
import assert from "node:assert/strict";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inspectInstalledShell, localOrigin } from "./verify-windows-installed-shell.mjs";

const ordered = [
  ["last", "QA Tray tail", "QA tray body tail", 0],
  ["next", "QA Tray promoted", "QA tray body promoted", 0],
  ["one", "QA Tray filler one", "QA tray body one", 0],
  ["two", "QA Tray filler two", "QA tray body two", 0],
  ["three", "QA Tray filler three", "QA tray body three", 0],
  ["alpha", "QA Tray Twin", "QA tray original alpha only 中文", 0],
  ["beta", "QA Tray Twin", "QA tray original beta only 中文", 1],
];
const anchor = ["anchor", "QA Tray starting point", "QA tray anchor, never pinned", 0];
const limit = 5;

const [phase, debugUrl, hostUrl, profile] = process.argv.slice(2);
if (phase === "self-test") {
  assert.equal(new Set(ordered.map(row => row[0])).size, ordered.length);
  assert.equal(ordered.length, 7);
  assert.equal(ordered[5][1], ordered[6][1]);
  assert.notEqual(ordered[5][2], ordered[6][2]);
  assert.notEqual(ordered[5][3], ordered[6][3]);
  assert.deepEqual(ordered.toReversed().slice(0, limit).map(row => row[0]), ["beta", "alpha", "three", "two", "one"]);
  assert.deepEqual(ordered.toReversed().filter(row => row[0] !== "two").slice(0, limit).map(row => row[0]),
    ["beta", "alpha", "three", "one", "next"]);
  let evaluations = 0;
  await waitForNotesShell(null, null, async () => {
    evaluations++;
    if (evaluations === 1) throw Error("Synthetic startup execution context replacement");
    return { hostBootstrapped: evaluations >= 3, nativeInvoke: true, nativeWindow: true };
  }, async () => {});
  assert.equal(evaluations, 3);
  await verifyFailedObservationTransport();
  console.log(JSON.stringify({ status: "fixture-checked", pins: ordered.length, trayLimit: limit,
    startupRetryChecked: true, failedObservationRetained: true, nativeRuntime: false }));
} else {
  assert.ok(["seed", "twins", "before-alpha", "before-beta", "after-alpha", "after-beta", "legacy", "migrate", "reopen"].includes(phase));
  assert.ok(isAbsolute(profile) && basename(profile) === "profile" && basename(dirname(profile)).startsWith("studio-notes-restart-"),
    "Expected the dedicated disposable candidate profile");
  const debug = localOrigin(debugUrl);
  const host = localOrigin(hostUrl);
  async function readRegular(path) {
    const file = await lstat(path);
    assert.ok(file.isFile() && !file.isSymbolicLink(), "Expected an ordinary isolated profile file");
    return readFile(path, "utf8");
  }
  assert.deepEqual(JSON.parse(await readRegular(join(profile, "profile.json"))),
    { schemaVersion: 1, kind: "zicode-isolated-desktop" });
  const debuggerPort = (await readRegular(join(profile, "data", "webview", "EBWebView", "DevToolsActivePort"))).split(/\r?\n/)[0];
  assert.equal(debuggerPort, debug.port);
  if (["seed", "migrate", "reopen"].includes(phase)) await waitForNotesShell(debug.href, host.href);
  const observed = ["legacy", "migrate", "reopen"].includes(phase)
    ? await inspectInstalledShell(debug.href, host.href, probeShortcutRestart, phase, process.argv[6] !== "unavailable")
    : await inspectInstalledShell(debug.href, host.href, probe, phase, ordered, anchor, limit);
  console.log(JSON.stringify(observed));
}

async function verifyFailedObservationTransport() {
  const debug = "http://127.0.0.1:59811/";
  const host = "http://127.0.0.1:59812/";
  const expected = {
    status: "note-did-not-open",
    failure: "Synthetic selection mismatch",
    observation: {
      events: [{ target: "alpha", visible: true }],
      readings: [{ selection: "anchor", visibility: "visible", control: "preview" }],
      final: { selection: "anchor", visibility: "visible", notesError: true },
    },
  };
  const originalFetch = globalThis.fetch;
  const OriginalWebSocket = globalThis.WebSocket;
  let returned = expected;
  try {
    globalThis.fetch = async url => {
      assert.equal(url.href, debug + "json/list");
      return {
        ok: true,
        json: async () => [{ type: "page", url: host, webSocketDebuggerUrl: "ws://127.0.0.1:59811/devtools/page/synthetic" }],
      };
    };
    globalThis.WebSocket = class extends EventTarget {
      constructor(url) {
        super();
        assert.equal(url.href, "ws://127.0.0.1:59811/devtools/page/synthetic");
        queueMicrotask(() => this.dispatchEvent(new Event("open")));
      }
      send(request) {
        const { id, method } = JSON.parse(request);
        assert.equal(method, "Runtime.evaluate");
        this.dispatchEvent(new MessageEvent("message", {
          data: JSON.stringify({ id, result: { result: { value: returned } } }),
        }));
      }
      close() {}
    };
    assert.deepEqual(await inspectInstalledShell(debug, host, () => null), expected);
    returned = { error: "Synthetic transport or setup error" };
    await assert.rejects(inspectInstalledShell(debug, host, () => null), /transport or setup error/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = OriginalWebSocket;
  }
}

async function waitForNotesShell(debugUrl, hostUrl, inspect = inspectInstalledShell, pause = delay) {
  // The native process can listen before the user-facing workspace finishes
  // bootstrapping. Wait for the normal page first, without creating fixtures.
  const deadline = Date.now() + 30_000;
  let lastReadiness;
  let lastError;
  do {
    try {
      lastReadiness = await inspect(debugUrl, hostUrl, () => ({
        documentState: document.readyState,
        hostBootstrapped: Boolean(window.__picotNative?.target?.workspaceId && window.__picotNative.target.sceneId),
        nativeInvoke: typeof window.__TAURI_INTERNALS__?.invoke === "function",
        nativeWindow: typeof window.__TAURI__?.webviewWindow?.getCurrentWebviewWindow === "function",
      }));
      if (lastReadiness.hostBootstrapped && lastReadiness.nativeInvoke && lastReadiness.nativeWindow) return;
    } catch (error) {
      lastError = error.message;
    }
    await pause(300);
  } while (Date.now() < deadline);
  throw Error("The owned workspace did not finish bootstrapping: " + JSON.stringify(lastReadiness ?? { lastError }));
}

async function probe(phase, ordered, anchor, limit) {
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = element => Boolean(element?.getClientRects().length && !element.closest("[hidden],.hidden,.plugin-surface-hidden"));
  async function waitFor(read, stage) {
    for (let attempt = 0; attempt < (phase.startsWith("after-") ? 490 : 85); attempt++) {
      const value = read();
      if (value) return value;
      await sleep(75);
    }
    throw Error(stage);
  }
  const require = (predicate, message) => { if (!predicate) throw Error(message); };
  const view = () => document.body.dataset.activePlugin === "com.zicode.notes";

  let observation;
  try {
    const target = await waitFor(() => {
      const active = window.__picotNative?.target;
      return active?.workspaceId && active.sceneId ? active : null;
    }, "The normal candidate workspace did not become ready");
    const currentWindow = window.__TAURI__.webviewWindow.getCurrentWebviewWindow();
    const { workspaceId, sceneId } = target;
    require(await window.__TAURI_INTERNALS__.invoke("desktop_entry_mode") === "regular", "Expected the normal desktop entry");
    require(target.runtimeMode === "tools", "This fixture requires the ordinary Notes entry backed by the no-model tools runtime");
    const { NotesGateway } = await import(new URL("/native/plugins/notes-gateway.js", location.origin).href);
    const gateway = new NotesGateway({ timeoutMs: 7500 });

    if (phase === "seed") {
      require(!window.__qaHostedTrayNotes, "This isolated workspace already has a tray fixture");
      const data = { workspaceId, sceneId, label: currentWindow.label, notes: {}, nativeUpdates: [], trace: [] };
      const classify = value => Object.keys(data.notes).find(key => value?.id === data.notes[key].id &&
        value.notebookId === data.notes[key].notebookId) ?? "other";
      const trace = (type, facts = {}) => {
        if (data.trace.length < 140) data.trace.push({ ms: Math.round(performance.now() - data.start), type, ...facts });
      };
      data.start = performance.now();
      for (const type of ["pagehide", "pageshow", "focus", "blur", "error", "unhandledrejection"]) {
        window.addEventListener(type, () => trace(type));
      }
      for (const type of ["visibilitychange", "zicode:active-plugin-changed", "zicode:function-area-request"]) {
        document.addEventListener(type, event => trace(type, { active: view(), hidden: document.hidden,
          closing: event.detail?.open === false }));
      }
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, ...args) {
        const request = open.call(this, name, ...args);
        if (name === "zicode-note-shortcuts-v1") {
          const before = performance.now();
          for (const type of ["error", "success", "blocked"]) {
            request.addEventListener(type, () => trace("idb-" + type, {
              elapsedMs: Math.round(performance.now() - before),
              error: type === "error" ? request.error?.name : undefined,
            }), { once: true });
          }
        }
        return request;
      };
      const json = Response.prototype.json;
      Response.prototype.json = function (...args) {
        const pending = json.apply(this, args);
        if (!this.url.startsWith(location.origin + "/v2/notes")) return pending;
        const url = new URL(this.url);
        const type = url.pathname === "/v2/notes/shortcuts" ? "shortcuts" : "notes";
        pending.then(value => trace(type, { status: this.status, record: value?.note && classify(value.note),
          pinned: value?.shortcuts?.pinned?.map(classify), recent: value?.shortcuts?.recent?.map(classify),
          total: value?.snapshot?.notes?.length }), () => trace(type + "-error"));
        return pending;
      };
      for (const name of ["get","list","save","shortcuts"]) {
        const method = NotesGateway.prototype[name];
        if (typeof method !== "function") continue;
        NotesGateway.prototype[name] = function (...args) {
          trace("start-" + name, name === "get" ? { target: classify({notebookId:args[2],id:args[3]}) } : {});
          const pending = method.apply(this, args);
          pending.then(() => trace("end-" + name), () => trace("failed-" + name));
          return pending;
        };
      }
      const originalFetch = window.fetch;
      const expectedIpc = window.__TAURI_INTERNALS__.convertFileSrc("set_desktop_pinned_notes", "ipc");
      window.fetch = function (input, options) {
        const pending = originalFetch.call(window, input, options);
        if (input !== expectedIpc) return pending;
        try {
          const { snapshot } = JSON.parse(options.body);
          if (snapshot.workspaceId === workspaceId && snapshot.sceneId === sceneId) {
            const update = { items: snapshot.items, accepted: null };
            data.nativeUpdates.push(update);
            void pending.then(response => { update.accepted = response.headers.get("Tauri-Response") === "ok"; },
              () => { update.accepted = false; });
          }
        } catch {}
        return pending;
      };
      const books = [];
      for (const label of ["QA Notes notebook alpha", "QA Notes notebook beta"]) {
        const { notebook } = await gateway.createNotebook(sceneId, workspaceId, { title: label });
        books.push(notebook.id);
      }
      for (const [key, title, body, book] of [...ordered, anchor]) {
        const { note } = await gateway.create(sceneId, workspaceId, books[book], { title, content: body });
        data.notes[key] = { id: note.id, notebookId: books[book], title, body };
      }
      window.__qaHostedTrayNotes = data;
    }
    const state = window.__qaHostedTrayNotes;
    require(state?.workspaceId === workspaceId && state?.sceneId === sceneId && state?.label === currentWindow.label,
      "Candidate Notes workspace or shell changed");

    const quickRows = () => [...document.querySelectorAll('.notes-shortcut-row[data-pinned="true"]')];
    function shortcut(key) {
      const note = state.notes[key];
      return { notebookId: note.notebookId, id: note.id, title: note.title };
    }
    function readSelection() {
      const title = document.querySelector(".notes-title-input");
      const editor = document.querySelector(".notes-content-input");
      const preview = document.querySelector(".notes-preview.markdown-body");
      const input = visible(editor) ? editor.value : visible(preview) ? preview.textContent.trim() : null;
      const matchingNote = Object.entries(state.notes).find(([, note]) =>
        visible(title) && title.value === note.title && input === note.body)?.[0] ?? null;
      return {
        notesActive: view(),
        visibility: document.visibilityState,
        selection: matchingNote ?? (visible(title) ? "different-content" : "no-note"),
        control: visible(editor) ? "editor" : visible(preview) ? "preview" : "none",
        selectedTreeRow: Boolean(document.querySelector(".notes-tree-note.active")),
        loading: [...document.querySelectorAll('[aria-busy="true"],.notes-loading')].some(visible),
        notesError: [...document.querySelectorAll(".notes-error-banner")].some(visible),
        unavailableToast: [...document.querySelectorAll('[role="status"], .toast')].some(element =>
          visible(element) && /This pinned note is no longer available|置顶笔记.*(?:不可用|不存在|已取消置顶|被删除)/i.test(element.textContent)),
      };
    }
    async function showEditor(key, switchNote, trace) {
      const note = state.notes[key];
      if (switchNote) {
        window.dispatchEvent(new CustomEvent("zicode:open-note", { detail: {
          workspaceId, sceneId, notebookId: note.notebookId, noteId: note.id,
        } }));
      }
      await waitFor(() => {
        if (trace) trace(readSelection());
        const title = document.querySelector(".notes-title-input");
        const editor = document.querySelector(".notes-content-input");
        const preview = document.querySelector(".notes-preview.markdown-body");
        // Selecting another note returns to Preview. A shared title alone
        // cannot identify the new note while the previous editor is mounted.
        return view() && visible(title) && title.value === note.title &&
          ((visible(editor) && editor.value === note.body) ||
           (visible(preview) && preview.textContent.trim() === note.body));
      }, "Displayed Notes title and body did not match the intended notebook: " + key);
      const details = document.querySelector(".notes-shortcut-list")?.closest("details");
      if (details && !details.open) details.querySelector("summary")?.click();
    }
    async function setPin(key, pin) {
      await showEditor(key, true);
      const action = () => document.querySelector(".notes-tree-note.active .notes-pin-btn");
      await waitFor(() => action()?.getAttribute("aria-pressed") === String(!pin),
        "The precise active notebook pin did not expose its starting state");
      action().click();
      await waitFor(() => action()?.getAttribute("aria-pressed") === String(pin),
        "The intended notebook pin did not reach its new state");
    }
    async function result(keys, { newUpdate = false, before = 0 } = {}) {
      const expected = keys.map(shortcut);
      await waitFor(() => quickRows().length === expected.length, "The actual pinned list did not settle to the expected total");
      const visibleTitles = quickRows().map(row => row.querySelector(".notes-nav-item-label")?.textContent);
      require(JSON.stringify(visibleTitles) === JSON.stringify(expected.map(note => note.title)),
        "The real Notes view does not contain the expected order");
      const trayItems = expected.slice(0, limit);
      const equal = update => JSON.stringify(update.items.map(note => [note.notebookId, note.id, note.title])) ===
        JSON.stringify(trayItems.map(note => [note.notebookId, note.id, note.title]));
      let nativeUpdateObserved = state.nativeUpdates.slice(before).some(update => equal(update) && update.accepted);
      if (newUpdate && !nativeUpdateObserved) {
        nativeUpdateObserved = await waitFor(() => state.nativeUpdates.slice(before).some(update =>
          equal(update) && update.accepted), "The normal Notes action did not publish the exact tray summary to the Windows Host");
      }
      return { status: "notes-ui-checked", phase, entryMode: "regular", runtimeMode: target.runtimeMode, label: state.label,
        pinnedTotal: expected.length, expectedVisibleMenuTitles: trayItems.map(note => note.title), nativeUpdateObserved };
    }
    if (phase === "seed") {
      await showEditor("anchor", true);
      return result([]);
    }
    if (phase === "twins") {
      const before = state.nativeUpdates.length;
      await setPin("alpha", true);
      await setPin("beta", true);
      const expected = await result(["beta", "alpha"], { newUpdate: true, before });
      state.events = [];
      state.unlisten = await currentWindow.listen("studio-open-pinned-note", ({ payload }) => {
        const matchingScope = payload?.workspaceId === state.workspaceId && payload?.sceneId === state.sceneId;
        const key = matchingScope ? Object.entries(state.notes).find(([, note]) =>
          payload.id === note.id && payload.notebookId === note.notebookId)?.[0] : null;
        if (state.events.length < 8) state.events.push({
          target: key ?? (matchingScope ? "different-note" : "different-scope"),
          visible: document.visibilityState === "visible", ms: Math.round(performance.now() - state.start),
        });
      });
      return expected;
    }
    if (phase.startsWith("before-")) {
      await showEditor("anchor", true);
      state.events.length = 0;
      state.trace.length = 0;
      state.start = performance.now();
      if (phase === "before-beta") {
        const edit = await waitFor(() => document.querySelector(".notes-edit-tab"), "Missing Edit control");
        edit.click();
        const editor = await waitFor(() => {
          const field = document.querySelector("textarea.notes-content-input");
          return visible(field) && field;
        }, "No editable anchor body");
        editor.focus();
        state.notes.anchor.body += " / edited before tray close 中文";
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(editor, state.notes.anchor.body);
        editor.dispatchEvent(new Event("input", { bubbles: true }));
        await waitFor(() => document.querySelector('.notes-save-state[data-save-state="dirty"]'),
          "The editor did not record an unsaved change before closing");
      }
      return { status: "anchor-ready", phase, before: readSelection(), dirty: phase === "before-beta" };
    }
    const chosen = phase === "after-alpha" ? "alpha" : "beta";
    const readings = [];
    observation = () => ({ events: state.events.slice(), readings, final: readSelection(), trace: state.trace.slice() });
    await showEditor(chosen, false, snapshot => {
      if (readings.length < 8 && JSON.stringify(readings.at(-1)) !== JSON.stringify(snapshot)) readings.push(snapshot);
    });
    require(state.events.length === 1 && state.events[0].target === chosen,
      "Real native tray event did not identify the selected synthetic notebook");
    for (const key of ["alpha", "beta", "anchor"]) {
      const note = state.notes[key];
      const response = await gateway.get(sceneId, workspaceId, note.notebookId, note.id);
      require(response.note.title === note.title && response.note.content === note.body, "A synthetic original note changed");
    }
    return { status: "correct-twin-opened", phase, label: state.label, matchedNotebook: chosen,
      originalNotesUnchanged: true, draftReadBack: chosen === "beta", observation: observation() };
  } catch (error) {
    const message = error.message || String(error);
    // Only transport/setup failures use the evaluator's reserved error field.
    if (!observation) return { error: message };
    return { status: "note-did-not-open", failure: message, observation: observation() };
  }
}
