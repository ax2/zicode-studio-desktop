import { t } from "../../i18n.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, getByLabelText, getByRole, waitFor } from "@testing-library/dom";
import { showBrowserBookmarks } from "./browser-bookmarks.js";
import { folderOptions, removeBookmarkFolder } from "./browser-bookmarks-data.js";
const modalDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal");
const closeDescriptor = Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close");
beforeEach(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value() { this.open = false; this.dispatchEvent(new Event("close")); } });
});
afterEach(() => {
  document.body.replaceChildren(); vi.restoreAllMocks();
  for (const [name, descriptor] of [["showModal", modalDescriptor], ["close", closeDescriptor]]) {
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, name, descriptor);
    else delete HTMLDialogElement.prototype[name];
  }
});
const library = () => ({ revision: 3, folders: [{ id: "parent", title: "Docs", parentId: null }, { id: "child", title: "Rust", parentId: "parent" }], bookmarks: [{ id: "saved", title: "Read me", url: "https://example.org/", folderId: "child" }] });
async function open(options = {}) {
  let saved = options.library ?? library(); const calls = [];
  const invoke = vi.fn(async (_command, { request }) => {
    calls.push(request); if (request.kind === "list") return structuredClone(saved);
    if (options.fail?.()) throw Error("Save failed");
    expect(request.expectedRevision).toBe(saved.revision);
    saved = { revision: saved.revision + 1, folders: request.folders, bookmarks: request.bookmarks };return structuredClone(saved);
  });
  const onOpen = options.onOpen ?? vi.fn(), onClose = vi.fn();
  const dialog = showBrowserBookmarks({ invoke, current: options.current ?? null, editCurrent: options.editCurrent, onOpen, onClose });
  await waitFor(() => expect(dialog.querySelector(".browser-bookmark-list")).not.toBeNull());
  await waitFor(() => expect(dialog.querySelector("fieldset").disabled).toBe(false));
  return { dialog, calls, saved: () => saved, onOpen, onClose };
}
it("prefills the current page, saves in a nested folder and renders untrusted titles as text", async () => {
  const title = '<img src=x onerror="alert(1)">'; const h = await open({ current: { title, url: "https://example.com/" }, editCurrent: true });
  const form = getByRole(h.dialog, "form", { name: t("Bookmark editor") });
  expect(getByLabelText(form, t("Bookmark name")).value).toBe(title);
  fireEvent.change(getByLabelText(form, t("Bookmark folder")), { target: { value: "child" } });fireEvent.submit(form);
  await waitFor(() => expect(h.saved().bookmarks).toHaveLength(2));
  expect(h.saved().bookmarks[1]).toMatchObject({ title, url: "https://example.com/", folderId: "child" });
  expect(h.dialog.querySelector("img")).toBeNull();expect(h.dialog.textContent).toContain(title);
});
it("keeps edit text after a failed save and permits retry", async () => {
  let fail = true;const h = await open({ fail: () => fail });
  getByRole(h.dialog, "button", { name: `${t("Edit bookmark")}: Read me` }).click();
  await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  const form = getByRole(h.dialog, "form", { name: t("Bookmark editor") });
  fireEvent.change(getByLabelText(form, t("Bookmark name")), { target: { value: "Revised" } });fireEvent.submit(form);
  await waitFor(() => expect(h.dialog.textContent).toContain(t("Save failed")));expect(getByLabelText(form, t("Bookmark name")).value).toBe("Revised");
  fail = false;fireEvent.submit(form);await waitFor(() => expect(h.saved().bookmarks[0].title).toBe("Revised"));
});
it("reparents folder contents without deleting bookmarks and excludes descendant parents", () => {
  const data = library(); expect(folderOptions(data.folders, "parent")).toEqual([]);
  const next = removeBookmarkFolder(data, "parent");expect(next.folders).toEqual([{ id: "child", title: "Rust", parentId: null, position: 0 }]);
  expect(next.bookmarks).toEqual(data.bookmarks);
  const moved = removeBookmarkFolder(next, "child");expect(moved.bookmarks[0].folderId).toBeNull();expect(moved.bookmarks).toHaveLength(1);
});
it("retains the manager when native opening fails and closes only after success", async () => {
  const onOpen = vi.fn().mockRejectedValueOnce(Error("Navigation blocked")).mockResolvedValueOnce();const h = await open({ onOpen });
  getByRole(h.dialog, "button", { name: `${t("Open bookmark")}: Read me` }).click();
  await waitFor(() => expect(h.dialog.textContent).toContain(t("Navigation blocked")));expect(h.dialog.isConnected).toBe(true);expect(h.onClose).not.toHaveBeenCalled();
  getByRole(h.dialog, "button", { name: `${t("Open bookmark")}: Read me` }).click();await waitFor(() => expect(h.onClose).toHaveBeenCalledOnce());
  expect(h.dialog.isConnected).toBe(false);
});
it("keeps the bookmark manager open when opening a background tab", async () => {
  const h = await open();
  getByRole(h.dialog, "button", { name: `${t("Open in background tab")}: Read me` }).click();
  await waitFor(() => expect(getByRole(h.dialog, "status").textContent).toBe(t("Opened in a background tab")));
  expect(h.onOpen).toHaveBeenCalledWith(library().bookmarks[0], { background: true });
  expect(h.dialog.open).toBe(true);
  expect(h.onClose).not.toHaveBeenCalled();
  expect(h.calls).toEqual([{ kind: "list" }]);
});
it("finds nested bookmarks in a folder and keeps the editor draft while navigating", async () => {
  const fixture = library();
  fixture.bookmarks.push({ id: "outside", title: "Read me elsewhere", url: "https://outside.example.org/", folderId: null });
  const h = await open({ library: fixture });
  const location = getByRole(h.dialog, "navigation", { name: t("Bookmark location") });
  const search = getByLabelText(h.dialog, t("Search bookmarks"));
  const currentLocation = () => location.querySelector('[aria-current="location"]');
  getByRole(h.dialog, "button", { name: `${t("Open folder")}: Docs` }).click();
  expect(currentLocation().textContent).toBe("Docs");
  expect(document.activeElement).toBe(currentLocation());
  expect(h.dialog.querySelector('[data-bookmark-id="saved"]')).toBeNull();
  fireEvent.input(search, { target: { value: " read ME " } });
  expect(h.dialog.querySelector('[data-bookmark-id="saved"] .browser-bookmark-path').textContent).toBe("Docs / Rust");
  expect(h.dialog.querySelector('[data-bookmark-id="outside"]')).toBeNull();
  getByRole(h.dialog, "button", { name: `${t("Edit bookmark")}: Read me` }).click();
  await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  const title = getByLabelText(getByRole(h.dialog, "form", { name: t("Bookmark editor") }), t("Bookmark name"));
  fireEvent.input(title, { target: { value: "Unsaved bookmark title" } });
  getByRole(location.ownerDocument.querySelector(".browser-bookmark-location"), "button", { name: t("Bookmarks root") }).click();
  expect(title.isConnected).toBe(true);
  expect(title.value).toBe("Unsaved bookmark title");
  expect(getByLabelText(h.dialog, t("Search bookmarks")).value).toBe("");
  expect(h.dialog.querySelector('[data-bookmark-id="outside"]')).not.toBeNull();
  expect(h.calls).toEqual([{ kind: "list" }]);
});
it("can close during a slow read and does not reopen when it resolves", async () => {
  let resolve;const onClose = vi.fn();const dialog = showBrowserBookmarks({ invoke: () => new Promise(done => { resolve = done; }), current: null, onOpen: vi.fn(), onClose });
  getByRole(dialog, "button", { name: t("Close") }).click();expect(onClose).toHaveBeenCalledOnce();expect(dialog.isConnected).toBe(false);
  resolve(library());await Promise.resolve();expect(document.querySelector(".browser-bookmarks-dialog")).toBeNull();
});

