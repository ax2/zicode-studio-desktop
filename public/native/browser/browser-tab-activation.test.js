import { afterEach, expect, it, vi } from "vitest";
import { waitFor } from "@testing-library/dom";
import { setupBrowserApp } from "./browser-app.js";
import { t } from "../../i18n.js";

let app;
afterEach(async () => { await app?.canDeactivate(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const tab = id => ({ id, url: `https://example.org/${id}`, title: `Page ${id}`, zoom: 1, muted: false });
async function mount(closedTabs = [], restoredDocument = null) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 50, y: 80, width: 900, height: 600 });
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  let session = { revision: 1, tabs: [tab("a"), tab("b")], activeTab: "a", closedTabs };
  let visible = null, emit;
  const views = new Set(), requests = [];
  const hooks = { openLocalPdf: async () => null, save: async () => {}, create: async () => {}, present: async () => {}, savePdf: async () => ({}), printPage: async () => {}, navigate: async () => {},
    developerTools: async () => {}, pageSettings: async () => ({ zoom: 1, muted: false }), findStart: async () => ({}), findStatus: async () => ({ active: 1, count: 2 }) };
  const invoke = async (name, args, options) => {
    if (name === "browser_take_pdf_drop") {
      requests.push({ kind: "takeDrop", ...args });
      return hooks.takeDrop(args.id);
    }
    if (name === "browser_open_dropped_pdf") {
      const id = options.headers["x-studio-pdf-tab"];
      requests.push({ kind: "openDroppedPdf", tab: id, payload: args });
      views.add(id);
      return { url: "https://studio-local-pdf.invalid/id/document.pdf", name: "说明.pdf" };
    }
    if (name === "browser_get_state") return { startupMode: "browser", session: structuredClone(session) };
    if (name === "browser_save_session") {
      await hooks.save(); expect(args.expectedRevision).toBe(session.revision);
      session = { ...session, revision: session.revision + 1, tabs: args.tabs, activeTab: args.activeTab };
      return structuredClone(session);
    }
    if (name === "browser_control") {
      const r = args.request; requests.push(r);
      if (r.kind === "status") {
        if (!restoredDocument) return { surfaceRevision: 0, tabs: [] };
        views.add("a");
        // The existing view can finish loading while its startup snapshot is in flight.
        emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: restoredDocument });
        return { surfaceRevision: 0, tabs: [tab("a")] };
      }
      if (r.kind === "openLocalPdf") {
        const pdf = await hooks.openLocalPdf(r.tab);
        if (pdf) {
          views.add(r.tab);
          emit({ kind: "navigationFinished", tab: r.tab, success: true, documentRevision: `${r.tab}:1` });
          emit({ kind: "pdfDocument", tab: r.tab, documentRevision: `${r.tab}:1` });
        }
        return pdf;
      }
      if (r.kind === "create") {
        await hooks.create();
        views.add(r.tabId);
        emit({ kind: "navigationFinished", tab: r.tabId, success: true, documentRevision: `${r.tabId}:1` });
      }
      if (r.kind === "close") views.delete(r.tab);
      if (r.kind === "savePdf") return hooks.savePdf();
      if (r.kind === "printPage") return hooks.printPage();
      if (r.kind === "navigate") return hooks.navigate();
      if (r.kind === "openDeveloperTools") return hooks.developerTools();
      if (r.kind === "pageSettings") return hooks.pageSettings();
      if (r.kind === "findStart") return hooks.findStart();
      if (r.kind === "findStatus") return hooks.findStatus();
      if (r.kind === "hide") visible = null;
      if (r.kind === "present") { await hooks.present(); visible = r.tab; }
    }
    return {};
  };
  const root = document.createElement("main"); document.body.append(root);
  const listen = async (_name, callback) => { emit = payload => callback({ payload }); };
  app = setupBrowserApp({ invoke, listen }); app.renderContent(root);
  await waitFor(() => expect(visible).toBe("a"));
  return { root, hooks, requests, views, emit, saved: () => structuredClone(session), visible: () => visible,
    selected: () => root.querySelector('[aria-selected="true"]').closest("[data-browser-tab-id]").dataset.browserTabId,
    select: id => root.querySelector(`[data-browser-tab-id="${id}"] [role=tab]`).click(),
    add: () => root.querySelector(".browser-tab-strip > button").click(),
    status: () => root.querySelector('.browser-footer > [role="status"]').textContent };
}
it("marks only restored session tabs, including lazily opened ones", async () => {
  const h = await mount();
  const creations = () => h.requests.filter(request => request.kind === "create");
  expect(creations()).toEqual([expect.objectContaining({ tabId: "a", restore: true })]);
  h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
  expect(creations().at(-1)).toEqual(expect.objectContaining({ tabId: "b", restore: true }));
  h.add();
  await waitFor(() => expect(creations()).toHaveLength(3));
  expect(creations().at(-1)).toEqual(expect.objectContaining({ url: "about:blank" }));
  expect(creations().at(-1)).not.toHaveProperty("restore");
});
it("keeps the current document and page search during a delayed or failed selection, then retries", async () => {
  const h = await mount(); let fail;
  h.root.querySelector(".browser-address").dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  expect(h.root.querySelector(".browser-find").hidden).toBe(false);
  const before = h.saved(); h.requests.length = 0;
  h.hooks.save = () => new Promise((_, reject) => { fail = reject; });
  h.select("b"); await waitFor(() => expect(fail).toBeTypeOf("function"));
  expect(h.visible()).toBe("a"); expect(h.selected()).toBe("a"); expect(h.saved()).toEqual(before);
  fail(Error("Storage busy")); await waitFor(() => expect(h.status()).toBe("Storage busy"));
  expect(h.selected()).toBe("a"); expect(h.visible()).toBe("a");
  expect(h.root.querySelector(".browser-find").hidden).toBe(false);
  expect(h.requests.filter(r => ["hide", "present", "close"].includes(r.kind))).toEqual([]);
  h.hooks.save = async () => {}; h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
  expect(h.selected()).toBe("b"); expect(h.saved().activeTab).toBe("b"); expect(h.status()).toBe("");
  expect(h.root.querySelector(".browser-find").hidden).toBe(true);
});
it("opens PDF search from the browser menu and Ctrl+F and restores HTML navigation on the next document", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const findEntry = menu.querySelector(".browser-find-open");
  const find = h.root.querySelector(".browser-find");
  const input = find.querySelector("input");
  const next = find.querySelector(`[aria-label="${t("Next match")}"]`);
  h.emit({ kind: "pdfDocument", tab: "a", documentRevision: "a:1" });
  menu.open = true;
  findEntry.click();
  expect(find.hidden).toBe(false);
  expect(next.hidden).toBe(true);
  expect(document.activeElement).toBe(input);
  input.value = "PDF body";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => expect(h.requests).toContainEqual({ kind: "findStart", tab: "a", text: "PDF body", caseSensitive: false }));
  await waitFor(() => expect(find.querySelector("[role=status]").textContent).toBe(`1 / 2 · ${t("First PDF match")}`));

  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await waitFor(() => expect(h.requests).toContainEqual({ kind: "findStop", tab: "a" }));
  h.root.querySelector(".browser-address").dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("");

  h.emit({ kind: "navigationStarted", tab: "a" });
  expect(find.hidden).toBe(true);
  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  h.emit({ kind: "pdfDocument", tab: "a", documentRevision: "a:1" });
  h.root.querySelector(".browser-address").dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  expect(find.hidden).toBe(false);
  expect(next.hidden).toBe(false);
});

