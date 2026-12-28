import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../../i18n.js";
import { BuiltinPluginRegistry } from "./plugin-registry.js";
import { setupLazyBuiltinContent } from "./lazy-builtin-content.js";
import { setupSettingsPanel } from "../../../frontend/src/features/settings/index.ts";
import { setupPluginShell } from "./plugin-shell.js";
import { setupPluginViewHost } from "./plugin-view-host.js";
import { setupBrowserApp } from "../browser/browser-app.js";
import { setupNotesApp } from "../../../frontend/src/features/notes/index.ts";

function renderShell() {
  document.body.innerHTML = `
    <div class="app-layout">
      <div id="sidebar" class="sidebar">
        <div class="sidebar-header">Chat header</div>
        <div id="session-list">Sessions</div>
        <div class="sidebar-footer">Chat footer</div>
      </div>
      <div class="main">
        <div class="header"><div class="header-left"></div><div class="header-right"><button id="file-sidebar-toggle"></button></div></div>
        <aside id="finance-workbench" class="hidden">Finance panel</aside>
        <div id="messages">Messages</div>
        <div class="input-area">Composer</div>
      </div>
      <div id="super-agent-runtime"></div>
      <div id="file-sidebar"></div>
    </div>
  `;
}

function registry() {
  return new BuiltinPluginRegistry({
    storage: { getItem: () => null, setItem: () => {} },
  });
}

const originalMatchMedia = globalThis.matchMedia;

it("only prepares Chat on activation and keeps the tool view if the runtime cannot start", async () => {
  history.replaceState(null, "", "/app/workspaces/w/sessions/tools-a?app=core.tools");
  const prepareChat = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const shell = setupPluginShell({
    registry: registry(), getTarget: () => ({ workspaceId: "w", sessionId: "tools-a" }), prepareChat,
  });
  try {
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.tools"));
    expect(prepareChat).not.toHaveBeenCalled();
    await shell.activate("core.chat");
    expect(shell.getActivePluginId()).toBe("core.tools");
    await shell.activate("core.chat");
    expect(shell.getActivePluginId()).toBe("core.chat");
    expect(prepareChat).toHaveBeenCalledTimes(2);
  } finally {
    shell.destroy();
  }
});

it("translates a mounted Notes editor without replacing its text selection", async () => {
  const target = { sceneId: "programming", workspaceId: "notes-locale" };
  const note = { id: "saved-note", notebookId: "fixture-book", title: "Existing note",
    content: "Existing note body", tags: [], version: 1 };
  const notesApp = setupNotesApp({ getTarget: () => target, gateway: {
    list: async () => ({ snapshot: { notebooks: [{ id: note.notebookId, title: "Fixture" }], notes: [note], tags: [] } }),
    get: async () => ({ note }),
    knowledge: async () => ({ snapshot: { links: [] } }),
  } });
  const shell = setupPluginShell({ registry: registry(), notesApp, getTarget: () => target });
  try {
    await shell.activate("com.zicode.notes", { focus: false });
    await notesApp.openNote(note.notebookId, note.id);
    await vi.waitFor(() => expect(document.querySelector(".notes-edit-tab")).toBeTruthy());
    document.querySelector(".notes-edit-tab").click();
    await vi.waitFor(() => expect(document.querySelector(".notes-content-input")?.value).toBe(note.content));
    const editor = document.querySelector(".notes-content-input");
    editor.focus();
    editor.setSelectionRange(2, 7);
    setLocale("zh-CN");
    await vi.waitFor(() => expect(document.querySelector(".notes-content-input")?.getAttribute("aria-label")).toBe("笔记内容"));
    expect(document.querySelector(".notes-content-input")).toBe(editor);
    expect(document.activeElement).toBe(editor);
    expect([editor.selectionStart, editor.selectionEnd]).toEqual([2, 7]);
    expect(editor.value).toBe(note.content);
  } finally {
    shell.destroy();
    notesApp.destroy();
  }
});

it("installs an independent tool, applies explicit authorization, and opens its current directory entry without running it", async () => {
  const target = { sceneId: "programming", workspaceId: "fixture" };
  const pluginId = "com.example.reviewed-json";
  const packageRevision = "installation-1";
  let installed = false;
  let enabled = false;
  const review = () => ({ packageRevision, sceneRevision: enabled ? "programming:enabled" : "programming:disabled" });
  const base = { id: "core.chat", name: "Chat", origin: "builtIn", core: true, enabled: true };
  const hostGateway = {
    list: vi.fn(async () => ({ plugins: installed ? [base, {
      id: pluginId, name: "JSON Files", origin: "developer", enabled, version: "0.1.0",
      activationReview: review(), permissionGrants: { "resource.read": enabled },
      permissions: { required: [{ name: "resource.read", reason: "Read the chosen file" }], optional: [] },
      contributes: { capabilities: [{ id: "json.pretty", title: "Pretty JSON" }] },
    }] : [base] })),
    activateReviewed: vi.fn(async () => { enabled = true; }),
  };
  const pluginRegistry = new BuiltinPluginRegistry({ hostGateway });
  const tool = {
    toolId: "json-pretty", accessId: "manual.tool:json-pretty", pluginId, capabilityId: "json.pretty",
    title: "Pretty JSON", applicationName: "JSON Files", version: "0.1.0", enabled: true, runtime: "wasi",
  };
  const capabilityGateway = {
    searchTools: vi.fn(async () => ({ items: enabled ? [tool] : [], total: enabled ? 1 : 0, revision: "catalog", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "catalog", enabled: true,
      capability: { id: tool.capabilityId, inputSchema: { type: "object", properties: { text: { type: "string" } } } },
      permissions: [] })),
    invoke: vi.fn(),
  };
  const shell = setupPluginShell({
    registry: pluginRegistry, capabilityGateway, getTarget: () => target,
    selectDeveloperPlugin: async () => ({ pluginId, name: "JSON Files", version: "0.1.0", publisher: "Fixture",
      sourcePath: "C:/fixtures", contentSha256: "a".repeat(64), capabilityCount: 1, permissions: ["resource.read"] }),
    installDeveloperPlugin: async () => { installed = true; return { pluginId, packageRevision }; },
  });
  const byText = (text) => [...document.querySelectorAll("button")].find((button) => button.textContent === text);
  const click = async (text) => {
    await vi.waitFor(() => expect(byText(text)).toBeTruthy());
    byText(text).click();
  };
  try {
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.chat"));
    await shell.activate("core.pluginManager", { focus: false });
    await click("Install local plugin");
    await click("Install reviewed plugin");
    await vi.waitFor(() => expect(document.querySelector(".plugin-onboarding-permissions input")).toBeTruthy());
    expect(hostGateway.activateReviewed).not.toHaveBeenCalled();
    document.querySelector(".plugin-onboarding-permissions input").click();
    await click("Authorize and enable");
    await vi.waitFor(() => expect(hostGateway.activateReviewed).toHaveBeenCalledWith(
      "programming", pluginId, { packageRevision, sceneRevision: "programming:disabled" }, ["resource.read"],
    ));
    expect(capabilityGateway.invoke).not.toHaveBeenCalled();
    await click("Open Pretty JSON");
    await vi.waitFor(() => expect(capabilityGateway.loadTool).toHaveBeenCalledWith(
      "programming", { pluginId, capabilityId: "json.pretty", revision: "catalog" },
    ));
    expect(shell.getActivePluginId()).toBe("core.tools");
    expect(capabilityGateway.invoke).not.toHaveBeenCalled();
  } finally {
    shell.destroy();
  }
});

it("revalidates a View operation before navigation and records recent only after acknowledgement", async () => {
  const target = { sceneId: "programming", workspaceId: "fixture", sessionId: "session-a" };
  const pluginId = "com.example.view-operation";
  const testRegistry = new BuiltinPluginRegistry({
    plugins: [{ id: "core.chat", name: "Chat", core: true, enabledByDefault: true },
      { id: pluginId, name: "View App", version: "0.1.0", enabledByDefault: true, hasActivity: true,
        viewOperationDirectoryProfile: true,
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        viewOperations: [{ id: "fixture.health", title: "Health", viewId: "fixture.main" }] }],
    storage: { getItem: () => null, setItem: () => {} },
  });
  const operation = { kind: "view-operation", toolId: "view-1", accessId: "view.operation:1",
    pluginId, operationId: "fixture.health", viewId: "fixture.main", title: "Health",
    applicationName: "View App", publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "view" };
  const gateway = { searchTools: vi.fn(async () => ({ items: [operation], total: 1,
    revision: "rev", nextOffset: null })), loadTool: vi.fn(), invoke: vi.fn() };
  const access = { schemaVersion: 1, revision: 0, favorites: [], recent: [] };
  const toolAccessStore = { read: vi.fn(async () => access), mutate: vi.fn(async () => access) };
  const pluginViewHost = { openViewOperation: vi.fn(() => true), setTarget: vi.fn(), destroy: vi.fn() };
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, toolAccessStore, getTarget: () => target });
  try {
    expect(await shell.openManualTool(operation, "rev", target)).toBe(true);
    expect(gateway.searchTools).toHaveBeenCalledWith("programming", { query: "fixture.health",
      pluginId, offset: 0, revision: "rev", includeViewOperations: true });
    expect(pluginViewHost.openViewOperation).toHaveBeenCalledWith(expect.objectContaining({ id: pluginId }),
      "fixture.health", "fixture.main", expect.any(Function), expect.any(Function));
    expect(toolAccessStore.mutate).not.toHaveBeenCalled();
    pluginViewHost.openViewOperation.mock.calls[0][3]();
    await vi.waitFor(() => expect(toolAccessStore.mutate).toHaveBeenCalledWith(target,
      { kind: "recentRecord", id: "view.operation:1" }));
    expect(gateway.loadTool).not.toHaveBeenCalled();
    expect(gateway.invoke).not.toHaveBeenCalled();
    await expect(shell.openManualTool(operation, "rev", { ...target, workspaceId: "other" })).rejects.toThrow();
    expect(pluginViewHost.openViewOperation).toHaveBeenCalledTimes(1);
  } finally {
    shell.destroy();
  }
});

