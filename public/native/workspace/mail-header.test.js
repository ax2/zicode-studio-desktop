import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { setupCompactHeader } from "./compact-header.js";
import { setupWindowChrome } from "./window-chrome.js";
import { setLocale } from "../../i18n.js";
import { setupMailApp } from "../../../frontend/src/features/mail/index.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  delete document.body.dataset.activePlugin;
  document.body.replaceChildren();
});

it.each([1280, 420])("owns one shared header at %ipx and opens settings, accounts and mail without stealing window controls", async width => {
  setLocale("zh-CN");
  vi.stubGlobal("innerWidth", width);
  document.body.dataset.activePlugin = "com.zicode.mail";
  document.body.innerHTML = `<div class="app-layout">
    <button type="button" id="global-settings">全局设置</button>
    <header class="session-header"><div id="page-header-actions" hidden></div></header>
    <aside class="sidebar"></aside><main></main>
  </div>`;
  const shell = document.getElementById("page-header-actions");
  const sidebar = document.querySelector(".sidebar");
  const main = document.querySelector("main");
  if (!shell || !sidebar || !main) throw Error("Missing shell fixture");
  const control = vi.fn(async () => ({ maximized: false, fullscreen: false }));
  const chrome = setupWindowChrome({ doc: document, invoke: control });
  const unbind = setupCompactHeader(document);
  const local = vi.fn(async request => {
    if (request.kind === "accounts") return [{ id: "a", provider: "gmail", address: "fixture@example.test" }];
    if (request.kind === "drafts") return [];
    if (request.kind === "readPreferences") return { autoDownloadMessageBody: false, pageSize: 20, showMessageSnippet: true };
    if (request.kind === "readFolderRefresh") return { minutes: 0 };
    throw Error("Unexpected mail operation");
  });
  const mail = setupMailApp(local);
  try {
    await act(async () => { mail.renderNavigation(sidebar); mail.renderContent(main); });
    const settings = await within(shell).findByRole("button", { name: "设置" });
    expect(screen.getByRole("button", { name: "全局设置" })).not.toBe(settings);
    expect(within(main).queryByRole("button", { name: "设置" })).toBeNull();
    expect(within(main).queryByRole("button", { name: "账号管理" })).toBeNull();
    expect(within(shell).getByRole("button", { name: "新建" })).toBeTruthy();
    expect(within(shell).getByRole("button", { name: "搜索" })).toBeTruthy();
    expect(screen.getByRole("group", { name: "窗口控制" }).getElementsByTagName("button")).toHaveLength(3);
    settings.focus();
    fireEvent.mouseDown(settings, { button: 0, detail: 1 });
    expect(control).not.toHaveBeenCalledWith("desktop_window_control", { action: "drag" });
    const grip = document.querySelector("[data-window-drag]");
    if (!grip) throw Error("Missing real window drag grip");
    fireEvent.mouseDown(grip, { button: 0, detail: 1 });
    expect(control).toHaveBeenCalledWith("desktop_window_control", { action: "drag" });
    fireEvent.click(settings);
    const preferences = within(await screen.findByRole("region", { name: "邮箱设置" }));
    expect(document.activeElement).toBe(preferences.getByRole("heading", { name: "邮箱设置" }));
    const manage = preferences.getByRole("button", { name: "账号管理" });
    fireEvent.click(manage);
    const accounts = within(preferences.getByRole("region", { name: "邮箱账号管理" }));
    expect(accounts.getByText("fixture@example.test")).toBeTruthy();
    fireEvent.click(preferences.getByRole("button", { name: "返回邮箱" }));
    expect(document.activeElement).toBe(settings);
    await act(async () => {
      document.body.dataset.activePlugin = "com.zicode.notes";
      mail.deactivate();
    });
    await waitFor(() => expect(shell.hidden).toBe(true));
    expect(shell.childElementCount).toBe(0);
    expect(screen.getByRole("button", { name: "全局设置" })).toBeTruthy();
  } finally {
    await act(async () => { mail.destroy(); });
    unbind();
    chrome?.dispose();
  }
});
