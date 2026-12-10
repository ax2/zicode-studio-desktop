import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";

import { t } from "../../shared/i18n";


import {AlibabaInbox, type AlibabaActivity} from "./AlibabaInbox";
import {GmailInbox, type GmailAccess, type GmailGrantLoss} from "./GmailInbox";
import {CachedMailSearch} from './CachedMailSearch';
import {MailDelivery} from "./MailDelivery";

import { MailAccountManagement, type MailAccount } from "./MailAccountManagement";
import { type AccountAction, disconnectAccount, preferredAccount, removeManagedAccount } from "./mail-account-lifecycle";
import { MailSettings, useMailPreferences } from "./MailSettings";
import { defaultDirectory, type MailDirectory, type MailDirectoryChange } from "./mail-directory-state";
export type Draft={id?:string,revision:number,recipient:string,subject:string,body:string,gmailReply?:boolean,attachments?:{id:string,name:string,size:number}[]};
export type Invoke=<T>(request:Record<string,unknown>)=>Promise<T>;
type AttachmentRefresh = { account: string; id: string; revision: number; receiptError?: string };
type GmailAuthorization = GmailAccess & { revision: number; loss?: GmailGrantLoss };
type AlibabaAuthorization = { configured: boolean; revision: number; readRejected: boolean };
const blank=():Draft=>({revision:0,recipient:"",subject:"",body:""});
const localMailErrors: Record<string,string> = {
  mail_attachment_read: "Could not read the selected file. Check its location and permissions.",
  mail_attachment_too_large: "Attachments in one draft can total up to 16 MiB.",
  mail_attachment_missing: "This attachment is no longer in the draft. Reload the draft.",
  mail_conflict: "Draft changed in another window. Reload before editing.",
  mail_duplicate: "This account is already listed.",
  mail_account_credentials_not_cleared: "Could not clear saved credentials. The account was kept so you can retry.",
  mail_account_not_found: "This mail account is no longer available.",
  mail_account_has_drafts: "This account has unsent drafts. Review them before removing the account.",
  mail_invalid: "Check the address or shorten the draft.",
};
const attachmentPreWriteErrors = new Set(["mail_attachment_read", "mail_attachment_too_large", "mail_invalid", "mail_unavailable"]);

function localMailError(reason: unknown) {
  const message = String(reason);
  const code = Object.keys(localMailErrors).find(key => message.includes(key));
  return t(code ? localMailErrors[code] : "Could not access local mail data.");
}

