import { type KeyboardEvent, useEffect } from "react";
import type { Root } from "react-dom/client";
import { FirstRunGuide } from "../../shared/FirstRunGuide";
import { t } from "../../shared/i18n";
import { mountPluginSurface } from "../../shared/reactMount.js";
import { formatTime } from "./watchLogic";
import { createWatchStore, type WatchOptions, type WatchStore } from "./watchStore";

export type WatchAppApi = {
  renderNavigation(container: HTMLElement): void;
  renderContent(container: HTMLElement): void;
  deactivate(): void;
  destroy(): void;
  handlesCommand(commandId: string): boolean;
  executeCommand(): void;
  refresh(): Promise<void>;
  setTarget(): Promise<void>;
};

function WatchNav() {
  return <nav className="watch-nav" aria-label={t("Web Watch")} />;
}

type WatchViewOptions = {
  confirmDelete?: (message: string) => boolean | undefined | Promise<boolean>;
  sandboxed?: boolean;
};

function submitFromKeyboard(event: KeyboardEvent, submit: () => void) {
  if (
    event.key === "Enter" &&
    event.target instanceof HTMLInputElement &&
    !event.nativeEvent.isComposing &&
    event.nativeEvent.keyCode !== 229
  ) {
    event.preventDefault();
    submit();
  }
}

