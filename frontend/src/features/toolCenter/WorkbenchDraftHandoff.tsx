import { useId, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import type { ReviewWorkbenchDraft, WorkbenchDraftReview, WorkbenchTableMaterial } from "./workbench-draft-handoff";

const mappings = [
  { field: "text", label: "Result table → text" },
  { field: "options", label: "Result format → options" },
] as const;

export function WorkbenchDraftHandoff({ material, onReview }: {
  material: WorkbenchTableMaterial;
  onReview: ReviewWorkbenchDraft;
}) {
  const label = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const token = useRef<object | null>(null);
  const confirming = useRef(false);
  const selectionExpired = useRef(false);
  const [reviews, setReviews] = useState<WorkbenchDraftReview[] | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [receiver, setReceiver] = useState("");
  const selected = reviews?.find(review => review.id === receiver);

  useLayoutEffect(() => () => { token.current = null; }, []);

  async function startReview() {
    const request = {};
    token.current = request;
    setSelecting(true);
    setBusy(false);
    setReviews(null);
    setError("");
    const current = () => token.current === request;
    try {
      const choices = await onReview(material, current);
      if (!current()) return;
      setReviews(choices);
      setReceiver(selectionExpired.current ? "" : choices[0]?.id ?? "");
    } catch {
      if (current()) {
        setReviews([]);
        setError("Could not check receiving tools. Open the review again.");
      }
    }
  }

  function dismiss(restoreFocus = false) {
    token.current = null;
    confirming.current = false;
    setReviews(null);
    setSelecting(false);
    if (restoreFocus) window.requestAnimationFrame(() => trigger.current?.focus());
  }

  async function confirm() {
    const request = token.current;
    if (!selected || !request || confirming.current) return;
    confirming.current = true;
    setBusy(true);
    setError("");
    try {
      await selected.confirm();
      if (token.current === request) {
        selectionExpired.current = false;
        dismiss();
      }
    } catch (reason) {
      if (token.current === request) {
        const code = reason instanceof Error ? reason.message : "";
        if (code === "tool_tabs_full") {
          setError("Close an opened tool before opening another.");
        } else {
          selectionExpired.current = true;
          setReviews([]);
          setReceiver("");
          setError(code === "permission_denied"
            ? "The receiving tool’s permissions changed. Choose a tool again."
            : code === "plugin_disabled"
              ? "The receiving tool was disabled. Choose a tool again."
              : "The receiving tool or its draft changed. Open the review again.");
        }
      }
    } finally {
      if (token.current === request) {
        confirming.current = false;
        setBusy(false);
      }
    }
  }

  if (!selecting) return <button ref={trigger} type="button" className="ui-button ui-button--secondary"
    onClick={() => { void startReview(); }}>{t("Send result as table draft…")}</button>;

  return <section className="ui-panel" aria-labelledby={label}>
    <p id={label} className="tool-center-source">
      {t("{format} table · {bytes} bytes. The receiving tool opens with an editable draft.")
        .replace("{format}", material.format.toUpperCase())
        .replace("{bytes}", String(new TextEncoder().encode(material.text).length))}
    </p>
    {reviews === null && <p role="status">{t("Checking compatible tools…")}</p>}
    {reviews?.length === 0 && !error && <p role="status">{t("No compatible receiving tools are available.")}</p>}
    {!!reviews?.length && <label className="tool-input-field">
      {t("Receiving tool")}
      <select className="ui-select" value={receiver} disabled={busy}
        onChange={event => { setReceiver(event.target.value); setError(""); }}>
        <option value="" disabled>{t("Choose a receiving tool")}</option>
        {reviews.map(review => <option key={review.id} value={review.id}>{t(review.title)}</option>)}
      </select>
    </label>}
    {selected && <section aria-label={t("Receiving field preview")} className="workbench-draft-fields">
      {mappings.map(({ field, label }) => <div key={field} className="workbench-draft-field">
        <strong>{t(label)}</strong>
        <dl>
          <div><dt>{t("Current value")}</dt><dd><pre translate="no">{selected.current?.[field] || t("Empty")}</pre></dd></div>
          <div><dt>{t("Incoming value")}</dt><dd><pre translate="no">{selected.incoming[field]}</pre></dd></div>
        </dl>
      </div>)}
      {selected.current && <p>{t("Confirm replacing the receiving tool’s existing draft.")}</p>}
    </section>}
    {error && <p role="alert">{t(error)}</p>}
    <div className="ui-toolbar">
      <button type="button" className="ui-button ui-button--secondary" onClick={() => dismiss(true)}>{t("Cancel")}</button>
      {reviews?.length === 0 && error && <button type="button" className="ui-button ui-button--secondary"
        onClick={() => { void startReview(); }}>{t("Check receiving tools again")}</button>}
      {selected && <button type="button" className="ui-button ui-button--primary" disabled={busy}
        onClick={() => { void confirm(); }}>
        <span key={String(busy)}>{t(busy ? "Opening…" : selected.current ? "Replace receiving draft" : "Open receiving draft")}</span>
      </button>}
    </div>
  </section>;
}
