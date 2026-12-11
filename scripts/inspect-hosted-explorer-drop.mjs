import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, join, normalize } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const [repo, debugValue, hostValue, profile, signals, selectedFile, mode] = process.argv.slice(2);
const trayOnly = mode === "shortcut-only";
const { localOrigin, selectInstalledShell } = await import(pathToFileURL(join(repo, "scripts/verify-windows-installed-shell.mjs")));
const host = localOrigin(hostValue);
const debug = localOrigin(debugValue);
assert.notEqual(host.origin, debug.origin);
assert.deepEqual(JSON.parse(await readFile(join(profile, "profile.json"), "utf8")), {
  schemaVersion: 1, kind: "zicode-isolated-desktop",
});
assert.equal((await readFile(join(profile, "data/webview/EBWebView/DevToolsActivePort"), "utf8")).split(/\r?\n/)[0], debug.port);
const deadline = Date.now() + 15_000;
let endpoint = null;
let candidates = [];
do {
  const response = await fetch(new URL("json/list", debug), { redirect:"error", signal:AbortSignal.timeout(3000) });
  assert.ok(response.ok);
  candidates = await response.json();
  endpoint = selectInstalledShell(candidates, host, debug);
  if (!endpoint) await delay(120);
} while (!endpoint && Date.now() < deadline);
assert.ok(endpoint, "Owned shell did not reach the Host origin; local page state: " + JSON.stringify(
  candidates.map(({type,url}) => {
    try {
      const page = new URL(url);
      return {type, protocol:page.protocol, hostMatch:page.origin === host.origin};
    } catch { return {type, protocol:"unavailable"}; }
  }),
));
const socket = new WebSocket(endpoint);
const opened = Promise.withResolvers();
const calls = new Map();
const resourceRequests = [];
let serial = 0;
socket.addEventListener("open", opened.resolve, { once:true });
socket.addEventListener("error", () => opened.reject(Error("could not open the owned debugger")), { once:true });
socket.addEventListener("message", ({data}) => {
  const result = JSON.parse(data);
  calls.get(result.id)?.resolve(result);
  if (result.method === "Network.requestWillBeSent") {
    const url = new URL(result.params.request.url);
    if (url.origin === host.origin && /^\/v2\/plugin-(?:resources\/|capabilities\/(?:prepare|commit|append|invoke|cancel))/.test(url.pathname)) resourceRequests.push(url.pathname);
  }
});
async function request(method, params = {}) {
  const id = ++serial;
  const reply = Promise.withResolvers();
  const timeout = setTimeout(() => reply.reject(Error(method + " timed out")), 8000);
  calls.set(id, reply);
  try {
    socket.send(JSON.stringify({ id, method, params }));
    const result = await reply.promise;
    if (result.error) throw Error(method + ": " + result.error.message);
    return result.result;
  } finally { clearTimeout(timeout); calls.delete(id); }
}
async function evaluate(action, ...args) {
  const result = await request("Runtime.evaluate", {
    expression: "location.origin === " + JSON.stringify(host.origin) + " ? (" + action + ")(..." + JSON.stringify(args) + ") : null",
    awaitPromise: true, returnByValue: true,
  });
  if (result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function until(action, label, ...args) {
  for (let i = 0; i < 225; i++) {
    const value = await evaluate(action, ...args);
    if (value) return value;
    await delay(100);
  }
  throw Error("Could not observe " + label);
}
const id = "com.zicode.devtools.json-file";
const src = join(repo, "tests/fixtures/devtools-json-file-0.1.0-candidate-91");
const receipt = JSON.parse(await readFile(src + "-verification.json", "utf8"));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
assert.equal(receipt.pluginId, id);
assert.equal(receipt.directoryIndexSha256, "0740629545823a99b9e212126a1bb9c743742648fe5546e783c603ce3f96eab2");
assert.equal(hash(JSON.stringify(receipt.files)), receipt.directoryIndexSha256);
const files = new Map(receipt.files.map(file => [file.path, file]));
const packageDigest = createHash("sha256");
const u64 = value => { const b=Buffer.alloc(8); b.writeBigUInt64LE(BigInt(value)); return b; };
const pending = [[src, ""]];
let verified = 0;
while (pending.length) {
  const [directory, prefix] = pending.pop();
  for (const name of (await readdir(directory)).sort()) {
    const path = join(directory, name);
    const rel = prefix + name;
    const meta = await lstat(path);
    assert.ok(!meta.isSymbolicLink());
    packageDigest.update(u64(Buffer.byteLength(rel))).update(rel);
    if (meta.isDirectory()) { packageDigest.update("directory"); pending.push([path, rel + "/"]); continue; }
    const item = files.get(rel);
    assert.ok(item && meta.isFile() && meta.size === item.size);
    const bytes = await readFile(path);
    assert.equal(hash(bytes), item.sha256);
    packageDigest.update("file").update(u64(bytes.length)).update(bytes);
    verified++;
  }
}
assert.equal(verified, 7);

const result = { sourcePlugin:id, fixtureIndex:receipt.directoryIndexSha256, resourceRequestsBeforeConfirmation:0, applications:[] };
const timeout = setTimeout(() => opened.reject(Error("Owned debugger did not connect")), 3500);
try {
  await opened.promise;
  clearTimeout(timeout);
  await request("Network.enable");
  await until(() => window.__zicodeHostFetch && window.__TAURI__?.core?.invoke &&
    /^\/app\/workspaces\/[\w-]+\/sessions\/[\w-]+$/.test(location.pathname), "normal owned shell");
  result.entryMode = await evaluate(() => window.__TAURI__.core.invoke("desktop_entry_mode"));
  assert.equal(result.entryMode, "regular");
  const grants = await evaluate(async (id, sourcePath, contentSha256) => {
    const installed = await window.__TAURI__.core.invoke("install_previewed_developer_plugin", { sourcePath, contentSha256 });
    if (installed.pluginId !== id) throw Error("unexpected isolated plugin");
    const gateway = new (await import("/native/plugins/plugin-host-gateway.js")).PluginHostGateway({fetchImpl:window.__zicodeHostFetch});
    const scene = "programming";
    const entry = (await gateway.list(scene)).plugins.find(entry => entry.id === id);
    if (!entry?.activationReview || entry.enabled) throw Error("fixture did not offer a fresh activation review");
    const required = entry.permissions.required.map(permission => permission.name);
    if (!required.every(name => ["resource.read","resource.write"].includes(name))) throw Error("unexpected fixture permissions");
    await gateway.activateReviewed(scene, id, entry.activationReview, required);
    const active = (await gateway.list(scene)).plugins.find(entry => entry.id === id);
    if (!active?.enabled) throw Error("scoped fixture was not activated");
    return required;
  }, id, src, packageDigest.digest("hex"));
  result.scopedGrants = grants;
  result.language = await evaluate(async () => {
    const { getLocale, setLocale } = await import("/i18n.js");
    if (getLocale() !== "en") setLocale("en");
    return getLocale();
  });
  await until(() => {
    const button = document.querySelector('button[data-plugin-id="core.tools"]');
    if (!button || !button.getClientRects().length || button.disabled) return false;
    button.click(); return true;
  }, "normal Tool Center entry");
  await until(() => document.body.dataset.activePlugin === "core.tools" && !!document.querySelector('.manual-tool-directory input[type="search"]'), "manual tool directory");
  async function search(term) {
    await evaluate(term => {
      const el = document.querySelector('.manual-tool-directory input[type="search"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el, term);
      el.dispatchEvent(new Event("input", {bubbles:true}));
    }, term);
  }
  const title = "JSON 文件格式化";
  async function focusFormat() {
    return until(title => {
      const card = [...document.querySelectorAll(".manual-tool-directory article")].find(el =>
        el.querySelector("h2")?.textContent.trim() === title && el.getClientRects().length &&
        el.querySelector("p .ui-badge")?.textContent.trim() === "ZiDevTools");
      const button = card?.querySelector('.ui-button--primary');
      if (!button || button.matches(":disabled,[aria-disabled=true]") ||
        !button.getAttribute("aria-label")?.includes(title) || card.parentElement.ariaBusy !== "false") return false;
      button.focus();
      return document.activeElement === button;
    }, "search result and independent source badge", title);
  }
  const expectedAccessId = await evaluate(async (pluginId) => {
    const { PluginCapabilityGateway } = await import("/native/plugins/plugin-capability-gateway.js");
    const gateway = new PluginCapabilityGateway({ fetchImpl: window.__zicodeHostFetch });
    const owner = window.__picotNative.target;
    const page = await gateway.searchTools(owner.sceneId, { pluginId });
    const choices = page.items.filter(item => item.enabled && item.pluginId === pluginId &&
      item.capabilityId === "devtools.json-file.format");
    if (choices.length !== 1 || typeof choices[0].accessId !== "string" || !choices[0].accessId) {
      throw Error("The live catalog did not identify exactly one enabled JSON File formatter");
    }
    return choices[0].accessId;
  }, id);
  if (!trayOnly) {
    const fixture = await stat(selectedFile);
    assert.ok(fixture.isFile());
    const name = basename(selectedFile);
    await search(title);
    await focusFormat();
  await evaluate(() => {
    window.__studioQuickFavoriteProjection = null;
    window.addEventListener("zicode:quick-tools-changed", event => {
      window.__studioQuickFavoriteProjection = event.detail;
    });
  });
    await until(title => {
      const favorite = [...document.querySelectorAll(".manual-tool-directory article button")]
        .find(el => el.getAttribute("aria-label") === "Favorite: " + title);
      if (!favorite || !favorite.getClientRects().length || favorite.disabled) return false;
      if (favorite.ariaPressed !== "true") favorite.click();
      return true;
    }, "normal JSON tool favorite", title);
    await until(title => [...document.querySelectorAll(".manual-tool-directory article button")]
      .some(el => el.getAttribute("aria-label") === "Favorite: " + title && el.ariaPressed === "true"),
      "favorite confirmed", title);
    resourceRequests.length = 0;
    const route = await evaluate(() => location.pathname);
    const point = await until((title,name) => {
      const card = [...document.querySelectorAll(".manual-tool-directory article")].find(el =>
        el.querySelector("h2")?.textContent.trim() === title);
      if (!card?.getClientRects().length || card.parentElement.ariaBusy !== "false") return false;
      card.scrollIntoView({ block:"nearest", inline:"nearest" });
      const box=card.getBoundingClientRect();
      const x=Math.round((Math.max(0,box.left)+Math.min(innerWidth,box.right))/2);
      const y=Math.round((Math.max(0,box.top)+Math.min(innerHeight,box.bottom))/2);
      if (!card.contains(document.elementFromPoint(x,y))) return false;
      const evidence = { events:[], reads:[], file:null, cancelClick:null };
      window.__studioDropEvidence = evidence;
      const record = (blob,method) => {
        if (blob === evidence.file || (blob instanceof File && blob.name === name)) evidence.reads.push(method);
      };
      for (const method of ["arrayBuffer","bytes","text","stream"]) {
        const original = Blob.prototype[method];
        if (typeof original !== "function") continue;
        Blob.prototype[method] = function(...args) { record(this,"Blob."+method); return original.apply(this,args); };
      }
      for (const method of ["readAsArrayBuffer","readAsBinaryString","readAsDataURL","readAsText"]) {
        const original = FileReader.prototype[method];
        if (typeof original !== "function") continue;
        FileReader.prototype[method] = function(...args) { record(args[0],"FileReader."+method); return original.apply(this,args); };
      }
      for (const type of ["dragenter","dragover","drop"]) {
        document.addEventListener(type, event => {
          if (!card.contains(event.target)) return;
          const files = Array.from(event.dataTransfer?.files ?? []);
          evidence.events.push({
            type, trusted:event.isTrusted, types:Array.from(event.dataTransfer?.types ?? []),
            files:files.map(file => ({name:file.name,size:file.size,actualFile:file instanceof File})),
          });
          if (type === "drop") evidence.file = files[0] ?? null;
        }, {capture:true});
      }
      document.addEventListener("click", event => {
        const button = event.target.closest?.(".plugin-resource-selection button");
        if (button?.classList.contains("ui-button--secondary")) evidence.cancelClick = event.isTrusted;
      }, {capture:true});
      return {x,y,dpr:devicePixelRatio,width:innerWidth,height:innerHeight};
    }, "hit-tested JSON formatting card", title,name);
    result.dragPhase = "wait-for-physical-explorer-drag";
    await writeFile(join(signals,"studio-drop-target.json"), JSON.stringify(point), {flag:"wx"});
    const seen = await until(() => window.__studioDropEvidence.events.find(event => event.type === "drop"),
      "real Explorer drag to the native WebView2 tool target");
    result.observedDragEvents = await evaluate(() => window.__studioDropEvidence.events);
    assert.ok(seen.trusted, "WebView2 did not report a trusted drop");
    assert.ok(result.observedDragEvents.some(event => event.type === "dragenter" && event.trusted),
      "trusted Explorer dragenter was not observed");
    assert.deepEqual(seen.files, [{name,size:fixture.size,actualFile:true}]);
    const pointer = await request("Runtime.evaluate", {
      expression:"window.__studioDropEvidence.file",returnByValue:false,
    });
    assert.ok(pointer.result?.objectId, "No actual File object at drop");
    const info = await request("DOM.getFileInfo", {objectId:pointer.result.objectId});
    await request("Runtime.releaseObject", {objectId:pointer.result.objectId});
    assert.equal(normalize(info.path).toLowerCase(),normalize(selectedFile).toLowerCase());
    result.webView2ResolvedOriginalFile = true;
    result.dragPhase = "confirmation";
    const labels = await evaluate(async () => {
      const {t} = await import("/i18n.js");
      return {confirm:t("Confirm file sharing"),cancel:t("Cancel file sharing"),canceled:t("File sharing canceled.")};
    });
    const preview = await until((name,labels,title) => {
      const active = document.querySelector(".tool-open-tab[data-active=true] button[data-open-tool-id]");
      const panel = [...document.querySelectorAll(".manual-tool-directory .plugin-resource-selection")]
        .find(el => el.getClientRects().length && el.textContent.includes(name));
      if (!panel || active?.textContent.trim() !== title) return false;
      const confirm = [...panel.querySelectorAll("button")].find(el => el.textContent.trim() === labels.confirm);
      const cancel = [...panel.querySelectorAll("button")].find(el => el.textContent.trim() === labels.cancel);
      if (!confirm || confirm.disabled || !cancel || cancel.disabled) return false;
      cancel.scrollIntoView({block:"nearest"});
      const box=cancel.getBoundingClientRect();
      const x=Math.round(box.x + box.width/2), y=Math.round(box.y + box.height/2);
      return cancel.contains(document.elementFromPoint(x,y)) ? {x,y} : false;
    }, "ordinary per-file confirmation visible and cancel hit-tested",name,labels,title);
    assert.deepEqual(await evaluate(() => window.__studioDropEvidence.reads),[]);
    assert.deepEqual(resourceRequests,[]);
    result.pendingBeforeConfirmation = true;
    result.dragPhase = "cancel";
    await request("Input.dispatchMouseEvent", {type:"mouseMoved",...preview,button:"none",buttons:0});
    await request("Input.dispatchMouseEvent", {type:"mousePressed",...preview,button:"left",buttons:1,clickCount:1});
    await request("Input.dispatchMouseEvent", {type:"mouseReleased",...preview,button:"left",buttons:0,clickCount:1});
    await until((name,labels) => {
      const panel = [...document.querySelectorAll(".manual-tool-directory .plugin-resource-selection")]
        .find(el => el.getClientRects().length);
      const button = [...(panel?.querySelectorAll("button") ?? [])].find(el => el.textContent.trim() === labels.confirm);
      return window.__studioDropEvidence.cancelClick === true && button?.disabled &&
        [...panel.querySelectorAll("[role=status]")].some(status => status.textContent.includes(labels.canceled)) &&
        !panel.textContent.includes(name);
    }, "trusted cancellation cleared the real offered file",name,labels);
    assert.deepEqual(await evaluate(() => window.__studioDropEvidence.reads),[]);
    assert.deepEqual(resourceRequests,[]);
    assert.equal(await evaluate(() => location.pathname),route);
    result.trustedCancelClearedPreview = true;
    result.noByteReadOrResourceRequest = true;
  }
  await until(id => {
    const projection = window.__studioQuickFavoriteProjection;
    return !projection?.loading && !projection?.error &&
      projection?.items?.filter(item => item.id === id).length === 1;
  }, "normal favorites snapshot projected by Studio", expectedAccessId);
  resourceRequests.length = 0;
  await evaluate(() => {
    window.__studioObservedShortcut = [];
    window.addEventListener("zicode:open-quick-tool", event => {
      window.__studioObservedShortcut.push(event.detail);
    }, { capture:true });
    document.querySelector('button[data-plugin-id="com.zicode.mail"]').click();
  });
  await until(() => document.body.dataset.activePlugin === "com.zicode.mail", "normal Mail entry before tray shortcut");
  await writeFile(join(signals,"studio-tray-ready.json"), JSON.stringify({title, expectedAccessId, dropProof:result}), {flag:"wx"});
  const shortcut = await until(title => {
    const list = window.__studioObservedShortcut;
    const active = document.querySelector(".tool-open-tab[data-active=true] button[data-open-tool-id]");
    if (list?.length !== 1 || document.body.dataset.activePlugin !== "core.tools" ||
        active?.textContent.trim() !== title) return false;
    return list[0];
  }, "physical Windows tray shortcut opened the original tool", title);
  assert.equal(typeof shortcut, "string");
  assert.equal(shortcut, expectedAccessId);
  assert.deepEqual(resourceRequests, []);
  result.nativeTrayShortcut = { launchedFrom: "Mail", selectedTool: title, expectedAccessId, receivedAccessId: shortcut, noResourceCalls: true };
  console.log(JSON.stringify(result));
} catch(error) {
  console.error(JSON.stringify({partial:result,error:error.message}));
  process.exitCode = 1;
} finally { clearTimeout(timeout); socket.close(); }
