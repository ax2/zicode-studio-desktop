import { webcrypto } from "node:crypto";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterAll, beforeAll, afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { translateDocument } from "i18n";
import { ManualToolDirectory } from "./ManualToolDirectory";
import type { ManualTool, ManualToolApi, ToolDetail, ViewOperation } from "./manual-tools";
import { emptyAccess, type ToolAccessStore } from "../commandPalette/tool-access";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: ReturnType<typeof createRoot>[] = [];
// jsdom does not implement the browser's top-layer modal/focus behavior.
const dialogDescriptors = { showModal: Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "showModal"), close: Object.getOwnPropertyDescriptor(HTMLDialogElement.prototype, "close") };
beforeAll(() => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value(this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value(this: HTMLDialogElement) { this.open = false; } });
});
afterAll(() => {
  for (const key of ["showModal", "close"] as const) {
    const descriptor = dialogDescriptors[key];
    if (descriptor) Object.defineProperty(HTMLDialogElement.prototype, key, descriptor);
    else Reflect.deleteProperty(HTMLDialogElement.prototype, key);
  }
});
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.replaceChildren(); vi.useRealTimers(); });
const scope = { sceneId: "programming", workspaceId: "workspace" };
const tool = (index: number): ManualTool => ({ toolId: `["fixture","text.${index}"]`, accessId: `manual.tool:${index}`,
  pluginId: "fixture", capabilityId: `text.${index}`, title: `Text ${index}`, applicationName: "Fixture", publisher: "Studio", version: "0.1.0", enabled: true, runtime: "javascript" });
function api() {
  return {
    searchTools: vi.fn<ManualToolApi["searchTools"]>(async () => ({ items: [tool(0), tool(1)], total: 2, revision: "revision", nextOffset: null })),
    loadTool: vi.fn<ManualToolApi["loadTool"]>(async (_scene, selected) => ({ pluginId: "fixture", version: "0.1.0", revision: selected.revision, enabled: true,
      capability: { id: selected.capabilityId, inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] } }, permissions: [] })),
    invoke: vi.fn(async () => ({ result: { text: "completed" } })),
  } satisfies ManualToolApi;
}
async function mount(gateway: ManualToolApi, accessStore?: ToolAccessStore,
  openApplication: (pluginId: string, capabilityId: string) => (() => void) | undefined = () => undefined,
  openViewOperation?: (operation: ViewOperation, revision: string) => unknown,
  getResourceTarget?: () => { sceneId: string; workspaceId: string; instanceId: string; sessionId: string }) {
  setLocale("en"); vi.useFakeTimers();
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root);
  await act(async () => root.render(<ManualToolDirectory api={gateway} scope={scope} accessStore={accessStore} openApplication={openApplication} openViewOperation={openViewOperation} getResourceTarget={getResourceTarget} />));
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  return container;
}

