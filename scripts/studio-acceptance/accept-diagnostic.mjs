import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { installLocal } from "./diagnostic-install.mjs";

const pluginId = "com.zicode.studio-diagnostic";
const cases = [
  ["Timeout", "worker_timeout", "execution", "timeout"],
  ["Cancel", "worker_cancelled", "cancellation", "cancelled"],
  ["Failure", "worker_failed", "execution", "error"],
];

async function exercise(action, name) {
  const one = (selector, root = document) => root.querySelector(selector);
  const all = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const visible = el => el?.getClientRects().length && !el.closest("[hidden],.hidden,.plugin-surface-hidden");
  const title = "Studio " + name + " 1382";
  async function wait(fn, step) {
    for (let n = 0; n < 200; n++) {
      const result = fn();
      if (result) return result;
      await delay(90);
    }
    throw Error(name + " missing " + step);
  }
  function check(ok, step) { if (!ok) throw Error(name + " failed " + step); }
  const selected = () => all(".tool-detail").find(el => visible(el) && one("h2", el)?.textContent === title);
  const summary = detail => one('div.tool-call-diagnostics textarea[readonly]', detail);
  const trace = detail => JSON.parse(one("details.tool-call-diagnostics textarea", detail).value);
  if (action === "run") {
    const directory = one('button[data-open-tool-id=""]');
    if (directory.getAttribute("aria-pressed") !== "true") directory.click();
    const card = await wait(() => all(".manual-tool-directory-list .tool-center-grid[aria-busy=false] article")
      .find(el => visible(el) && one("h2", el)?.textContent === title), "installed tool");
    check(card.innerText.includes("Studio Acceptance 1382"), "tool identity");
    one("button[data-directory-tool]", card).click();
    const detail = await wait(selected, "detail");
    const field = await wait(() => one("form textarea.tool-input-long-text:enabled", detail), "editable input");
    const value = name === "Echo" ? "RESULT-MARKER-1382 输出完整" : "INPUT-MARKER-1382 C:\\Users\\Sample\\private\\FILE-MARKER-1382.txt";
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await delay(150);
    check(field.value === value, "input retained");
    (await wait(() => one("form button[type=submit]:enabled", detail), "execution")).click();
    if (name === "Cancel") {
      const cancel = await wait(() => one("form .ui-button--danger:enabled", detail), "cancel request");
      await delay(500);
      check(!cancel.disabled && cancel.isConnected, "active call");
      cancel.click();
    }
    if (name === "Echo") {
      const output = await wait(() => one("textarea[data-tool-result]", detail), "normal result");
      check(JSON.parse(output.value).text === value, "echo contents");
      check(!summary(detail) && trace(detail).events.some(event => event.event === "response_received"), "success");
      output.scrollIntoView({ block: "center" });
      return true;
    }
    await wait(() => summary(detail), "redacted summary");
    const message = { Timeout: /执行超时|execution timeout/, Cancel: /工具已取消|Tool cancelled/, Failure: /执行错误|execution error/ }[name];
    const notice = await wait(() => all("form [role=status]", detail).find(el => visible(el) && message.test(el.textContent)), "failure notice");
    notice.scrollIntoView({ block: "center" });
    const record = trace(detail);
    for (const event of ["handle_issued", "invoking", "request_failed", ...(name === "Cancel" ? ["cancel_requested"] : [])]) {
      check(record.events.some(e => e.event === event), event);
    }
    return { notice: notice.textContent, raw: summary(detail).value, events: record.events.map(e => e.event) };
  }
  const detail = await wait(selected, "active page");
  if (action === "confirm") {
    const status = await wait(() => all("form button:enabled", detail).find(button =>
      /查询执行状态|Check tool status/.test(button.innerText)), "check status action");
    status.click();
    return await wait(() => {
      const raw = summary(detail)?.value;
      if (!raw || JSON.parse(raw).completionUnconfirmed) return;
      check(trace(detail).events.some(e => e.event === "status_verified"), "terminal status");
      return raw;
    }, "terminal summary");
  }
  const panel = summary(detail).closest("details");
  if (action === "copy") {
    const label = one("summary", panel);
    const expected = { Timeout: "Tool timeout summary", Cancel: "Tool cancellation summary", Failure: "Tool failure summary" };
    check(label.dataset.i18nText === expected[name], "diagnostics heading");
    if (!panel.open) label.click();
    const copy = await wait(() => one("button:enabled", panel), "copy action");
    panel.scrollIntoView({ block: "center" });
    await delay(200);
    const { left, top, width, height } = copy.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    check(copy.contains(document.elementFromPoint(x, y)), "copy button visibility");
    return { x, y };
  }
  if (action === "copied") {
    const text = await wait(() => one("[role=status]", panel)?.innerText, "clipboard receipt");
    check(/已复制诊断摘要|Diagnostics summary copied/.test(text), "clipboard write " + text);
    return summary(detail).value;
  }
  throw Error("Unknown action");
}

function verify(raw, [name, code, stage, outcome], unconfirmed) {
  const summary = JSON.parse(raw);
  assert(Number.isSafeInteger(summary.elapsedMs) && summary.elapsedMs >= 0 && summary.elapsedMs < 60000);
  if (name === "Timeout") assert(summary.elapsedMs >= 4500);
  if (name === "Cancel") assert(summary.elapsedMs >= 450);
  assert.deepEqual(summary, {
    schemaVersion: 1, pluginId, capabilityId: "fixture." + name.toLowerCase(), packageVersion: "0.1.0",
    stage, elapsedMs: summary.elapsedMs, outcome, code, completionUnconfirmed: unconfirmed,
  });
  assert.doesNotMatch(raw, /MARKER|Sample|private|Users|输出完整|[\\/:]\//);
  return summary;
}

// Check only a digest after the app itself reports that the synthetic text was copied.
function verifyClipboard(raw) {
  const script = [
    "$ErrorActionPreference='Stop'",
    "$value=(Get-Clipboard -Raw).Replace([string][char]13, '')",
    "[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($value)))",
  ].join(";");
  const digest = execFileSync("pwsh.exe", ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, encoding: "utf8", timeout: 12000 }).trim().toLowerCase();
  assert.equal(digest, createHash("sha256").update(raw).digest("hex"));
}

export async function diagnostic({ command, evaluate, capture, phase }) {
  assert.equal(phase, "first");
  assert.equal(process.env.STUDIO_RUNNER_ENVIRONMENT, "github-hosted");
  assert.equal(process.env.GITHUB_EVENT_NAME, "workflow_dispatch");
  const review = await installLocal({ evaluate, capture }, pluginId);
  const checks = [];
  for (const spec of cases) {
    const [name] = spec;
    const { notice, raw, events } = await evaluate(exercise, "run", name);
    const first = verify(raw, spec, name !== "Cancel");
    await capture(name.toLowerCase() + "-notice");
    const finalText = first.completionUnconfirmed ? await evaluate(exercise, "confirm", name) : raw;
    const final = verify(finalText, spec, false);
    assert.deepEqual(final, { ...first, completionUnconfirmed: false });
    const point = await evaluate(exercise, "copy", name);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    }
    assert.equal(await evaluate(exercise, "copied", name), finalText);
    verifyClipboard(finalText);
    await capture(name.toLowerCase() + "-copied");
    checks.push({ notice, events, first, final, copied: true });
    console.log("Verified synthetic diagnostic", final.code, final.elapsedMs, "ms");
  }
  assert(await evaluate(exercise, "run", "Echo"));
  return { phase, review, checks, followingEcho: true };
}