it("keeps pending PDF matches and unrelated focus when classification arrives for the same document", async () => {
  const h = await mount();
  let complete;
  h.hooks.findStart = () => new Promise(resolve => { complete = resolve; });
  const address = h.root.querySelector(".browser-address");
  address.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, bubbles: true }));
  const find = h.root.querySelector(".browser-find");
  const input = find.querySelector("input");
  input.value = "Before classification";
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await waitFor(() => expect(complete).toBeTypeOf("function"));
  try {
    address.focus();
    h.emit({ kind: "pdfDocument", tab: "a", documentRevision: "a:1" });
    expect(find.hidden).toBe(false);
    expect(input.value).toBe("Before classification");
    expect(document.activeElement).toBe(address);
  } finally { complete({}); }
  await waitFor(() => expect(find.querySelector("[role=status]").textContent).toBe(`1 / 2 · ${t("First PDF match")}`));
  expect(h.requests.some(r => r.kind === "findStop" || r.kind === "focusPage")).toBe(false);
});

it("opens a selected local PDF in a transient tab and leaves normal navigation, storage and cancellation intact", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const open = () => { menu.open = true; menu.querySelector(".browser-open-local-pdf").click(); };
  const before = h.saved();
  h.hooks.openLocalPdf = vi.fn(async () => null);
  open();
  await waitFor(() => expect(h.hooks.openLocalPdf).toHaveBeenCalledOnce());
  await waitFor(() => expect(document.activeElement).toBe(menu.querySelector("summary")));
  expect(h.selected()).toBe("a");
  expect(h.visible()).toBe("a");
  expect(h.saved()).toEqual(before);

  const pdfUrl = "https://studio-local-pdf.invalid/fixture/document.pdf";
  h.hooks.openLocalPdf = vi.fn(async tab => ({ tab, url: pdfUrl, name: "Synthetic document.pdf" }));
  open();
  await waitFor(() => expect(h.hooks.openLocalPdf).toHaveBeenCalledOnce());
  const id = h.hooks.openLocalPdf.mock.calls[0][0];
  await waitFor(() => expect(h.visible()).toBe(id));
  expect(h.selected()).toBe(id);
  const row = h.root.querySelector(`[data-browser-tab-id="${id}"]`);
  expect(row.querySelector('[role="tab"]').title).toBe("Synthetic document.pdf");
  expect(h.root.querySelector(".browser-address").value).toBe("");
  expect(h.root.querySelector(".browser-read").disabled).toBe(true);
  expect(h.saved().tabs).toEqual(before.tabs);
  expect(h.saved().activeTab).toBe("a");
  expect(h.saved().closedTabs).toEqual(before.closedTabs);
  expect(JSON.stringify(h.saved())).not.toMatch(/studio-local-pdf|Synthetic document/);
  menu.open = true;
  menu.querySelector('[data-i18n-text="Save page PDF to Downloads"]').click();
  await waitFor(() => expect(h.status()).toBe(t("Studio exports are unavailable for local PDFs.")));
  expect(h.requests.some(request => request.kind === "savePdf" && request.tab === id)).toBe(false);

  const publicUrl = "https://example.org/ordinary-from-pdf";
  const address = h.root.querySelector(".browser-address");
  address.focus();
  address.value = publicUrl;
  address.dispatchEvent(new Event("input", { bubbles: true }));
  address.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await waitFor(() => expect(h.saved().tabs.some(tab => tab.url === publicUrl)).toBe(true));
  expect(h.requests.some(request => request.kind === "navigate" && request.tab === id)).toBe(false);
  expect(h.views.has(id)).toBe(true);

  h.select(id);
  await waitFor(() => expect(h.visible()).toBe(id));
  h.root.querySelector(`[data-browser-tab-id="${id}"] .browser-tab-close`).click();
  await waitFor(() => expect(h.views.has(id)).toBe(false));
  expect(h.saved().closedTabs).toEqual(before.closedTabs);
});

