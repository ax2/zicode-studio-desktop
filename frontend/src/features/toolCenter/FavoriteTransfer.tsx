import { useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { exportFavorites, mergeFavorites, readFavorites, type Review, reviewFavorites, type Target } from "./favorite-transfer";

export function FavoriteTransfer({ api, scope, store, disabled, refresh }: Target & { disabled: boolean; refresh(): void }) {
  const input = useRef<HTMLInputElement>(null);
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [review, setReview] = useState<Review>();
  const [message, setMessage] = useState("");
  useEffect(() => () => active.current?.abort(), []);

  async function perform(action: "export" | "preview" | "merge", file?: File) {
    if (active.current || disabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setMessage("");
    setReview(undefined);
    try {
      if (action === "export") {
        const { favorites } = await store.read(scope);
        signal.throwIfAborted();
        const text = exportFavorites(favorites);
        if (!text) return setMessage(t("No tool favorites to export."));
        const link = document.createElement("a");
        link.href = URL.createObjectURL(new Blob([text], { type: "application/json" }));
        link.download = "zicode-tool-favorites.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      } else if (file) {
        const ids = await readFavorites(file);
        signal.throwIfAborted();
        const result = await reviewFavorites({ api, scope, store }, ids, signal);
        if (!signal.aborted) setReview(result);
      } else if (review) {
        const merged = await mergeFavorites({ api, scope, store }, review, signal);
        if (!signal.aborted) setMessage(merged ? t("Favorites merged into this workspace.") : t("Favorites or tools changed. Preview the file again."));
      }
    } catch {
      if (!signal.aborted) setMessage(action === "merge" ? t("Merge interrupted. Check saved favorites and preview again.")
        : action === "export" ? t("Could not export tool favorites.") : t("Cannot preview. Check the favorites file and tool catalog."));
    } finally {
      if (!signal.aborted) {
        active.current = null;
        setBusy(false);
        if (action === "merge") refresh();
      }
    }
  }

  return <details className="favorite-transfer" onToggle={event => {
    if (!event.currentTarget.open) { setReview(undefined); setMessage(""); }
  }}>
    <summary>{t("Transfer tool favorites")}</summary>
    <p className="tool-center-source">{t("Only tool IDs are shared. Applications, inputs, paths, permissions and history stay here.")}</p>
    <div className="ui-toolbar">
      <button type="button" className="ui-button ui-button--secondary" disabled={disabled || busy}
        onClick={() => void perform("export")}>{t("Export favorites")}</button>
      <input type="file" hidden ref={input} accept=".json,application/json" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void perform("preview", file);
      }} />
      <button type="button" className="ui-button ui-button--secondary" disabled={disabled || busy}
        onClick={() => input.current?.click()}>{t("Preview favorites file")}</button>
    </div>
    {(busy || message) && <p role="status">{busy ? t("Processing favorites…") : message}</p>}
    {review && <>
      <p role="status">{t("Add {count} to this workspace. Duplicates and missing tools are skipped.").replace("{count}", String(review.additions.length))}</p>
      <ul>
        {review.rows.map(({ id, occurrence, item, title, duplicate, sameName }) => <li key={`${id}:${occurrence}`}>
          <div><strong>{title ?? id}</strong>
            {item && <div className="tool-center-source">{item.pluginId} · {item.kind === "view-operation" ? item.operationId : item.capabilityId}</div>}
          </div>
          <span>{[duplicate && t("Duplicate favorite"), !item && t("Missing tool"), item && !duplicate && t("Add"), sameName && t("Same name")].filter(Boolean).join(" · ")}</span>
        </li>)}
      </ul>
      {review.full && <p role="alert">{t("This merge exceeds the limit of 512 favorites.")}</p>}
      <div className="ui-toolbar">
        <button type="button" className="ui-button ui-button--primary" disabled={disabled || review.full || !review.additions.length}
          onClick={() => void perform("merge")}>{t("Confirm merge")}</button>
        <button type="button" className="ui-button ui-button--secondary" onClick={() => setReview(undefined)}>{t("Cancel")}</button>
      </div>
    </>}
  </details>;
}
