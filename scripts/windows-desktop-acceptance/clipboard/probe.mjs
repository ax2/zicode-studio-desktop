import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const fixtureTokens = ["OK", "manual-fixture", "restart-fixture", "error-fixture", "old-fixture", "latest-fixture"];
const provider = "studio-clipboard-fixture";
const model = "clipboard-fixture-model";
const translated = token => "fixture result: " + token;

if (process.env.GITHUB_ACTIONS !== "true" || process.env.RUNNER_OS !== "Windows" ||
    process.env.STUDIO_RUNNER_ENVIRONMENT !== "github-hosted" || process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
  throw Error("Use a disposable GitHub-hosted Windows runner without repository tokens");
}

const [, , stage, ...args] = process.argv;
if (stage === "serve") {
  const [root] = args;
  const requests = [];
  let rejected = false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;
      if (request.method === "GET" && path === "/counts") return Response.json(requests);
      if (request.method !== "POST" || path !== "/v1/chat/completions") return new Response(null, { status: 404 });
      const body = await request.json();
      const prompt = body.messages?.[0]?.content;
      const token = typeof prompt === "string" && fixtureTokens.find(candidate => prompt.endsWith("\n\n" + candidate));
      const valid = Boolean(token && body.model === model && !request.headers.has("authorization"));
      requests.push(valid ? token : "unexpected-request");
      if (!valid) return new Response(null, { status: 400 });
      if (token === "old-fixture") await delay(4500);
      if (token === "error-fixture" && !rejected) {
        rejected = true;
        return new Response(null, { status: 503 });
      }
      return Response.json({ choices: [{ message: { content: translated(token) }, finish_reason: "stop" }] });
    },
  });
  await writeFile(join(root, "fixture-origin"), "http://127.0.0.1:" + server.port + "/", { flag: "wx" });
} else {
  const [repo, debuggerUrl, hostUrl, action, expected = ""] = args;
  const { localOrigin, selectInstalledShell, inspectInstalledShell } = await import(
    pathToFileURL(join(repo, "scripts", "verify-windows-installed-shell.mjs")).href
  );
  const debug = localOrigin(debuggerUrl);
  const host = localOrigin(hostUrl);
  assert.notEqual(debug.origin, host.origin);

  async function invokeWorkspace(mode, providerName, modelId, fixtureOrigin) {
    if (!/^\/app\/workspaces\/[^/]+\/sessions\/[^/]+$/.test(location.pathname))
      return { error: "Native clipboard authorization requires a Studio workspace route" };
    const invoke = request => window.__TAURI_INTERNALS__.invoke("clipboard_translation", { request });
    try {
      const settings = await invoke({ kind: "settings" });
      if (settings.shortcutError) return { error: settings.shortcutError };
      if (mode === "ready") return { approved: Boolean(settings.approval), shortcutRegistered: true };
      const selection = { provider: providerName, model: modelId };
      const destination = await invoke({ kind: "preview", ...selection });
      if (!destination.local || destination.destination !== fixtureOrigin)
        return { error: "The reviewed provider is not the owned loopback fixture" };
      const result = await invoke({
        kind: "enable", ...selection, identity: destination.identity, preferred: "Chinese", alternate: "English",
      });
      if (result.approval?.destination !== fixtureOrigin || !result.approval.local)
        return { error: "Studio did not approve the owned loopback fixture" };
      return { approved: true, shortcutRegistered: true };
    } catch (error) { return { error: String(error) }; }
  }

  async function checkPopup(mode, value) {
    const field = id => document.getElementById(id);
    const invoke = request => window.__TAURI_INTERNALS__.invoke("clipboard_translation", { request });
    const state = async () => (await invoke({ kind: "snapshot" })).popup;
    const expectedText = value === "empty" ? "" : value;
    const until = async (condition) => {
      for (let attempt = 0; attempt < 120; attempt++) {
        if (await condition()) return;
        await new Promise(resolve => setTimeout(resolve, 60));
      }
      throw Error("Timed out waiting for the expected native clipboard popup condition: " + mode);
    };
    try {
      if (mode === "disable" || mode === "enable") {
        const input = field("auto-translate");
        const checked = mode === "enable";
        await until(() => input && !input.disabled && input.checked !== checked);
        input.click();
        await until(async () => (await invoke({ kind: "snapshot" })).autoTranslate === checked && input.checked === checked);
        return { kind: mode, checked, persisted: true };
      }
      if (mode === "manual" || mode === "retry") {
        await until(() => !field("retry").hidden && field("retry").getAttribute("aria-disabled") === "false");
        field("retry").click();
      }
      await until(async () => {
        const snapshot = await state();
        if (snapshot?.draft.text !== expectedText || field("source-text").value !== expectedText) return false;
        if (mode === "unapproved") return snapshot.status === "ready" && Boolean(snapshot.message) && field("retry").hidden;
        if (mode === "empty") return snapshot.status === "empty" && Boolean(snapshot.message);
        if (mode === "waiting") return snapshot.status === "ready" && !field("auto-translate").checked && !snapshot.draft.result;
        if (mode === "error") return snapshot.status === "ready" && snapshot.message.includes("rejected");
        if (mode === "running") return snapshot.status === "running";
        return snapshot.status === "done" && snapshot.draft.result.translated === "fixture result: " + value &&
          field("result").value === "fixture result: " + value;
      });
      return { kind: mode, checked: field("auto-translate").checked };
    } catch (error) { return { error: String(error) }; }
  }

  async function popup() {
    const deadline = Date.now() + 12_000;
    do {
      const response = await fetch(new URL("json/list", debug), { redirect: "error", signal: AbortSignal.timeout(2500) });
      if (!response.ok) throw Error("Owned WebView target discovery failed");
      const targets = (await response.json()).filter(target => /^https?:\/\/tauri\.localhost\/translation-popup\.html$/.test(target.url));
      if (targets.length > 1) throw Error("Multiple bundled translation popups");
      if (targets.length) {
        const target = new URL(targets[0].url);
        const address = selectInstalledShell(targets, target, debug);
        assert(address);
        return await evaluatePopup(address, target.href, action, expected);
      }
      await delay(100);
    } while (Date.now() < deadline);
    throw Error("Windows did not open the bundled translation popup");
  }

  function evaluatePopup(address, exactPage, mode, input) {
    const socket = new WebSocket(address);
    let timer;
    return new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(Error("Native popup probe timed out")), 11000);
      socket.addEventListener("open", () => socket.send(JSON.stringify({
        id: 1, method: "Runtime.evaluate", params: {
          expression: "location.href === " + JSON.stringify(exactPage) + " ? (" + checkPopup + ")(..." +
            JSON.stringify([mode, input]) + ") : null",
          awaitPromise: true, returnByValue: true,
        },
      })), { once: true });
      socket.addEventListener("message", ({ data }) => {
        try {
          const frame = JSON.parse(data);
          if (frame.id !== 1) return;
          const proof = frame.result?.result?.value;
          if (!proof || proof.error || frame.error || frame.result?.exceptionDetails)
            throw Error(proof?.error ?? "Invalid native popup proof");
          resolve(proof);
        } catch (error) { reject(error); }
      });
      socket.addEventListener("error", () => reject(Error("Owned popup debugger connection failed")), { once: true });
      socket.addEventListener("close", () => reject(Error("Owned popup debugger closed")), { once: true });
    }).finally(() => { clearTimeout(timer); socket.close(); });
  }

  if (stage === "shell") {
    const fixture = action === "approve" ? localOrigin(expected).origin : "";
    console.log(JSON.stringify(await inspectInstalledShell(debug.href, host.href, invokeWorkspace, action, provider, model, fixture)));
  } else if (stage === "popup") {
    console.log(JSON.stringify(await popup()));
  } else throw Error("Unknown clipboard fixture phase");
}
