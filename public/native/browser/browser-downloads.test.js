import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getByRole, queryByRole } from "@testing-library/dom";
import { t } from "../../i18n.js";
import { showBrowserDownloads } from "./browser-downloads.js";
const descriptors = ["showModal", "close"].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]);
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value() { this.open = false; this.dispatchEvent(new Event("close")); } });
});
afterEach(() => {
  document.querySelectorAll("dialog").forEach(d => { d.close(); }); document.body.replaceChildren(); vi.useRealTimers(); vi.restoreAllMocks();
  for (const [name, descriptor] of descriptors) { if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor); else delete HTMLDialogElement.prototype[name]; }
});
const item = (id, state = "waiting", received = 0) => ({ id, name: `<img src=x onerror=alert(1)>-${id}.txt`, url: "https://example.org/file", state, received, total: 100, path: null });
const page = entries => ({ entries, nextBefore: null, directory: "C:\\Downloads" });
const tick = () => vi.advanceTimersByTimeAsync(0);
it("does not approve automatically, preserves the focused row during progress, and saves only the clicked identity", async () => {
  let state = "waiting", received = 0;
  const calls = []; const invoke = vi.fn(async (_, { request }) => {
    calls.push(request);
    if (request.kind === "downloadSave") { state = "downloading"; return null; }
    return page([item("one", state, received)]);
  });
  const dialog = showBrowserDownloads({ invoke }); await tick();
  expect(calls).toEqual([{ kind: "downloads", before: null }]); expect(dialog.querySelector("img")).toBeNull();
  getByRole(dialog, "button", { name: t("Save to Downloads") }).click(); await tick();
  expect(calls).toContainEqual({ kind: "downloadSave", id: "one" });
  const row = dialog.querySelector('[data-download-id="one"]'); const cancel = getByRole(row, "button", { name: t("Cancel download") }); cancel.focus();
  received = 54; await vi.advanceTimersByTimeAsync(500);
  expect(dialog.querySelector('[data-download-id="one"]')).toBe(row); expect(document.activeElement).toBe(cancel);
  expect(row.querySelector("progress").value).toBe(54); expect(row.textContent).toContain("54 B / 100 B");
});
it("keeps download history and the explicit chooser usable when the default folder is unavailable", async () => {
  const unavailable = "Downloads folder is unavailable. Choose a save location instead.";
  const requests = [];
  const invoke = vi.fn(async (_, { request }) => {
    requests.push(request);
    if (request.kind === "downloadSave") throw Error(unavailable);
    if (request.kind === "downloadChoose") return null;
    return { ...page([item("new"), item("completed", "completed", 100)]), directory: null };
  });
  const dialog = showBrowserDownloads({ invoke });
  await tick();
  const waiting = dialog.querySelector('[data-download-id="new"]');
  const completed = dialog.querySelector('[data-download-id="completed"]');
  expect(completed.textContent).toContain(t("Download complete"));
  expect(dialog.textContent).toContain(t(unavailable));
  expect(dialog.textContent).not.toContain(t("Default download location") + ": null");
  const save = getByRole(waiting, "button", { name: t("Save to Downloads") });
  const choose = getByRole(waiting, "button", { name: t("Choose save location") });
  save.click();
  await tick();
  expect(getByRole(dialog, "status").textContent).toBe(t(unavailable));
  expect(requests.filter(({ kind }) => kind === "downloadChoose")).toHaveLength(0);
  choose.click();
  await tick();
  expect(requests).toContainEqual({ kind: "downloadChoose", id: "new" });
  expect(dialog.querySelector('[data-download-id="new"]')).toBe(waiting);
  expect(waiting.textContent).toContain(t("Waiting to save"));
  expect(dialog.querySelector('[data-download-id="completed"]')).toBe(completed);
});

