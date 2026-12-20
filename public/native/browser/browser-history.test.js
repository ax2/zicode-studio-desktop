import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getByLabelText, getByRole, waitFor } from "@testing-library/dom";
import { t } from "../../i18n.js";
import { showBrowserHistory } from "./browser-history.js";
const descriptors = ["showModal", "close"].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]);
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value() { this.open = false; this.dispatchEvent(new Event("close")); } });
});
afterEach(() => {
  document.body.replaceChildren(); vi.restoreAllMocks();
  for (const [name, descriptor] of descriptors) { if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor); else delete HTMLDialogElement.prototype[name]; }
});
const visit = id => ({ id, url: `https://example.org/${id}`, title: `Page ${id}`, visitedAt: "2026-11-05T01:00:00Z" });
const idle = dialog => waitFor(() => expect(dialog.querySelector("fieldset").disabled).toBe(false));
async function open({ handle, onOpen = vi.fn() } = {}) {
  const calls = []; const invoke = vi.fn(async (command, { request }) => {
    expect(command).toBe("browser_history"); calls.push(request);
    return handle ? handle(request) : { entries: [visit(2), visit(1)], nextBefore: null, latestId: 2 };
  });
  const onClose = vi.fn(); const dialog = showBrowserHistory({ invoke, onOpen, onClose }); await idle(dialog);return { dialog, calls, onOpen, onClose };
}
it("searches literal input, pages without replacing earlier results and displays hostile titles as text", async () => {
  const h = await open({ handle: r => ({ entries: r.before ? [visit(1)] : [{ ...visit(2), title: '<img src=x onerror="alert(1)">' }], nextBefore: r.before ? null : 2, latestId: 2 }) });
  expect(h.dialog.querySelector("img")).toBeNull();
  getByRole(h.dialog, "button", { name: t("Show older visits") }).click(); await idle(h.dialog);
  expect(h.dialog.querySelectorAll('[role="listitem"]')).toHaveLength(2);expect(h.calls.at(-1).before).toBe(2);
  fireEvent.input(getByLabelText(h.dialog, t("Search browsing history")), { target: { value: "%_" } }); fireEvent.submit(h.dialog.querySelector("form")); await idle(h.dialog);
  expect(h.calls.at(-1)).toEqual({ kind: "list", query: "%_", before: null });expect(h.dialog.querySelectorAll('[role="listitem"]')).toHaveLength(1);
});
it("requires explicit clear confirmation and sends the displayed watermark", async () => {
  const h = await open(); getByRole(h.dialog, "button", { name: t("Clear browsing history") }).click(); await idle(h.dialog);
  expect(h.calls.every(r => r.kind === "list")).toBe(true);
  getByRole(h.dialog, "button", { name: t("Cancel") }).click(); await idle(h.dialog);expect(h.calls).toHaveLength(1);
  getByRole(h.dialog, "button", { name: t("Clear browsing history") }).click(); await idle(h.dialog);
  getByRole(h.dialog, "button", { name: t("Confirm clear history") }).click(); await idle(h.dialog);
  expect(h.calls).toContainEqual({ kind: "clear", throughId: 2 });expect(h.dialog.textContent).toContain(t("Browsing history cleared"));
});
it("keeps keyboard search focused and gives clear confirmation a safe default", async () => {
  const h = await open();
  const search = getByLabelText(h.dialog, t("Search browsing history"));
  const clear = getByRole(h.dialog, "button", { name: t("Clear browsing history") });
  expect(document.activeElement).toBe(search);
  fireEvent.input(search, { target: { value: "Page" } });
  fireEvent.submit(h.dialog.querySelector("form"));
  await idle(h.dialog);
  expect(document.activeElement).toBe(search);
  expect(h.calls.at(-1).query).toBe("Page");
  fireEvent.input(search, { target: { value: "" } });
  search.dispatchEvent(new Event("search"));
  await idle(h.dialog);
  expect(h.calls.at(-1).query).toBe("");
  clear.focus();
  clear.click();
  await idle(h.dialog);
  const cancel = getByRole(h.dialog, "button", { name: t("Cancel") });
  expect(document.activeElement).toBe(cancel);
  cancel.click();
  await idle(h.dialog);
  expect(document.activeElement).toBe(clear);
  expect(h.calls.every(request => request.kind === "list")).toBe(true);
});
it("removes only the selected visit and preserves the search", async () => {
  const h = await open(); fireEvent.input(getByLabelText(h.dialog, t("Search browsing history")), { target: { value: "Page" } }); fireEvent.submit(h.dialog.querySelector("form")); await idle(h.dialog);
  getByRole(h.dialog, "button", { name: `${t("Remove visit")}: Page 1` }).click(); await idle(h.dialog);
  expect(h.calls).toContainEqual({ kind: "remove", id: 1 });expect(h.calls.at(-1)).toEqual({ kind: "list", query: "Page", before: null });
});
it("uses the unfiltered page returned by a successful visit deletion", async () => {
  const h = await open({ handle: request => request.kind === "remove"
    ? { entries: [visit(1)], nextBefore: null, latestId: 1 }
    : { entries: [visit(2), visit(1)], nextBefore: null, latestId: 2 } });
  getByRole(h.dialog, "button", { name: `${t("Remove visit")}: Page 2` }).click();
  await idle(h.dialog);
  expect(h.calls.map(request => request.kind)).toEqual(["list", "remove"]);
  expect(h.dialog.querySelector('[data-visit-id="2"]')).toBeNull();
  expect(h.dialog.querySelector('[data-visit-id="1"]')).not.toBeNull();
  expect(getByRole(h.dialog, "status").textContent).toBe(t("History visit removed"));
});

