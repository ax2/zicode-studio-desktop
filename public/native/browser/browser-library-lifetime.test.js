import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getByLabelText, getByRole, queryByRole, waitFor } from "@testing-library/dom";
import { t } from "../../i18n.js";
import { setupBrowserApp } from "./browser-app.js";

const methods = ["showModal", "close"].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]);
const tab = { id: "current", url: "https://example.test/first", title: "Current" };
const bookmarks = { revision: 1, folders: [], bookmarks: [{ id: "one", title: "Saved", url: "https://example.test/saved", folderId: null }] };
const history = { entries: [], nextBefore: null, latestId: 0 };
const downloads = { entries: [], nextBefore: null, directory: "Downloads" };
let app;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, width: 900, height: 600 });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", {
    configurable: true, value() { this.open = true; },
  });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true,
    value() { if (this.open) { this.open = false; this.dispatchEvent(new Event("close")); } },
  });
});

afterEach(() => {
  app?.deactivate();
  app = undefined;
  for (const dialog of document.querySelectorAll("dialog[open]")) dialog.close();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const [name, descriptor] of methods) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
});

async function mount({
  nativeSurface = true,
  readUrl = async () => ({ url: tab.url }),
  readPanel = async (_name, value) => value,
  takePreview = async () => "data:image/jpeg;base64,AA==",
  documentRevision,
  openDeveloperTools = async () => ({}),
  printPage = async () => ({}),
} = {}) {
  const invoke = vi.fn(async (command, args) => {
    if (command === "browser_get_state") return { startupMode: "browser", session: { revision: 0, activeTab: tab.id, tabs: [tab] } };
    if (command === "browser_bookmarks") {
      return document.querySelector("dialog.browser-bookmarks-dialog[open]") ? readPanel("Bookmarks", bookmarks) : bookmarks;
    }
    if (command === "browser_history") return readPanel("Browsing history", history);
    const control = args?.request;
    if (control?.kind === "status") return { surfaceRevision: 0, tabs: [{ ...tab, documentRevision }] };
    if (control?.kind === "url") return readUrl();
    if (control?.kind === "snapshot") return takePreview();
    if (control?.kind === "printPage") return printPage();
    if (control?.kind === "openDeveloperTools") return openDeveloperTools();
    if (control?.kind === "downloads") return readPanel("Downloads", downloads);
    return {};
  });
  const container = document.createElement("main");
  const next = document.createElement("button");
  next.textContent = "Notes";
  document.body.append(container, next);
  let emit;
  app = setupBrowserApp({ invoke, nativeSurface, listen: async (_name, callback) => { emit = payload => callback({ payload }); } });
  app.renderContent(container);
  const didPresent = ([command, args]) => command === "browser_control" && args.request.kind === "present";
  await waitFor(() => expect(invoke.mock.calls.some(didPresent)).toBe(true));
  return {
    invoke, next,
    fromPage(action) { emit({ kind: "shortcut", action, tab: tab.id }); },
    open(name) {
      const menu = container.querySelector(".browser-options");
      menu.open = true;
      getByRole(menu, "button", { name: t(name) }).click();
    },
    async leave() {
      expect(await app.canDeactivate()).toBe(true);
      app.deactivate();
      next.focus();
    },
    async returnToBrowser() {
      const presents = invoke.mock.calls.filter(didPresent).length;
      app.renderContent(container);
      await waitFor(() => expect(invoke.mock.calls.filter(didPresent).length).toBeGreaterThan(presents));
    },
  };
}

const panel = name => getByRole(document.body, "dialog", { name: t(name) });

it("does not open an old current-page bookmark edit after leaving and reopening Browser", async () => {
  let reply;
  const readUrl = vi.fn().mockImplementationOnce(() => new Promise(resolve => { reply = resolve; })).mockResolvedValue({ url: tab.url });
  const readPanel = vi.fn(async (_name, value) => value);
  const h = await mount({ readUrl, readPanel });
  document.querySelector(".browser-bookmark-toggle").click();
  await waitFor(() => expect(readUrl).toHaveBeenCalledOnce());
  await h.leave();
  await h.returnToBrowser();
  reply({ url: tab.url });
  await app.finishWindowWrites();
  expect(queryByRole(document.body, "dialog", { name: t("Bookmarks") })).toBeNull();
  expect(readPanel).not.toHaveBeenCalled();

  h.open("Bookmarks");
  const dialog = await waitFor(() => panel("Bookmarks"));
  await waitFor(() => expect(getByRole(dialog, "button", { name: `${t("Open bookmark")}: Saved` })).toBeTruthy());
  getByRole(dialog, "button", { name: t("Close") }).click();
  await waitFor(() => expect(dialog.isConnected).toBe(false));
});

