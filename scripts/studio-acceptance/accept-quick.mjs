import { join, resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { createHash } from "node:crypto";
import { installLocal } from "./diagnostic-install.mjs";

export async function quick({evaluate, capture, phase, root}) {
  if (phase !== "first" || process.platform !== "win32" || process.env.STUDIO_RUNNER_ENVIRONMENT !== "github-hosted" ||
      process.env.GITHUB_REPOSITORY !== "ax2/zicode-studio-desktop" || process.env.GITHUB_EVENT_NAME !== "workflow_dispatch" ||
      !process.env.RUNNER_TEMP || resolve(root) !== join(process.env.RUNNER_TEMP, "studio-check-quick", "fixture")) {
    throw Error("Expected a disposable Studio Windows runner");
  }
  const steps = [], ids = {}, tray = [], opens = [];
  const ui = async (step, key = "", opt = null) => {
    steps.push([step, key]);
    return evaluate(controls, step, key, opt);
  };
  const proof = async label => { await pause(150); await capture("quick-" + label); };
  const identity = async (lane, key, opt) => {
    const opened = await ui("identity", key, opt);
    const digest = createHash("sha256").update(opened.toolId).digest("hex");
    if (ids[key] !== "manual.tool:" + digest) throw Error("Mismatched source identity " + lane);
    opens.push({lane, ...opened});
    console.log("Quick opened", lane, key, JSON.stringify(opened));
    if (lane === "directory" || lane.startsWith("tray")) await proof(lane + "-" + key);
    await ui("directory");
  };
  let trayAvailable = true;
  const checkTray = async (stage, key) => {
    if (!trayAvailable) return;
    await ui("directory");
    await pause(500);
    await writeFile(join(root, stage + ".request"), stage, { flag: "wx" });
    for (let n = 0; n < 240; n++) {
      try {
        const data = JSON.parse(await readFile(join(root, stage + ".json"), "utf8"));
        if (data.stage !== stage) throw Error("Unexpected tray reply");
        console.log("Quick native", JSON.stringify(data));
        tray.push(data);
        if (data.status === "unavailable") { trayAvailable = false; return; }
        if (data.status !== "clicked") throw Error("Native tray failed " + data.reason);
        await identity("tray-" + stage, key);
        return;
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      await pause(100);
    }
    throw Error("No native receipt for " + stage);
  };
  for (const name of ["alpha", "beta"]) {
    await installLocal({evaluate, capture: label => proof(name + "-" + label)}, "com.zicode.quick-" + name);
  }
  console.log("Quick same title", await ui("prepare"));
  await proof("directory");
  for (const key of ["a","b","m"]) ids[key] = await ui("favorite", key);
  if (new Set(Object.values(ids)).size !== 3) throw Error("Tool identity collision");
  await ui("clearSearch", "abm");
  await proof("added");
  for (const key of ["a", "b"]) {
    await ui("openDirectory", key);
    await identity("directory", key);
    await ui("showCommand", key);
    await proof("command-" + key);
    await ui("openCommand", key);
    await identity("command", key);
    await ui("showQuick", "abm", ids);
    await proof("launcher-" + key);
    await ui("openQuick", key);
    await identity("launcher", key);
    await checkTray("added-" + key, key);
  }
  await ui("sort", "amb");
  await ui("showQuick", "amb", ids);
  await proof("moved");
  await ui("openQuick", "m");
  await identity("launcher", "m");
  await checkTray("moved-m", "m");
  await ui("remove", "ab");
  await ui("showQuick", "ab", ids);
  await proof("removed");
  await ui("closeQuick");
  await checkTray("removed-a", "a");
  await ui("retryOld", ids.m);
  await ui("disable");
  await proof("disabled");
  await ui("return");
  await ui("showQuick", "b", ids);
  await proof("remaining");
  await ui("closeQuick");
  await ui("retryOld", ids.a);
  await checkTray("disabled-b", "b");
  await ui("openDirectory", "a");
  // The tab was already open when its plugin was disabled. Its previous draft
  // can remain visible. Verify the Host rejects the old revision and no other
  // tool receives that input. Then inspect the actual refreshed disabled page.
  const stale = await ui("tryStale", "a");
  console.log("Quick retained draft", JSON.stringify(stale));
  await proof("retained");
  if (stale.submitted) await ui("refreshStale", "a");
  await proof("disabled-source");
  await identity("after-disable", "a", "disabled");
  await ui("openDirectory", "b");
  await identity("after-disable", "b");
  for (const key of ["a", "b"]) {
    await ui("showCommand", key);
    await ui("openCommand", key);
    await identity("command-after-disable", key, key === "a" ? "disabled" : "enabled");
  }
  await ui("showQuick", "b", ids);
  await ui("openQuick", "b");
  await identity("surviving-launcher", "b");
  const verifiedTray = tray.length === 5 && tray.every(check => check.status === "clicked");
  if (!verifiedTray) console.log("PARTIAL Quick UI complete, real notification menu interaction remains unverified");
  return {phase, verifiedTray, tray, stale, ids, opens, steps};
}

// Evaluated only in the shell selected by check.mjs for this Studio process.
async function controls(step, key, opt) {
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const selector = ".manual-tool-directory-list";
  const one = (s, el = document) => el.querySelector(s);
  const many = (s, el = document) => [...el.querySelectorAll(s)];
  const visible = el => el?.getClientRects().length && !el.closest("[hidden],.hidden,.plugin-surface-hidden");
  const norm = text => text.replace(/\s+/g, " ").trim();
  const pressed = el => el?.getAttribute("aria-pressed") === "true";
  const a = "com.zicode.quick-alpha", b = "com.zicode.quick-beta";
  const title = id => id === "m" ? "Studio Multi Line 1496" : "Studio Format 1375";
  const source = id => id === "b" ? b : a;
  const tool = id => JSON.stringify([source(id), id === "m" ? "fixture.lines" : "fixture.format"]);
  const target = el => visible(el) && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  const check = (ok, label) => { if (!ok) throw Error("Quick " + label); };
  const wait = async (fn, label) => {
    for (let i = 0; i < 140; i++) {
      const value = fn();
      if (value) return value;
      await pause(80);
    }
    throw Error("Quick " + step + " missing " + label + " " + key);
  };
  const text = async (el, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    await pause(400);
  };
  const header = names => many(".tool-center-header button").find(el => target(el) && names.includes(el.innerText.trim()));
  const cards = () => many(selector + " .tool-center-grid[aria-busy=false] article").filter(visible);
  const match = (row, id) => norm(one("h2", row).textContent) === title(id) && one(".tool-center-source bdi", row)?.textContent === source(id);
  const card = id => cards().find(row => match(row, id));
  const fav = id => card(id)?.querySelector("button[aria-pressed]");
  const directory = async () => {
    const back = one('button[data-open-tool-id=""]');
    if (target(back) && !pressed(back)) back.click();
    await wait(() => visible(one(selector + " .tool-center-grid[aria-busy=false]")), "directory");
  };
  const directoryView = async index => {
    const view = () => many(selector + " > fieldset:first-of-type > button[aria-pressed]")[index];
    await wait(() => target(view()), "view switcher");
    if (!pressed(view())) view().click();
    await wait(() => pressed(view()) && cards().length > 0, "view change");
  };
  const snapshot = async () => {
    let items;
    const listener = event => { if (event.detail && !event.detail.loading && !event.detail.error) items = event.detail.items; };
    window.addEventListener("zicode:quick-tools-changed", listener);
    try {
      window.dispatchEvent(new Event("zicode:quick-tools-request"));
      return items;
    } finally { window.removeEventListener("zicode:quick-tools-changed", listener); }
  };
  const launch = () => one("#quick-tools-anchor .quick-tools-menu");
  const choices = () => many("#quick-tools-anchor [data-tool-launcher-open],#quick-tools-anchor [data-quick-tool-id]")
    .filter(el => visible(el) && el.title.startsWith("Studio "));
  const item = (el, id) => el.title.includes(source(id)) && norm(el.title).startsWith(title(id) + " ·");
  const closeLaunch = async () => {
    if (launch()?.open) one("summary", launch()).click();
    await wait(() => !launch()?.open, "quick panel closed");
  };
  if (step === "prepare") {
    await directory();
    await directoryView(0);
    const query = one(".tool-directory-filters input[type=search]");
    await text(query, "Studio Format 1375");
    await wait(() => card("a") && card("b") && cards().length === 2, "two same-title results");
    check(visible(one(".tool-center-source bdi", card("a"))) && visible(one(".tool-center-source bdi", card("b"))), "hidden source");
    card("a").scrollIntoView({ block: "center" });
    return cards().map(row => one(".tool-center-source", row).innerText);
  }
  if (step === "favorite") {
    await directory();
    if (key === "m") await text(one(".tool-directory-filters input[type=search]"), "1496");
    const button = await wait(() => target(fav(key)) && fav(key), "favorite control");
    check(!pressed(button), "unexpected previous favorite");
    if (key === "m") check(one("h2", card(key)).textContent.includes("\n"), "fixture lost embedded newline");
    button.click();
    await wait(() => target(fav(key)) && pressed(fav(key)), "favorite persisted");
    const id = one("[data-directory-tool]", card(key)).dataset.directoryTool;
    check(/^manual\.tool:[0-9a-f]{64}$/.test(id), "unstable tool ID");
    return id;
  }
  if (step === "sort" || step === "remove" || step === "clearSearch") {
    await directory();
    if (step === "clearSearch") {
      await text(one(".tool-directory-filters input[type=search]"), "");
      await directoryView(1);
    } else {
      const button = () => step === "sort" ? card("m")?.querySelector('[data-favorite-move][data-direction="-1"]') : fav("m");
      (await wait(() => target(button()) && button(), step)).click();
    }
    await wait(() => cards().length === key.length && cards().every((row, i) => match(row, key[i])), "persisted order");
    return key;
  }
  if (step === "showQuick") {
    await directory();
    await closeLaunch();
    for (let i = 0; i < 100; i++) {
      const current = await snapshot();
      if (current?.length === key.length && current.every((entry, n) =>
        entry.id === opt[key[n]] && entry.sourceId === source(key[n]) && norm(entry.title) === title(key[n]))) break;
      if (i === 99) throw Error("Unsettled quick tool projection " + JSON.stringify(current));
      await pause(80);
    }
    (await wait(() => target(launch()?.querySelector("summary")) && launch().querySelector("summary"), "quick launcher")).click();
    await wait(() => choices().length === key.length, "visible quick tools");
    check(choices().every((el, i) => item(el, key[i]) && el.innerText.includes(source(key[i])) &&
      (el.dataset.toolLauncherOpen ?? el.dataset.quickToolId) === opt[key[i]]), "quick source or identity");
    return choices().map(el => el.title);
  }
  if (step === "closeQuick") { await closeLaunch(); return true; }
  if (step === "openQuick") {
    (await wait(() => choices().find(el => item(el, key) && target(el)), "launch tool")).click();
    return true;
  }
  if (step === "openDirectory") {
    await directory();
    const control = () => card(key)?.querySelector("button[data-directory-tool]");
    (await wait(() => target(control()) && control(), "open selected card")).click();
    return true;
  }
  const commands = () => many("#tool-command-results[aria-busy=false] button[role=option]").filter(visible);
  const command = id => commands().find(el => one(".command-tool-source", el)?.textContent === source(id) &&
    norm(one(".command-label", el).textContent) === title(id));
  if (step === "showCommand") {
    await directory();
    (await wait(() => header(["Commands", "命令"]), "open commands")).click();
    const tabs = await wait(() => {
      const tabs = many("#command-palette .command-palette-tabs:first-of-type > button");
      return target(tabs[1]) && tabs;
    }, "command tabs");
    if (!pressed(tabs[1])) tabs[1].click();
    const input = await wait(() => one('input[aria-controls="tool-command-results"]'), "command query");
    await text(input, title("a"));
    await wait(() => command("a") && command("b") && commands().length === 2, "same-name commands");
    check(commands().every(el => visible(one(".command-tool-source", el))), "hidden command source");
    return commands().map(el => el.innerText);
  }
  if (step === "openCommand") {
    const control = command(key);
    check(target(control), "command unavailable");
    control.click();
    return true;
  }
  if (step === "tryStale" || step === "refreshStale") {
    const active = () => one('button[data-open-tool-id][aria-pressed="true"]');
    const detail = () => many(".tool-detail").find(visible);
    await wait(() => active()?.dataset.openToolId === tool("a") && visible(detail()), "original disabled source");
    const disabled = () => /Plugin is disabled|插件已停用|插件已禁用/.test(detail().innerText);
    if (step === "tryStale") {
      if (disabled()) return {submitted:false};
      const input = await wait(() => detail().querySelector("form textarea:enabled"), "retained input");
      const marker = "isolated source check 1375";
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(input, marker);
      input.dispatchEvent(new Event("input", {bubbles:true}));
      await pause(300);
      (await wait(() => detail().querySelector("form button[type=submit]:enabled"), "submit retained form")).click();
      const status = await wait(() => detail().querySelector("[role=alert]")?.innerText || detail().querySelector("[data-tool-result]")?.value, "rejection");
      console.log("Retained submission", status);
      check(/Tool changed\. Reload|Tool is unavailable|工具已变更|工具当前不可用/.test(status), "did not reject retained form " + status);
      check(active().dataset.openToolId === tool("a") && input.value === marker && !detail().querySelector("[data-tool-result]"), "retained source or input lost");
      return {submitted:true, status, toolId:active().dataset.openToolId};
    }
    const reload = many("button", detail()).find(el => target(el) && /Reload tool details|重新加载工具详情/.test(el.innerText));
    if (reload) reload.click();
    else {
      active().closest(".tool-open-tab").querySelector(".tool-tab-close").click();
      const confirm = await wait(() => one("dialog[open] button.ui-button--danger:enabled"), "close original draft");
      confirm.click();
      await wait(() => !many("button[data-open-tool-id]").some(el => el.dataset.openToolId === tool("a")), "original tab closed");
      await directory();
      (await wait(() => card("a")?.querySelector("[data-directory-tool]"), "disabled card")).click();
    }
    await wait(() => active()?.dataset.openToolId === tool("a") && detail() && disabled(), "reopened disabled source");
    return true;
  }
  if (step === "identity") {
    const active = () => one('button[data-open-tool-id][aria-pressed="true"]');
    const detail = () => many(".tool-detail").find(visible);
    await wait(() => active()?.dataset.openToolId === tool(key) && visible(detail()), "exact tool tab " + tool(key));
    if (opt === "disabled") {
      await wait(() => /Plugin is disabled|插件已停用|插件已禁用/.test(detail().innerText), "disabled details");
      check(!detail().querySelector("form button[type=submit]:enabled"), "disabled tool can run");
    } else {
      await wait(() => visible(detail().querySelector("form")), "enabled details");
    }
    check(!detail().querySelector("[data-tool-result]"), "opening executed a tool");
    return { toolId: active().dataset.openToolId, enabled: opt !== "disabled", hasFocus: document.hasFocus() };
  }
  if (step === "directory") { await directory(); return true; }
  if (step === "disable") {
    await directory();
    (await wait(() => header(["Manage plugins", "管理插件"]), "manage plugins")).click();
    const search = await wait(() => visible(one("#plugin-manager-search")) && one("#plugin-manager-search"), "plugin search");
    await text(search, a);
    const plugin = () => many(".plugin-manager-card").find(el => visible(el) && one("code", el)?.textContent === a);
    const toggle = await wait(() => plugin()?.querySelector('button[aria-pressed="true"]:enabled'), "enabled synthetic source");
    check(/^(Enabled|已启用)$/.test(toggle.innerText.trim()), "unrecognized enable switch");
    toggle.click();
    await wait(() => plugin()?.querySelector("[data-review-plugin-id],button[aria-pressed=false]"), "disabled plugin");
    return plugin().innerText;
  }
  if (step === "return") {
    const tools = await wait(() => one('button[data-plugin-id="core.tools"]:enabled'), "tool center");
    tools.click();
    await wait(() => document.body.dataset.activePlugin === "core.tools", "tools active");
    await directory();
    await directoryView(0);
    await text(one(".tool-directory-filters input[type=search]"), title("a"));
    await wait(() => card("a") && card("b"), "same-title tools after disable");
    return true;
  }
  if (step === "retryOld") {
    await directory();
    window.dispatchEvent(new CustomEvent("zicode:open-quick-tool", { detail: key }));
    await pause(700);
    check(pressed(one('button[data-open-tool-id=""]')), "stale shortcut selected another tool");
    return true;
  }
  throw Error("Unknown quick UI step");
}