it("prints the loaded local PDF once across chrome, the active native shortcut and the menu", async () => {
  const h = await mount();
  const url = "https://studio-local-pdf.invalid/print-fixture/document.pdf";
  h.hooks.openLocalPdf = vi.fn(async tab => ({ tab, url, name: "Print fixture.pdf" }));
  const menu = h.root.querySelector(".browser-options");
  menu.open = true;
  menu.querySelector(".browser-open-local-pdf").click();
  await waitFor(() => expect(h.hooks.openLocalPdf).toHaveBeenCalledOnce());
  const id = h.hooks.openLocalPdf.mock.calls[0][0];
  await waitFor(() => expect(h.visible()).toBe(id));

  const press = () => h.root.querySelector(".browser-address").dispatchEvent(new KeyboardEvent("keydown", {
    key: "p", ctrlKey: true, cancelable: true, bubbles: true,
  }));
  const nativePrint = tab => h.emit({ kind: "shortcut", action: "print", tab });
  const printRequests = () => h.requests.filter(request => request.kind === "printPage");
  const queued = Promise.withResolvers();
  h.hooks.printPage = vi.fn().mockReturnValueOnce(queued.promise).mockResolvedValue(undefined);

  h.emit({ kind: "navigationStarted", tab: id });
  h.emit({ kind: "navigationFinished", tab: id, success: true, documentRevision: `${id}:2` });
  nativePrint("a");
  expect(press()).toBe(false);
  expect(h.status()).toBe(t("Wait for the current page to finish loading"));
  expect(printRequests()).toEqual([]);
  h.emit({ kind: "pdfDocument", tab: id, documentRevision: `${id}:2` });

  nativePrint(id);
  await waitFor(() => expect(h.hooks.printPage).toHaveBeenCalledOnce());
  expect(press()).toBe(false);
  menu.open = true;
  menu.querySelector('[data-i18n-text="Print page…"]').click();
  queued.resolve();
  h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
  const expected = { kind: "printPage", tab: id, expectedUrl: url, expectedDocumentRevision: `${id}:2` };
  expect(printRequests()).toEqual([expected]);

  h.select(id);
  await waitFor(() => expect(h.visible()).toBe(id));
  expect(press()).toBe(false);
  await waitFor(() => expect(printRequests()).toEqual([expected, expected]));
  expect(h.selected()).toBe(id);
});

it("shows the viewer toolbar fallback when Studio cannot print a local PDF", async () => {
  const h = await mount();
  const url = "https://studio-local-pdf.invalid/print-fixture/document.pdf";
  h.hooks.openLocalPdf = vi.fn(async tab => ({ tab, url, name: "Print fixture.pdf" }));
  const menu = h.root.querySelector(".browser-options");
  menu.open = true;
  menu.querySelector(".browser-open-local-pdf").click();
  await waitFor(() => expect(h.hooks.openLocalPdf).toHaveBeenCalledOnce());
  const id = h.hooks.openLocalPdf.mock.calls[0][0];
  await waitFor(() => expect(h.visible()).toBe(id));
  h.emit({ kind: "navigationFinished", tab: id, success: true, documentRevision: `${id}:2` });
  h.emit({ kind: "pdfDocument", tab: id, documentRevision: `${id}:2` });
  const fallback = "Use the Print button in the PDF viewer toolbar.";
  h.hooks.printPage = vi.fn(async () => { throw new Error(fallback); });
  h.emit({ kind: "shortcut", action: "print", tab: id });
  await waitFor(() => expect(h.status()).toBe(t(fallback)));
  expect(h.hooks.printPage).toHaveBeenCalledOnce();
  expect(h.selected()).toBe(id);
  expect(h.visible()).toBe(id);
});

it("opens one local PDF picker from browser chrome or the active native tab", async () => {
  const h = await mount();
  const address = h.root.querySelector(".browser-address");
  const menu = h.root.querySelector(".browser-options");
  const menuAction = menu.querySelector(".browser-open-local-pdf");
  const press = overrides => address.dispatchEvent(new KeyboardEvent("keydown", {
    key: "o", ctrlKey: true, cancelable: true, bubbles: true, ...overrides,
  }));
  const nativeOpen = tab => h.emit({ kind: "shortcut", tab, action: "openLocalPdf" });
  let cancel;
  const pick = vi.fn(() => new Promise(resolve => { cancel = resolve; }));
  h.hooks.openLocalPdf = pick;

  for (const modifiers of [{shiftKey: true}, {altKey: true}, {metaKey: true}, {isComposing: true}, {keyCode: 229}]) {
    expect(press(modifiers)).toBe(true);
  }
  const modal = document.createElement("dialog");
  modal.open = true;
  modal.getClientRects = () => [{width: 200, height: 150}];
  document.body.append(modal);
  expect(press()).toBe(true);
  nativeOpen("a");
  modal.remove();
  nativeOpen("b");
  expect(h.requests.some(r => r.kind === "focusChrome")).toBe(false);

  const before = h.saved();
  address.focus();
  expect(press()).toBe(false);
  await waitFor(() => expect(pick).toHaveBeenCalledOnce());
  try {
    expect(press({ repeat: true })).toBe(false);
    expect(press()).toBe(false);
    expect(press({ key: "t" })).toBe(true);
    document.body.append(modal);
    expect(press()).toBe(true);
    modal.remove();
    h.root.setAttribute("inert", "");
    expect(press()).toBe(true);
    h.root.removeAttribute("inert");
    nativeOpen("a");
    menu.open = true;
    menuAction.click();
    expect(pick).toHaveBeenCalledOnce();
    expect(h.requests.some(r => r.kind === "focusChrome")).toBe(false);
  } finally {
    cancel(null);
  }
  await waitFor(() => expect(h.requests.filter(r => r.kind === "openLocalPdf")).toHaveLength(1));
  expect(h.saved()).toEqual(before);
  await Promise.resolve();

  h.hooks.openLocalPdf = vi.fn(async () => null);
  nativeOpen("a");
  await waitFor(() => expect(h.requests).toContainEqual({ kind: "focusPage", tab: "a" }));
  expect(h.hooks.openLocalPdf).toHaveBeenCalledOnce();
  expect(h.requests.findIndex(r => r.kind === "focusChrome" && r.tab === "a"))
    .toBeLessThan(h.requests.findLastIndex(r => r.kind === "openLocalPdf"));
  expect(h.saved()).toEqual(before);
  expect(h.visible()).toBe("a");
  expect(menuAction.getAttribute("aria-keyshortcuts")).toBe("Control+o");
  expect(menuAction.dataset.shortcut).toBe("Ctrl+O");
});

