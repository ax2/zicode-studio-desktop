import { afterEach, expect, it, vi } from "vitest";
import { waitFor, getByRole } from "@testing-library/dom";
import { t } from "../../i18n.js";
import { createBookmarkTransfer } from "./browser-bookmark-transfer.js";
afterEach(() => document.body.replaceChildren());
function fixture() {
  const library = { revision: 7, folders: [{ id: "existing", title: "Existing", parentId: null }], bookmarks: [{ id: "old", title: "Retain", url: "https://existing.org/", folderId: "existing" }] };
  const imported = { skipped: 2, folders: [{ id: "imported", title: "Nested", parentId: null }], bookmarks: [{ id: "new", title: "<img src=x onerror=alert(1)>", url: "https://example.org/", folderId: "imported" }] };
  const invoke = vi.fn(async () => structuredClone(imported)), save = vi.fn(async () => {}), report = vi.fn(); let open = true;
  const transfer = createBookmarkTransfer({ invoke, getLibrary: () => library, save, report, isOpen: () => open, run: async action => { try { await action(); } catch(error) { report(error.message); } } });
  document.body.append(...transfer.buttons, transfer.preview);
  return { library, imported, invoke, save, report, transfer, close: () => { open = false; } };
}
it("previews imported counts without saving, then appends the whole hierarchy under a new folder", async () => {
  const f = fixture(); f.transfer.buttons[0].click(); await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));
  expect(f.save).not.toHaveBeenCalled(); expect(f.transfer.preview.textContent).toContain('2');
  getByRole(f.transfer.preview, "button", { name: t("Import bookmarks") }).click();
  await waitFor(() => expect(f.save).toHaveBeenCalledOnce()); const [folders, bookmarks] = f.save.mock.calls[0];
  expect(folders[0]).toEqual(f.library.folders[0]); expect(bookmarks[0]).toEqual(f.library.bookmarks[0]);
  expect(folders[2].parentId).toBe(folders[1].id); expect(bookmarks[1].folderId).toBe("imported");
  expect(document.querySelector("img")).toBeNull(); expect(f.library.folders).toHaveLength(1);
});
it("retains the preview on save failure and allows retry without changing the original library", async () => {
  const f = fixture(); f.save.mockRejectedValueOnce(Error("Bookmarks changed")); f.transfer.buttons[0].click();
  await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));const confirm = getByRole(f.transfer.preview, "button", { name: t("Import bookmarks") });confirm.click();
  await waitFor(() => expect(f.report).toHaveBeenCalledWith("Bookmarks changed"));expect(f.transfer.preview.hidden).toBe(false);
  confirm.click(); await waitFor(() => expect(f.transfer.preview.hidden).toBe(true)); expect(f.save).toHaveBeenCalledTimes(2);
});
it("cancels preview or native selection without saving and ignores selection after manager close", async () => {
  const f = fixture(); f.transfer.buttons[0].click(); await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));getByRole(f.transfer.preview, "button", { name: t("Cancel import") }).click();
  await waitFor(() => expect(f.transfer.preview.hidden).toBe(true));f.invoke.mockResolvedValueOnce(null);f.transfer.buttons[0].click();await Promise.resolve();expect(f.save).not.toHaveBeenCalled();
  f.close();f.transfer.buttons[0].click();await Promise.resolve();expect(f.transfer.preview.hidden).toBe(true);
});
it("exports the displayed library revision and reports completion only after native save", async () => {
  const f = fixture(); f.invoke.mockResolvedValueOnce({ name: "bookmarks.html" });f.transfer.buttons[1].click();
  await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));
  getByRole(f.transfer.preview, "button", { name: t("Export all bookmarks") }).click();
  await waitFor(() => expect(f.report).toHaveBeenCalledOnce());expect(f.invoke).toHaveBeenCalledWith("browser_bookmark_file", { request: { kind: "export", expectedRevision: 7 } });expect(f.save).not.toHaveBeenCalled();
});

it("counts normalized duplicates before confirmation and retains each entry", async () => {
  const f = fixture();
  f.imported.bookmarks.push(
    { id: "old-again", title: "Same as saved", url: "https://EXISTING.org:443", folderId: null, position: 0 },
    { id: "repeat", title: "Same as first in file", url: "https://example.org", folderId: "imported", position: 1 },
  );
  f.transfer.buttons[0].click();
  await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));
  expect(f.transfer.limits.textContent).toContain("32 MiB");
  expect(f.transfer.preview.textContent).toContain(t("Duplicate links to keep: {count}.").replace("{count}", "2"));
  expect(f.save).not.toHaveBeenCalled();

  const localBookmark = { id: "added", title: "Another saved copy", url: "https://example.org/", folderId: null };
  f.library.bookmarks.push(localBookmark);
  f.library.revision++;
  const confirm = getByRole(f.transfer.preview, "button", { name: t("Import bookmarks") });
  confirm.click();
  await waitFor(() => expect(f.report).toHaveBeenCalledWith(t("Bookmarks changed. Review the updated counts before importing.")));
  expect(f.save).not.toHaveBeenCalled();
  expect(f.transfer.preview.textContent).toContain(t("Duplicate links to keep: {count}.").replace("{count}", "3"));
  confirm.click();
  await waitFor(() => expect(f.save).toHaveBeenCalledOnce());
  const [, bookmarks] = f.save.mock.calls[0];
  expect(bookmarks.map(({ id }) => id)).toEqual(["old", "added", "new", "old-again", "repeat"]);
  expect(bookmarks[1]).toEqual(localBookmark);
  expect(bookmarks[3]).toMatchObject({ position: 0, url: "https://EXISTING.org:443" });
});

