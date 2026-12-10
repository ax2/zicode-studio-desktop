import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { ManualToolResultActions } from "./ManualToolResultActions";
import { webcrypto, createHash } from "node:crypto";
import { emptyAccess } from "../commandPalette/tool-access";
import type { CapturedToolResponse, ResultActionsGateway } from "../../../../public/native/plugins/plugin-result-actions.js";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.replaceChildren(); vi.unstubAllGlobals(); });
const scope = { sceneId: "programming", workspaceId: "workspace", pluginId: "source", capabilityId: "decode" };
async function mount(owner = scope, textExports?: ResultActionsGateway["textExports"]) {
  setLocale("en");
  vi.stubGlobal("crypto", webcrypto);
  const store = { read: vi.fn(async () => emptyAccess()), mutate: vi.fn(async () => emptyAccess()) };
  const recentChanged = vi.fn();
  const gateway = {
    textExports,
    prepareSave: vi.fn(async () => ({ grantId: "save-grant", preview: { title: "QA", text: "a+b 中", byteLength: 7, packageVersion: "1", workspaceId: "workspace" } })),
    commitSave: vi.fn(async () => ({ schemaVersion: 1, artifact: { id: "11111111-1111-4111-8111-111111111111" }, replayed: false })),
    saveStatus: vi.fn(async (): Promise<{ schemaVersion: number; status: "saved" | "unknown"; artifactId?: string }> => ({ schemaVersion: 1, status: "unknown" })),
    searchTargets: vi.fn(async () => ({ revision: "catalog", total: 1, nextOffset: null,
      items: [{ title: "Encode", pluginId: "target", capabilityId: "encode", field: "text" }] })),
    prepareTransfer: vi.fn(async () => ({ grantId: "transfer-grant", preview: { text: "a+b 中", field: "text", inputs: {}, byteLength: 7,
      workspaceId: "workspace", target: { pluginId: "target", packageVersion: "1" } } })),
    commitTransfer: vi.fn(async (..._args: Parameters<ResultActionsGateway["commitTransfer"]>): Promise<CapturedToolResponse> =>
      ({ result: { ok: true, data: { text: "encoded" } }, resultRef: { resultId: "receiver-result" }, replayed: false })),
    cancelTransfer: vi.fn(async (): ReturnType<ResultActionsGateway["cancelTransfer"]> => ({ schemaVersion: 1, status: "cancellation_requested" })),
    transferStatus: vi.fn(async () => ({ schemaVersion: 1, status: "ready" as const })),
  };
  const busy = vi.fn();
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  const render = async (resultId: string, workspaceId = "workspace", response: CapturedToolResponse = { result: {}, resultRef: { resultId } }) => { await act(async () => root.render(
    <ManualToolResultActions response={response} scope={{ ...owner, workspaceId }} gateway={gateway} onBusy={busy} accessStore={store} onRecentChange={recentChanged} />)); };
  await render("source-result");
  const click = async (text: string) => { await act(async () => {
    const button = [...container.querySelectorAll("button")].find(node => node.textContent === text);
    if (!button) throw new Error(`Missing button: ${text}`);
    button.click();
  }); };
  return { container, gateway, busy, click, render, store, recentChanged };
}

it("previews and cancels without writing; only confirmation uses the Host grant", async () => {
  const { container, gateway, busy, click } = await mount();
  await click("Preview save"); expect(gateway.commitSave).not.toHaveBeenCalled();
  expect(container.querySelector("pre")?.textContent).toBe("a+b 中");
  await click("Cancel save"); expect(gateway.commitSave).not.toHaveBeenCalled();
  await click("Preview save"); await click("Confirm save");
  expect(gateway.commitSave).toHaveBeenCalledWith(scope, "save-grant");
  expect(busy.mock.calls).toEqual([[true], [false]]);
  expect(container.textContent).toContain("Saved to results.");
});