it("updates an open zoom menu as PDF classification arrives and rejects older settings", async () => {
  const h = await mount();
  let completeOldSettings;
  h.hooks.pageSettings = vi.fn()
    .mockResolvedValue({ zoom: 1.25, muted: false, pdfDocument: false })
    .mockImplementationOnce(() => new Promise(resolve => { completeOldSettings = resolve; }));
  const menu = h.root.querySelector(".browser-options");
  const controls = menu.querySelector(".browser-page-controls");
  const zoom = controls.querySelector(".browser-zoom-row");
  const guidance = controls.querySelector('[data-i18n-text="Use the PDF toolbar for zoom."]');
  menu.open = true;
  await waitFor(() => expect(completeOldSettings).toBeTypeOf("function"));
  try {
    h.emit({ kind: "pdfDocument", tab: "a", documentRevision: "a:1" });
    expect(zoom.hidden).toBe(true);
    expect(guidance.hidden).toBe(false);
  } finally { completeOldSettings({ zoom: 2, muted: true, pdfDocument: false }); }
  await waitFor(() => expect(controls.disabled).toBe(false));
  expect(zoom.hidden).toBe(true);
  expect(guidance.hidden).toBe(false);

  h.emit({ kind: "navigationStarted", tab: "a" });
  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  await waitFor(() => expect(zoom.hidden).toBe(false));
  expect(zoom.querySelectorAll("button")[1].textContent).toBe("125%");
  h.emit({ kind: "pdfDocument", tab: "a", documentRevision: "a:1" });
  expect(guidance.hidden).toBe(true);
  expect(zoom.hidden).toBe(false);
});

it("settles the export status layout before printing and keeps tab activation responsive", async () => {
  const h = await mount();
  const preparing = t("Preparing page PDF…");
  HTMLElement.prototype.getBoundingClientRect.mockImplementation(() => ({
    x: 50, y: 80, width: 399, height: h.status() === preparing ? 576 : 600,
  }));
  const menu = h.root.querySelector(".browser-options");
  const save = [...menu.querySelectorAll("button")].find(button => button.textContent === t("Save page PDF to Downloads"));
  let finish;
  h.hooks.savePdf = () => new Promise((_, reject) => { finish = reject; });
  menu.open = true;
  save.click();
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(h.status()).toBe(preparing);
  const requestIndex = h.requests.findIndex(request => request.kind === "savePdf");
  expect(h.requests[requestIndex]).toEqual({ kind: "savePdf", tab: "a", expectedUrl: "https://example.org/a", expectedDocumentRevision: "a:1" });
  expect(h.requests.slice(0, requestIndex).filter(request => request.kind === "present").at(-1).bounds.height).toBe(576);
  h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
  finish(Error("Browser page changed"));
  await waitFor(() => expect(h.status()).toBe(t("Browser page changed")));
  expect(h.selected()).toBe("b");
});
it.each([
  ["Print page…", "printPage"],
  ["Save page PDF to Downloads", "savePdf"],
  ["Save viewport PNG to Downloads", "saveScreenshot"],
])("keeps %s bound to the document selected before a same-address reload", async (label, kind) => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const entry = [...menu.querySelectorAll("button")].find(button => button.textContent === t(label));
  menu.open = true;
  entry.click();
  h.emit({ kind: "navigationStarted", tab: "a" });
  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  await waitFor(() => expect(h.status()).toBe(t("Browser page changed")));
  expect(h.requests.filter(request => request.kind === kind)).toEqual([]);

  menu.open = true;
  entry.click();
  await waitFor(() => expect(h.requests.filter(request => request.kind === kind)).toEqual([
    { kind, tab: "a", expectedUrl: tab("a").url, expectedDocumentRevision: "a:2" },
  ]));
});

it("keeps keyboard focus reachable when a print menu request fails", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const trigger = menu.querySelector("summary");
  const entry = menu.querySelector('[data-i18n-text="Print page…"]');
  let fail;
  h.hooks.printPage = () => new Promise((_, reject) => { fail = reject; });
  const printFromMenu = () => {
    menu.open = true;
    entry.focus();
    entry.click();
  };

  printFromMenu();
  expect(menu.open).toBe(false);
  expect(document.activeElement).toBe(trigger);
  await waitFor(() => expect(fail).toBeTypeOf("function"));
  const address = h.root.querySelector(".browser-address");
  address.focus();
  fail(Error("Fixture print unavailable"));
  await waitFor(() => expect(h.status()).toBe("Fixture print unavailable"));
  expect(document.activeElement).toBe(address);

  h.hooks.printPage = async () => {};
  printFromMenu();
  await waitFor(() => expect(h.requests.filter(request => request.kind === "printPage")).toHaveLength(2));
  expect(document.activeElement).toBe(trigger);
});

it("coalesces print requests pending across chrome and the active native page", async () => {
  const h = await mount();
  const first = Promise.withResolvers();
  h.hooks.printPage = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(undefined);
  const press = () => h.root.querySelector(".browser-address").dispatchEvent(new KeyboardEvent("keydown", {
    key: "p", ctrlKey: true, bubbles: true, cancelable: true,
  }));
  press();
  h.emit({ kind: "shortcut", action: "print", tab: "a" });
  await waitFor(() => expect(h.hooks.printPage).toHaveBeenCalledOnce());
  press();
  first.resolve();
  h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
  expect(h.requests.filter(request => request.kind === "printPage").map(request => request.tab)).toEqual(["a"]);

  press();
  await waitFor(() => expect(h.hooks.printPage).toHaveBeenCalledTimes(2));
  expect(h.requests.filter(request => request.kind === "printPage").at(-1)?.tab).toBe("b");
});