it("opens a View operation through navigation without loading or executing a capability", async () => {
  const gateway = api();
  const operation: ViewOperation = { kind: "view-operation", toolId: "view-1", accessId: "view.operation:1",
    pluginId: "fixture", operationId: "example.health", viewId: "example.main", title: "Health",
    applicationName: "Fixture", publisher: "Studio", version: "0.1.0", enabled: true, runtime: "view" };
  gateway.searchTools.mockResolvedValue({ items: [operation], total: 1, revision: "revision", nextOffset: null });
  const navigate = vi.fn();
  const container = await mount(gateway, undefined, () => undefined, navigate);
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ includeViewOperations: true });
  await click(container, "Open in application");
  expect(navigate).toHaveBeenCalledWith(operation, "revision");
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("shows the ZiDevTools source beside the short card title and keeps the chosen plugin ID", async () => {
  const gateway = api();
  const entry = { ...tool(0), pluginId: "com.zicode.devtools.plugin-manifest-preview", publisher: "zicode",
    capabilityId: "devtools.plugin-manifest.preview", title: "ZiDevTools 插件清单预览", applicationName: "ZiDevTools 插件清单预览" };
  gateway.searchTools.mockResolvedValue({ items: [entry], total: 1, revision: "revision", nextOffset: null,
    sources: [{ pluginId: entry.pluginId, publisher: entry.publisher, title: entry.applicationName, count: 1, enabled: true }] });
  const container = await mount(gateway);
  expect(container.querySelector("article h2")?.textContent).toBe("插件清单预览");
  expect(container.querySelector(".tool-center-source .ui-badge")?.textContent).toBe("ZiDevTools");
  const source = container.querySelector<HTMLSelectElement>('select[aria-label="Tool source"]');
  const pluginOption = Array.from(source?.options ?? []).find(option => option.value === entry.pluginId);
  expect(pluginOption?.textContent).toBe(`插件清单预览 · ZiDevTools · ${entry.pluginId} · 1`);
  expect(container.querySelector("article button")?.getAttribute("aria-label")).toBe("Open tool: 插件清单预览");
  await click(container, "Open tool");
  expect(container.querySelector(".tool-detail h2")?.textContent).toBe("插件清单预览");
  expect(container.querySelector(".tool-open-title")?.textContent).toBe("插件清单预览");
  expect(container.querySelector(".tool-tab-close")?.getAttribute("aria-label")).toBe("Close tool: 插件清单预览");
  expect(gateway.loadTool).toHaveBeenCalledWith(scope.sceneId, expect.objectContaining({ pluginId: entry.pluginId,
    capabilityId: entry.capabilityId, revision: "revision" }));
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("identifies and opens identical directory titles from different plugins", async () => {
  const gateway = api();
  const first = { ...tool(0), title: "Text format", pluginId: "org.first.format" };
  const second = { ...tool(1), title: first.title, pluginId: "org.second.format" };
  gateway.searchTools.mockResolvedValue({ items: [first, second], total: 2, revision: "revision", nextOffset: null });
  const container = await mount(gateway);
  const cards = [...container.querySelectorAll("article")];
  expect(cards.map(card => card.querySelector("h2")?.textContent)).toEqual([first.title, second.title]);
  for (const [card, item] of [[cards[0], first], [cards[1], second]] as const) {
    const open = card.querySelector<HTMLButtonElement>("button");
    if (!open) throw new Error("Missing tool action");
    const source = open.getAttribute("aria-describedby");
    expect(document.getElementById(source ?? "")?.textContent).toContain(item.pluginId);
    await act(async () => open.click());
    expect(gateway.loadTool).toHaveBeenLastCalledWith(scope.sceneId, { pluginId: item.pluginId, capabilityId: item.capabilityId, revision: "revision" });
    await click(container, "Tool directory");
  }
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("passes the selected capability to the application navigation callback without executing it", async () => {
  const gateway = api();
  const navigate = vi.fn();
  const container = await mount(gateway, undefined, (pluginId, capabilityId) => () => navigate(pluginId, capabilityId));
  await click(container, "Open tool");
  await click(container, "Open tool interface");
  expect(navigate).toHaveBeenCalledWith("fixture", "text.0");
  expect(gateway.invoke).not.toHaveBeenCalled();
});
async function click(container: HTMLElement, label: string) {
  const button = [...container.querySelectorAll("button")].find(value => value.textContent === label);
  expect(button).toBeTruthy(); await act(async () => button?.click());
}

it("moves focus from the directory action to the opened tool for keyboard navigation", async () => {
  const gateway = api();
  const container = await mount(gateway);
  const open = container.querySelector<HTMLButtonElement>("article button");
  if (!open) throw Error("Missing directory action");
  for (let visit = 0; visit < 2; visit++) {
    open.focus();
    await act(async () => open.click());
    const selected = container.querySelector<HTMLButtonElement>("[data-open-tool-id][aria-pressed=true]");
    expect(selected?.dataset.openToolId).toBe(tool(0).toolId);
    expect(document.activeElement).toBe(selected);
    await act(async () => selected?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
    expect(document.activeElement?.getAttribute("data-open-tool-id")).toBe("");
  }
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("aborts an obsolete tool directory request when the search changes", async () => {
  const gateway = api();
  const container = await mount(gateway);
  const oldSignal = gateway.searchTools.mock.calls[0][2];
  const search = container.querySelector<HTMLInputElement>('input[type="search"]');
  expect(search).not.toBeNull();
  await act(async () => {
    if (search) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "JSON");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await vi.advanceTimersByTimeAsync(201);
  });
  expect(oldSignal?.aborted).toBe(true);
  expect(gateway.searchTools.mock.lastCall?.[2]?.aborted).toBe(false);
});

it("keeps the full tool directory available when a tray view arrives without history storage", async () => {
  const gateway = api();
  const container = await mount(gateway);
  await act(async () => {
    window.dispatchEvent(new CustomEvent("zicode:tool-view", { detail: "favorites" }));
    await vi.advanceTimersByTimeAsync(201);
  });
  expect(gateway.searchTools.mock.lastCall?.[1]).toEqual({ query: "", offset: 0, revision: null });
  expect(container.textContent).toContain("Text 0");
  expect(container.textContent).not.toContain("This list belongs to the current workspace");
});

async function dropFiles(container: HTMLElement, files: File[], isDirectory = false, receiver?: Element) {
  const dropzone = receiver ?? [...container.querySelectorAll("button")].find(button => button.textContent === "Choose or drop up to four files");
  expect(dropzone).toBeTruthy();
  const event = new Event("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: { types: ["Files"], files, items: [{ webkitGetAsEntry: () => ({ isDirectory }) }] },
  });
  await act(async () => dropzone?.dispatchEvent(event));
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(event.defaultPrevented).toBe(true);
}

it("uses only name and size to discover receivers, then discards unconfirmed files when leaving a tool", async () => {
  const receiver = { ...tool(0), runtime: "wasi", fileInputMatch: "declared" as const };
  const gateway = { ...api(), prepareResource: vi.fn(), appendResource: vi.fn(), commitResource: vi.fn(),
    revokeResource: vi.fn(), invokeResource: vi.fn(), readResource: vi.fn(), cancelResource: vi.fn() };
  gateway.searchTools.mockResolvedValue({ items: [receiver], total: 1, revision: "revision", nextOffset: null });
  gateway.loadTool.mockImplementation(async (_scene, selected) => ({ pluginId: "fixture", version: receiver.version,
    revision: selected.revision, enabled: true, resourceInputProfile: "resource.wasi.input.draft2",
    capability: { id: receiver.capabilityId, inputSchema: { type: "object", properties: {} } },
    permissions: [{ name: "resource.read", granted: true, required: true, reason: "Fixture" }] }));
  const container = await mount(gateway, undefined, undefined, undefined, () => ({ ...scope, instanceId: "instance", sessionId: "session" }));
  const file = new File(["abc"], "预算$$-{bytes}.txt", { type: "text/plain" });
  const read = vi.fn();
  Object.defineProperty(file, "arrayBuffer", { value: read });
  await dropFiles(container, [file]);
  expect(container.textContent).toContain("Selected: 预算$$-{bytes}.txt · 3 bytes");
  expect(gateway.searchTools.mock.lastCall?.[1]).toEqual({ query: "", offset: 0, revision: null, resourceOnly: true, fileName: file.name });
  expect(gateway.loadTool).not.toHaveBeenCalled();
  const open = container.querySelector<HTMLButtonElement>("article button");
  open?.focus();
  await act(async () => open?.click());
  const selected = container.querySelector<HTMLButtonElement>("[data-open-tool-id][aria-pressed=true]");
  expect(selected?.dataset.openToolId).toBe(receiver.toolId);
  expect(document.activeElement).toBe(selected);
  expect(container.textContent).toContain("Selected: 预算$$-{bytes}.txt · 3 bytes · plugin Fixture 0.1.0");
  const confirm = [...container.querySelectorAll("button")].find(button => button.textContent === "Confirm file sharing");
  expect(confirm?.disabled).toBe(false);
  await act(async () => selected?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
  expect(document.activeElement?.getAttribute("data-open-tool-id")).toBe("");
  expect(confirm?.disabled).toBe(true);
  expect(container.textContent).not.toContain("Selected: 预算$$-{bytes}.txt");
  expect(read).not.toHaveBeenCalled();
  expect(gateway.prepareResource).not.toHaveBeenCalled();
  expect(gateway.invokeResource).not.toHaveBeenCalled();
});

it.each(["directory", "card"])("hands off files from the %s in order and shares them only after separate confirmation", async entry => {
  const receiver = { ...tool(0), runtime: "wasi", fileInputMatch: "declared" as const };
  const gateway = {
    ...api(),
    prepareResource: vi.fn()
      .mockResolvedValueOnce({ resourceId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" })
      .mockResolvedValueOnce({ resourceId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" }),
    appendResource: vi.fn().mockResolvedValueOnce({ uploadedBytes: 1 }).mockResolvedValueOnce({ uploadedBytes: 2 }),
    commitResource: vi.fn(async reference => ({
      ...reference,
      confirmed: true,
      byteLength: reference.resourceId.startsWith("a") ? 1 : 2,
    })),
    revokeResource: vi.fn(async () => ({})),
    invokeResource: vi.fn(), readResource: vi.fn(), cancelResource: vi.fn(),
  };
  gateway.searchTools.mockResolvedValue({ items: [receiver], total: 1, revision: "revision", nextOffset: null });
  gateway.loadTool.mockImplementation(async (_scene, selected) => ({
    pluginId: receiver.pluginId, version: receiver.version, revision: selected.revision, enabled: true,
    resourceInputProfile: "resource.wasi.input.draft2",
    capability: { id: receiver.capabilityId, inputSchema: { type: "object", properties: {} }, resourceInputMin: 2, resourceInputMax: 2, resourceInputLabels: ["Left", "Right"] },
    permissions: [{ name: "resource.read", granted: true, required: true, reason: "Fixture" }],
  }));
  vi.stubGlobal("crypto", webcrypto);
  try {
    const container = await mount(gateway, undefined, undefined, undefined, () => ({ ...scope, instanceId: "instance", sessionId: "session" }));
    expect(container.querySelector<HTMLInputElement>('input[type="file"]')?.multiple).toBe(true);
    const first = new File(["a"], "z-$$-first.json");
    const second = new File(["bc"], "a-second.json");
    const reads = [vi.fn(async () => Uint8Array.of(97).buffer), vi.fn(async () => Uint8Array.of(98, 99).buffer)];
    Object.defineProperty(first, "arrayBuffer", { value: reads[0] });
    Object.defineProperty(second, "arrayBuffer", { value: reads[1] });
    const card = entry === "card" ? container.querySelector(".tool-center-card") : undefined;
    if (entry === "card") expect(card).not.toBeNull();
    await dropFiles(container, [first, second], false, card ?? undefined);
    const fileCriteria = { resourceOnly: true, selectedFileCount: 2, fileNames: [first.name, second.name] };
    if (entry === "card") {
      expect(gateway.searchTools).toHaveBeenCalledWith(scope.sceneId, { query: receiver.capabilityId, pluginId: receiver.pluginId,
        offset: 0, revision: "revision", ...fileCriteria });
    } else {
      expect(container.textContent).toContain("Selected files: z-$$-first.json, a-second.json. Their contents have not been shared.");
      expect(gateway.searchTools.mock.lastCall?.[1]).toEqual({ query: "", offset: 0, revision: null, ...fileCriteria });
      await click(container, "Open tool");
    }
    const items = [...container.querySelectorAll(".plugin-resource-file-list li")].map(item => item.textContent);
    expect(items[0]).toContain("z-$$-first.json");
    expect(items[1]).toContain("a-second.json");
    for (const read of reads) expect(read).not.toHaveBeenCalled();
    expect(gateway.prepareResource).not.toHaveBeenCalled();
    const run = [...container.querySelectorAll("button")].find(button => button.textContent === "Execute tool");
    expect(run?.disabled).toBe(true);
    await click(container, "Confirm file sharing");
    await act(async () => { await vi.waitFor(() => expect(run?.disabled).toBe(false)); });
    expect(gateway.prepareResource.mock.calls.map(([request]) => request.byteLength)).toEqual([1, 2]);
    expect(gateway.commitResource).toHaveBeenCalledTimes(2);
    expect(gateway.invokeResource).not.toHaveBeenCalled();
    await click(container, "Cancel file sharing");
    expect(run?.disabled).toBe(true);
    expect(gateway.revokeResource).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});

it("keeps unmatched card drops in the directory without reading the files", async () => {
  const receiver = { ...tool(0), runtime: "wasi" };
  const gateway = { ...api(), prepareResource: vi.fn(), invokeResource: vi.fn() };
  gateway.searchTools.mockImplementation(async (_scene, options) => ({
    items: options.resourceOnly ? [] : [receiver], total: options.resourceOnly ? 0 : 1, revision: "revision", nextOffset: null,
  }));
  const container = await mount(gateway);
  const card = container.querySelector(".tool-center-card");
  expect(card).not.toBeNull();
  const file = new File(["abc"], "unsupported.ext");
  const read = vi.fn();
  Object.defineProperty(file, "arrayBuffer", { value: read });
  await dropFiles(container, [file], false, card ?? undefined);
  expect(container.textContent).toContain("This tool cannot accept the selected files. Choose another tool.");
  expect(container.textContent).toContain("Selected: unsupported.ext · 3 bytes");
  expect(container.textContent).not.toContain("Confirm file sharing");
  expect(read).not.toHaveBeenCalled();
  expect(gateway.prepareResource).not.toHaveBeenCalled();
  expect(gateway.invokeResource).not.toHaveBeenCalled();
});

it("preserves same-name file selections and checks the receiving tool's current limits", async () => {
  const receiver = { ...tool(0), runtime: "wasi" };
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [receiver], total: 1, revision: "revision", nextOffset: null });
  gateway.loadTool.mockImplementation(async (_scene, selected) => ({
    pluginId: receiver.pluginId, version: receiver.version, revision: selected.revision, enabled: true,
    resourceInputProfile: "resource.wasi.input.draft2",
    capability: { id: receiver.capabilityId, inputSchema: {}, resourceInputMax: 1 },
    permissions: [{ name: "resource.read", granted: true, required: true, reason: "Fixture" }],
  }));
  const container = await mount(gateway);
  await dropFiles(container, [new File(["one"], "data.json"), new File(["two"], "data.json")]);
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ resourceOnly: true, selectedFileCount: 2 });
  expect(gateway.searchTools.mock.lastCall?.[1].fileNames).toBeUndefined();
  await click(container, "Open tool");
  expect(container.textContent).toContain("This tool cannot accept the selected number of files.");
  expect(container.textContent).toContain("Selected files: data.json, data.json.");
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("rejects dropped directories, preserves an unmatched source until cleared, and never prepares it", async () => {
  const gateway = api();
  gateway.searchTools.mockImplementation(async (_scene, options) => options.fileName
    ? { items: [], total: 0, revision: "revision", nextOffset: null }
    : { items: [tool(0)], total: 1, revision: "revision", nextOffset: null });
  const container = await mount(gateway);
  await dropFiles(container, [new File([], "fake-folder")], true);
  expect(container.textContent).toContain("Choose up to four files totaling at most 32 MiB.");
  expect(gateway.searchTools.mock.lastCall?.[1].fileName).toBeUndefined();
  await dropFiles(container, [new File(["abc"], "unknown.ext")]);
  expect(container.textContent).toContain("No matching tools");
  expect(container.textContent).toContain("Selected: unknown.ext · 3 bytes");
  const oversized = new File([], "oversized.txt");
  Object.defineProperty(oversized, "size", { value: 32 * 1024 * 1024 });
  await dropFiles(container, [oversized, new File(["a"], "extra.txt")]);
  expect(container.textContent).toContain("Choose up to four files totaling at most 32 MiB.");
  expect(container.textContent).toContain("Selected: unknown.ext · 3 bytes");
  await dropFiles(container, Array.from({ length: 5 }, (_, index) => new File(["a"], `${index}.txt`)));
  expect(container.textContent).toContain("Choose up to four files totaling at most 32 MiB.");
  expect(gateway.searchTools.mock.lastCall?.[1].fileName).toBe("unknown.ext");
  expect(gateway.loadTool).not.toHaveBeenCalled();
  await click(container, "Clear selected file");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1].resourceOnly).toBeUndefined();
  expect(container.textContent).toContain("Text 0");
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("defaults a file launch to resource tools, with metadata-only reversible filtering", async () => {
  const gateway = { ...api(), projectFiles: { entry: vi.fn(async () => "中文 & file.txt") } };
  const container = await mount(gateway);
  expect(gateway.projectFiles.entry).toHaveBeenCalledWith(scope.workspaceId);
  expect(gateway.searchTools.mock.lastCall?.[1].fileName).toBe("中文 & file.txt");
  expect(container.textContent).toContain("Plugin has not declared file types");
  expect(container.textContent).toContain("Selected file: 中文 & file.txt. Its contents have not been shared.");
  expect(gateway.searchTools).toHaveBeenLastCalledWith(scope.sceneId, expect.objectContaining({ resourceOnly: true, offset: 0, revision: null }), expect.any(AbortSignal));
  const input = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
  expect(input?.checked).toBe(true);
  await act(async () => { input?.click(); await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1].resourceOnly).toBeUndefined();
  expect(container.textContent).not.toContain("Selected file:");
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("asks the Host for tools that can accept the opened file count before paging", async () => {
  const gateway = { ...api(), projectFiles: { entry: vi.fn(async () => null),
    entries: vi.fn(async () => ["one.txt", "two.zip"]) } };
  gateway.searchTools.mockResolvedValue({ items: [
    { ...tool(0), fileInputMatch: "declared" },
    { ...tool(1), fileInputMatch: "unknown" },
  ], total: 2, revision: "revision", nextOffset: null });
  const container = await mount(gateway);
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ resourceOnly: true,
    selectedFileCount: 2, fileNames: ["one.txt", "two.zip"], offset: 0 });
  expect(gateway.searchTools.mock.lastCall?.[1].fileName).toBeUndefined();
  expect(container.textContent).toContain("support for at least 2 input files");
  expect(container.textContent).toContain("Selected files: one.txt, two.zip. Their contents have not been shared.");
  expect(container.textContent).toContain("Plugin declares support for every selected filename");
  expect(container.textContent).toContain("Plugin has not declared file types");
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("resets a paged directory when the opened selection size changes", async () => {
  const entries = vi.fn().mockResolvedValueOnce(["one.txt", "two.txt"])
    .mockResolvedValueOnce(["one.txt", "two.txt", "three.txt"]);
  const gateway = { ...api(), projectFiles: { entry: vi.fn(async () => null), entries } };
  gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 205,
    revision: "revision", nextOffset: 40 });
  const container = await mount(gateway);
  await click(container, "Next");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ selectedFileCount: 2,
    offset: 40, revision: "revision" });
  await act(async () => window.dispatchEvent(new Event("zicode:entry-changed")));
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ selectedFileCount: 3,
    offset: 0, revision: null });
});

it("keeps normal launches unfiltered and lets users opt into file tools", async () => {
  const gateway = { ...api(), projectFiles: { entry: vi.fn(async () => null) } };
  const container = await mount(gateway);
  expect(gateway.searchTools.mock.lastCall?.[1].resourceOnly).toBeUndefined();
  const input = container.querySelector<HTMLInputElement>('input[type="checkbox"]');
  await act(async () => { input?.click(); await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith(scope.sceneId, expect.objectContaining({ resourceOnly: true, offset: 0 }), expect.any(AbortSignal));
});

it("filters project directory tools separately without choosing or executing a directory", async () => {
  const gateway = { ...api(), projectDirectories: { choose: vi.fn(async () => null) } };
  const container = await mount(gateway);
  const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(boxes).toHaveLength(2);
  await act(async () => { boxes[1].click(); await vi.advanceTimersByTimeAsync(201); });
  expect(boxes[1].checked).toBe(true);
  expect(gateway.searchTools).toHaveBeenLastCalledWith(scope.sceneId, expect.objectContaining({ directoryOnly: true, offset: 0, revision: null }), expect.any(AbortSignal));
  await act(async () => { boxes[0].click(); await vi.advanceTimersByTimeAsync(201); });
  expect(boxes[0].checked).toBe(true);
  expect(boxes[1].checked).toBe(false);
  expect(gateway.searchTools.mock.lastCall?.[1].directoryOnly).toBeUndefined();
  expect(gateway.projectDirectories.choose).not.toHaveBeenCalled();
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("defaults an Explorer folder launch to directory tools and restores all tools on request", async () => {
  const gateway = { ...api(), projectFiles: { entry: vi.fn(async () => null) },
    projectDirectories: { entry: vi.fn(async () => "."), choose: vi.fn(async () => null) } };
  const container = await mount(gateway);
  expect(gateway.projectDirectories.entry).toHaveBeenCalledWith(scope.workspaceId);
  expect(gateway.searchTools).toHaveBeenLastCalledWith(scope.sceneId,
    expect.objectContaining({ directoryOnly: true, offset: 0, revision: null }), expect.any(AbortSignal));
  const boxes = container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]');
  expect(boxes[0].checked).toBe(false);
  expect(boxes[1].checked).toBe(true);
  await act(async () => { boxes[1].click(); await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1].directoryOnly).toBeUndefined();
  expect(gateway.projectDirectories.choose).not.toHaveBeenCalled();
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("falls back to the full directory when the Explorer folder hint fails", async () => {
  const gateway = { ...api(), projectDirectories: { entry: vi.fn(async () => { throw Error("unavailable"); }), choose: vi.fn(async () => null) } };
  const container = await mount(gateway);
  expect(container.textContent).toContain("The opened folder could not be checked");
  expect(gateway.searchTools.mock.lastCall?.[1].directoryOnly).toBeUndefined();
  expect(gateway.projectDirectories.choose).not.toHaveBeenCalled();
});

it("keeps full opened-tool names and reveals the selected item without executing or reloading it", async () => {
  const gateway = api();
  const container = await mount(gateway);
  await click(container, "Open tool");
  await click(container, "Tool directory");
  await act(async () => (container.querySelectorAll("article")[1].querySelector("button") as HTMLButtonElement).click());
  const strip = container.querySelector<HTMLFieldSetElement>(".tool-open-switcher");
  expect(strip).not.toBeNull();
  const last = strip?.querySelector<HTMLButtonElement>('[title="Text 1"]');
  expect(last?.getAttribute("aria-pressed")).toBe("true");
  const rectangle = (left: number, right: number) => ({ left, right, width: right - left, top: 0, bottom: 40, height: 40, x: left, y: 0, toJSON() {} });
  const frame = vi.spyOn(strip as HTMLFieldSetElement, "getBoundingClientRect").mockReturnValue(rectangle(0, 300));
  const item = vi.spyOn(last?.parentElement as HTMLElement, "getBoundingClientRect").mockReturnValue(rectangle(400, 600));
  await click(container, "Text 0");
  await click(container, "Text 1");
  expect(strip?.scrollLeft).toBe(300);
  expect(last?.title).toBe("Text 1");
  const directoryButton = [...(strip?.querySelectorAll("button") ?? [])].find(button => button.textContent === "Tool directory");
  const first = vi.spyOn(directoryButton as HTMLButtonElement, "getBoundingClientRect").mockReturnValue(rectangle(-300, -180));
  await click(container, "Tool directory");
  expect(strip?.scrollLeft).toBe(0);
  expect(gateway.loadTool).toHaveBeenCalledTimes(2);
  expect(gateway.invoke).not.toHaveBeenCalled();
  frame.mockRestore(); item.mockRestore(); first.mockRestore();
});

it("keeps four closable tabs while retaining sessions and close confirmation", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [0, 1, 2, 3].map(tool), total: 4, revision: "revision", nextOffset: null });
  const container = await mount(gateway);
  for (let index = 0; index < 4; index++) {
    if (index) await click(container, "Tool directory");
    await act(async () => (container.querySelectorAll("article")[index].querySelector("button") as HTMLButtonElement).click());
  }
  const strip = container.querySelector<HTMLFieldSetElement>(".tool-open-switcher");
  expect(strip?.querySelector("select")).toBeNull();
  expect(strip?.querySelectorAll(".tool-open-tab")).toHaveLength(4);
  expect(gateway.loadTool).toHaveBeenCalledTimes(4);
  await act(async () => strip?.querySelector<HTMLButtonElement>(`[data-open-tool-id='${tool(0).toolId}']`)?.click());
  expect(strip?.querySelector('[data-active="true"]')?.textContent).toContain("Text 0");
  expect(container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]')).not.toBeNull();
  expect(gateway.loadTool).toHaveBeenCalledTimes(4);
  expect(gateway.invoke).not.toHaveBeenCalled();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]')?.click());
  await click(document.body, "Close tool");
  expect(strip?.querySelector("select")).toBeNull();
  expect(strip?.querySelectorAll(".tool-open-item")).toHaveLength(3);
});

it("isolates a failed detail, preserves another tool's inputs and only recovers after explicit close/reopen", async () => {
  const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const gateway = api();
    const validDetail = gateway.loadTool.getMockImplementation();
    if (!validDetail) throw new Error("Missing test detail implementation");
    gateway.loadTool.mockImplementation(async (scene, selected) => {
      const detail = await validDetail(scene, selected);
      return selected.capabilityId === "text.1"
        ? { ...detail, permissions: null } as unknown as ToolDetail
        : detail;
    });
    const container = await mount(gateway);
    await click(container, "Open tool");
    const input = container.querySelector("textarea") as HTMLTextAreaElement;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "keep my input");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(container, "Tool directory");
    await act(async () => (container.querySelectorAll("article")[1].querySelector("button") as HTMLButtonElement).click());
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("Tool view unavailable");
    expect(container.textContent).toContain("Nothing was retried automatically");
    expect(gateway.invoke).not.toHaveBeenCalled();
    await click(container, "Text 0");
    expect(input.value).toBe("keep my input");
    const loads = gateway.loadTool.mock.calls.length;
    await click(container, "Text 1");
    expect(gateway.loadTool).toHaveBeenCalledTimes(loads);
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
    await act(async () => (container.querySelector('[role="alert"] button') as HTMLButtonElement).click());
    expect((container.querySelector('.manual-tool-directory-list') as HTMLElement).hidden).toBe(false);
    const close = container.querySelector('[aria-label="Close tool: Text 1"]') as HTMLButtonElement;
    expect(close.disabled).toBe(false);
    await act(async () => close.click());
    await click(document.body, "Close tool");
    expect(container.querySelector('[role="alert"]')).toBeNull();
    gateway.loadTool.mockImplementation(validDetail);
    await act(async () => (container.querySelectorAll("article")[1].querySelector("button") as HTMLButtonElement).click());
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(gateway.loadTool).toHaveBeenCalledTimes(loads + 1);
    expect(gateway.invoke).not.toHaveBeenCalled();
    await click(container, "Text 0");
    expect(input.value).toBe("keep my input");
    await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(gateway.invoke).toHaveBeenCalledTimes(1);
    expect((container.querySelector("[data-tool-result]") as HTMLTextAreaElement)?.value).toContain("completed");
  } finally { consoleError.mockRestore(); }
});

it("asks inside the app, defaults to cancel and preserves input on cancellation", async () => {
  const gateway = api(), container = await mount(gateway);
  await click(container, "Open tool");
  const input = container.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "keep draft"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]');
  await act(async () => trigger?.click());
  const dialog = document.querySelector("dialog");
  expect(dialog?.open).toBe(true);
  expect(dialog?.textContent).toContain("Text 0");
  expect(document.activeElement?.textContent).toBe("Cancel");
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
  expect(document.activeElement?.textContent).toBe("Close tool");
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true })));
  expect(document.activeElement?.textContent).toBe("Cancel");
  await click(document.body, "Cancel");
  expect(document.querySelector("dialog")).toBeNull();
  expect(input.value).toBe("keep draft");
  expect(document.activeElement).toBe(trigger);
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("handles modal cancellation without discarding and removes only the confirmed tool", async () => {
  const gateway = api(), container = await mount(gateway);
  await click(container, "Open tool");
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]');
  await act(async () => trigger?.click());
  await act(async () => document.querySelector("dialog")?.dispatchEvent(new Event("cancel", { bubbles: false, cancelable: true })));
  expect(document.querySelector("dialog")).toBeNull();
  expect(trigger?.isConnected).toBe(true);
  await act(async () => trigger?.click());
  await click(document.body, "Close tool");
  expect(trigger?.isConnected).toBe(false);
  expect(document.activeElement?.textContent).toBe("Tool directory");
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("cannot close a tool with an execution pending", async () => {
  const gateway = api(); let finish: ((value: { result: { text: string } }) => void) | undefined;
  gateway.invoke.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const container = await mount(gateway); await click(container, "Open tool");
  const input = container.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "run"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]');
  expect(trigger?.disabled).toBe(true);
  await act(async () => trigger?.click());
  expect(document.querySelector("dialog")).toBeNull();
  await act(async () => finish?.({ result: { text: "done" } }));
  expect(trigger?.disabled).toBe(false);
});

it("dismisses a pending close confirmation when the workspace changes", async () => {
  const gateway = api(), container = await mount(gateway);
  await click(container, "Open tool");
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]')?.click());
  expect(document.querySelector("dialog")).not.toBeNull();
  await act(async () => roots.at(-1)?.render(<ManualToolDirectory api={gateway} scope={{ ...scope, workspaceId: "another" }} openApplication={() => undefined} />));
  expect(document.querySelector("dialog")).toBeNull();
  expect(container.querySelector('[aria-label="Close tool: Text 0"]')).not.toBeNull();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("loads only selected schemas and executes explicitly with current scope/revision", async () => {
  const gateway = api(); const container = await mount(gateway);
  expect(gateway.loadTool).not.toHaveBeenCalled(); expect(gateway.invoke).not.toHaveBeenCalled();
  await click(container, "Open tool");
  expect(gateway.loadTool).toHaveBeenCalledTimes(1); expect(gateway.invoke).not.toHaveBeenCalled();
  const input = container.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(input, "中文\ntext"); input.dispatchEvent(new Event("input", { bubbles: true })); });
  await act(async () => container.querySelector("form")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  expect(gateway.invoke).toHaveBeenCalledWith("programming", "workspace", "fixture", "text.0", { text: "中文\ntext" }, { catalogRevision: "revision" });
  expect((container.querySelector("[data-tool-result]") as HTMLTextAreaElement)?.value).toContain("completed");
  await click(container, "Tool directory");
  const cards = container.querySelectorAll("article");
  await act(async () => (cards[1].querySelector("button") as HTMLButtonElement).click());
  await click(container, "Text 0");
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("中文\ntext");
  expect(gateway.loadTool).toHaveBeenCalledTimes(2);
});

it("combines categories with source, search and favorites before paging without loading tools", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [{ ...tool(0), description: "<img onerror=alert(1)>" }], total: 90, revision: "revision", nextOffset: 40,
    categories: [{ id: "text", count: 90 }, { id: "uncategorized", count: 1 }],
    sources: [{ pluginId: "fixture", title: "Fixture", count: 91, enabled: true }] });
  const store = { read: vi.fn(async () => ({ ...emptyAccess(), revision: 3 })), mutate: vi.fn(async () => emptyAccess()) };
  const container = await mount(gateway, store);
  expect(container.textContent).toContain("<img onerror=alert(1)>"); expect(container.querySelector("img")).toBeNull();
  const category = container.querySelector<HTMLSelectElement>('select[aria-label="Tool category"]');
  if (!category) throw Error("Missing tool category filter");
  await act(async () => { category.value = "text"; category.dispatchEvent(new Event("change", { bubbles: true })); await vi.advanceTimersByTimeAsync(201); });
  await click(container, "Next"); await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", categoryId: "text", offset: 40, revision: "revision" }, expect.any(AbortSignal));
  const source = container.querySelectorAll("select")[0];
  await act(async () => { source.value = "fixture"; source.dispatchEvent(new Event("change", { bubbles: true })); await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", categoryId: "text", pluginId: "fixture", offset: 0, revision: null }, expect.any(AbortSignal));
  await click(container, "Favorite tools"); await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", categoryId: "text", pluginId: "fixture", offset: 0, revision: null, view: "favorites", workspaceId: "workspace" }, expect.any(AbortSignal));
  expect(gateway.loadTool).not.toHaveBeenCalled(); expect(gateway.invoke).not.toHaveBeenCalled();
});

