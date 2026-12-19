import { createContext, useContext, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { t } from "../../shared/i18n";
import type { MessageRef } from "./MailAttachments";
import type { MailManagementReceipt } from "./MailMessageActions";
import type { Invoke } from "./index";

type Listener = (message: MessageRef, unread: boolean) => void;
const Inbox = createContext<RefObject<Listener | null> | null>(null);

export function SearchReadSync({ children }: { children: ReactNode }) {
  const target = useRef<Listener | null>(null);
  return <Inbox.Provider value={target}>{children}</Inbox.Provider>;
}

// Keep already mounted inboxes in sync without reloading their current page.
export function useSearchReadChange(listener: Listener) {
  const target = useContext(Inbox);
  useLayoutEffect(() => {
    if (!target) return;
    target.current = listener;
    return () => { target.current = null; };
  }, [target, listener]);
}

export function SearchReadAction({ message, invoke, describe, unread, blocked, onConfirmed, onUncertain, markRead, cancelAutoRead }: {
  markRead: RefObject<((signal: AbortSignal) => void) | null>; cancelAutoRead: () => void;
  message: MessageRef; invoke: Invoke; describe: (reason: unknown) => string;
  unread: boolean; blocked: boolean; onConfirmed: (unread: boolean) => void; onUncertain: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const locked = useRef(false);
  const target = useContext(Inbox);
  const available = useRef<{ unread: boolean; invoke: Invoke } | null>(null);
  useLayoutEffect(() => {
    available.current = blocked ? null : { unread, invoke };
    return () => { available.current = null; };
  }, [blocked, unread, invoke]);

  useImperativeHandle(markRead, () => signal => {
    if (unread) void toggle(signal);
  });
  async function toggle(signal?: AbortSignal) {
    const request = available.current;
    if (!request || locked.current || !navigator.onLine) return;
    if (!signal) cancelAutoRead();
    locked.current = true;
    setPending(true);
    setError("");
    const { accountId } = message;
    const gmail = "id" in message;
    const id = gmail ? message.id : message.uid;
    let submitted = false;
    try {
      if (gmail) {
        const grant = await request.invoke<{ connected: boolean; modify?: boolean }>({ kind: "status", accountId });
        if (!grant?.connected || !grant.modify) throw Error("gmail_permission_denied");
      } else {
        const status = await request.invoke<{ enabled: boolean; configured: boolean }>({ kind: "credentialStatus", accountId });
        if (!status?.enabled) throw Error("mail_credentials_disabled");
        if (!status.configured) throw Error("mail_password_missing");
      }
      // A permission check can outlive the selected reader, status or transport.
      if (available.current !== request || signal?.aborted || !navigator.onLine) return;
      submitted = true;
      const receipt = await request.invoke<MailManagementReceipt | null>(gmail
        ? { kind: "modifyMessages", accountId, ids: [id], addLabels: request.unread ? [] : ["UNREAD"], removeLabels: request.unread ? ["UNREAD"] : [] }
        : { kind: "setRead", accountId, folder: message.folder ?? "INBOX", uidValidity: message.uidValidity, uids: [id], read: request.unread });
      if (!receipt || receipt.error || receipt.incomplete.length || receipt.unknown.length || !receipt.completed.includes(id)) {
        throw Error(receipt?.error ?? "mail_management_failed");
      }
      target?.current?.(message, !request.unread);
      onConfirmed(!request.unread);
    } catch (reason) {
      if (submitted) {
        setError(t("The mail action could not be confirmed. Check the refreshed list before retrying."));
        onUncertain();
      } else setError(describe(reason));
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return <>
    <button className="ui-button ui-button--sm" type="button" aria-disabled={blocked || pending || undefined}
      aria-busy={pending} onClick={() => void toggle()}>{t(unread ? "Mark as read" : "Mark as unread")}</button>
    {error && <p role="alert">{error}</p>}
  </>;
}