export function Mail({invoke,transport,gmailTransport,preferencesTransport}:{
  invoke:Invoke;transport?:Invoke;gmailTransport?:Invoke;preferencesTransport?:Invoke;
}) {
  const [accounts,setAccounts]=useState<MailAccount[]>([]), [account,setAccount]=useState("");
  // Opening a reply can switch the draft account while the same search stays open.
  const [searchVersion, setSearchVersion] = useState(0);
  const [view, setView] = useState<"mail" | "accounts" | "settings">("mail");
  const preferences = useMailPreferences(preferencesTransport);
  const [drafts,setDrafts]=useState<Draft[]>([]), [edit,setEdit]=useState<Draft>(blank);
  const [dirty,setDirty]=useState(false),[busy,setBusy]=useState(true),[error,setError]=useState("");
  const [draftsUnavailable, setDraftsUnavailable] = useState(false);
  const [attachmentRefresh, setAttachmentRefresh] = useState<AttachmentRefresh | null>(null);
  const lock=useRef(true);
  const source = useRef<{
    invoke: Invoke;
    directories: Map<string, MailDirectory>;
    pendingDirectories: Map<string, Promise<unknown>>;
  } | null>(null);
  const manageAccountsButton = useRef<HTMLButtonElement>(null);
  const mailBody = useRef<HTMLDivElement>(null);
  const [focusAuthorization, setFocusAuthorization] = useState("");
  const [connectionRevisions, setConnectionRevisions] = useState(() => new Map<string, number>());
  const [accountFeedback, setAccountFeedback] = useState<{ id: string; message: string; error: boolean } | null>(null);
  const composeBody=useRef<HTMLTextAreaElement>(null);
  const addAttachmentButton = useRef<HTMLButtonElement>(null);
  const reloadDraftButton = useRef<HTMLButtonElement>(null);
  const attachmentFocus = useRef<{
    account: string; draftId: string; button: HTMLButtonElement;
  } | null>(null);
  const focusReply=useRef<string | undefined>(undefined);
  const [passwordOwner,setPasswordOwner]=useState("");
  const [alibabaAuthorizations, setAlibabaAuthorizations] = useState(() => new Map<string, AlibabaAuthorization>());
  const [mailActivity,setMailActivity]=useState<{account:string;activity:AlibabaActivity}|null>(null);
  const owner=accounts.find(a=>a.id===account);
  const directory = owner?.directory ?? defaultDirectory;
  const changeDirectory = useCallback((change: MailDirectoryChange, clearedGeneration?: number | null, id = account) => {
    const binding = source.current;
    if (!binding || !id) return;
    const current = binding.directories.get(id) ?? defaultDirectory;
    const next = clearedGeneration === undefined
      ? { ...current, ...change }
      : { ...defaultDirectory, generation: clearedGeneration ?? current.generation + 1 };
    binding.directories.set(id, next);
    setAccounts(rows => rows.map(row => row.id === id ? { ...row, directory: next } : row));
    if (clearedGeneration !== undefined) return;
    const previous = binding.pendingDirectories.get(id) ?? Promise.resolve();
    const saved = previous.then(() => {
      if (binding.directories.get(id)?.generation !== next.generation) return;
      return binding.invoke({ kind: "writeDirectoryPreferences", account: id, generation: next.generation, ...change });
    }).catch(() => { /* Keep the selected directory usable even if its preference cannot be saved. */ });
    binding.pendingDirectories.set(id, saved);
    void saved.then(() => {
      if (binding.pendingDirectories.get(id) === saved) binding.pendingDirectories.delete(id);
    });
  }, [account]);
  const setLabel = useCallback((current: string) => changeDirectory({ current }), [changeDirectory]);
  const setCollapsedBranches = useCallback((collapsed: readonly string[]) => changeDirectory({ collapsed }), [changeDirectory]);
  const resetDirectory = useCallback((generation?: number | null) => changeDirectory({}, generation ?? null), [changeDirectory]);
  const [gmailAuthorizations, setGmailAuthorizations] = useState(() => new Map<string, GmailAuthorization>());
  const latestAuthorizations = useRef({ gmail: gmailAuthorizations, alibaba: alibabaAuthorizations });
  latestAuthorizations.current = { gmail: gmailAuthorizations, alibaba: alibabaAuthorizations };
  const gmailAuthorization = gmailAuthorizations.get(account);
  const alibabaAuthorization = alibabaAuthorizations.get(account);
  const observedReadAccess = useMemo(() => {
    const access = new Map<string, boolean>();
    for (const [id, grant] of alibabaAuthorizations) access.set(id, grant.configured && !grant.readRejected);
    for (const [id, grant] of gmailAuthorizations) {
      if (grant.loss === "connection") access.set(id, false);
      else if (grant.read !== undefined) access.set(id, grant.read);
    }
    return access;
  }, [alibabaAuthorizations, gmailAuthorizations]);
  const gmail=owner?.provider==="gmail"&&gmailTransport;
  const alibaba=owner?.provider==="alibaba"&&transport;
  const activity=alibaba ? mailActivity?.account===account ? mailActivity.activity : "blocking" : null;
  const mailBusy=activity!==null;
  const accountSwitchBlocked=busy||activity==="blocking";
  const reportAlibabaBusy=useCallback((activity:AlibabaActivity)=>setMailActivity({account,activity}),[account]);
  async function run(fn:(isCurrent:()=>boolean)=>Promise<void>, onError?:(error:unknown)=>void) {
    if(lock.current)return;
    const requestSource = source.current;
    const isCurrent = () => source.current === requestSource;
    lock.current=true;setBusy(true);setError("");
    try{await fn(isCurrent)}catch(e){
      if (!isCurrent()) return;
      if(onError){onError(e);return}
      setError(localMailError(e));
    }finally{if(isCurrent()){lock.current=false;setBusy(false)}}
  }
  function applyAccount(id:string, rows:Draft[] | null, draftId?: string){
    if(id!==account){setPasswordOwner("");setMailActivity(null)}
    const refreshedDraft = draftId ? rows?.find(draft => draft.id === draftId) : undefined;
    setAccount(id);setDrafts(rows ?? []);setDraftsUnavailable(rows === null);setEdit(refreshedDraft ?? blank());
    setDirty(false);setAttachmentRefresh(null);
  }
  async function load(id:string, isCurrent:()=>boolean, draftId?: string){
    if (!isCurrent()) return;
    const rows = id ? await invoke<Draft[]>({kind:"drafts",account:id}).catch(() => null) : [];
    if (!isCurrent()) return;
    if (rows === null && id === account) {
      if (!draftsUnavailable) throw Error("mail_storage");
      return;
    }
    if (id !== account) setSearchVersion(version => version + 1);
    applyAccount(id,rows,id === account ? draftId : undefined);
  }
  function openReply(draft:Draft){
    setDrafts(old=>[draft,...old.filter(item=>item.id!==draft.id)]);
    setEdit(draft);setDirty(false);
    focusReply.current=draft.id;
  }
  async function replyFromCache(id:string, create:()=>Promise<Draft>, isCurrent:()=>boolean){
    if(mailBusy || draftsUnavailable || attachmentRefresh || !isCurrent() || !accounts.some(row=>row.id===id && (row.provider==="alibaba"||row.provider==="gmail")))return;
    await run(async()=>{
      if(!await discard() || !isCurrent())return;
      const rows=id===account ? undefined : await invoke<Draft[]>({kind:"drafts",account:id});
      if(!isCurrent())return;
      const draft=await create();
      if(!isCurrent())return;
      if(!draft?.id || !Number.isSafeInteger(draft.revision) || draft.revision<1)throw Error("mail_storage");
      if(rows)applyAccount(id,rows);
      openReply(draft);
    }, reason=>{throw reason});
  }
  useLayoutEffect(() => {
    const nextSource = { invoke, directories: new Map<string, MailDirectory>(), pendingDirectories: new Map<string, Promise<unknown>>() };
    source.current = nextSource;
    lock.current = true;
    setBusy(true);
    setError("");
    setView("mail");
    setAccounts([]);
    setAccount("");
    setDrafts([]);
    setEdit(blank());
    setDirty(false);
    setAttachmentRefresh(null);
    setDraftsUnavailable(false);
    setPasswordOwner("");
    setAlibabaAuthorizations(new Map());
    setGmailAuthorizations(new Map());
    setConnectionRevisions(new Map());
    setFocusAuthorization("");
    setAccountFeedback(null);
    setMailActivity(null);
    focusReply.current = undefined;
    attachmentFocus.current = null;
    void (async () => {
      try {
        const rows = await nextSource.invoke<MailAccount[]>({ kind: "accounts" });
        if (source.current !== nextSource) return;
        const id = preferredAccount(rows);
        const drafts = id ? await nextSource.invoke<Draft[]>({ kind: "drafts", account: id }).catch(() => null) : [];
        if (source.current !== nextSource) return;
        for (const row of rows) {
          if (row.directory) nextSource.directories.set(row.id, row.directory);
        }
        setAccounts(rows);
        setAccount(id);
        setDrafts(drafts ?? []);
        setDraftsUnavailable(drafts === null);
        setSearchVersion(version => version + 1);
      } catch {
        if (source.current === nextSource) setError(t("Could not access local mail data."));
      } finally {
        if (source.current === nextSource) {
          lock.current = false;
          setBusy(false);
        }
      }
    })();
    return () => { source.current = null; };
  }, [invoke]);
  useLayoutEffect(() => {
    if (view !== "mail" || !focusAuthorization || account !== focusAuthorization) return;
    mailBody.current?.querySelector<HTMLElement>("[data-mail-authorization]")?.focus();
    setFocusAuthorization("");
  }, [account, focusAuthorization, view]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=(e:BeforeUnloadEvent)=>{e.preventDefault();e.returnValue=""};
    window.addEventListener("beforeunload",warn);
    return()=>window.removeEventListener("beforeunload",warn);
  },[dirty]);
  useEffect(()=>{
    if(busy||mailBusy||!edit.id||focusReply.current!==edit.id)return;
    const timer=setTimeout(()=>{
      const body=composeBody.current;
      if(!body || body.matches(":disabled"))return;
      body.focus();
      if(document.activeElement===body)focusReply.current=undefined;
    });
    return()=>clearTimeout(timer);
  },[busy,mailBusy,edit.id]);
  useLayoutEffect(() => {
    const action = attachmentFocus.current;
    if (!action) return;
    if (action.account !== account || action.draftId !== edit.id) {
      attachmentFocus.current = null;
      return;
    }
    const { button } = action;
    const doc = button.ownerDocument;
    if (busy || mailBusy) {
      const focusMoved = (event: FocusEvent) => {
        if (event.target !== button && event.target !== doc.body) attachmentFocus.current = null;
      };
      doc.addEventListener("focusin", focusMoved);
      return () => doc.removeEventListener("focusin", focusMoved);
    }
    attachmentFocus.current = null;
    if (doc.activeElement !== doc.body && doc.activeElement !== button) return;
    const next = attachmentRefresh ? reloadDraftButton.current :
      button.isConnected && !button.matches(":disabled") ? button : addAttachmentButton.current;
    if (next && doc.activeElement !== next) next.focus();
  }, [account, edit.id, attachmentRefresh, busy, mailBusy]);
  const discard=async()=>!dirty||await window.confirm(t("Discard unsaved draft changes?"));
  function toggleAccountManagement() {
    setView(view === "accounts" ? "mail" : "accounts");
    const binding = source.current;
    if (view === "accounts" || !binding || lock.current || !accounts.some(row => row.draftCount !== undefined)) return;
    void invoke<MailAccount[]>({ kind: "accounts" }).then(rows => {
      if (source.current !== binding || lock.current) return;
      const counts = new Map(rows.map(row => [row.id, row.draftCount]));
      setAccounts(current => current === accounts
        ? current.map(row => ({ ...row, draftCount: counts.get(row.id) ?? row.draftCount }))
        : current);
    }).catch(() => { /* Account removal will recheck draft counts, even offline. */ });
  }
  function closeAccountManagement() {
    setView("mail");
    manageAccountsButton.current?.focus();
  }
  function openManagedMailbox(id: string, authorization = false) {
    const open = () => {
      closeAccountManagement();
      if (authorization) setFocusAuthorization(id);
    };
    if (id === account) {
      open();
      return;
    }
    void run(async isCurrent => {
      if (!await discard() || !isCurrent()) return;
      await load(id, isCurrent);
      if (isCurrent()) open();
    });
  }
  function invalidateManagedConnection({ id, provider }: MailAccount) {
    setConnectionRevisions(old => new Map(old).set(id, (old.get(id) ?? 0) + 1));
    if (provider === "gmail") setGmailAuthorizations(old => new Map(old).set(id, {
      read: false, send: false, revision: (old.get(id)?.revision ?? 0) + 1,
    }));
    if (provider === "alibaba") setAlibabaAuthorizations(old => new Map(old).set(id, {
      configured: false, readRejected: false, revision: (old.get(id)?.revision ?? 0) + 1,
    }));
    if (id === account) setPasswordOwner("");
  }
  async function manageAccount(target: MailAccount, action: AccountAction): Promise<boolean> {
    let completed = false;
    const id = target.id;
    const provider = target.provider === "gmail" ? gmailTransport : target.provider === "alibaba" ? transport : undefined;
    await run(async isCurrent => {
      setAccountFeedback(null);
      if (action.kind === "disconnect") {
        if (!provider) return;
        const receipt = await disconnectAccount(provider, target, action.clearCache).catch(async reason => {
          if (!isCurrent()) throw reason;
          invalidateManagedConnection(target);
          if (action.clearCache) {
            // The provider may have cleared the cache before a vault error.
            const rows = await invoke<MailAccount[]>({ kind: "accounts" }).catch(() => []);
            const saved = rows.find(row => row.id === id)?.directory;
            if (isCurrent() && saved && saved.generation !== (target.directory ?? defaultDirectory).generation) {
              changeDirectory({}, saved.generation, id);
              window.dispatchEvent(new CustomEvent("studio-mail-cache-cleared", { detail: id }));
            }
          }
          throw reason;
        });
        if (!isCurrent()) return;
        invalidateManagedConnection(target);
        if (action.clearCache) {
          changeDirectory({}, receipt.directoryGeneration ?? null, id);
          window.dispatchEvent(new CustomEvent("studio-mail-cache-cleared", { detail: id }));
        }
        const message = target.provider === "gmail" && receipt.revoked === false
          ? t("Disconnected on this device. Review Google account permissions to confirm revocation.")
          : t("Account disconnected on this device.");
        setAccountFeedback({ id, message, error: false });
      } else if (action.kind === "removeAccount") {
        if ((id === account && !await discard()) || !isCurrent()) return;
        const revocationUnconfirmed = await removeManagedAccount({
          invoke, provider, target, confirmDrafts: action.confirmDrafts, isCurrent,
          onDraftCount: draftCount => setAccounts(old => old.map(row => row.id === id ? { ...row, draftCount } : row)),
          onDisconnect: () => invalidateManagedConnection(target),
        });
        if (!isCurrent()) return;
        source.current?.directories.delete(id);
        const remaining = accounts.filter(row => row.id !== id);
        setAccounts(rows => rows.filter(row => row.id !== id));
        window.dispatchEvent(new CustomEvent("studio-mail-cache-cleared", { detail: id }));
        if (id === account) await load(preferredAccount(remaining), isCurrent);
        if (isCurrent() && revocationUnconfirmed) setError(t("Disconnected on this device. Review Google account permissions to confirm revocation."));
      } else if (action.kind === "updateAccount") {
        const { displayName } = await invoke<{ displayName: string }>({ ...action, account: id });
        if (!isCurrent()) return;
        setAccounts(rows => rows.map(row => row.id === id ? { ...row, displayName } : row));
      } else {
        await invoke({ ...action, account: id });
        if (!isCurrent()) return;
        setAccounts(rows => rows.map(row => ({ ...row, isDefault: row.id === id })));
      }
      completed = isCurrent();
    }, reason => {
      const message = action.kind === "disconnect" ? t("Could not disconnect this account.") : localMailError(reason);
      setAccountFeedback({ id, message, error: true });
    });
    return completed;
  }
  async function addManagedAccount(provider: "gmail" | "alibaba", address: string): Promise<boolean> {
    let added = false;
    await run(async isCurrent => {
      const { id } = await invoke<{ id: string }>({ kind: "add", provider, address });
      if (!isCurrent()) return;
      if (!id) throw Error("mail_storage");
      added = true;
      try {
        const rows = await invoke<MailAccount[]>({ kind: "accounts" });
        const binding = source.current;
        if (isCurrent() && binding) {
          const refreshed = rows.map(row => {
            const directory = binding.directories.get(row.id) ?? row.directory;
            if (directory) binding.directories.set(row.id, directory);
            return { ...row, directory };
          });
          setAccounts(refreshed);
        }
      } catch {
        if (!isCurrent()) return;
        const normalized = address.trim().replace(/[A-Z]/g, letter => letter.toLowerCase());
        setAccounts(rows => rows.some(row => row.id === id)
          ? rows : [...rows, { id, provider, address: normalized }]);
        setError(t("The account was added. Reopen Mail to refresh the local account list."));
      }
    });
    return added;
  }
  function change(key:"recipient"|"subject"|"body",value:string){setEdit({...edit,[key]:value});setDirty(true)}
  async function readDraftAttachments(target: AttachmentRefresh, isCurrent: () => boolean) {
    try {
      const rows = await invoke<Draft[]>({kind:"drafts",account:target.account});
      if (!isCurrent()) return;
      const draft = rows.find(row => row.id === target.id);
      if (draft && (!Number.isSafeInteger(draft.revision) || draft.revision < target.revision)) throw Error("mail_conflict");
      setDrafts(rows);
      setEdit(draft ?? blank());
      setAttachmentRefresh(null);
      if (target.receiptError && (!draft || draft.revision === target.revision)) setError(target.receiptError);
    } catch {
      if (isCurrent()) setAttachmentRefresh(target);
    }
  }
  async function changeAttachment(isCurrent: () => boolean, attachment?:string) {
    if (!edit.id || attachmentRefresh) return;
    const target = {account, id: edit.id, revision: edit.revision};
    let result: {changed: boolean; revision?: number};
    try {
      result = await invoke({
        kind: attachment ? "removeAttachment" : "pickAttachment", ...target, ...(attachment ? {attachment} : {}),
      });
      if (typeof result?.changed !== "boolean") throw Error("mail_storage");
    } catch (reason) {
      if (!isCurrent()) return;
      if (attachmentPreWriteErrors.has(String(reason).replace(/^Error:\s*/, ""))) throw reason;
      // Recover from the saved draft. Repeating the attachment action could open a second picker or write again.
      await readDraftAttachments({...target, receiptError: localMailError(reason)}, isCurrent);
      return;
    }
    if (result.changed && isCurrent()) {
      await readDraftAttachments({...target, revision: result.revision ?? target.revision + 1}, isCurrent);
    }
  }
  function startAttachment(button: HTMLButtonElement, attachment?: string) {
    void run(isCurrent => {
      if (edit.id && button.ownerDocument.activeElement === button) {
        attachmentFocus.current = { account, draftId: edit.id, button };
      }
      return changeAttachment(isCurrent, attachment);
    });
  }
  function reportGmailGrant(access: GmailAccess, authorized = false) {
    setGmailAuthorizations(current => {
      const previous = current.get(account);
      // Local status may return the stale scope after cancellation or switching accounts.
      if (previous?.loss && !authorized) return new Map(current).set(account, { ...previous, read: access.read });
      const revision = previous?.revision ?? 0;
      return new Map(current).set(account, { ...access, revision: authorized ? revision + 1 : revision });
    });
  }
  function gmailGrantLost(loss: GmailGrantLoss) {
    // A request using an old grant can finish after the account has been reauthorized.
    setGmailAuthorizations(current => {
      const grant = current.get(account);
      if (!grant || grant.revision !== gmailAuthorization?.revision) return current;
      return new Map(current).set(account, { ...grant, send: false, loss: grant.loss === "connection" ? "connection" : loss });
    });
  }
  function reportAlibabaCredential(configured?: boolean, passwordChanged = false) {
    setPasswordOwner(configured ? account : "");
    if (configured === undefined) return;
    setAlibabaAuthorizations(current => {
      const previous = current.get(account);
      if (previous?.configured === configured && !passwordChanged) return current;
      return new Map(current).set(account, {
        configured,
        revision: (previous?.revision ?? 0) + (passwordChanged ? 1 : 0),
        readRejected: !passwordChanged && previous?.readRejected === true,
      });
    });
  }
  function reportAlibabaReadRejection(rejected: boolean) {
    setAlibabaAuthorizations(current => {
      const grant = current.get(account);
      if (!grant || grant.readRejected === rejected || grant.revision !== alibabaAuthorization?.revision) return current;
      return new Map(current).set(account, { ...grant, readRejected: rejected });
    });
  }
  function searchReadRejected(id: string, provider: string) {
    if (provider === "gmail") {
      const revision = gmailAuthorizations.get(id)?.revision ?? 0;
      if ((latestAuthorizations.current.gmail.get(id)?.revision ?? 0) !== revision) return false;
      setGmailAuthorizations(current => {
        const previous = current.get(id);
        if ((previous?.revision ?? 0) !== revision) return current;
        return new Map(current).set(id, {
          read: previous?.read ?? false, send: false, revision, loss: "connection",
        });
      });
      return true;
    } else if (provider === "alibaba") {
      const revision = alibabaAuthorizations.get(id)?.revision ?? 0;
      if ((latestAuthorizations.current.alibaba.get(id)?.revision ?? 0) !== revision) return false;
      setAlibabaAuthorizations(current => {
        const previous = current.get(id);
        if ((previous?.revision ?? 0) !== revision) return current;
        return new Map(current).set(id, {
          configured: previous?.configured ?? false, revision, readRejected: true,
        });
      });
      return true;
    }
    return false;
  }
  const recoveringAttachments = attachmentRefresh !== null;
  const draftBlocked = busy || recoveringAttachments || draftsUnavailable;
  const savedDraftReady = Boolean(edit.id) && !recoveringAttachments;
  const canDownloadFromCurrent = gmail
    ? observedReadAccess.get(account) === true
    : alibaba ? passwordOwner === account && !alibabaAuthorization?.readRejected : undefined;
  return <section className="mail-local">
    <header className="ui-toolbar mail-header">
      <h2>{t("Mail")}</h2>
      <div className="ui-toolbar mail-header-actions">
        <button
          className="ui-button ui-button--secondary"
          type="button"
          ref={manageAccountsButton}
          disabled={preferences.phase === "saving" || (view === "accounts" && busy)}
          onClick={toggleAccountManagement}
        >{t(view === "accounts" ? "Back to mail" : "Manage mail accounts")}</button>
        {preferencesTransport && <button
          className="ui-button ui-button--secondary"
          type="button"
          disabled={preferences.phase === "saving" || (view === "accounts" && busy)}
          onClick={() => setView(previous => previous === "settings" ? "mail" : "settings")}
        >{t(view === "settings" ? "Back to mail" : "Mail settings")}</button>}
      </div>
    </header>
    {view === "accounts" && <MailAccountManagement
      accounts={accounts} current={account} gmail={gmailTransport} alibaba={transport}
      gmailLoss={id => gmailAuthorizations.get(id)?.loss}
      alibabaReadRejected={id => alibabaAuthorizations.get(id)?.readRejected === true}
      connectionRevision={id => connectionRevisions.get(id) ?? 0} feedback={accountFeedback}
      busy={accountSwitchBlocked} addingBlocked={busy || mailBusy} onOpen={openManagedMailbox} onAdd={addManagedAccount} onAction={manageAccount}
    />}
    {view === "settings" && <MailSettings preferences={preferences} />}
    <div hidden={view !== "mail"} ref={mailBody}>
    {!alibaba&&!gmail&&<p>{t("Local drafts only. No mailbox is connected.")}</p>}
    {accounts.length > 0 && <label>{t("Mail account")}
      <select className="ui-select" value={account} disabled={accountSwitchBlocked} onChange={event => {
        const id = event.target.value;
        if (id) void run(async isCurrent => { if (await discard()) await load(id, isCurrent); });
      }}>
        {!account && <option value="" disabled>{t("Select a mailbox")}</option>}
        {accounts.map(row => <option value={row.id} key={row.id}>
          {row.displayName ? `${row.displayName} · ` : ""}{row.address} · {row.provider === "gmail" ? t("Gmail") : t("Alibaba Mail")}
        </option>)}
      </select>
    </label>}
    {account&&<CachedMailSearch key={`search-${searchVersion}`} accounts={accounts} current={account} invoke={invoke} gmail={gmailTransport} alibaba={transport} canDownloadFromCurrent={canDownloadFromCurrent}
      observedReadAccess={observedReadAccess} onReadRejected={searchReadRejected}
      onReply={replyFromCache} replyBlocked={draftBlocked||mailBusy}/>}
    {gmail&&owner&&<GmailInbox key={`${account}:${connectionRevisions.get(account) ?? 0}`} id={account} address={owner.address} label={directory.current} setLabel={setLabel} invoke={gmail} onGrant={reportGmailGrant}
      collapsedBranches={directory.collapsed} onCollapsedChange={setCollapsedBranches} onDirectoryCleared={resetDirectory}
      grantLoss={gmailAuthorization?.loss} onGrantLost={gmailGrantLost} onReply={replyFromCache} draftBusy={draftBlocked} autoDownloadMessageBody={preferences.autoDownloadMessageBody}/>}
    {alibaba&&<AlibabaInbox key={`${account}:${connectionRevisions.get(account) ?? 0}`} id={account} folder={directory.current} setFolder={setLabel} invoke={alibaba} discard={discard} onBusy={reportAlibabaBusy}
      collapsedBranches={directory.collapsed} onCollapsedChange={setCollapsedBranches} onDirectoryCleared={resetDirectory}
      onConfigured={reportAlibabaCredential} readRejected={alibabaAuthorization?.readRejected} onReadRejection={reportAlibabaReadRejection}
      onReply={openReply} draftBusy={draftBlocked} autoDownloadMessageBody={preferences.autoDownloadMessageBody}/>}
    {account&&draftsUnavailable&&<fieldset disabled={busy||mailBusy}><legend>{t("Mail drafts")}</legend>
      <p role="alert">{t("Could not load this account’s saved drafts.")}</p>
      <button className="ui-button" type="button" onClick={()=>void run(isCurrent=>load(account,isCurrent))}>{t("Reload drafts")}</button>
    </fieldset>}
    {account&&!draftsUnavailable&&<fieldset disabled={busy||mailBusy}><legend>{t("Mail drafts")}</legend>
    {edit.gmailReply&&<p>{t("Changing the recipient or subject sends this as a new message.")}</p>}
    <div className="mail-list"><button className="ui-button" type="button" disabled={recoveringAttachments} onClick={()=>void run(async()=>{if(await discard()){setEdit(blank());setDirty(false)}})}>{t("New draft")}</button>
    <button className="ui-button" type="button" ref={reloadDraftButton} onClick={()=>void run(async isCurrent=>{
      if (attachmentRefresh) await readDraftAttachments(attachmentRefresh, isCurrent);
      else if(await discard()) await load(account,isCurrent,edit.id);
    })}>{t(attachmentRefresh ? "Reload draft attachments" : "Reload drafts")}</button>
    {drafts.map(d=><button className="ui-button" key={d.id} type="button" disabled={recoveringAttachments} aria-pressed={edit.id===d.id} onClick={()=>void run(async()=>{if(await discard()){setEdit(d);setDirty(false)}})}>{d.subject||d.recipient||t("Untitled draft")}</button>)}</div>
    {attachmentRefresh&&<p role="alert">{t(attachmentRefresh.receiptError
      ? "Could not confirm the attachment change. Reload the draft attachments to continue."
      : "Attachment change saved. Reload the draft attachments to continue.")}</p>}
    <label>{t("Recipient")}<input className="ui-input" disabled={recoveringAttachments} value={edit.recipient} onChange={e=>change("recipient",e.target.value)} /></label>
    <label>{t("Mail subject")}<input className="ui-input" disabled={recoveringAttachments} value={edit.subject} onChange={e=>change("subject",e.target.value)} /></label>
    <label>{t("Message body")}<textarea className="ui-textarea" id="studio-mail-compose-body" ref={composeBody} rows={8} disabled={recoveringAttachments} value={edit.body} onChange={e=>change("body",e.target.value)} /></label>
    <button className="ui-button" type="button" disabled={!dirty||recoveringAttachments} onClick={()=>void run(async()=>{
      const saved=await invoke<{id:string,revision:number}>({kind:"save",account,id:edit.id,revision:edit.revision,recipient:edit.recipient,subject:edit.subject,body:edit.body});const d={...edit,...saved};setEdit(d);setDirty(false);setDrafts(old=>[d,...old.filter(item=>item.id!==d.id)]);
    })}>{t("Save draft")}</button>
    {savedDraftReady && <div>
      <button className="ui-button" type="button" ref={addAttachmentButton} disabled={dirty} onClick={event=>startAttachment(event.currentTarget)}>{t("Add attachment")}</button>
      {edit.attachments?.map(file=><div key={file.id}>{file.name} ({file.size} B) <button className="ui-button" type="button" disabled={dirty} onClick={event=>startAttachment(event.currentTarget,file.id)}>{t("Remove attachment")}</button></div>)}
    </div>}
    {gmail&&owner&&savedDraftReady&&!dirty&&<MailDelivery key={JSON.stringify([account,edit.id,edit.revision])} provider="gmail" invoke={gmail} id={account} address={owner.address} draft={edit}
      configured={gmailAuthorization?.send === true} onGmailGrantLost={gmailGrantLost}/>}
    {alibaba&&owner&&savedDraftReady&&!dirty&&<MailDelivery key={JSON.stringify([account,edit.id,edit.revision])} invoke={alibaba} id={account} address={owner.address} draft={edit} configured={passwordOwner===account}/>}
    {savedDraftReady&&<button className="ui-button" type="button" onClick={()=>{void run(async()=>{if(!await window.confirm(t("Delete this local draft?")))return;
      await invoke({kind:"delete",account,id:edit.id,revision:edit.revision});setDrafts(old=>old.filter(item=>item.id!==edit.id));setEdit(blank());setDirty(false);
    })}}>{t("Delete draft")}</button>}</fieldset>}
    </div>
    {error&&<p role="alert">{error}</p>}</section>;
}
export function setupMailApp(invoke:Invoke,transport?:Invoke,gmailTransport?:Invoke) {
  let root:Root|null=null;
  let mount:HTMLElement|null=null;
  return {
    renderContent(el:HTMLElement){
      if(!mount){mount=document.createElement("div");mount.className="plugin-app-mount";root=createRoot(mount)}
      if(mount.parentNode!==el)el.append(mount);
      root?.render(<Mail invoke={invoke} transport={transport} gmailTransport={gmailTransport} preferencesTransport={invoke}/>);
    },
    deactivate(){},destroy(){root?.unmount();root=null;mount?.remove();mount=null},
    handlesCommand(id:string){return id==="mail.open"},executeCommand(){},async refresh(){},async setTarget(){}
  };
}
