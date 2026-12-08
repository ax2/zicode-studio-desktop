import { afterEach, expect, it, vi } from "vitest";
import { HABITS_APP_ID, HABITS_PACKAGE_ID } from "./habits-entry.js";
import { PluginHostGateway } from "./plugin-host-gateway.js";
import { BuiltinPluginRegistry } from "./plugin-registry.js";
import { setupPluginShell } from "./plugin-shell.js";
import { setupPluginViewHost } from "./plugin-view-host.js";
import { setupHabitsApp } from "../../../frontend/src/features/habits/index.ts";

const VIEW_ID = "habits.main";
const REVISION = "1".repeat(64);
const WORKSPACE_A = "workspace-a";
const WORKSPACE_B = "workspace-b";
const SCENE = "programming";
const NO_PACKAGE = { kind: "builtin" };

function selection(workspaceId = WORKSPACE_A, sceneId = SCENE) {
  return { kind: "package", pluginId: HABITS_PACKAGE_ID, viewId: VIEW_ID,
    sceneId, workspaceId, revision: REVISION };
}

function sandboxFrame() {
  return document.querySelector("iframe.plugin-view-frame");
}

function legacySurface() {
  return document.querySelector("[data-habits-legacy]");
}

let cleanup;
afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function setup({
  choose = async (scope) => selection(scope.workspaceId, scope.sceneId),
  source = async ({ pluginId, viewId }) => ({
    view: { pluginId, viewId, location: "main", html: "<main>Habit package</main>" },
    desktopToken: "never-forward-host-token",
  }),
  canManagePlugins = true,
  renderRealLegacy = false,
} = {}) {
  document.body.innerHTML = `
    <div class="app-layout">
      <div id="sidebar"><div class="sidebar-header"></div><div id="session-list"></div></div>
      <main class="main"><header class="header"><div class="header-left"></div><div class="header-right"></div></header></main>
    </div>`;
  history.replaceState(null, "", "/workspaces/workspace-a");
  let target = { sceneId: SCENE, workspaceId: WORKSPACE_A };
  let packageEnabled = true;
  const capabilityGateway = { invoke: vi.fn(async () => ({ result: ["sandbox data"] })) };
  const fetchImpl = vi.fn(async (url) => {
    let result;
    const params = Object.fromEntries(url.searchParams);
    switch (url.pathname) {
      case "/v2/plugins":
        result = { plugins: [
          { id: "core.chat", name: "Chat", origin: "builtIn", core: true, enabled: true },
          { id: HABITS_APP_ID, name: "Habits", origin: "builtIn", enabled: true,
            contributes: { activities: [{}] } },
          { id: HABITS_PACKAGE_ID, name: "Habit package", origin: "developer", enabled: packageEnabled,
            version: "1.0.0", permissionGrants: { "storage.plugin": packageEnabled },
            permissionDetails: { required: [{ name: "storage.plugin" }] },
            contributes: {
              activities: [{}],
              views: [{ id: VIEW_ID, location: "main", entry: "views/main.html" }],
              commands: [{ id: "fixture.package.open", title: "Open package" }],
            } },
        ] };
        break;
      case "/v2/habits/implementation":
        result = await choose(params);
        break;
      case "/v2/plugin-views/source":
        result = await source(params);
        break;
      default:
        throw new Error(`unexpected request ${url.pathname}`);
    }
    return { ok: true, json: async () => result };
  });
  const gateway = new PluginHostGateway({ fetchImpl, location: { origin: "http://127.0.0.1:4141" } });
  const registry = new BuiltinPluginRegistry({ hostGateway: gateway });
  const getTarget = () => target;
  const viewHost = setupPluginViewHost({ gateway, getTarget, capabilityGateway });
  const builtin = renderRealLegacy ? setupHabitsApp({
    getTarget,
    notify: vi.fn(),
    gateway: {
      list: async ({ workspaceId }) => ({ habits: [{
        id: "habit-1", name: `Saved habit for ${workspaceId}`, emoji: "✅", color: "#4f8cff",
      }], entries: [] }),
    },
  }) : {
    renderContent: vi.fn(container => {
      expect(sandboxFrame()).toBeNull();
      const local = document.createElement("p");
      local.dataset.habitsLegacy = "";
      local.textContent = `Legacy habits in ${target.workspaceId}`;
      container.append(local);
    }),
    deactivate: vi.fn(),
  };
  const shell = setupPluginShell({ registry, getTarget, canManagePlugins, commandGateway: gateway,
    pluginViewHost: viewHost, builtinApps: { [HABITS_APP_ID]: builtin } });
  cleanup = () => shell.destroy();
  return {
    capabilityGateway,
    shell,
    async openHabits() {
      await vi.waitFor(() => expect(registry.isEnabled(HABITS_APP_ID)).toBe(true));
      await shell.executeCommand("habits.open");
    },
    async disablePackage() {
      packageEnabled = false;
      await registry.setScene(SCENE);
    },
    switchWorkspace(workspaceId) {
      target = { ...target, workspaceId };
      shell.setTarget(target);
    },
    requests(pathname) {
      return fetchImpl.mock.calls.map(([url]) => url).filter(url => url.pathname === pathname);
    },
  };
}