it("pauses and continues the same live download without replacing its row or progress", async () => {
  let state = "downloading";
  const calls = [];
  const invoke = async (_, { request }) => {
    calls.push(request);
    if (request.kind === "downloadPause") { state = "paused"; return null; }
    if (request.kind === "downloadResume") { state = "downloading"; return null; }
    return page([{ ...item("one", state, 54), canResume: state === "paused" }, item("old", "interrupted", 10)]);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const row = dialog.querySelector('[data-download-id="one"]');
  const pause = getByRole(row, "button", { name: t("Pause download") });
  pause.click(); await tick();
  expect(calls).toContainEqual({ kind: "downloadPause", id: "one" });
  expect(getByRole(row, "button", { name: t("Continue download") })).toBe(pause);
  expect(getByRole(row, "progressbar").value).toBe(54);
  expect(getByRole(row, "button", { name: t("Cancel download") })).toBeTruthy();
  expect(dialog.querySelector('[data-download-id="old"]').textContent).toContain(t("Download interrupted"));
  pause.click(); await tick();
  expect(calls).toContainEqual({ kind: "downloadResume", id: "one" });
  expect(getByRole(row, "button", { name: t("Pause download") })).toBe(pause);
});
it("continues a resumable interruption only on explicit action for the original operation", async () => {
  const interruption = "Download interrupted. You can continue it.";
  const original = { ...item("original", "paused", 25), canResume: true, error: interruption };
  const replacement = item("replacement", "waiting", 15);
  const failed = { ...item("failed", "failed", 10), canResume: false };
  let resumed = false;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.kind === "downloadResume") {
      resumed = true;
      return null;
    }
    return page([resumed ? item("original", "downloading", 25) : original, replacement, failed]);
  });
  const dialog = showBrowserDownloads({ invoke });
  await tick();
  const row = id => dialog.querySelector(`[data-download-id="${id}"]`);
  const actions = () => invoke.mock.calls.map(([, { request }]) => request)
    .filter(request => request.kind !== "downloads");
  expect(row("original").textContent).toContain(t(interruption));
  expect(getByRole(row("original"), "progressbar").value).toBe(25);
  expect(row("failed").querySelectorAll("button:not([hidden])")).toHaveLength(1);
  expect(actions()).toEqual([]);
  getByRole(row("original"), "button", { name: t("Continue download") }).click();
  await tick();
  expect(actions()).toEqual([{ kind: "downloadResume", id: "original" }]);
  expect(row("original").textContent).not.toContain(t(interruption));
  expect(getByRole(row("replacement"), "button", { name: t("Save to Downloads") })).toBeTruthy();
});
it.each([0, 25])("shows stalled progress (%i bytes) and keeps retry approval separate", async received => {
  const stale = "No recent progress. Cancel to try again.";
  const needsSave = "Confirm where to save this download, or cancel it.";
  let original = { ...item("original", "downloading", received), stalled: true };
  let waiting = item("resumed", "waiting", 62);
  const deliberate = item("deliberate");
  const calls = [];
  const dialog = showBrowserDownloads({ invoke: async (_, { request }) => {
    calls.push(request);
    if (request.kind === "downloadSave") {
      waiting = { ...waiting, state: "downloading" };
      return null;
    }
    return page([original, waiting, deliberate]);
  } });
  await tick();
  const row = id => dialog.querySelector('[data-download-id="' + id + '"]');
  expect(row("original").textContent).toContain(t(stale));
  expect(row("original").textContent).toContain(`${received} B / 100 B`);
  expect(getByRole(row("original"), "button", { name: t("Cancel download") })).toBeTruthy();
  expect(row("resumed").textContent).toContain("62 B / 100 B");
  expect(row("resumed").textContent).toContain(t(needsSave));
  expect(row("deliberate").textContent).not.toContain(t(needsSave));
  expect(calls).toEqual([{ kind: "downloads", before: null }]);

  original = { ...original, received: 35, stalled: false };
  await vi.advanceTimersByTimeAsync(500);
  expect(row("original").textContent).not.toContain(t(stale));
  getByRole(row("resumed"), "button", { name: t("Save to Downloads") }).click();
  await tick();
  expect(calls.filter(request => request.kind.startsWith("download") && request.kind !== "downloads"))
    .toEqual([{ kind: "downloadSave", id: "resumed" }]);
  expect(row("resumed").textContent).not.toContain(t(needsSave));
  expect(getByRole(row("deliberate"), "button", { name: t("Save to Downloads") })).toBeTruthy();
});
it("shows pending save confirmation when a stalled download has received every byte", async () => {
  const guidance = "Waiting for the browser to finish saving. You can cancel and try again.";
  let record = { ...item("one", "downloading", 100), stalled: true, path: "C:/fixture/complete.txt" };
  const invoke = vi.fn(async () => page([record]));
  const dialog = showBrowserDownloads({ invoke });
  await tick();
  const row = getByRole(dialog, "listitem");
  expect(row.textContent).toContain(t(guidance));
  expect(row.textContent).not.toContain(t("Download complete"));
  expect(getByRole(row, "progressbar").value).toBe(100);
  expect(getByRole(row, "button", { name: t("Cancel download") })).toBeTruthy();
  expect(queryByRole(row, "button", { name: t("Show in File Explorer") })).toBeNull();

  record = { ...record, state: "completed", stalled: false };
  await vi.advanceTimersByTimeAsync(500);
  expect(row.textContent).not.toContain(t(guidance));
  expect(getByRole(row, "button", { name: t("Show in File Explorer") })).toBeTruthy();
  expect(invoke.mock.calls.map(([, { request }]) => request.kind)).toEqual(["downloads", "downloads", "downloadCheckFile"]);
});

it("keeps an unconfirmed cancellation actionable until the original operation stops", async () => {
  const warning = "The browser has not confirmed that the download stopped. You can try cancelling again.";
  let original = { ...item("original", "downloading", 25), partialPath: "C:/fixture/old.partial" };
  const replacement = { ...item("replacement", "completed", 100), path: "C:/fixture/new.txt" };
  const calls = [];
  const dialog = showBrowserDownloads({ invoke: async (_, { request }) => {
    if (request.kind === "downloads") return page([original, replacement]);
    if (request.kind === "downloadCheckFile") return true;
    calls.push(request);
    if (calls.length === 1) throw Error("Could not cancel download");
    original = { ...original, error: warning };
    return null;
  } });
  await tick();
  const row = id => dialog.querySelector(`[data-download-id="${id}"]`);
  const cancel = getByRole(row("original"), "button", { name: t("Cancel download") });
  cancel.click();
  await tick();
  expect(getByRole(dialog, "status").textContent).toContain("Could not cancel download");
  expect(getByRole(row("original"), "button", { name: t("Cancel download") })).toBe(cancel);
  cancel.click();
  await tick();
  expect(calls).toEqual([
    { kind: "downloadCancel", id: "original" },
    { kind: "downloadCancel", id: "original" },
  ]);
  expect(getByRole(dialog, "status").textContent).toBe("");
  expect(row("original").textContent).toContain(t(warning));
  expect(row("original").querySelectorAll("button:not([hidden])")).toHaveLength(2);
  expect(getByRole(row("original"), "button", { name: t("Cancel download") })).toBe(cancel);
  expect(row("replacement").textContent).toContain(t("Download complete"));

  original = item("original", "cancelled", 25);
  await vi.advanceTimersByTimeAsync(500);
  expect(row("original").textContent).toContain(t("Download cancelled"));
  expect(row("original").textContent).not.toContain(t(warning));
  expect(getByRole(row("original"), "button", { name: t("Remove from list") })).toBeTruthy();
  expect(row("replacement").textContent).toContain(t("Download complete"));
});

