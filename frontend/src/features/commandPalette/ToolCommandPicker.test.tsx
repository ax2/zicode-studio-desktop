import { act, fireEvent } from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import type { ManualTool, ManualToolApi, ToolPage, ViewOperation } from "../toolCenter/manual-tools";
import { ToolCommandPicker } from "./ToolCommandPicker";

const roots: ReturnType<typeof createRoot>[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await act(async () => root.unmount()); document.body.replaceChildren(); vi.useRealTimers(); });
const scope = { sceneId: "programming", workspaceId: "fixture" };
const tool = (i: number): ManualTool => ({ toolId: `tool-${i}`, accessId: `manual.tool:${i}`, pluginId: "fixture", capabilityId: `text.${i}`, title: `Text ${i}`, applicationName: "Fixture", publisher: "Studio", version: "0.1.0", enabled: true, runtime: "wasi" });
function gateway() {
  return { searchTools: vi.fn<ManualToolApi["searchTools"]>(async () => ({ items: [tool(0),tool(1)], total: 2, revision: "rev", nextOffset: null })), loadTool: vi.fn(), invoke: vi.fn() };
}
async function mount(api = gateway()) {
  setLocale("en"); vi.useFakeTimers();
  const container = document.createElement("div"); document.body.append(container);
  const root = createRoot(container); roots.push(root); const onOpen = vi.fn();
  await act(async () => root.render(<ToolCommandPicker api={api} scope={scope} onOpen={onOpen} />));
  return {container, onOpen, api};
}
async function settle() { await act(async () => { await vi.advanceTimersByTimeAsync(201); }); }
it("browses only metadata and opens the keyboard-selected tool without executing", async () => {
  const {container, api, onOpen} = await mount(); await settle();
  const input = container.querySelector("input") as HTMLInputElement;
  expect(api.loadTool).not.toHaveBeenCalled(); expect(api.invoke).not.toHaveBeenCalled();
  await act(async () => fireEvent.keyDown(input, {key:"ArrowDown"}));
  await act(async () => fireEvent.keyDown(input, {key:"Enter", isComposing:true}));
  expect(onOpen).not.toHaveBeenCalled();
  await act(async () => fireEvent.keyDown(input, {key:"Enter"}));
  expect(onOpen).toHaveBeenCalledWith(tool(1),"rev");
});

it("forwards both source and tool-name queries and opens the short-labeled result by its original identity", async () => {
  const api = gateway();
  const entry: ManualTool = { ...tool(0), pluginId: "com.zicode.devtools.plugin-manifest-preview", publisher: "zicode",
    capabilityId: "devtools.plugin-manifest.preview", title: "ZiDevTools 插件清单预览", applicationName: "ZiDevTools 插件清单预览" };
  api.searchTools.mockResolvedValue({ items: [entry], total: 1, revision: "rev", nextOffset: null });
  const { container, onOpen } = await mount(api);
  const input = container.querySelector("input") as HTMLInputElement;
  await settle();
  for (const query of ["ZiDevTools", "插件清单预览"]) {
    await act(async () => fireEvent.change(input, { target: { value: query } }));
    await settle();
    expect(api.searchTools.mock.lastCall?.[1].query).toBe(query);
    expect(container.querySelector('[role="option"] .command-label')?.textContent).toBe("插件清单预览");
    expect(container.querySelector('[role="option"] .command-desc')?.textContent).toContain("ZiDevTools");
  }
  expect(input.getAttribute("aria-activedescendant")).toBe("tool-command-0");
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  expect(onOpen).toHaveBeenCalledWith(entry, "rev");
  expect(api.invoke).not.toHaveBeenCalled();
});
it("marks a View operation as application navigation in the command picker", async () => {
  const api = gateway();
  const operation: ViewOperation = { kind: "view-operation", toolId: "view-1", accessId: "view.operation:1",
    pluginId: "fixture", operationId: "example.health", viewId: "example.main", title: "Health",
    applicationName: "Fixture", publisher: "Studio", version: "0.1.0", enabled: true, runtime: "view" };
  api.searchTools.mockResolvedValue({ items: [operation], total: 1, revision: "rev", nextOffset: null });
  const { container, onOpen } = await mount(api); await settle();
  expect(container.textContent).toContain("Opens in application");
  await act(async () => fireEvent.keyDown(container.querySelector("input") as HTMLElement, { key: "Enter" }));
  expect(onOpen).toHaveBeenCalledWith(operation, "rev");
  expect(api.loadTool).not.toHaveBeenCalled();
  expect(api.invoke).not.toHaveBeenCalled();
});

