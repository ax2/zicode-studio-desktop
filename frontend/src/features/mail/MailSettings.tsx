import { useEffect, useId, useState } from "react";
import { t } from "../../shared/i18n";
import type { Invoke } from "./index";

type Snapshot = {
  transport: Invoke;
  loadAttempt: number;
  value: boolean | null;
  phase: "ready" | "load-error" | "saving" | "saved" | "save-error";
};

function preferenceValue(response: { autoDownloadMessageBody?: unknown }): boolean {
  if (typeof response?.autoDownloadMessageBody !== "boolean") throw Error("mail_invalid");
  return response.autoDownloadMessageBody;
}

export function useMailPreferences(transport?: Invoke) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    if (!transport) return;
    let current = true;
    const read = async () => {
      try {
        const value = preferenceValue(await transport({ kind: "readPreferences" }));
        if (current) setSnapshot({ transport, loadAttempt, value, phase: "ready" });
      } catch {
        if (current) setSnapshot({ transport, loadAttempt, value: null, phase: "load-error" });
      }
    };
    void read();
    return () => { current = false; };
  }, [transport, loadAttempt]);

  const state = snapshot?.transport === transport && snapshot?.loadAttempt === loadAttempt ? snapshot : null;
  async function save(value: boolean): Promise<boolean> {
    if (!transport || !state || state.value === null || state.phase === "saving") return false;
    const pending: Snapshot = { ...state, phase: "saving" };
    setSnapshot(pending);
    try {
      const stored = preferenceValue(await transport({ kind: "writePreferences", autoDownloadMessageBody: value }));
      if (stored !== value) throw Error("mail_invalid");
      setSnapshot(previous => previous === pending ? { ...pending, value: stored, phase: "saved" } : previous);
      return true;
    } catch {
      setSnapshot(previous => previous === pending ? { ...pending, phase: "save-error" } : previous);
      return false;
    }
  }

  return {
    value: state?.value ?? null,
    phase: state?.phase ?? "loading",
    autoDownloadMessageBody: !transport || state?.value === true,
    retry: () => {
      if (!transport || state?.phase !== "load-error") return;
      setLoadAttempt(attempt => attempt + 1);
    },
    save,
  };
}

export function MailSettings({ preferences }: { preferences: ReturnType<typeof useMailPreferences> }) {
  const title = useId();
  const detail = useId();
  const [draft, setDraft] = useState<boolean | null>(null);
  const value = draft ?? preferences.value;
  const saving = preferences.phase === "saving";

  return (
    <section className="mail-settings" aria-labelledby={title}>
      <h3 id={title}>{t("Mail settings")}</h3>
      {preferences.phase === "loading" && <p role="status">{t("Loading mail settings…")}</p>}
      {preferences.phase === "load-error" && <>
        <p role="alert">{t("Could not load mail settings. You can still download individual messages.")}</p>
        <button className="ui-button ui-button--secondary" type="button" onClick={preferences.retry}>{t("Retry")}</button>
      </>}
      {value !== null && (
        <form className="mail-settings-form" onSubmit={event => {
          event.preventDefault();
          void preferences.save(value).then(saved => { if (saved) setDraft(null); });
        }}>
          <fieldset disabled={saving}>
            <legend>{t("Reading and privacy")}</legend>
            <label>
              <input type="checkbox" checked={value} onChange={event => setDraft(event.target.checked)} aria-describedby={detail} />
              {t("Automatically download the message body")}
            </label>
            <p id={detail}>{t("On by default for all accounts in this profile. Downloaded message bodies remain available offline.")}</p>
            <div className="ui-toolbar">
              <button className="ui-button ui-button--primary" type="submit" disabled={value === preferences.value}>{t("Save mail settings")}</button>
              <button className="ui-button ui-button--secondary" type="button" disabled={value} onClick={() => setDraft(true)}>
                {t("Restore the default")}
              </button>
            </div>
          </fieldset>
        </form>
      )}
      {saving && <p role="status">{t("Saving mail settings…")}</p>}
      {preferences.phase === "saved" && draft === null && <p role="status">{t("Mail settings saved.")}</p>}
      {preferences.phase === "save-error" && <p role="alert">{t("Could not confirm the saved setting. Retry or reopen Mail to check.")}</p>}
    </section>
  );
}
