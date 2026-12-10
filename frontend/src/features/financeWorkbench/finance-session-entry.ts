import { create } from "zustand";

// Keep the pending operation across view remounts within the same scope.
export function createFinanceSessionEntry(openSession: () => Promise<unknown>) {
  let active = true;
  let pending: Promise<void> | null = null;
  return create<{
    busy: boolean;
    failed: boolean;
    open(): Promise<void>;
    reset(): void;
    destroy(): void;
  }>((set) => ({
    busy: false,
    failed: false,
    open() {
      if (!active) return Promise.resolve();
      if (pending) return pending;
      const opening = (async () => openSession())()
        .then((result) => {
          if (result === false || (result && typeof result === "object" && "ok" in result && result.ok === false)) {
            throw new Error("finance_session_unavailable");
          }
        })
        .catch(() => {
          if (active && pending === opening) set({ failed: true });
        })
        .finally(() => {
          if (pending !== opening) return;
          pending = null;
          if (active) set({ busy: false });
        });
      pending = opening;
      set({ busy: true, failed: false });
      return opening;
    },
    reset() {
      pending = null;
      set({ busy: false, failed: false });
    },
    destroy() {
      active = false;
    },
  }));
}
export type FinanceSessionEntryStore = ReturnType<typeof createFinanceSessionEntry>;