it("rechecks the document before dispatching either print shortcut", async () => {
  const h = await mount();
  h.root.querySelector(".browser-address").dispatchEvent(new KeyboardEvent("keydown", { key: "p", ctrlKey: true, bubbles: true }));
  h.emit({ kind: "navigationStarted", tab: "a" });
  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  await waitFor(() => expect(h.status()).toBe(t("Browser page changed")));
  expect(h.requests.some(request => request.kind === "printPage")).toBe(false);

  h.emit({ kind: "shortcut", action: "print", tab: "a" });
  await waitFor(() => expect(h.requests.filter(request => request.kind === "printPage")).toEqual([
    { kind: "printPage", tab: "a", expectedUrl: tab("a").url, expectedDocumentRevision: "a:2" },
  ]));
});

it("opens developer tools only from the menu for the current visible browser tab", async () => {
  const h = await mount();
  const requests = () => h.requests.filter(request => request.kind === "openDeveloperTools");
  const menu = h.root.querySelector(".browser-options");
  const entry = menu.querySelector('[data-i18n-text="Developer tools"]');
  expect(entry).not.toBeNull();
  expect(requests()).toEqual([]);

  h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
  menu.open = true;
  entry.click();
  await waitFor(() => expect(requests()).toEqual([
    { kind: "openDeveloperTools", tab: "b", expectedUrl: "https://example.org/b", expectedDocumentRevision: "b:1" },
  ]));
  expect(menu.open).toBe(false);
  expect(h.visible()).toBe("b");
  expect(h.saved().activeTab).toBe("b");
});


it("shows the DevTools target and explains loading and blank tabs without opening a window", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const entry = menu.querySelector('[data-i18n-text="Developer tools"]');
  const context = h.root.querySelector("#browser-developer-tools-context");
  expect(entry.getAttribute("aria-describedby")).toBe(context.id);
  expect(entry.disabled).toBe(false);
  expect(context.textContent).toBe("example.org");

  menu.open = true;
  h.emit({ kind: "navigationStarted", tab: "a" });
  expect(entry.disabled).toBe(true);
  expect(context.textContent).toBe(t("Wait for the current page to finish loading"));
  entry.click();
  expect(menu.open).toBe(true);
  expect(h.requests.some(r => r.kind === "openDeveloperTools")).toBe(false);

  h.emit({ kind: "navigationFinished", tab: "a", success: false });
  expect(context.textContent).toBe(t("Reload this page to use developer tools."));
  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  expect(entry.disabled).toBe(false);
  expect(context.textContent).toBe("example.org");

  menu.open = false;
  h.add();
  await waitFor(() => expect(h.saved().tabs.some(item => item.url === "about:blank")).toBe(true));
  expect(entry.disabled).toBe(true);
  expect(context.textContent).toBe(t("Open a webpage to use developer tools."));
  expect(h.requests.some(r => r.kind === "openDeveloperTools")).toBe(false);
});

it("keeps only one DevTools request pending and allows retry after an actionable failure", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const entry = menu.querySelector('[data-i18n-text="Developer tools"]');
  const context = h.root.querySelector("#browser-developer-tools-context");
  let fail;
  h.hooks.developerTools = () => new Promise((_, reject) => { fail = reject; });
  menu.open = true;
  entry.click();
  await waitFor(() => expect(fail).toBeTypeOf("function"));
  menu.open = true;
  expect(entry.disabled).toBe(true);
  expect(context.textContent).toBe(t("Opening developer tools…"));
  entry.click();
  expect(menu.open).toBe(true);
  const requests = () => h.requests.filter(r => r.kind === "openDeveloperTools");
  expect(requests()).toHaveLength(1);

  fail(Error("Synthetic WebView failure"));
  await waitFor(() => expect(entry.disabled).toBe(false));
  expect(h.status()).toBe(t("Could not open developer tools for this page."));
  expect(context.textContent).toBe("example.org");
  h.hooks.developerTools = async () => {};
  entry.click();
  await app.finishWindowWrites();
  expect(requests()).toHaveLength(2);
  expect(requests()[0]).toEqual(requests()[1]);
  expect(h.status()).toBe("");

  h.hooks.developerTools = async () => { throw Error("Browser page is not visible"); };
  entry.click();
  await waitFor(() => expect(h.status()).toBe(t("Browser page is not visible")));
  h.emit({ kind: "navigationStarted", tab: "a" });
  expect(h.status()).toBe("");
});

it("does not report a DevTools failure for the previous document after same-address navigation", async () => {
  const h = await mount();
  const entry = h.root.querySelector('.browser-options [data-i18n-text="Developer tools"]');
  let fail;
  h.hooks.developerTools = () => new Promise((_, reject) => { fail = reject; });
  entry.click();
  await waitFor(() => expect(fail).toBeTypeOf("function"));
  h.emit({ kind: "navigationStarted", tab: "a" });
  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  fail(Error("Browser page changed"));
  await waitFor(() => expect(entry.disabled).toBe(false));
  expect(h.status()).toBe("");
  expect(h.requests.filter(r => r.kind === "openDeveloperTools").map(r => r.expectedDocumentRevision)).toEqual(["a:1"]);
  h.hooks.developerTools = async () => {};
  entry.click();
  await app.finishWindowWrites();
  expect(h.requests.filter(r => r.kind === "openDeveloperTools").map(r => r.expectedDocumentRevision)).toEqual(["a:1", "a:2"]);
});

it("uses the native document revision even when the tab reloads the same address", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const entry = menu.querySelector('[data-i18n-text="Developer tools"]');
  const requests = () => h.requests.filter(request => request.kind === "openDeveloperTools");

  entry.click();
  await waitFor(() => expect(requests().map(r => r.expectedDocumentRevision)).toEqual(["a:1"]));
  h.emit({ kind: "navigationStarted", tab: "a" });
  entry.click();
  await app.finishWindowWrites();
  expect(requests()).toHaveLength(1);

  h.emit({ kind: "navigationFinished", tab: "a", success: true, documentRevision: "a:2" });
  entry.click();
  await waitFor(() => expect(requests().map(r => r.expectedDocumentRevision)).toEqual(["a:1", "a:2"]));
  expect(requests().map(r => r.expectedUrl)).toEqual(["https://example.org/a", "https://example.org/a"]);
});

