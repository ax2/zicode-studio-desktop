import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { showStartupBackup } from "./browser-startup-backup.js";
import { getLocale, setLocale } from "../../i18n.js";
import { setupBrowserApp } from "./browser-app.js";

const proto = HTMLDialogElement.prototype;
const originals = Object.getOwnPropertyDescriptors(proto);
const locale = getLocale();
let app;
beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("ResizeObserver", class { observe() {} });
  Object.defineProperty(proto, "showModal", { configurable: true, value() { this.open = true; } });
  Object.defineProperty(proto, "close", { configurable: true, value() { this.open = false; this.dispatchEvent(new Event("close")); } });
});
afterEach(async () => {
  await app?.canDeactivate(); app = null;
  document.body.replaceChildren();
  setLocale(locale);
  vi.unstubAllGlobals();
  for (const name of ["showModal", "close"]) {
    if (originals[name]) Object.defineProperty(proto, name, originals[name]); else delete proto[name];
  }
});

it.each([false, true])("exposes the separate menu action with private=%s", async (privateWindow) => {
  const calls = [];
  const invoke = async (name, args) => {
    if (name === "browser_get_state") return { startupMode: "browser", private: privateWindow,
      session: { revision: 0, activeTab: null, tabs: [] } };
    if (name === "browser_control") {
      if (args.request.kind === "status") return { surfaceRevision: 0, tabs: [] };
      if (args.request.kind === "startupSettings") calls.push(args.request.request);
    }
    return {};
  };
  app = setupBrowserApp({ invoke });
  const root = document.createElement("main"); document.body.append(root); app.renderContent(root);
  await waitFor(() => expect(root.querySelector(".browser-search-engine").disabled).toBe(false));
  const menu = root.querySelector(".browser-options"); menu.open = true;
  fireEvent.click(root.querySelector('button[data-i18n-text="Startup settings backup"]'));
  if (privateWindow) {
    await app.canDeactivate();
    expect(document.querySelector('dialog[aria-label="Startup settings backup"]')).toBeNull();
    expect(calls).toEqual([]);
  } else {
    await waitFor(() => expect(document.querySelector('dialog[aria-label="Startup settings backup"]')).not.toBeNull());
    expect(calls).toEqual([]);
  }
});

it("previews both modes and restores only after explicit confirmation", async () => {
  const request = vi.fn(async ({ kind }) => kind === "preview" ?
    { reviewId: "owned-review", preview: { current: "browser", replacement: "workspace" } } :
    kind === "apply" ? { changed: true } : null);
  const restored = vi.fn();
  const dialog = showStartupBackup({ request, onRestore: restored, onClose() {} });
  const view = within(dialog);
  expect(view.getByRole("button", { name: "Restore settings" }).disabled).toBe(true);
  fireEvent.click(view.getByRole("button", { name: "Choose backup file…" }));
  await view.findByText("Current value: Start with browser");
  expect(view.getByText("After restore: Start with workspace")).toBeTruthy();
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "apply" }));
  fireEvent.click(view.getByRole("button", { name: "Restore settings" }));
  await waitFor(() => expect(restored).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith({ kind: "apply", reviewId: "owned-review", confirmed: true });
});

it("cancels a review when closed and never applies it", async () => {
  const request = vi.fn(async ({ kind }) => kind === "preview" ?
    { reviewId: "owned-review", preview: { current: "browser", replacement: "workspace" } } : null);
  const dialog = showStartupBackup({ request, onRestore() {}, onClose() {} });
  const view = within(dialog);
  fireEvent.click(view.getByRole("button", { name: "Choose backup file…" }));
  await view.findByText("After restore: Start with workspace");
  fireEvent.click(view.getByRole("button", { name: "Close" }));
  expect(request).toHaveBeenCalledWith({ kind: "cancel", reviewId: "owned-review" });
  expect(request).not.toHaveBeenCalledWith(expect.objectContaining({ kind: "apply" }));
});

it("reports a successful restore even if refreshing the menu fails", async () => {
  const request = vi.fn(async ({ kind }) => kind === "preview" ?
    { reviewId: "owned-review", preview: { current: "browser", replacement: "workspace" } } :
    kind === "apply" ? { changed: true } : null);
  const dialog = showStartupBackup({ request, onRestore: async () => { throw Error("disconnected"); }, onClose() {} });
  const view = within(dialog);
  fireEvent.click(view.getByRole("button", { name: "Choose backup file…" }));
  await view.findByText("After restore: Start with workspace");
  fireEvent.click(view.getByRole("button", { name: "Restore settings" }));
  await view.findByText("Startup setting confirmed. Reopen the menu to refresh.");
  expect(view.getByRole("alert").textContent).toBe("");
});

it("refreshes the menu after an already-matching restore", async () => {
  const request = vi.fn(async ({ kind }) => kind === "preview" ?
    { reviewId: "owned-review", preview: { current: "workspace", replacement: "workspace" } } :
    kind === "apply" ? { changed: false } : null);
  const refreshed = vi.fn();
  const dialog = showStartupBackup({ request, onRestore: refreshed, onClose() {} });
  const view = within(dialog);
  fireEvent.click(view.getByRole("button", { name: "Choose backup file…" }));
  await view.findByText("After restore: Start with workspace");
  fireEvent.click(view.getByRole("button", { name: "Restore settings" }));
  await view.findByText("Startup setting already matches");
  expect(refreshed).toHaveBeenCalledOnce();
});