it("keeps filtered totals and facet counts current when the shell translates again", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 1000, revision: "r", nextOffset: 40,
    sources: [{ pluginId: "fixture", title: "Fixture", count: 1000, enabled: true }], categories: [{ id: "text", count: 1000 }] });
  const container = await mount(gateway);
  translateDocument(container);
  gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 1, revision: "r", nextOffset: null,
    sources: [{ pluginId: "fixture", title: "Fixture", count: 1, enabled: true }], categories: [{ id: "text", count: 1 }] });
  const category = container.querySelector<HTMLSelectElement>('select[aria-label="Tool category"]');
  if (!category) throw Error("Missing tool category filter");
  await act(async () => { category.value = "text"; category.dispatchEvent(new Event("change", { bubbles: true })); await vi.advanceTimersByTimeAsync(201); });
  translateDocument(container);
  expect(container.textContent).toContain("1 tools");
  expect(container.textContent).not.toContain("1000");
  expect(container.querySelectorAll("select")[0].textContent).toContain("Fixture · fixture · 1");
  expect(category.textContent).toContain("Text tools · 1");
});

it("requests favorites across the whole directory with scoped pagination rather than filtering the visible page", async () => {
  const gateway = api();
  const store = { read: vi.fn(async () => ({ ...emptyAccess(), revision: 3, favorites: [tool(204).accessId] })),
    mutate: vi.fn(async () => ({ ...emptyAccess(), revision: 4 })) };
  const container = await mount(gateway, store);
  gateway.searchTools.mockResolvedValue({ items: [tool(204)], total: 55, revision: "revision", accessRevision: 3, nextOffset: 40 });
  await click(container, "Favorite tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null, view: "favorites", workspaceId: "workspace" }, expect.any(AbortSignal));
  expect(container.textContent).toContain("Text 204");
  expect(gateway.loadTool).not.toHaveBeenCalled(); expect(gateway.invoke).not.toHaveBeenCalled();
  await click(container, "Next");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 40, revision: "revision", accessRevision: 3, view: "favorites", workspaceId: "workspace" }, expect.any(AbortSignal));
  await click(container, "Recently used tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null, view: "recent", workspaceId: "workspace" }, expect.any(AbortSignal));
});

