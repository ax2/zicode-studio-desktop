import { useState } from "react";
import { t } from "../../shared/i18n";
import type { MailAccount } from "./MailAccountManagement";
import type { AccountAction } from "./mail-account-lifecycle";

export function MailAccountActions({ account, provider, busy, canDisconnect, onAction }: {
  account: MailAccount;
  provider: string;
  busy: boolean;
  canDisconnect: boolean;
  onAction: (account: MailAccount, action: AccountAction) => Promise<boolean>;
}) {
  const [name, setName] = useState<string | null>(null);
  const [disconnect, setDisconnect] = useState(false);
  const draftCount = account.draftCount ?? 0;
  const identity = `${account.address} (${provider})`;

  function disconnectAccount(clearCache: boolean) {
    const message = clearCache
      ? t("Disconnect {account} and clear its local mail cache? Unsent drafts and server mail will be kept.")
      : t("Disconnect {account} on this device? Cached mail, unsent drafts and server mail will be kept.");
    if (window.confirm(message.replace("{account}", () => identity))) {
      void onAction(account, { kind: "disconnect", clearCache }).then(done => {
        if (done) setDisconnect(false);
      });
    }
  }

  function removeAccount() {
    const message = t("Remove {account} from Mail? Its local settings, cached mail and draft copies will be deleted. Other accounts and server mail are unaffected.")
      .replace("{account}", () => identity);
    const warning = draftCount > 0
      ? `\n\n${t("This also permanently deletes {count} unsent local draft(s) and their attachments.").replace("{count}", String(draftCount))}`
      : "";
    if (window.confirm(message + warning)) {
      void onAction(account, { kind: "removeAccount", confirmDrafts: draftCount > 0 });
    }
  }

  return <>
    <div className="mail-account-actions">
      <button className="ui-button ui-button--sm" type="button" disabled={busy}
        aria-expanded={name !== null} onClick={() => setName(name === null ? account.displayName ?? "" : null)}>
        {t("Edit display name")}
      </button>
      <button className="ui-button ui-button--sm" type="button" disabled={busy || account.isDefault}
        onClick={() => void onAction(account, { kind: "setDefaultAccount" })}>
        {t("Set as default")}
      </button>
      {canDisconnect && <button className="ui-button ui-button--sm" type="button" disabled={busy}
        aria-expanded={disconnect} onClick={() => setDisconnect(!disconnect)}>
        {t("Disconnect account")}
      </button>}
      <button className="ui-button ui-button--sm ui-button--danger" type="button" disabled={busy} onClick={removeAccount}>
        {t("Remove account")}
      </button>
    </div>
    {name !== null && <form onSubmit={event => {
      event.preventDefault();
      void onAction(account, { kind: "updateAccount", displayName: name }).then(done => {
        if (done) setName(null);
      });
    }}>
      <label>
        {t("Account display name")}
        <input className="ui-input" value={name} disabled={busy} onChange={event => setName(event.target.value)} />
      </label>
      <button className="ui-button ui-button--primary" type="submit" disabled={busy || Array.from(name).length > 120 || /\p{Cc}/u.test(name)}>
        {t("Save display name")}
      </button>
    </form>}
    {disconnect && <div className="mail-account-actions">
      <button className="ui-button" type="button" disabled={busy} onClick={() => disconnectAccount(false)}>
        {t("Disconnect and keep cache")}
      </button>
      <button className="ui-button" type="button" disabled={busy} onClick={() => disconnectAccount(true)}>
        {t("Disconnect and clear cache")}
      </button>
    </div>}
  </>;
}