it("recovers a lost save receipt through the tool center without repeating the write", async () => {
  const { container, gateway, click } = await mount();
  gateway.commitSave.mockRejectedValueOnce(new Error("response lost"));
  gateway.saveStatus.mockResolvedValueOnce({ schemaVersion: 1, status: "saved", artifactId: "11111111-1111-4111-8111-111111111111" });
  await click("Preview save");
  await click("Confirm save");
  await vi.waitFor(() => expect(container.textContent).toContain("Verified saved result"));
  expect(gateway.saveStatus).toHaveBeenCalledWith(scope, "save-grant");
  expect(gateway.commitSave).toHaveBeenCalledTimes(1);
});

it("searches compatible receivers and executes only after confirming the field mapping", async () => {
  const { container, gateway, busy, click, store, recentChanged } = await mount();
  await click("Send to tool");
  expect(gateway.searchTargets).toHaveBeenCalledWith(scope, "source-result", "", 0, null,
    { signal: expect.any(AbortSignal) });
  await click("Encode · target · field text");
  expect(gateway.prepareTransfer).toHaveBeenCalledWith(scope, "source-result", { pluginId: "target", capabilityId: "encode" }, "text", {});
  expect(gateway.commitTransfer).not.toHaveBeenCalled();
  expect(store.mutate).not.toHaveBeenCalled();
  await click("Confirm transfer and run");
  expect(gateway.commitTransfer).toHaveBeenCalledWith(scope, "transfer-grant", { signal: expect.any(AbortSignal) });
  expect(container.querySelector('[aria-label="Transferred result"]')?.textContent).toBe("encoded");
  expect(busy.mock.calls).toEqual([[true], [false]]);
  await vi.waitFor(() => expect(store.mutate).toHaveBeenCalledWith({ sceneId: "programming", workspaceId: "workspace" },
    { kind: "recentRecord", id: `manual.tool:${createHash("sha256").update(JSON.stringify(["target", "encode"])).digest("hex")}` }));
  expect(recentChanged).toHaveBeenCalledTimes(1);
  await click("Preview save");
  expect(gateway.prepareSave).toHaveBeenLastCalledWith({ ...scope, pluginId: "target", capabilityId: "encode" }, "receiver-result", "encode result");
});

it("does not record cancellation, business failure or replayed grant responses", async () => {
  const { gateway, click, store } = await mount();
  await click("Send to tool"); await click("Encode · target · field text"); await click("Cancel transfer");
  expect(store.mutate).not.toHaveBeenCalled();
  await click("Send to tool"); await click("Encode · target · field text");
  gateway.commitTransfer.mockResolvedValueOnce({ result: { ok: false, data: { text: "" } }, resultRef: { resultId: "ignored" }, replayed: false });
  await click("Confirm transfer and run");
  expect(store.mutate).not.toHaveBeenCalled();
  await click("Cancel transfer"); await click("Send to tool"); await click("Encode · target · field text");
  gateway.commitTransfer.mockResolvedValueOnce({ result: { ok: true, data: { text: "cached" } }, resultRef: { resultId: "cached" }, replayed: true });
  await click("Confirm transfer and run");
  expect(store.mutate).not.toHaveBeenCalled();
});