it("opens a scoped concrete tool without remounting its existing draft or executing", async () => {
  const target = {sceneId:"programming",workspaceId:"fixture"};
  const gateway = {
    searchTools: vi.fn(async()=>({items:[],total:0,revision:"rev",nextOffset:null})),
    loadTool: vi.fn(async(_scene, selected)=>({pluginId:"fixture",version:"0.1.0",revision:selected.revision,enabled:true,capability:{id:selected.capabilityId,inputSchema:{type:"object",properties:{text:{type:"string"}}}},permissions:[]})),
    invoke: vi.fn(),
  };
  const shell = setupPluginShell({registry:registry(),getTarget:()=>target,capabilityGateway:gateway});
  const tool = {toolId:"tool-1",accessId:"manual.tool:1",pluginId:"fixture",capabilityId:"text",title:"Fixture text",applicationName:"Fixture",publisher:"Studio",version:"0.1.0",enabled:true,runtime:"wasi"};
  await shell.openManualTool(tool,"rev",target);
  await vi.waitFor(()=>expect(document.querySelector("textarea")).toBeTruthy());
  const input = document.querySelector("textarea");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(input,"retained shell draft");
  input.dispatchEvent(new Event("input",{bubbles:true}));
  await shell.openManualTool(tool,"rev",target);
  await vi.waitFor(()=>expect(document.querySelector("textarea").value).toBe("retained shell draft"));
  expect(gateway.loadTool).toHaveBeenCalledTimes(1); expect(gateway.invoke).not.toHaveBeenCalled();
  await shell.activate("com.zicode.notes");
  await shell.openManualTool(tool,"rev",target);
  await vi.waitFor(()=>expect(document.querySelector("textarea").value).toBe("retained shell draft"));
  expect(gateway.loadTool).toHaveBeenCalledTimes(1);
  await expect(shell.openManualTool(tool,"rev",{...target,workspaceId:"other"})).rejects.toThrow();
  shell.destroy();
});

it("does not send an old directory choice into a workspace entered during app activation", async () => {
  let target = { sceneId: "programming", workspaceId: "first", sessionId: "session-a" };
  const pluginId = "com.example.tool-open";
  const testRegistry = new BuiltinPluginRegistry({
    plugins: [{ id: "core.chat", name: "Chat", core: true, enabledByDefault: true },
      { id: pluginId, name: "Tool App", version: "0.1.0", enabledByDefault: true, hasActivity: true,
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        capabilities: [{ id: "fixture.run", title: "Run" }], toolOpenProfile: true }],
    storage: { getItem: () => null, setItem: () => {} },
  });
  const tool = { toolId: "fixture.run", accessId: `manual.tool:${pluginId}`,
    pluginId, capabilityId: "fixture.run", title: "Run", applicationName: "Tool App",
    publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "wasi" };
  const gateway = {
    searchTools: vi.fn(async () => ({ items: [tool], total: 1, revision: "rev", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "rev", enabled: true,
      capability: { id: "fixture.run", inputSchema: { type: "object", properties: {} } }, permissions: [] })),
    invoke: vi.fn(),
  };
  const pluginViewHost = { openTool: vi.fn(), setTarget: vi.fn(), destroy: vi.fn() };
  const notify = vi.fn();
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, getTarget: () => target, notify });
  try {
    await shell.activate("core.tools");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Run"));
    const button = (label) => [...document.querySelectorAll("button")]
      .find((candidate) => candidate.textContent === label);
    button("Open tool").click();
    await vi.waitFor(() => expect(button("Open tool interface")).toBeTruthy());
    button("Open tool interface").click();
    target = { sceneId: "programming", workspaceId: "second", sessionId: "session-b" };
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
      "Tool changed. Reload its details before retrying."));
    expect(pluginViewHost.openTool).not.toHaveBeenCalled();
    expect(gateway.invoke).not.toHaveBeenCalled();
  } finally {
    shell.destroy();
  }
});

it("records a direct application tool only after its View confirms the current target", async () => {
  let target = { sceneId: "programming", workspaceId: "first", sessionId: "session-a" };
  const pluginId = "com.example.recent-tool";
  const testRegistry = new BuiltinPluginRegistry({
    plugins: [{ id: "core.chat", name: "Chat", core: true, enabledByDefault: true },
      { id: pluginId, name: "Tool App", version: "0.1.0", enabledByDefault: true, hasActivity: true,
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        capabilities: [{ id: "fixture.run", title: "Run" }], toolOpenProfile: true },
      { id: "com.example.other", name: "Other", enabledByDefault: true }],
    storage: { getItem: () => null, setItem: () => {} },
  });
  const tool = { toolId: "fixture.run", accessId: `manual.tool:${pluginId}`,
    pluginId, capabilityId: "fixture.run", title: "Run", applicationName: "Tool App",
    publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "wasi" };
  const gateway = {
    searchTools: vi.fn(async () => ({ items: [tool], total: 1, revision: "rev", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "rev", enabled: true,
      capability: { id: "fixture.run", inputSchema: { type: "object", properties: {} } }, permissions: [] })),
    invoke: vi.fn(),
  };
  const access = { schemaVersion: 1, revision: 0, favorites: [], recent: [] };
  const toolAccessStore = { read: vi.fn(async () => access), mutate: vi.fn(async () => access) };
  const pluginViewHost = { openTool: vi.fn(() => true), setTarget: vi.fn(), destroy: vi.fn() };
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, toolAccessStore, getTarget: () => target });
  const openApplication = async () => {
    const previousOpens = pluginViewHost.openTool.mock.calls.length;
    await shell.activate("core.tools");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Run"));
    const button = label => [...document.querySelectorAll("button")]
      .find(candidate => candidate.textContent === label);
    button("Open tool").click();
    await vi.waitFor(() => expect(button("Open tool interface")).toBeTruthy());
    button("Open tool interface").click();
    await vi.waitFor(() => expect(pluginViewHost.openTool).toHaveBeenCalledTimes(previousOpens + 1));
    return pluginViewHost.openTool.mock.calls.at(-1)[2];
  };
  try {
    const oldConfirmation = await openApplication();
    expect(toolAccessStore.mutate).not.toHaveBeenCalled();
    target = { ...target, workspaceId: "second" };
    oldConfirmation();
    await Promise.resolve();
    expect(toolAccessStore.mutate).not.toHaveBeenCalled();
    const staleConfirmation = await openApplication();
    await testRegistry.setEnabled("com.example.other", false);
    staleConfirmation();
    await Promise.resolve();
    expect(toolAccessStore.mutate).not.toHaveBeenCalled();
    const currentConfirmation = await openApplication();
    currentConfirmation();
    await vi.waitFor(() => expect(toolAccessStore.mutate).toHaveBeenCalledWith(
      { sceneId: "programming", workspaceId: "second" }, { kind: "recentRecord", id: expect.any(String) }));
    expect(gateway.invoke).not.toHaveBeenCalled();
  } finally {
    shell.destroy();
  }
});

it("does not send a stale tool choice to an upgraded plugin view", async () => {
  const target = { sceneId: "programming", workspaceId: "fixture", sessionId: "session-a" };
  const pluginId = "com.example.tool-open-version";
  const testRegistry = new BuiltinPluginRegistry({
    plugins: [{ id: "core.chat", name: "Chat", core: true, enabledByDefault: true },
      { id: pluginId, name: "Tool App", version: "0.1.0", enabledByDefault: true, hasActivity: true,
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        capabilities: [{ id: "fixture.run", title: "Run" }], toolOpenProfile: true }],
    storage: { getItem: () => null, setItem: () => {} },
  });
  let upgradeDuringNavigation = false;
  let versionReads = 0;
  const getPlugin = testRegistry.get.bind(testRegistry);
  vi.spyOn(testRegistry, "get").mockImplementation((id) => {
    const plugin = getPlugin(id);
    if (upgradeDuringNavigation && id === pluginId && ++versionReads > 1) plugin.version = "0.2.0";
    return plugin;
  });
  const tool = { toolId: "fixture.run", accessId: `manual.tool:${pluginId}`,
    pluginId, capabilityId: "fixture.run", title: "Run", applicationName: "Tool App",
    publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "wasi" };
  const gateway = {
    searchTools: vi.fn(async () => ({ items: [tool], total: 1, revision: "rev", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "rev", enabled: true,
      capability: { id: "fixture.run", inputSchema: { type: "object", properties: {} } }, permissions: [] })),
    invoke: vi.fn(),
  };
  const pluginViewHost = { openTool: vi.fn(), setTarget: vi.fn(), destroy: vi.fn() };
  const notify = vi.fn();
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, getTarget: () => target, notify });
  try {
    await shell.activate("core.tools");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Run"));
    const button = (label) => [...document.querySelectorAll("button")]
      .find((candidate) => candidate.textContent === label);
    button("Open tool").click();
    await vi.waitFor(() => expect(button("Open tool interface")).toBeTruthy());
    upgradeDuringNavigation = true;
    button("Open tool interface").click();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
      "Tool changed. Reload its details before retrying."));
    expect(versionReads).toBeGreaterThan(1);
    expect(pluginViewHost.openTool).not.toHaveBeenCalled();
    expect(gateway.invoke).not.toHaveBeenCalled();
  } finally {
    shell.destroy();
  }
});