it.each([
  ["stalled", { stalled: true }],
  ["unconfirmed cancellation", { error: "The browser has not confirmed that the download stopped. You can try cancelling again." }],
])("returns to the original tab for %s without changing downloads", async (_, recovery) => {
  const source = { id: "source-tab" };
  const other = { id: "other-tab" };
  const original = { ...item("original", "downloading", 25), tab: source.id, ...recovery };
  const retry = { ...item("retry", "waiting", 25), tab: source.id, url: original.url };
  const healthy = { ...item("healthy", "downloading", 25), tab: other.id, url: original.url };
  const unavailable = { ...original, id: "unavailable", tab: "closed-tab" };
  const invoke = vi.fn(async () => page([original, retry, healthy, unavailable]));
  const onSwitchTab = vi.fn(async () => true);
  const onClose = vi.fn();
  const dialog = showBrowserDownloads({ invoke, getDownloadTab: id => [source, other].find(tab => tab.id === id), onSwitchTab, onClose });
  await tick();
  const row = id => dialog.querySelector(`[data-download-id="${id}"]`);
  const label = t("Switch to download tab");
  const switchTab = getByRole(row("original"), "button", { name: label });
  const visibleSwitches = [...dialog.querySelectorAll("button")].filter(node => !node.hidden && node.textContent === label);
  expect(visibleSwitches).toEqual([switchTab]);
  const closeGuide = t("If it still won’t stop, switch to the download tab and close it.");
  expect(row("unavailable").textContent).not.toContain(closeGuide);
  if (recovery.error) expect(row("original").textContent).toContain(closeGuide);
  expect(getByRole(row("retry"), "button", { name: t("Save to Downloads") })).toBeTruthy();
  switchTab.click();
  await tick();
  expect(onSwitchTab).toHaveBeenCalledExactlyOnceWith(source);
  expect(onClose).toHaveBeenCalledExactlyOnceWith(source.id);
  expect(invoke.mock.calls.map(([, { request }]) => request.kind)).toEqual(["downloads"]);
});

it.each(["event", "poll"])("clears a cancel command error when the same download is confirmed cancelled by %s", async source => {
  const active = { ...item("original", "downloading", 25), name: "synthetic.txt", url: "https://fixture.invalid/file" };
  const replacement = { ...active, id: "replacement", state: "waiting" };
  const cancelled = { ...active, state: "cancelled" };
  let original = active;
  let other = { ...active, id: "other" };
  let emit, rejectCancel;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.kind === "downloadCancel") return new Promise((_, reject) => { rejectCancel = reject; });
    return page([original, replacement, other]);
  });
  const dialog = showBrowserDownloads({ invoke, subscribe: listener => { emit = listener; } });
  await tick();
  const originalRow = dialog.querySelector('[data-download-id="original"]');
  const replacementRow = dialog.querySelector('[data-download-id="replacement"]');
  const cancel = getByRole(originalRow, "button", { name: t("Cancel download") });
  const status = getByRole(dialog, "status");

  cancel.focus();
  cancel.click();
  if (source === "event") {
    original = cancelled;
    emit(cancelled);
  }
  rejectCancel(Error("Could not cancel download"));
  await tick();

  if (source === "poll") {
    expect(status.textContent).toBe("Could not cancel download");
    other = { ...other, state: "cancelled" };
    emit(other);
    expect(status.textContent).toBe("Could not cancel download");
    expect(getByRole(originalRow, "button", { name: t("Cancel download") })).toBe(cancel);
    original = cancelled;
    await vi.advanceTimersByTimeAsync(500);
  }

  expect(originalRow.textContent).toContain(t("Download cancelled"));
  expect(status.textContent).toBe("");
  expect(document.activeElement).toBe(getByRole(originalRow, "button", { name: t("Remove from list") }));
  getByRole(replacementRow, "button", { name: t("Save to Downloads") }).click();
  await tick();
  expect(invoke.mock.calls.map(([, { request }]) => request).filter(request => request.kind !== "downloads")).toEqual([
    { kind: "downloadCancel", id: "original" },
    { kind: "downloadSave", id: "replacement" },
  ]);
});

