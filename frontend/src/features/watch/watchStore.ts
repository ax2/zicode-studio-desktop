import { create } from "zustand";
import { friendlyPluginError } from "../../shared/hostErrors";
import { t } from "../../shared/i18n";
import type { WatchCheckResult, WatchItem } from "./watchLogic";
import { normalizeUrl } from "./watchLogic";

export interface WatchScope {
  sceneId: string;
  workspaceId: string;
}

interface WatchList {
  items: WatchItem[];
  networkAllowed?: boolean;
}

export class WatchAccessDenied extends Error {}

export interface WatchGateway {
  list(scope: WatchScope): Promise<WatchList>;
  add(scope: WatchScope, name: string, url: string): Promise<{ item: WatchItem }>;
  update(
    scope: WatchScope,
    item: { id: string; name: string; url: string },
  ): Promise<{ item: WatchItem }>;
  check(scope: WatchScope, id: string): Promise<WatchCheckResult>;
  checkMany?(scope: WatchScope, ids: string[]): Promise<PromiseSettledResult<WatchCheckResult>[]>;
  remove(scope: WatchScope, id: string): Promise<{ removed: boolean }>;
}

export class WatchHttpGateway implements WatchGateway {
  #fetch: typeof globalThis.fetch;
  #location: Location;

  constructor({
    fetchImpl = globalThis.fetch?.bind(globalThis),
    location = globalThis.location,
  }: {
    fetchImpl?: typeof globalThis.fetch;
    location?: Location;
  } = {}) {
    if (typeof fetchImpl !== "function") throw new Error("Watch gateway requires fetch");
    this.#fetch = fetchImpl;
    this.#location = location;
  }

  async #request(path: string, options: RequestInit = {}): Promise<unknown> {
    const response = await this.#fetch(new URL(path, this.#location.origin).toString(), {
      ...options,
      headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
    });
    if (response.status === 403 || response.status === 401) throw new WatchAccessDenied();
    if (!response.ok) {
      let detail = "";
      try {
        const parsed = await response.json();
        detail = parsed?.error?.message || parsed?.error?.code || "";
      } catch {
        // Ignore non-JSON error bodies.
      }
      throw new Error(detail || `watch failed (${response.status})`);
    }
    return response.json();
  }

  async list(scope: WatchScope): Promise<WatchList> {
    const url = new URL("/v2/watch", this.#location.origin);
    url.searchParams.set("sceneId", scope.sceneId);
    url.searchParams.set("workspaceId", scope.workspaceId);
    return this.#request(url.toString()) as Promise<WatchList>;
  }

  add(scope: WatchScope, name: string, url: string): Promise<{ item: WatchItem }> {
    return this.#request("/v2/watch/add", {
      method: "POST",
      body: JSON.stringify({ ...scope, name, url }),
    }) as Promise<{ item: WatchItem }>;
  }

  update(
    scope: WatchScope,
    item: { id: string; name: string; url: string },
  ): Promise<{ item: WatchItem }> {
    return this.#request("/v2/watch/update", {
      method: "POST",
      body: JSON.stringify({ ...scope, ...item }),
    }) as Promise<{ item: WatchItem }>;
  }

  check(scope: WatchScope, id: string): Promise<WatchCheckResult> {
    return this.#request("/v2/watch/check", {
      method: "POST",
      body: JSON.stringify({ ...scope, id }),
    }) as Promise<WatchCheckResult>;
  }

  remove(scope: WatchScope, id: string): Promise<{ removed: boolean }> {
    return this.#request("/v2/watch/remove", {
      method: "POST",
      body: JSON.stringify({ ...scope, id }),
    }) as Promise<{ removed: boolean }>;
  }
}

