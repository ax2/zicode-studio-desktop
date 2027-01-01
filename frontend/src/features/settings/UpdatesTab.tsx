import { useEffect, useId, useState } from "react";
import { t } from "../../shared/i18n";
import { BundledVersions } from "./BundledVersions";
import { SettingsToggle } from "./SettingsToggle";
import type { SettingsStore } from "./store";
import type { SettingsWidgetsStore } from "./settingsWidgetsStore";
import { desktopUpdateDownloadDirectory, useAppUpdaterStore, windowsChannel } from "./updaterStore";
import { ReleaseNotes } from "./ReleaseNotes";

export function UpdatesTab({ store, widgets }: { store: SettingsStore; widgets: SettingsWidgetsStore }) {
  const piVersion = store(state => state.piVersion), appVersion = store(state => state.appVersion);
  const toggles = widgets(state => state.toggles);
  const updater = useAppUpdaterStore();
  const channel = windowsChannel();
  const development = channel === "development";
  const releases = "https://github.com/ax2/zicode-studio-desktop/releases";
  const releaseUrl = development ? releases + "?q=dev-" : releases + "/latest";
  const directoryId = useId();
  const [downloadDirectory, setDownloadDirectory] = useState<string | null>(null);
  const [directoryError, setDirectoryError] = useState(false);
  useEffect(() => {
    if (!updater.enabled) return;
    let current = true;
    void desktopUpdateDownloadDirectory().then(path => {
      if (current) setDownloadDirectory(path);
    }).catch(() => {});
    return () => { current = false; };
  }, [updater.enabled]);
  async function openDownloadDirectory() {
    setDirectoryError(false);
    try {
      if (!(await desktopUpdateDownloadDirectory(true))) setDirectoryError(true);
    } catch { setDirectoryError(true); }
  }
  return <>
      <div className="settings-section" id="setting-updater-section">
        <div className="settings-section-title">{t("Software updates")}</div>
        {channel && <div className="settings-row" id="studio-release-channel">
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Update channel")}</span>
            <span className="settings-label-sub">{development
              ? t("Development builds use the same installation, data and settings as stable builds.")
              : t("Only stable updates are installed automatically. Installing a development build replaces this app and uses the same data.")}</span>
          </span>
          <span className="settings-static-value">{development ? t("Development") : t("Stable release")}</span>
        </div>}
        <div className="settings-row" id="setting-pi-version">
          <span className="settings-label">{t("Pi version")}</span>
          <span className="settings-static-value" id="setting-pi-version-value">
            {t(piVersion)}
          </span>
        </div>
        <div className="settings-row">
          <span className="settings-label">{t("Desktop version")}</span>
          <span className="settings-static-value" id="setting-app-version-value">
            {t(appVersion)}
          </span>
        </div>
        <div className="settings-row settings-update-row">
          <span className="settings-label">{t("Updates")}</span>
          <span className="settings-update-controls">
            <span
              className="settings-static-value"
              id="setting-update-status"
              role="status"
              aria-live="polite"
            >
              {updater.status || t("Click to check")}
              {updater.installerReady && updater.update?.version && ` · v${updater.update.version}`}
            </span>
            <button
              type="button"
              className="ui-button ui-button--secondary settings-value-btn"
              id="btn-check-updates"
              disabled={updater.disabled}
              data-mode={updater.canInstall ? "install" : "check"}
              aria-busy={updater.disabled ? "true" : "false"}
              onClick={() => {
                if (!updater.enabled) {
                  // Signed auto-updates are disabled; open the manual
                  // installer list advertised by this button.
                  const anchor = document.createElement("a");
                  anchor.href = releaseUrl;
                  anchor.target = "_blank";
                  anchor.rel = "noopener noreferrer";
                  document.body.append(anchor);
                  anchor.click();
                  anchor.remove();
                  return;
                }
                if (updater.canInstall) {
                  void updater.installUpdate();
                } else {
                  void updater.checkNow();
                }
              }}
            >
              {updater.button || t("Check now")}
            </button>
            {updater.canInstall && !updater.installerReady && !updater.installing &&
              <button type="button" className="ui-button ui-button--secondary" onClick={() => void updater.checkNow()}>
                {t("Check now")}
              </button>}
            {(updater.canCancel || (updater.installerReady && !updater.installing)) &&
              <button type="button" className="ui-button ui-button--secondary" onClick={() => void updater.cancelDownload()}>
                {t(updater.installerReady ? "Discard update" : "Cancel download")}
              </button>}
          </span>
        </div>
        {updater.enabled && downloadDirectory && <div className="settings-row settings-update-location">
          <span className="settings-label">{t("Download folder")}</span>
          <code className="settings-update-directory" id={directoryId}>{downloadDirectory}</code>
          <button
            type="button"
            className="ui-button ui-button--secondary"
            aria-describedby={directoryId}
            onClick={() => void openDownloadDirectory()}
          >
            {t("Open download folder")}
          </button>
          {directoryError && <span className="settings-error" role="status">{t("Could not open the download folder.")}</span>}
        </div>}
        {updater.enabled && <div className="settings-row">
          <label className="settings-label" htmlFor="desktop-update-mode">{t("Automatic updates")}</label>
          <select className="ui-select" id="desktop-update-mode" disabled={updater.modeBusy} value={updater.mode} onChange={event => {
            const mode = event.target.value;
            if (mode === "manual" || mode === "notify" || mode === "download") updater.setMode(mode);
          }}>
            <option value="manual">{t("Check manually")}</option>
            <option value="notify">{t("Notify me about new versions")}</option>
            <option value="download">{development ? t("Download Dev updates and install on exit")
              : t("Download stable updates and install on exit")}</option>
          </select>
        </div>}
        {updater.modeError && <p role="status">{updater.modeError}</p>}
        {!channel && <div className={`settings-row${updater.enabled ? "" : " hidden"}`}>
          <span className="settings-label settings-label-stack">
            <span className="settings-label-main">{t("Beta updates")}</span>
            <span className="settings-label-sub">{t("Receive prerelease desktop builds")}</span>
          </span>
          <SettingsToggle
            id="toggle-beta-updates"
            disabled={updater.installing || updater.checking || updater.installerReady}
            enabled={Boolean(toggles["beta-updates"])}
            ariaLabel={t("Receive prerelease desktop builds")}
            onChange={() => widgets.getState().toggle("beta-updates")}
          />
        </div>}
      </div>
    {updater.lastInstallResult && <p role="status">{updater.lastInstallResult}</p>}
    {updater.update?.body && <details className="ui-card"><summary>{t("Release notes")}</summary><ReleaseNotes body={updater.update.body} /></details>}
    {!updater.enabled && <p className="ui-muted">{t("Check the latest version, release notes and Windows installer on GitHub.")}</p>}
    {updater.update?.fullInstaller
      ? updater.installerReady && <p className="ui-muted">{t("Save your work, then choose Install and exit. Closing the window keeps Studio running in the tray.")}</p>
      : (updater.canInstall || updater.installing) && <p className="ui-muted">{t("Installing an update will restart Studio. Save your work first.")}</p>}
    <BundledVersions />
    {(updater.enabled || channel === "stable") && <div className="settings-release-links">
      {updater.enabled && <a href={releaseUrl} target="_blank" rel="noopener noreferrer">{t("View releases on GitHub")}</a>}
      {channel === "stable" && <a href={releases + "?q=dev-"} target="_blank" rel="noopener noreferrer">{t("View development builds")}</a>}
    </div>}
  </>;
}
