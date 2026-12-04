import { expect, it, vi } from "vitest";
import { createDesktopNoteDraftRepository } from "./desktop-draft-repository";
import { draftScope, type NoteDraft } from "./draft-repository";

const scope = draftScope({ sceneId: "programming", workspaceId: "work" });
const other = draftScope({ sceneId: "programming", workspaceId: "other" });

const draft: NoteDraft = {
  id: "original-draft",
  revision: "first-revision",
  scope,
  updatedAt: "2026-12-04T02:00:00.000Z",
  note: { id: "note", notebookId: "book", title: "Stored", content: "Saved", tags: [] },
  title: "Writing",
  icon: "📝",
  content: "Unsaved 中文 edits",
  tags: ["local"],
};

function records(initial: NoteDraft[] = []) {
  const data = new Map(initial.map((item) => [item.id, structuredClone(item)]));
  return {
    data,
    list: vi.fn(async (target: string) => ({
      drafts: [...data.values()].filter((value) => value.scope === target),
      unreadable: 0,
    })),
    put: vi.fn(async (value: NoteDraft) => { data.set(value.id, structuredClone(value)); }),
    remove: vi.fn(async (id: string, rev: string) => {
      if (data.get(id)?.revision === rev) data.delete(id);
    }),
  };
}

function desktop() {
  const native = records();
  const invoke = vi.fn(async (command: string, params?: Record<string, unknown>) => {
    expect(command).toBe("note_draft_storage");
    const request = params?.request as {
      kind: string; scope: string; draft: NoteDraft; id: string; revision: string;
    };
    switch (request.kind) {
      case "list": return native.list(request.scope);
      case "put": return native.put(request.draft);
      case "remove": return native.remove(request.id, request.revision);
      case "importLegacy": {
        if (!native.data.has(request.draft.id)) await native.put(request.draft);
        return native.data.get(request.draft.id);
      }
      default: throw new Error("Unexpected draft command");
    }
  });
  return { invoke, native };
}

it("reopens drafts from the same desktop profile even when the WebView origin changes", async () => {
  const { invoke } = desktop();
  const start = createDesktopNoteDraftRepository(invoke, records());
  const reopened = createDesktopNoteDraftRepository(invoke, records());
  await start.put(draft);
  await start.put({ ...draft, id: "different-workspace", scope: other });

  expect(await reopened.list(scope)).toEqual({ drafts: [draft], unreadable: 0 });
  await reopened.remove(draft.id, "stale-revision");
  expect((await start.list(scope)).drafts).toEqual([draft]);
  await reopened.remove(draft.id, draft.revision);
  expect((await start.list(scope)).drafts).toEqual([]);
  expect((await start.list(other)).drafts).toHaveLength(1);
});

it("copies legacy drafts before attempting to remove the original revision", async () => {
  const { invoke, native } = desktop();
  const legacy = records([draft]);
  const repo = createDesktopNoteDraftRepository(invoke, legacy);
  const migrated = (await repo.list(scope)).drafts[0];
  expect(migrated).toMatchObject({ scope, revision: draft.revision, content: draft.content });
  expect(legacy.remove).toHaveBeenCalledWith(draft.id, draft.revision);
  expect(native.put.mock.invocationCallOrder[0]).toBeLessThan(legacy.remove.mock.invocationCallOrder[0]);

  const reopened = createDesktopNoteDraftRepository(invoke, records());
  expect((await reopened.list(scope)).drafts).toEqual([migrated]);
});

it("keeps a local copy available when migration fails and retries without dropping the original", async () => {
  const { invoke, native } = desktop();
  const legacy = records([draft]);
  const repo = createDesktopNoteDraftRepository(invoke, legacy);
  native.put.mockRejectedValueOnce(new Error("Disk unavailable"));
  const retryable = await repo.list(scope);
  expect(retryable).toMatchObject({ drafts: [{ content: draft.content }], unreadable: 1 });
  expect(legacy.remove).not.toHaveBeenCalled();
  expect(legacy.data.get(draft.id)).toEqual(draft);

  expect(await repo.list(scope)).toEqual({ drafts: retryable.drafts, unreadable: 0 });
  expect(legacy.data.has(draft.id)).toBe(false);
});

it("uses the existing desktop version if legacy retirement has to be retried", async () => {
  const { invoke, native } = desktop();
  const legacy = records([draft]);
  legacy.remove.mockRejectedValueOnce(new Error("Legacy transaction unavailable"));
  const repo = createDesktopNoteDraftRepository(invoke, legacy);
  const migrated = (await repo.list(scope)).drafts[0];
  const latest = { ...migrated, content: "Updated on desktop", revision: "new-desktop-revision" };
  // This write can come from a different Studio window while the original
  // WebView copy is still waiting to be retired.
  await native.put(latest);
  expect(await repo.list(scope)).toEqual({ drafts: [latest], unreadable: 0 });
  expect(legacy.data.has(draft.id)).toBe(false);
});