export interface WatchState {
  networkAllowed: boolean;
  accessDenied: boolean;
  items: WatchItem[];
  results: Record<string, WatchCheckResult>;
  busy: boolean;
  checking: boolean;
  error: string;
  draftName: string;
  draftUrl: string;
  editingId: string | null;
  setDraft(patch: Partial<Pick<WatchState, "draftName" | "draftUrl">>): void;
  load(): Promise<void>;
  resetScope(): void;
  add(): Promise<void>;
  startEdit(item: WatchItem): void;
  saveEdit(): Promise<void>;
  cancelEdit(): void;
  check(id: string): Promise<void>;
  checkAll(): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface WatchOptions {
  gateway?: WatchGateway;
  getTarget(): WatchScope;
  notify(message: string): void;
}

export function createWatchStore(options: WatchOptions) {
  const { gateway = new WatchHttpGateway() as WatchGateway, getTarget, notify } = options;
  let loadSeq = 0;
  function request() {
    const scope = { ...getTarget() };
    const seq = loadSeq;
    return {
      scope,
      current: () => {
        const target = getTarget();
        return (
          seq === loadSeq &&
          target.sceneId === scope.sceneId &&
          target.workspaceId === scope.workspaceId
        );
      },
    };
  }
  return create<WatchState>()((set, get) => {
    async function reload() {
      loadSeq += 1;
      const { scope, current } = request();
      set({ busy: true, checking: false, error: "" });
      try {
        const result = await gateway.list(scope);
        if (!current()) return false;
        // Earlier hosts returned only items. Every write/check still goes through Host authorization.
        const networkAllowed = result.networkAllowed !== false;
        set({
          items: result.items,
          busy: false,
          accessDenied: false,
          networkAllowed,
          ...(!networkAllowed && { results: {}, editingId: null, draftName: "", draftUrl: "" }),
        });
        return true;
      } catch (error) {
        if (!current()) return false;
        if (error instanceof WatchAccessDenied) {
          get().resetScope();
          set({ accessDenied: true, networkAllowed: false });
        } else {
          set({ busy: false, error: friendlyPluginError(error) });
        }
        return false;
      }
    }

    async function failed(error: unknown) {
      if (error instanceof WatchAccessDenied) {
        get().resetScope();
        set({ accessDenied: true, networkAllowed: false });
        await reload();
      } else {
        set({ busy: false, checking: false, error: friendlyPluginError(error) });
      }
    }

    return {
      networkAllowed: true,
      accessDenied: false,
      items: [],
      results: {},
      busy: false,
      checking: false,
      error: "",
      draftName: "",
      draftUrl: "",
      editingId: null,

      setDraft(patch) {
        set({ ...patch, error: "" });
      },

      resetScope() {
        loadSeq += 1;
        set({
          networkAllowed: false,
          accessDenied: false,
          items: [],
          results: {},
          busy: false,
          checking: false,
          error: "",
          draftName: "",
          draftUrl: "",
          editingId: null,
        });
      },

      async load() {
        await reload();
      },

      async add() {
        const { draftName, draftUrl, busy } = get();
        if (!draftName.trim() || !draftUrl.trim() || busy || !get().networkAllowed) return;
        const { scope, current } = request();
        set({ busy: true, error: "" });
        try {
          const { item } = await gateway.add(scope, draftName, normalizeUrl(draftUrl));
          if (!current()) return;
          set({ draftName: "", draftUrl: "", busy: false });
          notify(t("Watcher added"));
          if (
            (await reload()) &&
            get().networkAllowed &&
            get().items.some((row) => row.id === item.id)
          ) {
            await get().check(item.id);
          }
        } catch (error) {
          if (current()) await failed(error);
        }
      },

      startEdit(item) {
        if (!get().networkAllowed) return;
        set({ editingId: item.id, draftName: item.name, draftUrl: item.url, error: "" });
      },

      cancelEdit() {
        set({ editingId: null, draftName: "", draftUrl: "" });
      },

      async saveEdit() {
        const { editingId, draftName, draftUrl, busy } = get();
        if (!editingId || !draftName.trim() || !draftUrl.trim() || busy || !get().networkAllowed)
          return;
        const { scope, current } = request();
        set({ busy: true, error: "" });
        try {
          await gateway.update(scope, {
            id: editingId,
            name: draftName,
            url: normalizeUrl(draftUrl),
          });
          if (!current()) return;
          set({ busy: false, editingId: null, draftName: "", draftUrl: "" });
          notify(t("Watcher updated"));
          await get().load();
        } catch (error) {
          if (current()) await failed(error);
        }
      },

      async check(id) {
        if (get().busy || !get().networkAllowed) return;
        const { scope, current } = request();
        set({ busy: true, checking: true, error: "" });
        try {
          const result = await gateway.check(scope, id);
          if (!current()) return;
          set((state) => ({
            results: { ...state.results, [id]: result },
            busy: false,
            checking: false,
          }));
          await get().load();
        } catch (error) {
          if (current()) await failed(error);
        }
      },

      async checkAll() {
        const { items, busy } = get();
        if (busy || !get().networkAllowed || items.length === 0) return;
        const { scope, current } = request();
        set({ busy: true, checking: true, error: "" });
        // Check watchers in parallel so a long list does not have to wait for
        // each URL sequentially. One unreachable watcher still must not discard
        // the other results, so each outcome is handled independently.
        const settled = gateway.checkMany
          ? await gateway.checkMany(scope, items.map((item) => item.id))
          : await Promise.allSettled(items.map((item) => gateway.check(scope, item.id)));
        if (!current()) return;
        if (
          settled.some(
            (outcome) =>
              outcome.status === "rejected" && outcome.reason instanceof WatchAccessDenied,
          )
        ) {
          await failed(new WatchAccessDenied());
          return;
        }
        const results: Record<string, WatchCheckResult> = {};
        let firstError = "";
        items.forEach((item, index) => {
          const outcome = settled[index];
          if (outcome.status === "fulfilled") {
            results[item.id] = outcome.value;
          } else if (!firstError) {
            firstError = friendlyPluginError(outcome.reason);
          }
        });
        set((state) => ({
          results: { ...state.results, ...results },
          busy: false,
          checking: false,
        }));
        const checked = Object.keys(results).length;
        if (checked > 0) {
          notify(t("Checked {count} watchers").replace("{count}", String(checked)));
        }
        if ((await reload()) && get().networkAllowed && firstError) {
          set({ error: firstError });
        }
      },

      async remove(id) {
        if (get().busy || get().accessDenied) return;
        const { scope, current } = request();
        set({ busy: true, error: "" });
        try {
          await gateway.remove(scope, id);
          if (!current()) return;
          set((state) => {
            const results = { ...state.results };
            delete results[id];
            return { results, busy: false };
          });
          notify(t("Watcher removed"));
          await get().load();
        } catch (error) {
          if (current()) await failed(error);
        }
      },
    };
  });
}

export type WatchStore = ReturnType<typeof createWatchStore>;
