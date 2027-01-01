import { t } from "../../shared/i18n";
import type { SettingsStore } from "./store";
import type { AppUpdaterState } from "./updaterStore";

type VisibilityListener = (visible: boolean) => void;

export interface UpdateNoticeOptions {
  settingsPanel?: {
    openSettings?(tab?: string): void;
    observeUpdatesPage?(listener: VisibilityListener): () => void;
  } | null;
  notify?: (input: {
    title: string;
    action: { label: string; run: () => void };
  }) => unknown;
}

function isDismissible(notice: unknown): notice is { dismiss(): void } {
  return typeof notice === "object" && notice !== null && "dismiss" in notice && typeof notice.dismiss === "function";
}

export function observeUpdatesPage(store: SettingsStore, listener: VisibilityListener) {
  // Both panel modes remember their last tab when the user leaves Settings.
  const visible = (s: ReturnType<SettingsStore["getState"]>) =>
    (s.open || s.embedded) && s.activeTab === "updates";
  listener(visible(store.getState()));
  return store.subscribe((next, previous) => {
    if (visible(next) !== visible(previous)) listener(visible(next));
  });
}

export function createUpdateNotice({ settingsPanel, notify }: UpdateNoticeOptions) {
  const seen = new Set<string>();
  let reading = false;
  let active: { version: string; dismiss: () => void } | undefined;

  function clear() {
    const previous = active;
    active = undefined;
    previous?.dismiss();
  }

  const stop = settingsPanel?.observeUpdatesPage?.((visible) => {
    reading = visible;
    if (visible) clear();
  });

  function sync({ mode, update }: Pick<AppUpdaterState, "mode" | "update">) {
    const version = update?.version;
    if (mode === "manual" || active?.version !== version) clear();
    if (!version || !notify || mode === "manual" || seen.has(version)) return;
    // The inline result already informs the reader, including on a late response.
    seen.add(version);
    if (reading) return;
    const notice = notify({
      title: t("Version {version} available").replace("{version}", `v${version}`),
      action: { label: t("Software updates"), run: () => settingsPanel?.openSettings?.("updates") },
    });
    if (isDismissible(notice)) active = { version, dismiss: () => notice.dismiss() };
  }

  return {
    sync,
    dispose() {
      stop?.();
      clear();
    },
  };
}