export function WatchMain({
  store,
  confirmDelete = (message) => globalThis.confirm?.(message),
  sandboxed = false,
}: { store: WatchStore } & WatchViewOptions) {
  const items = store((state) => state.items);
  const networkAllowed = store((state) => state.networkAllowed);
  const accessDenied = store((state) => state.accessDenied);
  const results = store((state) => state.results);
  const busy = store((state) => state.busy);
  const checking = store((state) => state.checking);
  const error = store((state) => state.error);
  const draftName = store((state) => state.draftName);
  const draftUrl = store((state) => state.draftUrl);
  const editingId = store((state) => state.editingId);
  const add = () => void store.getState().add();
  const save = () => void store.getState().saveEdit();

  useEffect(() => {
    void store.getState().load();
  }, [store]);

  return (
    <div className="watch-main">
      <header className="watch-header">
        <h1>{t("Web Watch")}</h1>
        <p>{t("Detect when public web pages change with content hash checks.")}</p>
      </header>

      {networkAllowed && (
        <FirstRunGuide
          storageKey="watch"
          storage={sandboxed ? null : undefined}
          title={t("Watch pages for changes")}
          steps={[
            t("Add a public web page you care about."),
            t("Check it to capture the current content."),
            t("ZiCode flags the page when its content changes."),
          ]}
          ctaLabel={t("Add a watcher")}
          onCta={() => document.querySelector<HTMLElement>(".watch-name-input")?.focus()}
        />
      )}

      <section className="ui-card watch-composer">
        {networkAllowed ? (
          <form
            className="watch-composer-row"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
            onKeyDown={sandboxed ? (event) => submitFromKeyboard(event, add) : undefined}
          >
            <input
              className="watch-name-input"
              value={draftName}
              placeholder={t("Watch name")}
              aria-label={t("Watch name")}
              onChange={(event) => store.getState().setDraft({ draftName: event.target.value })}
            />
            <input
              className="watch-url-input"
              value={draftUrl}
              placeholder={t("Page URL")}
              aria-label={t("Page URL")}
              type="url"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              onChange={(event) => store.getState().setDraft({ draftUrl: event.target.value })}
            />
            <button
              type={sandboxed ? "button" : "submit"}
              onClick={sandboxed ? add : undefined}
              className="ui-button ui-button--primary ui-button--sm"
              disabled={busy || !draftName.trim() || !draftUrl.trim()}
            >
              {t("Add watcher")}
            </button>
          </form>
        ) : (
          <div className="watch-composer-row">
            <span role="status" className="settings-help">
              {accessDenied
                ? t("Enable Web Watch and allow local storage to view saved checks.")
                : t("Saved checks are available. Allow network access to check pages again.")}
            </span>
            <button
              type="button"
              className="ui-button ui-button--secondary ui-button--sm"
              disabled={busy}
              onClick={() => void store.getState().load()}
            >
              {t("Refresh permissions")}
            </button>
          </div>
        )}
        {error ? (
          <p className="idphoto-error" role="alert">
            {error}
          </p>
        ) : null}
      </section>

      {!accessDenied && (
        <section className="ui-card watch-list">
          {items.length > 0 ? (
            <>
              {networkAllowed && (
                <div className="watch-list-header">
                  <button
                    type="button"
                    className="ui-button ui-button--secondary ui-button--sm"
                    disabled={busy}
                    aria-busy={checking}
                    onClick={() => void store.getState().checkAll()}
                  >
                    {checking ? t("Checking…") : t("Check all")}
                  </button>
                </div>
              )}
              <ul className="watch-items">
                {items.map((item) => {
                  const result = results[item.id];
                  const editing = editingId === item.id;
                  return (
                    <li key={item.id} className="watch-item">
                      {editing ? (
                        <form
                          className="watch-edit"
                          onSubmit={(event) => {
                            event.preventDefault();
                            save();
                          }}
                          onKeyDown={
                            sandboxed ? (event) => submitFromKeyboard(event, save) : undefined
                          }
                        >
                          <input
                            className="watch-name-input"
                            value={draftName}
                            aria-label={t("Watch name")}
                            onChange={(event) =>
                              store.getState().setDraft({ draftName: event.target.value })
                            }
                          />
                          <input
                            className="watch-url-input"
                            value={draftUrl}
                            aria-label={t("Page URL")}
                            type="url"
                            autoComplete="off"
                            autoCapitalize="off"
                            autoCorrect="off"
                            spellCheck={false}
                            onChange={(event) =>
                              store.getState().setDraft({ draftUrl: event.target.value })
                            }
                          />
                          <div className="watch-edit-actions">
                            <button
                              type={sandboxed ? "button" : "submit"}
                              onClick={sandboxed ? save : undefined}
                              className="ui-button ui-button--primary ui-button--sm"
                              disabled={busy || !draftName.trim() || !draftUrl.trim()}
                            >
                              {t("Save")}
                            </button>
                            <button
                              type="button"
                              className="ui-button ui-button--ghost ui-button--sm"
                              onClick={() => store.getState().cancelEdit()}
                            >
                              {t("Cancel")}
                            </button>
                          </div>
                        </form>
                      ) : (
                        <div className="watch-item-body">
                          <strong className="watch-item-name">{item.name}</strong>
                          {networkAllowed && !sandboxed ? (
                            <a
                              className="watch-item-url"
                              href={item.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {item.url}
                            </a>
                          ) : (
                            <span className="watch-item-url">{item.url}</span>
                          )}
                          <span className="watch-item-meta">
                            {result
                              ? `${result.changed ? t("Changed") : t("Unchanged")}${
                                  result.title ? ` · ${result.title}` : ""
                                } · ${formatTime(result.checkedAt)}`
                              : item.lastCheckedAt
                                ? `${t("Changes")}: ${item.changeCount} · ${formatTime(item.lastCheckedAt)}`
                                : t("Not checked yet")}
                          </span>
                        </div>
                      )}
                      <div className="watch-item-actions">
                        {!editing && networkAllowed ? (
                          <button
                            type="button"
                            className="ui-button ui-button--ghost ui-button--sm"
                            aria-label={`${t("Edit")} ${item.name}`}
                            onClick={() => store.getState().startEdit(item)}
                          >
                            {t("Edit")}
                          </button>
                        ) : null}
                        {networkAllowed && (
                          <button
                            type="button"
                            className="ui-button ui-button--secondary ui-button--sm"
                            disabled={busy}
                            aria-label={`${t("Check now")} ${item.name}`}
                            onClick={() => void store.getState().check(item.id)}
                          >
                            {checking ? t("Checking…") : t("Check now")}
                          </button>
                        )}
                        <button
                          type="button"
                          className="ui-button ui-button--ghost ui-button--sm"
                          disabled={busy}
                          aria-label={`${t("Delete")} ${item.name}`}
                          onClick={async () => {
                            if (
                              await confirmDelete(t("Delete this watcher? This cannot be undone."))
                            ) {
                              if (store.getState().items.includes(item))
                                void store.getState().remove(item.id);
                            }
                          }}
                        >
                          {t("Delete")}
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : (
            <p className="idphoto-result-empty">{t("No watchers yet")}</p>
          )}
        </section>
      )}
    </div>
  );
}

export function createWatchApp(options: WatchOptions & WatchViewOptions): WatchAppApi {
  const store = createWatchStore(options);
  if (options.sandboxed) store.getState().resetScope();
  let navRoot: Root | null = null;
  let contentRoot: Root | null = null;
  let active = false;
  return {
    renderNavigation(container) {
      navRoot = mountPluginSurface(container, <WatchNav />, navRoot);
    },
    renderContent(container) {
      const reopening = !active && contentRoot !== null;
      active = true;
      contentRoot = mountPluginSurface(
        container,
        <WatchMain
          store={store}
          confirmDelete={options.confirmDelete}
          sandboxed={options.sandboxed}
        />,
        contentRoot,
      );
      if (reopening) void store.getState().load();
    },
    deactivate() {
      active = false;
    },
    destroy() {
      active = false;
      store.getState().resetScope();
      navRoot?.unmount();
      contentRoot?.unmount();
      navRoot = null;
      contentRoot = null;
    },
    handlesCommand(commandId) {
      return commandId === "watch.open";
    },
    executeCommand() {},
    refresh() {
      return store.getState().load();
    },
    setTarget() {
      store.getState().resetScope();
      return active ? store.getState().load() : Promise.resolve();
    },
  };
}
