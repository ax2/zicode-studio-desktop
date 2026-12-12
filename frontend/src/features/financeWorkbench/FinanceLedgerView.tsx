import { type ReactNode, useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../../shared/i18n";

type ViewCommand =
  | { action: "prepare" }
  | { action: "confirm"; id: string; confirmed: true }
  | { action: "check" | "observe" | "revoke"; id: string };

interface ViewReply {
  id?: string;
  workspace?: string;
  approved?: boolean;
  active?: boolean;
}

export interface FinanceLedgerEntry {
  revision(): string | null;
  subscribe(listener: () => void): () => void;
  mount(container: HTMLElement, options: {
    revision: string;
    verify(): Promise<boolean>;
    read(accountId?: string): Promise<unknown>;
    onFailure(): void;
  }): () => void;
}

export type FinanceLedgerConnection = {
  request(command: ViewCommand, signal?: AbortSignal): Promise<ViewReply>;
  read(accountId?: string): Promise<unknown>;
};

export function FinanceLedgerView({ entry, connect, fallback }: {
  entry: FinanceLedgerEntry;
  connect(): FinanceLedgerConnection | null;
  fallback: ReactNode;
}) {
  const revision = useSyncExternalStore(entry.subscribe, entry.revision);
  return revision
    ? <LedgerGrant key={revision} revision={revision} entry={entry} connect={connect} fallback={fallback} />
    : fallback;
}

function LedgerGrant({ entry, revision, connect, fallback }: {
  entry: FinanceLedgerEntry;
  revision: string;
  connect(): FinanceLedgerConnection | null;
  fallback: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const current = useRef(true);
  const grant = useRef<{ id: string; connection: FinanceLedgerConnection } | null>(null);
  const [review, setReview] = useState<string>();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const stop = useCallback(() => {
    const previous = grant.current;
    grant.current = null;
    if (previous) void previous.connection.request({ action: "revoke", id: previous.id }).catch(() => {});
  }, []);

  useLayoutEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
      stop();
    };
  }, [stop]);

  useLayoutEffect(() => {
    const sessionGrant = grant.current;
    if (!open || !sessionGrant || !container.current) return;
    const { id, connection } = sessionGrant;
    let disposed = false;
    const valid = () => !disposed && current.current && grant.current === sessionGrant;
    const restore = () => {
      if (!valid()) return;
      stop();
      setOpen(false);
      setFailed(true);
    };
    // Host changes from another window do not update this window's registry.
    let timer: number;
    let pending: AbortController | undefined;
    async function observe() {
      if (!valid()) return;
      const controller = new AbortController();
      pending = controller;
      timer = window.setTimeout(() => {
        controller.abort();
        restore();
      }, 5000);
      try {
        const result = await connection.request({ action: "observe", id }, controller.signal);
        if (!result.active) restore();
      } catch {
        restore();
      } finally {
        window.clearTimeout(timer);
        pending = undefined;
        if (valid()) timer = window.setTimeout(observe, 2000);
      }
    }
    try {
      const unmount = entry.mount(container.current, {
        revision,
        async verify() {
          if (!valid()) return false;
          try {
            if ((await connection.request({ action: "check", id })).approved && valid()) return true;
          } catch {
            // The original workbench is still available if this grant has changed.
          }
          restore();
          return false;
        },
        read: connection.read,
        onFailure: restore,
      });
      timer = window.setTimeout(observe, 2000);
      return () => {
        disposed = true;
        window.clearTimeout(timer);
        pending?.abort();
        unmount();
      };
    } catch {
      restore();
    }
  }, [open, entry, revision, stop]);

  async function prepare() {
    setBusy(true);
    setFailed(false);
    try {
      const connection = connect();
      if (!connection) throw new Error("finance_ledger_view_unavailable");
      const result = await connection.request({ action: "prepare" });
      if (!result.id || !result.workspace) throw new Error("finance_ledger_view_unavailable");
      if (!current.current) {
        void connection.request({ action: "revoke", id: result.id }).catch(() => {});
        return;
      }
      grant.current = { id: result.id, connection };
      setReview(result.workspace);
    } catch {
      if (current.current) setFailed(true);
    } finally {
      if (current.current) setBusy(false);
    }
  }

  async function approve() {
    const pending = grant.current;
    if (!pending) return;
    setBusy(true);
    try {
      const result = await pending.connection.request({ action: "confirm", id: pending.id, confirmed: true });
      if (!result.approved) throw new Error("finance_ledger_view_unavailable");
      if (grant.current === pending) {
        setReview(undefined);
        setOpen(true);
      }
    } catch {
      if (grant.current === pending) {
        stop();
        setReview(undefined);
        setFailed(true);
      }
    } finally {
      if (current.current) setBusy(false);
    }
  }

  const buttonClass = "ui-button ui-button--secondary ui-button--sm";
  return <>
    <section className="finance-ledger-ownership" aria-label={t("Read-only Simulation Ledger")} aria-busy={busy}>
      {failed && <p role="status">{t("The read-only ledger is unavailable. Check ownership or use the built-in workbench.")}</p>}
      {review && <p>{t("Allow read-only access to simulated accounts, orders and fills in this Finance session.")} <strong>{review}</strong></p>}
      <div className="finance-form-actions">
        {open ? <button type="button" className={buttonClass} onClick={() => { stop(); setOpen(false); }}>
          {t("Revoke access and return")}
        </button> : review ? <>
          <button type="button" className={buttonClass} disabled={busy} onClick={() => { stop(); setReview(undefined); }}>
            {t("Cancel")}
          </button>
          <button type="button" className="ui-button ui-button--primary ui-button--sm" disabled={busy} onClick={() => void approve()}>
            {t("Allow this session")}
          </button>
        </> : <button type="button" className={buttonClass} disabled={busy} onClick={() => void prepare()}>
          {t("Open read-only ledger")}
        </button>}
      </div>
      {open && <div ref={container} className="finance-independent-ledger" />}
    </section>
    {!open && fallback}
  </>;
}
