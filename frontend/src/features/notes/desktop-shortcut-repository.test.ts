import { expect, it, vi } from "vitest";
import { createDesktopShortcutRepository } from "./desktop-shortcut-repository";
import { emptyShortcuts, type NoteShortcuts } from "./shortcut-repository";

const scope = JSON.stringify(["programming", "workspace"]);
const note = { id: "example", notebookId: "notebook" };
const stored: NoteShortcuts = { version: 1, recent: [], pinned: [note] };
const reply = (shortcuts: NoteShortcuts, legacyAccepted = false) => ({ shortcuts, legacyAccepted });

it("retries legacy transfer when the host fails, keeps the source, and sends normal edits", async () => {
  const read = vi.fn().mockResolvedValue(stored);
  const legacyChange = vi.fn();
  const request = vi.fn()
    .mockRejectedValueOnce(new Error("temporary storage failure"))
    .mockResolvedValueOnce(reply(stored, true))
    .mockResolvedValueOnce(reply(emptyShortcuts()));
  const repository = createDesktopShortcutRepository(request, { read, change: legacyChange });
  await expect(repository.read(scope)).rejects.toThrow("temporary storage failure");
  await expect(repository.read(scope)).resolves.toEqual(stored);
  const clear = { kind: "clear", list: "pinned" } as const;
  expect(await repository.change(scope, clear)).toEqual(emptyShortcuts());
  expect(request.mock.calls).toEqual([
    ["programming", "workspace", { kind: "read" }, stored],
    ["programming", "workspace", { kind: "read" }, stored],
    ["programming", "workspace", clear, undefined],
  ]);
  expect(legacyChange).not.toHaveBeenCalled();
});

it("keeps native references available when no legacy source can currently be read", async () => {
  const read = vi.fn().mockRejectedValueOnce(new Error("local database unavailable")).mockResolvedValue(stored);
  const request = vi.fn().mockResolvedValue(reply(stored));
  const repository = createDesktopShortcutRepository(request, { read, change: vi.fn() });
  await expect(repository.read(scope)).resolves.toEqual(stored);
  await expect(repository.read(scope)).resolves.toEqual(stored);
  expect(request.mock.calls).toEqual([
    ["programming", "workspace", { kind: "read" }, undefined],
    ["programming", "workspace", { kind: "read" }, stored],
  ]);
  await expect(repository.read(JSON.stringify(["programming", ""]))).rejects.toThrow("Invalid note shortcut scope");
});

it("reads native shortcuts without sending an empty legacy source", async () => {
  const request = vi.fn().mockResolvedValue(reply(stored));
  const legacy = { read: vi.fn().mockResolvedValue(emptyShortcuts()), change: vi.fn() };
  const repository = createDesktopShortcutRepository(request, legacy);
  await expect(repository.read(scope)).resolves.toEqual(stored);
  expect(request).toHaveBeenCalledWith("programming", "workspace", { kind: "read" }, undefined);
});

it("shows the native list while a populated legacy source awaits migration permission", async () => {
  const legacy = { read: vi.fn().mockResolvedValue(stored), change: vi.fn() };
  const request = vi.fn().mockResolvedValueOnce(reply(emptyShortcuts())).mockResolvedValueOnce(reply(stored, true));
  const repository = createDesktopShortcutRepository(request, legacy);
  await expect(repository.read(scope)).resolves.toEqual(emptyShortcuts());
  await expect(repository.read(scope)).resolves.toEqual(stored);
  expect(request.mock.calls).toEqual([
    ["programming", "workspace", { kind: "read" }, stored],
    ["programming", "workspace", { kind: "read" }, stored],
  ]);
  expect(legacy.change).not.toHaveBeenCalled();
});