it("rejects a directory choice when the catalog changes during application activation", async () => {
  const target = { sceneId: "programming", workspaceId: "fixture", sessionId: "session-a" };
  const pluginId = "com.example.same-version";
  const testRegistry = new BuiltinPluginRegistry({
    plugins: [{ id: "core.chat", name: "Chat", core: true, enabledByDefault: true },
      { id: pluginId, name: "Tool App", version: "0.1.0", enabledByDefault: true, hasActivity: true,
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        capabilities: [{ id: "fixture.run", title: "Run" }], toolOpenProfile: true },
      { id: "com.example.other", name: "Other", enabledByDefault: true }],
    storage: { getItem: () => null, setItem: () => {} },
  });
  const tool = { toolId: "fixture.run", accessId: `manual.tool:${pluginId}`,
    pluginId, capabilityId: "fixture.run", title: "Run", applicationName: "Tool App",
    publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "wasi" };
  const gateway = {
    searchTools: vi.fn(async () => ({ items: [tool], total: 1, revision: "rev", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "rev", enabled: true,
      capability: { id: "fixture.run", inputSchema: { type: "object", properties: {} } }, permissions: [] })),
    invoke: vi.fn(),
  };
  const pluginViewHost = { openTool: vi.fn(), setTarget: vi.fn(), destroy: vi.fn() };
  const notify = vi.fn();
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, getTarget: () => target, notify });
  const refreshDuringActivation = event => {
    if (event.detail?.pluginId === pluginId) void testRegistry.setEnabled("com.example.other", false);
  };
  try {
    await shell.activate("core.tools");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Run"));
    const button = label => [...document.querySelectorAll("button")]
      .find(candidate => candidate.textContent === label);
    button("Open tool").click();
    await vi.waitFor(() => expect(button("Open tool interface")).toBeTruthy());
    document.addEventListener("zicode:active-plugin-changed", refreshDuringActivation);
    button("Open tool interface").click();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
      "Tool changed. Reload its details before retrying."));
    expect(testRegistry.get(pluginId).version).toBe("0.1.0");
    expect(pluginViewHost.openTool).not.toHaveBeenCalled();
    expect(gateway.invoke).not.toHaveBeenCalled();
  } finally {
    document.removeEventListener("zicode:active-plugin-changed", refreshDuringActivation);
    shell.destroy();
  }
});

it("keeps the shell usable when a tool application fails during direct opening", async () => {
  const target = { sceneId: "programming", workspaceId: "fixture", sessionId: "session-a" };
  const pluginId = "com.example.tool-open-failure";
  const testRegistry = new BuiltinPluginRegistry({
    plugins: [{ id: "core.chat", name: "Chat", core: true, enabledByDefault: true },
      { id: pluginId, name: "Tool App", version: "0.1.0", enabledByDefault: true, hasActivity: true,
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        capabilities: [{ id: "fixture.run", title: "Run" }], toolOpenProfile: true }],
    storage: { getItem: () => null, setItem: () => {} },
  });
  const tool = { toolId: "fixture.run", accessId: `manual.tool:${pluginId}`,
    pluginId, capabilityId: "fixture.run", title: "Run", applicationName: "Tool App",
    publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "wasi" };
  const gateway = {
    searchTools: vi.fn(async () => ({ items: [tool], total: 1, revision: "rev", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "rev", enabled: true,
      capability: { id: "fixture.run", inputSchema: { type: "object", properties: {} } }, permissions: [] })),
    invoke: vi.fn(),
  };
  const pluginViewHost = { openTool: vi.fn(() => { throw new Error("private plugin failure"); }),
    setTarget: vi.fn(), destroy: vi.fn() };
  const notify = vi.fn();
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, getTarget: () => target, notify });
  try {
    await shell.activate("core.tools");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Run"));
    const button = (label) => [...document.querySelectorAll("button")]
      .find((candidate) => candidate.textContent === label);
    button("Open tool").click();
    await vi.waitFor(() => expect(button("Open tool interface")).toBeTruthy());
    button("Open tool interface").click();
    await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
      "Could not open this application. Try again."));
    expect(notify).not.toHaveBeenCalledWith("private plugin failure");
    expect(gateway.invoke).not.toHaveBeenCalled();
    await shell.activate("core.chat");
    expect(shell.getActivePluginId()).toBe("core.chat");
    await shell.activate("core.tools");
    expect(shell.getActivePluginId()).toBe("core.tools");
  } finally {
    shell.destroy();
  }
});

it("contains a developer view render failure and keeps other shell destinations available", async () => {
  const pluginId = "com.example.failed-view";
  const target = { sceneId: "programming", workspaceId: "fixture", sessionId: "session-a" };
  const testRegistry = new BuiltinPluginRegistry({
    storage: { getItem: () => null, setItem: () => {} },
    hostGateway: { list: vi.fn(async () => ({ diagnostics: [], plugins: [{
      id: pluginId, name: "Failed View", version: "0.1.0", publisher: "Fixture",
      origin: "developer", enabled: true, requiredProfiles: { "tool.open.v1": "=1.0.0-preview.1" },
      contributes: { activities: [{ id: "fixture", title: "Fixture" }],
        views: [{ id: "fixture.main", location: "main", entry: "views/main.html" }],
        capabilities: [{ id: "fixture.run", title: "Run" }] },
    }] })) },
  });
  const tool = { toolId: "fixture.run", accessId: `manual.tool:${pluginId}`,
    pluginId, capabilityId: "fixture.run", title: "Run", applicationName: "Failed View",
    publisher: "Fixture", version: "0.1.0", enabled: true, runtime: "wasi" };
  const gateway = {
    searchTools: vi.fn(async () => ({ items: [tool], total: 1, revision: "rev", nextOffset: null })),
    loadTool: vi.fn(async () => ({ pluginId, version: "0.1.0", revision: "rev", enabled: true,
      capability: { id: "fixture.run", inputSchema: { type: "object", properties: {} } }, permissions: [] })),
    invoke: vi.fn(),
  };
  const pluginViewHost = {
    renderNavigation: vi.fn(() => { throw new Error("private sidebar failure"); }),
    renderContent: vi.fn(() => { throw new Error("private main failure"); }),
    openTool: vi.fn(), deactivate: vi.fn(), setTarget: vi.fn(), destroy: vi.fn(),
  };
  const notify = vi.fn();
  const shell = setupPluginShell({ registry: testRegistry, capabilityGateway: gateway,
    pluginViewHost, getTarget: () => target, notify });
  try {
    await vi.waitFor(() => expect(testRegistry.get(pluginId)?.enabled).toBe(true));
    await shell.activate("core.tools");
    await vi.waitFor(() => expect(document.body.textContent).toContain("Run"));
    const button = (label) => [...document.querySelectorAll("button")]
      .find((candidate) => candidate.textContent === label);
    button("Open tool").click();
    await vi.waitFor(() => expect(button("Open tool interface")).toBeTruthy());
    button("Open tool interface").click();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe(pluginId));
    expect(document.body.textContent).toContain("Plugin view could not be loaded");
    expect(notify).toHaveBeenCalledWith("Plugin view could not be loaded");
    expect(pluginViewHost.openTool).not.toHaveBeenCalled();
    expect(gateway.invoke).not.toHaveBeenCalled();
    expect(JSON.stringify(notify.mock.calls)).not.toContain("private main failure");
    await shell.activate("core.chat");
    expect(shell.getActivePluginId()).toBe("core.chat");
    await shell.activate("core.tools");
    expect(shell.getActivePluginId()).toBe("core.tools");
  } finally {
    shell.destroy();
  }
});

beforeEach(() => {
  setLocale("en");
  sessionStorage.clear();
  history.replaceState(null, "", "/app/workspaces/workspace-a/sessions/session-a");
  renderShell();
});

afterEach(() => {
  globalThis.matchMedia = originalMatchMedia;
});