it("opens saved bookmarks even if the current page URL is temporarily unavailable", async () => {
  const failed = Error("Current native URL unavailable");
  const readUrl = vi.fn()
    .mockRejectedValueOnce(failed)
    .mockRejectedValueOnce(failed)
    .mockResolvedValue({ url: "http://127.0.0.1/live-url" });
  const h = await mount({ readUrl });

  h.open("Bookmarks");
  const library = await waitFor(() => panel("Bookmarks"));
  await waitFor(() => getByRole(library, "button", { name: t("Open bookmark") + ": Saved" }));
  expect(getByRole(library, "button", { name: t("Bookmark this page") }).disabled).toBe(true);
  expect(getByRole(library, "button", { name: t("New bookmark") }).disabled).toBe(false);
  getByRole(library, "button", { name: t("Close") }).click();
  await waitFor(() => expect(library.isConnected).toBe(false));

  document.querySelector(".browser-bookmark-toggle").click();
  await waitFor(() => expect(document.querySelector('.browser-footer > [role="status"]').textContent).toContain(failed.message));
  expect(queryByRole(document.body, "dialog", { name: t("Bookmarks") })).toBeNull();

  document.querySelector(".browser-bookmark-toggle").click();
  const editor = await waitFor(() => panel("Bookmarks"));
  await waitFor(() => expect(getByLabelText(editor, t("Bookmark URL")).value).toBe("http://127.0.0.1/live-url"));
  expect(readUrl).toHaveBeenCalledTimes(3);
});

it("keeps the saved bookmark list usable while the optional page URL is pending", async () => {
  let reply;
  const readUrl = vi.fn(() => new Promise(resolve => { reply = resolve; }));
  const h = await mount({ readUrl });
  h.open("Bookmarks");
  const dialog = await waitFor(() => panel("Bookmarks"));
  const open = await waitFor(() => getByRole(dialog, "button", { name: t("Open bookmark") + ": Saved" }));
  expect(open.matches(":disabled")).toBe(false);
  const addCurrent = getByRole(dialog, "button", { name: t("Bookmark this page") });
  expect(addCurrent.disabled).toBe(true);

  const search = getByRole(dialog, "searchbox");
  search.focus();
  fireEvent.input(search, { target: { value: "Sav" } });
  reply({ url: "http://127.0.0.1/live-url" });
  await waitFor(() => expect(addCurrent.disabled).toBe(false));
  expect(document.activeElement).toBe(search);
  expect(search.value).toBe("Sav");
  addCurrent.click();
  const editor = await waitFor(() => getByLabelText(dialog, t("Bookmark URL")));
  expect(editor.value).toBe("http://127.0.0.1/live-url");
});

it.each(["Bookmarks", "Browsing history", "Downloads"])("closes %s on switching applications even if its list is still loading", async name => {
  let reply;
  const readPanel = vi.fn()
    .mockImplementationOnce((_name, value) => new Promise(resolve => { reply = () => resolve(value); }))
    .mockImplementation(async (_name, value) => value);
  const h = await mount({ readPanel });
  h.open(name);
  const dialog = await waitFor(() => panel(name));
  await waitFor(() => expect(readPanel).toHaveBeenCalledOnce());
  await h.leave();
  expect(dialog.isConnected).toBe(false);
  reply();
  await app.finishWindowWrites();
  expect(document.activeElement).toBe(h.next);
  expect(h.invoke).not.toHaveBeenCalledWith("browser_control", { request: expect.objectContaining({ kind: "focusPage" }) });

  await h.returnToBrowser();
  h.open(name);
  const reopened = await waitFor(() => panel(name));
  expect(reopened).not.toBe(dialog);
  getByRole(reopened, "button", { name: t("Close") }).click();
  await waitFor(() => expect(reopened.isConnected).toBe(false));
});

