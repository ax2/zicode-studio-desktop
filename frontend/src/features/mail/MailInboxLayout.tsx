import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { t } from "../../shared/i18n";

type DirectoryEntry = { id: string; name: string };

export function MailboxDirectory({ directories, current, label, onSelect, keepCurrent, children }: {
  directories: DirectoryEntry[];
  current: string;
  label: string;
  onSelect: (id: string) => void;
  keepCurrent?: boolean;
  children: ReactNode;
}) {
  const options = [{ id: "INBOX", name: t("Inbox") }, ...directories.filter(row => row.id !== "INBOX")];
  if (keepCurrent && !options.some(row => row.id === current)) {
    // A cached IMAP folder can still be open when reading its saved directory has failed.
    options.push({ id: current, name: current });
  }
  const labels = new Map<string, number>();
  for (const row of options) labels.set(row.name, (labels.get(row.name) ?? 0) + 1);

  return (
    <nav className="mail-inbox-directory" aria-label={t("Mailbox folders")}>
      <details open>
        <summary>{t("Mailbox folders")}</summary>
        <label className="mail-directory-picker">{label}
          <select className="ui-select" value={current} onChange={event => onSelect(event.target.value)}>
            {options.map(row => <option key={row.id} value={row.id} translate={row.id === "INBOX" ? undefined : "no"}>
              {labels.get(row.name) === 1 ? row.name : t("{name} ({id})").replace("{name}", () => row.name).replace("{id}", () => row.id)}
            </option>)}
          </select>
        </label>
        <ul className="mail-directory-list">
          {options.map(row => <li key={row.id}>
            <button
              className="ui-button ui-button--ghost"
              type="button"
              aria-current={current === row.id ? "page" : undefined}
              onClick={() => onSelect(row.id)}
            >
              <span translate={row.id === "INBOX" ? undefined : "no"}>{row.name}</span>
              {labels.get(row.name) !== 1 && <small translate="no">{row.id}</small>}
            </button>
          </li>)}
        </ul>
        {children}
      </details>
    </nav>
  );
}

export function MailInboxLayout({ directory, messages, reader }: {
  directory: ReactNode;
  messages: (openReader: (origin: HTMLButtonElement) => void) => ReactNode;
  reader: ReactNode;
}) {
  const [reading, setReading] = useState(false);
  const origin = useRef<HTMLButtonElement>(null);
  const readerPane = useRef<HTMLElement>(null);
  const listPane = useRef<HTMLElement>(null);
  const compactBack = useRef<HTMLButtonElement>(null);
  const focusTarget = useRef<"reader" | "messages" | null>(null);
  const hasReader = Boolean(reader);

  useLayoutEffect(() => {
    if (focusTarget.current === "reader" && reading && hasReader) {
      focusTarget.current = null;
      // The back button has a layout box only in the compact reader.
      if (compactBack.current?.getClientRects().length) readerPane.current?.focus();
    } else if (focusTarget.current === "messages" && !reading) {
      focusTarget.current = null;
      const trigger = origin.current;
      if (trigger?.isConnected && !trigger.matches(":disabled")) trigger.focus();
      else listPane.current?.focus();
    }
  }, [hasReader, reading]);

  return (
    <div className="mail-inbox-layout" data-reading={reading && hasReader ? "" : undefined}>
      {directory}
      <section className="mail-inbox-messages" aria-label={t("Message list")} ref={listPane} tabIndex={-1}>
        {messages(button => {
          origin.current = button;
          focusTarget.current = "reader";
          setReading(true);
        })}
      </section>
      <section className="mail-inbox-reader" aria-label={t("Reading pane")} ref={readerPane} tabIndex={-1}>
        {hasReader ? <>
          <button
            className="ui-button ui-button--secondary mail-inbox-back"
            type="button"
            ref={compactBack}
            onClick={() => {
              focusTarget.current = "messages";
              setReading(false);
            }}
          >{t("Back to message list")}</button>
          {reader}
        </> : <p>{t("Choose a message to read.")}</p>}
      </section>
    </div>
  );
}
