import { expect, it, vi } from "vitest";
import { setLocale } from "../../shared/i18n";
import type { Note } from "./notesLogic";
import { createNotesStore, type NotesGatewayLike } from "./notesStore";
import { emptyShortcuts } from "./shortcut-repository";
import { createTrayPinnedNotes } from "./tray-pinned-notes";

const scope = { workspaceId: "local-workspace", sceneId: "programming" };
const notes: Note[] = Array.from({ length: 7 }, (_, index) => ({
  notebookId: `book-${index}`,
  id: index < 2 ? "same-id" : `note-${index}`,
  title: index < 2 ? "Same title" : index === 2 ? "\u0000Control\u0001C0\u0085C1\u009f" : "A".repeat(170),
  content: "Synthetic private body",
  tags: [],
  createdAt: "2026-12-11T08:00:00Z",
  updatedAt: "2026-12-11T08:00:00Z",
}));
const refs = notes.map(({ notebookId, id }) => ({ notebookId, id }));
const find = (notebookId: string, id: string) => {
  const note = notes.find(note => note.notebookId === notebookId && note.id === id);
  if (!note) throw new Error(`Missing fixture note ${notebookId}/${id}`);
  return note;
};

it("reconstructs the latest five title-only tray rows after a hidden start, and removes unpinned rows", async () => {
  setLocale("en");
  let pinned = refs;
  const read = vi.fn(async () => ({ ...emptyShortcuts(), pinned }));
  const get = vi.fn(async (_scene: string, _workspace: string, notebookId: string, id: string) => ({ note: find(notebookId, id) }));
  const send = vi.fn(async (data: unknown) => data);
  const tray = createTrayPinnedNotes({ scope: () => scope, repository: { read, change: vi.fn() }, gateway: { get }, send });
  await tray.refresh();
  expect(read).toHaveBeenCalledWith(JSON.stringify([scope.sceneId, scope.workspaceId]));
  expect(get).toHaveBeenCalledTimes(5);
  expect(send.mock.lastCall?.[0]).toEqual({ ...scope, items: notes.slice(0, 5).map(note => ({
    notebookId: note.notebookId, id: note.id, title: note.id === "note-2" ? "Control C0 C1" : note.title.slice(0, 96),
  })) });
  expect(JSON.stringify(send.mock.calls)).not.toContain("Synthetic private body");
  tray.update(scope, notes);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  pinned = [refs[1]];
  await tray.refresh();
  expect(send.mock.lastCall?.[0]).toEqual({ ...scope, items: [{ ...refs[1], title: "Same title" }] });
  pinned = [];
  await tray.refresh();
  expect(send.mock.lastCall?.[0]).toEqual({ ...scope, items: [] });
});

it("discards a title response that arrives after changing scopes", async () => {
  let current = scope;
  let release!: (response: { note: Note }) => void;
  const read = vi.fn(async () => ({ ...emptyShortcuts(), pinned: [refs[0]] }));
  const get = vi.fn(() => new Promise<{ note: Note }>(resolve => { release = resolve; }));
  const send = vi.fn(async (data: unknown) => data);
  const tray = createTrayPinnedNotes({ scope: () => current, repository: { read, change: vi.fn() }, gateway: { get }, send });
  const pending = tray.refresh();
  await vi.waitFor(() => expect(get).toHaveBeenCalledOnce());
  current = { ...current, workspaceId: "another-workspace" };
  release({ note: notes[0] });
  await pending;
  expect(send).not.toHaveBeenCalled();
});

it("opens the exact pinned note by notebook, and rejects unpinned or foreign targets", async () => {
  setLocale("en");
  let pinned = refs.slice(0, 2);
  const read = vi.fn(async () => ({ ...emptyShortcuts(), pinned }));
  const get = vi.fn(async (_scene: string, _workspace: string, notebookId: string, id: string) => ({ note: find(notebookId, id) }));
  const gateway = {
    list: async () => ({
      snapshot: { notebooks: [{ id: "book-0", title: "One" }, { id: "book-1", title: "Two" }], notes: notes.slice(0, 2), tags: [] },
    }),
    get,
    knowledge: async () => ({ snapshot: { links: [] } }),
  } as unknown as NotesGatewayLike;
  const notify = vi.fn();
  const store = createNotesStore({ gateway, getTarget: () => scope, notify,
    shortcutRepository: { read, change: vi.fn(async () => ({ ...emptyShortcuts(), pinned })) } });
  const selected = { ...scope, ...refs[1] };
  try {
    await store.getState().openWidgetShortcut("pinned", selected);
    expect(store.getState().selectedNote).toMatchObject(refs[1]);
    expect(get.mock.lastCall).toEqual([scope.sceneId, scope.workspaceId, refs[1].notebookId, refs[1].id]);
    const count = get.mock.calls.length;
    await store.getState().openWidgetShortcut("pinned", { ...selected, workspaceId: "other" });
    expect(get.mock.calls).toHaveLength(count);
    pinned = [refs[0]];
    await store.getState().openWidgetShortcut("pinned", selected);
    expect(notify).toHaveBeenCalledWith("This pinned note is no longer available.");
    expect(store.getState().selectedNote).toMatchObject(refs[1]);
  } finally { store.getState().destroy(); }
});
