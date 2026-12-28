import { create } from "zustand";
import { t } from "../../shared/i18n";

export const CHECK_INTERVAL_MS = 30 * 60 * 1000;
export const BETA_SETTINGS_KEY = "picot-settings-beta-updates";
const MODE_KEY = "studio-desktop-update-mode";
export type UpdateMode = "manual" | "notify" | "download";

function savedMode(): UpdateMode {
  try {
    const value = localStorage.getItem(MODE_KEY);
    if (value === "manual" || value === "download") return value;
  } catch { /* Storage may be unavailable in a restricted profile. */ }
  return "notify";
}

export interface UpdateInfo {
  version?: string;
  date?: string;
  body?: string;
  nativeManaged?: boolean;
  fullInstaller?: boolean;
  downloadAndInstall?: (
    handler?: (event: unknown) => void,
  ) => Promise<unknown>;
}

export interface UpdateProgressEvent {
  event?: string;
  data?: { contentLength?: number; chunkLength?: number };
}

type TauriUpdater = {
  event?: { listen: (name: string, callback: (event: { payload: { phase: string; downloaded: number; total: number } }) => void) => Promise<() => void> };
  process?: { relaunch?: () => Promise<unknown> };
  updater?: { check?: () => Promise<unknown> };
  core?: { invoke?: (..._args: unknown[]) => Promise<unknown> };
};

export async function desktopUpdateDownloadDirectory(reveal = false): Promise<string | null> {
  const invoke = (globalThis as unknown as TauriGlobal).__TAURI__?.core?.invoke;
  if (!invoke) return null;
  const path = await invoke("desktop_update_download_directory", { reveal });
  return typeof path === "string" && path ? path : null;
}

type TauriGlobal = {
  __TAURI__?: TauriUpdater;
};

type DataSource = "separate" | "daily";
export type DevDataChoice = { current: DataSource; next: DataSource };

export async function developmentDataChoice(select?: DataSource, expected?: DataSource): Promise<DevDataChoice | null> {
  const invoke = (globalThis as unknown as TauriGlobal).__TAURI__?.core?.invoke;
  if (!invoke || windowsChannel() !== "development") return null;
  const result = await invoke("desktop_development_data", { select, expected });
  if (result == null) return null;
  const source = (value: unknown): value is DataSource => value === "separate" || value === "daily";
  if (typeof result !== "object" || !("current" in result) || !("next" in result) ||
      !source(result.current) || !source(result.next)) throw new Error("Invalid development profile response");
  return { current: result.current, next: result.next };
}

export interface AppUpdaterState {
  mode: UpdateMode;
  modeBusy: boolean;
  modeError: string;
  restoreMode(): Promise<void>;
  setMode(mode: UpdateMode): Promise<void>;
  backgroundCheck(): Promise<void>;
  enabled: boolean;
  update: UpdateInfo | null;
  status: string;
  button: string;
  disabled: boolean;
  canInstall: boolean;
  sidebarVisible: boolean;
  checking: boolean;
  installing: boolean;
  installerReady: boolean;
  canCancel: boolean;
  lastInstallResult: string;
  totalBytes: number;
  downloadedBytes: number;
  lastCheckMs: number;
  logger: { warn?: (..._args: unknown[]) => void };
  configure(
    enabled: boolean,
    logger?: { warn?: (..._args: unknown[]) => void },
  ): void;
  showIdle(): void;
  showAvailable(nextUpdate: UpdateInfo | null | undefined): void;
  checkNow(options?: { silent?: boolean }): Promise<unknown>;
  installUpdate(): Promise<void>;
  cancelDownload(): Promise<void>;
}

function formatProgress(downloadedBytes: number, totalBytes: number): string {
  if (!totalBytes) return t("Downloading…");
  const percent = Math.min(99, Math.floor((downloadedBytes / totalBytes) * 100));
  return t("Downloading {percent}%…").replace("{percent}", String(percent));
}