describe("Web Watch history entry", () => {
  const builtin = "com.zicode.watch";
  const definition = JSON.parse(readFileSync(
    join(process.cwd(), "packages/watch-history-view/plugin.json"), "utf8",
  ));
  const packageId = definition.id;
  const viewId = definition.contributes.views[0].id;
  const html = readFileSync(
    join(process.cwd(), "packages/watch-history-view/views/main.html"), "utf8",
  );
  const storagePermission = "storage.plugin";

  function setupHistoryEntry({ managed = false } = {}) {
    const managedDefinition = managed ? JSON.parse(readFileSync(
      join(process.cwd(), "packages/watch-view/plugin.json"), "utf8",
    )) : null;
    const target = { sceneId: "programming", workspaceId: "first", sessionId: "session-a" };
    const legacy = {
      id: builtin, name: "Web Watch", origin: "builtIn", enabled: true,
      permissionGrants: { [storagePermission]: true, "network.fetch": true },
      permissions: { required: [{ name: storagePermission }], optional: [{ name: "network.fetch" }] },
      contributes: { activities: [{ id: "watch", title: "Web Watch" }] },
    };
    const historyView = {
      ...(managedDefinition ?? definition),
      origin: "developer",
      enabled: false,
      permissionGrants: { [storagePermission]: false, "network.fetch": managed },
      activationReview: { packageRevision: "approved", sceneRevision: "programming:disabled" },
    };
    let installed = false;
    const descriptor = id => id === builtin ? legacy : historyView;
    const testRegistry = new BuiltinPluginRegistry({ hostGateway: {
      list: async () => ({ plugins: [
        { id: "core.chat", name: "Chat", origin: "builtIn", enabled: true, core: true },
        legacy, ...(installed ? [historyView] : []),
      ] }),
      activateReviewed: async () => {
        historyView.enabled = true;
        historyView.permissionGrants[storagePermission] = true;
      },
      setEnabled: async (_sceneId, id, enabled) => {
        descriptor(id).enabled = enabled;
      },
      setPermission: async (_sceneId, id, permission, granted) => {
        const plugin = descriptor(id);
        plugin.permissionGrants[permission] = granted;
        if (!granted && permission === storagePermission) plugin.enabled = false;
      },
      uninstall: async () => { installed = false; },
    } });
    const viewSource = vi.fn(async (_sceneId, pluginId, selectedView) => ({
      view: { pluginId, viewId: selectedView, location: "main", html },
    }));
    const capabilityGateway = {
      invoke: vi.fn(async (_scene, workspace) => ({
        result: { items: [{ name: workspace + " history" }] },
      })),
    };
    const viewHost = setupPluginViewHost({
      gateway: { viewSource }, capabilityGateway, getTarget: () => target,
    });
    const renderBuiltin = vi.fn(container => { container.textContent = "Built-in watch controls"; });
    const shell = setupPluginShell({
      registry: testRegistry, pluginViewHost: viewHost, getTarget: () => target,
      builtinApps: { [builtin]: { renderContent: renderBuiltin } },
    });
    const enableHistory = async () => {
      await vi.waitFor(() => expect(testRegistry.get(builtin)?.permissions[storagePermission]).toBe(true));
      installed = true;
      await testRegistry.setScene(target.sceneId);
      await testRegistry.activateReviewed(packageId, historyView.activationReview, [storagePermission]);
    };
    const openHistory = async () => {
      await shell.activate(packageId, { focus: false });
      await vi.waitFor(() => expect(document.querySelector(".plugin-view-frame")).toBeTruthy());
      return document.querySelector(".plugin-view-frame");
    };
    return { shell, testRegistry, viewSource, capabilityGateway, target, enableHistory, openHistory };
  }

  function readHistory(frame) {
    window.dispatchEvent(new MessageEvent("message", {
      source: frame.contentWindow,
      data: {
        namespace: "zicode-plugin-view",
        channel: frame.dataset.pluginChannel,
        type: "request",
        requestId: "read-history",
        method: "invokeCapability",
        params: { capabilityId: "watch.list", input: {} },
      },
    }));
  }

  it("mounts the exact package on demand and binds history to the current workspace", async () => {
    const { shell, target, openHistory, enableHistory, viewSource, capabilityGateway } = setupHistoryEntry();
    try {
      await enableHistory();
      await shell.activate(builtin, { focus: false });
      expect(document.body.textContent).toContain("Built-in watch controls");
      expect(viewSource).not.toHaveBeenCalled();
      expect(capabilityGateway.invoke).not.toHaveBeenCalled();

      const first = await openHistory();
      expect(viewSource).toHaveBeenLastCalledWith("programming", packageId, viewId);
      expect(first.srcdoc).toContain("Loading saved checks");
      expect(first.getAttribute("sandbox")).toBe("allow-scripts");
      readHistory(first);
      await vi.waitFor(() => expect(capabilityGateway.invoke)
        .toHaveBeenCalledWith("programming", "first", packageId, "watch.list", {}));

      target.workspaceId = "second";
      shell.setTarget(target);
      const second = await vi.waitFor(() => {
        const frame = document.querySelector(".plugin-view-frame");
        expect(frame).toBeTruthy();
        expect(frame).not.toBe(first);
        return frame;
      });
      expect(first.isConnected).toBe(false);
      readHistory(second);
      await vi.waitFor(() => expect(capabilityGateway.invoke)
        .toHaveBeenLastCalledWith("programming", "second", packageId, "watch.list", {}));
    } finally {
      shell.destroy();
    }
  });

  it.each([
    ["revoking the package storage permission", builtin, registry => registry.setPermission(packageId, storagePermission, false)],
    ["revoking the built-in storage permission", "core.pluginManager", registry => registry.setPermission(builtin, storagePermission, false)],
    ["disabling the history package", builtin, registry => registry.setEnabled(packageId, false)],
    ["uninstalling the history package", builtin, registry => registry.uninstall(packageId)],
  ])("%s returns to %s", async (_label, expected, mutate) => {
    const { shell, testRegistry, openHistory, enableHistory, capabilityGateway } = setupHistoryEntry();
    try {
      await enableHistory();
      const frame = await openHistory();
      await mutate(testRegistry);
      await vi.waitFor(() => expect(shell.getActivePluginId()).toBe(expected));
      expect(frame.isConnected).toBe(false);
      expect(capabilityGateway.invoke).not.toHaveBeenCalled();
      if (expected === builtin) expect(document.body.textContent).toContain("Built-in watch controls");
    } finally {
      shell.destroy();
    }
  });

  it("uses the original entry for an approved full package and refreshes network grants without losing history", async () => {
    const { shell, testRegistry, target, enableHistory, viewSource, capabilityGateway } = setupHistoryEntry({ managed: true });
    try {
      await testRegistry.setScene(target.sceneId);
      await shell.activate("core.chat", { focus: false });
      await shell.activate(builtin, { focus: false });
      expect(document.body.textContent).toContain("Built-in watch controls");
      await enableHistory();
      const frame = await vi.waitFor(() => {
        const mounted = document.querySelector(".plugin-view-frame");
        expect(mounted).toBeTruthy();
        return mounted;
      });
      expect(shell.getActivePluginId()).toBe(builtin);
      expect(viewSource).toHaveBeenLastCalledWith("programming", packageId, "watch.main");
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      readHistory(frame);
      await vi.waitFor(() => expect(capabilityGateway.invoke)
        .toHaveBeenCalledWith("programming", "first", packageId, "watch.list", {}));

      await testRegistry.setPermission(packageId, "network.fetch", false);
      const refreshed = await vi.waitFor(() => {
        const next = document.querySelector(".plugin-view-frame");
        expect(next).toBeTruthy();
        expect(next).not.toBe(frame);
        return next;
      });
      readHistory(refreshed);
      await vi.waitFor(() => expect(capabilityGateway.invoke).toHaveBeenCalledTimes(2));
      await testRegistry.setEnabled(packageId, false);
      expect(refreshed.isConnected).toBe(false);
      expect(shell.getActivePluginId()).toBe(builtin);
      expect(document.body.textContent).toContain("Built-in watch controls");
    } finally {
      shell.destroy();
    }
  });

  it("keeps the original entry when the Host rejects the full package or it is uninstalled", async () => {
    const { shell, testRegistry, enableHistory, viewSource, capabilityGateway } = setupHistoryEntry({ managed: true });
    try {
      await enableHistory();
      viewSource.mockRejectedValueOnce(new Error("plugin_not_trusted"));
      await shell.activate(builtin, { focus: false });
      await vi.waitFor(() => expect(document.body.textContent).toContain("Built-in watch controls"));
      expect(capabilityGateway.invoke).not.toHaveBeenCalled();
      await shell.activate(builtin, { focus: false });
      await vi.waitFor(() => expect(document.querySelector(".plugin-view-frame")).toBeTruthy());
      await testRegistry.uninstall(packageId);
      expect(document.querySelector(".plugin-view-frame")).toBeNull();
      expect(document.body.textContent).toContain("Built-in watch controls");
    } finally {
      shell.destroy();
    }
  });

  it("returns to the built-in entry when the Host refuses the exact View source", async () => {
    const { shell, enableHistory, viewSource, capabilityGateway } = setupHistoryEntry();
    try {
      await enableHistory();
      viewSource.mockRejectedValueOnce(new Error("plugin_not_trusted"));
      await shell.activate(packageId, { focus: false });
      await vi.waitFor(() => expect(shell.getActivePluginId()).toBe(builtin));
      expect(document.querySelector(".plugin-view-frame")).toBeNull();
      expect(capabilityGateway.invoke).not.toHaveBeenCalled();
    } finally {
      shell.destroy();
    }
  });
});

