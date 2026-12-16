import { t } from "../../i18n.js";

export function scheduledAction(mode, result, blocked) {
  if (blocked || !result.clean) return;
  if ((mode === "pull" || mode === "both") && result.state === "behind") return "scheduledPull";
}

// The host owns the enabled-site list. Browser storage contains only delivery receipts.
export function startBlogScheduler({ invoke, notify, events = window, storage }) {
  let stopped = false,
    running = false,
    scheduleRevision = 0,
    timer;
  const unsavedReceipts = new Map();
  const receiptKey = (root) => "studio.blog.receipt:" + root;
  const read = (root) => {
    if (unsavedReceipts.has(root)) return unsavedReceipts.get(root);
    try {
      return JSON.parse((storage ?? globalThis.localStorage).getItem(receiptKey(root))) || {};
    } catch {
      return {};
    }
  };
  const record = (root, receipt) => {
    try {
      (storage ?? globalThis.localStorage).setItem(receiptKey(root), JSON.stringify(receipt));
      unsavedReceipts.delete(root);
    } catch {
      // Still honor intervals and suppress duplicate notifications in this process.
      unsavedReceipts.set(root, receipt);
    }
    events.dispatchEvent(new CustomEvent("studio:blog-receipt", {
      detail: { root, message: receipt.message, persistent: !unsavedReceipts.has(root) },
    }));
  };
  async function tick() {
    if (stopped || running) return;
    running = true;
    const revision = scheduleRevision;
    const current = () => !stopped && revision === scheduleRevision;
    try {
      const sites = await invoke({ action: "listSchedules" });
      if (!current()) return;
      if (unsavedReceipts.size) {
        const enabled = new Set(sites.map(({ root }) => root));
        for (const root of unsavedReceipts.keys()) if (!enabled.has(root)) unsavedReceipts.delete(root);
      }
      for (const { root, mode, minutes } of sites) {
        if (!current()) break;
        const prior = read(root);
        if (prior.next > Date.now() && prior.mode === mode && prior.minutes === minutes) continue;
        let key, message;
        try {
          const result = await invoke({ action: "scheduledCheck", site: root });
          if (!current()) break;
          const writable = events.dispatchEvent(
            new CustomEvent("studio:blog-before-sync", { cancelable: true, detail: root }),
          );
          if (!current()) break;
          const action = scheduledAction(mode, result, !writable);
          if (action) {
            const site = await invoke({ action, site: root });
            if (stopped) break;
            events.dispatchEvent(new CustomEvent("studio:blog-synced", { detail: { root, site } }));
            if (!current()) break;
          }
          key = [result.branch, result.local, result.remote, action || ""].join("/");
          message = [
            result.branch,
            t(
              {
                current: "Up to date",
                ahead: "Local commits",
                behind: "Remote changes",
                diverged: "Branches diverged",
              }[result.state] || "GitHub",
            ),
            "+" + result.added,
            "~" + result.modified,
            "−" + result.deleted,
            action ? t("Synchronized") : mode === "both" && result.state === "ahead" ? t("Review changes before pushing") : "",
          ]
            .filter(Boolean)
            .join(" ");
          if (key !== prior.key && result.state !== "current") notify(root + " · " + message);
        } catch {
          if (!current()) break;
          key = "failed";
          message = t("Could not check GitHub. Will retry at the next interval.");
          if (prior.key !== key) notify(root + " · " + message);
        }
        if (current()) record(root, { key, message, next: Date.now() + minutes * 60000, mode, minutes });
      }
    } catch {
      /* The host may be starting. Retry on the next tick. */
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(tick, current() ? 30000 : 0);
    }
  }
  const wake = () => {
    scheduleRevision++;
    clearTimeout(timer);
    void tick();
  };
  events.addEventListener("studio:blog-schedule-changed", wake);
  void tick();
  return () => {
    stopped = true;
    clearTimeout(timer);
    events.removeEventListener("studio:blog-schedule-changed", wake);
  };
}