it("uses the native document that finished loading during shell recovery", async () => {
  const h = await mount([], "restored:2");
  const entry = h.root.querySelector('.browser-options [data-i18n-text="Developer tools"]');
  entry.click();
  await waitFor(() => expect(h.requests).toContainEqual({
    kind: "openDeveloperTools", tab: "a", expectedUrl: "https://example.org/a", expectedDocumentRevision: "restored:2",
  }));
  expect(h.requests.some(r => r.kind === "create" && r.tabId === "a")).toBe(false);
});

it("discards developer tools actions while the browser surface is inactive", async () => {
  const h = await mount();
  const menu = h.root.querySelector(".browser-options");
  const entry = menu.querySelector('[data-i18n-text="Developer tools"]');
  h.root.setAttribute("inert", "");
  menu.open = true;
  entry.click();
  await app.canDeactivate();
  expect(h.requests.some(request => request.kind === "openDeveloperTools")).toBe(false);
});

it("does not retarget a queued developer tools action after switching tabs", async () => {
  const h = await mount();
  let completeSave;
  h.hooks.save = () => new Promise(resolve => { completeSave = resolve; });
  h.select("b");
  await waitFor(() => expect(completeSave).toBeTypeOf("function"));

  const menu = h.root.querySelector(".browser-options");
  menu.open = true;
  menu.querySelector('[data-i18n-text="Developer tools"]').click();
  completeSave();
  await waitFor(() => expect(h.visible()).toBe("b"));
  expect(h.requests.some(request => request.kind === "openDeveloperTools")).toBe(false);
});

it("drops a queued developer tools action after its tab navigates in place", async () => {
  const h = await mount();
  let finishNavigation;
  h.hooks.navigate = () => new Promise(resolve => { finishNavigation = resolve; });
  const address = h.root.querySelector(".browser-address");
  address.focus();
  address.value = "https://example.org/updated";
  address.dispatchEvent(new Event("input", { bubbles: true }));
  address.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await waitFor(() => expect(finishNavigation).toBeTypeOf("function"));

  const menu = h.root.querySelector(".browser-options");
  menu.open = true;
  menu.querySelector('[data-i18n-text="Developer tools"]').click();
  finishNavigation();
  await app.finishWindowWrites();
  expect(h.saved().activeTab).toBe("a");
  expect(h.saved().tabs[0].url).toBe("https://example.org/updated");
  expect(h.requests.some(request => request.kind === "openDeveloperTools")).toBe(false);
});

