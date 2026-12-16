import { t } from "../../i18n.js";

export function scheduledAction(mode, result, blocked) {
  if (blocked || !result.clean) return;
  if ((mode === "pull" || mode === "both") && result.state === "behind") return "scheduledPull";
}

// The host owns the enabled-site list. Browser storage contains only delivery receipts.
export function startBlogScheduler({ invoke, notify, events = window, storage = localStorage }) {
  let stopped = false,
    running = false,
    timer;
  const read = (root) => {
    try {
      return JSON.parse(storage.getItem("studio.blog.receipt:" + root)) || {};
    } catch {
      return {};
    }
  };
  async function tick() {
    if (stopped || running) return;
    running = true;
    try {
      const sites = await invoke({ action: "listSchedules" });
      for (const { root, mode, minutes } of sites) {
        if (stopped) break;
        const prior = read(root);
        if (prior.next > Date.now() && prior.mode === mode && prior.minutes === minutes) continue;
        let key, message;
        try {
          const result = await invoke({ action: "scheduledCheck", site: root });
          if (stopped) break;
          const writable = events.dispatchEvent(
            new CustomEvent("studio:blog-before-sync", { cancelable: true, detail: root }),
          );
          const action = scheduledAction(mode, result, !writable);
          if (action) {
            const site = await invoke({ action, site: root });
            if (stopped) break;
            events.dispatchEvent(new CustomEvent("studio:blog-synced", { detail: { root, site } }));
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
          if (stopped) break;
          key = "failed";
          message = t("Could not check GitHub. Will retry at the next interval.");
          if (prior.key !== key) notify(root + " · " + message);
        }
        storage.setItem(
          "studio.blog.receipt:" + root,
          JSON.stringify({ key, message, next: Date.now() + minutes * 60000, mode, minutes }),
        );
        events.dispatchEvent(new CustomEvent("studio:blog-receipt", { detail: root }));
      }
    } catch {
      /* The host may be starting. Retry on the next tick. */
    } finally {
      running = false;
      if (!stopped) timer = setTimeout(tick, 30000);
    }
  }
  const wake = () => {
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