it("shows a closed tab download as interrupted and preserves the separately completed download", async () => {
  const warning = "The tab was closed before the browser confirmed that the download stopped.";
  const partialPath = "C:/fixture/old.partial";
  const closed = { ...item("closed", "interrupted", 25), canResume: false, error: warning, partialPath };
  const completed = { ...item("completed", "completed", 100), path: "C:/fixture/finished.txt" };
  const dialog = showBrowserDownloads({ invoke: async () => page([closed, completed]) });
  await tick();
  const row = dialog.querySelector('[data-download-id="closed"]');
  expect(row.textContent).toContain(t("Download interrupted"));
  expect(row.textContent).toContain(t(warning));
  expect(row.textContent).toContain(partialPath);
  expect(row.querySelectorAll("button:not([hidden])")).toHaveLength(1);
  expect(getByRole(row, "button", { name: t("Remove from list") })).toBeTruthy();
  expect(getByRole(dialog.querySelector('[data-download-id="completed"]'), "button",
    { name: t("Show in File Explorer") })).toBeTruthy();
});

it("explains how to start a new download after restart while keeping approval on the new request", async () => {
  const guidance = "This download can’t be resumed after Studio closes. Return to the page that started it, download again, and choose where to save when prompted.";
  const previous = { ...item("lost", "interrupted", null), error: "Studio closed before this download finished" };
  const anotherInterruption = { ...item("failed-before-restart", "interrupted"), error: "Interrupted" };
  const cancelled = item("cancelled", "cancelled");
  const completed = { ...item("completed", "completed"), path: "C:/fixture/complete.txt" };
  let entries = [previous, anotherInterruption, cancelled, completed];
  const invoke = vi.fn(async () => ({ ...page(entries) }));
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const row = id => dialog.querySelector('[data-download-id="' + id + '"]');
  expect(row("lost").textContent).toContain(t(guidance));
  expect(row("lost").querySelector("a")).toBeNull();
  expect(getByRole(row("lost"), "button", { name: t("Remove from list") })).toBeTruthy();
  expect(row("lost").querySelectorAll("button:not([hidden])")).toHaveLength(1);
  for (const id of ["failed-before-restart", "cancelled", "completed"]) {
    expect(row(id).textContent).not.toContain(t(guidance));
  }
  expect(invoke.mock.calls.map(([, options]) => options.request)).toEqual([
    { kind: "downloads", before: null },
    { kind: "downloadCheckFile", id: "completed" },
  ]);

  entries = [item("new"), ...entries];
  await vi.advanceTimersByTimeAsync(500);
  expect(row("new").textContent).not.toContain(t(guidance));
  getByRole(row("new"), "button", { name: t("Save to Downloads") }).click(); await tick();
  expect(invoke.mock.calls.map(([, options]) => options.request).filter(request => !["downloads", "downloadCheckFile"].includes(request.kind)))
    .toEqual([{ kind: "downloadSave", id: "new" }]);
});
it("retains errors and permits retry/cancel after a rejected save", async () => {
  const calls = []; const invoke = async (_, { request }) => {
    calls.push(request);
    if (request.kind === "downloadChoose") throw Error("Location unavailable");
    return page([item("two")]);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  getByRole(dialog, "button", { name: t("Choose save location") }).click(); await tick();
  expect(dialog.textContent).toContain("Location unavailable");
  getByRole(dialog, "button", { name: t("Cancel download") }).click(); await tick();
  expect(calls).toContainEqual({ kind: "downloadCancel", id: "two" });
});

it.each([true, false])("shows an action error only when its download remains in the search (visible: %s)", async visible => {
  let fail;
  const calls = [];
  const records = [
    { ...item("first", "failed", 25), name: "shared.txt", canResume: false },
    { ...item("replacement", "waiting", 60), name: "shared.txt" },
    { ...item("unrelated"), name: "different.txt", url: "https://example.org/unrelated" },
  ];
  const invoke = async (_, { request }) => {
    if (request.kind === "downloads") {
      return page(records.filter(record => record.name.includes(request.query ?? "")));
    }
    calls.push(request);
    if (calls.length === 1) return new Promise((_, reject) => { fail = reject; });
    return null;
  };
  const dialog = showBrowserDownloads({ invoke });
  await tick();
  const row = id => dialog.querySelector(`[data-download-id="${id}"]`);
  const choose = () => getByRole(row("replacement"), "button", { name: t("Choose save location") });
  choose().click();
  const search = getByRole(dialog, "searchbox");
  const searchFor = query => {
    search.value = query;
    search.focus();
    search.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  };
  searchFor(visible ? "shared" : "different");
  fail(Error("Download file picker unavailable"));
  await tick();

  expect(getByRole(dialog, "status").textContent).toBe(visible ? t("Download file picker unavailable") : "");
  expect(document.activeElement).toBe(search);
  expect(Boolean(row("replacement"))).toBe(visible);
  expect(calls).toEqual([{ kind: "downloadChoose", id: "replacement" }]);

  if (!visible) { searchFor("shared"); await tick(); }
  choose().click();
  await tick();
  expect(calls).toEqual([{ kind: "downloadChoose", id: "replacement" }, { kind: "downloadChoose", id: "replacement" }]);
  expect(row("first").textContent).toContain(t("Download failed"));
});
it("serializes polling, ignores late responses after close and stops polling", async () => {
  let resolve; const invoke = vi.fn(() => new Promise(done => { resolve = done; }));
  const onClose = vi.fn(); const dialog = showBrowserDownloads({ invoke, onClose });
  await vi.advanceTimersByTimeAsync(3000); expect(invoke).toHaveBeenCalledOnce();
  getByRole(dialog, "button", { name: t("Close") }).click(); resolve(page([item("late")])); await tick();
  await vi.advanceTimersByTimeAsync(3000); expect(invoke).toHaveBeenCalledOnce();
  expect(dialog.isConnected).toBe(false); expect(dialog.querySelector('[data-download-id="late"]')).toBeNull(); expect(onClose).toHaveBeenCalledOnce();
});
it("keeps older pages while refreshing current downloads and exposes interrupted partial files", async () => {
  const invoke = async (_, { request }) => request.before ? page([{ ...item("old", "interrupted"), partialPath: "C:\\Downloads\\partial.txt", error: "Interrupted" }]) : { ...page([item("new")]), nextBefore: 10 };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  getByRole(dialog, "button", { name: t("Show older downloads") }).click(); await tick();
  await vi.advanceTimersByTimeAsync(500);
  expect(dialog.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  expect(dialog.textContent).toContain("C:\\Downloads\\partial.txt"); expect(dialog.textContent).toContain(t("Download interrupted"));
  expect(getByRole(dialog, "button", { name: t("Save to Downloads") })).toBeTruthy();
});

it("removes only ended records after host confirmation and keeps errors retryable", async () => {
  let entries = [item("done", "completed"), item("busy", "downloading")], reject = true;
  const calls = [];
  const invoke = async (_, { request }) => {
    calls.push(request);
    if (request.kind === "downloadRemove") {
      if (reject) throw Error("History unavailable");
      entries = entries.filter(v => v.id !== request.id); return null;
    }
    return page(entries);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const remove = getByRole(dialog, "button", { name: t("Remove from list") });
  expect(remove.title).toBe(t("Remove this record; keep the downloaded file"));
  remove.click(); await tick();
  expect(dialog.textContent).toContain("History unavailable");
  expect(dialog.querySelector('[data-download-id="done"]')).not.toBeNull();
  reject = false; remove.focus(); remove.click(); await tick();
  expect(calls).toContainEqual({ kind: "downloadRemove", id: "done" });
  expect(dialog.querySelector('[data-download-id="done"]')).toBeNull();
  expect(dialog.querySelector('[data-download-id="busy"]')).not.toBeNull();
  expect(document.activeElement).toBe(getByRole(dialog, "button", { name: t("Close") }));
});
it("ignores a pre-removal poll arriving after removal", async () => {
  let resolve, count = 0;
  const invoke = async (_, { request }) => {
    if (request.kind === "downloadRemove") return null;
    count++;
    if (count === 2) return new Promise(done => { resolve = done; });
    return page(count === 1 ? [item("gone", "cancelled")] : []);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  await vi.advanceTimersByTimeAsync(500);
  getByRole(dialog, "button", { name: t("Remove from list") }).click(); await tick();
  resolve(page([item("gone", "cancelled")])); await tick();
  await vi.advanceTimersByTimeAsync(500);
  expect(dialog.querySelector('[data-download-id="gone"]')).toBeNull();
  expect(dialog.querySelector('.browser-downloads-list > p').hidden).toBe(false);
});

it("does not poll while removal is awaiting host confirmation", async () => {
  let complete, removed = false, lists = 0;
  const invoke = async (_, { request }) => {
    if (request.kind === "downloadRemove") {
      await new Promise(done => { complete = done; }); removed = true; return null;
    }
    lists++; return page(removed ? [] : [item("ended", "failed")]);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  getByRole(dialog, "button", { name: t("Remove from list") }).click();
  await vi.advanceTimersByTimeAsync(1000);
  expect(lists).toBe(1);
  expect(dialog.querySelector('[data-download-id="ended"]')).not.toBeNull();
  complete(); await tick();
  expect(lists).toBe(2);
  expect(dialog.querySelector('[data-download-id="ended"]')).toBeNull();
});

it("inserts new downloads in host order while keeping focus and the older-page cursor", async () => {
  let entries = [item("first", "downloading")], cursor = null;
  const requests = [];
  const invoke = async (_, { request }) => {
    requests.push(request);
    if (request.before === 100) return { ...page([item("old", "completed")]), nextBefore: 50 };
    if (request.before === 50) return page([item("oldest", "completed")]);
    return { ...page(entries), nextBefore: cursor };
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const ids = () => [...dialog.querySelectorAll("[data-download-id]")].map(row => row.dataset.downloadId);
  const first = dialog.querySelector('[data-download-id="first"]');
  const cancel = getByRole(first, "button", { name: t("Cancel download") });
  cancel.focus();
  entries = [item("new"), item("first", "downloading", 25)];
  cursor = 100;
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(["new", "first"]);
  expect(dialog.querySelector('[data-download-id="first"]')).toBe(first);
  expect(document.activeElement).toBe(cancel);
  expect(first.querySelector("progress").value).toBe(25);
  const more = getByRole(dialog, "button", { name: t("Show older downloads") });
  more.click(); await tick();
  entries = [item("latest"), ...entries]; cursor = 101;
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(["latest", "new", "first", "old"]);
  more.click(); await tick();
  expect(requests.filter(request => request.before !== null).map(request => request.before)).toEqual([100, 50]);
  expect(ids()).toEqual(["latest", "new", "first", "old", "oldest"]);
  expect(more.hidden).toBe(true);
});

it("uses the latest download search for polling and older pages, ignoring a stale result", async () => {
  let finishFirstSearch;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.query === "first") return new Promise(resolve => { finishFirstSearch = resolve; });
    if (request.query === "报告%_") {
      return request.before ? page([item("older", "completed")]) : { ...page([item("match", "completed")]), nextBefore: 42 };
    }
    return page([item("original", "completed")]);
  });
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const input = getByRole(dialog, "searchbox", { name: t("Search downloads") });
  const search = getByRole(dialog, "button", { name: t("Search"), exact: true });
  const ids = () => [...dialog.querySelectorAll("[data-download-id]")].map(row => row.dataset.downloadId);
  input.value = "first"; search.click(); await tick();
  input.value = "报告%_"; search.click();
  finishFirstSearch(page([item("stale", "completed")])); await tick();
  expect(ids()).toEqual(["match"]);
  getByRole(dialog, "button", { name: t("Show older downloads") }).click(); await tick();
  expect(invoke).toHaveBeenCalledWith("browser_control", { request: { kind: "downloads", before: 42, query: "报告%_" } });
  await vi.advanceTimersByTimeAsync(500);
  expect(ids()).toEqual(["match", "older"]);
  input.value = ""; search.click(); await tick();
  expect(ids()).toEqual(["original"]);
});

it("clears recovered polling failures without erasing an unsuccessful user action", async () => {
  let offline = true;
  const invoke = async (_, { request }) => {
    if (request.kind === "downloadChoose") throw Error("Location unavailable");
    if (offline) throw Error("Download list unavailable");
    return page([item("one")]);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const status = getByRole(dialog, "status");
  expect(status.textContent).toBe("Download list unavailable");
  offline = false; await vi.advanceTimersByTimeAsync(500);
  expect(status.textContent).toBe("");
  getByRole(dialog, "button", { name: t("Choose save location") }).click(); await tick();
  expect(status.textContent).toBe("Location unavailable");
  offline = true; await vi.advanceTimersByTimeAsync(500);
  expect(status.textContent).toBe("Location unavailable");
  offline = false; await vi.advanceTimersByTimeAsync(500);
  expect(status.textContent).toBe("Location unavailable");
  getByRole(dialog, "button", { name: t("Save to Downloads") }).click(); await tick();
  expect(status.textContent).toBe("");
});

it("moves focus from a hidden download action to the next available action", async () => {
  let state = "waiting";
  const invoke = async (_, { request }) => {
    if (request.kind === "downloadSave") state = "downloading";
    if (request.kind === "downloadCancel") state = "cancelled";
    return page([item("focus", state)]);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const save = getByRole(dialog, "button", { name: t("Save to Downloads") });
  save.focus(); save.click(); await tick();
  expect(document.activeElement).toBe(getByRole(dialog, "button", { name: t("Pause download") }));
  const cancel = getByRole(dialog, "button", { name: t("Cancel download") });
  cancel.focus(); cancel.click(); await tick();
  expect(document.activeElement).toBe(getByRole(dialog, "button", { name: t("Remove from list") }));
});

it("moves focus when polling completes a download but leaves unrelated focus alone", async () => {
  let state = "downloading";
  const invoke = async () => page([{ ...item("focus", state), path: "C:\\Downloads\\focus.txt" }]);
  const dialog = showBrowserDownloads({ invoke }); await tick();
  getByRole(dialog, "button", { name: t("Cancel download") }).focus();
  state = "completed"; await vi.advanceTimersByTimeAsync(500);
  expect(document.activeElement).toBe(getByRole(dialog, "button", { name: t("Show in File Explorer") }));
  const search = getByRole(dialog, "searchbox"); search.focus();
  state = "failed"; await vi.advanceTimersByTimeAsync(500);
  expect(document.activeElement).toBe(search);
});

it("restores a blurred action after failure without overriding a deliberate focus change", async () => {
  let finish;
  const invoke = async (_, { request }) => {
    if (request.kind === "downloadChoose") return new Promise((_, reject) => { finish = () => reject(Error("Location unavailable")); });
    return page([item("focus")]);
  };
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const choose = getByRole(dialog, "button", { name: t("Choose save location") });
  choose.focus(); choose.click(); choose.blur();
  finish(); await tick();
  expect(document.activeElement).toBe(choose);
  choose.click();
  const search = getByRole(dialog, "searchbox"); search.focus();
  finish(); await tick();
  expect(document.activeElement).toBe(search);
});

it("keeps an older active row current when it leaves the first history page", async () => {
  let emit = () => {}, finish, reads = 0;
  const unsubscribe = vi.fn();
  const invoke = async () => {
    reads++;
    if (reads === 2) return new Promise(resolve => { finish = resolve; });
    return page([item("new", "completed"), item("older", "downloading", 40)]);
  };
  const dialog = showBrowserDownloads({ invoke, subscribe: listener => { emit = listener; return unsubscribe; } });
  await tick();
  const row = dialog.querySelector('[data-download-id="older"]');
  getByRole(row, "button", { name: t("Cancel download") }).focus();
  await vi.advanceTimersByTimeAsync(500);
  emit(item("older", "cancelled", 40));
  expect(row.textContent).toContain(t("Download cancelled"));
  expect(document.activeElement).toBe(getByRole(row, "button", { name: t("Remove from list") }));
  finish(page([item("new", "completed")])); await tick();
  expect(dialog.querySelector('[data-download-id="older"]')).toBe(row);
  expect(row.textContent).toContain(t("Download cancelled"));
  dialog.close(); expect(unsubscribe).toHaveBeenCalledOnce();
  emit(item("older", "downloading", 90));
  expect(row.textContent).toContain(t("Download cancelled"));
});

it("does not regress a live update with an older list response or reinsert removed rows", async () => {
  let emit = () => {}, finish, reads = 0;
  const invoke = async (_, { request }) => {
    if (request.kind === "downloadRemove") return null;
    reads++;
    if (reads === 2) return new Promise(resolve => { finish = resolve; });
    return page(reads === 1 ? [item("one", "downloading", 10)] : []);
  };
  const dialog = showBrowserDownloads({ invoke, subscribe: listener => { emit = listener; } }); await tick();
  await vi.advanceTimersByTimeAsync(500);
  emit(item("one", "completed", 100));
  finish(page([item("one", "downloading", 20)])); await tick();
  expect(dialog.textContent).toContain(t("Download complete"));
  getByRole(dialog, "button", { name: t("Remove from list") }).click(); await tick();
  emit(item("one", "completed", 100));
  emit(item("outside-query", "waiting"));
  expect(dialog.querySelectorAll('[role="listitem"]')).toHaveLength(0);
});

it("applies the latest event to a row first returned by a pending page", async () => {
  let emit, finish;
  const invoke = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const dialog = showBrowserDownloads({ invoke, subscribe: listener => { emit = listener; } });
  emit(item("first", "downloading", 54));
  emit(item("first", "cancelled", 54));
  emit(item("outside-query", "completed", 100));
  expect(dialog.querySelectorAll('[role="listitem"]')).toHaveLength(0);
  finish(page([item("first"), item("separate")]));
  await tick();
  const first = dialog.querySelector('[data-download-id="first"]');
  expect(first.textContent).toContain(t("Download cancelled"));
  expect(first.textContent).toContain("54 B / 100 B");
  expect(first.querySelectorAll("button:not([hidden])")).toHaveLength(1);
  expect(getByRole(first, "button", { name: t("Remove from list") })).toBeTruthy();
  expect(dialog.querySelector('[data-download-id="outside-query"]')).toBeNull();
  expect(getByRole(dialog.querySelector('[data-download-id="separate"]'), "button", { name: t("Save to Downloads") })).toBeTruthy();
  expect(invoke).toHaveBeenCalledOnce();
});

it("reloads the latest search immediately when the user returns to the pending keyword", async () => {
  let finishOldSearch;
  let matchingReads = 0;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.query !== "invoice") return page([]);
    if (++matchingReads === 1) return new Promise(resolve => { finishOldSearch = resolve; });
    return page([item("fresh-invoice", "completed")]);
  });
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const input = getByRole(dialog, "searchbox");
  const search = getByRole(dialog, "button", { name: t("Search"), exact: true });
  const apply = value => { input.value = value; search.click(); };
  apply("invoice"); await tick();
  apply("statement");
  apply("invoice");
  expect(matchingReads).toBe(1);
  finishOldSearch(page([item("old-invoice", "completed")]));
  await tick();
  expect(matchingReads).toBe(2);
  expect(dialog.querySelector('[data-download-id="old-invoice"]')).toBeNull();
  expect(dialog.querySelector('[data-download-id="fresh-invoice"]')).toBeTruthy();
});

it("shows loading, retrieval failure and a confirmed empty download search as different states", async () => {
  let settle;
  const invoke = vi.fn(() => new Promise((resolve, reject) => { settle = { resolve, reject }; }));
  const dialog = showBrowserDownloads({ invoke });
  const list = getByRole(dialog, "list");
  expect(list.getAttribute("aria-busy")).toBe("true");
  expect(list.textContent).toBe(t("Loading…"));
  settle.resolve(page([])); await tick();
  expect(list.getAttribute("aria-busy")).toBe("false");
  expect(list.textContent).toBe(t("No downloads yet"));
  const input = getByRole(dialog, "searchbox");
  input.value = "invoice";
  getByRole(dialog, "button", { name: t("Search"), exact: true }).click();
  expect(list.getAttribute("aria-busy")).toBe("true");
  expect(list.textContent).toBe(t("Loading…"));
  settle.reject(new Error("Download history is unavailable")); await tick();
  expect(list.getAttribute("aria-busy")).toBe("false");
  expect(list.querySelector("p").hidden).toBe(true);
  expect(getByRole(dialog, "status").textContent).toBe("Download history is unavailable");
  await vi.advanceTimersByTimeAsync(500);
  settle.resolve(page([])); await tick();
  expect(list.textContent).toBe(t("No matching downloads"));
  expect(list.querySelector("p").hidden).toBe(false);
});


it("queues one older page during refresh and focuses the first new row", async () => {
  let finishRefresh;
  let reads = 0;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.before === 100) return page([item("older", "completed")]);
    if (++reads === 2) return new Promise(resolve => { finishRefresh = resolve; });
    return { ...page([item("recent", "completed")]), nextBefore: 100 };
  });
  const dialog = showBrowserDownloads({ invoke }); await tick();
  const more = getByRole(dialog, "button", { name: t("Show older downloads") });
  more.focus();
  await vi.advanceTimersByTimeAsync(500);
  more.click(); more.click();
  expect(invoke).toHaveBeenCalledTimes(2);
  finishRefresh({ ...page([item("recent", "completed")]), nextBefore: 100 });
  await tick();
  expect(invoke.mock.calls.filter(([, { request }]) => request.before === 100)).toHaveLength(1);
  expect(document.activeElement).toBe(dialog.querySelector('[data-download-id="older"]'));
  expect(more.hidden).toBe(true);
});

