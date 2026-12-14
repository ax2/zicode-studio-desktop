import { beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n.js";
import { createResourceExport } from "./plugin-resource-export.js";
import { createResourceSave } from "./plugin-resource-save.js";
const id = "11111111-1111-4111-8111-111111111111", profile = "resource.export.file.draft1";
const owner = { runtimeId: "r", sessionId: "s", pluginId: "p", capabilityId: "c" };
const resource = { resourceId: id, contentVersion: "a".repeat(64), mimeType: "text/html", byteLength: 10486640 };
const source = { schemaVersion: 1, owner, resourceId: id, contentVersion: resource.contentVersion };
const receipt = { schemaVersion: 1, profile, grantId: id, destination: "D:\\用户文档\\另存结果.html", source, ...resource };
const preview = () => ({ schemaVersion: 1, profile, grantId: id, expiresInSeconds: 60, requiresConfirmation: true, saved: false, operation: "create_new_file", preview: structuredClone(receipt) });
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
beforeEach(() => { setLocale("en"); document.body.replaceChildren(); });
function fixture(output = resource) {
  const container = document.createElement("main"); document.body.append(container); let target = { workspaceId: "w" };
  const api = { choose: vi.fn(async () => preview()), cancel: vi.fn(async () => {}),
    commit: vi.fn(async () => ({ schemaVersion: 1, profile, status: "saved", saved: true, receipt: structuredClone(receipt) })),
    verify: vi.fn(async () => ({ schemaVersion: 1, profile, status: "verified", saved: true, receipt: structuredClone(receipt) })) };
  const onSaved = vi.fn(), notify = vi.fn();
  const c = createResourceExport({ api, getTarget: () => target, isCurrent: () => true, notify });
  const click = async text => { const b = [...container.querySelectorAll("button")].find(e => e.textContent === text); expect(b).toBeTruthy(); b.click(); await flush(); };
  return { api, c, container, onSaved, notify, click, open: () => c.open(output, owner, container, onSaved), change: () => { target = { workspaceId: "other" }; } };
}
it("native choice only prepares; shows exact path and complete length, then saves once on separate confirmation", async () => {
  const f = fixture(); await f.open(); expect(f.api.commit).not.toHaveBeenCalled(); expect(f.container.textContent).toContain(receipt.destination);
  expect(f.container.textContent).toContain(resource.byteLength.toLocaleString());
  await f.click("Confirm save file"); expect(f.api.commit).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.onSaved).toHaveBeenCalledOnce(); expect(f.container.textContent).toContain("Saved copy:");
  await f.click("Close"); expect(f.api.cancel).not.toHaveBeenCalled();
});
it("cancelled native dialog leaves no consent or write, cancelled parent consent revokes only its grant", async () => {
  const f = fixture(); f.api.choose.mockResolvedValueOnce(null); await f.open(); expect(f.container.children).toHaveLength(0); expect(f.api.commit).not.toHaveBeenCalled();
  await f.open(); await f.click("Cancel save"); expect(f.api.cancel).toHaveBeenCalledExactlyOnceWith("w", source, id); expect(f.api.commit).not.toHaveBeenCalled();
});
it("requires dedicated confirmation to replace the exact authorized JSON target", async () => {
  const output = { ...resource, mimeType: "application/json" };
  const target = { ...receipt, ...output, operation: "replace_existing_file", destination: "D:\\用户文档\\目标 $& $$.json" };
  const f = fixture(output);
  f.api.choose.mockResolvedValue({ ...preview(), operation: target.operation, preview: target });
  f.api.commit.mockResolvedValue({ schemaVersion: 1, profile, status: "saved", saved: true, receipt: target });
  await f.open();
  expect(f.container.textContent).toContain(target.destination);
  expect(f.api.commit).not.toHaveBeenCalled();
  await f.click("Cancel save");
  expect(f.api.cancel).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.api.commit).not.toHaveBeenCalled();
  await f.open();
  await f.click("Confirm replace file");
  expect(f.api.commit).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.onSaved).toHaveBeenCalledExactlyOnceWith(target);
  expect(f.container.querySelector('[role="status"]').textContent).toBe("Replaced file: " + target.destination);
});
it("late native picker results after target change or disposal are cancelled without writing", async () => {
  for (const action of [f => f.change(), f => f.c.destroy()]) {
    const f = fixture(); let resolve; f.api.choose.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
    const pending = f.open(); action(f); resolve(preview()); await pending; expect(f.api.cancel).toHaveBeenCalledOnce(); expect(f.api.commit).not.toHaveBeenCalled(); expect(f.container.children).toHaveLength(0);
  }
});
it("rejects mismatching source/destination receipts and cancels a malformed preview", async () => {
  const f = fixture(); const wrong = preview(); wrong.preview.source.owner.sessionId = "foreign"; f.api.choose.mockResolvedValueOnce(wrong);
  await f.open(); expect(f.api.cancel).toHaveBeenCalledOnce(); expect(f.container.textContent).toContain("could not be confirmed"); expect(f.api.commit).not.toHaveBeenCalled();
  await f.open(); f.api.commit.mockResolvedValueOnce({ schemaVersion: 1, profile, status: "saved", saved: true, receipt: { ...receipt, destination: "other" } });
  await f.click("Confirm save file"); expect(f.onSaved).not.toHaveBeenCalled(); expect(f.container.textContent).toContain("no write was retried");
});
it("ambiguous response offers only explicit read-only verification and never retries write", async () => {
  const f = fixture(); await f.open(); f.api.commit.mockRejectedValueOnce(Error("response lost")); await f.click("Confirm save file");
  expect(f.onSaved).not.toHaveBeenCalled();
  expect(f.container.textContent).not.toContain("Choose another location");
  await f.click("Check saved file"); expect(f.api.verify).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.api.commit).toHaveBeenCalledOnce(); expect(f.onSaved).toHaveBeenCalledOnce();
});
it("rechecks the same saved file after an unavailable or mismatched status without another write", async () => {
  const f = fixture();
  let rejectFirst;
  f.api.commit.mockRejectedValueOnce(Error("response lost"));
  f.api.verify.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
    .mockResolvedValueOnce({
      schemaVersion: 1, profile, status: "verified", saved: true,
      receipt: { ...receipt, destination: "D:\\different.html" },
    });
  await f.open();
  await f.click("Confirm save file");
  const check = [...f.container.querySelectorAll("button")].find(button => button.textContent === "Check saved file");
  check.focus();
  await f.click("Check saved file");
  expect(check.getAttribute("aria-disabled")).toBe("true");
  expect(document.activeElement).toBe(check);
  await f.click("Check saved file");
  expect(f.api.verify).toHaveBeenCalledTimes(1);

  rejectFirst(Error("read unavailable"));
  await flush();
  expect(check.isConnected).toBe(true);
  expect(check.hasAttribute("aria-disabled")).toBe(false);
  expect(document.activeElement).toBe(check);
  await f.click("Check saved file");
  expect(f.container.textContent).toContain("The chosen file could not be verified.");
  expect(f.onSaved).not.toHaveBeenCalled();
  await f.click("Check saved file");
  expect(f.api.verify.mock.calls).toEqual(Array.from({ length: 3 }, () => ["w", source, id]));
  expect(f.api.commit).toHaveBeenCalledOnce();
  expect(f.onSaved).toHaveBeenCalledExactlyOnceWith(receipt);
  expect(check.isConnected).toBe(false);
  expect(document.activeElement.textContent).toBe("Close");
});

