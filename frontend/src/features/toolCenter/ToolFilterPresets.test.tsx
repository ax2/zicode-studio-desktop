import { webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ToolAccessStore } from "../commandPalette/tool-access";
import { setLocale } from "../../shared/i18n";
import { ManualToolDirectory } from "./ManualToolDirectory";
import type { ManualToolApi } from "./manual-tools";
import { type FilterPreset, presetKey, readPresets, writePresets } from "./tool-filter-presets";

const scope = { sceneId: "programming", workspaceId: "C:/synthetic/test" };
const preset = { name: "Review", category: "text", source: "org.fixture", availability: "needsPermission" } as const;
beforeEach(() => { setLocale("en"); vi.stubGlobal("crypto", webcrypto); });
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

function fixture(accessStore?: ToolAccessStore) {
  const api = {
    searchTools: vi.fn<ManualToolApi["searchTools"]>(async (_, options) => ({
      items: [{
        toolId: "fixture", accessId: "manual.tool:test", title: "Example", applicationName: "Example", publisher: "QA",
        capabilityId: "example", pluginId: preset.source, version: "1.0.0", runtime: "wasi",
        enabled: false, availability: "needsPermission",
      }],
      total: 81, revision: "r1", nextOffset: options.offset + 40,
      sources: [{ pluginId: preset.source, title: "Example", count: 81, enabled: false }],
      categories: [{ id: "text", count: 81 }],
    })),
    loadTool: vi.fn(), invoke: vi.fn(),
  } satisfies ManualToolApi;
  const ui = (active = scope) => <ManualToolDirectory api={api} scope={active} accessStore={accessStore} openApplication={() => undefined} />;
  const view = render(ui());
  const change = (label: string, value: string) => fireEvent.change(view.getByLabelText(label), { target: { value } });
  const click = (name: string) => fireEvent.click(view.getByText(name));
  const ready = () => waitFor(() => expect((view.getByLabelText("Tool source") as HTMLSelectElement).disabled).toBe(false));
  const expand = async () => {
    click("Workspace filter presets");
    await view.findByLabelText("Preset name");
  };
  return { api, ui, view, change, click, ready, expand };
}

it("persists only workspace filters and resets pagination without restoring the query or a dropped file", async () => {
  const { view, api, change, click, ready, expand } = fixture();
  await ready();
  change("Tool source", preset.source);
  await ready();
  change("Tool availability", preset.availability);
  await ready();
  change("Tool category", preset.category);
  await ready();
  change("Search individual tools", "private search");
  await ready();
  await expand();
  change("Preset name", " Review ");
  click("Save current filters");
  await view.findByText("Filter preset saved");
  const key = await presetKey(scope);
  expect(key).not.toContain("synthetic");
  expect(localStorage.length).toBe(1);
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual([preset]);
  change("Preset name", "Review");
  expect((view.getByText("Save current filters") as HTMLButtonElement).disabled).toBe(true);
  view.unmount();

  const again = fixture();
  await again.ready();
  fireEvent.change(again.view.getByLabelText("Choose or drop up to four files"), {
    target: { files: [new File(["private data"], "confidential.txt")] },
  });
  await again.ready();
  again.change("Search individual tools", "current query");
  await again.ready();
  await again.expand();
  again.change("Saved filters", preset.name);
  fireEvent.click(again.view.getAllByText("Next")[0]);
  await again.ready();
  expect(again.api.searchTools.mock.lastCall?.[1].offset).toBe(40);
  again.click("Apply preset");
  await again.ready();
  expect(again.api.searchTools.mock.lastCall?.[1]).toMatchObject({
    query: "current query", offset: 0, revision: null, resourceOnly: true, fileName: "confidential.txt",
    pluginId: preset.source, categoryId: preset.category, availability: preset.availability,
  });
  expect((again.view.getByRole("button", { name: "Open tool: Example" }) as HTMLButtonElement).disabled).toBe(true);
  again.change("Preset name", "Current");
  again.click("Save current filters");
  expect(readPresets(key)).toEqual([preset, { ...preset, name: "Current" }]);
  expect(localStorage.getItem(key)).not.toMatch(/private|current query|confidential|synthetic/);
  for (const gateway of [api, again.api]) {
    expect(gateway.loadTool).not.toHaveBeenCalled();
    expect(gateway.invoke).not.toHaveBeenCalled();
  }
}, 10000);