it.each(["remove", "clear"])("remembers a successful %s while filtered history refresh fails", async kind => {
  let applied = false;
  let rejectRefresh = false;
  const refreshed = kind === "clear" ? [visit(3)] : [visit(1)];
  const h = await open({ handle: request => {
    if (request.kind === kind) {
      applied = true;
      rejectRefresh = true;
      return { entries: [visit(3)], nextBefore: null, latestId: 3 };
    }
    if (rejectRefresh) {
      rejectRefresh = false;
      throw Error("History refresh unavailable");
    }
    return { entries: applied ? refreshed : [visit(2), visit(1)],
      nextBefore: null, latestId: applied ? 3 : 2 };
  } });
  const { dialog } = h;
  const search = getByRole(dialog, "searchbox");
  fireEvent.input(search, { target: { value: "Page" } });
  fireEvent.submit(dialog.querySelector("form"));
  await idle(dialog);
  const clear = getByRole(dialog, "button", { name: t("Clear browsing history") });
  if (kind === "clear") {
    clear.click();
    await idle(dialog);
    getByRole(dialog, "button", { name: t("Confirm clear history") }).click();
  } else {
    getByRole(dialog, "button", { name: `${t("Remove visit")}: Page 2` }).click();
  }
  await idle(dialog);
  expect(dialog.querySelector('[data-visit-id="2"]')).toBeNull();
  expect(dialog.querySelector('[data-visit-id="3"]')).toBeNull();
  expect(Boolean(dialog.querySelector('[data-visit-id="1"]'))).toBe(kind === "remove");
  expect(dialog.querySelector(".browser-history-confirm").hidden).toBe(true);
  expect(clear.disabled).toBe(kind === "clear");
  expect(getByRole(dialog, "status").textContent).toContain(t(kind === "clear" ? "Browsing history cleared" : "History visit removed"));
  expect(getByRole(dialog, "status").textContent).toContain("History refresh unavailable");
  expect(search.value).toBe("Page");
  getByRole(dialog, "button", { name: t("Refresh history") }).click();
  await idle(dialog);
  expect(h.calls.filter(request => request.kind !== "list")).toEqual([kind === "clear"
    ? { kind: "clear", throughId: 2 } : { kind: "remove", id: 2 }]);
  expect(h.calls.at(-1)).toEqual({ kind: "list", query: "Page", before: null });
  expect(dialog.querySelector('[data-visit-id="3"]') !== null).toBe(kind === "clear");
});

it("keeps the manager and records on failed navigation, then closes after actual success", async () => {
  const onOpen = vi.fn().mockRejectedValueOnce(Error("Blocked test")).mockResolvedValueOnce(); const h = await open({ onOpen });
  getByRole(h.dialog, "button", { name: `${t("Open visited page")}: Page 2` }).click(); await idle(h.dialog);
  expect(h.dialog.open).toBe(true);expect(h.dialog.textContent).toContain("Blocked test");expect(h.onClose).not.toHaveBeenCalled();
  getByRole(h.dialog, "button", { name: `${t("Open visited page")}: Page 2` }).click(); await waitFor(() => expect(h.onClose).toHaveBeenCalledOnce());
  expect(h.calls.every(r => r.kind === "list")).toBe(true);
});
it("can open successive history results in the background without closing the search", async () => {
  const h = await open();
  for (const id of [2, 1]) {
    getByRole(h.dialog, "button", { name: `${t("Open in background tab")}: Page ${id}` }).click();
    await idle(h.dialog);
    expect(h.onOpen).toHaveBeenLastCalledWith(visit(id), { background: true });
    expect(getByRole(h.dialog, "status").textContent).toBe(t("Opened in a background tab"));
  }
  expect(h.dialog.open).toBe(true);
  expect(h.onClose).not.toHaveBeenCalled();
  expect(h.calls).toHaveLength(1);
});
it("retains rows when deletion fails and still permits closing during a pending read", async () => {
  const h = await open({ handle: r => { if (r.kind !== "list") throw Error("Storage failed"); return { entries: [visit(1)], nextBefore: null, latestId: 1 }; } });
  getByRole(h.dialog, "button", { name: `${t("Remove visit")}: Page 1` }).click(); await idle(h.dialog);expect(h.dialog.textContent).toContain("Storage failed");expect(h.dialog.querySelectorAll('[role="listitem"]')).toHaveLength(1);
  const onClose = vi.fn(); const slow = showBrowserHistory({ invoke: () => new Promise(() => {}), onClose });
  getByRole(slow, "button", { name: t("Close") }).click();expect(onClose).toHaveBeenCalledOnce();expect(slow.isConnected).toBe(false);
});


