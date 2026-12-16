import { useEffect, useRef, useState } from "react";
import type { Invoke, Site } from "./index";
import { t } from "../../shared/i18n";

type Mode = "off" | "check" | "pull" | "both";
type Receipt = {
  local: string;
  remote: string;
  branch: string;
  state: string;
  added: number;
  modified: number;
  deleted: number;
  clean: boolean;
  pending: boolean;
};
type Settings = { mode: Mode; minutes: number; next: number; key: string; message: string };
const defaults: Settings = { mode: "off", minutes: 30, next: 0, key: "", message: "" };

export function scheduledAction(mode: Mode, result: Receipt, blocked: boolean) {
  if (blocked || !result.clean) return;
  if ((mode === "pull" || mode === "both") && result.state === "behind") return "pull";
  if (mode === "both" && result.state === "ahead" && result.pending) return "push";
}

export function ScheduledSync({
  root,
  blocked,
  invoke,
  refresh,
  notify,
}: {
  root: string;
  blocked: boolean;
  invoke: Invoke;
  refresh: (site: Site) => unknown;
  notify: (message: string) => void;
}) {
  const storageKey = "studio.blog.schedule.v1:" + root;
  const [settings, setSettings] = useState<Settings>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(storageKey) ?? "null");
      if (
        s &&
        ["off", "check", "pull", "both"].includes(s.mode) &&
        [5, 15, 30, 60, 240].includes(s.minutes)
      )
        return { ...defaults, ...s };
    } catch {}
    return defaults;
  });
  const latest = useRef({ blocked, invoke, refresh, notify });
  latest.current = { blocked, invoke, refresh, notify };
  useEffect(() => {
    localStorage.setItem(storageKey, JSON.stringify(settings));
  }, [settings, storageKey]);
  useEffect(() => {
    if (settings.mode === "off") return;
    let active = true;
    const timer = setTimeout(
      async () => {
        let key = "",
          message = "";
        try {
          const result = await latest.current.invoke<Receipt>({
            action: "checkRemote",
            site: root,
          });
          if (!active) return;
          const action = scheduledAction(settings.mode, result, latest.current.blocked);
          if (action) {
            const site = await latest.current.invoke<Site>({ action, site: root, paths: [] });
            if (!active) return;
            if (!latest.current.blocked) await latest.current.refresh(site);
          }
          key = [result.branch, result.local, result.remote, action ?? ""].join("/");
          message = [
            result.branch,
            t(
              (
                {
                  current: "Up to date",
                  behind: "Remote changes",
                  ahead: "Local commits",
                  diverged: "Branches diverged",
                } as Record<string, string>
              )[result.state] ?? "GitHub",
            ),
            "+" + result.added,
            "~" + result.modified,
            "−" + result.deleted,
            action ? t("Synchronized") : "",
          ]
            .filter(Boolean)
            .join(" ");
          if (active && key !== settings.key && result.state !== "current")
            latest.current.notify(message);
        } catch {
          key = "failed";
          message = t("Could not check GitHub. Will retry at the next interval.");
          if (active && settings.key !== key) latest.current.notify(message);
        }
        if (active)
          setSettings((s) => ({ ...s, key, message, next: Date.now() + s.minutes * 60000 }));
      },
      Math.min(settings.minutes * 60000, Math.max(0, settings.next - Date.now())),
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [settings, root]);
  return (
    <details className="blog-sync">
      <summary>{t("Scheduled GitHub sync")}</summary>
      <label>
        {t("Sync mode")}{" "}
        <select
          value={settings.mode}
          onChange={(e) =>
            setSettings({ ...settings, mode: e.target.value as Mode, next: 0, key: "" })
          }
        >
          <option value="off">{t("Off")}</option>
          <option value="check">{t("Check changes")}</option>
          <option value="pull">{t("Fast-forward clean workspace")}</option>
          <option value="both">{t("Fast-forward and retry approved pushes")}</option>
        </select>
      </label>
      <label>
        {t("Interval (minutes)")}{" "}
        <select
          value={settings.minutes}
          onChange={(e) => setSettings({ ...settings, minutes: Number(e.target.value), next: 0 })}
        >
          {[5, 15, 30, 60, 240].map((n) => (
            <option key={n}>{n}</option>
          ))}
        </select>
      </label>
      {settings.message && <p role="status">{settings.message}</p>}
    </details>
  );
}