it("releases the tool-center busy lock after a terminal cancellation without waiting for the old transport", async () => {
  const { container, gateway, busy, click, store } = await mount();
  let rejectOld!: (reason: Error) => void;
  gateway.commitTransfer.mockImplementationOnce(() => new Promise((_, reject) => { rejectOld = reject; }));
  gateway.cancelTransfer.mockResolvedValueOnce({ schemaVersion: 1, status: "cancelled" });
  await click("Send to tool"); await click("Encode · target · field text"); await click("Confirm transfer and run");
  expect(busy.mock.calls).toEqual([[true]]);
  await click("Cancel transfer");
  expect(busy.mock.calls).toEqual([[true], [false]]);
  expect(container.textContent).toContain("Receiver tool cancelled");
  expect(gateway.commitTransfer.mock.calls[0][2]?.signal?.aborted).toBe(true);
  await click("Cancel transfer");
  const preview = await gateway.prepareTransfer.getMockImplementation()?.();
  if (!preview) throw Error("Expected the fixture transfer preview");
  gateway.prepareTransfer.mockResolvedValueOnce({ ...preview, grantId: "new-transfer-grant" });
  let finishNew!: (value: CapturedToolResponse) => void;
  gateway.commitTransfer.mockImplementationOnce(() => new Promise(resolve => { finishNew = resolve; }));
  await click("Send to tool"); await click("Encode · target · field text"); await click("Confirm transfer and run");
  expect(busy.mock.calls).toEqual([[true], [false], [true]]);
  const [, newGrant, newOptions] = gateway.commitTransfer.mock.calls[1];
  expect(newGrant).toBe("new-transfer-grant");
  expect(newOptions?.signal?.aborted).toBe(false);
  await act(async () => rejectOld(Error("result_transfer_cancelled")));
  expect(busy.mock.calls).toEqual([[true], [false], [true]]);
  expect(container.textContent).toContain("Running receiver tool");
  expect(store.mutate).not.toHaveBeenCalled();
  await act(async () => finishNew({ result: { ok: true, data: { text: "second result" } }, resultRef: { resultId: "second-result" } }));
  expect(busy.mock.calls).toEqual([[true], [false], [true], [false]]);
  expect(container.querySelector('[aria-label="Transferred result"]')?.textContent).toBe("second result");
  expect(gateway.cancelTransfer).toHaveBeenCalledExactlyOnceWith(scope, "transfer-grant");
  expect(gateway.transferStatus).not.toHaveBeenCalled();
});

it("keeps a successful receiver result when history fails and never offers a computation retry", async () => {
  const { container, gateway, click, store } = await mount();
  store.mutate.mockRejectedValueOnce(new Error("storage unavailable"));
  await click("Send to tool"); await click("Encode · target · field text"); await click("Confirm transfer and run");
  await vi.waitFor(() => expect(container.textContent).toContain("Tool completed, but history could not be saved."));
  expect(container.querySelector('[aria-label="Transferred result"]')?.textContent).toBe("encoded");
  expect(container.textContent).not.toContain("Transfer failed");
  expect(container.textContent).not.toContain("Confirm transfer and run");
  expect(gateway.commitTransfer).toHaveBeenCalledTimes(1);
});

it("discards a late receiver response after a workspace switch", async () => {
  const { gateway, click, render, store } = await mount();
  let resolve!: (value: Awaited<ReturnType<typeof gateway.commitTransfer>>) => void;
  gateway.commitTransfer.mockImplementation(() => new Promise(done => { resolve = done; }));
  await click("Send to tool"); await click("Encode · target · field text"); await click("Confirm transfer and run");
  await render("other", "another-workspace");
  await act(async () => resolve({ result: { ok: true, data: { text: "stale" } }, resultRef: { resultId: "stale" }, replayed: false }));
  expect(store.mutate).not.toHaveBeenCalled();
});

it("records successful execution even when its result cannot be captured", async () => {
  const { gateway, click, store, container } = await mount();
  gateway.commitTransfer.mockResolvedValueOnce({ result: { ok: true, data: { text: "done" } }, resultCaptureError: { code: "result_profile_unsupported" } });
  await click("Send to tool"); await click("Encode · target · field text"); await click("Confirm transfer and run");
  await vi.waitFor(() => expect(store.mutate).toHaveBeenCalledTimes(1));
  expect(container.textContent).toContain("result_profile_unsupported");
  expect(container.querySelector('[aria-label="Transferred result"]')?.textContent).toBe("done");
  expect(container.querySelector("details")?.open).toBe(false);
});

it("does not duplicate a source result already rendered by the tool detail view", async () => {
  const { container, gateway, render } = await mount();
  await render("unused", "workspace", { result: { ok: true, data: { text: "large original result" } }, resultCaptureError: { code: "result_budget_exceeded" } });
  expect(container.querySelector("pre")).toBeNull();
  expect(container.querySelector('[role="status"]')?.textContent).toContain("current capacity");
  expect(container.querySelector("details")?.open).toBe(false);
  expect(gateway.prepareSave).not.toHaveBeenCalled();
  expect(gateway.commitSave).not.toHaveBeenCalled();
});

