import { toolDirectoryDisplay } from "../../../../public/native/plugins/tool-directory-display.js";
import type { ToolAccessScope, ToolAccessStore } from "../commandPalette/tool-access";
import type { DirectoryItem, ManualToolApi } from "./manual-tools";

const format = "zicode.tool-favorites/1";
const maxFavorites = 512;
// Host hashes [pluginId, capabilityId/operationId]. Never export arbitrary command IDs.
function portable(id: unknown): id is string {
  return typeof id === "string" && /^(manual\.tool|view\.operation):[0-9a-f]{64}$/.test(id);
}

export function exportFavorites(favorites: string[]) {
  const ids = favorites.filter(portable);
  return ids.length ? JSON.stringify({ format, ids }, null, 2) : null;
}

export async function readFavorites(file: File): Promise<string[]> {
  if (file.size > 65536) throw new Error("size");
  const data = JSON.parse(await file.text());
  if (data?.format !== format || Object.keys(data).length !== 2 || !Array.isArray(data.ids) ||
    !data.ids.length || data.ids.length > maxFavorites || !data.ids.every(portable)) throw new Error("format");
  return data.ids;
}

export interface Target {
  api: ManualToolApi;
  scope: ToolAccessScope;
  store: ToolAccessStore;
}

export async function reviewFavorites({ api, scope, store }: Target, ids: string[], signal: AbortSignal) {
  const access = await store.read(scope);
  const known = new Set(access.favorites);
  const catalog = new Map<string, DirectoryItem>();
  const titles = new Map<string, number>();
  let revision: string | null = null;
  let offset = 0;
  while (true) {
    signal.throwIfAborted();
    const page = await api.searchTools(scope.sceneId, { query: "", offset, revision, includeViewOperations: true }, signal);
    if (revision !== null && revision !== page.revision) throw new Error("catalog_changed");
    revision = page.revision;
    for (const item of page.items) {
      const { title } = toolDirectoryDisplay(item);
      titles.set(title, (titles.get(title) ?? 0) + 1);
      catalog.set(item.accessId, item);
    }
    if (page.nextOffset === null) break;
    if (page.nextOffset <= offset || page.nextOffset >= page.total) throw new Error("pagination");
    offset = page.nextOffset;
  }
  const additions: string[] = [];
  const occurrences = new Map<string, number>();
  const rows = ids.map(id => {
    const item = catalog.get(id);
    const title = item && toolDirectoryDisplay(item).title;
    const duplicate = known.has(id);
    known.add(id);
    if (item && !duplicate) additions.push(id);
    const occurrence = (occurrences.get(id) ?? 0) + 1;
    occurrences.set(id, occurrence);
    return { id, occurrence, item, title, duplicate, sameName: title && (titles.get(title) ?? 0) > 1 };
  });
  return { rows, additions, revision, accessRevision: access.revision,
    full: access.favorites.length + additions.length > maxFavorites };
}

export type Review = Awaited<ReturnType<typeof reviewFavorites>>;

export async function mergeFavorites({ api, scope, store }: Target, review: Review, signal: AbortSignal) {
  const page = await api.searchTools(scope.sceneId, { query: "", offset: 0, revision: review.revision, includeViewOperations: true }, signal);
  const access = await store.read(scope);
  if (review.full || page.revision !== review.revision || access.revision !== review.accessRevision) return false;
  for (const id of review.additions) {
    signal.throwIfAborted();
    await store.mutate(scope, { kind: "favoriteSet", id, enabled: true });
  }
  return true;
}
