import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";
import type { InstalledToolActions } from "./LocalPluginActivationCard";
import type { ManagedPlugin } from "./pluginManagerLogic";

export interface UpgradeCandidate {
  pluginId: string;
  version: string;
  permissions: string[];
  permissionDetails?: ManagedPlugin["permissionDetails"];
  capabilityCount: number;
  capabilities?: Array<{ id: string; title: string }>;
  viewOperations?: Array<{ id: string; title: string }>;
}

export interface UpgradeContext {
  installed?: ManagedPlugin;
  entries?: Favorites | null;
}

type Favorites = Awaited<ReturnType<NonNullable<InstalledToolActions["favorites"]>>>;

function tools(manifest: ManagedPlugin | UpgradeCandidate) {
  const map = new Map<string, { id: string; title: string }>();
  for (const group of ["capabilities", "viewOperations"] as const) {
    for (const { id, title } of manifest[group] ?? []) {
      if (id) map.set(group + ":" + id, { id, title: title || id });
    }
  }
  return map;
}

function permissions(details: ManagedPlugin["permissionDetails"]) {
  const map = new Map<string, { required: boolean; reason?: string }>();
  for (const group of ["optional", "required"] as const) {
    for (const { name, reason } of details?.[group] ?? []) {
      map.set(name, { required: group === "required", reason });
    }
  }
  return map;
}

// Never use an earlier package's result, even if both packages have the same version.
export function useUpgradeFavorites(preview?: UpgradeCandidate, favorites?: InstalledToolActions["favorites"]) {
  const [snapshot, setSnapshot] = useState<{ preview: UpgradeCandidate; items: Favorites | null }>();
  useEffect(() => {
    if (!preview || !favorites) return;
    let current = true;
    void favorites().then(
      items => { if (current) setSnapshot({ preview, items }); },
      () => { if (current) setSnapshot({ preview, items: null }); },
    );
    return () => { current = false; };
  }, [favorites, preview]);
  if (!preview || !favorites) return null;
  return snapshot?.preview === preview ? snapshot.items : undefined;
}

export function PluginUpgradeReview({ preview, installed, entries }: UpgradeContext & { preview: UpgradeCandidate }) {
  if (!installed) return null;
  const previous = permissions(installed.permissionDetails);
  const requested = permissions(preview.permissionDetails);
  const changes = [...requested].filter(([name, item]) => previous.get(name)?.required !== item.required);
  const removed = [...previous.keys()].filter(name => !requested.has(name));
  const before = tools(installed);
  const after = tools(preview);
  const affected = new Map<string, boolean>();
  for (const item of entries ?? []) {
    if (item.pluginId !== preview.pluginId) continue;
    const key = item.kind === "view-operation" ? "viewOperations:" + item.operationId : "capabilities:" + item.capabilityId;
    affected.set(key, item.quick);
  }
  const rows = [...new Set([...before.keys(), ...after.keys()])].flatMap(key => {
    const old = before.get(key);
    const next = after.get(key);
    if (old && next && old.title === next.title && !affected.has(key)) return [];
    const kind = !old ? "Added" : !next ? "Removed" : old.title !== next.title ? "Renamed" : "Retained";
    return [{ key, old, next, kind }];
  }).sort((a, b) => Number(affected.has(b.key)) - Number(affected.has(a.key)));

  return (
    <section className="plugin-upgrade" aria-label={t("Upgrade review")}>
      <strong>{t("Upgrade review")} · {installed.version} → {preview.version}</strong>
      {!preview.permissionDetails ? <p>{t("Permission comparison unavailable")}</p> : <>
        {changes.length + removed.length ? <ul>
          {changes.map(([name, item]) => <li key={name}>
            <strong>{t(previous.has(name)
              ? item.required ? "Now required" : "Now optional"
              : item.required ? "New required permission" : "New optional permission")}</strong>
            <code>{name}</code>{item.reason && <span>{item.reason}</span>}
          </li>)}
          {removed.map(name => <li key={name}>{t("Permission removed")} <code>{name}</code></li>)}
        </ul> : <p>{t("No permission changes")}</p>}
        <p>{t("New permissions are not granted automatically.")}</p>
      </>}
      <p role="status">{entries === undefined ? t("Checking favorites…") : entries === null
        ? t("Could not check favorites and quick tools.")
        : `${t("Favorites")}: ${affected.size} · ${t("Quick tools")}: ${[...affected.values()].filter(Boolean).length}`}</p>
      {!preview.capabilities || preview.capabilities.length !== preview.capabilityCount
        ? <p>{t("Tool comparison unavailable")}</p>
        : rows.length ? <>
          <ul>
            {rows.map(({ key, old, next, kind }) => <li key={key}>
              <strong>{t(kind)}</strong>
              <span>{old && t(old.title)}{old && next && kind === "Renamed" && " → "}
                {next && (!old || kind === "Renamed") && t(next.title)}</span>
              <code>{(old ?? next)?.id}</code>
              {affected.has(key) && <span className="ui-badge">{t("Favorites")}</span>}
              {affected.get(key) && <span className="ui-badge">{t("Quick tools")}</span>}
            </li>)}
          </ul>
          {affected.size > 0 && <p>{t("Removed tools lose their shortcuts. Other shortcuts return when the plugin is enabled.")}</p>}
        </> : <p>{t("No tool changes")}</p>}
    </section>
  );
}
