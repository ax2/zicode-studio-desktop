import {
  createShortcutRepository,
  parseNoteShortcuts,
  type NoteShortcuts,
  type ShortcutChange,
  type ShortcutRepository,
} from "./shortcut-repository";

type Request = (
  sceneId: string,
  workspaceId: string,
  action: ShortcutChange | { kind: "read" },
  legacy?: NoteShortcuts,
) => Promise<unknown>;

export function createDesktopShortcutRepository(
  request: Request,
  legacy = createShortcutRepository(),
): ShortcutRepository {
  const migrated = new Set<string>();
  async function run(scope: string, action: ShortcutChange | { kind: "read" }) {
    const pair: unknown = JSON.parse(scope);
    if (!Array.isArray(pair) || pair.length !== 2 || pair.some(key => typeof key !== "string" || !key)) {
      throw new Error("Invalid note shortcut scope");
    }
    const [sceneId, workspaceId] = pair as [string, string];
    // The old copy stays intact. A failed read or Host write is eligible for
    // retry; the Host handles idempotency even across separate windows.
    const previous = migrated.has(scope) ? undefined : await legacy.read(scope).catch(() => undefined);
    const result = parseNoteShortcuts(await request(sceneId, workspaceId, action, previous));
    if (previous) migrated.add(scope);
    return result;
  }
  return { read: (scope) => run(scope, { kind: "read" }), change: run };
}
