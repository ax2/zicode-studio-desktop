import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import { isImeComposing } from "../../shared/ime";
import type { NotesStore } from "./notesStore";

type ShortcutList = "recent" | "pinned";

export function NoteShortcutStatus({ store, hasRows, summaryRef }: {
  store: NotesStore;
  hasRows: boolean;
  summaryRef: RefObject<HTMLElement | null>;
}) {
  const loading = store(state => state.shortcutsLoading);
  const error = store(state => state.shortcutsError);
  const storageError = store(state => state.shortcutsStorageError);
  const older = store(state => state.olderShortcutsAvailable);
  const hasRecent = store(state => state.recentNoteIds.length > 0);
  const hasPinned = store(state => state.pinnedReferences.length > 0);
  const [recovering, setRecovering] = useState(false);
  const [pending, setPending] = useState<ShortcutList | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const clearTrigger = useRef<HTMLButtonElement>(null);
  const busy = loading || recovering;

  useLayoutEffect(() => {
    if (pending) cancel.current?.focus({ preventScroll: true });
  }, [pending]);

  function cancelClear() {
    setPending(null);
    clearTrigger.current?.focus({ preventScroll: true });
  }

  return <>
    {!hasRows && loading && <p className="notes-shortcut-status" role="status">{t("Loading note shortcuts…")}</p>}
    {!hasRows && !loading && !error && !storageError &&
      <p className="notes-shortcut-status">{t("No note shortcuts yet.")}</p>}
    {error && <p className="notes-shortcut-status" role="alert">{error}</p>}
    {storageError && storageError !== error && <p className="notes-shortcut-status" role="alert">{storageError}</p>}
    <details className="notes-shortcut-actions"
      onToggle={event => { if (!event.currentTarget.open) setPending(null); }}
      onKeyDown={event => {
        if (!pending || event.key !== "Escape" || isImeComposing(event.nativeEvent)) return;
        event.preventDefault();
        event.stopPropagation();
        cancelClear();
      }}>
      <summary ref={summaryRef}>{t("Refresh or clear shortcuts")}</summary>
      <button type="button" className="notes-nav-button" aria-disabled={busy || undefined}
        onClick={event => {
          event.stopPropagation();
          if (!busy) void store.getState().refreshShortcuts();
        }}>{t("Refresh shortcuts")}</button>
      {older && <button type="button" className="notes-nav-button" aria-disabled={busy || undefined}
        onClick={async event => {
          event.stopPropagation();
          if (busy) return;
          setRecovering(true);
          try { await store.getState().importOlderShortcuts(); }
          finally { setRecovering(false); }
        }}>{recovering ? t("Recovering older shortcuts…") : t("Recover older shortcuts")}</button>}
      {(["recent", "pinned"] as const).map(list => {
        const hasItems = list === "recent" ? hasRecent : hasPinned;
        const action = list === "recent" ? t("Clear recent note shortcuts") : t("Unpin all notes");
        return hasItems && <button key={list} type="button" className="notes-nav-button" aria-disabled={busy || undefined}
          onClick={event => {
            event.stopPropagation();
            if (busy) return;
            clearTrigger.current = event.currentTarget;
            setPending(list);
          }}>{action + "…"}</button>;
      })}
      {pending && <div className="notes-shortcut-confirm">
        <p className="notes-shortcut-status">
          {pending === "recent" ? t("Clear the recent list? Your notes stay in their notebooks.")
            : t("Remove all pins? Your notes stay in their notebooks.")}
        </p>
        <div className="ui-toolbar">
          <button ref={cancel} type="button" className="ui-button ui-button--secondary ui-button--sm"
            onClick={event => { event.stopPropagation(); cancelClear(); }}>{t("Cancel")}</button>
          <button type="button" className="ui-button ui-button--sm" aria-disabled={busy || undefined}
            onClick={event => {
              event.stopPropagation();
              if (busy) return;
              setPending(null);
              summaryRef.current?.focus({ preventScroll: true });
              void store.getState().clearShortcuts(pending);
            }}>{pending === "recent" ? t("Clear recent list") : t("Unpin all notes")}</button>
        </div>
      </div>}
    </details>
  </>;
}
