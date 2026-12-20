import { expect, it, vi } from "vitest";
import { emptyAccess, type ToolAccessMutation } from "../commandPalette/tool-access";
import { exportFavorites, mergeFavorites, readFavorites, reviewFavorites } from "./favorite-transfer";
import type { DirectoryItem, ManualToolApi } from "./manual-tools";

const manual = (n: number) => `manual.tool:${String(n).padStart(64, "0")}`;
const view = `view.operation:${"a".repeat(64)}`;
const file = (text: string) => ({ size: text.length, text: async () => text }) as File;
const signal = new AbortController().signal;

function fixture(favorites: string[] = []) {
  const state = { ...emptyAccess(), favorites: [...favorites] };
  const item = (accessId: string, pluginId: string) => ({ accessId, pluginId, title: "Convert" }) as DirectoryItem;
  const searchTools = vi.fn<ManualToolApi["searchTools"]>(async (_, { offset }) => ({
    items: offset ? [item(view, "second")] : [item(manual(1), "first")],
    revision: "one", total: 2, nextOffset: offset ? null : 1,
  }));
  const mutate = vi.fn(async (_scope: unknown, mutation: ToolAccessMutation) => {
    if (mutation.kind === "favoriteSet") state.favorites.push(mutation.id);
    state.revision++;
    return state;
  });
  return { state, scope: { sceneId: "test", workspaceId: "target" },
    api: { searchTools } as unknown as ManualToolApi, store: { read: async () => state, mutate } };
}

it("only transfers host-scoped tool digests and preserves unavailable tool IDs", async () => {
  const text = exportFavorites(["private:open", "C:/private", "manual.tool:input", manual(1), view]);
  expect(JSON.parse(text ?? "")).toEqual({ format: "zicode.tool-favorites/1", ids: [manual(1), view] });
  expect(exportFavorites(["private:open"])).toBeNull();
  expect(await readFavorites(file(text ?? ""))).toEqual([manual(1), view]);
});

it("rejects mixed private fields, paths, malformed IDs, versions, oversized counts and files", async () => {
  const data = { format: "zicode.tool-favorites/1", ids: [view] };
  for (const invalid of [{ ...data, recent: [] }, { ...data, format: "v2" }, { ...data, ids: [] },
    { ...data, ids: [manual(1), "manual.tool:C:/x"] }, { ...data, ids: Array(513).fill(view) }]) {
    await expect(readFavorites(file(JSON.stringify(invalid)))).rejects.toThrow();
  }
  await expect(readFavorites(file(" ".repeat(65537)))).rejects.toThrow("size");
});

it("matches across pages by source-scoped identity, never name, and skips repeats", async () => {
  const target = fixture([manual(1)]);
  const ids = [manual(1), view, manual(3), view];
  const review = await reviewFavorites(target, ids, signal);
  expect(target.store.mutate).not.toHaveBeenCalled();
  expect(review.rows.map(row => row.duplicate)).toEqual([true, false, false, true]);
  expect(review.rows[1].sameName).toBe(true);
  expect(review.rows[2].item).toBeUndefined();
  expect(review.additions).toEqual([view]);
  expect(await mergeFavorites(target, review, signal)).toBe(true);
  expect(target.store.mutate).toHaveBeenCalledWith(target.scope, {kind: "favoriteSet", enabled: true, id: view});
  expect((await reviewFavorites(target, ids, signal)).additions).toEqual([]);
});

it("stops before writes on stale favorites, changed catalog, cancellation or capacity", async () => {
  for (const reason of ["stale", "catalog", "cancel", "full"]) {
    const target = fixture(reason === "full" ? Array.from({length: 512}, (_, i) => manual(i)) : []);
    const review = await reviewFavorites(target, [view], signal);
    if (reason === "stale") target.state.revision++;
    if (reason === "catalog") vi.mocked(target.api.searchTools).mockResolvedValue({items:[],total:0,nextOffset:null,revision:"two"});
    if (reason === "cancel") await expect(mergeFavorites(target, review, AbortSignal.abort())).rejects.toThrow();
    else expect(await mergeFavorites(target, review, signal)).toBe(false);
    expect(target.store.mutate).not.toHaveBeenCalled();
  }
});

it("re-previews only unsaved items after an interrupted merge", async () => {
  const target = fixture();
  const ids = [view, manual(1)];
  const review = await reviewFavorites(target, ids, signal);
  target.store.mutate.mockImplementationOnce(async () => {
    target.state.favorites.push(view);
    throw new Error("disconnected");
  });
  await expect(mergeFavorites(target, review, signal)).rejects.toThrow();
  expect((await reviewFavorites(target, ids, signal)).additions).toEqual([manual(1)]);
});
