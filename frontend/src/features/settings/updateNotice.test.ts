import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { createNotificationCenter } from "../notificationCenter";
import { type AppUpdaterHandle, setupAppUpdater, setupSettingsPanel } from "./index";
import { useAppUpdaterStore } from "./updaterStore";

let updater: AppUpdaterHandle;
const state = useAppUpdaterStore.getState;
const cards = () => Array.from(document.querySelectorAll(".native-notification"), (el) => el.textContent);
function button(selector: string, root: ParentNode = document) {
  const el = root.querySelector(selector);
  if (!(el instanceof HTMLButtonElement)) throw Error(`Missing button: ${selector}`);
  return el;
}

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  document.body.innerHTML = '<button id="sidebar-update-btn">Review</button>';
  vi.stubGlobal("fetch", vi.fn(async () => ({ json: async () => ({ piVersion: "1.12.0" }) })));
});

afterEach(() => {
  updater?.dispose();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function start() {
  const downloadAndInstall = vi.fn();
  const check = vi.fn(async () => ({ version: "1.0.0", downloadAndInstall }));
  vi.stubGlobal("__TAURI__", { updater: { check } });
  const settingsPanel = setupSettingsPanel();
  const center = createNotificationCenter({ duration: 0 });
  const notify = vi.fn(center.notify);
  updater = setupAppUpdater({ enabled: true, settingsPanel, notify });
  await vi.waitFor(() => expect(state().canInstall).toBe(true));
  return { settingsPanel, center, notify, downloadAndInstall, check };
}

it("clears just the version card on direct navigation, even with an unrelated alert", async () => {
  const { settingsPanel, center, notify, downloadAndInstall } = await start();
  center.notify({ type: "error", title: "Backup failed" });
  expect(cards()).toHaveLength(2);
  settingsPanel.openSettings("updates");
  expect(cards()).toEqual([expect.stringContaining("Backup failed")]);
  expect(state().canInstall).toBe(true);
  settingsPanel.closeSettings();
  await updater.checkNow();
  expect(notify).toHaveBeenCalledTimes(1);
  state().showAvailable({ version: "1.0.1" });
  expect(cards()[1]).toContain("1.0.1");
  expect(downloadAndInstall).not.toHaveBeenCalled();
});

it("handles hash restoration and a result arriving while reading, without replaying it on exit", async () => {
  history.replaceState(null, "", "/#/settings/updates");
  const { settingsPanel, notify } = await start();
  expect(settingsPanel.getActiveTab()).toBe("updates");
  expect(notify).not.toHaveBeenCalled();
  state().showAvailable({ version: "1.0.1" });
  settingsPanel.openSettings("general");
  state().showIdle();
  state().showAvailable({ version: "1.0.1" });
  expect(notify).not.toHaveBeenCalled();
  state().showAvailable({ version: "1.0.2" });
  expect(notify).toHaveBeenCalledTimes(1);
});

it("tracks embedded navigation and stops suppressing updates when the workspace switches away", async () => {
  const { settingsPanel, notify } = await start();
  const root = document.createElement("div");
  document.body.append(root);
  settingsPanel.setOpenHandler(() => {});
  settingsPanel.renderNavigation(root);
  try {
    const tab = await vi.waitFor(() => button("[data-settings-tab=updates]", root));
    tab.click();
    expect(cards()).toEqual([]);
    state().showAvailable({ version: "1.0.1" });
    expect(notify).toHaveBeenCalledTimes(1);
  } finally {
    settingsPanel.deactivate();
  }
  state().showAvailable({ version: "1.0.2" });
  expect(cards()[0]).toContain("1.0.2");
});

it.each(["#sidebar-update-btn", ".native-notification-action"])("opens %s without installing", async (selector) => {
  const { settingsPanel, downloadAndInstall } = await start();
  button(selector).click();
  expect(settingsPanel.getActiveTab()).toBe("updates");
  expect(cards()).toEqual([]);
  expect(downloadAndInstall).not.toHaveBeenCalled();
});

it("replaces a stale offer and clears it on failure or manual mode", async () => {
  const { check } = await start();
  state().showAvailable({ version: "1.0.1" });
  expect(cards()).toEqual([expect.stringContaining("1.0.1")]);
  check.mockRejectedValueOnce(new Error("offline"));
  await updater.checkNow({ silent: true });
  expect(cards()).toEqual([]);
  expect(state().status).toContain("unavailable");
  state().showAvailable({ version: "1.0.2" });
  await state().setMode("manual");
  expect(cards()).toEqual([]);
  state().showAvailable({ version: "1.0.3" });
  expect(cards()).toEqual([]);
  expect(state().canInstall).toBe(true);
});

it("stops listening to the sidebar, panel and background checks when disposed", async () => {
  const { settingsPanel, center, notify, check } = await start();
  center.notify({ title: "Other task" });
  const open = vi.spyOn(settingsPanel, "openSettings");
  updater.dispose();
  expect(cards()).toEqual([expect.stringContaining("Other task")]);
  button("#sidebar-update-btn").click();
  expect(open).not.toHaveBeenCalled();
  window.dispatchEvent(new Event("picot-update-channel-changed"));
  expect(check).toHaveBeenCalledTimes(1);
  settingsPanel.openSettings("updates");
  settingsPanel.closeSettings();
  state().showAvailable({ version: "1.0.2" });
  expect(notify).toHaveBeenCalledTimes(1);
});