it("discards only the unsaved new view and retries without phantom tabs or closed history", async () => {
  const h = await mount(), before = h.saved(); h.requests.length = 0;
  h.hooks.save = async () => { throw Error("Storage busy"); }; h.add();
  await waitFor(() => expect(h.status()).toBe("Storage busy"));
  expect(h.saved()).toEqual(before); expect(h.selected()).toBe("a"); expect(h.visible()).toBe("a");
  expect(h.root.querySelectorAll('[role="tab"]')).toHaveLength(2); expect([...h.views]).toEqual(["a"]);
  const candidate = h.requests.find(r => r.kind === "create").tabId;
  expect(h.requests.filter(r => r.kind === "close").map(r => r.tab)).toEqual([candidate]);
  expect(h.requests.filter(r => ["hide", "present"].includes(r.kind))).toEqual([]);
  h.hooks.save = async () => {}; h.add();
  await waitFor(() => expect(h.saved().tabs).toHaveLength(3));
  await waitFor(() => expect(h.visible()).toBe(h.saved().activeTab));
  expect(h.saved().activeTab).not.toBe(candidate); expect(h.saved().closedTabs).toEqual([]);
  expect(document.activeElement).toBe(h.root.querySelector(".browser-address")); expect(h.status()).toBe("");
});
it.each(["draft", "submit", "switch", "failure", "repeat", "newer-edit"])(
  "keeps address input attached to the requested new tab: %s", async (outcome) => {
    const h = await mount();
    let settle;
    h.hooks.create = () => new Promise((resolve, reject) => { settle = [resolve, reject]; });
    h.requests.length = 0;
    h.add();
    await waitFor(() => expect(settle).toBeDefined());
    h.hooks.create = async () => {};
    const address = h.root.querySelector(".browser-address");
    const url = "https://example.org/new-destination";
    try {
      if (outcome === "repeat") h.add();
      address.focus();
      address.value = url;
      address.dispatchEvent(new Event("input", { bubbles: true }));
      address.setSelectionRange(url.length, url.length);
      if (outcome === "switch") h.select("b");
      if (outcome !== "draft") address.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      if (outcome === "newer-edit") {
        address.value = "newer unsubmitted draft";
        address.dispatchEvent(new Event("input", { bubbles: true }));
      }
    } finally {
      if (outcome === "failure") settle[1](Error("Could not create blank tab"));
      else settle[0]();
    }
    await app.finishWindowWrites();
    const navigations = h.requests.filter(request => request.kind === "navigate");
    if (outcome === "switch" || outcome === "failure") {
      expect(h.selected()).toBe(outcome === "switch" ? "b" : "a");
      expect(navigations).toEqual([]);
      if (outcome === "failure") expect(address.value).toBe(url);
    } else {
      const candidates = h.requests.filter(request => request.kind === "create");
      expect(candidates).toHaveLength(outcome === "repeat" ? 2 : 1);
      const candidate = candidates.at(-1).tabId;
      expect(h.selected()).toBe(candidate);
      expect(address.value).toBe(outcome === "newer-edit" ? "newer unsubmitted draft" : url);
      expect(navigations).toEqual(outcome === "draft" ? [] : [{ kind: "navigate", tab: candidate, url }]);
      if (outcome === "draft") expect(address.selectionStart).toBe(url.length);
    }
  },
);
it("reserves the shortcut tab while an earlier navigation is still queued", async () => {
  const h = await mount();
  const address = h.root.querySelector(".browser-address");
  const edit = value => {
    address.focus(); address.value = value;
    address.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const submit = () => address.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  const before = "https://example.org/earlier";
  const goal = "https://example.org/new-tab-only";
  let finish;
  h.hooks.navigate = () => new Promise(resolve => { finish = resolve; });
  edit(before); submit();
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  h.hooks.navigate = async () => {};
  h.hooks.create = async () => { throw Error("Create failed"); };
  h.requests.length = 0;
  try {
    address.dispatchEvent(new KeyboardEvent("keydown", { key: "t", ctrlKey: true, bubbles: true, cancelable: true }));
    edit(goal); submit();
  } finally { finish(); }
  await app.finishWindowWrites();
  expect(h.selected()).toBe("a");
  expect(h.root.querySelectorAll('[role="tab"]')).toHaveLength(2);
  expect(h.saved().tabs[0].url).toBe(before);
  expect(address.value).toBe(goal);
  expect(h.requests.filter(request => request.kind === "navigate")).toEqual([]);
});
it.each(["same", "escape", "composition"])(
  "handles literal address input during a new tab transition: %s", async (outcome) => {
    const h = await mount();
    const address = h.root.querySelector(".browser-address");
    const url = address.value;
    const submit = () => address.form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    let release;
    h.hooks.create = () => new Promise(resolve => { release = resolve; });
    h.requests.length = 0;
    h.add();
    await waitFor(() => expect(release).toBeTypeOf("function"));
    try {
      address.focus();
      if (outcome === "composition") address.dispatchEvent(new CompositionEvent("compositionstart"));
      address.value = url;
      address.dispatchEvent(new Event("input", { bubbles: true }));
      if (outcome === "escape") address.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      submit();
    } finally { release(); }
    await app.finishWindowWrites();
    const target = h.requests.find(request => request.kind === "create").tabId;
    const navigation = { kind: "navigate", tab: target, url };
    const navigations = () => h.requests.filter(request => request.kind === "navigate");
    expect(h.selected()).toBe(target);
    expect(address.value).toBe(outcome === "escape" ? "" : url);
    expect(navigations()).toEqual(outcome === "same" ? [navigation] : []);
    if (outcome === "composition") {
      submit();
      await app.finishWindowWrites();
      expect(navigations()).toEqual([]);
      address.dispatchEvent(new CompositionEvent("compositionend"));
      submit();
      await app.finishWindowWrites();
      expect(navigations()).toEqual([navigation]);
    }
  },
);
it("does not persist or expose a tab whose native creation failed", async () => {
  const h = await mount(), before = h.saved();
  h.hooks.create = async () => { throw Error("Native creation unavailable"); }; h.add();
  await waitFor(() => expect(h.status()).toBe("Native creation unavailable"));
  expect(h.saved()).toEqual(before); expect(h.selected()).toBe("a"); expect(h.visible()).toBe("a");
  expect([...h.views]).toEqual(["a"]);
});
it("retains a durably saved new tab if native presentation subsequently fails", async () => {
  const h = await mount();
  h.hooks.present = async () => { throw Error("Native presentation unavailable"); }; h.add();
  await waitFor(() => expect(h.status()).toBe("Native presentation unavailable"));
  expect(h.saved().tabs).toHaveLength(3); expect(h.selected()).toBe(h.saved().activeTab);
  expect(h.views.has(h.saved().activeTab)).toBe(true);
  expect(h.requests.some(r => r.kind === "close")).toBe(false);
  const committed = h.saved();
  h.hooks.present = async () => {}; h.select(committed.activeTab);
  await waitFor(() => expect(h.visible()).toBe(committed.activeTab));
  expect(h.saved()).toEqual(committed); expect(h.status()).toBe("");
});

it("preserves the active native document when the final close save fails, then records the close on retry", async () => {
  const h = await mount();
  const close = () => h.root.querySelector('[data-browser-tab-id="a"] .browser-tab-close').click();
  let writes = 0;
  h.requests.length = 0;
  h.hooks.save = async () => {
    if (++writes === 2) throw Error("Removal could not be saved");
  };
  close();
  await waitFor(() => expect(h.status()).toBe("Removal could not be saved"));
  expect(h.saved().revision).toBe(2);
  expect(h.saved().tabs).toEqual([tab("a"), tab("b")]);
  expect(h.selected()).toBe("a");
  expect(h.visible()).toBe("a");
  expect(h.requests.filter(r => ["close", "hide", "create", "present"].includes(r.kind))).toEqual([]);
  close();
  await waitFor(() => expect(h.visible()).toBe("b"));
  expect(h.saved().tabs).toEqual([tab("b")]);
  expect(h.selected()).toBe("b");
  expect(h.views.has("a")).toBe(false);
  expect(h.status()).toBe("");
});

it("keeps the live page and its find bar while a recently closed tab fails to restore", async () => {
  const h = await mount([{ tab: tab("c"), index: 1 }]);
  const address = h.root.querySelector(".browser-address");
  const shortcut = (key, shiftKey = false) => address.dispatchEvent(new KeyboardEvent("keydown", { key, ctrlKey: true, shiftKey, bubbles: true, cancelable: true }));
  shortcut("f");
  const before = h.saved();
  h.requests.length = 0;
  h.hooks.save = async () => { throw Error("Restore save rejected"); };
  shortcut("t", true);
  await waitFor(() => expect(h.status()).toBe("Restore save rejected"));
  expect(h.saved()).toEqual(before);
  expect(h.selected()).toBe("a");
  expect(h.visible()).toBe("a");
  expect(h.root.querySelector(".browser-find").hidden).toBe(false);
  expect(h.requests.filter(r => ["hide", "present"].includes(r.kind))).toEqual([]);
  expect([...h.views]).toEqual(["a"]);
  h.hooks.save = async () => {};
  shortcut("t", true);
  await waitFor(() => expect(h.visible()).toBe("c"));
  expect(h.saved().tabs.map(t => t.id)).toEqual(["a", "c", "b"]);
  const reopened = h.requests.filter(request => request.kind === "create" && request.tabId === "c");
  expect(reopened).toHaveLength(2);
  expect(reopened.every(request => !("restore" in request))).toBe(true);
  expect(h.root.querySelector(".browser-find").hidden).toBe(true);
});

it("opens a mixed Explorer drop in order and keeps local documents out of the saved browser session", async () => {
  const h = await mount();
  const file = (name, source) => {
    const bytes = typeof source === "string" ? new TextEncoder().encode(source) : source;
    return { name, size: bytes.length, arrayBuffer: async () => bytes.buffer };
  };
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: {
    types: ["Files"],
    items: [
      { kind: "file", getAsFile: () => file("页面.htm", "<script>never runs</script>") },
      { kind: "file", getAsFile: () => file("未知.zip", "skip") },
      { kind: "file", getAsFile: () => null },
      { kind: "file", getAsFile: () => { throw new Error("private path"); } },
      { kind: "file", webkitGetAsEntry: () => { throw new Error("private path"); } },
      { kind: "file", getAsFile: () => file("说明.pdf", "%PDF-1.7") },
      { kind: "file", webkitGetAsEntry: () => ({ isDirectory: true }) },
      { kind: "file", getAsFile: () => file("笔记.md", "# Read only") },
      { kind: "file", getAsFile: () => file("说明.txt", "第一行\n第二行") },
      { kind: "file", getAsFile: () => file("说明.txt", Uint8Array.of(0xff, 0xfe, 0xe6, 0x53, 0x00, 0x4e, 0xf6, 0x4e)) },
    ],
  } });
  h.root.querySelector(".browser-document-drop-target").dispatchEvent(event);
  await waitFor(() => expect(h.root.querySelector(".browser-local-document pre")?.textContent).toBe("另一件"));
  expect(event.defaultPrevented).toBe(true);
  expect(h.visible()).toBeNull();
  expect([...h.root.querySelectorAll(".browser-tab-label")].map(tab => tab.textContent))
    .toEqual(["Page a", "Page b", "页面.htm", "说明.pdf", "笔记.md", "说明.txt", "说明.txt"]);
  expect(h.saved().tabs.map(tab => tab.id)).toEqual(["a", "b"]);
  expect(h.saved().activeTab).toBe("a");
  await waitFor(() => expect(h.status()).toContain("未知.zip"));
  expect(h.status()).toContain(t("Folders cannot be opened as documents."));
  expect(h.status()).toContain(t("Unreadable files: {count}.").replace("{count}", "3"));
  expect(h.status()).not.toContain("private path");
  const payload = h.requests.find(request => request.kind === "openDroppedPdf").payload;
  const nameLength = new DataView(payload.buffer).getUint16(0, true);
  expect(new TextDecoder().decode(payload.subarray(2, 2 + nameLength))).toBe("说明.pdf");
  expect(new TextDecoder().decode(payload.subarray(2 + nameLength))).toBe("%PDF-1.7");
  const sameName = h.root.querySelectorAll('button[role="tab"][aria-label="说明.txt"]');
  sameName[0].click();
  await waitFor(() => expect(h.root.querySelector(".browser-local-document pre")?.textContent).toBe("第一行\n第二行"));
  expect(h.requests.filter(request => request.kind === "navigate")).toEqual([]);
  expect(h.views.has("a")).toBe(true);
  h.root.querySelector('button[role="tab"][aria-label="笔记.md"]').click();
  await waitFor(() => expect(h.root.querySelector(".browser-local-document h1")?.textContent).toBe("Read only"));
  h.select("b");
  await waitFor(() => expect(h.visible()).toBe("b"));
});