it.each(["native cancel", "search Escape"])("discards only the clear review through %s and preserves filtered history", async path => {
  const history = await open();
  const { dialog } = history;
  const search = getByLabelText(dialog, t("Search browsing history"));
  fireEvent.input(search, { target: { value: "Page" } });
  fireEvent.submit(dialog.querySelector("form"));
  await idle(dialog);
  const clear = getByRole(dialog, "button", { name: t("Clear browsing history") });
  clear.click();
  await idle(dialog);
  const review = dialog.querySelector(".browser-history-confirm");
  const apply = getByRole(review, "button", { name: t("Confirm clear history") });
  if (path === "search Escape") {
    search.focus();
    fireEvent.keyDown(search, { key: "Escape" });
  } else {
    const cancel = new Event("cancel", { cancelable: true });
    if (dialog.dispatchEvent(cancel)) dialog.close();
  }
  expect(dialog.open).toBe(true);
  expect(review.hidden).toBe(true);
  expect(document.activeElement).toBe(clear);
  expect(search.value).toBe("Page");
  expect(dialog.querySelectorAll('[role="listitem"]')).toHaveLength(2);
  clear.click();
  await idle(dialog);
  apply.click();
  expect(history.calls).toHaveLength(2);
  getByRole(review, "button", { name: t("Cancel") }).click();
  const close = new Event("cancel", { cancelable: true });
  if (dialog.dispatchEvent(close)) dialog.close();
  expect(dialog.open).toBe(false);
  expect(history.onClose).toHaveBeenCalledOnce();
});


it("keeps paging and row updates on the displayed query when a newer search fails", async () => {
  const previous = "invoice $&_%";
  let newerReads = 0;
  let removed = false;
  const row = (id, title) => ({ ...visit(id), title });
  const history = await open({ handle: request => {
    if (request.kind === "remove") { removed = true; return null; }
    if (request.query === "newsletter") {
      if (request.before === null && ++newerReads === 1) throw Error("Search temporarily unavailable");
      return { entries: [row(9, "Newsletter")], nextBefore: null, latestId: 12 };
    }
    return { entries: request.before ? [row(3, "Earlier invoice")] : [row(removed ? 8 : 12, removed ? "Second invoice" : "Latest invoice")],
      nextBefore: request.before ? null : 6, latestId: 12 };
  } });
  const { dialog, calls } = history;
  const query = getByRole(dialog, "searchbox");
  const submit = async value => {
    fireEvent.input(query, { target: { value } });
    fireEvent.submit(dialog.querySelector("form"));
    await idle(dialog);
  };
  await submit(previous);
  await submit("newsletter");
  expect(getByRole(dialog, "status").textContent).toBe("Search temporarily unavailable");
  expect(dialog.querySelector('[data-visit-id="12"]')).not.toBeNull();

  getByRole(dialog, "button", { name: t("Show older visits") }).click();
  await idle(dialog);
  expect(calls.at(-1)).toEqual({ kind: "list", query: previous, before: 6 });
  expect(dialog.querySelector('[data-visit-id="3"]')).not.toBeNull();
  expect(dialog.querySelector('[data-visit-id="9"]')).toBeNull();
  const filter = dialog.querySelector(".browser-history-filter");
  expect(filter.hidden).toBe(false);
  expect(filter.textContent).toContain(previous);

  getByRole(dialog, "button", { name: t("Remove visit") + ": Latest invoice" }).click();
  await idle(dialog);
  expect(calls.at(-2)).toEqual({ kind: "remove", id: 12 });
  expect(calls.at(-1)).toEqual({ kind: "list", query: previous, before: null });
  expect(dialog.querySelector('[data-visit-id="8"]')).not.toBeNull();
  expect(filter.hidden).toBe(false);

  getByRole(dialog, "button", { name: t("Refresh history") }).click();
  await idle(dialog);
  expect(calls.at(-1)).toEqual({ kind: "list", query: "newsletter", before: null });
  expect(dialog.querySelectorAll("[data-visit-id]")).toHaveLength(1);
  expect(dialog.querySelector('[data-visit-id="9"]')).not.toBeNull();
  expect(filter.hidden).toBe(true);
});

