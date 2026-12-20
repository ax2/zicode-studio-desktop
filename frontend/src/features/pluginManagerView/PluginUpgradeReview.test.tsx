import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { PluginManagerViewApp } from "./PluginManagerViewApp";

beforeEach(() => setLocale("en"));
afterEach(cleanup);

const pluginId = "com.example.sample";
const installed = {
  id: pluginId, name: "Sample", version: "1.0.0", description: "Example", enabled: true,
  permissionDetails: { required: [{ name: "storage.plugin" }], optional: [{ name: "resource.read" }] },
  capabilities: [{ id: "check", title: "Check" }, { id: "old", title: "Old" }],
  viewOperations: [{ id: "check", title: "View" }],
};
const candidate = {
  pluginId, name: "Sample", version: "2.0.0", publisher: "Example",
  permissions: ["resource.read", "resource.result.save", "pi.tools.register"],
  permissionDetails: { required: [{ name: "resource.read" }, { name: "resource.result.save" }],
    optional: [{ name: "pi.tools.register" }] },
  capabilityCount: 2, capabilities: [{ id: "check", title: "Inspect" }, { id: "new", title: "Old" }],
  viewOperations: [{ id: "check", title: "View" }],
};
const button = (name: string) => screen.getByRole("button", { name });

it.each(["local", "signed"])("reviews %s upgrades by scoped identity even with an active catalog filter", async kind => {
  const install = vi.fn();
  const registry = { list: () => [installed], setEnabled: vi.fn(), setPermission: vi.fn() };
  const item = { toolId: "old", accessId: "old", capabilityId: "old", pluginId, quick: true, enabled: true,
    title: "Old", applicationName: "Sample", publisher: "Example", version: "1.0.0", runtime: "wasi" };
  let resolve!: () => void;
  const pending = new Promise<void>(done => { resolve = done; });
  const favorites = vi.fn(async () => {
    await pending;
    return [item, { ...item, capabilityId: "check", quick: false },
      { ...item, pluginId: "com.example.other", capabilityId: "check" }];
  });
  render(<PluginManagerViewApp registry={registry} initialFilter="disabled"
    installedTools={{ favorites, list: vi.fn(), open: vi.fn(), openDirectory: vi.fn() }}
    selectDeveloperPlugin={async () => ({ ...candidate, sourcePath: "sample", contentSha256: "a".repeat(64) })}
    selectSignedPlugin={async () => ({ ...candidate, packagePath: "sample", manifestSha256: "b".repeat(64),
      trusted: true, publisherKeyId: "key" })}
    installDeveloperPlugin={install} installSignedPlugin={install} />);
  const launcher = button(kind === "local" ? "Install local plugin" : "Install signed package");
  launcher.focus();
  fireEvent.click(launcher);
  const review = within(await screen.findByRole("region", { name: "Upgrade review" }));
  const confirm = button(kind === "local" ? "Install reviewed plugin" : "Install reviewed signed package");
  expect(confirm.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(confirm);
  expect(install).not.toHaveBeenCalled();
  resolve();
  expect(await review.findByText("Favorites: 2 · Quick tools: 1")).toBeTruthy();
  expect(confirm.getAttribute("aria-disabled")).toBeNull();
  expect(review.getByText(/1\.0\.0 → 2\.0\.0/)).toBeTruthy();
  expect(review.getByText("New required permission").parentElement?.textContent).toContain("resource.result.save");
  expect(review.getByText("Now required").parentElement?.textContent).toContain("resource.read");
  expect(review.getByText("New optional permission").parentElement?.textContent).toContain("pi.tools.register");
  expect(review.getByText("Permission removed").parentElement?.textContent).toContain("storage.plugin");
  expect(review.getByText("Removed").parentElement?.textContent).toContain("Quick tools");
  expect(review.getByText("Added").parentElement?.textContent).not.toContain("Favorites");
  expect(review.getByText("Renamed").parentElement?.textContent).toContain("Check → Inspect");
  expect(review.queryByText("Retained")).toBeNull();
  const cancel = button("Cancel");
  cancel.focus();
  fireEvent.click(cancel);
  expect(document.activeElement).toBe(launcher);
  expect(screen.queryByRole("region", { name: "Upgrade review" })).toBeNull();
  expect(install).not.toHaveBeenCalled();
  expect(registry.setPermission).not.toHaveBeenCalled();
  expect(registry.setEnabled).not.toHaveBeenCalled();
});
