import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { matchesSearchTerms, prepareSearchQuery } from "../../shared/catalog-search";
import { t } from "../../shared/i18n";
import { PluginUpgradeReview, useUpgradeFavorites, type UpgradeCandidate } from "./PluginUpgradeReview";
import { PluginCatalog } from "./PluginCatalog";
import { LocalPluginActivationCard, type InstalledToolActions } from "./LocalPluginActivationCard";
import { SignedPluginPreviewCard, type SignedPluginPreview } from "./SignedPluginPreviewCard";
import {
  friendlyPluginError,
  helpPageForPlugin,
  isStalePluginActivationReview,
  isStalePluginPackagePreview,
  MANAGER_FILTERS,
  type ManagedPlugin,
  type PluginActivationReview,
  type PluginInstallReceipt,
  matchesFilter,
  type PluginManagerFilter,
} from "./pluginManagerLogic";

export interface PluginManagerRegistry {
  list(): ManagedPlugin[];
  diagnostics?(): Array<{ package: string; message: string }>;
  setEnabled?(id: string, enabled: boolean): Promise<unknown>;
  setPermission?(id: string, name: string, granted: boolean): Promise<unknown>;
  activateReviewed?(id: string, review: PluginActivationReview, grants: string[]): Promise<{ settingsLoaded: boolean }>;
  setScene?(sceneId: string): Promise<unknown>;
  reload?(): Promise<unknown>;
  uninstall?(id: string): Promise<unknown>;
}

type ActivationSetup = {
  receipt: PluginInstallReceipt;
  scope: string;
  phase: "loading" | "failed" | "ready";
  focusOnMount: boolean;
  recoveryReason?: "enabled" | "stale-review";
  activationError?: { sceneRevision: string; message: string };
};

export interface DeveloperPluginPreview extends UpgradeCandidate {
  sourcePath: string;
  contentSha256: string;
  name: string;
  publisher: string;
}

function ActionButton({
  label,
  variant = "ui-button--ghost",
  disabled,
  title,
  busy,
  onClick,
  ariaPressed,
  ...rest
}: {
  label: string;
  variant?: string;
  disabled?: boolean;
  title?: string;
  busy?: boolean;
  onClick?: React.MouseEventHandler<HTMLButtonElement>;
  ariaPressed?: boolean | "false" | "mixed" | "true";
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      className={`ui-button ui-button--sm ${variant}`}
      disabled={disabled || busy}
      title={title}
      onClick={onClick}
      aria-pressed={ariaPressed}
      {...rest}
    >
      {label}
    </button>
  );
}

