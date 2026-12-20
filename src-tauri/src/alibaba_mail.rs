//! Trusted workspace IPC for the Alibaba mail adapter. Browser pages and Pi have no route to it.
use crate::mail_attachment::selection as attachment_selection;
use rusqlite::{Connection, OpenFlags};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::sync::{Mutex, MutexGuard};
use studio_alibaba_mail::{Alibaba, Cursor, Mailbox};
use tauri::WebviewWindow;
use zeroize::Zeroizing;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    ReplyDraft {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uid: u32,
    },
    ForwardDraft {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uid: u32,
    },
    SetStar {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uid: u32,
        starred: bool,
    },
    SetRead {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uids: Vec<u32>,
        read: bool,
    },
    MoveMessages {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uids: Vec<u32>,
        target_folder: String,
    },
    TrashMessages {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uids: Vec<u32>,
    },
    CredentialStatus {
        account_id: String,
    },
    SetPassword {
        account_id: String,
        password: String,
    },
    ForgetPassword {
        account_id: String,
        #[serde(default)]
        clear_cache: bool,
    },
    Folders { account_id: String },
    CachedFolders { account_id: String },
    Sync {
        account_id: String,
        folder: Option<String>,
        cursor: Option<Cursor>,
        limit: u8,
    },
    CatchUp { account_id: String, folder: Option<String>, limit: u8 },
    CachedPage {
        account_id: String,
        folder: Option<String>,
        cursor: Option<Cursor>,
        limit: u8,
    },
    Read {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uid: u32,
    },
    CancelAttachmentPreview { account_id: String, request_id: String },
    DownloadAttachment {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uid: u32,
        part: usize,
        selection: String,
        #[serde(default)]
        preview: bool,
        request_id: Option<String>,
        batch: Option<crate::mail_attachment::batch::BatchTarget>,
    },
    CachedBody {
        account_id: String,
        folder: Option<String>,
        uid_validity: u32,
        uid: u32,
    },
    Send {
        account_id: String,
        draft_id: String,
        revision: u64,
        confirmed: bool,
        reply: Option<MessageRef>,
    },
    Delivery {
        account_id: String,
        draft_id: String,
        revision: u64,
    },
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct MessageRef {
    uid_validity: u32,
    uid: u32,
}
impl Request {
    fn account(&self) -> &str {
        match self {
            Self::ReplyDraft { account_id, .. }
            | Self::ForwardDraft { account_id, .. }
            | Self::SetRead { account_id, .. }
            | Self::SetStar { account_id, .. }
            | Self::MoveMessages { account_id, .. }
            | Self::TrashMessages { account_id, .. }
            | Self::CredentialStatus { account_id }
            | Self::SetPassword { account_id, .. }
            | Self::ForgetPassword { account_id, .. }
            | Self::Folders { account_id }
            | Self::CachedFolders { account_id }
            | Self::CatchUp { account_id, .. }
            | Self::Sync { account_id, .. }
            | Self::CachedPage { account_id, .. }
            | Self::Read { account_id, .. }
            | Self::CancelAttachmentPreview { account_id, .. }
            | Self::DownloadAttachment { account_id, .. }
            | Self::CachedBody { account_id, .. }
            | Self::Send { account_id, .. }
            | Self::Delivery { account_id, .. } => account_id,
        }
    }
}
// Pair a confirmation's generation check and credential read with keyring
// changes. The picker and the IMAP request never hold this lock.
static ATTACHMENT_AUTHORIZATION: Mutex<()> = Mutex::new(());
static MESSAGE_MUTATIONS: [Mutex<()>; 32] = [const { Mutex::new(()) }; 32];

fn attachment_authorization() -> Result<MutexGuard<'static, ()>, &'static str> {
    ATTACHMENT_AUTHORIZATION.lock().map_err(|_| "mail_storage")
}