it("a verification response after leaving cannot restore the save dialog", async () => {
  const f = fixture();
  let finish;
  f.api.commit.mockRejectedValueOnce(Error("response lost"));
  f.api.verify.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await f.open();
  await f.click("Confirm save file");
  await f.click("Check saved file");
  f.change();
  f.c.clear();
  finish({ schemaVersion: 1, profile, status: "verified", saved: true, receipt });
  await flush();
  expect(f.container.children).toHaveLength(0);
  expect(f.api.commit).toHaveBeenCalledOnce();
  expect(f.api.verify).toHaveBeenCalledOnce();
  expect(f.onSaved).not.toHaveBeenCalled();
});

it("cannot cancel or duplicate an explicitly committing export, and view disposal never deletes the saved file", async () => {
  const f = fixture(); await f.open(); let resolve; f.api.commit.mockImplementationOnce(() => new Promise(r => { resolve = r; }));
  await f.click("Confirm save file"); expect(f.container.querySelector("button").disabled).toBe(true); f.c.destroy();
  resolve({ schemaVersion: 1, profile, status: "saved", saved: true, receipt }); await flush(); expect(f.api.cancel).not.toHaveBeenCalled(); expect(f.onSaved).not.toHaveBeenCalled(); expect(f.notify).toHaveBeenCalledOnce();
});
it.each([
  ["resource_export_conflict", "Nothing was overwritten"],
  ["resource_export_source_conflict", "original input file"],
])("lets the user return to the picker after %s", async (code, message) => {
  const f = fixture();
  f.api.choose.mockRejectedValueOnce(code).mockResolvedValueOnce(null);
  await f.open();
  expect(f.container.textContent).toContain(message);
  expect(f.api.choose).toHaveBeenCalledTimes(1);
  await f.click("Choose another location…");
  expect(f.api.choose).toHaveBeenCalledTimes(2);
  expect(f.api.commit).not.toHaveBeenCalled();
  expect(f.container.children).toHaveLength(0);
});
it("requires a new grant and confirmation when the destination appears before commit", async () => {
  const f = fixture();
  const nextId = "22222222-2222-4222-8222-222222222222";
  const nextReceipt = { ...receipt, grantId: nextId, destination: "another-output.html" };
  f.api.choose.mockResolvedValueOnce(preview()).mockResolvedValueOnce({
    ...preview(), grantId: nextId, preview: nextReceipt,
  });
  f.api.commit.mockRejectedValueOnce(Error("resource_export_conflict")).mockResolvedValueOnce({
    schemaVersion: 1, profile, status: "saved", saved: true, receipt: nextReceipt,
  });
  await f.open();
  await f.click("Confirm save file");
  expect(f.api.choose).toHaveBeenCalledTimes(1);
  expect(f.container.textContent).not.toContain("Check saved file");
  await f.click("Choose another location…");
  expect(f.api.cancel).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.container.textContent).toContain(nextReceipt.destination);
  expect(f.api.commit).toHaveBeenCalledTimes(1);
  await f.click("Confirm save file");
  expect(f.api.commit).toHaveBeenLastCalledWith("w", source, nextId);
  expect(f.onSaved).toHaveBeenCalledExactlyOnceWith(nextReceipt);
});
it("shows a changed replacement and never confirms it again when the new picker is canceled", async () => {
  const output = { ...resource, mimeType: "application/json" };
  const replacement = { ...receipt, ...output, operation: "replace_existing_file", destination: "edited-output.json" };
  const f = fixture(output);
  f.api.choose.mockResolvedValueOnce({ ...preview(), operation: replacement.operation, preview: replacement })
    .mockResolvedValueOnce(null);
  f.api.commit.mockRejectedValueOnce("resource_export_destination_changed");
  await f.open();
  await f.click("Confirm replace file");
  expect(f.container.textContent).toContain("The selected destination changed. Choose it again before saving.");
  expect(f.container.textContent).not.toContain("Confirm replace file");
  expect(f.container.textContent).not.toContain("Check saved file");
  await f.click("Choose another location…");
  expect(f.api.cancel).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.api.commit).toHaveBeenCalledExactlyOnceWith("w", source, id);
  expect(f.api.verify).not.toHaveBeenCalled();
  expect(f.onSaved).not.toHaveBeenCalled();
  expect(f.container.children).toHaveLength(0);
});

it("other-location choice remains available even when managed project save is unavailable", async () => {
  const f = fixture(); const save = createResourceSave({ gateway: { exports: f.api, prepareResourceSave: async () => { throw Error("permission_denied"); } }, getTarget: () => ({ workspaceId: "w" }), isCurrent: () => true });
  save.open(resource, owner, f.container, f.onSaved); await flush(); await f.click("Choose another location…");
  expect(f.api.choose).toHaveBeenCalledOnce(); expect(f.container.textContent).toContain(receipt.destination); save.destroy();
});