it("drops queued pagination when the download search changes", async () => {
  let finishRefresh;
  let reads = 0;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.query === "report") return page([item("report", "completed")]);
    if (++reads === 2) return new Promise(resolve => { finishRefresh = resolve; });
    return { ...page([item("recent", "completed")]), nextBefore: 100 };
  });
  const dialog = showBrowserDownloads({ invoke }); await tick();
  await vi.advanceTimersByTimeAsync(500);
  getByRole(dialog, "button", { name: t("Show older downloads") }).click();
  const search = getByRole(dialog, "searchbox");
  search.focus();
  search.value = "report";
  getByRole(dialog, "button", { name: t("Search"), exact: true }).click();
  finishRefresh({ ...page([item("recent", "completed")]), nextBefore: 100 });
  await tick();
  expect(invoke.mock.calls.every(([, { request }]) => request.before === null)).toBe(true);
  expect(dialog.querySelector('[data-download-id="report"]')).not.toBeNull();
  expect(dialog.querySelector('[data-download-id="recent"]')).toBeNull();
  expect(document.activeElement).toBe(search);
});

it("switches only to the exact available tab of a lost operation, without replaying a download", async () => {
  const firstTab = { id: "tab-one" };
  const recovery = { ...item("old", "interrupted"), tab: firstTab.id, error: "Studio closed before this download finished" };
  const entries = [
    recovery,
    { ...recovery, id: "same-url-other-tab", tab: "tab-two" },
    { ...recovery, id: "cancelled", state: "cancelled" },
    { ...recovery, id: "paused", state: "paused", canResume: true },
  ];
  const invoke = vi.fn(async () => page(entries));
  const onSwitchTab = vi.fn(async () => true), onClose = vi.fn();
  const dialog = showBrowserDownloads({ invoke, getDownloadTab: id => id === firstTab.id ? firstTab : undefined, onSwitchTab, onClose });
  await tick();
  const label = t("Switch to download tab");
  const button = getByRole(dialog.querySelector('[data-download-id="old"]'), "button", { name: label });
  expect([...dialog.querySelectorAll("button")].filter(node => !node.hidden && node.textContent === label)).toEqual([button]);
  button.click(); await tick();
  expect(onSwitchTab).toHaveBeenCalledExactlyOnceWith(firstTab);
  expect(onClose).toHaveBeenCalledExactlyOnceWith(firstTab.id);
  expect(invoke.mock.calls.map(([, { request }]) => request.kind)).toEqual(["downloads"]);
});

