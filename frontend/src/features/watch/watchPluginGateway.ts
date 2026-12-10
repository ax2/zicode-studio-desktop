import type { WatchCheckResult, WatchItem } from "./watchLogic";
import { WatchAccessDenied, type WatchGateway } from "./watchStore";

export interface WatchViewBridge {
  capabilities: {
    invoke(id: string, input: Record<string, string>): Promise<unknown>;
  };
}

export function createWatchPluginGateway(bridge: WatchViewBridge): WatchGateway {
  async function check(id: string) {
    return invoke<WatchCheckResult>("watch.check", { id });
  }
  async function invoke<T>(id: string, input: Record<string, string>): Promise<T> {
    try {
      return (await bridge.capabilities.invoke(id, input)) as T;
    } catch (error) {
      if (error && typeof error === "object" && "code" in error) {
        switch (error.code) {
          case "permission_denied":
          case "plugin_not_enabled":
          case "plugin_not_trusted":
          case "capability_unavailable":
          case "capability_changed":
          case "watch_scope_changed":
            throw new WatchAccessDenied();
        }
      }
      throw error;
    }
  }

  // The scoped View bridge supplies identity; input contains only operation fields.
  return {
    list: async () => {
      const result = await invoke<{ items: WatchItem[]; networkAllowed: boolean }>(
        "watch.list",
        {},
      );
      return { items: result.items, networkAllowed: result.networkAllowed === true };
    },
    add: (_scope, name, url) => invoke<{ item: WatchItem }>("watch.add", { name, url }),
    update: (_scope, { id, name, url }) =>
      invoke<{ item: WatchItem }>("watch.update", { id, name, url }),
    check: (_scope, id) => check(id),
    // A View bridge allows one pending call per capability. Keep each stored ID scoped to this View.
    checkMany: async (_scope, ids) => {
      const results: PromiseSettledResult<WatchCheckResult>[] = [];
      for (const id of ids) {
        try {
          results.push({ status: "fulfilled", value: await check(id) });
        } catch (reason) {
          results.push({ status: "rejected", reason });
          if (reason instanceof WatchAccessDenied) break;
        }
      }
      return results;
    },
    remove: (_scope, id) => invoke<{ removed: boolean }>("watch.remove", { id }),
  };
}
