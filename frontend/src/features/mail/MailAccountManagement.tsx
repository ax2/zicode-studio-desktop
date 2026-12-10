
import { useEffect, useId, useState } from "react";
import { t } from "../../shared/i18n";
import type { Invoke } from "./index";
import type { MailDirectory } from "./mail-directory-state";

export type MailAccount = { id: string; address: string; provider: string; directory?: MailDirectory };
type SupportedProvider = "gmail" | "alibaba";
type GrantLoss = "connection" | "sending";
type Connection = "checking" | "disabled" | "local-only" | "unavailable" | "not-authorized" |
  "reconnect" | "read" | "send" | "read-send" | "password-saved";

const statusCopy: Record<Connection, string> = {
  checking: "Checking saved mail authorization…",
  disabled: "System credentials are disabled in this profile.",
  "local-only": "Only local mail data is available.",
  unavailable: "Could not read this account’s saved authorization.",
  "not-authorized": "Mail authorization required",
  reconnect: "Mail authorization needs attention",
  read: "Reading authorized",
  send: "Sending authorized",
  "read-send": "Reading and sending authorized",
  "password-saved": "Client password saved",
};

function providerName(provider: string): string {
  if (provider === "gmail") return t("Gmail");
  if (provider === "alibaba") return t("Alibaba Mail");
  return provider;
}

async function readConnection(invoke: Invoke, account: string, provider: SupportedProvider): Promise<Connection> {
  try {
    if (provider === "gmail") {
      const status = await invoke<{ connected: boolean; read?: boolean; send?: boolean; needsReconnect?: boolean }>({
        kind: "status", accountId: account,
      });
      if (status.needsReconnect) return "reconnect";
      if (!status.connected) return "not-authorized";
      if (status.read) return status.send ? "read-send" : "read";
      return status.send ? "send" : "reconnect";
    }
    const status = await invoke<{ configured: boolean; enabled: boolean }>({
      kind: "credentialStatus", accountId: account,
    });
    if (!status.enabled) return "disabled";
    return status.configured ? "password-saved" : "not-authorized";
  } catch (error) {
    const code = String(error).replace(/^Error:\s*/, "");
    if (code === "gmail_credentials_disabled") return "disabled";
    if (code === "gmail_reauthorize") return "reconnect";
    return "unavailable";
  }
}

function AccountConnection({ account, provider, invoke, loss }: {
  account: string;
  provider: string;
  invoke?: Invoke;
  loss?: GrantLoss;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ attempt: number; invoke: Invoke; connection: Connection } | null>(null);
  const supported = provider === "gmail" || provider === "alibaba";
  useEffect(() => {
    if (!invoke || !supported) return;
    let current = true;
    void readConnection(invoke, account, provider).then(connection => {
      if (current) setResult({ attempt, invoke, connection });
    });
    return () => { current = false; };
  }, [account, attempt, invoke, provider, supported]);

  let connection: Connection = !invoke || !supported ? "local-only"
    : result?.attempt === attempt && result.invoke === invoke ? result.connection : "checking";
  // A provider can still report a saved key after a foreground operation rejected it.
  if (loss && (connection === "read" || connection === "read-send" ||
    connection === "send" || connection === "password-saved")) {
    connection = loss === "sending" && connection === "read-send" ? "read" : "reconnect";
  }
  return (
    <div className="mail-account-status">
      <span className="ui-badge">{t(statusCopy[connection])}</span>
      {connection === "unavailable" && (
        <button className="ui-button ui-button--sm" type="button" onClick={() => setAttempt(value => value + 1)}>
          {t("Retry mail authorization check")}
        </button>
      )}
    </div>
  );
}

export function MailAccountManagement({ accounts, current, gmail, alibaba, gmailLoss, alibabaReadRejected, busy, addingBlocked, onOpen, onAdd }: {
  accounts: MailAccount[];
  current: string;
  gmail?: Invoke;
  alibaba?: Invoke;
  gmailLoss: (id: string) => GrantLoss | undefined;
  alibabaReadRejected: (id: string) => boolean;
  busy: boolean;
  addingBlocked: boolean;
  onOpen: (id: string) => void;
  onAdd: (provider: SupportedProvider, address: string) => Promise<boolean>;
}) {
  const title = useId();
  const [provider, setProvider] = useState<SupportedProvider>("gmail");
  const [address, setAddress] = useState("");
  return (
    <section className="mail-account-management" aria-labelledby={title}>
      <h3 id={title}>{t("Mail account management")}</h3>
      {accounts.length === 0 ? <p>{t("No local mail accounts.")}</p> : (
        <ul className="mail-account-list">
          {accounts.map(account => {
            const name = providerName(account.provider);
            return (
              <li className="ui-panel mail-account-entry" key={account.id}>
                <div className="mail-account-identity">
                  <strong translate="no">{account.address}</strong>
                  <span>{name}</span>
                  <AccountConnection
                    account={account.id}
                    provider={account.provider}
                    invoke={account.provider === "gmail" ? gmail : account.provider === "alibaba" ? alibaba : undefined}
                    loss={account.provider === "gmail" ? gmailLoss(account.id) : alibabaReadRejected(account.id) ? "connection" : undefined}
                  />
                </div>
                <button
                  className="ui-button ui-button--secondary"
                  type="button"
                  disabled={busy}
                  aria-current={account.id === current ? "true" : undefined}
                  aria-label={t("Open mailbox {address} ({provider})").replace("{address}", () => account.address).replace("{provider}", () => name)}
                  onClick={() => onOpen(account.id)}
                >
                  {t("Open mailbox")}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <fieldset disabled={addingBlocked}>
        <legend>{t("Add local account")}</legend>
        <form onSubmit={event => {
          event.preventDefault();
          void onAdd(provider, address).then(added => { if (added) setAddress(""); });
        }}>
          <label>
            {t("Mail provider")}
            <select className="ui-select" value={provider} onChange={event => setProvider(event.target.value === "alibaba" ? "alibaba" : "gmail")}>
              <option value="gmail">{t("Gmail")}</option>
              <option value="alibaba">{t("Alibaba Mail")}</option>
            </select>
          </label>
          <label>
            {t("Email address")}
            <input className="ui-input" required type="email" value={address} onChange={event => setAddress(event.target.value)} />
          </label>
          <button className="ui-button ui-button--primary" type="submit">{t("Add local account")}</button>
        </form>
      </fieldset>
    </section>
  );
}
