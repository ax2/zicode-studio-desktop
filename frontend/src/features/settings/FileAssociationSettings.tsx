import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { SettingsToggle } from "./SettingsToggle";

const groups = [
  { id: "browser", label: "Web pages", formats: "HTTP/HTTPS · .url" },
  { id: "pdf", label: "PDF documents", formats: ".pdf" },
  { id: "notes-backup", label: "ZiCode Notes backups", formats: ".zicode-notes" },
  { id: "notes-text", label: "Import into Notes", formats: ".txt · .md · .markdown" },
] as const;

const surfaces = [
  { id: "association", label: "Default app candidate" },
  { id: "contextMenu", label: "Explorer menu" },
] as const;

type Group = (typeof groups)[number]["id"];
type Surface = (typeof surfaces)[number]["id"];
type Request = { group: Group; surface: Surface; enabled?: boolean };
type State = "enabled" | "disabled" | "incomplete" | "otherInstallation";
type Result = State | "unavailable" | "failed";
export type AssociationInvoke = (
  command: "desktop_file_association" | "desktop_open_default_apps",
  params?: Request,
) => Promise<unknown>;

function key({ group, surface }: Request) {
  return `${group}:${surface}`;
}

async function read(invoke: AssociationInvoke, params: Request): Promise<Result> {
  try {
    const result = await invoke("desktop_file_association", params) as {
      supported?: boolean;
      state?: unknown;
    } | null;
    if (result?.supported === false) return "unavailable";
    if (result?.supported === true && (
      result.state === "enabled" || result.state === "disabled" ||
      result.state === "incomplete" || result.state === "otherInstallation"
    )) return result.state;
  } catch {
    return "failed";
  }
  return "failed";
}

export function FileAssociationSettings({ invoke }: { invoke: AssociationInvoke }) {
  const [states, setStates] = useState<Record<string, Result>>({});
  const [busy, setBusy] = useState(false);
  const [openError, setOpenError] = useState(false);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    const rows = await Promise.all(groups.flatMap(({ id: group }) =>
      surfaces.map(async ({ id: surface }) => [key({ group, surface }), await read(invoke, { group, surface })] as const),
    ));
    setStates(Object.fromEntries(rows));
    pending.current = false;
    setBusy(false);
  }, [invoke]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function update(params: Request) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    const result = await read(invoke, params);
    setStates((previous) => ({ ...previous, [key(params)]: result }));
    pending.current = false;
    setBusy(false);
  }

  async function openDefaultApps() {
    setOpenError(false);
    try {
      await invoke("desktop_open_default_apps");
    } catch {
      setOpenError(true);
    }
  }

  const values = Object.values(states);
  if (!values.length || values.every((state) => state === "unavailable")) return null;

  return (
    <fieldset>
      <legend>{t("File associations and Explorer menus")}</legend>
      <p>{t("Register Studio as an option by file type, then choose defaults in Windows Settings. Explorer menu entries are independent and may appear under Show more options.")}</p>
      <div className="desktop-association-grid">
        {groups.map(({ id: group, label, formats }) => (
          <section key={group} className="desktop-association-group" aria-label={t(label)}>
            <h3>{t(label)}</h3>
            <p>{formats}</p>
            {group === "browser" && <p>{t("HTML files can be previewed from the Explorer menu.")}</p>}
            {surfaces.map(({ id: surface, label: surfaceLabel }) => {
              const id = key({ group, surface });
              const state = states[id];
              const available = state === "enabled" || state === "disabled" || state === "incomplete";
              return (
                <div key={surface}>
                  <div className="desktop-association-control">
                    <label htmlFor={id}>{t(surfaceLabel)}</label>
                    <SettingsToggle
                      id={id}
                      ariaLabel={`${t(label)} · ${t(surfaceLabel)}`}
                      enabled={state === "enabled"}
                      disabled={busy || !available}
                      onChange={() => void update({ group, surface, enabled: state !== "enabled" })}
                    />
                  </div>
                  {state === "otherInstallation" && <p>{t("Another Studio installation owns this entry.")}</p>}
                  {state === "incomplete" && (
                    <div>
                      <p>{t("This entry is incomplete. Turn it on to repair it or remove the remaining registration.")}</p>
                      <button
                        type="button"
                        className="ui-button ui-button--secondary ui-button--sm"
                        disabled={busy}
                        onClick={() => void update({ group, surface, enabled: false })}
                      >
                        {t("Remove incomplete entry")}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {values.includes("failed") && (
        <p role="alert">{t("Some file integration settings could not be read or changed.")}</p>
      )}
      {openError && <p role="alert">{t("Could not open Windows default apps settings.")}</p>}
      <div className="desktop-integration-actions">
        <button type="button" className="ui-button ui-button--secondary ui-button--sm" disabled={busy} onClick={() => void openDefaultApps()}>
          {t("Open Windows default apps")}
        </button>
        {values.includes("failed") && (
          <button type="button" className="ui-button ui-button--secondary ui-button--sm" disabled={busy} onClick={() => void refresh()}>
            {t("Check file integration status")}
          </button>
        )}
      </div>
    </fieldset>
  );
}
