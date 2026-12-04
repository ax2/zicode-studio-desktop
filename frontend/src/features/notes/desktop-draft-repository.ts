import {
  createNoteDraftRepository,
  isNoteDraft,
  type NoteDraft,
  type NoteDraftRepository,
} from "./draft-repository";

type Invoke = (command: string, params?: Record<string, unknown>) => Promise<unknown>;
type Request =
  | { kind: "list"; scope: string }
  | { kind: "put"; draft: NoteDraft }
  | { kind: "importLegacy"; draft: NoteDraft }
  | { kind: "remove"; id: string; revision: string };

const LEGACY_ID = "webview-draft-v1";

function legacySource(id: string): { id: string; revision: string } | null {
  if (!id.startsWith(`["${LEGACY_ID}",`)) return null;
  try {
    const value: unknown = JSON.parse(id);
    if (!Array.isArray(value) || value.length !== 4 || !value.every((part) => typeof part === "string")) {
      return null;
    }
    return { id: value[2], revision: value[3] };
  } catch {
    return null;
  }
}

function nativeList(result: unknown): { drafts: unknown[]; unreadable: number } {
  if (typeof result !== "object" || !result) throw new Error("Invalid desktop draft response");
  const { drafts, unreadable } = result as { drafts?: unknown; unreadable?: unknown };
  if (!Array.isArray(drafts) || typeof unreadable !== "number" || !Number.isSafeInteger(unreadable) || unreadable < 0) {
    throw new Error("Invalid desktop draft response");
  }
  return { drafts, unreadable };
}

export function createDesktopNoteDraftRepository(
  invoke: Invoke,
  legacy: NoteDraftRepository = createNoteDraftRepository(),
): NoteDraftRepository {
  const request = (value: Request) => invoke("note_draft_storage", { request: value });
  const persist = async (draft: NoteDraft) => {
    if (!isNoteDraft(draft)) throw new Error("Invalid note draft");
    await request({ kind: "put", draft });
  };
  const retireLegacy = async (source: { id: string; revision: string }) => {
    // If cleanup is temporarily unavailable, the verified native record still
    // wins on the next read and the original WebView copy remains recoverable.
    await legacy.remove(source.id, source.revision).catch(() => {});
  };

  return {
    async list(scope) {
      const drafts = new Map<string, NoteDraft>();
      let unreadable = 0;
      let nativeAvailable = true;
      try {
        const result = nativeList(await request({ kind: "list", scope }));
        unreadable += result.unreadable;
        for (const draft of result.drafts) {
          if (isNoteDraft(draft) && draft.scope === scope) drafts.set(draft.id, draft);
          else unreadable += 1;
        }
      } catch {
        nativeAvailable = false;
        unreadable += 1;
      }

      try {
        const result = await legacy.list(scope);
        unreadable += result.unreadable;
        for (const original of result.drafts) {
          if (!isNoteDraft(original) || original.scope !== scope) {
            unreadable += 1;
            continue;
          }
          const id = JSON.stringify([LEGACY_ID, scope, original.id, original.revision]);
          if (drafts.has(id)) {
            await retireLegacy(original);
            continue;
          }
          const migrated = { ...original, id };
          drafts.set(id, migrated);
          if (!nativeAvailable) continue;
          try {
            const installed = await request({ kind: "importLegacy", draft: migrated });
            if (!isNoteDraft(installed) || installed.id !== id || installed.scope !== scope) {
              throw new Error("Invalid legacy draft migration response");
            }
            drafts.set(id, installed);
            await retireLegacy(original);
          } catch {
            // The original copy remains visible and can still be downloaded.
            unreadable += 1;
          }
        }
      } catch {
        unreadable += 1;
      }

      return { drafts: [...drafts.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), unreadable };
    },
    async put(draft) {
      await persist(draft);
      const source = legacySource(draft.id);
      if (source) await retireLegacy(source);
    },
    async remove(id, revision) {
      await request({ kind: "remove", id, revision });
      const source = legacySource(id);
      if (source) await legacy.remove(source.id, source.revision);
    },
  };
}
