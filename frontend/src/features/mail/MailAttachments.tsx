import { useEffect, useId, useRef, useState } from "react";
import { t } from "../../shared/i18n";
import type { Invoke } from "./index";
import { useMailAttachmentBatch } from "./MailAttachmentBatch";

export type Attachment = { id: number; name: string; size: number; selection?: string };
export type MessageRef = {accountId: string; id: string} | {accountId: string; folder?:string; uidValidity: number; uid: number};

export function MailAttachments({ items, invoke, message, messageTitle, canDownload = true, stale = false, onStale, onReauthorize }: {
  items?: Attachment[];
  invoke?: Invoke;
  message: MessageRef;
  messageTitle?: string;
  canDownload?: boolean;
  stale?: boolean;
  onStale?: () => void;
  onReauthorize?: () => void;
}) {
  const connectionHint = useId();
  const batch = useMailAttachmentBatch();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const messageKey = JSON.stringify(message);
  const context = useRef({items, messageKey, canDownload, stale});
  const [status, setStatus] = useState<{ context: typeof context.current; text: string } | null>(null);
  if (context.current.items !== items || context.current.messageKey !== messageKey ||
      context.current.canDownload !== canDownload || context.current.stale !== stale) {
    context.current = {items, messageKey, canDownload, stale};
  }
  useEffect(() => () => { context.current = {...context.current}; }, []);
  if (!invoke || !items?.length) return null;
  async function save(item: Attachment) {
    if (!canDownload || stale || lock.current || !invoke) return;
    const requestContext = context.current;
    lock.current = true;
    setBusy(true);
    setStatus({ context: requestContext, text: t("Saving attachment…") });
    try {
      const result = await invoke<{ saved: boolean }>({kind:"downloadAttachment", ...message, part: item.id, selection: item.selection});
      if (context.current !== requestContext) return;
      setStatus({ context: requestContext, text: t(result.saved ? "Attachment saved." : "Download canceled.") });
    } catch (error) {
      if (context.current !== requestContext) return;
      const reason = String(error).replace(/^Error:\s*/, "");
      if (reason === "mail_attachment_changed" || reason === "mail_attachment_missing") {
        onStale?.();
        setStatus(onStale ? null : { context: requestContext, text: t("The inbox changed. Refresh it before continuing.") });
      } else if (onReauthorize && (reason === "gmail_reauthorize" || reason === "mail_client_password_or_admin_policy")) {
        onReauthorize();
        setStatus(null);
      } else {
        setStatus({ context: requestContext, text: t(reason.includes("mail_attachment_exists") ? "A file with that name already exists. Choose another name." :
          /credentials_disabled|password_missing|reauthorize/.test(reason) ? "Connect this mail account to download attachments." : "Could not download the attachment.") });
      }
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  return <section aria-label={t("Attachments")}><h4>{t("Attachments")}</h4>
    {!canDownload && <p id={connectionHint}>{t("Connect this mail account to download attachments.")}</p>}
    <ul>
    {items.map(item => {
      const selection = item.selection;
      const queued = batch?.items.some(entry => entry.selection === selection);
      return <li key={item.id}>
        <span translate="no">{item.name} · {item.size.toLocaleString()} B</span>{"uid" in message && <> ({t("transfer size")})</>}{" "}
        <button className="ui-button" type="button" aria-disabled={busy || stale || !canDownload || undefined}
          aria-describedby={canDownload ? undefined : connectionHint} aria-label={`${t("Download attachment")} ${item.name}`}
          onClick={() => void save(item)}>{t("Download attachment")}</button>
        {batch && selection && <button className="ui-button ui-button--ghost" type="button"
          aria-pressed={queued}
          disabled={batch.busy || (!queued && (stale || !canDownload || batch.items.length >= batch.limit))}
          aria-label={`${t(queued ? "Remove attachment from queue" : "Queue attachment")} ${item.name}`}
          onClick={() => batch.toggle({ name: item.name, part: item.id, selection, message, invoke,
            description: messageTitle || ("uid" in message ? String(message.uid) : message.id) })}>
          {t(queued ? "Remove attachment from queue" : "Queue attachment")}
        </button>}
      </li>;
    })}
  </ul>{status?.context === context.current && <p role="status">{status.text}</p>}</section>;
}