describe("setupPluginShell", () => {
  it.each(["", "plaintext-only"])("does not switch applications from a contenteditable=%s editor", async (mode) => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    const shell = setupPluginShell({ registry: registry() });
    try {
      await shell.activate("core.chat", { focus: false });
      const editor = document.createElement("div");
      editor.setAttribute("contenteditable", mode);
      const child = document.createElement("span");
      editor.append(child);
      document.querySelector(".main").append(editor);
      const editKey = new KeyboardEvent("keydown", { key: "1", ctrlKey: true, bubbles: true, cancelable: true });
      child.dispatchEvent(editKey);
      expect(editKey.defaultPrevented).toBe(false);
      expect(shell.getActivePluginId()).toBe("core.chat");
      const key = new KeyboardEvent("keydown", { key: "1", ctrlKey: true, bubbles: true, cancelable: true });
      document.body.dispatchEvent(key);
      await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.browser"));
      expect(key.defaultPrevented).toBe(true);
    } finally {
      shell.destroy();
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
    }
  });
  it("keeps the mounted browser and focused unsent input when the application language changes", async () => {
    vi.stubGlobal("ResizeObserver", class { observe() {} });
    const browser = setupBrowserApp({ invoke: async name => {
      if (name === "browser_get_state") return { startupMode: "browser", session: { revision: 0, tabs: [] } };
      return {};
    } });
    const renderBrowser = vi.spyOn(browser, "renderContent");
    const shell = setupPluginShell({ registry: registry(), builtinApps: { "com.zicode.browser": browser } });
    try {
      await shell.activate("com.zicode.browser", { focus: false });
      const browserRoot = document.querySelector(".studio-browser");
      await vi.waitFor(() => expect(browserRoot.querySelector(".browser-address").disabled).toBe(false));
      const address = browserRoot.querySelector(".browser-address");
      address.focus();
      address.value = "unsent query";
      address.dispatchEvent(new Event("input", { bubbles: true }));
      renderBrowser.mockClear();

      setLocale("zh-CN");
      expect(renderBrowser).not.toHaveBeenCalled();
      expect(document.querySelector(".studio-browser")).toBe(browserRoot);
      expect(address.placeholder).toBe("搜索或输入网址");
      expect(address.value).toBe("unsent query");
      expect(document.activeElement).toBe(address);
      setLocale("en");
      expect(address.placeholder).toBe("Search or enter a web address");
      expect(document.activeElement).toBe(address);
    } finally {
      shell.destroy();
      vi.unstubAllGlobals();
    }
  });

  it("renders application activities while preserving Chat as the default surface", async () => {
    delete document.body.dataset.activePlugin;
    const shell = setupPluginShell({ registry: registry() });

    await vi.waitFor(() => expect(document.body.dataset.activePlugin).toBe("core.chat"));
    expect(shell.getActivePluginId()).toBe("core.chat");
    expect(document.getElementById("messages").classList.contains("hidden")).toBe(false);
    expect(document.querySelector('[data-plugin-id="com.zicode.notes"]')).not.toBeNull();
    expect(
      document.querySelector(".plugin-main-view").classList.contains("plugin-surface-hidden"),
    ).toBe(true);
    expect(document.getElementById("finance-workbench").classList.contains("hidden")).toBe(true);
    expect(document.querySelector(".plugin-activity-bar")?.tagName).toBe("NAV");
    expect(document.querySelector("[data-plugin-activities]")?.getAttribute("role")).toBeNull();
    for (const button of document.querySelectorAll("[data-plugin-id]")) {
      expect(button.getAttribute("role")).toBeNull();
      expect(button.getAttribute("aria-selected")).toBeNull();
    }
    expect(document.querySelector('[data-plugin-id="core.chat"]')?.getAttribute("aria-current"))
      .toBe("page");
    expect(
      document.querySelector('[data-plugin-id="core.chat"]')?.classList.contains("active"),
    ).toBe(true);
    expect(
      document.querySelector('[data-plugin-id="com.zicode.notes"]')?.getAttribute("aria-current"),
    ).toBeNull();
  });

  it("reopens the active application after an in-place workspace switch (?app=)", async () => {
    history.replaceState(
      null,
      "",
      "/app/workspaces/workspace-b/sessions/session-b?app=com.zicode.notes",
    );
    const shell = setupPluginShell({ registry: registry() });

    await vi.waitFor(() =>
      expect(shell.getActivePluginId()).toBe("com.zicode.notes"),
    );
    expect(document.body.dataset.activePlugin).toBe("com.zicode.notes");
  });

  it("falls back to Chat when the ?app= plugin is unknown or disabled", async () => {
    history.replaceState(
      null,
      "",
      "/app/workspaces/workspace-b/sessions/session-b?app=com.zicode.does-not-exist",
    );
    const shell = setupPluginShell({ registry: registry() });
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.chat"));
  });

  it("explains why a disabled plugin deep link fell back to Chat", async () => {
    history.replaceState(
        null,
        "",
        "/app/workspaces/workspace-b/sessions/session-b?app=com.zicode.graph",
      );
    const notify = vi.fn();
    const shell = setupPluginShell({ registry: registry(), notify });

    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.chat"));
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "Plugin not enabled",
      }),
      );
      const message = notify.mock.calls[0][0].message;
      expect(message).toContain("Graph");
      expect(message).toContain("Plugin Manager");
  });

  it("waits for host hydration before resolving the initial deep link", async () => {
    const hostGateway = {
      list: vi.fn().mockResolvedValue({
        schemaVersion: 1,
        sceneId: "programming",
        plugins: [
          {
            schemaVersion: 1,
            id: "core.chat",
            name: "Chat",
            description: "Chat",
            version: "1.0.0",
            publisher: "zicode",
            core: true,
            enabled: true,
            origin: "builtIn",
            contributes: {},
            permissions: { required: [], optional: [] },
            permissionGrants: {},
          },
          {
            schemaVersion: 1,
            id: "com.zicode.tasks",
            name: "Tasks",
            description: "Task center",
            version: "0.1.0",
            publisher: "zicode",
            core: false,
            enabled: true,
            origin: "builtIn",
            contributes: {
              activities: [{ id: "tasks", title: "Tasks", order: 75 }],
              views: [],
              commands: [],
            },
            permissions: { required: [], optional: [] },
            permissionGrants: {},
          },
        ],
        diagnostics: [],
      }),
      setEnabled: vi.fn(),
    };
    const testRegistry = new BuiltinPluginRegistry({
      storage: { getItem: () => null, setItem: () => {} },
      hostGateway,
    });
    history.replaceState(
      null,
      "",
      "/app/workspaces/workspace-b/sessions/session-b?app=com.zicode.tasks",
    );
    const shell = setupPluginShell({ registry: testRegistry });
    // The deep link must resolve after the host reports Tasks enabled even
    // though the local catalog default is disabled.
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.tasks"));
    expect(hostGateway.list).toHaveBeenCalledWith("programming");
  });

  it("does not resolve the deep link early when setTarget repeats during hydration", async () => {
    let resolveList;
    const hostGateway = {
      list: vi.fn().mockReturnValue(
        new Promise((resolve) => {
          resolveList = resolve;
        }),
      ),
      setEnabled: vi.fn(),
    };
    const testRegistry = new BuiltinPluginRegistry({
      storage: { getItem: () => null, setItem: () => {} },
      hostGateway,
    });
    history.replaceState(
      null,
      "",
      "/app/workspaces/workspace-b/sessions/session-b?app=com.zicode.tasks",
    );
    const shell = setupPluginShell({ registry: testRegistry });
    // The app bootstrap calls setTarget again with the same target while the
    // initial host hydration is still pending. The deep link must not be
    // resolved against catalog defaults (Tasks disabled) in that window.
    shell.setTarget({ sceneId: "programming", workspaceId: "w", sessionId: "s" });
    expect(shell.getActivePluginId()).toBe("core.chat");
    resolveList({
      schemaVersion: 1,
      sceneId: "programming",
      plugins: [
        {
          schemaVersion: 1,
          id: "core.chat",
          name: "Chat",
          description: "Chat",
          version: "1.0.0",
          publisher: "zicode",
          core: true,
          enabled: true,
          origin: "builtIn",
          contributes: {},
          permissions: { required: [], optional: [] },
          permissionGrants: {},
        },
        {
          schemaVersion: 1,
          id: "com.zicode.tasks",
          name: "Tasks",
          description: "Task center",
          version: "0.1.0",
          publisher: "zicode",
          core: false,
          enabled: true,
          origin: "builtIn",
          contributes: {
            activities: [{ id: "tasks", title: "Tasks", order: 75 }],
            views: [],
            commands: [],
          },
          permissions: { required: [], optional: [] },
          permissionGrants: {},
        },
      ],
      diagnostics: [],
    });
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.tasks"));
  });

  it("switches to an exclusive plugin main view and makes Chat inert", async () => {
    const shell = setupPluginShell({ registry: registry() });

    await shell.activate("com.zicode.notes", { focus: false });

    expect(shell.getActivePluginId()).toBe("com.zicode.notes");
    expect(
      document.querySelector('[data-plugin-id="com.zicode.notes"]')?.getAttribute("aria-current"),
    ).toBe("page");
    expect(
      document.querySelector('[data-plugin-id="com.zicode.notes"]')?.classList.contains("active"),
    ).toBe(true);
    expect(
      document.querySelector('[data-plugin-id="core.chat"]')?.classList.contains("active"),
    ).toBe(false);
    expect(
      document.querySelector('[data-plugin-id="core.chat"]')?.getAttribute("aria-current"),
    ).toBeNull();
    expect(document.getElementById("messages").classList.contains("plugin-surface-hidden")).toBe(
      true,
    );
    expect(document.getElementById("messages").hasAttribute("inert")).toBe(true);
    expect(document.querySelector(".plugin-main-view").textContent).toContain("Local-first");
    expect(document.querySelector(".plugin-sidebar-surface").textContent).toContain("Notebooks");
    expect(document.querySelector(".plugin-toolbar")).toBeNull();
    expect(shell.getCommandPaletteEntries().map((command) => command.label)).toContain(
      "Notes: Capture URL",
    );
  });

  it("keeps the Files activity button Chat-only so other apps stay put", async () => {
    const shell = setupPluginShell({ registry: registry() });

    await shell.activate("com.zicode.notes", { focus: false });
    expect(shell.getActivePluginId()).toBe("com.zicode.notes");
    expect(document.querySelector('[data-plugin-id="core.files"]')).toBeNull();

    await shell.activate("core.chat", { focus: false });
    expect(document.querySelector('[data-plugin-id="core.files"]')).not.toBeNull();
  });

  it("renders string sidebar view items with readable labels", async () => {
    const shell = setupPluginShell({ registry: registry() });
    await shell.activate("com.zicode.notes", { focus: false });

    const buttons = [
      ...document.querySelectorAll(".plugin-sidebar-surface .plugin-sidebar-items button"),
    ];
    expect(buttons.length).toBeGreaterThan(0);
    for (const button of buttons) {
      expect(button.textContent.trim().length).toBeGreaterThan(0);
    }
  });

  it("shows background activity on Chat and clears it when Chat is reopened", async () => {
    const shell = setupPluginShell({ registry: registry() });
    await shell.activate("com.zicode.notes", { focus: false });
    shell.setActivityBadge("core.chat", { count: 2, tone: "warning" });
    expect(document.querySelector('[data-plugin-id="core.chat"] .plugin-activity-badge').textContent).toBe("2");
    await shell.activate("core.chat", { focus: false });
    expect(document.querySelector('[data-plugin-id="core.chat"] .plugin-activity-badge')).toBeNull();
  });

  it("opens directory destinations at the top with the mobile drawer closed", async () => {
    const shell = setupPluginShell({ registry: registry() });
    await shell.activate("core.tools");
    const request = vi.fn();
    document.addEventListener("zicode:function-area-request", request, { once: true });
    const pane = document.querySelector(".plugin-main-view");
    pane.scrollTop = 400;
    const entry = shell.getApplicationDirectory().find(item => item.id === "com.zicode.translate:open");
    await entry.action();
    expect(request.mock.calls[0][0].detail).toEqual({ open: false });
    expect(pane.scrollTop).toBe(0);
    expect(document.getElementById("sidebar").hidden).toBe(true);
    await shell.activate("com.zicode.idphoto");
    expect(document.getElementById("sidebar").hidden).toBe(false);
  });
  it("requests the mobile function area when an application is selected", async () => {
    const requested = vi.fn();
    document.addEventListener("zicode:function-area-request", requested, { once: true });
    setupPluginShell({ registry: registry() });

    document.querySelector('[data-plugin-id="com.zicode.notes"]').click();

    await vi.waitFor(() => expect(requested).toHaveBeenCalled());
    expect(requested).toHaveBeenCalledOnce();
    expect(requested.mock.calls[0][0].detail).toEqual({ open: true });
  });

  it.each(["core.settings", "com.zicode.automation", "com.zicode.tasks"])("opens %s from compact navigation without covering its content", async (id) => {
    const shell = setupPluginShell({ registry: registry() });
    const requested = vi.fn();
    document.addEventListener("zicode:function-area-request", requested);
    try {
      await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.chat"));
      document.querySelector("[data-mobile-activity-more]").click();
      document.querySelector(`[data-mobile-plugin-id="${id}"]`).click();
      await vi.waitFor(() => expect(requested).toHaveBeenCalledOnce());
      expect(shell.getActivePluginId()).toBe(id);
      expect(requested.mock.calls[0][0].detail).toEqual({ open: false });
      expect(document.querySelector("[data-mobile-activity-menu]").hidden).toBe(true);
    } finally {
      document.removeEventListener("zicode:function-area-request", requested);
      shell.destroy();
    }
  });

  it("restores the previous application when browser Back reveals its history state", async () => {
    const shell = setupPluginShell({ registry: registry() });
    document.querySelector('[data-plugin-id="com.zicode.notes"]').click();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.notes"));
    expect(shell.getActivePluginId()).toBe("com.zicode.notes");
    expect(history.state?.zicodePluginId).toBe("com.zicode.notes");

    window.dispatchEvent(
      new PopStateEvent("popstate", { state: { zicodePluginId: "core.chat" } }),
    );
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.chat"));
    expect(shell.getActivePluginId()).toBe("core.chat");
  });

  it("keeps the application URL in sync when navigating through the compact More menu", async () => {
    history.replaceState(null, "", "/app/workspaces/workspace-a/sessions/session-a?app=com.zicode.browser&keep=1");
    const shell = setupPluginShell({ registry: registry() });
    const app = () => new URLSearchParams(location.search).get("app");
    try {
      await vi.waitFor(() => expect(history.state?.zicodePluginId).toBe("com.zicode.browser"));
      const length = history.length;
      document.querySelector("[data-mobile-activity-more]").click();
      document.querySelector('[data-mobile-plugin-id="com.zicode.visual-assets"]').click();
      await vi.waitFor(() => expect(app()).toBe("com.zicode.visual-assets"));
      expect(shell.getActivePluginId()).toBe(app());
      expect(history.state?.zicodePluginId).toBe(app());
      expect(history.state?.zicodeMobileLayer).toBeUndefined();
      expect(history.length).toBe(length + 1);
      expect(new URLSearchParams(location.search).get("keep")).toBe("1");
      history.back();
      await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.browser"));
      expect(app()).toBe("com.zicode.browser");
      history.forward();
      await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.visual-assets"));
      expect(app()).toBe("com.zicode.visual-assets");
    } finally {
      shell.destroy();
    }
  });

  it("keeps primary mobile destinations visible and moves secondary activities into More", async () => {
    const testRegistry = registry();
    const shell = setupPluginShell({ registry: testRegistry });
    const historyBack = vi.spyOn(history, "back");
    const more = document.querySelector("[data-mobile-activity-more]");
    const menu = document.querySelector("[data-mobile-activity-menu]");
    const menuLabels = [...menu.querySelectorAll("[data-mobile-plugin-id] span")].map(
      (item) => item.textContent,
    );

    expect(document.querySelector('[data-plugin-id="core.chat"]')).not.toBeNull();
    expect(document.querySelector('[data-plugin-id="com.zicode.projects"]')).toBeNull();
    expect(document.querySelector('[data-plugin-id="com.zicode.notes"]')).not.toBeNull();
    expect(document.querySelector('[data-plugin-id="core.files"]')).not.toBeNull();
    const mail = document.querySelector('[data-plugin-id="com.zicode.mail"]');
    expect(mail?.getAttribute("aria-label")).toBe("Mail");
    expect(menu.querySelector('[data-mobile-plugin-id="com.zicode.mail"]')).toBeNull();
    expect(menuLabels).toEqual(
      expect.arrayContaining([
        "Tasks",
        "Automation",
        "Notes",
        "Commands",
        "Settings",
        "Help",
      ]),
    );
    expect(menuLabels).not.toEqual(expect.arrayContaining(["Chat", "Projects", "Tools", "Finance", "Artifacts"]));

    more.click();
    expect(menu.hidden).toBe(false);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    const tasks = menu.querySelector('[data-mobile-plugin-id="com.zicode.tasks"]');
    tasks.click();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.tasks"));
    expect(shell.getActivePluginId()).toBe("com.zicode.tasks");
    expect(historyBack).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(menu.hidden).toBe(true));
    expect(more.classList.contains("active")).toBe(true);
    expect(more.getAttribute("aria-current")).toBe("page");
    expect(more.getAttribute("aria-label")).toBe("More: Tasks");
    expect(
      menu
        .querySelector('[data-mobile-plugin-id="com.zicode.tasks"]')
        .classList.contains("active"),
    ).toBe(true);
    expect(
      menu
        .querySelector('[data-mobile-plugin-id="com.zicode.tasks"]')
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      menu
        .querySelector('[data-mobile-plugin-id="core.settings"]')
        .hasAttribute("aria-current"),
    ).toBe(false);

    document.querySelector('[data-plugin-id="core.chat"]').click();
    await vi.waitFor(() => expect(more.hasAttribute("aria-current")).toBe(false));
    expect(more.hasAttribute("aria-current")).toBe(false);
    expect(more.getAttribute("aria-label")).toBe("More");
    historyBack.mockRestore();
  });

  it("traps focus inside the mobile More panel and restores it on Escape", async () => {
    setupPluginShell({ registry: registry() });
    const more = document.querySelector("[data-mobile-activity-more]");
    const menu = document.querySelector("[data-mobile-activity-menu]");
    more.click();
    const controls = [...menu.querySelectorAll("button:not([disabled])")];
    const first = controls[0];
    const last = controls.at(-1);

    last.focus();
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    expect(document.activeElement).toBe(first);
    first.focus();
    menu.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(last);
    menu.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(menu.hidden).toBe(true);
    expect(document.activeElement).toBe(more);
  });

  it("closes the mobile More panel before browser Back leaves the current application", async () => {
    setupPluginShell({ registry: registry() });
    const more = document.querySelector("[data-mobile-activity-more]");
    const menu = document.querySelector("[data-mobile-activity-menu]");
    more.click();
    expect(menu.hidden).toBe(false);
    expect(history.state?.zicodeMobileLayer).toBe("application-menu");

    window.dispatchEvent(
      new PopStateEvent("popstate", { state: { zicodePluginId: "core.chat" } }),
    );
    expect(menu.hidden).toBe(true);
    expect(more.getAttribute("aria-expanded")).toBe("false");
  });

  it("closes More when leaving the mobile breakpoint", async () => {
    let changeListener = null;
    const media = {
      matches: true,
      addEventListener: vi.fn((_type, listener) => {
        changeListener = listener;
      }),
      removeEventListener: vi.fn(),
    };
    globalThis.matchMedia = vi.fn(() => media);
    const shell = setupPluginShell({ registry: registry() });
    const back = vi.spyOn(history, "back").mockImplementation(() => {});
    const more = document.querySelector("[data-mobile-activity-more]");
    const menu = document.querySelector("[data-mobile-activity-menu]");
    more.click();
    expect(menu.hidden).toBe(false);

    media.matches = false;
    changeListener(new Event("change"));

    expect(menu.hidden).toBe(true);
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(back).toHaveBeenCalledOnce();
    back.mockRestore();
    shell.destroy();
    expect(media.removeEventListener).toHaveBeenCalledWith("change", changeListener);
  });

  it("uses instant navigation scrolling when reduced motion is requested", async () => {
    const mobileMedia = {
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const reducedMotionMedia = { matches: true };
    globalThis.matchMedia = vi.fn((query) =>
      query === "(prefers-reduced-motion: reduce)" ? reducedMotionMedia : mobileMedia,
    );
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    const shell = setupPluginShell({ registry: registry() });

    await shell.activate("com.zicode.notes", { focus: false });

    expect(scrollIntoView).toHaveBeenCalledWith({
      behavior: "instant",
      block: "nearest",
      inline: "center",
    });
    shell.destroy();
    if (originalScrollIntoView) HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    else delete HTMLElement.prototype.scrollIntoView;
  });

  it("lets Plugin Manager disable a built-in and removes its activity", async () => {
    const shell = setupPluginShell({ registry: registry() });
    await shell.activate("core.pluginManager", { focus: false });
    const notesCard = [...document.querySelectorAll(".plugin-manager-card")].find((card) =>
      card.textContent.includes("com.zicode.notes"),
    );

    const toggle = [...notesCard.querySelectorAll("button")].find((button) =>
      /Enabled|Disabled|启用|禁用/.test(button.textContent),
    );
    toggle?.click();

    expect(shell.registry.isEnabled("com.zicode.notes")).toBe(false);
    expect(document.querySelector('[data-plugin-id="com.zicode.notes"]')).toBeNull();
    expect(document.querySelector(".plugin-main-view").textContent).toContain("Plugin Manager");
  });

  it("routes Finance commands into the Finance application and configuration", async () => {
    const openFinanceWorkbench = vi.fn();
    const openSettings = vi.fn();
    const shell = setupPluginShell({
      registry: registry(),
      openFinanceWorkbench,
      openSettings,
    });
    shell
      .getCommandPaletteEntries()
      .find((command) => command.label === "Finance: Open workbench")
      .action();

    expect(openFinanceWorkbench).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.finance"));
    expect(shell.getActivePluginId()).toBe("com.zicode.finance");

    shell
      .getCommandPaletteEntries()
      .find((command) => command.label === "Finance: Configuration")
      .action();
    expect(openSettings).toHaveBeenCalledWith("configuration");
  });

  it("renders Finance through the shared function area and main view", async () => {
    const financeApp = {
      renderNavigation: vi.fn((container) => {
        container.append(
          Object.assign(document.createElement("button"), { textContent: "Market snapshots" }),
        );
      }),
      renderContent: vi.fn((container) => {
        container.append(
          Object.assign(document.createElement("section"), { textContent: "Finance overview" }),
        );
      }),
      selectView: vi.fn(),
      setTarget: vi.fn(),
    };
    const shell = setupPluginShell({ registry: registry(), financeApp });

    await shell.activate("com.zicode.finance", { focus: false });

    expect(shell.getActivePluginId()).toBe("com.zicode.finance");
    expect(document.querySelector(".plugin-sidebar-surface").textContent).toContain(
      "Market snapshots",
    );
    expect(document.querySelector(".plugin-main-view").textContent).toContain("Finance overview");
    shell
      .getCommandPaletteEntries()
      .find((command) => command.label === "Finance: Open workbench")
      .action();
    expect(financeApp.selectView).toHaveBeenCalledWith("overview");
  });

  it("does not leak app-specific main view classes into other apps", async () => {
    const financeApp = {
      renderNavigation: vi.fn(),
      renderContent: vi.fn((container) => {
        container.classList.add("finance-plugin-main");
        container.append(
          Object.assign(document.createElement("section"), { textContent: "Finance overview" }),
        );
      }),
      selectView: vi.fn(),
      setTarget: vi.fn(),
    };
    const shell = setupPluginShell({ registry: registry(), financeApp });

    await shell.activate("com.zicode.finance", { focus: false });
    expect(
      document.querySelector(".plugin-main-view").classList.contains("finance-plugin-main"),
    ).toBe(true);

    await shell.activate("com.zicode.notes", { focus: false });
    expect(
      document.querySelector(".plugin-main-view").classList.contains("finance-plugin-main"),
    ).toBe(false);
    expect(document.querySelector(".plugin-main-view").classList.contains("plugin-main-view")).toBe(
      true,
    );
  });

  it("renders Artifacts through the shared regions and exports from its command", async () => {
    const artifactApp = {
      renderNavigation: vi.fn((container) => {
        container.append(
          Object.assign(document.createElement("button"), { textContent: "Recent reports" }),
        );
      }),
      renderContent: vi.fn((container) => {
        container.append(
          Object.assign(document.createElement("section"), { textContent: "Artifact library" }),
        );
      }),
      exportSelected: vi.fn(),
      setTarget: vi.fn(),
    };
    const shell = setupPluginShell({ registry: registry(), artifactApp });

    await shell.activate("com.zicode.artifacts", { focus: false });
    expect(document.querySelector(".plugin-sidebar-surface").textContent).toContain(
      "Recent reports",
    );
    expect(document.querySelector(".plugin-main-view").textContent).toContain("Artifact library");

    shell
      .getCommandPaletteEntries()
      .find((command) => command.label === "Artifacts: Export")
      .action();
    expect(artifactApp.exportSelected).toHaveBeenCalledOnce();
    expect(shell.getActivePluginId()).toBe("com.zicode.artifacts");
  });

  it("routes enabled Developer contributions through the isolated View Host", async () => {
    const developerRegistry = new BuiltinPluginRegistry({
      storage: { getItem: () => null, setItem: () => {} },
      hostGateway: {
        list: vi.fn(async () => ({
          diagnostics: [],
          plugins: [
            {
              schemaVersion: 1,
              id: "com.example.view",
              name: "Example View",
              description: "Sandboxed developer interface",
              version: "1.0.0",
              publisher: "example",
              origin: "developer",
              enabled: true,
              core: false,
              permissionGrants: {},
              permissions: { required: [], optional: [] },
              contributes: {
                activities: [{ id: "example", title: "Example", order: 10 }],
                views: [
                  {
                    id: "example.sidebar",
                    location: "sidebar",
                    title: "Example tools",
                    entry: "views/sidebar.html",
                  },
                  {
                    id: "example.main",
                    location: "main",
                    title: "Example",
                    entry: "views/main.html",
                  },
                ],
              },
            },
          ],
        })),
      },
    });
    const pluginViewHost = {
      renderNavigation: vi.fn(),
      renderContent: vi.fn(),
      canDeactivate: vi.fn(() => false),
      deactivate: vi.fn(),
      setTarget: vi.fn(),
    };
    const shell = setupPluginShell({
      registry: developerRegistry,
      pluginViewHost,
      getTarget: () => ({ sceneId: "programming" }),
    });
    await vi.waitFor(() =>
      expect(shell.getCommandPaletteEntries().some(entry => entry.id === "com.example.view:open")).toBe(true),
    );
    expect(document.querySelector('[data-plugin-id="com.example.view"]')).toBeNull();

    await shell.activate("com.example.view", { focus: false });
    expect(pluginViewHost.renderNavigation).toHaveBeenCalledWith(
      expect.any(Element),
      expect.objectContaining({ id: "com.example.view", origin: "developer" }),
    );
    expect(pluginViewHost.renderContent).toHaveBeenCalledWith(
      expect.any(Element),
      expect.objectContaining({ id: "com.example.view", origin: "developer" }),
    );

    await shell.activate("core.chat", { focus: false });
    expect(shell.getActivePluginId()).toBe("com.example.view");
    expect(pluginViewHost.canDeactivate).toHaveBeenCalledWith("com.example.view");
  });

  it("executes a command-only Developer contribution through the Worker gateway", async () => {
    const developerRegistry = new BuiltinPluginRegistry({
      storage: { getItem: () => null, setItem: () => {} },
      hostGateway: {
        list: vi.fn(async () => ({
          diagnostics: [],
          plugins: [
            {
              schemaVersion: 1,
              id: "com.example.command",
              name: "Command Demo",
              description: "Command-only plugin",
              version: "1.0.0",
              publisher: "example",
              origin: "developer",
              enabled: true,
              core: false,
              permissionGrants: {},
              permissions: { required: [], optional: [] },
              contributes: {
                commands: [{ id: "example.run", title: "Run command" }],
              },
            },
          ],
        })),
      },
    });
    const commandGateway = {
      invokeCommand: vi.fn(async () => ({ result: { message: "Worker completed" } })),
    };
    const notify = vi.fn();
    const shell = setupPluginShell({
      registry: developerRegistry,
      commandGateway,
      notify,
      getTarget: () => ({ sceneId: "programming" }),
    });
    await vi.waitFor(() =>
      expect(shell.getCommandPaletteEntries().some((entry) => entry.label.includes("Run command"))).toBe(
        true,
      ),
    );

    await shell.executeCommand("example.run", { value: 7 });

    expect(commandGateway.invokeCommand).toHaveBeenCalledWith("programming", "example.run", {
      value: 7,
    });
    expect(notify).toHaveBeenCalledWith("Worker completed");
  });

  it("preserves the Plugin Manager filter when switching through Chat", async () => {
    const shell = setupPluginShell({ registry: registry() });
    await shell.activate("core.pluginManager", { focus: false });
    document.querySelector('[data-plugin-filter="disabled"]').click();
    await shell.activate("core.chat", { focus: false });
    await shell.activate("core.pluginManager", { focus: false });

    expect(
      document.querySelector('[data-plugin-filter="disabled"]').getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("keeps the Command Palette reachable outside Chat", async () => {
    const openCommandPalette = vi.fn();
    const shell = setupPluginShell({
      registry: registry(),
      openCommandPalette,
    });
    await shell.activate("com.zicode.notes", { focus: false });

    document.querySelector('[data-plugin-id="core.commands"]').click();

    expect(openCommandPalette).toHaveBeenCalledOnce();
    expect(shell.getActivePluginId()).toBe("com.zicode.notes");
  });

  it("moves file management access into navigation when the top bar is hidden", async () => {
    const openFiles = vi.fn();
    document.getElementById("file-sidebar-toggle").addEventListener("click", openFiles);
    setupPluginShell({ registry: registry() });

    document.querySelector('[data-plugin-id="core.files"]').click();

    expect(openFiles).toHaveBeenCalledOnce();
  });

  it("renders Settings and Help as ordinary three-region applications", async () => {
    let openSettings;
    let openHelp;
    const settingsApp = {
      setOpenHandler(handler) {
        openSettings = handler;
      },
      openSettings(tab) {
        this.tab = tab;
        openSettings(tab);
      },
      renderNavigation(container) {
        container.append(
          Object.assign(document.createElement("button"), { textContent: "General" }),
        );
      },
      renderContent(container) {
        container.append(
          Object.assign(document.createElement("section"), {
            textContent: `Settings content: ${this.tab}`,
          }),
        );
      },
      deactivate: vi.fn(),
    };
    const helpApp = {
      setOpenHandler(handler) {
        openHelp = handler;
      },
      open(pageId = "getting-started") {
        this.pageId = pageId;
        openHelp(pageId);
      },
      renderNavigation(container) {
        container.append(
          Object.assign(document.createElement("button"), { textContent: "Quick start" }),
        );
      },
      renderContent(container) {
        container.append(
          Object.assign(document.createElement("article"), {
            textContent: `Help content: ${this.pageId}`,
          }),
        );
      },
    };
    const shell = setupPluginShell({ registry: registry(), settingsApp, helpApp });

    document.querySelector('[data-plugin-id="core.settings"]').click();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.settings"));
    expect(shell.getActivePluginId()).toBe("core.settings");
    expect(document.querySelector(".plugin-sidebar-surface").textContent).toContain("General");
    expect(document.querySelector(".plugin-main-view").textContent).toContain(
      "Settings content: general",
    );

    document.querySelector('[data-plugin-id="core.help"]').click();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.help"));
    expect(settingsApp.deactivate).toHaveBeenCalledOnce();
    expect(shell.getActivePluginId()).toBe("core.help");
    expect(document.querySelector(".plugin-sidebar-surface").textContent).toContain("Quick start");
    expect(document.querySelector(".plugin-main-view").textContent).toContain(
      "Help content: getting-started",
    );
  });
});

it("restores the former Notes sync settings link into Notes after catalog hydration", async () => {
  history.replaceState(null, "", "/app/workspaces/a?app=core.settings#/settings/notes-sync");
  const testRegistry = registry();
  Object.defineProperty(testRegistry, "hostBacked", { value: true });
  let finish;
  vi.spyOn(testRegistry, "setScene").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const notesApp = { renderContent: vi.fn(), renderNavigation: vi.fn(), openSyncSettings: vi.fn() };
  const settingsApp = { setOpenHandler: handler => handler("notes-sync"), renderContent: vi.fn() };
  const shell = setupPluginShell({ registry: testRegistry, notesApp, settingsApp });
  expect(notesApp.openSyncSettings).not.toHaveBeenCalled();
  finish();
  await vi.waitFor(() => expect(notesApp.openSyncSettings).toHaveBeenCalledOnce());
  expect(shell.getActivePluginId()).toBe("com.zicode.notes");
  expect(new URL(location.href).searchParams.get("app")).toBe("com.zicode.notes");
  expect(location.hash).toBe("");
  expect(settingsApp.renderContent).not.toHaveBeenCalled();
  shell.destroy();
});

it("restores the legacy Articles settings link in Blog after host hydration", async () => {
  history.replaceState(null, "", "/?app=core.settings#/settings/articles");
  const testRegistry = registry();
  Object.defineProperty(testRegistry, "hostBacked", { value: true });
  let hydrate;
  vi.spyOn(testRegistry, "setScene").mockImplementation(() => new Promise(resolve => { hydrate = resolve; }));
  const invoke = vi.fn(async () => ({ root: "C:/fixture", framework: "astro", paths: [], changedPaths: [], pendingPush: false }));
  const fetcher = vi.fn(async url => url === "/health" ? new Response("{}") : new Response(JSON.stringify({
    blog: { host: new URL(url).searchParams.get("siteRoot") || "library.invalid", username: "author", remoteDir: "/blog", passwordSet: true },
    wechat: { appId: "", siteUrl: "", author: "", openComment: false },
  })));
  vi.stubGlobal("fetch", fetcher);
  const settingsApp = setupSettingsPanel();
  const blog = setupLazyBuiltinContent({
    commandId: "blog.open",
    load: () => import("../../../frontend/src/features/blog/index.tsx"),
    setup: ({ setupBlogApp }) => setupBlogApp(invoke, () => "writing"),
  });
  const shell = setupPluginShell({
    registry: testRegistry, settingsApp,
    builtinApps: { "com.zicode.blog": blog },
  });
  try {
    hydrate();
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("com.zicode.blog"));
    expect(location.hash).toBe("#/blog/publishing/library");
    expect(new URL(location.href).searchParams.get("app")).toBe("com.zicode.blog");
    const host = () => document.querySelector(".blog-publishing input[value='library.invalid']");
    await vi.waitFor(() => expect(host()).toBeTruthy(), { timeout: 5000 });
    const profile = document.querySelector(".blog-publishing select");
    profile.value = "site";
    profile.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".blog-publishing input[value='C:/fixture']")).toBeTruthy());
    expect(location.hash).toBe("");
    settingsApp.openSettings("articles");
    await vi.waitFor(() => expect(host()).toBeTruthy());
    const requests = fetcher.mock.calls.filter(([url]) => url !== "/health");
    expect(requests.every(([url, init]) => !init?.method && new URL(url).pathname === "/v2/articles/config")).toBe(true);
    expect(requests.map(([url]) => new URL(url).searchParams.get("siteRoot"))).toContain("C:/fixture");
    expect(invoke.mock.calls.every(([request]) => request.action === "list")).toBe(true);
    expect(invoke).toHaveBeenCalled();
  } finally {
    shell.destroy();
    blog.destroy();
    vi.unstubAllGlobals();
  }
});

