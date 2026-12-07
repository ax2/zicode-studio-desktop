import { expect, it, vi } from "vitest";
import { BuiltinPluginRegistry } from "./plugin-registry.js";

function fixture() {
  const states = {
    a: { enabled: false, grants: { "resource.read": false, "resource.result.save": false } },
    b: { enabled: false, grants: { "resource.read": false, "resource.result.save": false } },
  };
  const pending = [];
  const gateway = {
    list: vi.fn(async scene => ({ plugins: [{ id: "com.example.local", name: "Example", version: "1", publisher: "Example", core: false, origin: "developer", enabled: states[scene].enabled, contributes: {}, permissions: { required: [], optional: [{ name: "resource.read" }, { name: "resource.result.save" }] }, permissionGrants: { ...states[scene].grants } }], diagnostics: [] })),
    setPermission: vi.fn((scene, _id, permission, granted) => new Promise(resolve => pending.push(() => { states[scene].grants[permission] = granted; resolve({}); }))),
    setEnabled: vi.fn((scene, _id, enabled) => new Promise(resolve => pending.push(() => { states[scene].enabled = enabled; resolve({}); }))),
  };
  const registry = new BuiltinPluginRegistry({ hostGateway: gateway });
  return { registry, gateway, pending, states };
}

it.each(["permission", "enabled"])("keeps scene B unchanged after an A %s response", async action => {
  const f = fixture();
  await f.registry.setScene("a");
  const operation = action === "permission" ? f.registry.setPermission("com.example.local", "resource.read", true) : f.registry.setEnabled("com.example.local", true);
  await f.registry.setScene("b");
  f.pending.shift()();
  await operation;
  expect(f.registry.get("com.example.local")).toMatchObject({ enabled: false, permissions: { "resource.read": false } });
  expect(f.states.a[action === "permission" ? "grants" : "enabled"]).toEqual(action === "permission" ? { "resource.read": true, "resource.result.save": false } : true);
});

it("refreshes scene A after A to B to A before the A write completes", async () => {
  const f = fixture();
  await f.registry.setScene("a");
  const operation = f.registry.setPermission("com.example.local", "resource.read", true);
  await f.registry.setScene("b");
  await f.registry.setScene("a");
  f.pending.shift()();
  await operation;
  expect(f.registry.get("com.example.local").permissions).toEqual(f.states.a.grants);
  expect(f.gateway.list.mock.calls.filter(([scene]) => scene === "a").length).toBe(3);
});

it("keeps both results when different permissions finish concurrently", async () => {
  const f = fixture();
  await f.registry.setScene("a");
  const first = f.registry.setPermission("com.example.local", "resource.read", true);
  const second = f.registry.setPermission("com.example.local", "resource.result.save", true);
  f.pending.shift()(); await first;
  f.pending.shift()(); await second;
  expect(f.registry.get("com.example.local").permissions).toEqual(f.states.a.grants);
});
it("reports a completed write separately when the post-switch settings refresh fails", async () => {
  const f = fixture();
  await f.registry.setScene("a");
  const operation = f.registry.setPermission("com.example.local", "resource.read", true);
  await f.registry.setScene("b");
  await f.registry.setScene("a");
  f.gateway.list.mockRejectedValueOnce(Error("synthetic read failure"));
  f.pending.shift()();
  expect(await operation).toEqual({ settingsLoaded: false });
  expect(f.states.a.grants["resource.read"]).toBe(true);
  await f.registry.setScene("a");
  expect(f.registry.get("com.example.local").permissions["resource.read"]).toBe(true);
  expect(f.gateway.setPermission).toHaveBeenCalledOnce();
});
it.each(["permission", "enabled"])("does not let an earlier in-flight list overwrite a completed %s change", async action => {
  const f = fixture();
  await f.registry.setScene("a");
  let release;
  const oldSnapshot = await f.gateway.list("a");
  f.gateway.list.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(oldSnapshot); }));
  const staleList = f.registry.setScene("a");
  const operation = action === "permission" ? f.registry.setPermission("com.example.local", "resource.read", true) : f.registry.setEnabled("com.example.local", true);
  f.pending.shift()();
  await operation;
  release();
  await staleList;
  const actual = f.registry.get("com.example.local");
  expect(action === "permission" ? actual.permissions["resource.read"] : actual.enabled).toBe(true);
  expect(f.gateway.list).toHaveBeenCalledTimes(4); // initial, snapshot setup, stale read, write-after-read refresh
});

it("does not add a list read to a normal settled permission change", async () => {
  const f = fixture();
  await f.registry.setScene("a");
  const operation = f.registry.setPermission("com.example.local", "resource.read", true);
  f.pending.shift()(); await operation;
  expect(f.registry.get("com.example.local").permissions["resource.read"]).toBe(true);
  expect(f.gateway.list).toHaveBeenCalledTimes(1);
});