it("records the receiver of each confirmed hop, not the original source", async () => {
  const { gateway, click, store } = await mount();
  await click("Send to tool"); await click("Encode · target · field text"); await click("Confirm transfer and run");
  await vi.waitFor(() => expect(store.mutate).toHaveBeenCalledTimes(1));
  gateway.searchTargets.mockResolvedValueOnce({ revision: "next", total: 1, nextOffset: null,
    items: [{ title: "Next", pluginId: "third", capabilityId: "next", field: "text" }] });
  await click("Send to tool"); await click("Next · third · field text"); await click("Confirm transfer and run");
  await vi.waitFor(() => expect(store.mutate).toHaveBeenCalledTimes(2));
  expect(store.mutate).toHaveBeenLastCalledWith({ sceneId: "programming", workspaceId: "workspace" },
    { kind: "recentRecord", id: `manual.tool:${createHash("sha256").update(JSON.stringify(["third", "next"])).digest("hex")}` });
});

it("discards late previews when a new result or workspace replaces the source", async () => {
  const { container, gateway, click, render } = await mount();
  let resolve!: (value: Awaited<ReturnType<typeof gateway.prepareSave>>) => void;
  gateway.prepareSave.mockImplementation(() => new Promise(done => { resolve = done; }));
  await click("Preview save");
  await render("new-result", "other-workspace");
  await act(async () => resolve({ grantId: "stale", preview: { title: "stale", text: "stale", byteLength: 5, packageVersion: "1", workspaceId: "workspace" } }));
  expect(container.textContent).not.toContain("stale");
  expect(gateway.commitSave).not.toHaveBeenCalled();
});

