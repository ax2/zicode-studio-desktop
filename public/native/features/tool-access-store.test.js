import { expect, it, vi } from "vitest";
import { HostControlGateway } from "../transport/control-gateway.js";
import { createInMemoryRuntimeAdapter } from "../transport/runtime-gateway.js";
import { createToolAccessStore } from "./tool-access-store.js";

it("keeps routing outside caller-supplied metadata and validates saved snapshots", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const gateway = new HostControlGateway(adapter);
  const store = createToolAccessStore(gateway);
  const pending = store.read({ sceneId: "s", workspaceId: "w", operation: "delete_sessions", schemaVersion: 99 });
  const frame = adapter.takeSent();
  expect(frame).toMatchObject({ operation: "tool_access_read", schemaVersion: 1, sceneId: "s", workspaceId: "w" });
  adapter.receive({ requestId: frame.requestId, access: { schemaVersion: 1, revision: 0, favorites: [], recent: [] } });
  await expect(pending).resolves.toMatchObject({ favorites: [] });
  const invalid = createToolAccessStore({ toolAccess: vi.fn().mockResolvedValue({ access: { schemaVersion: 2 } }) });
  await expect(invalid.read({ sceneId: "s", workspaceId: "w" })).rejects.toThrow("tool_access_incompatible");
});

it("invalidates cached shortcut projections only after a successful unavailable-favorite removal", async () => {
  const scope = { sceneId: "s", workspaceId: "w" };
  const mutation = { kind: "favoriteRemoveUnavailable", id: "manual.tool:stale", revision: 3, catalogRevision: "catalog-r1" };
  const control = { toolAccess: vi.fn().mockRejectedValueOnce(new Error("tool_access_changed"))
    .mockResolvedValueOnce({ access: { schemaVersion: 1, revision: 4, favorites: [], recent: [] } }) };
  const listener = vi.fn();
  window.addEventListener("zicode:tool-access-changed", listener);
  try {
    const store = createToolAccessStore(control);
    await expect(store.mutate(scope, mutation)).rejects.toThrow("tool_access_changed");
    expect(listener).not.toHaveBeenCalled();
    await expect(store.mutate(scope, mutation)).resolves.toMatchObject({ revision: 4, favorites: [] });
    expect(control.toolAccess).toHaveBeenLastCalledWith(scope, mutation);
    expect(listener).toHaveBeenCalledTimes(1);
  } finally {
    window.removeEventListener("zicode:tool-access-changed", listener);
  }
});

it("routes scoped filter presets through desktop Host storage", async () => {
  const adapter = createInMemoryRuntimeAdapter();
  const store = createToolAccessStore(new HostControlGateway(adapter));
  const scope = { sceneId: "s", workspaceId: "w", operation: "tool_access_mutate" };
  const request = { kind: "write", revision: 7, items: [] };
  const pending = store.filterPresets(scope, request);
  const frame = adapter.takeSent();
  expect(frame).toMatchObject({ operation: "tool_filter_presets", schemaVersion: 1, sceneId: "s", workspaceId: "w", request });
  adapter.receive({ requestId: frame.requestId, presets: { revision: 8, items: [] } });
  await expect(pending).resolves.toEqual({ revision: 8, items: [] });
});