it("receives successive Explorer drops over a local PDF, including mixed and failed entries", async () => {
  const header = document.createElement("div");
  header.id = "page-header-actions";
  document.body.append(header);
  const h = await mount();
  const bytes = source => new TextEncoder().encode(source).buffer;
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: {
    types: ["Files"], files: [{ name: "说明.pdf", arrayBuffer: async () => bytes("%PDF-1.7") }],
  } });
  header.querySelector(".browser-tab-strip").dispatchEvent(event);
  await waitFor(() => expect(h.visible()).toBe(h.requests.find(r => r.kind === "openDroppedPdf")?.tab));
  const tab = h.visible();
  const drop = (source, names) => h.emit({ kind: "documentsDropped", tab: source,
    files: names.map(name => ({ name, id: name })) });
  h.hooks.takeDrop = async id => {
    if (id === "失效.txt") throw Error("private path");
    return bytes(id === "页面.html" ? "<h1>离线页面预览</h1>" : id === "旅行 笔记.md" ? "# 旅行" : "中文  空格");
  };
  drop("a", ["忽略.txt"]);
  drop(tab, ["页面.html"]);
  await waitFor(() => expect(h.root.querySelector(".browser-local-document h1")?.textContent).toBe("离线页面预览"));
  header.querySelector('[role=tab][aria-label="说明.pdf"]').click();
  await waitFor(() => expect(h.visible()).toBe(tab));
  drop(tab, ["旅行 笔记.md", "失效.txt", "未知.sample", "文件夹", "文本.txt"]);
  await waitFor(() => expect(h.status()).toContain("未知.sample"));
  expect(h.status()).toContain("文件夹");
  expect(h.status()).toContain("失效.txt");
  expect(h.status()).not.toContain("private path");
  expect(h.root.querySelector(".browser-local-document pre")?.textContent).toBe("中文  空格");
  expect(h.requests.filter(r => r.kind === "takeDrop").map(r => r.id))
    .toEqual(["页面.html", "旅行 笔记.md", "失效.txt", "文本.txt"]);
  expect([...header.querySelectorAll(".browser-tab-label")].map(el => el.textContent))
    .toEqual(["Page a", "Page b", "说明.pdf", "页面.html", "旅行 笔记.md", "文本.txt"]);
  expect(h.saved().tabs.map(t => t.id)).toEqual(["a", "b"]);
});
