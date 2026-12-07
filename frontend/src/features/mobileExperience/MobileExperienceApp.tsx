import { createPortal } from "react-dom";
import type { StoreApi, UseBoundStore } from "zustand";
import { t } from "../../shared/i18n";

export type MobileConnectionState = "offline" | "reconnecting" | "stalled" | "connected";

export interface MobileExperienceStore {
  connectionState: MobileConnectionState;
  connectionMessage: string;
  modeVisible: boolean;
  retryVisible: boolean;
  installVisible: boolean;
  installIos: boolean;
  installTitle: string;
  installHint: string;
  installButtonLabel: string;
  dismissLabel: string;
}

export type MobileExperienceStoreHook = UseBoundStore<
  StoreApi<MobileExperienceStore>
>;

export function MobileExperienceApp({
  store,
  connectionSlot,
  onRetry,
  onInstall,
  onDismiss,
}: {
  store: MobileExperienceStore;
  connectionSlot: HTMLElement | null;
  onRetry(): void;
  onInstall(): void;
  onDismiss(): void;
}) {
  const retryLabel = t("Retry");
  const connectionStatus = (
    <div className="mobile-connection-status" data-state={store.connectionState}>
      <span id="mobile-connection-message" className="mobile-connection-message" role="status" aria-live="polite">
        {store.connectionMessage}
      </span>
      <span
        className="mobile-connection-mode"
        hidden={!store.modeVisible}
        role="img"
        aria-label={t("Direct connection")}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M13 2 3 14h7l-1 8 10-12h-7l1-8z" />
        </svg>
      </span>
      <button
        type="button"
        className="ui-icon-button ui-icon-button--secondary mobile-connection-retry"
        hidden={!store.retryVisible}
        aria-label={retryLabel}
        aria-describedby="mobile-connection-message"
        title={retryLabel}
        onClick={onRetry}
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7" />
        </svg>
      </button>
    </div>
  );
  return (
    <>
      {connectionSlot ? createPortal(connectionStatus, connectionSlot) : connectionStatus}
      <aside
        className="mobile-install-card"
        hidden={!store.installVisible}
        aria-labelledby="mobile-install-title"
      >
        <div className="mobile-install-copy">
          <strong id="mobile-install-title">{store.installTitle}</strong>
          <span>{store.installHint}</span>
        </div>
        <div className="mobile-install-actions">
          <button type="button" className="ui-button ui-button--primary ui-button--sm" onClick={onInstall}>
            {store.installButtonLabel}
          </button>
          <button type="button" className="ui-button ui-button--ghost ui-button--sm" onClick={onDismiss}>
            {store.dismissLabel}
          </button>
        </div>
      </aside>
    </>
  );
}

export function MobileExperienceBridge({
  store,
  connectionSlot,
  onRetry,
  onInstall,
  onDismiss,
}: {
  store: MobileExperienceStoreHook;
  connectionSlot: HTMLElement | null;
  onRetry(): void;
  onInstall(): void;
  onDismiss(): void;
}) {
  const state = store((value) => value);
  return (
    <MobileExperienceApp
      store={state}
      connectionSlot={connectionSlot}
      onRetry={onRetry}
      onInstall={onInstall}
      onDismiss={onDismiss}
    />
  );
}
