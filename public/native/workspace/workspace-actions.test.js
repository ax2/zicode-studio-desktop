vi.mock("./workspace-mode.js", async (actual) => ({ ...await actual(), MULTI_PROJECT_UI_ENABLED: true }));
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSessionInApp,
  openFinanceSession,
  setupNewSessionButton,
  setupWorkspaceSwitcher,
} from "./workspace-actions.js";

function installTauriInvoke(invoke) {
  globalThis.__TAURI__ = { core: { invoke } };
}

describe("workspace actions", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    localStorage.clear();
    delete globalThis.__TAURI__;
    vi.restoreAllMocks();
  });

  it("starts a new session from Command+N", async () => {
    document.body.innerHTML = '<button id="new-session-btn">New Session</button>';
    const invoke = vi.fn().mockResolvedValue(undefined);
    installTauriInvoke(invoke);
    const data = {
      workspaceInfo: vi.fn().mockResolvedValue({ info: { path: "/tmp/picot" } }),
    };

    setupNewSessionButton({ data, workspaceId: "workspace-a" });
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true }));
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled());

    expect(data.workspaceInfo).toHaveBeenCalledWith("workspace-a");
    expect(invoke).toHaveBeenCalledWith("open_new_session_in_workspace", {
      projectPath: "/tmp/picot",
      sceneId: "programming",
    });
  });

  it("uses host API to create session when Tauri is unavailable", async () => {
    document.body.innerHTML = '<button id="new-session-btn">New Session</button>';
    // No Tauri installed — LAN/remote client
    delete globalThis.__TAURI__;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          workspaceId: "workspace-a",
          sessionId: "temporary-abc123",
          instanceId: "instance-xyz",
        }),
    });
    globalThis.fetch = fetchMock;

    const originalLocation = globalThis.window?.location;
    Object.defineProperty(globalThis, "location", {
      value: { href: "" },
      writable: true,
      configurable: true,
    });

    setupNewSessionButton({ data: {}, workspaceId: "workspace-a" });
    document.getElementById("new-session-btn").click();

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith("/v2/new-session", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: "workspace-a", sceneId: "programming" }),
    });
    await vi.waitFor(() =>
      expect(globalThis.location.href).toBe(
        "/app/workspaces/workspace-a/sessions/temporary-abc123",
      ),
    );

    if (originalLocation !== undefined) {
      Object.defineProperty(globalThis, "location", {
        value: originalLocation,
        writable: true,
        configurable: true,
      });
    }
    delete globalThis.fetch;
  });

  it("does not hijack Command+N while typing", async () => {
    document.body.innerHTML = `
      <button id="new-session-btn">New Session</button>
      <textarea id="composer"></textarea>
    `;
    const invoke = vi.fn().mockResolvedValue(undefined);
    installTauriInvoke(invoke);
    const data = {
      workspaceInfo: vi.fn().mockResolvedValue({ info: { path: "/tmp/picot" } }),
    };

    setupNewSessionButton({ data, workspaceId: "workspace-a" });
    document
      .getElementById("composer")
      .dispatchEvent(new KeyboardEvent("keydown", { key: "n", metaKey: true, bubbles: true }));

    await Promise.resolve();
    expect(invoke).not.toHaveBeenCalled();
  });

  describe("opening the Finance Workbench", () => {
    const left = { workspaceId: "workspace-a", sessionId: "session-a", instanceId: "instance-a", sceneId: "programming" };
    const right = { workspaceId: "workspace-b", sessionId: "session-b", instanceId: "instance-b", sceneId: "programming" };
    const homeFinance = {
      id: "finance-a",
      workspaceId: left.workspaceId,
      projectPath: "C:/fixtures/workspace-a",
      isCurrentWorkspace: true,
      modifiedAtMs: 1000,
      target: { workspaceId: left.workspaceId, sessionId: "finance-a", instanceId: "finance-instance-a", sceneId: "finance" },
    };
    const otherFinance = {
      ...homeFinance,
      id: "finance-b",
      workspaceId: "",
      projectPath: "C:/fixtures/workspace-b",
      isCurrentWorkspace: false,
      modifiedAtMs: 2000,
      target: { workspaceId: right.workspaceId, sessionId: "finance-b", instanceId: "finance-instance-b", sceneId: "finance" },
    };
    const list = (...sessions) => ({ ok: true, json: async () => ({ sessions }) });

    function prepare(fetchImpl) {
      let active = left;
      const data = {
        workspaceInfo: vi.fn(async (workspaceId) => ({ info: { path: `C:/fixtures/${workspaceId}` } })),
      };
      const openSession = vi.fn();
      const onCreate = vi.fn();
      const onError = vi.fn();
      return {
        data, openSession, onCreate, onError,
        switchWorkspace: () => { active = right; },
        open: () => {
          const target = active;
          return openFinanceSession({
            data, target, isCurrent: () => active === target, fetchImpl, openSession, onCreate, onError,
          });
        },
      };
    }

    it("reopens the newest matching saved session and leaves the default scene alone", async () => {
      const another = {
        ...homeFinance,
        id: "finance-older",
        target: { ...homeFinance.target, sessionId: "finance-older" },
        modifiedAtMs: 500,
      };
      const current = {
        ...homeFinance,
        id: left.sessionId,
        target: { ...homeFinance.target, sessionId: left.sessionId },
        modifiedAtMs: 9000,
      };
      const mismatched = { ...homeFinance, id: "mismatched", target: otherFinance.target, modifiedAtMs: 3000 };
      const fetchImpl = vi.fn().mockResolvedValue(list(otherFinance, another, current, mismatched, homeFinance));
      const entry = prepare(fetchImpl);
      await entry.open();

      expect(fetchImpl).toHaveBeenCalledWith("/v2/sessions?workspaceId=workspace-a", { signal: expect.any(AbortSignal) });
      expect(entry.openSession).toHaveBeenCalledExactlyOnceWith({
        id: homeFinance.id, workspaceId: left.workspaceId, projectPath: homeFinance.projectPath,
      });
      expect(entry.data.workspaceInfo).not.toHaveBeenCalled();
      expect(entry.onCreate).not.toHaveBeenCalled();
    });

    it.each([true, false])("discards a delayed listing after switching workspaces (existing: %s)", async (hasExisting) => {
      let resolve;
      const fetchImpl = vi.fn(() => new Promise((done) => { resolve = done; }));
      const entry = prepare(fetchImpl);
      const opening = entry.open();
      entry.switchWorkspace();
      resolve(hasExisting ? list(homeFinance, otherFinance) : list(otherFinance));
      await opening;

      expect(entry.openSession).not.toHaveBeenCalled();
      expect(entry.data.workspaceInfo).not.toHaveBeenCalled();
      expect(entry.onCreate).not.toHaveBeenCalled();
    });

    it("does not create a native session when the original workspace lookup returns after a switch", async () => {
      const invoke = vi.fn();
      installTauriInvoke(invoke);
      const entry = prepare(vi.fn().mockResolvedValue(list(otherFinance)));
      let resolve;
      entry.data.workspaceInfo.mockImplementation(() => new Promise((done) => { resolve = done; }));
      const opening = entry.open();
      await vi.waitFor(() => expect(entry.data.workspaceInfo).toHaveBeenCalledExactlyOnceWith(left.workspaceId));
      entry.switchWorkspace();
      resolve({ info: { path: homeFinance.projectPath } });
      await opening;
      expect(invoke).not.toHaveBeenCalled();
      expect(entry.onCreate).not.toHaveBeenCalled();
    });

    it("creates a native Finance session in the workspace the user chose", async () => {
      const invoke = vi.fn();
      installTauriInvoke(invoke);
      const entry = prepare(vi.fn().mockResolvedValue(list(otherFinance)));
      await entry.open();

      expect(entry.data.workspaceInfo).toHaveBeenCalledExactlyOnceWith(left.workspaceId);
      expect(entry.onCreate).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledExactlyOnceWith("open_new_session_in_workspace", {
        projectPath: homeFinance.projectPath,
        sceneId: "finance",
        pluginId: "com.zicode.finance",
      });
    });

    it("keeps a successful remote creation bound to its original workspace without navigating after a switch", async () => {
      const originalUrl = window.location.href;
      let resolve;
      const fetchImpl = vi.fn()
        .mockResolvedValueOnce(list(otherFinance))
        .mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
      const entry = prepare(fetchImpl);
      const opening = entry.open();
      await vi.waitFor(() => expect(fetchImpl).toHaveBeenCalledWith("/v2/new-session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ workspaceId: left.workspaceId, sceneId: "finance" }),
      }));
      entry.switchWorkspace();
      resolve({ ok: true, json: async () => homeFinance.target });
      await opening;
      expect(window.location.href).toBe(originalUrl);
      expect(entry.onError).not.toHaveBeenCalled();
    });

    it("ignores an original native reopen error after changing workspaces", async () => {
      const entry = prepare(vi.fn().mockResolvedValue(list(homeFinance)));
      let reject;
      entry.openSession.mockImplementation(() => new Promise((_, fail) => { reject = fail; }));
      const opening = entry.open();
      await vi.waitFor(() => expect(entry.openSession).toHaveBeenCalledTimes(1));
      entry.switchWorkspace();
      reject(new Error("original session closed"));
      await opening;
      expect(entry.data.workspaceInfo).not.toHaveBeenCalled();
      expect(entry.onError).not.toHaveBeenCalled();
      expect(entry.onCreate).not.toHaveBeenCalled();
    });
  });

  it("opens a new session in a requested plugin", async () => {
    const invoke = vi.fn().mockResolvedValue(undefined);
    installTauriInvoke(invoke);
    const data = {
      workspaceInfo: vi.fn().mockResolvedValue({ info: { path: "/tmp/picot" } }),
    };

    await createSessionInApp({
      data,
      workspaceId: "workspace-a",
      sceneId: "finance",
      pluginId: "com.zicode.finance",
    });

    expect(invoke).toHaveBeenCalledWith("open_new_session_in_workspace", {
      projectPath: "/tmp/picot",
      sceneId: "finance",
      pluginId: "com.zicode.finance",
    });
  });

  it("switches the window to another workspace while keeping the active app", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    document.body.dataset.activePlugin = "com.zicode.notes";
    const invoke = vi.fn().mockImplementation((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([
          { id: "ws-1", path: "/home/user/work" },
          { id: "ws-global", path: "/home/user/.zicode" },
        ]);
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);

    setupWorkspaceSwitcher({ onError: vi.fn() });
    document.getElementById("workspace-switcher-btn").click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".workspace-switcher-item").length).toBe(3),
    );

    const items = [...document.querySelectorAll(".workspace-switcher-item")];
    expect(items[0].textContent).toContain(".zicode");
    items[1].click();

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("switch_window_workspace", {
        projectPath: "/home/user/work",
        pluginId: "com.zicode.notes",
      }),
    );
  });

  it("deletes a non-protected workspace to the recycle bin after confirmation", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    const invoke = vi.fn((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([
          { id: "ws-global", path: "/home/user/.zicode" },
          { id: "ws-1", path: "/home/user/work" },
          { id: "ws-2", path: "/home/user/other" },
        ]);
      }
      if (command === "delete_workspace") {
        return Promise.resolve("/tmp/zicode-trash/work-123");
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);
    const notify = vi.fn();
    const openPath = vi.fn();
    const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    setupWorkspaceSwitcher({ onError: vi.fn(), notify, openPath });
    document.getElementById("workspace-switcher-btn").click();

    await vi.waitFor(() =>
      expect(document.querySelectorAll(".workspace-switcher-delete").length).toBe(2),
    );
    const deletes = [...document.querySelectorAll(".workspace-switcher-delete")];
    deletes[0].click();

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("delete_workspace", {
        workspaceId: "ws-1",
      }),
    );
    expect(confirmSpy).toHaveBeenCalled();
    expect(confirmSpy.mock.calls[0][0]).toMatch(
      /kept for 30 days|保留 30 天/,
    );
    expect(confirmSpy.mock.calls[0][0]).toMatch(
      /never deleted|不会被删除/,
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/Project moved to trash|项目已移入回收站/),
        action: expect.objectContaining({
          label: expect.stringMatching(/Open trash folder|打开回收站目录/),
        }),
      }),
    );
    const notification = notify.mock.calls[0][0];
    notification.action.run();
    expect(openPath).toHaveBeenCalledWith("/tmp/zicode-trash/work-123");
    confirmSpy.mockRestore();
  });

  it("lists the recycle bin and restores a deleted workspace", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    const nowSecs = Math.floor(Date.now() / 1000);
    const invoke = vi.fn((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([{ id: "ws-global", path: "/home/user/.zicode" }]);
      }
      if (command === "list_workspace_trash") {
        return Promise.resolve([
          {
            dir: "/tmp/zicode-trash/work-123",
            name: "work-123",
            original_root: "/home/user/work",
            deleted_at: nowSecs - 86400,
          },
        ]);
      }
      if (command === "restore_workspace") {
        return Promise.resolve("ws-1");
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);
    const notify = vi.fn();
    const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    setupWorkspaceSwitcher({ onError: vi.fn(), notify });
    document.getElementById("workspace-switcher-btn").click();

    await vi.waitFor(() =>
      expect(document.querySelector(".workspace-switcher-trash-heading")).toBeTruthy(),
    );
    expect(document.querySelector(".workspace-switcher-trash-heading")?.textContent).toMatch(
      /Kept for 30 days|保留 30 天/,
    );
    expect(
      document.querySelector(".workspace-switcher-trash-expiry")?.textContent,
    ).toMatch(/Auto-purges in 29 days|29 天后自动清除/);
    const restore = document.querySelector(".workspace-switcher-restore");
    expect(restore?.getAttribute("aria-label")).toContain("work-123");
    restore.click();

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("restore_workspace", {
        trashDir: "/tmp/zicode-trash/work-123",
      }),
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/Project restored|项目已恢复/),
      }),
    );
    confirmSpy.mockRestore();
  });

  it("permanently deletes a recycle bin entry after confirmation", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    const nowSecs = Math.floor(Date.now() / 1000);
    const invoke = vi.fn((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([{ id: "ws-global", path: "/home/user/.zicode" }]);
      }
      if (command === "list_workspace_trash") {
        return Promise.resolve([
          {
            dir: "/tmp/zicode-trash/work-123",
            name: "work-123",
            original_root: "/home/user/work",
            deleted_at: nowSecs - 86400,
          },
        ]);
      }
      if (command === "delete_workspace_trash_entry") {
        return Promise.resolve(undefined);
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);
    const notify = vi.fn();
    const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    setupWorkspaceSwitcher({ onError: vi.fn(), notify });
    document.getElementById("workspace-switcher-btn").click();

    await vi.waitFor(() =>
      expect(document.querySelector(".workspace-switcher-trash-delete")).toBeTruthy(),
    );
    const deleteEntry = document.querySelector(".workspace-switcher-trash-delete");
    expect(deleteEntry?.getAttribute("aria-label")).toContain("work-123");
    deleteEntry.click();

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("delete_workspace_trash_entry", {
        trashDir: "/tmp/zicode-trash/work-123",
      }),
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/Trash entry permanently deleted|回收站条目已彻底删除/),
      }),
    );
    confirmSpy.mockRestore();
  });

  it("maps raw restore failures to friendly messages", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    const invoke = vi.fn((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([{ id: "ws-global", path: "/home/user/.zicode" }]);
      }
      if (command === "list_workspace_trash") {
        return Promise.resolve([
          {
            dir: "/tmp/zicode-trash/work-123",
            name: "work-123",
            original_root: "/home/user/work",
            deleted_at: 123,
          },
        ]);
      }
      if (command === "restore_workspace") {
        return Promise.reject(new Error("The original project folder no longer exists"));
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);
    const onError = vi.fn();
    const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    setupWorkspaceSwitcher({ onError, notify: vi.fn() });
    document.getElementById("workspace-switcher-btn").click();

    await vi.waitFor(() =>
      expect(document.querySelector(".workspace-switcher-restore")).toBeTruthy(),
    );
    document.querySelector(".workspace-switcher-restore").click();

    await vi.waitFor(() => expect(onError).toHaveBeenCalled());
    const [error] = onError.mock.calls[0];
    expect(error.message).toMatch(
      /Restore failed: the original project folder no longer exists|恢复失败：原项目文件夹已不存在/,
    );
    confirmSpy.mockRestore();
  });

  it("empties the recycle bin after confirmation", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    const invoke = vi.fn((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([{ id: "ws-global", path: "/home/user/.zicode" }]);
      }
      if (command === "list_workspace_trash") {
        return Promise.resolve([
          {
            dir: "/tmp/zicode-trash/work-123",
            name: "work-123",
            original_root: "/home/user/work",
            deleted_at: 123,
          },
          {
            dir: "/tmp/zicode-trash/work-456",
            name: "work-456",
            original_root: "/home/user/work2",
            deleted_at: 456,
          },
        ]);
      }
      if (command === "empty_workspace_trash") {
        return Promise.resolve(2);
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);
    const notify = vi.fn();
    const confirmSpy = vi.spyOn(globalThis, "confirm").mockReturnValue(true);
    setupWorkspaceSwitcher({ onError: vi.fn(), notify });
    document.getElementById("workspace-switcher-btn").click();

    await vi.waitFor(() =>
      expect(document.querySelector(".workspace-switcher-empty-trash")).toBeTruthy(),
    );
    expect(
      document.querySelector(".workspace-switcher-trash-heading")?.textContent,
    ).toMatch(/Kept for 30 days|保留 30 天/);
    document.querySelector(".workspace-switcher-empty-trash").click();

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("empty_workspace_trash"),
    );
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({
        title: expect.stringMatching(/Recycle bin emptied|回收站已清空/),
      }),
    );
    confirmSpy.mockRestore();
  });

  it("keeps the workspace name as a passive label instead of an open-folder button", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    document.body.dataset.activePlugin = "core.chat";
    const invoke = vi.fn().mockResolvedValue([
      { id: "ws-global", path: "/home/user/.zicode" },
    ]);
    installTauriInvoke(invoke);

    setupWorkspaceSwitcher({ onError: vi.fn() });

    expect(document.getElementById("workspace-bar-project")).toBeNull();
    expect(document.getElementById("workspace-bar-label")).not.toBeNull();
    expect(document.getElementById("workspace-bar-label").tagName).toBe("DIV");
  });

  it("keeps the workspace label visible on clients without Tauri invoke", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    const workspaceBar = setupWorkspaceSwitcher({
      onError: vi.fn(),
      resolveWorkspacePath: (workspaceId) =>
        workspaceId === "ws-remote" ? "/home/user/agent-inbox" : null,
    });

    // The switcher button needs Tauri; the passive label must stay visible
    // and resolve the current workspace from the caller-provided path.
    expect(document.getElementById("workspace-switcher-btn").style.display).toBe("none");
    expect(document.getElementById("workspace-bar-label").style.display).not.toBe("none");

    window.history.replaceState(
      {},
      "",
      "/app/workspaces/ws-remote/sessions/s-1",
    );
    await workspaceBar.refreshWorkspaceLabel();
    expect(document.getElementById("workspace-bar-name").textContent).toBe("agent-inbox");
    expect(document.getElementById("workspace-bar-path").textContent).toBe(
      "/home/user/agent-inbox",
    );
    expect(document.getElementById("workspace-bar-label").title).toBe(
      "/home/user/agent-inbox",
    );
  });

  it("opens the native folder picker from the switcher menu", async () => {
    document.body.innerHTML = `
      <div class="workspace-bar" id="workspace-bar">
        <div id="workspace-bar-label">
          <strong id="workspace-bar-name"></strong>
          <span id="workspace-bar-path"></span>
        </div>
        <button id="workspace-switcher-btn"></button>
        <div class="workspace-switcher-menu hidden" id="workspace-switcher-menu"></div>
      </div>
    `;
    document.body.dataset.activePlugin = "com.zicode.tasks";
    const invoke = vi.fn().mockImplementation((command) => {
      if (command === "list_workspaces") {
        return Promise.resolve([{ id: "ws-1", path: "/home/user/work" }]);
      }
      return Promise.resolve(undefined);
    });
    installTauriInvoke(invoke);

    setupWorkspaceSwitcher({ onError: vi.fn() });
    document.getElementById("workspace-switcher-btn").click();
    await vi.waitFor(() =>
      expect(document.querySelectorAll(".workspace-switcher-item").length).toBe(2),
    );

    const openFolder = document.querySelector(".workspace-switcher-open-folder");
    expect(openFolder).not.toBeNull();
    expect(openFolder.textContent).toBe("将文件夹作为工作区打开");
    openFolder.click();

    await vi.waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("open_folder_as_workspace", {
        pluginId: "com.zicode.tasks",
      }),
    );
  });
});

