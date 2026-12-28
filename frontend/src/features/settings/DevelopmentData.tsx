import { useEffect, useState } from "react";
import { t } from "../../shared/i18n";
import { developmentDataChoice, type DevDataChoice } from "./updaterStore";

export function DevelopmentData() {
  const [choice, setChoice] = useState<DevDataChoice | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void developmentDataChoice().then(value => {
      if (current) setChoice(value);
    }).catch(() => { if (current) setFailed(true); });
    return () => { current = false; };
  }, []);

  async function change(value?: string) {
    if (busy || (value !== undefined && value !== "daily" && value !== "separate")) return;
    setBusy(true);
    try {
      setChoice(await developmentDataChoice(value, choice?.next));
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <div className="settings-row">
    <span role="alert" className="settings-label-sub">{t("Could not verify the data preference. Refresh before switching.")}</span>
    <button type="button" className="ui-button ui-button--secondary" disabled={busy} onClick={() => void change()}>{t("Retry")}</button>
  </div>;
  if (!choice) return null;
  return <div className="settings-dev-data">
    <div className="settings-row">
      <label className="settings-label" htmlFor="studio-dev-source">{t("Data on next launch")}</label>
      <select id="studio-dev-source" aria-describedby="studio-dev-source-info" disabled={busy} value={choice.next}
        onChange={event => void change(event.target.value)}>
        <option value="separate">{t("Separate Dev data")}</option>
        <option value="daily">{t("Share with Studio Desktop")}</option>
      </select>
    </div>
    <div id="studio-dev-source-info" role="status" className="settings-description">
      {choice.current === "daily"
        ? t("Now using daily data. Changes to chats, settings and models affect both versions.")
        : t("Now using separate data. Sharing uses the daily chats, settings and model credentials directly.")}
      {" "}{choice.current !== choice.next
        ? t("Saved. Fully quit both versions, including the tray, and reopen Studio Dev. Both sets of data are kept.")
        : t("When sharing, use one version at a time. Back up important data first.")}
    </div>
  </div>;
}
