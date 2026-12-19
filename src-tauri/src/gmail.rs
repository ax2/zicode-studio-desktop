mod api;
mod attachment;
#[cfg(test)]
pub(crate) use api::{attachment as fetch_test_attachment, read as read_test_message};
#[cfg(test)]
pub(crate) use attachment::consume_confirmed;
mod management;
#[cfg(test)]
mod authorization_tests;
mod oauth;
pub(crate) mod reply;
mod sign_in;
mod sync;
mod store;
#[cfg(test)]
mod tests;

use oauth::{Config, Result, MODIFY, READ, SEND};
use crate::mail_attachment::selection as attachment_selection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use sign_in::SignIns;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
};
use tauri::{Manager, WebviewWindow};
use tokio_util::sync::CancellationToken;
use uuid::Uuid;
use zeroize::{Zeroize, Zeroizing};
const TOKEN: &str = "https://oauth2.googleapis.com/token";
const REVOKE: &str = "https://oauth2.googleapis.com/revoke";
const SERVICE: &str = "ZiCode Studio Gmail";
#[derive(Serialize, Deserialize)]
struct Saved {
    refresh: String,
    scope: String,
    client_id: String,
}
impl Drop for Saved {
    fn drop(&mut self) {
        self.refresh.zeroize();
    }
}
fn updated_grant(old: &Saved, refresh: Option<String>, scope: &str) -> Option<Saved> {
    let refresh = refresh.filter(|s| !s.is_empty());
    if refresh.is_none() && old.scope == scope {
        return None;
    }
    Some(Saved {
        refresh: refresh.unwrap_or_else(|| old.refresh.clone()),
        scope: scope.into(),
        client_id: old.client_id.clone(),
    })
}
fn read_secret(key: &str) -> Result<Option<Saved>> {
    let entry = keyring::Entry::new(SERVICE, key).map_err(|_| "gmail_credentials_unavailable")?;
    match entry.get_password() {
        Ok(raw) => serde_json::from_str(&Zeroizing::new(raw))
            .map(Some)
            .map_err(|_| "gmail_reauthorize"),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err("gmail_credentials_unavailable"),
    }
}
fn save_secret(key: &str, saved: &Saved) -> Result<()> {
    let raw =
        Zeroizing::new(serde_json::to_string(saved).map_err(|_| "gmail_credentials_unavailable")?);
    keyring::Entry::new(SERVICE, key)
        .and_then(|e| e.set_password(&raw))
        .map_err(|_| "gmail_credentials_unavailable")
}
fn clear_secret(key: &str) -> Result<()> {
    match keyring::Entry::new(SERVICE, key).and_then(|e| e.delete_credential()) {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err("gmail_credentials_unavailable"),
    }
}
#[derive(Default)]
struct Gate {
    generation: u64,
    stop: CancellationToken,
    sign_ins: SignIns,
}
impl Gate {
    fn invalidate(&mut self) {
        self.stop.cancel();
        self.stop = CancellationToken::new();
        self.generation = self.generation.wrapping_add(1);
    }

    fn start_sign_in(&mut self, owner: &str, id: Uuid) -> Result<()> {
        self.sign_ins.start(owner, id)?;
        self.invalidate();
        Ok(())
    }

