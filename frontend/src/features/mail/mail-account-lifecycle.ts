import type { Invoke } from "./index";
import type { MailAccount } from "./MailAccountManagement";

export type AccountAction =
  | { kind: "updateAccount"; displayName: string }
  | { kind: "setDefaultAccount" }
  | { kind: "disconnect"; clearCache: boolean }
  | { kind: "removeAccount"; confirmDrafts: boolean };

export function preferredAccount(accounts: MailAccount[]): string {
  return accounts.find(account => account.isDefault)?.id ?? accounts[0]?.id ?? "";
}

export function disconnectAccount(invoke: Invoke, account: MailAccount, clearCache: boolean) {
  return invoke<{ revoked?: boolean; directoryGeneration?: number | null }>({
    kind: account.provider === "gmail" ? "disconnect" : "forgetPassword",
    accountId: account.id,
    clearCache,
  });
}

export async function removeManagedAccount({
  invoke, provider, target, confirmDrafts, isCurrent, onDraftCount, onDisconnect,
}: {
  invoke: Invoke;
  provider?: Invoke;
  target: MailAccount;
  confirmDrafts: boolean;
  isCurrent: () => boolean;
  onDraftCount: (count: number) => void;
  onDisconnect: () => void;
}) {
  async function refreshDraftCount() {
    const rows = await invoke<MailAccount[]>({ kind: "accounts" });
    const row = rows.find(row => row.id === target.id);
    if (!row) throw Error("mail_account_not_found");
    const count = row.draftCount ?? 0;
    if (isCurrent()) onDraftCount(count);
    return count;
  }
  // Check the draft count before touching credentials. The transaction
  // checks again in case another window saves a draft in the meantime.
  if (!confirmDrafts && await refreshDraftCount()) throw Error("mail_account_has_drafts");
  if (!isCurrent()) return false;
  let revocationUnconfirmed = false;
  try {
    if (provider) {
      try {
        const receipt = await disconnectAccount(provider, target, false);
        if (!isCurrent()) return false;
        if (target.provider === "gmail") {
          revocationUnconfirmed = receipt.revoked === false;
          await provider({ kind: "clearClient", accountId: target.id }).catch(error => {
            if (String(error).replace(/^Error:\s*/, "") !== "gmail_credentials_disabled") throw error;
          });
        }
      } catch {
        // Keep the account ID available to retry cleanup of its saved credentials.
        throw Error("mail_account_credentials_not_cleared");
      }
    }
    if (!isCurrent()) return false;
    await invoke({ kind: "removeAccount", account: target.id, confirmDrafts });
  } catch (reason) {
    if (isCurrent() && String(reason).includes("mail_account_has_drafts")) {
      await refreshDraftCount().catch(() => {});
    }
    throw reason;
  } finally {
    if (provider && isCurrent()) onDisconnect();
  }
  return revocationUnconfirmed;
}
