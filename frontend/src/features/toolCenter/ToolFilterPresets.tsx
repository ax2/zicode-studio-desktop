import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import type { ToolAccessScope } from "../commandPalette/tool-access";
import type { ToolPage } from "./manual-tools";
import { toolCategoryTitle } from "./tool-categories";
import {
  type DirectoryFilters, type FilterPreset, filterProblem, nameLimit, presetKey, presetLimit,
  type FilterPresetTransport, type PresetSnapshot, readPresets, validateSnapshot, validPresetName, writePresets,
} from "./tool-filter-presets";

type Props = {
  scope: ToolAccessScope;
  transport?: FilterPresetTransport;
  current: DirectoryFilters;
  page: ToolPage | null;
  apply(filters: DirectoryFilters): void;
};

export function ToolFilterPresets(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details className="tool-filter-presets" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>{t("Workspace filter presets")}</summary>
      {open && <PresetEditor {...props} />}
    </details>
  );
}

function PresetEditor({ scope, current, page, apply, transport }: Props) {
  const [data, setData] = useState<{ key: string; snapshot: PresetSnapshot }>();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [failed, setFailed] = useState(false);
  const [title, setTitle] = useState("");
  const [choice, setChoice] = useState("");
  const [deleting, setDeleting] = useState(false);
  const [notice, setNotice] = useState("");
  const { sceneId, workspaceId } = scope;
  useEffect(() => {
    let active = true;
    const target = { sceneId, workspaceId };
    void presetKey(target).then(async key => {
      let snapshot: PresetSnapshot;
      if (transport) {
        let legacy: FilterPreset[] = [];
        try { legacy = readPresets(key); } catch { /* Durable storage is independent of stale browser data. */ }
        snapshot = validateSnapshot(await transport(target, { kind: "read", ...(legacy.length ? { legacy } : {}) }));
      } else {
        snapshot = { revision: 0, items: readPresets(key) };
      }
      if (active) setData({ key, snapshot });
    }).catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [sceneId, workspaceId, transport]);

  if (failed) return <p role="alert">{t("Could not read or save presets. Reopen this section to retry.")}</p>;
  if (!data) return <p role="status">{t("Loading…")}</p>;
  const { key, snapshot } = data;
  const { items, revision } = snapshot;
  const name = title.trim();
  const selected = items.find(item => item.name === choice);
  const duplicate = items.some(item => item.name === name);
  const problem = selected && page && filterProblem(selected, page);
  const canSave = page && !filterProblem(current, page) && validPresetName(name) && !duplicate && items.length < presetLimit;

  async function update(next: FilterPreset[], saved = "") {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    try {
      const committed = transport
        ? validateSnapshot(await transport(scope, { kind: "write", revision, items: next }))
        : { revision, items: writePresets(key, items, next) };
      setData({ key, snapshot: committed });
      setChoice(saved);
      setDeleting(false);
      if (saved) setTitle("");
      setNotice(saved ? t("Filter preset saved") : t("Filter preset deleted"));
    } catch {
      setFailed(true);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="tool-preset-body">
      <p className="tool-center-source">{t("Presets change only the source, availability and category. Search and file selections stay as they are.")}</p>
      {items.length > 0 && <div className="ui-toolbar">
        <select className="ui-select" aria-label={t("Saved filters")} value={choice} disabled={busy || deleting}
          onChange={event => { setChoice(event.target.value); setNotice(""); }}>
          <option value="">{t("Choose a preset")}</option>
          {items.map(item => <option key={item.name} translate="no" value={item.name}>{item.name}</option>)}
        </select>
        {deleting ? <>
          <button type="button" className="ui-button ui-button--secondary" onClick={() => setDeleting(false)}>{t("Cancel")}</button>
          <button type="button" className="ui-button ui-button--danger" disabled={busy} onClick={() => { void update(items.filter(item => item !== selected)); }}>
            {t("Confirm deletion")}
          </button>
        </> : <>
          <button type="button" className="ui-button ui-button--primary" disabled={busy || !selected || !page || !!problem}
            onClick={() => {
              if (!selected || !page || problem) return;
              const { source, category, availability } = selected;
              apply({ source, category, availability });
              setNotice(t("Filter preset applied"));
            }}>{t("Apply preset")}</button>
          <button type="button" className="ui-button ui-button--ghost" disabled={busy || !selected}
            onClick={() => { setDeleting(true); setNotice(""); }}>{t("Delete preset")}</button>
        </>}
      </div>}
      {selected && <p className="tool-center-source">
        <bdi translate="no">{selected.source === "@builtin" ? t("Built-in tools") : selected.source === "@external"
          ? t("External plugin tools") : selected.source || t("All tool sources")}</bdi> · {" "}
        {selected.availability === "available" ? t("Available tools") : selected.availability === "needsPermission"
          ? t("Needs plugin permission") : selected.availability === "disabled" ? t("Plugin is disabled") : t("All availability states")} · {" "}
        {selected.category ? toolCategoryTitle(selected.category) : t("All tool categories")}
      </p>}
      {problem === "source" && <p role="alert">{t("Saved source unavailable here. Choose a source again or switch lists.")}</p>}
      {problem === "category" && <p role="alert">{t("Saved category unavailable here. Choose a category again or switch lists.")}</p>}
      {!deleting && <div className="ui-toolbar">
        <input className="ui-input" value={title} aria-label={t("Preset name")} placeholder={t("Preset name")} maxLength={nameLimit}
          autoComplete="off" onChange={event => { setTitle(event.target.value); setNotice(""); }} />
        <button type="button" className="ui-button ui-button--secondary" disabled={busy || !canSave}
          onClick={() => { void update([...items, { name, ...current }], name); }}>{t("Save current filters")}</button>
      </div>}
      {duplicate && <p role="alert">{t("Choose a different preset name.")}</p>}
      {name && !validPresetName(name) && <p role="alert">{t("Use a name without slashes or control characters.")}</p>}
      {items.length >= presetLimit && <p>{t("Delete a preset before saving another.")}</p>}
      {notice && !problem && <p role="status">{notice}</p>}
    </div>
  );
}