export function windowsChannel(): "development" | "stable" | null {
  const channel = document.querySelector<HTMLMetaElement>('meta[name="studio-release-channel"]')?.content;
  if (channel === "development") return channel;
  return channel === "stable" && navigator.platform.startsWith("Win") ? "stable" : null;
}

export function betaUpdatesEnabled(): boolean {
  // Installed Windows channels are separate applications, including on an
  // upgrade from a profile which still has the old beta preference set.
  if (windowsChannel()) return false;
  try {
    return localStorage.getItem(BETA_SETTINGS_KEY) === "true";
  } catch {
    return false;
  }
}

let checkGeneration = 0;

export const useAppUpdaterStore = create<AppUpdaterState>()((set, get) => ({
  mode: "notify",
  modeBusy: false,
  modeError: "",
  async restoreMode() {
    const invoke = (globalThis as unknown as TauriGlobal).__TAURI__?.core?.invoke;
    if (!invoke) return;
    set({ modeBusy: true, modeError: "" });
    try {
      const mode = await invoke("desktop_update_preference");
      if (mode !== "manual" && mode !== "notify" && mode !== "download") throw Error("Unknown mode");
      set({ mode });
    } catch {
      set({ mode: "manual", modeError: t("Could not load update preferences.") });
    } finally { set({ modeBusy: false }); }
  },
  async setMode(mode) {
    if (get().modeBusy) return;
    set({ modeBusy: true, modeError: "" });
    try {
      const invoke = (globalThis as unknown as TauriGlobal).__TAURI__?.core?.invoke;
      if (invoke) await invoke("desktop_update_preference", { mode });
      else localStorage.setItem(MODE_KEY, mode);
      set({ mode });
    } catch {
      set({ modeError: t("Could not save update preferences.") });
      return;
    } finally { set({ modeBusy: false }); }
    if (mode !== "manual") void get().backgroundCheck();
  },
  async backgroundCheck() {
    const state = get();
    if (!state.enabled || state.modeBusy || state.mode === "manual" || state.checking || state.installing || state.installerReady) return;
    const found = await state.checkNow({ silent: true });
    const latest = get();
    // Only stage an explicitly selected full installer for this channel.
    if (latest.mode === "download" && found && latest.update === found && latest.update.fullInstaller &&
        !betaUpdatesEnabled() && !latest.installerReady && !latest.installing) await latest.installUpdate();
  },
  enabled: false,
  update: null,
  status: "",
  button: "",
  disabled: false,
  canInstall: false,
  sidebarVisible: false,
  checking: false,
  installing: false,
  installerReady: false,
  canCancel: false,
  lastInstallResult: "",
  totalBytes: 0,
  downloadedBytes: 0,
  lastCheckMs: 0,
  logger: console,
  configure(enabled, logger = console) {
    checkGeneration++;
    set({
      enabled,
      mode: savedMode(),
      logger,
      update: null,
      checking: false,
      installing: false,
      installerReady: false,
      canCancel: false,
      totalBytes: 0,
      downloadedBytes: 0,
    });
    if (!enabled) {
      set({
        status: t("Automatic updates are not configured"),
        button: t("Use GitHub Releases"),
        disabled: false,
        canInstall: false,
        sidebarVisible: false,
      });
      return;
    }
    get().showIdle();
  },
  showIdle() {
    checkGeneration++;
    set({
      checking: false,
      update: null,
      status: t("Click to check"),
      button: t("Check now"),
      disabled: false,
      canInstall: false,
      sidebarVisible: false,
    });
  },
  showAvailable(nextUpdate) {
    const version = nextUpdate?.version ? `v${nextUpdate.version}` : null;
    set({
      update: nextUpdate,
      status: version
        ? t("Version {version} available").replace("{version}", version)
        : t("Update available"),
      button: nextUpdate?.fullInstaller ? t("Download update") : t("Download & install"),
      disabled: false,
      canInstall: true,
      sidebarVisible: true,
    });
  },
  async checkNow({ silent = false } = {}) {
    const state = get();
    if (!state.enabled) return null;
    if (state.checking || state.installing || state.installerReady) return state.update;
    const generation = ++checkGeneration;
    const beta = betaUpdatesEnabled();
    const current = () => generation === checkGeneration && get().enabled && beta === betaUpdatesEnabled();
    set({ checking: true, lastCheckMs: Date.now(), update: null, canInstall: false, sidebarVisible: false, disabled: true });
    if (!silent || state.canInstall) {
      set({
        status: t("Checking…"),
        button: t("Checking…"),
        disabled: true,
      });
    }
    try {
      const tauri = (globalThis as unknown as TauriGlobal).__TAURI__;
      let result: unknown = null;
      const invoke = tauri?.core?.invoke;
      const native = typeof invoke === "function";
      if (native) result = await invoke("check_desktop_update", { beta });
      else if (!beta && windowsChannel() !== "development" && typeof tauri?.updater?.check === "function") result = await tauri.updater.check();
      else throw new Error("Desktop updater is unavailable");
      if (!current()) return null;
      const update = result ? native ? {
        ...(result as UpdateInfo), nativeManaged: true,
        downloadAndInstall: () => invoke?.("install_desktop_update", { expectedVersion: (result as UpdateInfo).version, beta }),
      } : result as UpdateInfo : null;
      if (update) {
        get().showAvailable(update);
      } else {
        set({
          update: null,
          status: t("Up to date"),
          button: t("Check now"),
          disabled: false,
          canInstall: false,
          sidebarVisible: false,
        });
      }
      return update;
    } catch (error) {
      if (!current()) return null;
      set({
        update: null,
        status: t("Update check unavailable"),
        button: t("Check now"),
        disabled: false,
        canInstall: false,
        sidebarVisible: false,
      });
      if (!silent) get().logger.warn?.("[Updater] Check failed:", error);
      return null;
    } finally {
      if (generation === checkGeneration) set({ checking: false });
    }
  },
  async cancelDownload() {
    const { installerReady, canCancel, installing, update } = get();
    if (!canCancel && !(installerReady && !installing)) return;
    if (installerReady) set({ disabled: true, installing: true });
    try {
      const invoke = (globalThis as unknown as TauriGlobal).__TAURI__?.core?.invoke;
      if (!invoke) throw new Error("Desktop updater is unavailable");
      await invoke("cancel_desktop_update");
      if (installerReady) {
        set({ installerReady: false });
        get().showAvailable(update);
      }
    } catch (error) {
      get().logger.warn?.("[Updater] Cancel failed:", error);
      if (installerReady) set({ status: t("Could not discard the downloaded installer.") });
    } finally {
      if (installerReady) set({ disabled: false, installing: false });
    }
  },
  async installUpdate() {
    const state = get();
    if (!state.enabled || state.checking || state.installing) return;
    if (!state.update) {
      await get().checkNow();
      if (!get().update) return;
    }
    const selectedUpdate = get().update;

    set({
      installing: true,
      totalBytes: 0,
      downloadedBytes: 0,
      sidebarVisible: false,
      status: t("Preparing download…"),
      button: t("Installing…"),
      disabled: true,
    });

    const tauri = (globalThis as unknown as TauriGlobal).__TAURI__;
    if (selectedUpdate?.fullInstaller) {
      let unlisten: (() => void) | undefined;
      let cancelled = false;
      try {
        if (!tauri?.core?.invoke) throw new Error("Desktop updater is unavailable");
        if (state.installerReady) {
          set({ status: t("Closing Studio to install…") });
          await tauri.core.invoke("restart_desktop_after_update");
          return;
        }
        if (tauri.event) {
          unlisten = await tauri.event.listen("desktop-update-progress", ({ payload }) => {
            if (payload.phase === "downloading") {
              set({ canCancel: true, downloadedBytes: payload.downloaded, totalBytes: payload.total,
                status: formatProgress(payload.downloaded, payload.total) });
            } else if (payload.phase === "verifying") {
              set({ canCancel: false, status: t("Verifying installer…") });
            } else if (payload.phase === "cancelled") {
              cancelled = true;
            }
          });
        }
        const download = selectedUpdate.downloadAndInstall;
        if (!download) throw new Error("Desktop update download is unavailable");
        await download();
        set({ installerReady: true, status: t("Installer verified"), button: t("Install and exit"),
          disabled: false, canInstall: true, sidebarVisible: true });
      } catch (error) {
        get().logger.warn?.("[Updater] Update failed:", error);
        cancelled ||= String(error).includes("UPDATE_CANCELLED");
        let failureStatus = state.installerReady ? t("Install failed") : t("Download failed");
        const detail = String(error).replace(/^Error:\s*/, "").trim();
        if (detail === "Close other Studio instances before installing the update") {
          failureStatus = t("Another instance is using this Studio installation. Save your work there, exit that instance, then try again.");
        } else if (detail === "Windows update helper did not become ready") {
          failureStatus = t("The Windows update helper did not become ready. Try Install and exit again.");
        } else if (detail.includes("Start the installed copy")) failureStatus = t("Open the installed copy of Studio to update it.");
        else if (state.installerReady && detail) {
          failureStatus = `${t("Could not start the installer. Try Install and exit again.")} ${detail}`;
        }
        set({ status: cancelled ? t("Download cancelled") : failureStatus,
          button: state.installerReady ? t("Install and exit") : t("Download update"),
          disabled: false, canInstall: true, sidebarVisible: true });
      } finally {
        unlisten?.();
        set({ canCancel: false, installing: false });
      }
      return;
    }
    let updateLeaseHeld = false;
    let restartOnFailure = true;
    try {
      const update = get().update;
      if (typeof update?.downloadAndInstall !== "function") throw new Error("Updater API is unavailable");
      if (!update.nativeManaged) {
        const invoke = tauri?.core?.invoke;
        if (typeof invoke === "function") {
          await invoke("prepare_background_automation_worker_for_update");
          updateLeaseHeld = true;
        }
      }
        await update.downloadAndInstall(
          (rawEvent: unknown) => {
            const event = rawEvent as UpdateProgressEvent;
            if (event?.event === "Started") {
              const totalBytes = event.data?.contentLength || 0;
              set({
                totalBytes,
                downloadedBytes: 0,
                status: formatProgress(0, totalBytes),
                button: t("Installing…"),
                disabled: true,
              });
            } else if (event?.event === "Progress") {
              const downloadedBytes = get().downloadedBytes + (event.data?.chunkLength || 0);
              set({
                downloadedBytes,
                status: formatProgress(downloadedBytes, get().totalBytes),
                button: t("Installing…"),
                disabled: true,
              });
            } else if (event?.event === "Finished") {
              set({
                status: t("Installing…"),
                button: t("Installing…"),
                disabled: true,
              });
            }
          },
        );
      set({
        status: t("Installed. Relaunching…"),
        button: t("Relaunching…"),
        disabled: true,
      });
      const relaunch = tauri?.process?.relaunch;
      if (typeof relaunch === "function") await relaunch();
      else if (update.nativeManaged && tauri?.core?.invoke) await tauri.core.invoke("restart_desktop_after_update");
      else throw new Error("Tauri process plugin is unavailable");
      restartOnFailure = false;
    } catch (error) {
      get().logger.warn?.("[Updater] Install failed:", error);
      set({
        status: t("Install failed"),
        button: t("Check now"),
        disabled: false,
        update: null,
        canInstall: false,
        sidebarVisible: true,
      });
    } finally {
      if (updateLeaseHeld) {
        try {
          await tauri?.core?.invoke?.("finish_background_automation_worker_update", {
            restartOnFailure,
          });
        } catch (error) {
          get().logger.warn?.("[Updater] Could not release update lock:", error);
        }
      }
      set({ installing: false });
    }
  },
}));