it("removes a recent tool and confirms or cancels clearing within the current workspace", async () => {
  const gateway = api();
  const first = tool(0), second = tool(1);
  const state = {
    ...emptyAccess(), revision: 2, favorites: [first.accessId],
    recent: [{ id: first.accessId, usedAt: 2 }, { id: second.accessId, usedAt: 1 }],
  };
  const mutations = vi.fn<ToolAccessStore["mutate"]>(async (_scope, mutation) => {
    if (mutation.kind === "recentRemove") {
      state.recent = state.recent.filter(entry => entry.id !== mutation.id);
    } else if (mutation.kind === "recentClear") {
      state.recent = [];
    } else throw new Error("Expected a recent-record mutation");
    state.revision += 1;
    return { ...state };
  });
  const store: ToolAccessStore = { read: async () => ({ ...state }), mutate: mutations };
  gateway.searchTools.mockImplementation(async (_scene, options) => {
    const items = options.view === "recent" ? [first, second].filter(tool => state.recent.some(entry => entry.id === tool.accessId)) : [first, second];
    return { items, total: items.length, revision: "revision", accessRevision: state.revision, nextOffset: null };
  });
  const container = await mount(gateway, store);
  await click(container, "Recently used tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const remove = container.querySelector<HTMLButtonElement>('button[aria-label="Remove from recent tools: Text 0"]');
  expect(remove?.disabled).toBe(false);
  await act(async () => remove?.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(mutations).toHaveBeenLastCalledWith(scope, { kind: "recentRemove", id: first.accessId });
  expect(container.querySelector('button[aria-label="Remove from recent tools: Text 0"]')).toBeNull();
  expect(container.querySelector('button[aria-label="Remove from recent tools: Text 1"]')).toBeTruthy();

  await click(container, "Clear recent tools");
  await click(container, "Cancel");
  expect(mutations).toHaveBeenCalledTimes(1);
  await click(container, "Clear recent tools");
  const nextScope = { ...scope, workspaceId: "peer" };
  await act(async () => roots.at(-1)?.render(<ManualToolDirectory api={gateway} scope={nextScope} accessStore={store} openApplication={() => undefined} />));
  expect([...container.querySelectorAll("button")].some(button => button.textContent === "Confirm clear")).toBe(false);
  expect(mutations).toHaveBeenCalledTimes(1);
  await act(async () => roots.at(-1)?.render(<ManualToolDirectory api={gateway} scope={scope} accessStore={store} openApplication={() => undefined} />));
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  await click(container, "Clear recent tools");
  await click(container, "Confirm clear");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(mutations).toHaveBeenLastCalledWith(scope, { kind: "recentClear", revision: 3 });
  expect(state.recent).toEqual([]);
  expect(state.favorites).toEqual([first.accessId]);
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("moves a favorite across pages using the presented revision and keeps keyboard focus on that tool", async () => {
  const gateway = api();
  const ordered = Array.from({ length: 42 }, (_, index) => tool(index));
  let revision = 3;
  const state = () => ({ ...emptyAccess(), revision, favorites: ordered.map(item => item.accessId) });
  const store = { read: vi.fn(async () => state()), mutate: vi.fn<ToolAccessStore["mutate"]>(async (_scope, mutation) => {
    if (mutation.kind !== "favoriteSwap") throw Error("Expected favorite ordering");
    const first = ordered.findIndex(item => item.accessId === mutation.id);
    const second = ordered.findIndex(item => item.accessId === mutation.neighborId);
    [ordered[first], ordered[second]] = [ordered[second], ordered[first]];
    revision++;
    return state();
  }) };
  gateway.searchTools.mockImplementation(async (_scene, options) => ({
    items: ordered.slice(options.offset, options.offset + 40), total: ordered.length,
    revision: "catalog", accessRevision: revision, nextOffset: options.offset === 0 ? 40 : null,
  }));
  const container = await mount(gateway, store);
  await click(container, "Favorite tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(202); });
  const move = container.querySelector<HTMLButtonElement>('button[aria-label="Move favorite later: Text 39"]');
  if (!move) throw Error("Favorite reorder control missing");
  move.focus();
  await act(async () => move.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(202); });
  expect(store.mutate).toHaveBeenCalledWith(scope, {
    kind: "favoriteSwap", id: tool(39).accessId, neighborId: tool(40).accessId, revision: 3,
  });
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ offset: 40, accessRevision: 4, revision: "catalog" });
  const focused = container.querySelector('button[aria-label="Move favorite later: Text 39"]');
  expect(focused).not.toBeNull();
  expect(document.activeElement).toBe(focused);
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("removing a favorite restarts its personalized page", async () => {
  const gateway = api();
  const store = { read: vi.fn(async () => ({ ...emptyAccess(), revision: 3, favorites: [tool(0).accessId] })),
    mutate: vi.fn(async () => ({ ...emptyAccess(), revision: 4 })) };
  const container = await mount(gateway, store);
  await click(container, "Favorite tools"); await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const favorite = container.querySelector('[aria-label="Favorite: Text 0"]') as HTMLButtonElement;
  gateway.searchTools.mockResolvedValue({ items: [], total: 0, revision: "revision", accessRevision: 4, nextOffset: null });
  await act(async () => favorite.click()); await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(store.mutate).toHaveBeenCalledWith(scope, { kind: "favoriteSet", id: tool(0).accessId, enabled: false });
  expect(container.textContent).toContain("No matching tools");
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null, view: "favorites", workspaceId: "workspace" }, expect.any(AbortSignal));
});

it("removes only an unavailable favorite with the presented catalog and access revisions", async () => {
  const gateway = api();
  const healthy = tool(0);
  const removed = tool(1);
  let state = { ...emptyAccess(), revision: 3, favorites: [removed.accessId, healthy.accessId] };
  const store = { read: vi.fn(async () => state), mutate: vi.fn<ToolAccessStore["mutate"]>(async (_scope, mutation) => {
    if (mutation.kind !== "favoriteRemoveUnavailable" || mutation.id !== removed.accessId) throw Error("Unexpected deletion");
    state = { ...state, revision: 4, favorites: [healthy.accessId] };
    return state;
  }) };
  gateway.searchTools.mockImplementation(async () => ({
    items: [healthy], total: 1, revision: "catalog-r1", accessRevision: state.revision, nextOffset: null,
    ...(state.revision === 3 ? { unavailableFavorites: [{ id: removed.accessId, position: 1, title: "Removed Text Tool",
      source: "Demo Tools" }, { id: healthy.accessId, position: 1, title: "Stale position" }] } : {}),
  }));
  const container = await mount(gateway, store);
  expect(container.textContent).not.toContain("Unavailable favorite tools");
  await click(container, "Favorite tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const details = Array.from(container.querySelectorAll("details")).find(section => section.querySelector("summary")?.textContent === "Unavailable favorite tools");
  expect(details?.textContent).toContain("Demo Tools");
  expect(details?.textContent).not.toContain("Stale position");
  if (!details) throw new Error("Unavailable favorite section missing");
  details.open = true;
  const removal = container.querySelector<HTMLButtonElement>('button[aria-label="Remove favorite: Removed Text Tool"]');
  if (!removal) throw new Error("Unavailable favorite control missing");
  removal.focus();
  await act(async () => removal.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(store.mutate).toHaveBeenCalledExactlyOnceWith(scope, {
    kind: "favoriteRemoveUnavailable", id: removed.accessId, revision: 3, catalogRevision: "catalog-r1",
  });
  expect(state.favorites).toEqual([healthy.accessId]);
  expect(container.textContent).not.toContain("Unavailable favorite tools");
  expect(document.activeElement).toBe(container.querySelector('input[aria-label="Search individual tools"]'));
});

it("refreshes favorites when an unavailable tool has returned before removal", async () => {
  const gateway = api();
  const restored = tool(1);
  const state = { ...emptyAccess(), revision: 3, favorites: [restored.accessId] };
  let available = false;
  const store = { read: vi.fn(async () => state), mutate: vi.fn<ToolAccessStore["mutate"]>(async () => {
    available = true;
    throw new Error("tool_access_changed");
  }) };
  gateway.searchTools.mockImplementation(async () => ({
    items: available ? [restored] : [], total: available ? 1 : 0, revision: available ? "new" : "old",
    accessRevision: state.revision, nextOffset: null,
    ...(!available ? { unavailableFavorites: [{ id: restored.accessId, position: 1 }] } : {}),
  }));
  const container = await mount(gateway, store);
  await click(container, "Favorite tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const removal = container.querySelector<HTMLButtonElement>('button[aria-label="Remove favorite: Favorite at position 1"]');
  if (!removal) throw new Error("Legacy unavailable favorite control missing");
  await act(async () => removal.click());
  await act(async () => { await vi.advanceTimersByTimeAsync(401); });
  expect(store.read).toHaveBeenCalledTimes(2);
  expect(store.mutate).toHaveBeenCalledTimes(1);
  expect(state.favorites).toEqual([restored.accessId]);
  expect(container.textContent).toContain("Favorites changed. Review the updated list before removing another tool.");
  expect(container.querySelector('[aria-label="Favorite: Text 1"]')).toBeTruthy();
  expect(container.querySelector('[aria-label="Remove favorite: Favorite at position 1"]')).toBeNull();
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("keeps browsing available when access metadata fails and offers a retry", async () => {
  const gateway = api();
  const store = { read: vi.fn<ToolAccessStore["read"]>(async () => { throw new Error("unavailable"); }), mutate: vi.fn(async () => emptyAccess()) };
  const container = await mount(gateway, store);
  await act(async () => {
    window.dispatchEvent(new CustomEvent("zicode:tool-view", { detail: "favorites" }));
    await vi.advanceTimersByTimeAsync(201);
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Tool history could not be loaded or saved");
  expect(container.textContent).toContain("Text 0");
  expect(gateway.searchTools.mock.lastCall?.[1]).toEqual({ query: "", offset: 0, revision: null });
  expect([...container.querySelectorAll("button")].find(button => button.textContent === "Favorite tools")?.disabled).toBe(true);
  store.read.mockImplementation(async () => ({ ...emptyAccess(), favorites: [tool(0).accessId] }));
  await click(container, "Retry");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ view: "favorites", workspaceId: "workspace" });
});

it("preserves the changed favorite label during shell translation", async () => {
  const gateway = api();
  const store = { read: vi.fn(async () => emptyAccess()),
    mutate: vi.fn(async () => ({ ...emptyAccess(), revision: 1, favorites: [tool(0).accessId] })) };
  const container = await mount(gateway, store);
  translateDocument(container);
  const favorite = container.querySelector('[aria-label="Favorite: Text 0"]') as HTMLButtonElement;
  await act(async () => favorite.click());
  expect(favorite.textContent).toBe("Remove favorite");
  translateDocument(container);
  expect(favorite.textContent).toBe("Remove favorite");
});

it("keeps unsupported tools discoverable and never substitutes a JSON execute form", async () => {
  const gateway = api(); gateway.loadTool.mockImplementation(async (_scene, selected) => ({ pluginId: "fixture", version: "0.1.0", revision: selected.revision, enabled: true,
    capability: { id: selected.capabilityId, inputSchema: { type: "object", properties: { file: { type: "object", properties: { path: { type: "string", format: "uri" } } } } } }, permissions: [] }));
  const container = await mount(gateway); await click(container, "Open tool");
  expect(container.textContent).toContain("generic form cannot run it");
  expect(container.querySelector("form")).toBeNull(); expect(gateway.invoke).not.toHaveBeenCalled();
});

it("binds the next page to its revision and returns to the directory start", async () => {
  const gateway = api(); gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 205, revision: "revision", nextOffset: 40 });
  const container = await mount(gateway); const scroll = vi.fn();
  (container.querySelector(".manual-tool-directory") as HTMLElement).scrollIntoView = scroll;
  await click(container, "Next");
  expect(scroll).toHaveBeenCalledWith({ block: "start" });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 40, revision: "revision" }, expect.any(AbortSignal));
  expect(gateway.loadTool).not.toHaveBeenCalled(); expect(gateway.invoke).not.toHaveBeenCalled();
});

it("returns to the first page when a paged catalog snapshot changes, keeping opened tools", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValueOnce({ items: [tool(0)], total: 205, revision: "old", nextOffset: 40 })
    .mockRejectedValueOnce({ code: "catalog_changed" })
    .mockResolvedValueOnce({ items: [tool(1)], total: 1, revision: "new", nextOffset: null });
  const container = await mount(gateway);
  await click(container, "Open tool");
  await click(container, "Tool directory");
  await click(container, "Next");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenNthCalledWith(2, "programming", { query: "", offset: 40, revision: "old" }, expect.any(AbortSignal));
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null }, expect.any(AbortSignal));
  expect(container.textContent).toContain("Text 1");
  expect(container.querySelectorAll(".tool-open-item")).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("shows a first-page catalog error without retrying until requested", async () => {
  const gateway = api();
  gateway.searchTools.mockRejectedValueOnce({ code: "catalog_changed" })
    .mockResolvedValueOnce({ items: [tool(1)], total: 1, revision: "new", nextOffset: null });
  const container = await mount(gateway);
  expect(gateway.searchTools).toHaveBeenCalledTimes(1);
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Tool changed");
  await click(container, "Reload tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenCalledTimes(2);
  expect(container.textContent).toContain("Text 1");
});

it("reloads an opened tool against the current catalog after a stale detail response", async () => {
  const gateway = api();
  gateway.loadTool.mockRejectedValueOnce({ code: "catalog_changed" });
  gateway.searchTools.mockResolvedValueOnce({ items: [tool(0)], total: 1, revision: "old", nextOffset: null })
    .mockResolvedValueOnce({ items: [{ ...tool(0), version: "0.2.0" }], total: 1, revision: "new", nextOffset: null });
  const container = await mount(gateway);
  await click(container, "Open tool");
  expect(container.textContent).toContain("Tool changed");
  expect(gateway.invoke).not.toHaveBeenCalled();
  await click(container, "Reload tool details");
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", {
    query: "text.0", pluginId: "fixture", offset: 0, revision: null });
  expect(gateway.loadTool).toHaveBeenLastCalledWith("programming", {
    pluginId: "fixture", capabilityId: "text.0", revision: "new" });
  expect(container.textContent).toContain("0.2.0");
  expect(container.querySelector("form")).not.toBeNull();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it.each(["matching input", "permission change", "replacement tab"] as const)(
  "handles a delayed details reload with %s", async mode => {
    const gateway = api();
    gateway.searchTools.mockResolvedValueOnce({ items: [tool(0)], total: 1, revision: "old", nextOffset: null })
      .mockResolvedValueOnce({ items: [tool(0)], total: 1, revision: "new", nextOffset: null });
    const detail = gateway.loadTool.getMockImplementation();
    if (!detail) throw new Error("Missing test detail implementation");
    const resolveDetail: ManualToolApi["loadTool"] = async (scene, selected) => {
      const loaded = await detail(scene, selected);
      return mode === "permission change" && selected.revision === "new"
        ? { ...loaded, permissions: [{ name: "pi.tools.register", reason: "Requires review", required: false, granted: true }] }
        : loaded;
    };
    gateway.loadTool.mockImplementation(resolveDetail);
    gateway.invoke.mockRejectedValueOnce({ code: "catalog_changed" });
    const container = await mount(gateway);
    const input = () => container.querySelector<HTMLTextAreaElement>("form textarea");
    const editDraft = async (value: string) => {
      const field = input();
      expect(field).not.toBeNull();
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, value);
        field?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    await click(container, "Open tool");
    await editDraft("first attempt");
    await click(container, "Execute tool");
    let resume!: () => void;
    gateway.loadTool.mockImplementationOnce((scene, selected) => new Promise(resolve => {
      resume = () => { void resolveDetail(scene, selected).then(resolve); };
    }));
    await click(container, "Reload tool details");
    if (mode === "replacement tab") {
      await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Close tool: Text 0"]')?.click());
      await click(document.body, "Close tool");
      await click(container, "Open tool");
    }
    const nextDraft = "late input 中文\nwith trailing space ";
    await editDraft(nextDraft);
    await act(async () => resume());
    expect(input()?.value).toBe(mode === "permission change" ? "" : nextDraft);
    expect(gateway.invoke).toHaveBeenCalledTimes(1);
    expect(gateway.loadTool.mock.lastCall?.[1].revision).toBe(mode === "replacement tab" ? "old" : "new");
  },
);

it("does not switch an opened tool to a different capability on reload", async () => {
  const gateway = api(); gateway.loadTool.mockRejectedValueOnce({ code: "capability_changed" });
  gateway.searchTools.mockResolvedValueOnce({ items: [tool(0)], total: 1, revision: "old", nextOffset: null })
    .mockResolvedValueOnce({ items: [tool(1)], total: 1, revision: "new", nextOffset: null });
  const container = await mount(gateway);
  await click(container, "Open tool");
  await click(container, "Reload tool details");
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("unavailable");
  expect(gateway.loadTool).toHaveBeenCalledTimes(1);
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("refreshes a retained directory after the plugin catalog changes without closing opened tools", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 205, revision: "old", nextOffset: 40 });
  const container = await mount(gateway);
  await click(container, "Open tool");
  await click(container, "Tool directory");
  await click(container, "Next");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 40, revision: "old" }, expect.any(AbortSignal));

  gateway.searchTools.mockResolvedValue({ items: [tool(1)], total: 1, revision: "new", nextOffset: null });
  await act(async () => roots.at(-1)?.render(<ManualToolDirectory api={gateway} scope={scope} catalogRevision={1} openApplication={() => undefined} />));
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null }, expect.any(AbortSignal));
  expect(container.textContent).toContain("1 tools");
  expect(container.textContent).toContain("Text 1");
  expect(container.querySelectorAll(".tool-open-item")).toHaveLength(1);
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("filters by the whole catalog source and resets pagination without loading tools", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 205, revision: "revision", nextOffset: 40,
    sources: [{ pluginId: "fixture", title: "Fixture", count: 205, enabled: true }, { pluginId: "other", title: "Other", count: 90, enabled: false }] });
  const container = await mount(gateway);
  expect(container.textContent).toContain("Fixture · fixture · 205");
  expect(container.textContent).toContain("Other · other · 90 · Plugin is disabled");
  await click(container, "Next"); await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const select = container.querySelector("select") as HTMLSelectElement;
  await act(async () => { select.value = "other"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null, pluginId: "other" }, expect.any(AbortSignal));
  expect(gateway.loadTool).not.toHaveBeenCalled(); expect(gateway.invoke).not.toHaveBeenCalled();
});

