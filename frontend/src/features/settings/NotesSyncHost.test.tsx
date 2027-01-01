import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import { loadNotesSyncTab, setupNotesApp } from "../notes";
import { fixture } from "../notes/notes-sync-conflicts.fixture";
import { contract } from "../notes/notes-sync-task.fixture";

const { NotesSyncTab } = await loadNotesSyncTab();
const workspaceId = "workspace-a";
const connection = { endpoint: "", username: "", vaultId: "my-local-test" };
const status = { connection, revision: null, state: "unconfigured", credentialStorage: "system", syncAvailable: false };

beforeEach(() => {
  setLocale("en");
  vi.stubGlobal("fetch", vi.fn());
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("shares both published protocol examples with the native sync service", () => {
  for (const [name, examples] of [["conflicts", fixture], ["task", contract]] as const) {
    expect(examples).toStrictEqual(JSON.parse(readFileSync(`tests/fixtures/notes-sync-${name}/contract.json`, "utf8")));
  }
});

it("requires the injected desktop service and retries a failed read without enabling credential writes", async () => {
  const invoke = vi.fn().mockRejectedValueOnce(Error("offline")).mockResolvedValue({
    ...status, credentialStorage: "disabled", state: "credentialStorageDisabled",
  });
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  const missing = render(<NotesSyncTab getWorkspaceId={() => workspaceId} />);
  await missing.findByRole("alert");
  expect(invoke).not.toHaveBeenCalled();
  missing.unmount();

  const view = render(<NotesSyncTab getWorkspaceId={() => workspaceId} invoke={invoke} />);
  await view.findByRole("alert");
  fireEvent.click(view.getByRole("button", { name: "Refresh" }));
  await view.findByText("System credentials are disabled in this isolated profile.");
  expect(view.getByLabelText("WebDAV address").matches(":disabled")).toBe(true);
  expect(invoke.mock.calls).toEqual(Array(2).fill(["notes_sync_settings", { request: { kind: "status", workspaceId } }]));
  expect(fetch).not.toHaveBeenCalled();
});

it("retains the same live form when a host switch is refused and the desktop moves the application root", async () => {
  const target = { workspaceId, sceneId: "programming" };
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const invoke = vi.fn(async (command: string, args?: Record<string, unknown>) => {
    if (command === "notes_sync_settings" && (args?.request as { kind: string }).kind === "status") return status;
    throw Error("Unexpected host request");
  });
  const gateway = {
    list: async () => ({ snapshot: { notebooks: [{ id: "book-a", title: "Local" }], notes: [], tags: [] } }),
    knowledge: async () => ({ snapshot: { links: [] } }),
  } as unknown as Parameters<typeof setupNotesApp>[0]["gateway"];
  const host = setupNotesApp({ gateway, getTarget: () => target, invoke });
  if (!host) throw Error("Published Notes entry did not mount");
  const first = document.createElement("div");
  const second = document.createElement("div");
  document.body.append(first, second);
  try {
    await act(async () => {
      host.renderContent(first);
      await host.openSyncSettings();
    });
    await screen.findByText("Cloud sync is not configured.");
    const input = screen.getByLabelText("WebDAV address");
    fireEvent.change(input, { target: { value: "https://fixture.invalid/unsaved" } });
    expect(await host.canDeactivate()).toBe(false);
    expect(confirm).toHaveBeenCalledOnce();
    await act(async () => host.renderContent(second));
    expect(first.childElementCount).toBe(0);
    expect(screen.getByDisplayValue("https://fixture.invalid/unsaved")).toBe(input);
    expect(await host.canDeactivate()).toBe(false);
    confirm.mockReturnValue(true);
    expect(await host.canDeactivate()).toBe(true);
    expect(invoke.mock.calls).toEqual([["notes_sync_settings", { request: { kind: "status", workspaceId } }]]);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await act(async () => host.destroy());
    first.remove();
    second.remove();
  }
});