fn credential(scope: &str, account: &str) -> Result<keyring::Entry, String> {
    if !crate::desktop_profile::system_credentials_enabled() {
        return Err("mail_credentials_disabled".into());
    }
    let root = crate::app_paths::data_root()?
        .canonicalize()
        .map_err(|_| "mail_storage")?;
    let profile = root.to_string_lossy();
    #[cfg(windows)]
    let profile = profile.to_lowercase();
    let test = crate::desktop_profile::test_profile_name().unwrap_or("");
    let digest =
        Sha256::digest(format!("alibaba\0{profile}\0{test}\0{scope}\0{account}").as_bytes());
    keyring::Entry::new("ZiCode Studio Mail", &format!("mail-{digest:x}"))
        .map_err(|_| "mail_vault_unavailable".into())
}
fn password(scope: &str, account: &str) -> Result<Zeroizing<String>, String> {
    credential(scope, account)?
        .get_password()
        .map(Zeroizing::new)
        .map_err(|e| {
            match e {
                keyring::Error::NoEntry => "mail_password_missing",
                _ => "mail_vault_unavailable",
            }
            .into()
        })
}
#[tauri::command]
pub(crate) async fn mail_alibaba(
    window: WebviewWindow,
    workspace_id: String,
    request: Request,
) -> Result<Value, String> {
    crate::resource_export_picker::context(&window, &workspace_id)?;
    use crate::mail_attachment::cancellation;
    let active = match &request {
        Request::CancelAttachmentPreview { account_id, request_id } => {
            cancellation::cancel("alibaba", window.label(), account_id, request_id)?;
            return Ok(Value::Null);
        }
        Request::DownloadAttachment { preview: true, account_id, request_id, .. } => Some(
            cancellation::register("alibaba", window.label(), account_id,
                request_id.as_deref().ok_or("mail_preview_invalid")?)?
        ),
        _ => None,
    };
    tauri::async_runtime::spawn_blocking(move || {
        crate::resource_export_picker::context(&window,&workspace_id)?;
        let root=crate::app_paths::data_root()?.canonicalize().map_err(|_|"mail_storage")?;
        let directory=root.join("mail");
        if directory.canonicalize().map_err(|_|"mail_storage")?!=directory{return Err("mail_storage".into())}
        let path=directory.join("mail.sqlite3");
        let mut db=Connection::open_with_flags(path,OpenFlags::SQLITE_OPEN_READ_WRITE|OpenFlags::SQLITE_OPEN_NOFOLLOW).map_err(|_|"mail_storage")?;
        db.busy_timeout(std::time::Duration::from_secs(3)).map_err(|_|"mail_storage")?;
        let id=request.account().to_owned();
        uuid::Uuid::parse_str(&id).map_err(|_|"mail_account_not_found")?;
        let _mutation = if matches!(request, Request::SetStar { .. } | Request::SetRead { .. } | Request::MoveMessages { .. } | Request::TrashMessages { .. }) {
            let mut hash = DefaultHasher::new();
            (&workspace_id, &id).hash(&mut hash);
            Some(MESSAGE_MUTATIONS[hash.finish() as usize % MESSAGE_MUTATIONS.len()].lock().map_err(|_| "mail_storage")?)
        } else {
            None
        };
        let mut mailbox=Mailbox::open(&mut db,&workspace_id,&id)?;
        match &request {
            Request::CatchUp{folder,..} | Request::Sync{folder,..} | Request::CachedPage{folder,..} | Request::Read{folder,..}
            | Request::CachedBody{folder,..} | Request::ReplyDraft{folder,..} | Request::DownloadAttachment{folder,..}
            | Request::ForwardDraft{folder,..} | Request::SetStar{folder,..} | Request::SetRead{folder,..} | Request::MoveMessages{folder,..}
            | Request::TrashMessages{folder,..}
                => mailbox.select_folder(folder.as_deref().unwrap_or("INBOX"))?,
            _ => {}
        }
        let mut adapter=Alibaba::default();
        if let Some(preview) = &active {
            preview.transfer.check()?;
            let transfer = preview.transfer.clone();
            adapter.observe_imap_connection(move |stream| transfer.bind(stream));
        }
        let vault=||credential(&workspace_id,&id);
        let pwd=||password(&workspace_id,&id);
        let attachment_scope = |mailbox: &Mailbox<'_>, epoch: u32, uid: u32| {
            json!(["alibaba", workspace_id, id, mailbox.folder(), epoch, uid, mailbox.cache_generation()])
        };
        match request {
          Request::ReplyDraft{uid_validity,uid,..}=>Ok(mailbox.reply_draft(&uuid::Uuid::new_v4().to_string(),uid_validity,uid)?),
          Request::ForwardDraft{uid_validity,uid,..}=>Ok(mailbox.forward_draft(&uuid::Uuid::new_v4().to_string(),uid_validity,uid)?),
          Request::SetStar{uid_validity,uid,starred,..}=>Ok(json!(mailbox.set_star(&adapter,pwd()?.as_str(),uid_validity,uid,starred)?)),
          Request::SetRead{uid_validity,uids,read,..}=>Ok(json!(mailbox.set_read(&adapter,pwd()?.as_str(),uid_validity,&uids,read)?)),
          Request::MoveMessages{uid_validity,uids,target_folder,..}=>Ok(json!(mailbox.move_messages(&adapter,pwd()?.as_str(),uid_validity,&uids,&target_folder)?)),
          Request::TrashMessages{uid_validity,uids,..}=>Ok(json!(mailbox.trash_messages(&adapter,pwd()?.as_str(),uid_validity,&uids)?)),
          Request::CredentialStatus{..}=>{
            if !crate::desktop_profile::system_credentials_enabled(){return Ok(json!({"configured":false,"enabled":false}))}
            let configured=match vault()?.get_password(){Ok(secret)=>!Zeroizing::new(secret).is_empty(),Err(keyring::Error::NoEntry)=>false,Err(_)=>return Err("mail_vault_unavailable".into())};
            Ok(json!({"configured":configured,"enabled":true}))
          }
          Request::SetPassword{password,..}=>{
            let value=Zeroizing::new(password);
            if value.is_empty()||value.len()>1024||value.contains(['\0','\r','\n']){return Err("mail_invalid_password".into())}
            let _authorization = attachment_authorization()?;
            let entry = vault()?;
            // Expire old confirmations before publishing a replacement credential.
            mailbox.invalidate_pending_operations()?;
            entry.set_password(&value).map_err(|_| "mail_vault_unavailable")?;
            Ok(json!({"configured":true}))
          }
          Request::ForgetPassword{clear_cache,..}=>{
            let _authorization = attachment_authorization()?;
            if crate::desktop_profile::system_credentials_enabled() {
                let entry = vault()?;
                mailbox.invalidate_pending_operations()?;
                match entry.delete_credential() {
                    Ok(()) | Err(keyring::Error::NoEntry) => {}
                    Err(_) => return Err("mail_vault_unavailable".into()),
                }
            }
            let directory_generation = if clear_cache { mailbox.clear_cache()? } else { None };
            Ok(json!({"configured":false,"directoryGeneration":directory_generation}))
          }
          Request::Folders{..}=>Ok(json!(mailbox.folders(&adapter,pwd()?.as_str())?)),
          Request::CachedFolders{..}=>Ok(json!(mailbox.cached_folders()?)),
          Request::CatchUp{limit,..}=>Ok(json!(mailbox.catch_up(&adapter,pwd()?.as_str(),limit)?)),
          Request::Sync{cursor,limit,..}=>Ok(json!(mailbox.sync(&adapter,pwd()?.as_str(),cursor,limit)?)),
          Request::CachedPage{cursor,limit,..}=>Ok(json!(mailbox.cached_page(cursor,limit)?)),
          Request::Read{uid_validity,uid,..}=>{
              let body = mailbox.read(&adapter,pwd()?.as_str(),uid_validity,uid)?;
              Ok(attachment_selection::expose(json!(body), &attachment_scope(&mailbox,uid_validity,uid)))
          }
          Request::CachedBody{uid_validity,uid,..}=>{
              let body = mailbox.cached_body(uid_validity,uid)?;
              Ok(attachment_selection::expose(json!(body), &attachment_scope(&mailbox,uid_validity,uid)))
          }
          Request::CancelAttachmentPreview{..}=>Err("mail_preview_cancelled".into()),
          Request::DownloadAttachment{uid_validity,uid,part,selection,batch,preview,..}=>{
              let selected_attachment = || -> Result<studio_alibaba_mail::Attachment, &'static str> {
                  mailbox.attachment_is_current(uid_validity)?;
                  let body = mailbox.cached_body(uid_validity,uid).map_err(|error| {
                      if error == "mail_cache_empty" { "mail_attachment_missing" } else { error }
                  })?;
                  let attachment = body.attachments.into_iter().nth(part).filter(|item| item.id == part)
                      .ok_or("mail_attachment_missing")?;
                  attachment_selection::check(&attachment_scope(&mailbox,uid_validity,uid), &json!(attachment), &selection)?;
                  Ok(attachment)
              };
              let attachment = selected_attachment()?;
              let target = if preview {
                  if batch.is_some() {return Err("mail_preview_unsupported".into())}
                  crate::mail_attachment::ReadTarget::Preview(
                      crate::mail_attachment::preview::Format::select(&attachment.name,attachment.size as u64)?,
                      active.as_ref().ok_or("mail_preview_invalid")?.transfer.preview_token(),
                  )
              } else {
                  let Some(target)=crate::mail_attachment::destination(&window,&workspace_id,&attachment.name,&selection,batch)? else { return Ok(json!({"saved":false})); };
                  crate::mail_attachment::ReadTarget::Save(target)
              };
              crate::resource_export_picker::context(&window,&workspace_id)?;
              let password = {
                  let _authorization = attachment_authorization()?;
                  selected_attachment()?;
                  pwd()?
              };
              if let Some(preview) = &active { preview.transfer.check()?; }
              let bytes = mailbox.read_attachment(&adapter, password.as_str(), uid_validity, uid, &attachment)?;
              drop(password);
              if let Some(preview) = &active { preview.transfer.check()?; }
              let _authorization = attachment_authorization()?;
              crate::resource_export_picker::context(&window,&workspace_id)?;
              selected_attachment()?;
              target.verify()?;
              let response = target.present(&bytes)?;
              target.complete();
              Ok(response)
          }
          Request::Send{draft_id,revision,confirmed,reply,..}=>{
              if !confirmed {return Err("mail_confirmation_required".into())}
              Ok(json!({"status":mailbox.send(&adapter,pwd()?.as_str(),&draft_id,revision,true,reply.map(|r|(r.uid_validity,r.uid)))?}))
          }
          Request::Delivery{draft_id,revision,..}=>Ok(json!({"status":mailbox.delivery(&draft_id,revision)?})),
        }
    }).await.map_err(|_|"mail_worker_failed")?
}