export function PluginManagerViewApp({
  registry,
  canManagePlugins = true,
  getTarget,
  notify,
  renderIcon,
  selectDeveloperPlugin,
  installDeveloperPlugin,
  selectSignedPlugin,
  installSignedPlugin,
  installedTools,
  rollbackSignedPlugin,
  revokePublisher,
  initialFilter = "installed",
  onFilterChange,
  confirmUninstall,
  confirmPublisher,
  openHelp,
}: {
  registry: PluginManagerRegistry;
  canManagePlugins?: boolean;
  getTarget?(): { sceneId?: string; workspaceId?: string } | null;
  notify?(message: string): void;
  renderIcon?(icon: string | undefined): HTMLElement;
  selectDeveloperPlugin?: (() => Promise<DeveloperPluginPreview | null | undefined>) | null;
  installDeveloperPlugin?: ((sourcePath: string, contentSha256: string) => Promise<PluginInstallReceipt | null | undefined>) | null;
  selectSignedPlugin?: (() => Promise<SignedPluginPreview | null | undefined>) | null;
  installSignedPlugin?:
    | ((packagePath: string, manifestSha256: string, requireConfirmation: boolean) => Promise<PluginInstallReceipt | null | undefined>)
    | null;
  installedTools?: InstalledToolActions;
  rollbackSignedPlugin?: ((id: string, version: string) => Promise<unknown>) | null;
  revokePublisher?: ((publisherKeyId: string) => Promise<unknown>) | null;
  initialFilter?: PluginManagerFilter;
  onFilterChange?(filter: PluginManagerFilter): void;
  confirmUninstall?(message: string): boolean | Promise<boolean>;
  confirmPublisher?(message: string): boolean | Promise<boolean>;
  /** Open the Help center page that explains this plugin (when available). */
  openHelp?(pageId: string): void;
}) {
  const [activeFilter, setActiveFilter] = useState<PluginManagerFilter>(initialFilter);
  const [query, setQuery] = useState("");
  const [developerPreview, setDeveloperPreview] = useState<DeveloperPluginPreview | null>(null);
  const [signedPreview, setSignedPreview] = useState<SignedPluginPreview | null>(null);
  const [stalePreview, setStalePreview] = useState<DeveloperPluginPreview | SignedPluginPreview | null>(null);
  const [installFailure, setInstallFailure] = useState<{ preview: DeveloperPluginPreview | SignedPluginPreview; message: string } | null>(null);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [activation, setActivation] = useState<ActivationSetup | null>(null);
  const [deferred, setDeferred] = useState(false);
  const pageHeading = useRef<HTMLElement>(null);
  const catalogSearch = useRef<HTMLInputElement>(null);
  const packageReview = useRef<HTMLElement>(null);
  const packageLauncher = useRef<HTMLButtonElement>(null);
  const recoveryCard = useRef<HTMLElement>(null);
  const retryAction = useRef<HTMLButtonElement>(null);
  const refreshRequest = useRef<ActivationSetup | null>(null);
  const activeSetup = activation?.scope === scopeKey() ? activation : null;
  const installBusy = Boolean(busy["preview-local"] || busy["preview-signed"] || busy["install-local"] ||
    busy["install-signed"] || activeSetup?.phase === "loading");
  const localInstallError = installFailure?.preview === developerPreview ? installFailure.message : undefined;
  const signedInstallError = installFailure?.preview === signedPreview ? installFailure.message : undefined;
  const pickingLocal = Boolean(busy["preview-local"] && !developerPreview);
  const pickingSigned = Boolean(busy["preview-signed"] && !signedPreview);
  const selectedPlugin = activeSetup?.phase === "ready"
    ? registry.list().find((plugin) => plugin.id === activeSetup.receipt.pluginId &&
      plugin.activationReview?.packageRevision === activeSetup.receipt.packageRevision)
    : undefined;

  useLayoutEffect(() => {
    if (activeSetup?.phase !== "failed" || !activeSetup.focusOnMount) return;
    const owner = recoveryCard.current?.ownerDocument;
    if (owner && owner.activeElement === owner.body) retryAction.current?.focus({ preventScroll: true });
  }, [activeSetup]);

  const showActivation = (receipt: PluginInstallReceipt, trigger: HTMLButtonElement) => {
    setDeferred(false);
    void readInstalledSetup({ receipt, scope: scopeKey(), phase: "loading", focusOnMount: false }, trigger);
  };

  const setBusyKey = (key: string, value: boolean) => {
    setBusy((current) => ({ ...current, [key]: value }));
  };

  const sceneId = getTarget?.()?.sceneId ?? "programming";

  function scopeKey() {
    const target = getTarget?.();
    return JSON.stringify([target?.sceneId ?? "programming", target?.workspaceId ?? null]);
  }
  async function readInstalledSetup(setup: ActivationSetup, trigger?: HTMLButtonElement) {
    if (scopeKey() !== setup.scope || !pageHeading.current?.isConnected ||
      refreshRequest.current?.receipt === setup.receipt) return;

    const reading: ActivationSetup = { ...setup, phase: "loading" };
    refreshRequest.current = reading;
    setActivation(reading);
    let phase: "ready" | "failed" = "ready";
    try {
      if (await registry.setScene?.(sceneId) === false) phase = "failed";
    } catch {
      phase = "failed";
    }
    if (refreshRequest.current !== reading) return;
    refreshRequest.current = null;
    const heading = pageHeading.current;
    if (!heading?.isConnected) return;
    if (scopeKey() !== reading.scope) {
      setActivation(current => current === reading ? null : current);
      return;
    }

    const owner = heading.ownerDocument;
    const focusOnMount = owner.activeElement === trigger || recoveryCard.current?.contains(owner.activeElement) === true ||
      (setup.phase === "loading" && owner.activeElement === owner.body);
    setActivation(current => current === reading ? { ...reading, phase, focusOnMount } : current);
  }

  const completeInstall = async (receipt: PluginInstallReceipt, scope: string, closePreview: () => void) => {
    closePreview();
    if (scopeKey() !== scope) return;
    setDeferred(false);
    await readInstalledSetup({ receipt, scope, phase: "loading", focusOnMount: false });
  };
  const installedPlugins = registry.list();
  const candidate = developerPreview ?? signedPreview;
  const existing = candidate ? installedPlugins.find(plugin => plugin.id === candidate.pluginId) : undefined;
  const entries = useUpgradeFavorites(existing && candidate ? candidate : undefined, installedTools?.favorites);
  const checkingFavorites = entries === undefined;
  const categoryPlugins = installedPlugins.filter((plugin) => matchesFilter(plugin, activeFilter));
  const searchTerms = prepareSearchQuery(query);
  const plugins = categoryPlugins.filter((plugin) =>
    matchesSearchTerms(searchTerms, [
      plugin.id,
      plugin.name,
      t(plugin.name),
      plugin.description,
      t(plugin.description),
      plugin.publisher,
      plugin.version,
      ...(plugin.capabilities ?? []).flatMap((capability) => [
        capability.id,
        capability.title,
        capability.title ? t(capability.title) : undefined,
        capability.description,
        capability.description ? t(capability.description) : undefined,
      ]),
    ]),
  );

  function reportSettingsRefresh(result: unknown) {
    if (result && typeof result === "object" && "settingsLoaded" in result && result.settingsLoaded === false) {
      notify?.(t("The change was saved, but plugin settings could not be refreshed. Reload plugins before making more changes."));
    }
  }

  const runAction = async (key: string, action: () => Promise<unknown>) => {
    setBusyKey(key, true);
    try {
      await action();
    } catch (error) {
      notify?.(friendlyPluginError(error));
    } finally {
      setBusyKey(key, false);
    }
  };

  function selectPackage(kind: "local" | "signed", origin?: HTMLButtonElement) {
    if (installBusy || busy.activation) return;
    if (origin) {
      setDeveloperPreview(null);
      setSignedPreview(null);
      setStalePreview(null);
      setInstallFailure(null);
    }
    const scope = scopeKey();
    void runAction(`preview-${kind}`, async () => {
      const current = () => scopeKey() === scope && pageHeading.current?.isConnected;
      const owner = origin?.ownerDocument;
      let ownsFocus = Boolean(origin && owner?.activeElement === origin);
      const loseFocus = (event: Event) => {
        if (event.target !== origin) ownsFocus = false;
      };
      if (ownsFocus && owner) {
        owner.addEventListener("focusin", loseFocus);
        owner.addEventListener("pointerdown", loseFocus, true);
      }
      const canRestore = () => ownsFocus && owner &&
        (owner.activeElement === origin || owner.activeElement === owner.body);
      try {
        if (kind === "local") {
          const preview = await selectDeveloperPlugin?.();
          if (preview && current()) showReview(() => setDeveloperPreview(preview));
        } else {
          const preview = await selectSignedPlugin?.();
          if (preview && current()) showReview(() => setSignedPreview(preview));
        }
      } finally {
        owner?.removeEventListener("focusin", loseFocus);
        owner?.removeEventListener("pointerdown", loseFocus, true);
        if (current() && canRestore() && owner && owner.activeElement === owner.body) origin?.focus();
      }
      function showReview(show: () => void) {
        if (origin) packageLauncher.current = origin;
        const accept = () => { show(); setStalePreview(null); };
        if (!canRestore()) {
          accept();
          return;
        }
        flushSync(accept);
        if (canRestore()) packageReview.current?.focus();
      }
    });
  }

  function cancelPackageReview(clear: () => void) {
    const review = packageReview.current;
    if (review?.contains(review.ownerDocument.activeElement)) packageLauncher.current?.focus();
    packageLauncher.current = null;
    setInstallFailure(null);
    clear();
  }

  async function installReviewedPackage(
    preview: DeveloperPluginPreview | SignedPluginPreview, scope: string,
    install: () => Promise<PluginInstallReceipt | null | undefined>,
    close: () => void,
  ) {
    setInstallFailure(null);
    let receipt: PluginInstallReceipt | null | undefined;
    try {
      receipt = await install();
    } catch (error) {
      if (scopeKey() !== scope || !pageHeading.current?.isConnected) return;
      if (isStalePluginPackagePreview(error)) setStalePreview(preview);
      else setInstallFailure({ preview, message: friendlyPluginError(error) });
      return;
    }
    if (receipt) await completeInstall(receipt, scope, close);
  }

  function closeSetup(pluginId: string, origin?: HTMLButtonElement) {
    if (!origin || origin.ownerDocument.activeElement !== origin) {
      setActivation(null);
      return;
    }
    flushSync(() => setActivation(null));
    const review = [...(pageHeading.current?.parentElement?.querySelectorAll<HTMLButtonElement>("button[data-review-plugin-id]") ?? [])]
      .find(button => button.dataset.reviewPluginId === pluginId && !button.disabled);
    (review ?? catalogSearch.current)?.focus();
  }

  const renderCard = (plugin: ManagedPlugin) => {
    const isDeveloperOrSigned = plugin.origin === "developer" || plugin.origin === "signed";
    const helpPage = helpPageForPlugin(plugin.id);
    const activationReview = plugin.activationReview;
    const awaitingSettings = activeSetup?.recoveryReason && activeSetup.phase !== "ready" &&
      activeSetup.receipt.pluginId === plugin.id && activeSetup.receipt.packageRevision === activationReview?.packageRevision;
    const permissions = [
      ...(plugin.permissionDetails?.required ?? []),
      ...(plugin.permissionDetails?.optional ?? []),
    ];
    return (
      <article className="ui-card plugin-manager-card" key={plugin.id}>
        <span
          className="plugin-manager-icon"
          ref={(element) => {
            if (element) {
              element.replaceChildren();
              if (renderIcon) element.append(renderIcon(plugin.icon));
            }
          }}
        />
        <div className="plugin-manager-copy">
          <strong>{t(plugin.name)}</strong>
          <span className="ui-badge plugin-manager-origin">
            {t(
              plugin.origin === "developer"
                ? "Developer"
                : plugin.origin === "signed"
                  ? "Signed"
                  : "Built-in",
            )}
          </span>
          {plugin.version && (
            <span className="ui-badge" data-plugin-version={plugin.version}>
              v{plugin.version}
            </span>
          )}
          {activationReview && !plugin.enabled && !awaitingSettings ? (
            <span className="ui-badge">{t(plugin.permissionDetails?.required?.some(({ name }) => !plugin.permissions?.[name])
              ? "Permission required" : "Disabled")}</span>
          ) : null}
          <code>{plugin.id}</code>
          <p>{t(plugin.description)}</p>
        </div>
        <div className="plugin-manager-card-actions">
          {helpPage && openHelp ? (
            <ActionButton
              label={t("Usage guide")}
              variant="ui-button--ghost"
              onClick={() => openHelp(helpPage)}
            />
          ) : null}
          {!plugin.enabled && activationReview && registry.activateReviewed ? (
            <ActionButton
              label={t("Review and enable")}
              data-review-plugin-id={plugin.id}
              disabled={!canManagePlugins || installBusy || awaitingSettings || Boolean(busy.activation)}
              onClick={event => showActivation({ pluginId: plugin.id, packageRevision: activationReview.packageRevision }, event.currentTarget)}
            />
          ) : (
          <ActionButton
            label={t(plugin.core ? "Required" : plugin.enabled ? "Enabled" : "Disabled")}
            variant={plugin.enabled ? "ui-button--secondary" : "ui-button--ghost"}
            disabled={plugin.core || !canManagePlugins || awaitingSettings || Boolean(busy.activation)}
            busy={Boolean(busy[`toggle-${plugin.id}`])}
            ariaPressed={Boolean(plugin.enabled)}
            onClick={() => {
              void runAction(`toggle-${plugin.id}`, async () => {
                const scope = scopeKey();
                const result = await registry.setEnabled?.(plugin.id, !plugin.enabled);
                if (scopeKey() === scope && pageHeading.current?.isConnected) reportSettingsRefresh(result);
              });
            }}
          />
          )}
          {isDeveloperOrSigned ? (
            <ActionButton
              label={t("Uninstall")}
              variant="ui-button--danger"
              disabled={!canManagePlugins || Boolean(busy.activation)}
              busy={Boolean(busy[`uninstall-${plugin.id}`])}
              onClick={async () => {
                if (
                  !(await confirmUninstall?.(
                    `${t("Uninstall")} ${t(plugin.name)}? ${t(
                      "Plugin data will be preserved for a future reinstall.",
                    )}`,
                  ))
                ) {
                  return;
                }
                void runAction(`uninstall-${plugin.id}`, async () => {
                  await registry.uninstall?.(plugin.id);
                  notify?.(
                    `${t("Uninstalled")} ${t(plugin.name)}; ${t("Plugin data was preserved")}`,
                  );
                });
              }}
            />
          ) : null}
          {plugin.origin === "signed"
            ? (plugin.retainedVersions ?? []).map((version) => (
                <ActionButton
                  label={`${t("Rollback")} ${version}`}
                  variant="ui-button--ghost"
                  disabled={!canManagePlugins || typeof rollbackSignedPlugin !== "function"}
                  busy={Boolean(busy[`rollback-${plugin.id}-${version}`])}
                  key={version}
                  onClick={async () => {
                    if (
                      !(await confirmPublisher?.(
                        `${t("Rollback")} ${t(plugin.name)} → ${version}?`,
                      ))
                    ) {
                      return;
                    }
                    void runAction(`rollback-${plugin.id}-${version}`, async () => {
                      await rollbackSignedPlugin?.(plugin.id, version);
                      await registry.setScene?.(sceneId);
                      notify?.(`${t("Rolled back")} ${t(plugin.name)} → ${version}`);
                    });
                  }}
                />
              ))
            : null}
          {plugin.origin === "signed" ? (
            <ActionButton
              label={t("Revoke publisher")}
              variant="ui-button--danger"
              disabled={
                !canManagePlugins || !plugin.publisherKeyId || typeof revokePublisher !== "function"
              }
              busy={Boolean(busy[`revoke-${plugin.id}`])}
              onClick={async () => {
                if (
                  !(await confirmPublisher?.(
                    `${t("Revoke publisher")} ${plugin.publisher}?\n${t(
                      "Key fingerprint",
                    )}: ${plugin.publisherKeyId}`,
                  ))
                ) {
                  return;
                }
                void runAction(`revoke-${plugin.id}`, async () => {
                  await revokePublisher?.(plugin.publisherKeyId as string);
                  await registry.setScene?.(sceneId);
                  notify?.(`${t("Publisher revoked")}: ${plugin.publisher}`);
                });
              }}
            />
          ) : null}
        </div>
        {permissions.length > 0 ? (
          <div className="plugin-manager-permissions">
            <strong>{t("Permissions")}</strong>
            {permissions.map((permission) => {
              const granted = plugin.permissions?.[permission.name] === true;
              const actionKey = `permission-${plugin.id}-${permission.name}`;
              const pending = Boolean(busy[actionKey]);
              return (
                <div className="plugin-manager-permission" key={permission.name}>
                  <span title={t(permission.reason ?? "")}>{permission.name}</span>
                  <ActionButton
                    label={t(granted ? "Allowed" : "Denied")}
                    variant="ui-button--ghost"
                    disabled={!canManagePlugins || awaitingSettings || Boolean(busy.activation)}
                    aria-busy={pending || undefined}
                    aria-disabled={pending || undefined}
                    ariaPressed={granted}
                    onClick={() => {
                      if (pending) return;
                      void runAction(actionKey, async () => {
                        const scope = scopeKey();
                        const result = await registry.setPermission?.(plugin.id, permission.name, !granted);
                        if (scopeKey() === scope && pageHeading.current?.isConnected) reportSettingsRefresh(result);
                      });
                    }}
                  />
                </div>
              );
            })}
          </div>
        ) : null}
      </article>
    );
  };

  const diagnostics = registry.diagnostics?.() ?? [];

  return (
    <>
      <section ref={pageHeading} className="plugin-main-hero">
        <span className="plugin-main-kicker">{t("Plugins")}</span>
        <h1>{t("Plugin Manager")}</h1>
        <p>
          {t(
            "Install plugins, manage permissions, and enable the tools you need.",
          )}
        </p>
        {!canManagePlugins ? (
          <p>{t("Plugin management is available in the desktop app.")}</p>
        ) : null}
      </section>
      <div className="plugin-manager-actions">
        <ActionButton
          label={t("Install local plugin")}
          variant="ui-button--primary"
          disabled={!canManagePlugins || (installBusy && !pickingLocal) || Boolean(busy.activation) || typeof selectDeveloperPlugin !== "function" || typeof installDeveloperPlugin !== "function"}
          title={
            typeof selectDeveloperPlugin !== "function" || typeof installDeveloperPlugin !== "function"
              ? t("Local plugin installation is available in the desktop application.")
              : undefined
          }
          aria-busy={pickingLocal || undefined}
          aria-disabled={pickingLocal || undefined}
          onClick={(event) => selectPackage("local", event.currentTarget)}
        />
        <ActionButton
          label={t("Install signed package")}
          variant="ui-button--secondary"
          disabled={
            !canManagePlugins || (installBusy && !pickingSigned) || Boolean(busy.activation) ||
            typeof selectSignedPlugin !== "function" ||
            typeof installSignedPlugin !== "function"
          }
          aria-busy={pickingSigned || undefined}
          aria-disabled={pickingSigned || undefined}
          onClick={(event) => selectPackage("signed", event.currentTarget)}
        />
        <ActionButton
          label={t("Refresh")}
          variant="ui-button--secondary"
          disabled={!canManagePlugins || installBusy || Boolean(busy.activation)}
          busy={Boolean(busy.refresh)}
          onClick={() => {
            void runAction("refresh", async () => {
              await registry.reload?.();
              notify?.(t("Plugin registry refreshed"));
            });
          }}
        />
      </div>
      {developerPreview ? (
        <section ref={packageReview} tabIndex={-1} className="ui-card plugin-manager-preview" aria-label={t("Review local plugin")}>
          <strong>{t("Review local plugin")}</strong>
          <p>{`${developerPreview.name} · ${developerPreview.version} · ${developerPreview.publisher}`}</p>
          <p><code>{developerPreview.pluginId}</code></p>
          <p>{`${t("Declared tools")}: ${developerPreview.capabilityCount}`}</p>
          <p>{`${t("Permissions")}: ${developerPreview.permissions.length ? developerPreview.permissions.join(", ") : t("No permissions requested")}`}</p>
          <PluginUpgradeReview preview={developerPreview} installed={existing} entries={entries} />
          <p>{t("Unsigned development package. Review its permissions after installing.")}</p>
          {stalePreview === developerPreview ? <p role="alert">{t("The plugin package changed after preview. Select it again.")}</p>
            : localInstallError ? <p role="alert"><strong>{t("Install failed")}</strong> <span>{localInstallError}</span></p> : null}
          <div className="plugin-manager-preview-actions">
            <ActionButton
              label={t(stalePreview === developerPreview ? "Select plugin package again" : localInstallError ? "Try again" : "Install reviewed plugin")}
              variant="ui-button--primary"
              aria-disabled={installBusy || checkingFavorites || undefined}
              aria-busy={installBusy || checkingFavorites || undefined}
              onClick={() => {
                if (installBusy || checkingFavorites) return;
                if (stalePreview === developerPreview) return selectPackage("local");
                void runAction("install-local", () => installReviewedPackage(developerPreview, scopeKey(),
                  async () => installDeveloperPlugin?.(developerPreview.sourcePath, developerPreview.contentSha256),
                  () => setDeveloperPreview(null)));
              }}
            />
            <ActionButton label={t("Cancel")} disabled={installBusy} onClick={() => cancelPackageReview(() => setDeveloperPreview(null))} />
          </div>
        </section>
      ) : null}
      {signedPreview ? (
        <SignedPluginPreviewCard
          cardRef={packageReview}
          preview={signedPreview}
          installed={existing}
          entries={entries}
          busy={installBusy}
          installError={signedInstallError}
          onCancel={() => cancelPackageReview(() => setSignedPreview(null))}
          onReselect={stalePreview === signedPreview ? () => selectPackage("signed") : undefined}
          onInstall={() => {
            void runAction("install-signed", async () => {
              const scope = scopeKey();
              const permissionSummary = signedPreview.permissions.length
                ? signedPreview.permissions.join(", ")
                : t("No permissions requested");
              if (
                !signedPreview.trusted &&
                !(await confirmPublisher?.(
                  `${t("Trust publisher")} ${signedPreview.publisher}?\n${t(
                    "Key fingerprint",
                  )}: ${signedPreview.publisherKeyId}\n${t("Permissions")}: ${permissionSummary}`,
                ))
              ) {
                return;
              }
              if (scopeKey() !== scope) return;
              await installReviewedPackage(signedPreview, scope,
                async () => installSignedPlugin?.(signedPreview.packagePath, signedPreview.manifestSha256, !signedPreview.trusted),
                () => setSignedPreview(null));
            });
          }}
        />
      ) : null}
      {activeSetup && activeSetup.phase !== "ready" ? (
        <section ref={recoveryCard} className="ui-card plugin-manager-preview" aria-label={t("Plugin installation status")}>
          <code>{activeSetup.receipt.pluginId}</code>
          {activeSetup.phase === "loading" ? (
            <p role="status">{t("Loading plugin settings…")}</p>
          ) : (
            <p role="alert">{t(activeSetup.recoveryReason === "stale-review"
              ? "Plugin or permissions changed. Review them again."
              : activeSetup.recoveryReason === "enabled"
                ? "Plugin enabled. Its settings could not be loaded."
                : "Plugin installed. Its settings could not be loaded.")}</p>
          )}
          <div className="plugin-manager-preview-actions">
            <button ref={retryAction} type="button" className="ui-button ui-button--secondary ui-button--sm"
              aria-disabled={activeSetup.phase === "loading" || undefined}
              onClick={() => { if (activeSetup.phase === "failed") void readInstalledSetup(activeSetup); }}>
              {t("Reload plugin settings")}
            </button>
            {activeSetup.recoveryReason !== "enabled" && <ActionButton label={t("Close")} onClick={() => setActivation(null)} />}
          </div>
        </section>
      ) : activeSetup && selectedPlugin?.activationReview ? (
        <LocalPluginActivationCard
          key={JSON.stringify([scopeKey(), selectedPlugin.id, selectedPlugin.activationReview.packageRevision])}
          plugin={selectedPlugin}
          focusOnMount={activeSetup.focusOnMount}
          deferred={deferred}
          busy={Boolean(busy.activation)}
          activationError={activeSetup.activationError?.sceneRevision === selectedPlugin.activationReview.sceneRevision
            ? activeSetup.activationError.message
            : undefined}
          installedTools={installedTools}
          onError={(error) => notify?.(friendlyPluginError(error))}
          onClose={(origin) => closeSetup(selectedPlugin.id, origin)}
          onDefer={() => {
            setDeferred(true);
            setActivation(current => current === activeSetup ? { ...current, activationError: undefined } : current);
          }}
          onResume={() => setDeferred(false)}
          onActivate={canManagePlugins && registry.activateReviewed ? (grants, setupCard) => {
            const review = selectedPlugin.activationReview;
            if (!review) return;
            const attempt = { ...activeSetup, activationError: undefined };
            const currentScope = () => scopeKey() === attempt.scope && pageHeading.current?.isConnected;
            setActivation(attempt);
            void runAction("activation", async () => {
              let recoveryReason: ActivationSetup["recoveryReason"];
              try {
                const result = await registry.activateReviewed?.(selectedPlugin.id, review, grants);
                if (result?.settingsLoaded === false) recoveryReason = "enabled";
              } catch (error) {
                if (!isStalePluginActivationReview(error)) {
                  if (currentScope()) {
                    const activationError = { sceneRevision: review.sceneRevision, message: friendlyPluginError(error) };
                    setActivation(current => current === attempt ? { ...current, activationError } : current);
                  }
                  return;
                }
                recoveryReason = "stale-review";
              }
              if (!recoveryReason || !currentScope()) return;
              const focusOnMount = setupCard?.contains(setupCard.ownerDocument.activeElement) === true;
              setActivation(current => current === attempt ? {
                ...current, phase: "failed", recoveryReason, focusOnMount,
              } : current);
            });
          } : undefined}
        />
      ) : activeSetup ? <p role="status">{t("Plugin or permissions changed. Review them again.")}</p> : null}
      <div className="plugin-manager-filters" role="tablist" aria-label={t("Plugin filters")}>
        {MANAGER_FILTERS.map((filter) => (
          <button
            type="button"
            className="ui-button ui-button--sm ui-button--ghost"
            role="tab"
            aria-selected={filter.id === activeFilter}
            data-plugin-filter={filter.id}
            key={filter.id}
            onClick={() => {
              setActiveFilter(filter.id);
              flushSync(() => {});
              onFilterChange?.(filter.id);
            }}
          >
            {t(filter.label)}
          </button>
        ))}
      </div>
      <div className="plugin-manager-search">
        <label htmlFor="plugin-manager-search">{t("Search plugins and tools")}</label>
        <input
          id="plugin-manager-search"
          ref={catalogSearch}
          className="ui-input"
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t("Search names, capabilities or publishers")}
        />
        <span className="plugin-manager-search-count" role="status" aria-live="polite">
          {`${plugins.length} / ${categoryPlugins.length}`}
        </span>
      </div>
      <PluginCatalog key={`${activeFilter}:${query}`} plugins={plugins} renderCard={renderCard} empty={(
          <p className="plugin-manager-empty">
            {t(
              searchTerms.length ? "No matching plugins or tools." : "No plugins in this category.",
            )}
          </p>
        )} />
      {diagnostics.length > 0 ? (
        <section className="ui-card plugin-manager-diagnostics">
          <strong>{t("Rejected developer packages")}</strong>
          {diagnostics.map((diagnostic) => (
            <p key={`${diagnostic.package}-${diagnostic.message}`}>
              {`${diagnostic.package}: ${diagnostic.message}`}
            </p>
          ))}
        </section>
      ) : null}
    </>
  );
}