it("keeps an unsaved bookmark draft when the user cancels the application switch", async () => {
  const h = await mount();
  h.open("Bookmarks");
  const dialog = await waitFor(() => panel("Bookmarks"));
  await waitFor(() => getByRole(dialog, "button", { name: `${t("Edit bookmark")}: Saved` })).then(button => button.click());
  const name = await waitFor(() => getByLabelText(dialog, t("Bookmark name")));
  fireEvent.input(name, { target: { value: "Unsaved local draft" } });

  const first = app.canDeactivate();
  const confirmation = await waitFor(() => panel("Discard bookmark edits?"));
  getByRole(confirmation, "button", { name: t("Keep editing") }).click();
  await expect(first).resolves.toBe(false);
  expect(dialog.isConnected).toBe(true);
  expect(name.value).toBe("Unsaved local draft");
  expect(document.activeElement).toBe(name);

  const second = app.canDeactivate();
  getByRole(await waitFor(() => panel("Discard bookmark edits?")), "button", { name: t("Discard changes") }).click();
  await expect(second).resolves.toBe(true);
  expect(dialog.isConnected).toBe(false);
});

it("restores the native tab for a normal keyboard dismissal only while Browser remains active", async () => {
  const h = await mount();
  const focusRequest = { request: { kind: "focusPage", tab: tab.id } };
  h.fromPage("history");
  const first = await waitFor(() => panel("Browsing history"));
  getByRole(first, "button", { name: t("Close") }).click();
  await waitFor(() => expect(h.invoke).toHaveBeenCalledWith("browser_control", focusRequest));
  const focusCalls = () => h.invoke.mock.calls.filter(([command, args]) =>
    command === "browser_control" && args.request.kind === "focusPage");
  expect(focusCalls()).toHaveLength(1);

  h.fromPage("history");
  await waitFor(() => panel("Browsing history"));
  await h.leave();
  expect(queryByRole(document.body, "dialog", { name: t("Browsing history") })).toBeNull();
  expect(focusCalls()).toHaveLength(1);
  expect(document.activeElement).toBe(h.next);
});

it.each(["Browsing history", "Downloads"])("drops a pending %s open before the old page preview returns", async name => {
  let reply;
  const takePreview = vi.fn(() => new Promise(resolve => { reply = resolve; }));
  const readPanel = vi.fn(async (_name, value) => value);
  const h = await mount({ readPanel, takePreview });
  h.open(name);
  await waitFor(() => expect(takePreview).toHaveBeenCalledOnce());
  await h.leave();
  await h.returnToBrowser();
  reply("data:image/jpeg;base64,AA==");
  await app.finishWindowWrites();
  expect(queryByRole(document.body, "dialog", { name: t(name) })).toBeNull();
  expect(readPanel).not.toHaveBeenCalled();
});

it.each(["menu", "page shortcut"])("drops a pending tab search from the %s after leaving and returning", async trigger => {
  let reply;
  const takePreview = vi.fn()
    .mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockResolvedValue("data:image/jpeg;base64,AA==");
  const h = await mount({ takePreview });
  const search = () => trigger === "menu" ? h.open("Search tabs") : h.fromPage("searchTabs");
  search();
  await waitFor(() => expect(takePreview).toHaveBeenCalledOnce());
  await h.leave();
  await h.returnToBrowser();
  const address = getByRole(document.body, "textbox", { name: t("Web address") });
  fireEvent.input(address, { target: { value: "unsent draft" } });
  address.focus();
  reply("data:image/jpeg;base64,AA==");
  await app.finishWindowWrites();
  expect(queryByRole(document.body, "dialog", { name: t("Search tabs") })).toBeNull();
  expect(document.activeElement).toBe(address);
  expect(address.value).toBe("unsent draft");
  expect(h.invoke).not.toHaveBeenCalledWith("browser_control", { request: expect.objectContaining({ kind: "focusPage" }) });

  search();
  const fresh = await waitFor(() => panel("Search tabs"));
  expect(document.activeElement).toBe(getByRole(fresh, "searchbox"));
  getByRole(fresh, "button", { name: t("Close") }).click();
  await waitFor(() => expect(fresh.isConnected).toBe(false));
});

it.each(["menu", "page shortcut"])("drops the %s tab search queued before leaving Browser", async trigger => {
  let reply;
  const readUrl = vi.fn().mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockResolvedValue({ url: tab.url });
  const h = await mount({ readUrl });
  document.querySelector(".browser-bookmark-toggle").click();
  await waitFor(() => expect(readUrl).toHaveBeenCalledOnce());
  if (trigger === "menu") h.open("Search tabs");
  else h.fromPage("searchTabs");

  await h.leave();
  await h.returnToBrowser();
  const address = getByRole(document.body, "textbox", { name: t("Web address") });
  fireEvent.input(address, { target: { value: "still editing" } });
  address.focus();
  reply({ url: tab.url });
  await app.finishWindowWrites();
  expect(queryByRole(document.body, "dialog", { name: t("Search tabs") })).toBeNull();
  expect(document.activeElement).toBe(address);
  expect(address.value).toBe("still editing");

  h.open("Search tabs");
  const fresh = await waitFor(() => panel("Search tabs"));
  expect(document.activeElement).toBe(getByRole(fresh, "searchbox"));
});