it("shows a stable plugin source and opens the selected same-name result", async () => {
  const api = gateway();
  const first = { ...tool(0), title: "Text format", pluginId: "org.first.format" };
  const second = { ...tool(1), title: first.title, pluginId: "org.second.format" };
  api.searchTools.mockResolvedValue({ items: [first, second], total: 2, revision: "rev", nextOffset: null });
  const { container, onOpen } = await mount(api);
  await settle();
  const entries = [...container.querySelectorAll<HTMLButtonElement>('[role="option"]')];
  expect(entries.map(entry => entry.querySelector(".command-tool-source")?.textContent)).toEqual([first.pluginId, second.pluginId]);
  for (const entry of entries) await act(async () => entry.click());
  expect(onOpen.mock.calls).toEqual([[first, "rev"], [second, "rev"]]);
  expect(api.invoke).not.toHaveBeenCalled();
});
const fixtureView = (index: number, enabled: boolean): ViewOperation => ({
  kind: "view-operation", toolId: "view-".concat(String(index)), accessId: "view.operation:".concat(String(index)),
  pluginId: "fixture", operationId: "example.operation", viewId: "example.main", title: "Fixture view ".concat(String(index)),
  applicationName: "Fixture", publisher: "Studio", version: "0.1.0", enabled, runtime: "view",
});

it("selects and steps only through entries that the tool picker can open", async () => {
  const api = gateway();
  const manual = { ...tool(1), enabled: false };
  const view = fixtureView(3, true);
  api.searchTools.mockResolvedValue({ items: [fixtureView(0, false), manual, fixtureView(2, false), view],
    total: 4, revision: "rev", nextOffset: null });
  const { container, onOpen } = await mount(api); await settle();
  const input = container.querySelector("input") as HTMLInputElement;
  const selected = () => input.getAttribute("aria-activedescendant");
  const press = (key: string) => act(async () => fireEvent.keyDown(input, { key }));
  const disabled = container.querySelectorAll<HTMLButtonElement>('[role="option"]:disabled');
  expect(disabled).toHaveLength(2);
  expect(container.querySelector('[role="listbox"][tabindex="-1"]')).not.toBeNull();
  expect(container.querySelectorAll('[role="option"][tabindex="-1"]')).toHaveLength(4);
  expect(disabled[0].textContent).toContain("Plugin is disabled");
  expect(selected()).toBe("tool-command-1");
  await act(async () => fireEvent.mouseEnter(disabled[0]));
  expect(selected()).toBe("tool-command-1");
  await press("ArrowDown");
  expect(selected()).toBe("tool-command-3");
  await press("ArrowDown");
  expect(selected()).toBe("tool-command-3");
  await press("ArrowUp");
  await press("ArrowUp");
  expect(selected()).toBe("tool-command-1");
  await press("Enter");
  expect(onOpen).toHaveBeenCalledExactlyOnceWith(manual, "rev");
  expect(api.loadTool).not.toHaveBeenCalled();
  expect(api.invoke).not.toHaveBeenCalled();
});

it("keeps unavailable entries visible without selecting any when none can open", async () => {
  const api = gateway();
  api.searchTools.mockResolvedValue({ items: [fixtureView(0, false), fixtureView(1, false)],
    total: 2, revision: "rev", nextOffset: null });
  const { container, onOpen } = await mount(api); await settle();
  const input = container.querySelector("input") as HTMLInputElement;
  await act(async () => {
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
  });
  expect(container.querySelectorAll('[role="option"]:disabled')).toHaveLength(2);
  expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  expect(onOpen).not.toHaveBeenCalled();
});

