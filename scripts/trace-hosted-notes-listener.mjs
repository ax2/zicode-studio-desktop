import assert from "node:assert/strict";
import { createInterface } from "node:readline";
import { lstat, readFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { localOrigin, selectInstalledShell } from "./verify-windows-installed-shell.mjs";

const [debugArg, hostArg, profile] = process.argv.slice(2);
assert.ok(isAbsolute(profile) && basename(profile) === "profile" &&
  basename(dirname(profile)).startsWith("studio-notes-restart-"), "Expected a dedicated candidate profile");
async function regularText(path) {
  const stat = await lstat(path);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), "Expected ordinary isolated profile metadata");
  return readFile(path, "utf8");
}
const debug = localOrigin(debugArg);
const host = localOrigin(hostArg);
assert.notEqual(debug.origin, host.origin);
assert.deepEqual(JSON.parse(await regularText(join(profile, "profile.json"))),
  { schemaVersion: 1, kind: "zicode-isolated-desktop" });
assert.equal((await regularText(join(profile, "data", "webview", "EBWebView", "DevToolsActivePort"))).split(/\r?\n/)[0], debug.port);
const targets = await fetch(new URL("json/list", debug), {
  redirect: "error", signal: AbortSignal.timeout(3000),
});
assert.ok(targets.ok, "Could not discover the private debugger");
const endpoint = selectInstalledShell(await targets.json(), host, debug);
assert.ok(endpoint, "Expected precisely one matching owned Studio page");

const channel = new WebSocket(endpoint);
const calls = new Map();
const scripts = new Map();
const unexpectedPauses = [];
let serial = 0;
await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(Error("Private trace debugger did not open")), 5000);
  channel.addEventListener("open", () => { clearTimeout(timeout); resolve(); }, { once: true });
  channel.addEventListener("error", () => { clearTimeout(timeout); reject(Error("Private trace debugger failed")); }, { once: true });
});
channel.addEventListener("message", ({ data }) => {
  const frame = JSON.parse(data);
  if (frame.method === "Debugger.scriptParsed") {
    scripts.set(frame.params.url, frame.params.scriptId);
  } else if (frame.method === "Debugger.paused") {
    unexpectedPauses.push(frame.params.reason);
    void call("Debugger.resume").catch(() => {});
  } else if (calls.has(frame.id)) {
    const done = calls.get(frame.id);
    calls.delete(frame.id);
    if (frame.error) done.reject(Error(frame.error.message));
    else done.resolve(frame.result);
  }
});

function call(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const deadline = setTimeout(() => {
      calls.delete(id);
      reject(Error("Private trace command timed out: " + method));
    }, 6000);
    calls.set(id, {
      resolve: value => { clearTimeout(deadline); resolve(value); },
      reject: error => { clearTimeout(deadline); reject(error); },
    });
    channel.send(JSON.stringify({ id, method, params }));
  });
}

async function value(expression) {
  const reply = await call("Runtime.evaluate", { expression, returnByValue: true });
  assert.ok(!reply.exceptionDetails, "Private trace sandbox could not record the diagnostic observation");
  return reply.result.value;
}

const bindings = [];
const entries = [
  ["/native/features/tray-pinned-notes-listener.js", "if (!current() || typeof payload.id", '"filter", current(), payload.notebookId, payload.id'],
  ["/native/features/tray-pinned-notes-listener.js", "void activateNotes().then", '"request-activate", current(), payload.notebookId, payload.id'],
  ["/native/features/tray-pinned-notes-listener.js", "if (activated && current()) return openPinnedNote", '"activate-returned", activated && current(), payload.notebookId, payload.id'],
  ["/native/features/tray-pinned-notes-listener.js", "active = false;", '"listener-disarmed", true'],
  ["/native/app.js", 'openPinnedNote: (payload) => notesApp?.openWidgetShortcut("pinned", payload),', '"open-widget-shortcut", Boolean(notesApp), payload.notebookId, payload.id', "notesApp?."],
  ["/native/plugins/notes-gateway.js", 'const url = this.#url("/v2/notes");', '"gateway-list", sceneId === window.__qaHostedTrayNotes.sceneId && workspaceId === window.__qaHostedTrayNotes.workspaceId'],
  ["/native/plugins/notes-gateway.js", 'const url = this.#url("/v2/notes/note");', '"gateway-get", sceneId === window.__qaHostedTrayNotes.sceneId && workspaceId === window.__qaHostedTrayNotes.workspaceId, notebookId, noteId'],
];

try {
  assert.equal(await value("location.origin"), host.origin);
  assert.equal(await value('Boolean(window.__qaHostedTrayNotes?.notes?.alpha && document.body.dataset.activePlugin === "com.zicode.notes")'), true,
    "Expected the armed synthetic Notes fixture");
  const attached = await value("("+function () {
    if (window.__qaTrayListenerTrace) return false;
    const state = window.__qaHostedTrayNotes;
    const steps = [];
    window.__qaTrayListenerTrace = {
      steps,
      capture(step, condition, notebook, id) {
        if (steps.length >= 48) return false;
        const key = Object.entries(state.notes).find(([, note]) => note.notebookId === notebook && note.id === id)?.[0];
        steps.push({ step, allowed: Boolean(condition), fixture: key ?? null, visible: document.visibilityState === "visible" });
        return false;
      },
    };
    return true;
  }+")()");
  assert.equal(attached, true);
  await call("Debugger.enable");
  for (const [path, needle, argumentsSource, atColumn] of entries) {
    const scriptUrl = new URL(path, host).href;
    const scriptId = scripts.get(scriptUrl);
    assert.ok(scriptId, "The exact packaged module was not loaded: " + path);
    const { scriptSource } = await call("Debugger.getScriptSource", { scriptId });
    const matching = scriptSource.split(/\r?\n/).map((line, index) => ({ line, index }))
      .filter(({ line }) => line.includes(needle));
    assert.equal(matching.length, 1, "Expected exactly one matching source anchor: " + needle);
    const location = { scriptId, lineNumber: matching[0].index, columnNumber: matching[0].line.indexOf(atColumn ?? needle) };
    const condition = "(globalThis.__qaTrayListenerTrace.capture(" + argumentsSource + "),false)";
    const { actualLocation, breakpointId } = await call("Debugger.setBreakpoint", { location, condition });
    assert.equal(actualLocation.scriptId, scriptId);
    assert.equal(actualLocation.lineNumber, location.lineNumber, "The executable position moved to another line: " + needle);
    bindings.push({ breakpointId, stage: /^"([^"]+)"/.exec(argumentsSource)[1], line: location.lineNumber + 1, column: actualLocation.columnNumber });
  }
  console.log(JSON.stringify({ status: "trace-ready", stages: bindings.map(({ stage, line, column }) => ({ stage, line, column })) }));
  const input = createInterface({ input: process.stdin, terminal: false });
  const timer = setTimeout(() => input.close(), 45000);
  try { for await (const _ of input) break; } finally { clearTimeout(timer); input.close(); }
  const steps = await value("window.__qaTrayListenerTrace?.steps ?? []");
  console.log(JSON.stringify({ status: "trace-complete", steps, unexpectedPauses }));
} finally {
  for (const { breakpointId } of bindings) await call("Debugger.removeBreakpoint", { breakpointId }).catch(() => {});
  await call("Debugger.disable").catch(() => {});
  await value("delete window.__qaTrayListenerTrace").catch(() => {});
  channel.close();
}