it.each(["#/settings", "#/settings/configuration", "#/settings/unknown"]) (
  "keeps restored settings after deferred Host hydration: %s", async (hash) => {
    history.replaceState(null, "", `/app/workspaces/workspace-a/sessions/session-a?app=com.zicode.notes${hash}`);
    const testRegistry = registry();
    Object.defineProperty(testRegistry, "hostBacked", { value: true });
    let finish;
    vi.spyOn(testRegistry, "setScene").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const settingsApp = {
      setOpenHandler: handler => handler("configuration"),
      renderNavigation: container => { container.textContent = "Restored settings"; },
      renderContent: container => { container.textContent = "Settings content"; },
      deactivate: vi.fn(),
    };
    const shell = setupPluginShell({ registry: testRegistry, settingsApp });
    await vi.waitFor(() => expect(shell.getActivePluginId()).toBe("core.settings"));
    finish();
    await Promise.resolve();
    await Promise.resolve();
    await vi.waitFor(() => expect(history.state.zicodePluginId).toBe("core.settings"));
    expect(shell.getActivePluginId()).toBe("core.settings");
    expect(settingsApp.deactivate).not.toHaveBeenCalled();
    expect(location.hash).toBe(hash);
    expect(document.querySelector(".plugin-main-view").textContent).toContain("Settings content");
    shell.destroy();
  },
);