it("combines a source with favorites and lets an unavailable source be cleared", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({ items: [tool(0)], total: 2, revision: "revision", nextOffset: null,
    sources: [{ pluginId: "fixture", title: "Fixture", count: 2, enabled: true }] });
  const store = { read: vi.fn(async () => emptyAccess()), mutate: vi.fn(async () => emptyAccess()) };
  const container = await mount(gateway, store);
  const select = container.querySelector("select") as HTMLSelectElement;
  await act(async () => { select.value = "fixture"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  gateway.searchTools.mockResolvedValue({ items: [], total: 0, revision: "revision", nextOffset: null, sources: [] });
  await click(container, "Favorite tools"); await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null, pluginId: "fixture", view: "favorites", workspaceId: "workspace" }, expect.any(AbortSignal));
  expect(container.textContent).toContain("Source unavailable in this list");
  await act(async () => { select.value = ""; select.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1].pluginId).toBeUndefined();
});

it("clears combined search, source and favorites without closing an opened draft or invoking a tool", async () => {
  const gateway = api();
  const page = { items: [tool(0)], total: 1, revision: "revision", nextOffset: null,
    sources: [{ pluginId: "fixture", title: "Fixture", count: 1, enabled: true }] };
  gateway.searchTools.mockResolvedValue(page);
  const store = { read: vi.fn(async () => emptyAccess()), mutate: vi.fn(async () => emptyAccess()) };
  const container = await mount(gateway, store);
  await click(container, "Open tool");
  const draft = container.querySelector("form textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(draft, "keep my input");
    draft.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(container, "Tool directory");
  const source = container.querySelector('[aria-label="Tool source"]') as HTMLSelectElement;
  await act(async () => { source.value = "fixture"; source.dispatchEvent(new Event("change", { bubbles: true })); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  await click(container, "Favorite tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  gateway.searchTools.mockResolvedValue({ ...page, items: [], total: 0 });
  const search = container.querySelector('input[type="search"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "unmatched");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(container.textContent).toContain("No tools match the selected filters.");
  gateway.searchTools.mockResolvedValue(page);
  await click(container, "Clear filters and show all tools");
  expect(document.activeElement).toBe(container.querySelector('input[aria-label="Search individual tools"]'));
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools).toHaveBeenLastCalledWith("programming", { query: "", offset: 0, revision: null }, expect.any(AbortSignal));
  expect(search.value).toBe("");expect(source.value).toBe("");
  expect(draft.value).toBe("keep my input");expect(gateway.invoke).not.toHaveBeenCalled();
});

it("waits until Chinese composition commits, then restores the selected category when search is cleared", async () => {
  const gateway = api();
  gateway.searchTools.mockResolvedValue({
    items: [tool(0)], total: 1, revision: "revision", nextOffset: null,
    categories: [{ id: "text", count: 1 }],
  });
  const container = await mount(gateway);
  const category = container.querySelector<HTMLSelectElement>('select[aria-label="Tool category"]');
  if (!category) throw Error("Missing tool category filter");
  await act(async () => {
    category.value = "text";
    category.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const search = container.querySelector<HTMLInputElement>('input[type="search"]');
  if (!search) throw Error("Missing tool search field");
  const input = (value: string, isComposing: boolean) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, value);
    search.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
  };
  const searches = gateway.searchTools.mock.calls.length;
  await act(async () => { search.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })); });
  await act(async () => { input("gs", true); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(search.value).toBe("gs");
  expect(gateway.searchTools).toHaveBeenCalledTimes(searches);
  const chinese = "\u683c\u5f0f\u5316";
  await act(async () => {
    input(chinese, true);
    search.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: chinese }));
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ query: chinese, categoryId: "text", offset: 0 });
  await act(async () => { input("", false); });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({ query: "", categoryId: "text", offset: 0 });
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it("combines source, category, and availability and resets without loading a tool", async () => {
  const gateway = api();
  gateway.searchTools.mockImplementation(async (_scene, options) => ({
    items: options.availability ? [] : [tool(1)],
    total: options.availability ? 0 : 1,
    revision: "revision",
    nextOffset: null,
    sources: [{ pluginId: "fixture", title: "Fixture", count: 1, enabled: true }],
    categories: [{ id: "text", count: 1 }],
  }));
  const container = await mount(gateway);
  await act(async () => {
    for (const [label, value] of [["Tool source", "@external"], ["Tool category", "text"], ["Tool availability", "needsPermission"]]) {
      const filter = container.querySelector<HTMLSelectElement>('select[aria-label="' + label + '"]');
      if (!filter) throw Error("Missing filter " + label);
      filter.value = value;
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    }
  });
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  const query = gateway.searchTools.mock.lastCall?.[1];
  expect(query).toMatchObject({ sourceKind: "external", categoryId: "text", availability: "needsPermission", offset: 0 });
  expect(query?.pluginId).toBeUndefined();
  expect(container.textContent).toContain("0 tools");
  expect(container.textContent).toContain("No tools match the selected filters.");
  await click(container, "Clear filters and show all tools");
  await act(async () => { await vi.advanceTimersByTimeAsync(201); });
  expect(gateway.searchTools.mock.lastCall?.[1]).toEqual({ query: "", offset: 0, revision: null });
  expect(container.textContent).toContain("Text 1");
  expect(gateway.loadTool).not.toHaveBeenCalled();
  expect(gateway.invoke).not.toHaveBeenCalled();
});

it.each([false, true])("restores a filtered middle page and its scroll anchor; narrow reflow with removal is %s", async narrow => {
  const gateway = api();
  let removed = false;
  gateway.searchTools.mockImplementation(async (_scene, options) => {
    const items = Array.from({ length: 240 }, (_, index) => tool(index)).filter(item => !removed || item.accessId !== tool(103).accessId);
    const revision = removed ? "new" : "revision";
    if (options.offset && options.revision !== revision) throw { code: "catalog_changed" };
    return {
      items: items.slice(options.offset, options.offset + 40), total: items.length, revision,
      nextOffset: options.offset + 40 < items.length ? options.offset + 40 : null,
      categories: [{ id: "text", count: items.length }],
    };
  });
  const container = await mount(gateway, undefined, undefined, vi.fn());
  const waitForSearch = () => act(async () => { await vi.advanceTimersByTimeAsync(220); });
  const category = container.querySelector<HTMLSelectElement>('select[aria-label="Tool category"]')!;
  const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
  const directory = container.querySelector<HTMLButtonElement>('[data-open-tool-id=""]')!;
  const height = 600;
  let width = 900;
  container.style.overflowY = "auto";
  Object.defineProperties(container, {
    clientHeight: { configurable: true, value: height },
    scrollHeight: { configurable: true, value: 4000 },
    clientWidth: { configurable: true, get: () => width },
  });
  const position = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (!this.dataset.directoryTool) return new DOMRect(0, 0, width, height);
    const controls = [...container.querySelectorAll("[data-directory-tool]")];
    const index = controls.indexOf(this);
    const row = width < 500 ? index : Math.floor(index / 2);
    return new DOMRect(0, 100 + row * 180 - container.scrollTop, 200, 30);
  });
  try {
    await act(async () => {
      category.value = "text";
      category.dispatchEvent(new Event("change", { bubbles: true }));
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "word");
      search.dispatchEvent(new InputEvent("input", { bubbles: true }));
    });
    await waitForSearch();
    await click(container, "Next"); await waitForSearch();
    await click(container, "Next"); await waitForSearch();
    const opener = container.querySelector<HTMLButtonElement>('[data-directory-tool="manual.tool:103"]')!;
    const savedScroll = 1930;
    container.scrollTop = savedScroll;
    const anchor = opener.getBoundingClientRect().top;
    opener.focus();
    await act(async () => opener.click());
    const opened = container.querySelector<HTMLButtonElement>('[data-open-tool-id][aria-pressed="true"]')!;
    expect(document.activeElement).toBe(opened);
    container.scrollTop = 0;

    if (narrow) {
      removed = true;
      width = 360;
      await act(async () => roots.at(-1)?.render(
        <ManualToolDirectory api={gateway} scope={scope} catalogRevision={1}
          openApplication={() => undefined} openViewOperation={vi.fn()} />,
      ));
      await waitForSearch();
      await act(async () => opened.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true })));
    } else {
      directory.focus();
      await act(async () => directory.click());
    }
    await waitForSearch();
    await waitForSearch();

    expect(gateway.searchTools.mock.lastCall?.[1]).toMatchObject({
      offset: 80, revision: narrow ? "new" : "revision", query: "word", categoryId: "text", includeViewOperations: true,
    });
    expect(search.value).toBe("word");
    expect(category.value).toBe("text");
    const returned = container.querySelector<HTMLButtonElement>(`[data-directory-tool="manual.tool:${narrow ? 104 : 103}"]`)!;
    expect(document.activeElement).toBe(returned);
    expect(returned.getBoundingClientRect().top).toBe(anchor);
    if (!narrow) expect(container.scrollTop).toBe(savedScroll);
    expect(gateway.invoke).not.toHaveBeenCalled();
  } finally {
    position.mockRestore();
  }
});