it.each([
  { format: "png", capabilityId: "devtools.compute.qr.png", mimeType: "image/png", label: "Save PNG as…" },
  { format: "png", capabilityId: "devtools.qr.png", mimeType: "image/png", label: "Save PNG as…" },
  { format: "csv", capabilityId: "devtools.compute.transform.integer", mimeType: "text/csv", label: "Save CSV as…" },
  { format: "json", capabilityId: "devtools.compute.transform.integer", mimeType: "application/json", label: "Save JSON as…" },
  { format: "csv", capabilityId: "devtools.compute.merge.left", mimeType: "text/csv", label: "Save CSV as…" },
  { format: "json", capabilityId: "devtools.compute.merge.columns", mimeType: "application/json", label: "Save JSON as…" },
  { format: "csv", capabilityId: "devtools.table-merge.left", mimeType: "text/csv", label: "Save CSV as…" },
  { format: "json", capabilityId: "devtools.table-merge.append", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compute.quality.json", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compute.quality.csv", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compute.quality.tsv", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compare.json.path", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compare.json.diff.ordered", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compare.json.diff.unordered", mimeType: "application/json", label: "Save JSON as…" },
  { format: "json", capabilityId: "devtools.compute.table.json", mimeType: "application/json", label: "Save JSON as…" },
  { format: "csv", capabilityId: "devtools.compute.table.csv", mimeType: "text/csv", label: "Save CSV as…" },
  { format: "json", capabilityId: "devtools.compute.table.query", mimeType: "application/json", label: "Save JSON as…" },
  { format: "csv", capabilityId: "devtools.compute.table.query", mimeType: "text/csv", label: "Save CSV as…" },
  { format: "tsv", capabilityId: "devtools.compute.table.query", mimeType: "text/tab-separated-values", label: "Save TSV as…" },
  { format: "text", capabilityId: "devtools.compare.text.diff", mimeType: "text/plain", label: "Save diff report as text…" },
  { format: "text", capabilityId: "devtools.compare.regex.matches", mimeType: "text/plain", label: "Save matches as text…" },
  { format: "text", capabilityId: "devtools.transforms.stats.inspect", mimeType: "text/plain", label: "Save text statistics as TXT…" },
] as const)("saves only a Host-verified $format after choosing and confirming a destination", async ({
  format, capabilityId, mimeType, label,
}) => {
  const plainText = format === "text";
  const pluginId = "com.zicode." + capabilityId.split(".").slice(0, 2).join(".");
  const owner = { ...scope, pluginId, capabilityId };
  const resultId = "22222222-2222-4222-8222-222222222222";
  const grantId = "33333333-3333-4333-8333-333333333333";
  const exportDescriptor = { mimeType, byteLength: 124, contentVersion: "a".repeat(64) };
  const profile = plainText ? "result.export.text.draft1" : `result.export.${format}.v1`;
  const preview = { ...exportDescriptor, schemaVersion: 1, profile, grantId, resultId, destination: `D:/selected/fixture.${plainText ? "txt" : format}` };
  const exports = {
    choose: vi.fn().mockResolvedValueOnce(null).mockResolvedValue({
      schemaVersion: 1, profile, grantId, preview, expiresInSeconds: 60, operation: "create_new_file", requiresConfirmation: true, saved: false,
    }),
    commit: vi.fn(async () => ({ schemaVersion: 1, profile, status: "saved", saved: true, receipt: preview })),
    cancel: vi.fn(async () => {}),
    verify: vi.fn(),
  };
  const { container, click, render, busy, gateway } = await mount(owner, exports);
  const result = { contractVersion: "1.0.0-rc.1", ok: true, data: { text: "displayed source" } };
  await render(resultId, scope.workspaceId, { result, resultRef: { schemaVersion: 1, resultId } });
  expect(container.textContent).not.toContain(label);
  const resultRef = plainText ? { schemaVersion: 1, resultId, ...exportDescriptor }
    : { schemaVersion: 1, resultId, [`${format}Export`]: exportDescriptor };
  const source = { scope: owner, resultId, ...(plainText ? {} : { format }) };
  await render(resultId, scope.workspaceId, { result: { ...result, ok: false }, resultRef });
  expect(container.textContent).not.toContain(label);
  await render(resultId, scope.workspaceId, { result, resultRef });
  await click(label);
  expect(container.querySelector("dialog")).toBeNull();
  expect(exports.commit).not.toHaveBeenCalled();
  await click(label);
  expect(container.querySelector("dialog")?.textContent).toContain(preview.destination);
  expect(exports.choose).toHaveBeenLastCalledWith(scope.workspaceId, source);
  expect(exports.commit).not.toHaveBeenCalled();
  await click("Cancel save");
  expect(exports.cancel).toHaveBeenCalledTimes(1);
  expect(exports.commit).not.toHaveBeenCalled();
  await click(label);
  await click("Confirm save file");
  expect(exports.commit).toHaveBeenCalledExactlyOnceWith(scope.workspaceId, source, grantId);
  expect(busy.mock.calls).toEqual([[true], [false]]);
  expect(container.querySelector("dialog")?.textContent).toContain("Saved copy:");
  expect(gateway.prepareSave).not.toHaveBeenCalled();
});

it("rejects a Workbench TSV descriptor labeled as CSV", async () => {
  const owner = { ...scope, pluginId: "com.zicode.devtools.compute", capabilityId: "devtools.compute.table.query" };
  const exports = { choose: vi.fn(), commit: vi.fn(), cancel: vi.fn(), verify: vi.fn() };
  const resultId = "22222222-2222-4222-8222-222222222222";
  const { container, render } = await mount(owner, exports);
  await render(resultId, owner.workspaceId, {
    result: { ok: true, data: { text: "report" } },
    resultRef: { schemaVersion: 1, resultId, tsvExport: { mimeType: "text/csv", byteLength: 16, contentVersion: "a".repeat(64) } },
  });
  expect(container.textContent).not.toContain("Save TSV as…");
  expect(container.textContent).not.toContain("Save CSV as…");
  expect(exports.choose).not.toHaveBeenCalled();
});
