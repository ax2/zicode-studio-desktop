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

async function forgetAccountCredentials(invoke: Invoke, account: MailAccount, isCurrent: () => boolean) {
  let failed = false;
  try {
    await disconnectAccount(invoke, account, false);
  } catch {
    failed = true;
  }
  if (account.provider === "gmail" && isCurrent()) {
    try {
      await invoke({ kind: "clearClient", accountId: account.id });
    } catch (error) {
      if (!String(error).includes("gmail_credentials_disabled")) failed = true;
    }
  }
  return failed;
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
  const credentialsFailed = provider ? await forgetAccountCredentials(provider, target, isCurrent) : false;
  if (!isCurrent()) return false;
  try {
    await invoke({ kind: "removeAccount", account: target.id, confirmDrafts });
  } catch (reason) {
    if (isCurrent() && String(reason).includes("mail_account_has_drafts")) {
      await refreshDraftCount().catch(() => {});
    }
    throw reason;
  } finally {
    if (provider && isCurrent()) onDisconnect();
  }
  return credentialsFailed;
}