    fn cancel_sign_in(&mut self, owner: &str, id: Uuid) {
        if self.sign_ins.cancel(owner, id) {
            self.invalidate();
        }
    }
}
#[derive(Default)]
struct AccountGate {
    state: Mutex<Gate>,
    network: tokio::sync::Mutex<()>,
}
struct SignInAttempt<'a> {
    account: &'a AccountGate,
    id: Uuid,
}
impl Drop for SignInAttempt<'_> {
    fn drop(&mut self) {
        if let Ok(mut gate) = self.account.state.lock() {
            gate.sign_ins.finish(self.id);
        }
    }
}
type Gates = Mutex<HashMap<String, Arc<AccountGate>>>;
static GATES: OnceLock<Gates> = OnceLock::new();
fn allowed(scope: &str, s: &str) -> bool {
    scope.split_ascii_whitespace().any(|x| x == s)
}
fn consent_scope(requested: &str, granted: &str) -> String {
    [READ, SEND, MODIFY]
        .into_iter()
        .filter(|s| allowed(requested, s) && allowed(granted, s))
        .collect::<Vec<_>>()
        .join(" ")
}
fn perms(scopes: &str) -> Value {
    json!({"connected":true,"read":can_read(scopes),"send":allowed(scopes,SEND),"modify":allowed(scopes,MODIFY)})
}
fn can_read(scopes: &str) -> bool {
    allowed(scopes, READ) || allowed(scopes, MODIFY)
}
fn permitted(scopes: &str, need: &str) -> bool {
    if need == READ { can_read(scopes) } else { allowed(scopes, need) }
}
fn grant_matches_client(saved: &Saved, client_id: &str) -> bool {
    saved.client_id == client_id
}
fn saved_grant_status(saved: Option<&Saved>, client_id: Option<&str>) -> Value {
    let Some(saved) = saved else {
        return json!({"connected":false});
    };
    if client_id.is_some_and(|id| grant_matches_client(saved, id)) {
        return perms(&saved.scope);
    }
    // Keep the stored connection visible for explicit disconnect or cache cleanup.
    json!({"connected":true,"read":false,"send":false,"needsReconnect":true})
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Status,
    PrepareConnect,
    #[serde(rename_all = "camelCase")]
    Connect {
        attempt_id: Uuid,
        send: bool,
        #[serde(default)]
        modify: bool,
    },
    #[serde(rename_all = "camelCase")]
    CancelConnect {
        attempt_id: Uuid,
    },
    #[serde(rename_all = "camelCase")]
    ConfigureClient {
        client_id: String,
        client_secret: String,
    },
    ClearClient,
    Cancel,
    Disconnect {
        #[serde(default, rename = "clearCache")]
        clear_cache: bool,
    },
    CachedLabels,
    Labels,
    List {
        label: Option<String>,
        cursor: Option<String>,
        limit: u8,
    },
    CachedPage {
        label: Option<String>,
        cursor: Option<String>,
        limit: u8,
    },
    Read {
        id: String,
    },
    CachedBody {
        id: String,
    },
    ReplyDraft {
        id: String,
    },
    ForwardDraft {
        id: String,
    },
    #[serde(rename_all = "camelCase")]
    ModifyMessages {
        ids: Vec<String>,
        add_labels: Vec<String>,
        remove_labels: Vec<String>,
    },
    TrashMessages {
        ids: Vec<String>,
    },
    CancelAttachmentPreview { #[serde(rename = "requestId")] request_id: String },
    DownloadAttachment {
        id: String,
        part: usize,
        selection: String,
        #[serde(default)]
        preview: bool,
        #[serde(rename = "requestId")]
        request_id: Option<String>,
        batch: Option<crate::mail_attachment::batch::BatchTarget>,
    },
    #[serde(rename_all = "camelCase")]
    Send {
        draft_id: String,
        revision: i64,
        confirmed: bool,
    },
    #[serde(rename_all = "camelCase")]
    Delivery {
        draft_id: String,
        revision: i64,
    },
}
#[tauri::command]
pub(crate) async fn mail_gmail(
    window: WebviewWindow,
    account_id: String,
    request: Request,
) -> std::result::Result<Value, String> {
    crate::require_workspace_window(&window)?;
    use crate::mail_attachment::cancellation;
    use futures_util::FutureExt;
    match &request {
        Request::CancelAttachmentPreview { request_id } => {
            cancellation::cancel("gmail", window.label(), &account_id, request_id)?;
            Ok(Value::Null)
        }
        Request::DownloadAttachment { preview: true, request_id, .. } => {
            let active = cancellation::register("gmail", window.label(), &account_id,
                request_id.as_deref().ok_or("mail_preview_invalid")?)?;
            tokio::select! {
                biased;
                _ = active.transfer.cancelled() => Err("mail_preview_cancelled".into()),
                result = run_mail_gmail(window, account_id, request, Some(&active.transfer)).boxed() => result,
            }
        }
        _ => run_mail_gmail(window, account_id, request, None).boxed().await,
    }
}

async fn run_mail_gmail(
    window: WebviewWindow,
    account_id: String,
    request: Request,
    preview_transfer: Option<&crate::mail_attachment::cancellation::Transfer>,
) -> std::result::Result<Value, String> {
    let handles = window
        .try_state::<crate::WindowWorkspaceState>()
        .ok_or("gmail_workspace_unavailable")?;
    let scope = handles
        .0
        .lock()
        .map_err(|_| "gmail_workspace_unavailable")?
        .get(window.label())
        .cloned()
        .ok_or("gmail_workspace_unavailable")?;
    let root = crate::app_paths::data_root()?
        .canonicalize()
        .map_err(|_| "gmail_account_unavailable")?;
    if !api::valid_id(&account_id) {
        return Err("gmail_invalid".into());
    }
    let path = root.join("mail").join("mail.sqlite3");
    let address = store::address(&path, &scope, &account_id)?;
    let cache_epoch = match request {
        Request::Labels | Request::List { .. } | Request::Read { .. } | Request::CachedBody { .. } | Request::DownloadAttachment { .. }
        | Request::ModifyMessages { .. } | Request::TrashMessages { .. } => {
            store::cache_generation(&path, &scope, &account_id)?
        }
        _ => 0,
    };
    let attachment_scope = |id: &str| json!(["gmail",scope,account_id,id,cache_epoch]);
    let key = format!(
        "{:x}",
        Sha256::digest(format!(
            "{}\0{}\0{}\0{}",
            root.to_string_lossy().to_lowercase(),
            crate::desktop_profile::test_profile_name().unwrap_or(""),
            scope,
            account_id
        ))
    );
    let gate = GATES
        .get_or_init(Default::default)
        .lock()
        .map_err(|_| "gmail_unavailable")?
        .entry(key.clone())
        .or_default()
        .clone();
    let key_for = |label: Option<&str>, cursor: &Option<String>, limit: u8| -> Result<String> {
        let label = label.unwrap_or("INBOX");
        if !api::valid_id(label) || !(1..=30).contains(&limit) || cursor.as_ref().is_some_and(|v| v.len() > 2048) {
            Err("gmail_invalid")
        } else {
            let page = format!("{}:{}", limit, cursor.as_deref().unwrap_or(""));
            Ok(if label == "INBOX" { page } else { format!("label:{label}:{page}") })
        }
    };
    match &request {
        Request::CachedLabels => return Ok(store::cached(&path, &scope, &account_id, "labels", "")?),
        Request::CachedPage { label, cursor, limit } => {
            let key = key_for(label.as_deref(), cursor, *limit)?;
            let mut page = sync::offline_page(&path,&scope,&account_id,label.as_deref().unwrap_or("INBOX"),cursor.as_deref(),*limit,&key)?;
            store::show_cached_attachments(&path, &scope, &account_id, &mut page)?;
            return Ok(page);

        }
        Request::CachedBody { id } => {
            let body = store::cached(&path, &scope, &account_id, "body", id)?;
            return Ok(attachment_selection::expose(body, &attachment_scope(id)));
        }
        Request::ReplyDraft { id } => {
            return Ok(store::reply_draft(&path, &scope, &account_id, id)?)
        }
        Request::ForwardDraft { id } => {
            return Ok(store::forward_draft(&path, &scope, &account_id, id)?)
        }
        Request::ModifyMessages { ids, add_labels, remove_labels } => {
            if add_labels.is_empty() && remove_labels.is_empty() {
                return Err("gmail_invalid".into());
            }
            api::validate_mutation(ids, add_labels, remove_labels)?;
        }
        Request::TrashMessages { ids } => api::validate_mutation(ids, &[], &[])?,
        Request::Delivery { draft_id, revision } => {
            return Ok(store::delivery(
                &path,
                &scope,
                &account_id,
                draft_id,
                *revision,
            )?)
        }
        Request::PrepareConnect => {
            if !crate::desktop_profile::system_credentials_enabled() {
                return Err("gmail_credentials_disabled".into());
            }
            let mut g = gate.state.lock().map_err(|_| "gmail_unavailable")?;
            return Ok(json!({ "attemptId": g.sign_ins.prepare(window.label())? }));
        }
        Request::CancelConnect { attempt_id } => {
            let mut g = gate.state.lock().map_err(|_| "gmail_unavailable")?;
            g.cancel_sign_in(window.label(), *attempt_id);
            return Ok(Value::Null);
        }
        Request::Cancel => {
            let mut g = gate.state.lock().map_err(|_| "gmail_unavailable")?;
            if !g.sign_ins.is_active() {
                g.invalidate();
            }
            return Ok(Value::Null);
        }
        _ => {}
    }
    let check_attachment_scope = || -> std::result::Result<(), String> {
        crate::resource_export_picker::context(&window, &scope)?;
        attachment::check_generation(&path, &scope, &account_id, cache_epoch)?;
        Ok(())
    };
    let selected_attachment = |id: &str, part: usize, selection: &str| -> Result<Value> {
        let body = store::cached(&path, &scope, &account_id, "body", id)?;
        let item = body["attachments"]
            .get(part)
            .filter(|a| a["id"].as_u64() == Some(part as u64))
            .cloned()
            .ok_or("mail_attachment_missing")?;
        attachment_selection::check(&attachment_scope(id), &item, selection)?;
        Ok(item)
    };
    let download = if let Request::DownloadAttachment { id, part, selection, batch, preview, .. } = &request {
        // Bind the explicit selection to the account grant active when it opened.
        let authorization_generation = gate
            .state
            .lock()
            .map_err(|_| "gmail_unavailable")?
            .generation;
        if !api::valid_id(id) {
            return Err("gmail_invalid".into());
        }
        let item = selected_attachment(id, *part, selection)?;
        let name = item["name"]
            .as_str()
            .ok_or("mail_attachment_missing")?
            .to_owned();
        let parent = window.clone();
        let selected_scope = scope.clone();
        let selected_token = selection.clone();
        let batch = batch.clone();
        let target = if *preview {
            if batch.is_some() { return Err("mail_preview_unsupported".into()); }
            let format = crate::mail_attachment::preview::Format::select(&name, item["size"].as_u64().ok_or("mail_preview_invalid")?)?;
            crate::mail_attachment::ReadTarget::Preview(
                format, preview_transfer.ok_or("mail_preview_invalid")?.preview_token(),
            )
        } else {
            let target = tauri::async_runtime::spawn_blocking(move || {
                crate::mail_attachment::destination(&parent, &selected_scope, &name, &selected_token, batch)
            })
            .await
            .map_err(|_| "mail_attachment_save_failed")??;
            let Some(target) = target else {
                return Ok(json!({"saved":false}));
            };
            crate::mail_attachment::ReadTarget::Save(target)
        };
        check_attachment_scope()?;
        selected_attachment(id, *part, selection)?;
        Some((target, item, authorization_generation))
    } else {
        None
    };
    if !crate::desktop_profile::system_credentials_enabled()
        && !matches!(request, Request::Disconnect { .. })
    {
        return Err("gmail_credentials_disabled".into());
    }
    let (generation, stop) = {
        let mut g = gate.state.lock().map_err(|_| "gmail_unavailable")?;
        match &request {
            Request::Connect { attempt_id, .. } => {
                g.start_sign_in(window.label(), *attempt_id)?;
            }
            Request::Disconnect { .. } | Request::ConfigureClient { .. } | Request::ClearClient => {
                g.sign_ins.clear();
                g.invalidate();
            }
            _ => {}
        }
        if download
            .as_ref()
            .is_some_and(|(_, _, expected)| g.generation != *expected)
        {
            return Err("gmail_cancelled".into());
        }
        (g.generation, g.stop.clone())
    };
    let _sign_in = match &request {
        Request::Connect { attempt_id, .. } => Some(SignInAttempt { account: &gate, id: *attempt_id }),
        _ => None,
    };
    let current = || -> Result<std::sync::MutexGuard<'_, Gate>> {
        let g = gate.state.lock().map_err(|_| "gmail_unavailable")?;
        if g.generation != generation {
            return Err("gmail_cancelled");
        }
        Ok(g)
    };
    if matches!(request, Request::Status) {
        let saved = read_secret(&key)?;
        let config = match Config::load(&key) {
            Ok(config) => Some(config),
            Err("gmail_client_not_configured") => None,
            Err(error) => return Err(error.into()),
        };
        return Ok(saved_grant_status(
            saved.as_ref(),
            config.as_ref().map(|config| config.id.as_str()),
        ));
    }
    // Token rotation and revocation are serialized per account. Cancel can still
    // invalidate an authorization while the browser or network is pending.
    let _network = tokio::select! {
        _ = stop.cancelled() => return Err("gmail_cancelled".into()),
        lock = gate.network.lock() => lock,
    };
    drop(current()?);
    if let Request::ConfigureClient { client_id, client_secret } = request {
        let _g = current()?;
        let saved = read_secret(&key)?;
        Config::save(&key, client_id.clone(), client_secret)?;
        return Ok(saved_grant_status(saved.as_ref(), Some(&client_id)));
    }
    if matches!(request, Request::ClearClient) {
        let _g = current()?;
        let saved = read_secret(&key)?;
        let fallback = Config::load_environment().ok();
        Config::clear(&key)?;
        return Ok(saved_grant_status(
            saved.as_ref(),
            fallback.as_ref().map(|config| config.id.as_str()),
        ));
    }
    let client = oauth::client()?;
    if let Request::Disconnect { clear_cache } = request {
        let mut directory_generation = None;
        let previous = {
            let _g = current()?;
            let mut clear_cached_mail = || {
                if clear_cache {
                    directory_generation = store::clear_cache(&path, &scope, &account_id)?;
                }
                Ok(())
            };
            if crate::desktop_profile::system_credentials_enabled() {
                store::disconnect_local(
                    || read_secret(&key),
                    clear_cached_mail,
                    || clear_secret(&key),
                )?
            } else {
                clear_cached_mail()?;
                None
            }
        };
        let revoked = match previous {
            Some(s) => client
                .post(REVOKE)
                .form(&[("token", s.refresh.as_str())])
                .send()
                .await
                .is_ok_and(|r| r.status().is_success()),
            None => true,
        };
        return Ok(json!({"connected":false,"revoked":revoked,"directoryGeneration":directory_generation}));
    }
    let cfg = Config::load(&key)?;
    if let Request::Connect { send, modify, .. } = request {
        let result = async {
            // Mailbox management and sending are independent opt-ins. Keep an
            // existing grant when the user adds another permission.
            let previous = match read_secret(&key) {
                Ok(saved) => saved.filter(|saved| grant_matches_client(saved, &cfg.id)),
                Err("gmail_reauthorize") => None,
                Err(error) => return Err(error),
            };
            let send = send || previous.as_ref().is_some_and(|s| allowed(&s.scope, SEND));
            let modify = modify || previous.as_ref().is_some_and(|s| allowed(&s.scope, MODIFY));
            let login = oauth::Login::bind().await?;
            let url = login.url(&cfg.id, &address, send, modify)?;
            drop(current()?);
            let code = login
                .open_and_wait(url, &stop, crate::pi_launch::open_external)
                .await?;
            let mut tok = oauth::until_cancelled(
                &stop,
                oauth::tokens(
                    &client,
                    TOKEN,
                    &cfg,
                    &[
                        ("grant_type", "authorization_code"),
                        ("code", code.as_str()),
                        ("code_verifier", login.verifier.as_str()),
                        ("redirect_uri", login.redirect.as_str()),
                    ],
                ),
            )
            .await?;
            let access = Zeroizing::new(std::mem::take(&mut tok.access_token));
            let requested = oauth::requested_scope(send, modify);
            let scope = consent_scope(
                &requested,
                tok.scope.as_deref().ok_or("gmail_permission_denied")?,
            );
            if !can_read(&scope) {
                return Err("gmail_permission_denied");
            }
            let identity =
                oauth::until_cancelled(&stop, api::profile(&client, api::BASE, &access)).await?;
            if !identity.eq_ignore_ascii_case(&address) {
                return Err("gmail_account_mismatch");
            }
            let _guard = current()?;
            let refresh = tok
                .refresh_token
                .filter(|v| !v.is_empty())
                .ok_or("gmail_refresh_missing")?;
            save_secret(
                &key,
                &Saved {
                    refresh,
                    scope: scope.clone(),
                    client_id: cfg.id,
                },
            )?;
            Ok(perms(&scope))
        }
        .await;
        if current().is_ok() {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
        return result.map_err(Into::into);
    }
    let saved = {
        let _g = current()?;
        read_secret(&key)?.ok_or("gmail_reauthorize")?
    };
    let need = match request {
        Request::Send { .. } => SEND,
        Request::ModifyMessages { .. } | Request::TrashMessages { .. } => MODIFY,
        _ => READ,
    };
    if !grant_matches_client(&saved, &cfg.id) {
        return Err("gmail_reauthorize".into());
    }
    if !permitted(&saved.scope, need) {
        return Err("gmail_permission_denied".into());
    }
    if matches!(
        request,
        Request::Send {
            confirmed: false,
            ..
        }
    ) {
        return Err("gmail_confirmation_required".into());
    }
    if download.is_some() {
        check_attachment_scope()?;
    }
    let refreshed = oauth::until_cancelled(
        &stop,
        oauth::tokens(
            &client,
            TOKEN,
            &cfg,
            &[
                ("grant_type", "refresh_token"),
                ("refresh_token", &saved.refresh),
            ],
        ),
    )
    .await;
    let mut token = match refreshed {
        Ok(v) => v,
        Err("gmail_reauthorize") => {
            let _g = current()?;
            clear_secret(&key)?;
            return Err("gmail_reauthorize".into());
        }
        Err(e) => return Err(e.into()),
    };
    let token_scope = consent_scope(&saved.scope, token.scope.as_deref().unwrap_or(&saved.scope));
    let access = Zeroizing::new(std::mem::take(&mut token.access_token));
    {
        let _g = current()?;
        if let Some(updated) = updated_grant(&saved, token.refresh_token.take(), &token_scope) {
            save_secret(&key, &updated)?;
        }
    }
    // Record a reduced grant before reporting it, including when Google
    // keeps the refresh token unchanged. Status must not advertise lost rights.
    if !permitted(&token_scope, need) {
        return Err("gmail_permission_denied".into());
    }
    let response = match request {
        Request::ModifyMessages { .. } | Request::TrashMessages { .. } => {
            let result = management::apply(
                (&path, &scope, &account_id),
                (&client, api::BASE, &access), request, cache_epoch, || current().map(drop),
            ).await?;
            json!(result)
        }
        Request::Labels => {
            let labels = api::labels(&client, api::BASE, &access).await?;
            let _g = current()?;
            store::cache(&path, &scope, &account_id, cache_epoch, "labels", "", &labels)?;
            labels
        }
        Request::List { label, cursor, limit } => {
            let key = key_for(label.as_deref(), &cursor, limit)?;
            let label = label.as_deref().unwrap_or("INBOX");
            let folder = sync::CachedLabel {
                path: &path,
                scope: &scope,
                account: &account_id,
                label,
            };
            let mut snapshot =
                sync::fetch(&client, api::BASE, &access, folder, cursor.as_deref(), limit, &stop)
                    .await?;
            let _g = current()?;
            sync::apply(&path, &scope, &account_id, label, cache_epoch, &key, &snapshot)?;
            store::show_cached_attachments(&path, &scope, &account_id, &mut snapshot.page)?;
            snapshot.page
        }
        Request::Read { id } => {
            let data = api::read(&client, api::BASE, &access, &id).await?;
            let _g = current()?;
            store::cache(&path, &scope, &account_id, cache_epoch, "body", &id, &data)?;
            attachment_selection::expose(data, &attachment_scope(&id))
        }
        Request::DownloadAttachment { id, part, selection, .. } => {
            let (target, item, _) = download.ok_or("mail_attachment_missing")?;
            let verify = || -> std::result::Result<_, String> {
                let guard = current()?;
                check_attachment_scope()?;
                selected_attachment(&id, part, &selection)?;
                target.verify()?;
                Ok(guard)
            };
            let response = attachment::consume_confirmed(
                verify,
                api::attachment(&client, api::BASE, &access, &id, part, &item),
                |bytes| target.present(bytes),
            ).await?;
            target.complete();
            response
        }
        Request::Send {
            draft_id,
            revision,
            confirmed: true,
        } => {
            let message = {
                let _g = current()?;
                store::begin(&path, &scope, &account_id, &address, &draft_id, revision)?
            };
            let (status, id) = api::send(&client, api::BASE, &access, &message.raw, message.thread.as_deref()).await;
            store::finish(
                &path,
                &scope,
                &account_id,
                &draft_id,
                revision,
                status,
                id.as_deref(),
            )?;
            json!({"status":status,"messageId":id})
        }
        _ => return Err("gmail_invalid".into()),
    };
    Ok(response)
}
