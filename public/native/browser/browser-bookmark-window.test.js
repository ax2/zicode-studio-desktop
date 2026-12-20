import { fireEvent, getByRole, waitFor } from "@testing-library/dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { t } from "../../i18n.js";
import { setupBrowserApp } from "./browser-app.js";
import { bookmarkCandidates } from "./browser-bookmark-window.js";

const methods = ["showModal", "close"].map(name => [name, Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, name)]);
let app;
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ x: 0, y: 0, width: 900, height: 600 });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", {
    configurable: true, value() { if (this.open) { this.open = false; this.dispatchEvent(new Event("close")); } },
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

const label = "Bookmark window tabs";
const submit = "Create folder and save selected tabs";
const button = (scope, name) => getByRole(scope, "button", { name: t(name) });

async function open({ privateWindow = false, fail = false } = {}) {
  const tabs = ["first", "second", "third"].map(id => ({ id, url: `https://example.org/${id}`, title: id }));
  tabs.push({ id: "internal", title: "Blank", url: "about:blank" });
  const state = { private: privateWindow, profileId: "p", session: { revision: 1, activeTab: "first", tabs } };
  const library = { revision: 9, folders: [], bookmarks: [{ id: "existing", title: "Existing", url: "https://example.org/", folderId: null, position: 0 }] };
  const writes = [];
  const invoke = vi.fn(async (command, args) => {
    if (command === "browser_get_state") return state;
    const request = args?.request;
    if (command === "browser_bookmarks") {
      if (request.kind === "list") return structuredClone(library);
      writes.push(request);
      if (fail) throw Error("changed");
      return { revision: 10, folders: request.folders, bookmarks: request.bookmarks };
    }
    if (request?.kind === "status") return { surfaceRevision: 0, tabs: [tabs[0]] };
    if (request?.kind === "url") return tabs[0].url;
    if (request?.kind === "snapshot") return "data:image/jpeg;base64,AA==";
    return {};
  });
  const host = document.createElement("main");
  document.body.append(host);
  app = setupBrowserApp({ invoke });
  app.renderContent(host);
  await waitFor(() => expect(invoke.mock.calls.some(([, args]) => args?.request?.kind === "present")).toBe(true));
  const menu = host.querySelector(".browser-options");
  menu.open = true;
  button(menu, "Bookmarks").click();
  const owner = await waitFor(() => getByRole(document.body, "dialog", { name: t("Bookmarks") }));
  await waitFor(() => expect(owner.querySelector(".browser-bookmark-list")).toBeTruthy());
  const preview = async () => {
    button(owner, label).click();
    const dialog = await waitFor(() => getByRole(owner, "dialog", { name: t(label) }));
    fireEvent.input(getByRole(dialog, "textbox"), { target: { value: "  Reading  " } });
    const choices = dialog.querySelectorAll("input[type=checkbox]");
    expect(choices).toHaveLength(3);
    expect(button(dialog, submit).disabled).toBe(true);
    choices[2].click();
    choices[0].click();
    return dialog;
  };
  return { state, owner, writes, preview };
}

it("uses one revision-checked save from the browser menu, in current tab order", async () => {
  const { owner, preview, writes } = await open();
  const dialog = await preview();
  expect(writes).toEqual([]);
  const confirm = button(dialog, submit);
  confirm.click();
  confirm.click();
  await waitFor(() => expect(dialog.open).toBe(false));
  await waitFor(() => expect(button(owner, "Move bookmarks").matches(":disabled")).toBe(false));
  button(owner, "Move bookmarks").click();
  getByRole(owner, "checkbox", { name: /first/ }).click();
  button(owner, "Review move").click();
  expect(button(owner, "Confirm move")).toBeTruthy();
  expect(owner.textContent).not.toContain(t("Bookmarks saved"));
  button(owner, "Cancel").click();
  await waitFor(() => expect(button(owner, label).matches(":disabled")).toBe(false));
  expect(writes).toHaveLength(1);
  const [write] = writes;
  expect(write).toMatchObject({ kind: "save", expectedRevision: 9 });
  expect(write.folders).toEqual([{ title: "Reading", id: expect.any(String), parentId: null, position: 1 }]);
  expect(write.bookmarks.map(row => row.title)).toEqual(["Existing", "first", "third"]);
  expect(write.bookmarks.slice(1).map(row => [row.folderId, row.position])).toEqual([[write.folders[0].id, 0], [write.folders[0].id, 1]]);
});

it("never launches the window action in a private profile", async () => {
  const { owner, writes } = await open({ privateWindow: true });
  expect(owner.textContent).not.toContain(t(label));
  expect(writes).toEqual([]);
});

it("cancels without a write and blocks confirmation after profile changes", async () => {
  const { state, preview, writes } = await open();
  const first = await preview();
  button(first, "Cancel").click();
  const next = await preview();
  state.profileId = "other";
  button(next, submit).click();
  await waitFor(() => expect(next.textContent).toContain(t("Window tabs changed. Cancel and review them again.")));
  expect(writes).toEqual([]);
});

it("never attempts an empty folder or separate follow-up saves on failure", async () => {
  const { owner, preview, writes } = await open({ fail: true });
  const dialog = await preview();
  button(dialog, submit).click();
  await waitFor(() => expect(dialog.textContent).toContain(t("Could not save the folder. Cancel and reload bookmarks.")));
  expect(writes).toHaveLength(1);
  expect(writes[0].bookmarks).toHaveLength(3);
  button(dialog, "Cancel").click();
  expect(owner.textContent).not.toContain("Reading");
});

it("excludes transient pages, credentials, private tabs, local files and internal addresses", () => {
  const page = { id: "web", title: "<b>Document</b>", url: "https://example.org/path" };
  const urls = ["about:blank", "file:///local", "tauri://localhost", "https://tauri.localhost", "http://localhost", "http://127.0.0.1",
    "http://10.0.0.1", "http://[::1]", "http://192.168.2.4", "https://example.internal", "http://user@example.org"];
  const excluded = [{ private: true }, { localDocument: {} }, { localPdf: true }, { popupOpener: "source" }, ...urls.map(url => ({ url }))];
  expect(bookmarkCandidates([...excluded.map(extra => ({ ...page, ...extra })), page])).toEqual([page]);
});
