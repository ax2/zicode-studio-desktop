import { expect, it, vi } from "vitest";
import { BuiltinPluginRegistry } from "./plugin-registry.js";
import { setupWatchLoader } from "./watch-loader.js";

const id = "com.zicode.watch";
async function fixture(load, origin = "builtIn") {
  const registry = new BuiltinPluginRegistry({
    hostGateway: {
      list: async () => ({
        plugins: [
          {
            id,
            origin,
            displayName: "Web Watch",
            enabled: false,
            permissions: { required: [{ name: "storage.plugin" }] },
            permissionGrants: { "storage.plugin": true, "network.fetch": false },
          },
        ],
      }),
      setEnabled: vi.fn(),
      setPermission: vi.fn(),
    },
  });
  await registry.setScene("test");
  const fetchImpl = vi.fn(async () =>
    Response.json({
      networkAllowed: registry.get(id).permissions["network.fetch"],
      items: [
        {
          id: "saved",
          name: "Legacy entry",
          url: "https://example.invalid",
          changeCount: 4,
          createdAt: "",
        },
      ],
    }),
  );
  const open = vi.fn();
  const loader = setupWatchLoader({
    registry,
    open,
    fetchImpl,
    getTarget: () => ({ sceneId: "test", workspaceId: "local" }),
    notify: vi.fn(),
    load,
  });
  const container = document.createElement("main");
  return { registry, open, fetchImpl, loader, container };
}

it("only mounts the bundled view on open, refreshes grants, and rereads existing history on re-enable", async () => {
  const load = vi.fn(() => import("../react/watch.js"));
  const { registry, open, fetchImpl, loader, container } = await fixture(load);
  loader.setTarget();
  await loader.renderContent(container);
  expect(loader.handlesCommand("watch.open")).toBe(false);
  await registry.setEnabled(id, true);
  expect(load).not.toHaveBeenCalled();
  expect(loader.handlesCommand("watch.open")).toBe(true);
  loader.executeCommand("watch.open");
  expect(open).toHaveBeenCalledWith(id);
  await loader.renderContent(container);
  await vi.waitFor(() => expect(container.textContent).toContain("Legacy entry"));
  expect(container.querySelector("form")).toBeNull();
  await registry.setPermission(id, "network.fetch", true);
  await vi.waitFor(() => expect(container.querySelector("form")).not.toBeNull());
  await registry.setPermission(id, "network.fetch", false);
  await vi.waitFor(() => expect(container.querySelector("form")).toBeNull());
  expect(container.textContent).toContain("Legacy entry");
  await registry.setEnabled(id, false);
  expect(container.textContent).toBe("");
  await registry.setEnabled(id, true);
  await loader.renderContent(container);
  await vi.waitFor(() => expect(container.textContent).toContain("Legacy entry"));
  await registry.setPermission(id, "storage.plugin", false);
  expect(container.textContent).toBe("");
  expect(fetchImpl).toHaveBeenCalledTimes(4);
  for (const [url, options] of fetchImpl.mock.calls) {
    expect(new URL(url).pathname).toBe("/v2/watch");
    expect(options.method ?? "GET").toBe("GET");
  }
  loader.destroy();
});

it("does not mount a late import after disable, even on immediate re-enable", async () => {
  let resolve;
  const load = vi.fn(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { registry, loader, container } = await fixture(load);
  await registry.setEnabled(id, true);
  const pending = loader.renderContent(container);
  await registry.setEnabled(id, false);
  await registry.setEnabled(id, true);
  const setupWatchApp = vi.fn();
  resolve({ setupWatchApp, WatchHttpGateway: class {} });
  await pending;
  expect(setupWatchApp).not.toHaveBeenCalled();
  loader.destroy();
});

it("retries a failed import but ignores retries after leaving", async () => {
  const load = vi.fn().mockRejectedValue(new Error("offline"));
  const { registry, loader, container } = await fixture(load);
  await registry.setEnabled(id, true);
  await loader.renderContent(container);
  container.querySelector("button").click();
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  const staleRetry = container.querySelector("button");
  loader.deactivate();
  expect(container.textContent).toBe("");
  staleRetry.click();
  expect(load).toHaveBeenCalledTimes(2);
  loader.destroy();
});

it("does not bind a non-bundled descriptor to the bundled gateway", async () => {
  const load = vi.fn();
  const { registry, loader, container } = await fixture(load, "signed");
  await registry.setEnabled(id, true);
  await loader.renderContent(container);
  expect(load).not.toHaveBeenCalled();
  loader.destroy();
});