it("identifies previously unfiltered history after a failed search", async () => {
  const { dialog } = await open({ handle: request => {
    if (request.query) throw Error("Unavailable");
    return { entries: [visit(1)], nextBefore: null, latestId: 1 };
  } });
  fireEvent.input(getByRole(dialog, "searchbox"), { target: { value: "new filter" } });
  fireEvent.submit(dialog.querySelector("form"));
  await idle(dialog);
  const filter = dialog.querySelector(".browser-history-filter");
  expect(filter?.hidden).toBe(false);
  expect(filter.textContent).toBe(t("Showing unfiltered history."));
});


it("does not offer paging or clearing before the first successful history read", async () => {
  const { dialog, calls } = await open({ handle: () => { throw Error("History unavailable"); } });
  expect(getByRole(dialog, "status").textContent).toBe("History unavailable");
  expect(dialog.querySelector(".browser-history-filter").hidden).toBe(true);
  expect(getByRole(dialog, "button", { name: t("Clear browsing history") }).disabled).toBe(true);
  expect(dialog.querySelector(".browser-history-content > button").hidden).toBe(true);
  expect(calls).toEqual([{ kind: "list", query: "", before: null }]);
});
it("combines local days, exact hostname and query, pages and resets an empty result without opening tabs", async () => {
  const { dialog, calls, onOpen } = await open({ handle: request => {
    if (request.filters?.host && !request.before) return { entries: [visit(9)], nextBefore: 9, latestId: 10 };
    if (request.before) return { entries: [visit(2)], nextBefore: null, latestId: 10 };
    if (request.filters) return { entries: [], nextBefore: null, latestId: 10 };
    return { entries: [{ ...visit(10), url: "https://EXAMPLE.org:8443/?next=https://other.test" }], nextBefore: null, latestId: 10 };
  } });
  getByRole(dialog, "searchbox").value = " docs ";
  getByLabelText(dialog, t("Visited from")).value = "2026-01-01";
  getByLabelText(dialog, t("Visited through")).value = "2026-01-15";
  const click = async name => { getByRole(dialog, "button", { name }).click(); await idle(dialog); };
  await click(t("Same site") + ": example.org");
  const filters = { from: "2026-01-01", to: "2026-01-15", host: "example.org" };
  expect(calls.at(-1)).toEqual({ kind: "list", query: "docs", before: null, filters });
  await click(t("Show older visits"));
  expect(calls.at(-1)).toEqual({ kind: "list", query: "docs", before: 9, filters });
  expect(dialog.querySelectorAll("[data-visit-id]")).toHaveLength(2);
  await click(t("Remove site filter") + ": example.org");
  expect(calls.at(-1)).toEqual({ kind: "list", query: "docs", before: null, filters: { from: filters.from, to: filters.to } });
  expect(dialog.querySelectorAll("[data-visit-id]")).toHaveLength(0);
  await click(t("Reset filters"));
  expect(calls.at(-1)).toEqual({ kind: "list", query: "", before: null });
  expect(dialog.querySelector("[data-visit-id='10']")).not.toBeNull();
  expect(onOpen).not.toHaveBeenCalled();
});
it("rejects reversed day ranges without changing the displayed page", async () => {
  const { dialog, calls } = await open();
  getByLabelText(dialog, t("Visited from")).value = "2026-02-01";
  getByLabelText(dialog, t("Visited through")).value = "2026-01-31";
  fireEvent.submit(dialog.querySelector("form"));
  await idle(dialog);
  expect(getByRole(dialog, "status").textContent).toBe(t("Start date must not follow end date."));
  expect(calls).toHaveLength(1);
  expect(dialog.querySelectorAll("[data-visit-id]")).toHaveLength(2);
});
it("keeps the displayed date and hostname for paging after a failed filter change", async () => {
  const { dialog, calls } = await open({ handle: request => {
    if (request.filters?.to) throw Error("Unavailable");
    return { entries: [visit(request.before ? 1 : 3)], nextBefore: request.before ? null : 3, latestId: 3 };
  } });
  getByLabelText(dialog, t("Visited from")).value = "2026-01-01";
  getByRole(dialog, "button", { name: t("Same site") + ": example.org" }).click();
  await idle(dialog);
  getByLabelText(dialog, t("Visited through")).value = "2026-05-01";
  fireEvent.submit(dialog.querySelector("form"));
  await idle(dialog);
  expect(dialog.querySelector(".browser-history-filter").textContent).toContain("example.org");
  getByRole(dialog, "button", { name: t("Show older visits") }).click();
  await idle(dialog);
  expect(calls.at(-1)).toEqual({ kind: "list", query: "", before: 3,
    filters: { from: "2026-01-01", host: "example.org" } });
  expect(dialog.querySelectorAll("[data-visit-id]")).toHaveLength(2);
});