it("retries a failed initial load without offering edits against an unknown library", async () => {
  const requests = [];
  const invoke = vi.fn(async (_command, { request }) => {
    requests.push(request);
    if (requests.length < 3) throw Error("Bookmarks temporarily unavailable");
    return library();
  });
  const current = { title: "Current page", url: "https://example.com/" };
  const dialog = showBrowserBookmarks({ invoke, current, editCurrent: true, onOpen: vi.fn(), onClose: vi.fn() });
  const retryButton = () => getByRole(dialog, "button", { name: t("Reload bookmarks") });
  await waitFor(() => expect(document.activeElement).toBe(retryButton()));
  expect(getByRole(dialog, "status").textContent).toBe("Bookmarks temporarily unavailable");
  expect(dialog.querySelector("form")).toBeNull();
  retryButton().click();
  await waitFor(() => expect(retryButton().matches(":disabled")).toBe(false));
  expect(document.activeElement).toBe(retryButton());
  retryButton().click();
  const currentTitle = () => getByRole(dialog, "textbox", { name: t("Bookmark name") });
  await waitFor(() => expect(document.activeElement).toBe(currentTitle()));
  expect(currentTitle().value).toBe(current.title);
  expect(getByRole(dialog, "button", { name: `${t("Open bookmark")}: Read me` })).toBeTruthy();
  expect(requests).toEqual([{ kind: "list" }, { kind: "list" }, { kind: "list" }]);
});