it("preserves the one Habits command and URL when the trusted Host chooses the legacy app", async () => {
  const choose = vi.fn(async () => NO_PACKAGE);
  const { openHabits, shell, requests } = setup({ choose });
  await openHabits();
  expect(shell.getActivePluginId()).toBe(HABITS_APP_ID);
  expect(new URL(location.href).searchParams.get("app")).toBe(HABITS_APP_ID);
  expect(shell.getApplicationDirectory().map(entry => entry.id)).toContain(`${HABITS_APP_ID}:open`);
  expect(shell.getApplicationDirectory().map(entry => entry.id)).not.toContain(`${HABITS_PACKAGE_ID}:open`);
  expect(shell.getCommandPaletteEntries().map(entry => entry.id)).not.toContain(
    `${HABITS_PACKAGE_ID}:command:fixture.package.open`);
  await vi.waitFor(() => expect(choose).toHaveBeenCalledWith({ sceneId: SCENE, workspaceId: WORKSPACE_A }));
  expect(requests("/v2/plugin-views/source")).toHaveLength(0);
  expect(legacySurface()?.textContent).toContain(WORKSPACE_A);
});

it("rechecks the selected revision before mounting in the existing sandbox and unloads it when revoked", async () => {
  const { openHabits, disablePackage, requests, shell } = setup();
  await openHabits();
  await vi.waitFor(() => expect(sandboxFrame()).not.toBeNull());
  const frame = sandboxFrame();
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  expect(frame.srcdoc).toContain("Habit package");
  expect(frame.srcdoc).not.toContain("never-forward-host-token");
  expect(frame.srcdoc).not.toContain(REVISION);
  expect(frame.srcdoc).not.toContain(WORKSPACE_A);
  expect(requests("/v2/habits/implementation").map(url => Object.fromEntries(url.searchParams))).toEqual([
    { sceneId: SCENE, workspaceId: WORKSPACE_A },
    { sceneId: SCENE, workspaceId: WORKSPACE_A, revision: REVISION },
  ]);
  expect(shell.getActivePluginId()).toBe(HABITS_APP_ID);
  await disablePackage();
  expect(frame.isConnected).toBe(false);
  expect(legacySurface()?.textContent).toContain(WORKSPACE_A);
});

it("keeps a delayed selection from an old workspace from loading a package source", async () => {
  const oldSelection = Promise.withResolvers();
  const choose = vi.fn(async ({ workspaceId }) =>
    workspaceId === WORKSPACE_A ? oldSelection.promise : NO_PACKAGE);
  const { openHabits, switchWorkspace, requests } = setup({ choose });
  await openHabits();
  await vi.waitFor(() => expect(choose).toHaveBeenCalledTimes(1));
  switchWorkspace(WORKSPACE_B);
  oldSelection.resolve(selection(WORKSPACE_A));
  await vi.waitFor(() => expect(choose).toHaveBeenCalledTimes(2));
  expect(legacySurface()?.textContent).toContain(WORKSPACE_B);
  expect(requests("/v2/plugin-views/source")).toHaveLength(0);
});

it("rejects a proof with a mismatched workspace after fetching the view", async () => {
  const choose = vi.fn(async ({ revision }) => revision ? selection(WORKSPACE_B) : selection());
  const { openHabits } = setup({ choose });
  await openHabits();
  await vi.waitFor(() => expect(choose).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(legacySurface()?.textContent).toContain(WORKSPACE_A));
  expect(sandboxFrame()).toBeNull();
});

it("ignores a source fetched across a scope change before the old iframe can mount", async () => {
  const pendingSource = Promise.withResolvers();
  const source = vi.fn(() => pendingSource.promise);
  const result = setup({ source, choose: async ({ workspaceId }) =>
    workspaceId === WORKSPACE_A ? selection() : NO_PACKAGE });
  await result.openHabits();
  await vi.waitFor(() => expect(source).toHaveBeenCalledOnce());
  result.switchWorkspace(WORKSPACE_B);
  pendingSource.resolve({
    view: { pluginId: HABITS_PACKAGE_ID, viewId: VIEW_ID, location: "main", html: "<main>Old data</main>" },
  });
  await vi.waitFor(() => expect(result.requests("/v2/habits/implementation")).toHaveLength(2));
  expect(sandboxFrame()).toBeNull();
  expect(legacySurface()?.textContent).toContain(WORKSPACE_B);
});

it("reopens the real legacy view and its saved habit when the selected source cannot load", async () => {
  const source = vi.fn(async () => { throw new Error("fixture source unavailable"); });
  const { openHabits } = setup({ source, renderRealLegacy: true });
  await openHabits();
  await vi.waitFor(() => expect(source).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(document.querySelector(".habits-main")?.textContent)
    .toContain(`Saved habit for ${WORKSPACE_A}`));
  expect(sandboxFrame()).toBeNull();
  expect(document.querySelector(".plugin-view-error")).toBeNull();
});

it("unloads before invoking a capability if the fresh Host proof is gone", async () => {
  let permitted = true;
  const { openHabits, capabilityGateway } = setup({ choose: async () =>
    permitted ? selection() : NO_PACKAGE });
  await openHabits();
  await vi.waitFor(() => expect(sandboxFrame()).not.toBeNull());
  const frame = sandboxFrame();
  permitted = false;
  window.dispatchEvent(new MessageEvent("message", {
    source: frame.contentWindow,
    data: { namespace: "zicode-plugin-view", channel: frame.dataset.pluginChannel,
      type: "request", requestId: "one", method: "invokeCapability",
      params: { capabilityId: "habits.list", input: {} } },
  }));
  await vi.waitFor(() => expect(legacySurface()?.textContent).toContain(WORKSPACE_A));
  expect(frame.isConnected).toBe(false);
  expect(capabilityGateway.invoke).not.toHaveBeenCalled();
});

it("opens the legacy app on clients which cannot run external views", async () => {
  const { openHabits, requests } = setup({ canManagePlugins: false });
  await openHabits();
  expect(legacySurface()?.textContent).toContain(WORKSPACE_A);
  expect(requests("/v2/habits/implementation")).toHaveLength(0);
});
