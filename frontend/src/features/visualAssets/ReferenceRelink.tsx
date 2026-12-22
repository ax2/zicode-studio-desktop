import { useState } from "react";
import { t } from "@zicode/studio-sdk";
import type { Invoke } from "./AssetLibrary";

type Row = { asset: number; previous: string; matches: number[]; conflict: boolean };
type Plan = { token: string; files: string[]; rows: Row[]; unavailable: number };
type Props = {
  invoke: Invoke;
  workspaceId: string;
  libraryId: string;
  assets: { id: number; referenced?: boolean; archivedReference?: boolean }[];
  disabled: boolean;
  onUpdated: (count: number) => void;
};

export function ReferenceRelink({ invoke, workspaceId, libraryId, assets, disabled, onUpdated }: Props) {
  const [plan, setPlan] = useState<Plan>();
  const [selection, setSelection] = useState<Record<number, string>>({});
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const ids = assets.filter(item => item.referenced && !item.archivedReference).map(item => item.id);
  if (!ids.length) return null;
  const choices = Object.entries(selection).filter(([, file]) => file !== "")
    .map(([asset, file]) => ({ asset: Number(asset), file: Number(file) }));
  const blocked = disabled || pending;

  async function run(operation: "preview" | "cancel" | "apply") {
    const action = operation === "preview" ? { operation, assets: ids }
      : { operation, token: plan?.token, ...(operation === "apply" && { choices }) };
    setPending(true);
    setFailed(false);
    setPlan(undefined);
    setSelection({});
    try {
      const result = await invoke("visual_assets_control", {
        workspaceId, request: { kind: "relinkReferences", libraryId, action },
      }) as Plan & { cancelled?: boolean; updated?: number };
      if (operation === "preview" && !result.cancelled) setPlan(result);
      if (operation === "apply") {
        if (result.updated !== choices.length) throw Error("unexpected count");
        onUpdated(choices.length);
      }
    } catch {
      setFailed(operation !== "cancel");
    } finally {
      setPending(false);
    }
  }

  return <details className="visual-assets-relink">
    <summary>{t("Reconnect multiple originals")}</summary>
    <p>{t("Choose a folder and up to 16 images. Compare their contents with references on this page. Originals stay unchanged.")}</p>
    {failed && <p role="alert">{t("Could not verify the references. Refresh the library and choose the images again.")}</p>}
    {pending && <p role="status">{t("Checking references…")}</p>}
    {!plan && !pending && <button type="button" className="ui-button" disabled={disabled}
      onClick={() => void run("preview")}>{t("Choose replacement images")}</button>}
    {plan && <>
      {plan.unavailable > 0 && <p role="status">{t("Unreadable files skipped") + " · " + plan.unavailable}</p>}
      {plan.rows.map(row => <div key={row.asset} className="ui-toolbar">
        <bdi translate="no">#{row.asset} · {row.previous}</bdi>
        {!row.matches.length ? <span className="ui-badge">{row.conflict
          ? t("Same name, different content") : t("No matching original")}</span> : <>
          {row.matches.length > 1 && <span className="ui-badge">{t("Multiple matches")}</span>}
          <select className="ui-select" aria-label={t("New original for {path}").replace("{path}", () => "#" + row.asset + " " + row.previous)}
            disabled={blocked} value={selection[row.asset] ?? ""}
            onChange={event => setSelection({ ...selection, [row.asset]: event.target.value })}>
            <option value="">{t("Keep current reference")}</option>
            {row.matches.map(file => <option key={file} value={file} translate="no">{plan.files[file]}</option>)}
          </select>
          {selection[row.asset] && <bdi translate="no">→ {plan.files[Number(selection[row.asset])]}</bdi>}
        </>}
      </div>)}
      <div className="ui-toolbar">
        <button type="button" className="ui-button ui-button--primary" disabled={blocked || !choices.length}
          onClick={() => void run("apply")}>{t("Confirm reconnection") + " · " + choices.length}</button>
        <button type="button" className="ui-button" disabled={pending} onClick={() => void run("cancel")}>{t("Cancel")}</button>
      </div>
    </>}
  </details>;
}