it.each(["menu", "page shortcut"])("drops the %s print queued before leaving Browser", async trigger => {
  let reply;
  const readUrl = vi.fn().mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockResolvedValue({ url: tab.url });
  const h = await mount({ documentRevision: "owned:1", readUrl });
  const print = () => trigger === "menu" ? h.open("Print page…") : h.fromPage("print");
  const requests = () => h.invoke.mock.calls.filter(([command, args]) =>
    command === "browser_control" && args?.request?.kind === "printPage"
  );
  document.querySelector(".browser-bookmark-toggle").click();
  await waitFor(() => expect(readUrl).toHaveBeenCalledOnce());
  print();

  await h.leave();
  await h.returnToBrowser();
  reply({ url: tab.url });
  await app.finishWindowWrites();
  expect(requests()).toHaveLength(0);

  print();
  await waitFor(() => expect(requests()).toHaveLength(1));
  expect(requests()[0][1].request).toMatchObject({
    tab: tab.id, expectedUrl: tab.url, expectedDocumentRevision: "owned:1",
  });
});

it("does not show an old print failure after leaving and returning to Browser", async () => {
  let fail;
  const printPage = vi.fn().mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  const h = await mount({ documentRevision: "owned:1", printPage });
  h.open("Print page…");
  await waitFor(() => expect(printPage).toHaveBeenCalledOnce());

  await h.leave();
  await h.returnToBrowser();
  fail(Error("Old print request failed"));
  await app.finishWindowWrites();

  expect(document.querySelector('.browser-footer > [role="status"]').textContent)
    .not.toContain("Old print request failed");
});

it("requires a fresh DevTools action after leaving and returning to the same document", async () => {
  let reply;
  const readUrl = vi.fn().mockImplementationOnce(() => new Promise(resolve => { reply = resolve; }))
    .mockResolvedValue({ url: tab.url });
  const openDeveloperTools = vi.fn(async () => ({}));
  const h = await mount({ documentRevision: "owned:1", readUrl, openDeveloperTools });
  document.querySelector(".browser-bookmark-toggle").click();
  await waitFor(() => expect(readUrl).toHaveBeenCalledOnce());
  h.open("Developer tools");
  expect(openDeveloperTools).not.toHaveBeenCalled();

  await h.leave();
  await h.returnToBrowser();
  reply({ url: tab.url });
  await app.finishWindowWrites();
  expect(openDeveloperTools).not.toHaveBeenCalled();

  h.open("Developer tools");
  await app.finishWindowWrites();
  expect(openDeveloperTools).toHaveBeenCalledOnce();
  expect(h.invoke).toHaveBeenCalledWith("browser_control", {
    request: { kind: "openDeveloperTools", tab: tab.id, expectedUrl: tab.url, expectedDocumentRevision: "owned:1" },
  });
});

it("does not show a DevTools failure from a previous Browser activation", async () => {
  let fail;
  const openDeveloperTools = vi.fn(async () => ({}))
    .mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  const h = await mount({ documentRevision: "owned:1", openDeveloperTools });
  h.open("Developer tools");
  await waitFor(() => expect(openDeveloperTools).toHaveBeenCalledOnce());

  await h.leave();
  await h.returnToBrowser();
  fail(Error("Old DevTools request failed"));
  await app.finishWindowWrites();
  expect(document.querySelector('.browser-footer > [role="status"]').textContent)
    .not.toContain(t("Could not open developer tools for this page."));
  h.open("Developer tools");
  await app.finishWindowWrites();
  expect(openDeveloperTools).toHaveBeenCalledTimes(2);
});

it("opens the history panel over a DOM page without requesting a WebView snapshot", async () => {
  const takePreview = vi.fn();
  const h = await mount({ nativeSurface: false, takePreview });
  h.open("Browsing history");
  await waitFor(() => expect(panel("Browsing history")).toBeTruthy());
  expect(takePreview).not.toHaveBeenCalled();
  expect(h.invoke.mock.calls.some(([, args]) => args?.request?.kind === "hide")).toBe(true);
});