it("keeps imported sibling order, appends a new link, and moves an empty folder after the destination's legacy entries", async () => {
  const data = library();
  data.folders.push(
    { id: "imported", title: "Imported", parentId: null, position: 0 },
    { id: "empty", title: "空文件夹", parentId: "imported", position: 1 },
  );
  data.bookmarks.push(
    { id: "legacy", title: "Legacy", url: "https://legacy.test/", folderId: "imported" },
    { id: "first", title: "首先", url: "https://first.test/", folderId: "imported", position: 0 },
    { id: "second", title: "随后", url: "https://second.test/", folderId: "imported", position: 2 },
  );
  const h = await open({ library: data });
  const rows = () => [...h.dialog.querySelectorAll(".browser-bookmark-row")].map(row => row.querySelector("button").textContent);
  getByRole(h.dialog, "button", { name: t("Open folder") + ": Imported" }).click();
  expect(rows()).toEqual(["Legacy", "首先", "空文件夹", "随后"]);

  getByRole(h.dialog, "button", { name: t("New bookmark") }).click();
  await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  const bookmark = getByRole(h.dialog, "form", { name: t("Bookmark editor") });
  fireEvent.change(getByLabelText(bookmark, t("Bookmark name")), { target: { value: "New after import" } });
  fireEvent.change(getByLabelText(bookmark, t("Bookmark URL")), { target: { value: "https://new.test/" } });
  fireEvent.submit(bookmark);
  await waitFor(() => expect(rows()).toEqual(["Legacy", "首先", "空文件夹", "随后", "New after import"]));
  expect(h.saved().bookmarks.at(-1).position).toBe(3);

  await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  getByRole(h.dialog, "button", { name: t("Edit folder") + ": 空文件夹" }).click();
  await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  const folder = getByRole(h.dialog, "form", { name: t("Folder editor") });
  fireEvent.change(getByLabelText(folder, t("Parent folder")), { target: { value: "child" } });
  fireEvent.submit(folder);
  await waitFor(() => expect(rows()).toEqual(["Legacy", "首先", "随后", "New after import"]));
  fireEvent.change(getByRole(h.dialog, "combobox", { name: t("Show folder") }), { target: { value: "child" } });
  expect(rows()).toEqual(["Read me", "空文件夹"]);
  expect(h.saved().folders.find(entry => entry.id === "empty")).toMatchObject({ parentId: "child", position: 0 });
});

it("uses import URL identity while keeping original addresses, titles and locations", async () => {
  const data = library();
  const item = data.bookmarks[0];
  const urls = [
    "https://example.test/first",
    "https://EXAMPLE.test:443/first",
    "https://example.test:8443/first",
    "https://example.test/First",
    "https://example.test/first#intro",
    "https://example.test/first?q=1",
  ];
  data.bookmarks = urls.map((url, index) => ({
    ...item, id: "entry" + index, title: "Example " + index, url, folderId: index === 0 ? "child" : null,
  }));
  const { dialog, calls, onOpen } = await open({ library: data });
  fireEvent.change(getByLabelText(dialog, t("Bookmark view")), { target: { value: "duplicates" } });
  const rows = [...dialog.querySelectorAll("[data-bookmark-id]")];
  expect(rows.map(row => row.dataset.bookmarkId)).toEqual(["entry0", "entry1"]);
  expect(rows.map(row => row.querySelector(".browser-bookmark-url").textContent)).toEqual(urls.slice(0, 2));
  expect(rows[1].textContent).toContain("Example 1");
  getByRole(rows[0], "button", { name: t("Show folder") + ": Docs / Rust" }).click();
  expect(getByLabelText(dialog, t("Show folder")).value).toBe("child");
  expect(calls.map(call => call.kind)).toEqual(["list"]);
  expect(onOpen).not.toHaveBeenCalled();
});