it("clears a previous preview before choosing a replacement and never saves a bad file", async () => {
  const f = fixture();
  f.transfer.buttons[0].click();
  await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));
  f.invoke.mockRejectedValueOnce(Error("Choose a bookmarks HTML file"));
  f.transfer.buttons[0].click();
  await waitFor(() => expect(f.report).toHaveBeenCalledWith("Choose a bookmarks HTML file"));
  expect(f.transfer.preview.hidden).toBe(true);
  expect(f.save).not.toHaveBeenCalled();
});

it("skips each duplicate once, keeping the first new URL, distinct fragments and the folder tree", async () => {
  const f = fixture();
  f.imported.bookmarks.push(
    { id: "saved", url: "https://EXISTING.org:443", folderId: null },
    { id: "saved-again", url: "https://existing.org/", folderId: "imported" },
    { id: "repeated", url: "https://example.org", folderId: null },
    { id: "fragment", url: "https://example.org/#part", folderId: null },
  );
  const source = structuredClone(f.imported);
  f.transfer.buttons[0].click();
  const preview = f.transfer.preview;
  await waitFor(() => expect(preview.hidden).toBe(false));
  const skip = getByRole(preview, "checkbox", { name: t("Skip duplicate URLs") });
  expect(skip.checked).toBe(false);
  skip.click();
  expect(preview.textContent).toContain(t("Skipping {count} links ({saved} already bookmarked, {file} repeated in this file).")
    .replace("{count}", "3").replace("{saved}", "1").replace("{file}", "2"));
  expect(preview.textContent).toContain(t("Import {bookmarks} bookmarks and {folders} folders into a new folder.")
    .replace("{bookmarks}", "2").replace("{folders}", "1"));
  skip.click();
  expect(preview.textContent).toContain(t("Duplicate links to keep: {count}.").replace("{count}", "3"));
  skip.click();
  expect(f.save).not.toHaveBeenCalled();
  getByRole(preview, "button", { name: t("Import bookmarks") }).click();
  await waitFor(() => expect(f.save).toHaveBeenCalledOnce());
  const [folders, links] = f.save.mock.calls[0];
  expect(links.map(link => link.id)).toEqual(["old", "new", "fragment"]);
  expect(links[1].folderId).toBe("imported");
  expect(links[2].folderId).toBe(folders[1].id);
  expect(folders[2].parentId).toBe(folders[1].id);
  expect(f.imported).toEqual(source);
});

it("refreshes the skipped set after a library change and blocks an empty import", async () => {
  const f = fixture();
  f.imported.folders = [];
  f.imported.bookmarks[0].folderId = null;
  f.transfer.buttons[0].click();
  const preview = f.transfer.preview;
  await waitFor(() => expect(preview.hidden).toBe(false));
  const skip = getByRole(preview, "checkbox");
  skip.click();
  f.library.bookmarks.push({ id: "later", url: "https://example.org" });
  f.library.revision++;
  const confirm = getByRole(preview, "button", { name: t("Import bookmarks") });
  confirm.click();
  expect(confirm.disabled).toBe(true);
  expect(f.save).not.toHaveBeenCalled();
  skip.click();
  expect(confirm.disabled).toBe(false);
  getByRole(preview, "button", { name: t("Cancel import") }).click();
  expect(f.save).not.toHaveBeenCalled();
});

it("previews overlapping subtrees once and never falls back to full export on cancellation", async () => {
  const f = fixture();
  f.library.folders.push({ id: "empty", title: "Empty", parentId: "existing" });
  f.library.bookmarks.push({ id: "outside", title: "Outside", url: "https://outside.test/", folderId: null });
  f.invoke.mockResolvedValueOnce(null);
  const preview = f.transfer.preview;
  f.transfer.buttons[1].click();
  await waitFor(() => expect(preview.hidden).toBe(false));
  const selected = getByRole(preview, "button", { name: t("Export selected folders") });
  expect(selected.disabled).toBe(true);
  getByRole(preview, "checkbox", { name: "Existing / Empty" }).click();
  expect(preview.textContent).toContain(t("Selection includes {folders} folders and {links} bookmarks.")
    .replace("{folders}", "1").replace("{links}", "0"));
  getByRole(preview, "checkbox", { name: "Existing" }).click();
  expect(getByRole(preview, "button", { name: t("Export all bookmarks") }).disabled).toBe(true);
  expect(getByRole(preview, "checkbox", { name: "Existing / Empty" }).disabled).toBe(true);
  expect(preview.textContent).toContain(t("Selection includes {folders} folders and {links} bookmarks.")
    .replace("{folders}", "2").replace("{links}", "1"));
  selected.click();
  await waitFor(() => expect(f.invoke).toHaveBeenCalledOnce());
  expect(f.invoke).toHaveBeenCalledWith("browser_bookmark_file", { request: {
    kind: "exportFolders", folderIds: ["empty", "existing"], expectedRevision: 7,
  } });
  expect(f.report).not.toHaveBeenCalled();
  expect(preview.hidden).toBe(false);
  getByRole(preview, "button", { name: t("Cancel export") }).click();
  expect(preview.hidden).toBe(true);
  expect(f.invoke).toHaveBeenCalledOnce();
});

it("rejects a stale selection before opening the native save dialog", async () => {
  const f = fixture();
  f.transfer.buttons[1].click();
  await waitFor(() => expect(f.transfer.preview.hidden).toBe(false));
  getByRole(f.transfer.preview, "checkbox").click();
  f.library.revision++;
  getByRole(f.transfer.preview, "button", { name: t("Export selected folders") }).click();
  expect(f.invoke).not.toHaveBeenCalled();
  expect(f.transfer.preview.hidden).toBe(true);
  expect(f.report).toHaveBeenCalledWith(t("Bookmarks changed. Open the bookmark chooser again."));
});
