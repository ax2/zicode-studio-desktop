import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { getLocale, setLocale } from "../../i18n.js";
import { setupBrowserApp } from "./browser-app.js";

const prototype = HTMLDialogElement.prototype;
const original = Object.getOwnPropertyDescriptors(prototype);
const locale = getLocale();
const source = "file-backup-profile-a", target = "file-backup-profile-b";
const profiles = { defaultProfileId: source, currentProfileId: source, profiles: [{ id: target, name: "Config B" }] };
const v2Review = {
  reviewId: "host-review",
  preview: {
    profileId: target,
    current: { userAgent: null, searchEngine: null, verticalTabs: null },
    replacement: { userAgent: "Fixture/A", searchEngine: "google", verticalTabs: false },
    inherited: { searchEngine: "baidu", verticalTabs: true },
  },
};
let app;

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  Object.defineProperty(prototype, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(prototype, "close", { configurable: true, value() { this.open = false; this.dispatchEvent(new Event("close")); } });
});

afterEach(async () => {
  await app?.canDeactivate();
  app = null;
  document.body.replaceChildren();
  for (const name of ["showModal", "close"]) {
    if (original[name]) Object.defineProperty(prototype, name, original[name]);
    else delete prototype[name];
  }
  vi.unstubAllGlobals();
  setLocale(locale);
});

async function mount(handler, privateWindow = false) {
  const requests = [];
  const invoke = async (name, args) => {
    if (name === "browser_get_state") return {
      profileId: source, private: privateWindow, searchEngine: "baidu", verticalTabs: true,
      session: { revision: 0, activeTab: null, tabs: [] },
    };
    if (name === "browser_control") {
      if (args.request.kind === "status") return { surfaceRevision: 0, tabs: [] };
      if (args.request.kind === "profileSettings") {
        requests.push(args.request.request);
        if (args.request.request.kind === "profiles") return profiles;
        return handler(args.request.request);
      }
    }
    return {};
  };
  app = setupBrowserApp({ invoke });
  const root = document.createElement("main");
  document.body.append(root);
  app.renderContent(root);
  const menu = root.querySelector(".browser-options");
  const button = root.querySelector('button[data-i18n-text="Browser profile backup"]');
  await waitFor(() => expect(root.querySelector(".browser-search-engine").disabled).toBe(false));
  menu.open = true;
  fireEvent.click(button);
  if (privateWindow) {
    await app.canDeactivate();
    expect(requests).toEqual([]);
    return;
  }
  const dialog = await waitFor(() => {
    const open = document.querySelector(".browser-profile-backup[open]");
    expect(open).not.toBeNull();
    return open;
  });
  return { dialog, requests, menu, screen: within(dialog) };
}

it("exports A, previews the actual inherited settings on B and restores only on an explicit confirmation", async () => {
  const view = await mount(async ({ kind }) => {
    if (kind === "export") return { name: "public-profile-backup.json" };
    if (kind === "preview") return v2Review;
    if (kind === "apply") return { changed: true, profileId: target };
    return null;
  });
  const { screen, requests } = view;
  const choose = screen.getByRole("button", { name: "Choose backup file…" });
  const restore = screen.getByRole("button", { name: "Restore settings" });
  expect(choose.disabled).toBe(true);
  expect(restore.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Export current profile…" }));
  await screen.findByText("Profile backup saved · public-profile-backup.json");
  fireEvent.change(screen.getByRole("combobox", { name: "Restore target profile" }), { target: { value: target } });
  fireEvent.click(choose);
  await screen.findByRole("table", { name: "Profile settings preview" });
  expect(screen.getByRole("row", { name: /Search engine/ }).textContent).toBe("Search engineBaidu (Inherited default)Google");
  expect(screen.getByRole("row", { name: /Tab layout/ }).textContent).toBe("Tab layoutVertical tabs (Inherited default)Horizontal tabs");
  expect(requests).toEqual([{ kind: "profiles" }, { kind: "export", profileId: source }, { kind: "preview", profileId: target }]);
  fireEvent.click(restore);
  await screen.findByText("Profile settings restored");
  expect(requests[3]).toEqual({ kind: "apply", profileId: target, reviewId: "host-review", confirmed: true });
  expect(restore.disabled).toBe(true);
});

it("keeps picker cancellation, changing the target, and closing a legacy review free of writes", async () => {
  let choices = 0;
  const view = await mount(async ({ kind }) => {
    if (kind === "preview") return ++choices === 1 ? null : {
      reviewId: `legacy-review-${choices}`,
      preview: { profileId: target, current: { userAgent: null }, replacement: { userAgent: "Legacy/A" } },
    };
    return null;
  });
  const { screen, requests, menu } = view;
  const selector = screen.getByRole("combobox", { name: "Restore target profile" });
  const choose = screen.getByRole("button", { name: "Choose backup file…" });
  const restore = screen.getByRole("button", { name: "Restore settings" });
  fireEvent.change(selector, { target: { value: target } });
  fireEvent.click(choose);
  await waitFor(() => expect(choose.disabled).toBe(false));
  expect(restore.disabled).toBe(true);
  fireEvent.click(choose);
  await screen.findByText("Legacy/A");
  expect(screen.queryByRole("row", { name: /Search engine/ })).toBeNull();
  fireEvent.change(selector, { target: { value: source } });
  await waitFor(() => expect(requests).toContainEqual({ kind: "cancel", reviewId: "legacy-review-2" }));
  expect(restore.disabled).toBe(true);
  fireEvent.change(selector, { target: { value: target } });
  fireEvent.click(choose);
  await screen.findByText("Legacy/A");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  await waitFor(() => expect(document.activeElement).toBe(menu.querySelector("summary")));
  expect(requests).toContainEqual({ kind: "cancel", reviewId: "legacy-review-3" });
  expect(requests.some(({ kind }) => kind === "apply")).toBe(false);
});

it("does not request profile backups from a private window", async () => {
  await mount(() => { throw new Error("Private window reached the picker"); }, true);
});

it("shows the localized inherited settings and feedback for an unreadable backup", async () => {
  setLocale("zh-CN");
  let attempts = 0;
  const { screen, requests } = await mount(async ({ kind }) => {
    if (kind === "preview" && ++attempts === 1) throw new Error("Invalid browser profile settings backup");
    if (kind === "preview") return v2Review;
    return null;
  });
  const choose = screen.getByRole("button", { name: "选择备份文件…" });
  fireEvent.change(screen.getByRole("combobox", { name: "恢复目标配置" }), { target: { value: target } });
  fireEvent.click(choose);
  await screen.findByText("浏览器配置备份文件损坏");
  fireEvent.click(choose);
  await screen.findByText("百度 (继承默认值)");
  expect(screen.getByText("垂直标签栏 (继承默认值)")).not.toBeNull();
  expect(requests.some(({ kind }) => kind === "apply")).toBe(false);
});