it("rejects unavailable sources without changing filters and isolates workspace and scene on rerender", async () => {
  const key = await presetKey(scope);
  writePresets(key, [], [preset, { ...preset, name: "Removed", source: "missing" },
    { ...preset, name: "Gone", category: "other" }]);
  const { view, api, ui, ready, expand, change, click } = fixture();
  await ready();
  await expand();
  change("Saved filters", "Gone");
  expect(view.getByText(/Saved category unavailable/)).toBeTruthy();
  change("Saved filters", "Removed");
  expect(view.getByText(/Saved source unavailable/)).toBeTruthy();
  const before = api.searchTools.mock.calls.length;
  click("Apply preset");
  expect(api.searchTools.mock.calls).toHaveLength(before);
  click("Delete preset");
  click("Cancel");
  expect(readPresets(key)).toHaveLength(3);
  click("Delete preset");
  click("Confirm deletion");
  expect(readPresets(key)).toHaveLength(2);
  change("Saved filters", preset.name);
  click("Apply preset");
  await ready();
  expect(api.searchTools.mock.lastCall?.[1].pluginId).toBe(preset.source);
  for (const next of [{ ...scope, workspaceId: "second" }, { ...scope, sceneId: "other" }]) {
    view.rerender(ui(next));
    await ready();
    await expand();
    expect(view.queryByLabelText("Saved filters")).toBeNull();
    expect(api.searchTools.mock.lastCall?.[1].pluginId).toBeUndefined();
  }
});

it("preserves concurrent updates and refuses malformed storage or unsupported filter data", async () => {
  const key = await presetKey(scope);
  writePresets(key, [], [preset]);
  expect(() => writePresets(key, [], [{ ...preset, name: "Other" }])).toThrow();
  expect(readPresets(key)).toEqual([preset]);
  expect(() => writePresets(key, [preset], [{ ...preset, source: "C:/path" }])).toThrow();
  localStorage.setItem(key, "{");
  const { view, click } = fixture();
  click("Workspace filter presets");
  expect(await view.findByText(/Could not read or save presets/)).toBeTruthy();
  expect(localStorage.getItem(key)).toBe("{");
});

it("restores a permission filter without granting execution or preloading the tool", async () => {
  const key = await presetKey(scope);
  writePresets(key, [], [preset]);
  const { view, api, ready, expand, click, change } = fixture();
  api.loadTool.mockResolvedValue({
    pluginId: preset.source, version: "1.0.0", revision: "r1", enabled: false,
    capability: { id: "example", inputSchema: { type: "object", properties: { text: { type: "string" } } } },
    permissions: [],
  });
  await ready();
  await expand();
  change("Saved filters", preset.name);
  click("Apply preset");
  await ready();
  expect(api.loadTool).not.toHaveBeenCalled();
  fireEvent.click(view.getByRole("button", { name: "Open tool: Example" }));
  expect(await view.findByText("Enable this plugin in Plugin Manager before running its tools.")).toBeTruthy();
  const form = view.getByRole("form", { name: "Tool inputs" });
  expect(form.querySelector('button[type="submit"]:disabled')).toBeTruthy();
  fireEvent.submit(form);
  expect(api.invoke).not.toHaveBeenCalled();
});

it("restores a desktop preset without browser storage and submits the Host revision", async () => {
  const key = await presetKey(scope);
  writePresets(key, [], [preset]);
  let stored = { revision: 0, items: [] as FilterPreset[] };
  const transport = vi.fn<NonNullable<ToolAccessStore["filterPresets"]>>(async (owner, request) => {
    expect(owner).toEqual(scope);
    if (request.kind === "read" && !stored.revision) {
      stored = { revision: 1, items: request.legacy ?? [] };
    } else if (request.kind === "write") {
      expect(request.revision).toBe(stored.revision);
      stored = { revision: stored.revision + 1, items: request.items };
    }
    return stored;
  });
  const store = { filterPresets: transport, read: vi.fn(async () => ({ schemaVersion: 1 as const, revision: 0, favorites: [], recent: [] })), mutate: vi.fn() };
  const first = fixture(store);
  await first.expand();
  expect(transport).toHaveBeenCalledWith(scope, { kind: "read", legacy: [preset] });
  first.view.unmount();
  localStorage.clear();

  const second = fixture(store);
  await second.expand();
  expect(transport).toHaveBeenLastCalledWith(scope, { kind: "read" });
  second.change("Saved filters", preset.name);
  second.click("Delete preset");
  second.click("Confirm deletion");
  await second.view.findByText("Filter preset deleted");
  expect(transport).toHaveBeenLastCalledWith(scope, { kind: "write", revision: 1, items: [] });
});