it("groups exact URLs across folders and locates the original without opening or saving", async () => {
  const data = library();
  const item = data.bookmarks[0];
  data.bookmarks.push(
    { ...item, id: "query", url: `${item.url}?q=1` },
    { ...item, id: "hash", url: `${item.url}#intro` },
    { ...item, id: "second", title: "资料", folderId: null },
  );
  const { dialog, calls, onOpen } = await open({ library: data });
  const view = getByLabelText(dialog, t("Bookmark view"));
  fireEvent.change(view, { target: { value: "duplicates" } });
  fireEvent.input(getByLabelText(dialog, t("Search bookmarks")), { target: { value: "资料" } });
  expect([...dialog.querySelectorAll("[data-bookmark-id]")].map(row => row.dataset.bookmarkId)).toEqual(["saved", "second"]);
  getByRole(dialog, "button", { name: `${t("Show folder")}: Docs / Rust` }).click();
  expect(view.value).toBe("original");
  expect(getByLabelText(dialog, t("Show folder")).value).toBe("child");
  expect(dialog.querySelectorAll("[data-bookmark-id]")).toHaveLength(3);
  expect(calls.map(call => call.kind)).toEqual(["list"]);
  expect(onOpen).not.toHaveBeenCalled();
});

it("sorts a folder and its search results temporarily, keeping ties and original positions", async () => {
  const data = library();
  data.bookmarks = [
    { id: "a", title: "资料10", url: "https://b.example/", folderId: "parent", position: 1 },
    { id: "b", title: "资料2", url: "https://c.example/", folderId: "parent", position: 2 },
    { id: "c", title: "资料2", url: "https://a.example/", folderId: "parent", position: 3 },
  ];
  data.folders[1].position = 0;
  const { dialog, calls } = await open({ library: data });
  const ids = () => [...dialog.querySelectorAll("[role=listitem]")].map(row => row.dataset.bookmarkId ?? row.dataset.folderId);
  fireEvent.change(getByLabelText(dialog, t("Show folder")), { target: { value: "parent" } });
  const select = value => fireEvent.change(getByLabelText(dialog, t("Bookmark view")), { target: { value } });
  select("url");
  expect(ids()).toEqual(["child", "c", "a", "b"]);
  select("title");
  fireEvent.input(getByLabelText(dialog, t("Search bookmarks")), { target: { value: "资料" } });
  expect(ids()).toEqual(["b", "c", "a"]);
  fireEvent.input(getByLabelText(dialog, t("Search bookmarks")), { target: { value: "" } });
  select("original");
  expect(ids()).toEqual(["child", "a", "b", "c"]);
  expect(calls.map(call => call.kind)).toEqual(["list"]);
});

it("reviews a batch in saved order and writes only once after confirmation", async () => {
  const data = library();
  data.bookmarks[0].position = 8;
  data.bookmarks.push(
    { id: "first", title: "First", folderId: "child", position: 1, url: "https://example.org/first" },
    { id: "root", title: "Root", folderId: null, position: 4, url: "https://example.org/root" },
    { id: "keep", title: "Keep", folderId: "parent", position: 7, url: "https://example.org/keep" },
  );
  const h = await open({ library: data });
  const click = name => getByRole(h.dialog, "button", { name: t(name) }).click();
  click("Move bookmarks");
  fireEvent.change(getByLabelText(h.dialog, t("Destination folder")), { target: { value: "parent" } });
  const checks = h.dialog.querySelectorAll("input[type=checkbox]");
  expect(checks[3].disabled).toBe(true);
  checks[2].click();
  checks[1].click();
  checks[0].click();
  fireEvent.input(getByLabelText(h.dialog, t("Search bookmarks")), { target: { value: "First" } });
  click("Review move");
  expect(h.calls).toHaveLength(1);
  expect(h.dialog.textContent).toContain("Docs / Rust");
  expect(h.dialog.textContent).toContain(t("Bookmarks root"));
  expect(h.dialog.querySelectorAll(".browser-bookmark-row")).toHaveLength(3);
  click("Confirm move");
  await waitFor(() => expect(h.saved().revision).toBe(4));
  expect(h.calls).toHaveLength(2);
  expect(h.saved().bookmarks.map(b => [b.folderId, b.position])).toEqual([
    ["parent", 9], ["parent", 8], ["parent", 10], ["parent", 7],
  ]);
  expect(data.bookmarks[0].folderId).toBe("child");
});