it("keeps the recovery guide visible if the selected download tab is no longer available", async () => {
  const target = { id: "closed-tab" };
  let live = target;
  const invoke = vi.fn(async () => page([{ ...item("old", "interrupted"), tab: target.id,
    error: "Studio closed before this download finished" }]));
  const dialog = showBrowserDownloads({ invoke, getDownloadTab: () => live, onSwitchTab: async tab => tab === live });
  await tick();
  const label = t("Switch to download tab");
  const button = getByRole(dialog, "button", { name: label });
  live = undefined;
  button.click(); await tick();
  expect(dialog.open).toBe(true);
  expect(getByRole(dialog, "status").textContent).toBe(t("Browser tab is no longer available"));
  expect(button.hidden).toBe(true);
  expect(dialog.textContent).toContain(t("This download can’t be resumed after Studio closes. Return to the page that started it, download again, and choose where to save when prompted."));
  expect(invoke.mock.calls.every(([, { request }]) => request.kind === "downloads")).toBe(true);
});

it("shows a missing original file and restores the same row after an explicit check", async () => {
  const original = { ...item("moved", "completed", 100), path: "C:\\Downloads\\moved.txt" };
  const sibling = { ...item("other", "completed", 100), path: "C:\\Downloads\\other.txt" };
  let originalAvailable = false;
  const invoke = vi.fn(async (_, { request }) => {
    if (request.kind === "downloadCheckFile") return request.id === original.id ? originalAvailable : true;
    return page([original, sibling]);
  });
  const dialog = showBrowserDownloads({ invoke });
  await tick();
  const moved = dialog.querySelector('[data-download-id="moved"]');
  const other = dialog.querySelector('[data-download-id="other"]');
  expect(moved.textContent).toContain(t("The downloaded file is no longer available"));
  expect(moved.textContent).toContain(original.path);
  expect(queryByRole(moved, "button", { name: t("Show in File Explorer") })).toBeNull();
  expect(getByRole(other, "button", { name: t("Show in File Explorer") })).toBeTruthy();
  await vi.advanceTimersByTimeAsync(500);
  expect(invoke.mock.calls.filter(([, { request }]) => request.kind === "downloadCheckFile")).toHaveLength(2);

  originalAvailable = true;
  getByRole(moved, "button", { name: t("Check original file") }).click();
  await tick();
  expect(getByRole(moved, "button", { name: t("Show in File Explorer") })).toBeTruthy();
  expect(moved.textContent).not.toContain(t("The downloaded file is no longer available"));
  expect(dialog.querySelector('[data-download-id="other"]')).toBe(other);
  expect(invoke).toHaveBeenLastCalledWith("browser_control", { request: { kind: "downloadCheckFile", id: "moved" } });
});