it("pages server results, scopes favorites and resets query to the first page", async () => {
  const api = gateway(); api.searchTools.mockResolvedValue({items:Array.from({length:40},(_,i)=>tool(i)),total:205,revision:"rev",accessRevision:8,nextOffset:40});
  const {container} = await mount(api); await settle();
  await act(async () => fireEvent.click([...container.querySelectorAll("button")].find(button=>button.textContent === "Favorite tools") as HTMLElement)); await settle();
  expect(api.searchTools).toHaveBeenLastCalledWith("programming",{query:"",offset:0,revision:null,view:"favorites",workspaceId:"fixture",includeViewOperations:true}, expect.any(AbortSignal));
  await act(async () => fireEvent.keyDown(container.querySelector("input") as HTMLElement,{key:"PageDown"})); await settle();
  expect(api.searchTools).toHaveBeenLastCalledWith("programming",{query:"",offset:40,revision:"rev",accessRevision:8,view:"favorites",workspaceId:"fixture",includeViewOperations:true}, expect.any(AbortSignal));
  await act(async () => fireEvent.change(container.querySelector("input") as HTMLElement,{target:{value:"204"}})); await settle();
  expect(api.searchTools).toHaveBeenLastCalledWith("programming",{query:"204",offset:0,revision:null,view:"favorites",workspaceId:"fixture",includeViewOperations:true}, expect.any(AbortSignal));
  expect(api.invoke).not.toHaveBeenCalled();
});
it("discards late responses and blocks stale selection while searching", async () => {
  let complete!: (page: ToolPage) => void;
  const api = gateway(); api.searchTools.mockImplementationOnce(()=>new Promise(resolve=>{complete=resolve;}));
  const {container,onOpen} = await mount(api); await settle();
  const obsoleteSignal = api.searchTools.mock.calls[0][2];
  await act(async () => fireEvent.change(container.querySelector("input") as HTMLElement,{target:{value:"new"}})); await settle();
  expect(obsoleteSignal?.aborted).toBe(true);
  await act(async () => complete({items:[tool(99)],total:1,revision:"old",nextOffset:null}));
  expect(container.textContent).not.toContain("Text 99");
  await act(async () => fireEvent.change(container.querySelector("input") as HTMLElement,{target:{value:"pending"}}));
  await act(async () => fireEvent.keyDown(container.querySelector("input") as HTMLElement,{key:"Enter"}));
  expect(onOpen).not.toHaveBeenCalled();
});
it("shows catalog errors and retries from a fresh revision", async () => {
  const api = gateway(); api.searchTools.mockRejectedValueOnce({code:"catalog_changed"});
  const {container} = await mount(api); await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain("Reload");
  await act(async () => fireEvent.click([...container.querySelectorAll("button")].find(button=>button.textContent === "Reload tools") as HTMLElement)); await settle();
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(2);
});
it("refreshes a stale page after the catalog changes without opening an old tool", async () => {
  const api = gateway();
  api.searchTools.mockResolvedValueOnce({items:Array.from({length:40},(_,i)=>tool(i)),total:205,revision:"old",nextOffset:40});
  api.searchTools.mockRejectedValueOnce({code:"catalog_changed"});
  api.searchTools.mockResolvedValueOnce({items:[tool(100)],total:1,revision:"new",nextOffset:null});
  const {container,onOpen} = await mount(api); await settle();
  await act(async () => fireEvent.keyDown(container.querySelector("input") as HTMLElement,{key:"PageDown"}));
  await settle();
  expect(container.querySelectorAll('[role="option"]')).toHaveLength(0);
  expect(onOpen).not.toHaveBeenCalled();
  await settle();
  expect(api.searchTools).toHaveBeenLastCalledWith("programming",{query:"",offset:0,revision:null,view:"all",workspaceId:"fixture",includeViewOperations:true},expect.any(AbortSignal));
  expect(container.textContent).toContain("Text 100");
  expect(container.textContent).not.toContain("Text 0");
});
