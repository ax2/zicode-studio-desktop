import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";

type Invoke = (command: string, params?: Record<string, unknown>) => Promise<unknown>;

function readAddress(value: unknown): string {
  if (value === null) return "";
  if (typeof value === "string") return value;
  throw new Error("model_proxy_unavailable");
}

export function modelProxyInvoke() {
  return (globalThis as { __TAURI__?: { core?: { invoke?: Invoke } } }).__TAURI__?.core?.invoke;
}

export function ModelProxySettings({
  invoke = modelProxyInvoke(),
}: {
  invoke?: Invoke;
}) {
  const [saved, setSaved] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [completedRead, setCompletedRead] = useState<{ attempt: number; invoke: Invoke } | null>(null);
  const loading = completedRead?.attempt !== attempt || completedRead?.invoke !== invoke;
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<"saved" | "invalid" | "failed" | null>(null);

  useEffect(() => {
    if (!invoke) return;
    let current = true;
    invoke("desktop_model_proxy_get")
      .then(readAddress)
      .then((address) => {
        if (!current) return;
        setSaved(address);
        setDraft(address);
      })
      .catch(() => { if (current) setSaved(null); })
      .finally(() => { if (current) setCompletedRead({ attempt, invoke }); });
    return () => { current = false; };
  }, [attempt, invoke]);

  if (!invoke) return null;
  const draftAddress = draft.trim();
  const editable = saved !== null && !loading;

  const save = async () => {
    if (!editable || saving || draftAddress === saved) return;
    setSaving(true);
    setFeedback(null);
    try {
      const address = readAddress(await invoke("desktop_model_proxy_set", {
        proxyUrl: draftAddress || null,
      }));
      setSaved(address);
      setDraft(address);
      setFeedback("saved");
    } catch (error) {
      const code = error instanceof Error ? error.message : error;
      setFeedback(code === "model_proxy_invalid" ? "invalid" : "failed");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-section" aria-labelledby="model-proxy-heading">
      <h3 id="model-proxy-heading" className="settings-section-title">{t("Model proxy")}</h3>
      <p id="model-proxy-help" className="settings-help">
        {t("Leave blank to use the existing connection settings. Changes apply to new Pi sessions and the next direct model request.")}
      </p>
      {loading ? <p role="status">{t("Loading...")}</p> : saved === null ? (
        <>
          <p role="alert">{t("Could not read the model proxy setting.")}</p>
          <button type="button" className="ui-button ui-button--secondary" onClick={() => setAttempt((value) => value + 1)}>
            {t("Retry")}
          </button>
        </>
      ) : (
        <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
          <div className="settings-row model-proxy-row">
            <label className="settings-label" htmlFor="model-proxy-address">{t("HTTP proxy address")}</label>
            <input
              id="model-proxy-address"
              className="ui-input"
              type="url"
              placeholder="http://127.0.0.1:1080"
              value={draft}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              aria-describedby="model-proxy-help"
              aria-invalid={feedback === "invalid" || undefined}
              disabled={saving}
              onChange={(event) => { setDraft(event.target.value); setFeedback(null); }}
            />
            <button type="submit" className="ui-button ui-button--secondary ui-button--sm"
              disabled={saving || draftAddress === saved}>
              {t(saving ? "Saving…" : "Save")}
            </button>
          </div>
          {feedback === "saved" ? <p role="status">{t("Model proxy saved.")}</p> : null}
          {feedback === "invalid" ? (
            <p role="alert">{t("Enter a plain HTTP proxy address such as http://127.0.0.1:1080.")}</p>
          ) : null}
          {feedback === "failed" ? <p role="alert">{t("Could not save the model proxy setting.")}</p> : null}
        </form>
      )}
    </section>
  );
}