it("hides an absent external sidebar and restores declared or builtin navigation", async () => {
  const plugins = [
    { id: "fixture.main-only", sidebar: false },
    { id: "fixture.with-sidebar", sidebar: true },
  ].map(({ id, sidebar }) => ({ id, name: id, version: "0.1.0", origin: "developer", enabled: true,
    contributes: { activities: [{ id: `${id}.activity`, title: id }], views: [
      { id: `${id}.main`, location: "main", entry: "views/main.html" },
      ...(sidebar ? [{ id: `${id}.sidebar`, location: "sidebar", entry: "views/sidebar.html" }] : []),
    ] } }));
  plugins.push({ id: "com.zicode.visual-assets", name: "Visual assets", enabled: true, core: true, origin: "builtIn", contributes: { activities: [{ id: "visual-assets", title: "Visual assets" }], views: [] } });
  plugins.push({ id: "com.zicode.mail", name: "Mail", enabled: true, core: true, origin: "builtIn", contributes: { activities: [{ id: "mail", title: "Mail" }], views: [{ id: "mail.dashboard", activity: "mail", location: "main", title: "Mail" }] } });
  const testRegistry = new BuiltinPluginRegistry({ storage: { getItem: () => null, setItem: () => {} },
    hostGateway: { list: vi.fn(async () => ({ diagnostics: [], plugins })) } });
  const pluginViewHost = { renderNavigation: vi.fn(), renderContent: vi.fn(), destroy: vi.fn() };
  const mailApp = { renderNavigation: vi.fn(), renderContent: vi.fn() };
  const shell = setupPluginShell({ registry: testRegistry, pluginViewHost,
    builtinApps: { "com.zicode.mail": mailApp },
    notesApp: { renderNavigation: vi.fn(), renderContent: vi.fn() } });
  const sidebar = document.getElementById("sidebar");
  try {
    await vi.waitFor(() => expect(testRegistry.get("fixture.main-only")?.enabled).toBe(true));
    await shell.activate("fixture.main-only");
    expect(sidebar.hidden).toBe(true);
    expect(pluginViewHost.renderContent).toHaveBeenCalled();
    await shell.activate("fixture.with-sidebar");
    expect(sidebar.hidden).toBe(false);
    await shell.activate("fixture.main-only");
    expect(sidebar.hidden).toBe(true);
    await shell.activate("com.zicode.visual-assets");
    expect(sidebar.hidden).toBe(true);
    await shell.activate("com.zicode.mail");
    expect(sidebar.hidden).toBe(false);
    expect(mailApp.renderNavigation).toHaveBeenCalledWith(sidebar.querySelector(".plugin-sidebar-surface"));
    const onRequest = vi.fn();
    document.addEventListener("zicode:function-area-request", onRequest, { once: true });
    document.querySelector('[data-plugin-id="com.zicode.mail"]').click();
    await vi.waitFor(() => expect(onRequest.mock.calls[0]?.[0].detail).toEqual({ open: false }));
    await shell.activate("com.zicode.notes");
    expect(sidebar.hidden).toBe(false);
    await shell.activate("fixture.main-only");
    await shell.activate("core.chat");
    expect(sidebar.hidden).toBe(false);
    await shell.activate("fixture.main-only");
  } finally { shell.destroy(); }
  expect(sidebar.hidden).toBe(false);
});