it("invalidates same-folder choices, supports cancel and retains originals on a rejected revision", async () => {
  const h = await open({ fail: () => true });
  const click = name => getByRole(h.dialog, "button", { name: t(name) }).click();
  click("Move bookmarks");
  getByRole(h.dialog, "checkbox").click();
  fireEvent.change(getByLabelText(h.dialog, t("Destination folder")), { target: { value: "child" } });
  expect(getByRole(h.dialog, "button", { name: t("Review move") }).disabled).toBe(true);
  fireEvent.change(getByLabelText(h.dialog, t("Destination folder")), { target: { value: "" } });
  getByRole(h.dialog, "checkbox").click();
  click("Review move");
  click("Cancel");
  await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  expect(h.calls).toHaveLength(1);
  click("Move bookmarks");
  getByRole(h.dialog, "checkbox").click();
  click("Review move");
  click("Confirm move");
  await waitFor(() => expect(h.dialog.textContent).toContain(t("Save failed")));
  expect(h.calls[1].expectedRevision).toBe(3);
  expect(h.saved()).toEqual(library());
});

it("reorders same-name siblings and folders by keyboard, then reopens the saved library", async () => {
  const data = library();
  data.bookmarks.push(
    { id: "x", title: "同名", folderId: "parent", url: "https://example.org/x", position: 0 },
    { id: "y", title: "同名", folderId: "parent", url: "https://example.org/y", position: 2 },
  );
  data.folders[1].position = 1;
  const h = await open({ library: data });
  const button = key => getByRole(h.dialog, "button", { name: t(key) });
  const choose = dialog => fireEvent.change(getByLabelText(dialog, t("Show folder")), { target: { value: "parent" } });
  const location = h.dialog.querySelector(".browser-bookmark-location");
  expect(location.textContent).not.toContain(t("Arrange folder"));
  choose(h.dialog);
  const search = getByLabelText(h.dialog, t("Search bookmarks"));
  fireEvent.input(search, { target: { value: "同名" } });
  expect(location.textContent).not.toContain(t("Arrange folder"));
  fireEvent.input(search, { target: { value: "" } });
  const view = getByLabelText(h.dialog, t("Bookmark view"));
  fireEvent.change(view, { target: { value: "title" } });
  expect(location.textContent).not.toContain(t("Arrange folder"));
  fireEvent.change(view, { target: { value: "original" } });
  button("Arrange folder").click();
  expect(button("Save").disabled).toBe(true);
  const controls = () => [...h.dialog.querySelectorAll(".browser-bookmark-row button")];
  expect(controls()[0].disabled).toBe(true);
  expect(controls().at(-1).disabled).toBe(true);
  fireEvent.keyDown(controls()[4], { key: "ArrowUp", altKey: true, shiftKey: true });
  expect(document.activeElement).toBe(controls()[2]);
  controls()[2].click();
  expect(h.calls).toHaveLength(1);
  button("Save").click();
  await waitFor(() => expect(h.saved().revision).toBe(4));
  expect(h.saved().bookmarks[0]).toEqual(data.bookmarks[0]);
  const again = await open({ library: h.saved() });
  choose(again.dialog);
  expect([...again.dialog.querySelectorAll(".browser-bookmark-row")].map(row => row.dataset.bookmarkId || row.dataset.folderId))
    .toEqual(["y", "x", "child"]);
});

it("keeps the original order on cancellation and a rejected save", async () => {
  const data = library();
  data.bookmarks[0].folderId = "parent";
  const h = await open({ library: data, fail: () => true });
  const click = key => getByRole(h.dialog, "button", { name: t(key) }).click();
  fireEvent.change(getByLabelText(h.dialog, t("Show folder")), { target: { value: "parent" } });
  for (const action of ["Cancel", "Save"]) {
    click("Arrange folder");
    h.dialog.querySelector(".browser-bookmark-row button:enabled").click();
    click(action);
    await waitFor(() => expect(h.dialog.querySelector("fieldset").disabled).toBe(false));
  }
  expect(h.calls.map(call => call.kind)).toEqual(["list", "save"]);
  expect(h.calls[1].expectedRevision).toBe(3);
  expect(h.saved()).toEqual(data);
});
