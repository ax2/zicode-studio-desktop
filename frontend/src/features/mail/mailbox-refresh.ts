import { useEffect, useRef } from "react";

const minute = 60_000;
const idleRetry = 1000;
const maximumFailureDelay = 30 * minute;
export const folderRefreshIntervals = [0, 1, 5, 15] as const;
export type FolderRefreshInterval = (typeof folderRefreshIntervals)[number];
const refreshKey = "studio.mail.folderRefreshMinutes";
// The active provider can remount when the selected account changes.
let refreshInFlight = false;

export function readFolderRefreshInterval(): FolderRefreshInterval {
  try {
    const value = localStorage.getItem(refreshKey);
    return folderRefreshIntervals.find(interval => String(interval) === value) ?? 5;
  } catch { return 5; }
}

export function saveFolderRefreshInterval(value: FolderRefreshInterval) {
  try { localStorage.setItem(refreshKey, String(value)); }
  catch { /* Mail can still refresh for the current window when storage is unavailable. */ }
}

export function useMailboxRefresh(scope: string, interval: FolderRefreshInterval | undefined, busy: boolean,
  refresh: (isCurrent: () => boolean) => Promise<boolean>) {
  const latest = useRef({ scope, interval, busy, refresh });
  latest.current = { scope, interval, busy, refresh };
  const request = useRef<() => void>(() => {});

  useEffect(() => {
    if (interval === undefined) return;
    const minutes = interval;
    let live = true;
    let pending = true;
    let running = false;
    let due = 0;
    let failures = 0;
    let timer: number | undefined;
    let visibilityRevision = 0;
    const active = () => live && latest.current.scope === scope && latest.current.interval === interval;
    const visible = () => document.visibilityState !== "hidden";
    function schedule(delay: number) {
      window.clearTimeout(timer);
      if (active() && visible() && pending && !running) timer = window.setTimeout(() => void tick(), delay);
    }
    async function tick() {
      if (!active() || !visible() || running) return;
      if (latest.current.busy || refreshInFlight) { schedule(idleRetry); return; }
      const revision = visibilityRevision;
      const isCurrent = () => active() && visible() && visibilityRevision === revision;
      running = true;
      refreshInFlight = true;
      pending = false;
      let success = false;
      try { success = await latest.current.refresh(isCurrent); }
      catch { /* Leave cached messages in place and retry at the failure interval. */ }
      finally {
        running = false;
        refreshInFlight = false;
        if (active()) {
          if (isCurrent()) {
            failures = success ? 0 : failures + 1;
            pending ||= minutes > 0;
            const delay = success ? minutes * minute : Math.min(maximumFailureDelay, Math.max(5, minutes) * minute * (2 ** Math.min(failures - 1, 3)));
            due = Date.now() + delay;
          } else { pending = true; }
          schedule(Math.max(0, due - Date.now()));
        }
      }
    }
    function onVisibility() {
      visibilityRevision++;
      schedule(Math.max(0, due - Date.now()));
    }
    request.current = () => {
      pending = true;
      if (!failures) due = 0;
      schedule(Math.max(0, due - Date.now()));
    };
    document.addEventListener("visibilitychange", onVisibility);
    schedule(0);
    return () => {
      live = false;
      request.current = () => {};
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [scope, interval]);

  return () => request.current();
}

export function retainLoadedMessages<T, K>(fresh: readonly T[], old: readonly T[], limit: number, id: (entry: T) => K): T[] {
  if (old.length <= limit) return [...fresh];
  const loaded = new Set(fresh.map(id));
  return [...fresh, ...old.slice(limit).filter(entry => !loaded.has(id(entry)))];
}
