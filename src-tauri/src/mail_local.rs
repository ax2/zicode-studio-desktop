use rusqlite::{functions::FunctionFlags, params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::Path;
use studio_alibaba_mail::directory_preferences;
use tauri::{Manager, WebviewWindow};
use uuid::Uuid;

mod accounts;
#[cfg(test)]
mod account_tests;
mod preferences;
mod pane_preferences;
mod remote_images;
mod search_views;
mod signatures;
mod stars;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Request {
    Accounts,
    UpdateAccount {
        account: String,
        #[serde(rename = "displayName")]
        display_name: String,
    },
    SetDefaultAccount {
        account: String,
    },
    RemoveAccount {
        account: String,
        #[serde(rename = "confirmDrafts")]
        confirm_drafts: bool,
    },
    WriteSignatures {
        account: String,
        revision: i64,
        #[serde(rename = "newMessage")]
        new_message: String,
        reply: String,
    },
    ReadPreferences,
    ReadFolderRefresh {
        #[serde(rename = "legacyMinutes")]
        legacy_minutes: Option<u8>,
    },
    WriteFolderRefresh { minutes: u8 },
    ReadPanePreferences { legacy: Option<pane_preferences::Patch> },
    WritePanePreferences { patch: pane_preferences::Patch },
    SetRemoteImages { account: String, enabled: bool },
    FetchRemoteImages { account: String, urls: Vec<String> },
    FetchRemoteImagesOnce { account: String, urls: Vec<String> },
    WriteDirectoryPreferences {
        account: String,
        generation: i64,
        current: Option<String>,
        collapsed: Option<Vec<String>>,
        expanded: Option<bool>,
    },
    WritePreferences {
        #[serde(rename = "autoDownloadMessageBody")]
        auto_download_message_body: Option<bool>,
        #[serde(rename = "pageSize", default, deserialize_with = "preferences::present_field")]
        page_size: Option<Value>,
        #[serde(rename = "showMessageSnippet")]
        show_message_snippet: Option<bool>,
        #[serde(rename = "autoMarkRead")]
        auto_mark_read: Option<bool>,
    },
    PickAttachment { account: String, id: String, revision: i64 },
    RemoveAttachment { account: String, id: String, revision: i64, attachment: String },
    Stars { account: String, action: stars::Action },
    StarredSearch { account: String, pending: bool, offset: u32 },
    SearchViews { account: String, action: search_views::Action },
    FilteredSearch { account: String, filters: search_views::Filters, query: String, offset: u32 },
    Search { account: Option<String>, label: Option<String>, query: String, offset: u32 },
    Add {
        provider: String,
        address: String,
    },
    Drafts {
        account: String,
    },
    Save {
        account: String,
        id: Option<String>,
        revision: i64,
        recipient: String,
        subject: String,
        body: String,
    },
    Delete {
        account: String,
        id: String,
        revision: i64,
    },
}

#[tauri::command]
pub(crate) async fn mail_local(window: WebviewWindow, request: Request) -> Result<Value, String> {
    crate::require_workspace_window(&window)?;
    let windows = window
        .try_state::<crate::WindowWorkspaceState>()
        .ok_or("mail_unavailable")?;
    let scope = windows
        .0
        .lock()
        .map_err(|_| "mail_unavailable")?
        .get(window.label())
        .cloned()
        .ok_or("mail_unavailable")?;
    let root = crate::app_paths::data_root()?.join("mail");
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&root).map_err(|_| "mail_storage")?;
        let path = root.join("mail.sqlite3");
        if let Request::PickAttachment { account, id, revision } = request {
            use std::io::Read;
            use tauri_plugin_dialog::DialogExt;
            let Some(selected) = window.app_handle().dialog().file().set_parent(&window).blocking_pick_file() else {
                return Ok(json!({"changed":false}));
            };
            crate::resource_export_picker::context(&window, &scope)?;
            let source = selected.into_path().map_err(|_| "mail_attachment_read")?;
            let name = source.file_name().and_then(|n| n.to_str()).ok_or("mail_attachment_read")?.to_owned();
            if name.chars().any(char::is_control) { return Err("mail_invalid".into()); }
            let file = std::fs::File::open(source).map_err(|_| "mail_attachment_read")?;
            if !file.metadata().map_err(|_| "mail_attachment_read")?.is_file() { return Err("mail_attachment_read".into()); }
            let mut bytes = Vec::new();
            file.take(MAX_DRAFT_BYTES + 1).read_to_end(&mut bytes).map_err(|_| "mail_attachment_read")?;
            if bytes.len() as u64 > MAX_DRAFT_BYTES { return Err("mail_attachment_too_large".into()); }
            crate::resource_export_picker::context(&window, &scope)?;
            return attach_file(&path, &scope, &account, &id, revision, &name, bytes);
        }
        operate(&path, &scope, request)
    })
    .await
    .map_err(|_| "mail_storage")?
}

const MAX_DRAFT_BYTES: u64 = 16 * 1024 * 1024;

fn attach_file(path: &Path, scope: &str, account: &str, id: &str, revision: i64, name: &str, bytes: Vec<u8>) -> Result<Value, String> {
    let mut db = open_mail(path)?;
    let tx = db.transaction().map_err(|_| "mail_storage")?;
    advance_revision(&tx, scope, account, id, revision)?;
    let total: u64 = tx.query_row("SELECT COALESCE(SUM(length(content)),0) FROM draft_attachments WHERE scope=? AND account=? AND draft=?", params![scope,account,id], |row| row.get(0)).map_err(|_| "mail_storage")?;
    if total + bytes.len() as u64 > MAX_DRAFT_BYTES { return Err("mail_attachment_too_large".into()); }
    tx.execute("INSERT INTO draft_attachments(scope,account,draft,id,name,content) VALUES(?,?,?,?,?,?)",params![scope,account,id,Uuid::new_v4().to_string(),name,bytes]).map_err(|_| "mail_storage")?;
    tx.commit().map_err(|_| "mail_storage")?;
    Ok(json!({"changed":true,"revision":revision+1}))
}

fn advance_revision(db: &Connection, scope: &str, account: &str, id: &str, revision: i64) -> Result<(), String> {
    if db.execute("UPDATE drafts SET revision=revision+1 WHERE scope=? AND account=? AND id=? AND revision=?",params![scope,account,id,revision]).map_err(|_| "mail_storage")? != 1 {
        return Err("mail_conflict".into());
    }
    Ok(())
}

fn open_mail(file: &Path) -> Result<Connection, String> {
    let db = Connection::open(file).map_err(|_| "mail_storage")?;
    db.busy_timeout(std::time::Duration::from_secs(3))
        .map_err(|_| "mail_storage")?;
    db.execute_batch("PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS accounts(scope TEXT NOT NULL,id TEXT NOT NULL,provider TEXT NOT NULL,address TEXT NOT NULL,PRIMARY KEY(scope,id),UNIQUE(scope,provider,address));
      CREATE TABLE IF NOT EXISTS drafts(scope TEXT NOT NULL,account TEXT NOT NULL,id TEXT NOT NULL,revision INTEGER NOT NULL,recipient TEXT NOT NULL,subject TEXT NOT NULL,body TEXT NOT NULL,PRIMARY KEY(scope,account,id),FOREIGN KEY(scope,account) REFERENCES accounts(scope,id));").map_err(|_|"mail_storage")?;
    db.execute_batch(signatures::SCHEMA).map_err(|_| "mail_storage")?;
    db.execute_batch(remote_images::SCHEMA).map_err(|_| "mail_storage")?;
    db.execute_batch(directory_preferences::SCHEMA)
        .map_err(|_| "mail_storage")?;
    db.execute_batch(studio_alibaba_mail::DRAFT_ATTACHMENT_SCHEMA)
        .map_err(|_| "mail_storage")?;
    db.execute_batch(crate::gmail::reply::SCHEMA).map_err(|_| "mail_storage")?;
    Ok(db)
}

fn operate(file: &Path, scope: &str, req: Request) -> Result<Value, String> {
    let mut db = open_mail(file)?;
    match req {
        Request::PickAttachment { .. } => Err("mail_invalid".into()),
        Request::ReadPreferences => preferences::read(&mut db),
        Request::ReadFolderRefresh { legacy_minutes } => preferences::read_folder_refresh(&mut db, legacy_minutes),
        Request::WriteFolderRefresh { minutes } => preferences::store_folder_refresh(&mut db, minutes, false),
        Request::ReadPanePreferences { legacy } => pane_preferences::read(&mut db, legacy),
        Request::WritePanePreferences { patch } => pane_preferences::write(&mut db, patch),
        Request::SetRemoteImages { account, enabled } => remote_images::set(&db, scope, &account, enabled),
        Request::FetchRemoteImages { account, urls } => remote_images::fetch(&db, scope, &account, urls, false),
        Request::FetchRemoteImagesOnce { account, urls } => remote_images::fetch(&db, scope, &account, urls, true),
        Request::WritePreferences { auto_download_message_body, page_size, show_message_snippet, auto_mark_read } =>
            preferences::write(&mut db, auto_download_message_body, page_size, show_message_snippet, auto_mark_read),
        Request::WriteDirectoryPreferences { account, generation, current, collapsed, expanded } => {
            let valid_id = |value: &str| !value.is_empty() && !value.chars().any(char::is_control);
            if generation < 0 || (current.is_none() && collapsed.is_none() && expanded.is_none()) ||
                current.as_ref().is_some_and(|id| !valid_id(id)) ||
                collapsed.as_ref().is_some_and(|ids| ids.iter().any(|id| !valid_id(id)))
            {
                return Err("mail_invalid".into());
            }
            let collapsed = collapsed.map(|ids| json!(ids).to_string());
            let tx = db.transaction().map_err(|_| "mail_storage")?;
            let saved = directory_preferences::save(
                &tx, scope, &account, generation, current.as_deref(), collapsed.as_deref(),
            ).map_err(|_| "mail_storage")?;
            if !saved {
                return Err("mail_directory_changed".into());
            }
            if let Some(expanded) = expanded {
                directory_preferences::save_expansion(&tx, scope, &account, expanded)
                    .map_err(|_| "mail_storage")?;
            }
            tx.commit().map_err(|_| "mail_storage")?;
            Ok(json!({ "saved": true }))
        }
        Request::RemoveAttachment { account,id,revision,attachment } => {
            let tx = db.transaction().map_err(|_| "mail_storage")?;
            advance_revision(&tx, scope, &account, &id, revision)?;
            if tx.execute("DELETE FROM draft_attachments WHERE scope=? AND account=? AND draft=? AND id=?", params![scope,account,id,attachment]).map_err(|_| "mail_storage")? != 1 {
                return Err("mail_attachment_missing".into());
            }
            tx.commit().map_err(|_| "mail_storage")?;
            Ok(json!({"changed":true,"revision":revision+1}))
        }
        Request::Stars { account, action } => stars::operate(&mut db, scope, &account, action),
        Request::StarredSearch { account, pending, offset } => {
            accounts::require_account(&db, scope, &account)?;
            let mode = if pending { MailFilter::PendingStars } else { MailFilter::Starred };
            filtered_search(&mut db, scope, Some(&account), None, "", offset, mode)
        }
        Request::SearchViews { account, action } => search_views::operate(&mut db, scope, &account, action),
        Request::FilteredSearch { account, filters, query, offset } => {
            accounts::require_account(&db, scope, &account)?;
            filters.validate()?;
            let label = (!filters.folder.is_empty()).then_some(filters.folder.as_str());
            filtered_search(&mut db, scope, Some(&account), label, &query, offset, MailFilter::Fields(&filters))
        }
        Request::Search { account, label, query, offset } => search_cache(&mut db, scope, account.as_deref(), label.as_deref(), &query, offset),
        Request::Accounts => signatures::annotate(&db, scope, remote_images::annotate_accounts(&db, scope)?),
        Request::WriteSignatures { account, revision, new_message, reply } =>
            signatures::save(&db, scope, &account, revision, &new_message, &reply),
        Request::UpdateAccount { account, display_name } => accounts::update(&db, scope, &account, &display_name),
        Request::SetDefaultAccount { account } => accounts::set_default(&mut db, scope, &account),
        Request::RemoveAccount { account, confirm_drafts } => accounts::remove(&mut db, scope, &account, confirm_drafts),
        Request::Add { provider, address } => {
            let address = address.trim().to_ascii_lowercase();
            if !matches!(provider.as_str(), "gmail" | "alibaba")
                || address.len() > 254
                || !address
                    .split_once('@')
                    .is_some_and(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('@'))
                || address.chars().any(|c| c.is_control() || c.is_whitespace())
            {
                return Err("mail_invalid".into());
            }
            let id = Uuid::new_v4().to_string();
            let n=db.execute("INSERT INTO accounts VALUES(?,?,?,?) ON CONFLICT(scope,provider,address) DO NOTHING",params![scope,id,provider,address]).map_err(|_|"mail_storage")?;
            if n == 0 {
                return Err("mail_duplicate".into());
            }
            Ok(json!({"id":id}))
        }
        Request::Drafts { account } => {
            let mut q=db.prepare("SELECT id,revision,recipient,subject,body,EXISTS(SELECT 1 FROM gmail_reply WHERE workspace=drafts.scope AND account=drafts.account AND draft=drafts.id) FROM drafts WHERE scope=? AND account=? ORDER BY rowid DESC").map_err(|_|"mail_storage")?;
            let mut attachments = db.prepare("SELECT id,name,length(content) FROM draft_attachments WHERE scope=? AND account=? AND draft=? ORDER BY rowid").map_err(|_| "mail_storage")?;
            let rows = q.query_map(params![scope, account], |r| {
                let id: String = r.get(0)?;
                let files = attachments.query_map(params![scope, account, id], |file| {
                    Ok(json!({"id": file.get::<_,String>(0)?, "name": file.get::<_,String>(1)?, "size": file.get::<_,i64>(2)?}))
                })?.collect::<Result<Vec<_>,_>>()?;
                let mut draft = json!({"id": id, "revision": r.get::<_,i64>(1)?, "recipient": r.get::<_,String>(2)?, "subject": r.get::<_,String>(3)?, "body": r.get::<_,String>(4)?, "attachments": files});
                if r.get::<_,bool>(5)? { draft["gmailReply"] = json!(true); }
                Ok(draft)
            }).map_err(|_| "mail_storage")?.collect::<Result<Vec<_>,_>>().map_err(|_| "mail_storage")?;
            Ok(json!(rows))
        }
        Request::Save {
            account,
            id,
            revision,
            recipient,
            subject,
            body,
        } => {
            if recipient.len() > 4096 || subject.len() > 4096 || body.len() > 1_048_576 {
                return Err("mail_invalid".into());
            }
            let id = match id {
                Some(id) => {
                    let n=db.execute("UPDATE drafts SET recipient=?,subject=?,body=?,revision=revision+1 WHERE scope=? AND account=? AND id=? AND revision=?",params![recipient,subject,body,scope,account,id,revision]).map_err(|_|"mail_storage")?;
                    if n == 0 {
                        return Err("mail_conflict".into());
                    }
                    id
                }
                None => {
                    if revision != 0 {
                        return Err("mail_invalid".into());
                    }
                    let id = Uuid::new_v4().to_string();
                    db.execute(
                        "INSERT INTO drafts VALUES(?,?,?,1,?,?,?)",
                        params![scope, account, id, recipient, subject, body],
                    )
                    .map_err(|_| "mail_storage")?;
                    id
                }
            };
            Ok(json!({"id":id,"revision":revision+1}))
        }
        Request::Delete {
            account,
            id,
            revision,
        } => {
            if db
                .execute(
                    "DELETE FROM drafts WHERE scope=? AND account=? AND id=? AND revision=?",
                    params![scope, account, id, revision],
                )
                .map_err(|_| "mail_storage")?
                == 0
            {
                return Err("mail_conflict".into());
            }
            Ok(Value::Null)
        }
    }
}

fn search_cache(db: &mut Connection, scope: &str, account: Option<&str>, label: Option<&str>, query: &str, offset: u32) -> Result<Value, String> {
    filtered_search(db, scope, account, label, query, offset, MailFilter::All)
}

enum MailFilter<'a> {
    All,
    Fields(&'a search_views::Filters),
    Starred,
    PendingStars,
}

fn filtered_search(
    db: &mut Connection, scope: &str, account: Option<&str>, label: Option<&str>,
    query: &str, offset: u32, mode: MailFilter<'_>,
) -> Result<Value, String> {
    fn fold_case(text: &str) -> String {
        unicase::UniCase::new(text).to_folded_case()
    }
    let query = query.trim();
    let (filters, star_mode) = match mode {
        MailFilter::All => (None, 0),
        MailFilter::Fields(fields) => (Some(fields), 0),
        MailFilter::Starred => (None, 1),
        MailFilter::PendingStars => (None, 2),
    };
    if (label.is_some() || filters.is_some() || star_mode != 0) && account.is_none()
        || (query.is_empty() && filters.is_none() && star_mode == 0) || query.len() > 512 {
        return Err("mail_invalid".into());
    }
    let mut sources = Vec::new();
    for (table, results, attachment_metadata) in [
        ("gmail_cache", include_str!("mail_search_gmail.sql"),
            "WHEN 'gmail' THEN (
                SELECT CASE WHEN json_valid(body.value) THEN
                    CASE WHEN json_extract(body.value,'$.id')=hits.id
                        AND json_type(body.value,'$.attachments')='array'
                        THEN json_extract(body.value,'$.attachments') END
                    END
                FROM gmail_cache body
                WHERE body.workspace=?1 AND body.account=hits.account AND body.kind='body' AND body.cache_key=hits.id
            )"),
        ("alibaba_inbox", include_str!("mail_search_alibaba.sql"),
            "WHEN 'alibaba' THEN (
                SELECT CASE WHEN json_valid(saved.items) THEN
                    CASE WHEN json_type(saved.items,'$[1]')='array' THEN json_extract(saved.items,'$[1]') END
                    END
                FROM alibaba_attachments saved
                WHERE saved.scope=?1 AND saved.account=hits.account AND saved.folder=hits.folder
                    AND saved.epoch=hits.epoch AND saved.uid=CAST(hits.id AS INTEGER)
            )"),
    ] {
        let present: bool = db.query_row("SELECT EXISTS (SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1)", [table], |row| row.get(0)).map_err(|_| "mail_storage")?;
        if present {
            if table == "alibaba_inbox" { studio_alibaba_mail::initialize_cache(db)?; }
            sources.push((results, attachment_metadata));
        }
    }
    if sources.is_empty() {
        return Ok(json!({"items": [], "more": false}));
    }
    // SQLite's built-in lower() only changes ASCII. Case-fold both the query
    // and cached text before the existing literal substring comparison.
    db.create_scalar_function(
        "mail_fold_case",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |context| Ok(context.get_raw(0).as_str().ok().map(fold_case)),
    )
    .map_err(|_| "mail_storage")?;
    stars::ensure(db)?;
    let query = fold_case(query);
    let sender = filters.map(|f| fold_case(f.sender.trim())).unwrap_or_default();
    let start = filters.map_or("", |f| f.start.as_str());
    let end = filters.map_or("", |f| f.end.as_str());
    // Resolve attachment metadata only for the returned page, against the same
    // database snapshot as the matching mail rows and current IMAP epochs.
    let result_queries = sources.iter().map(|(sql, _)| *sql).collect::<Vec<_>>();
    let attachment_lookups = sources.iter().map(|(_, sql)| *sql).collect::<Vec<_>>();
    let sql = format!(
        "WITH hits AS MATERIALIZED (
            SELECT m.account, m.address, m.provider, m.id, m.epoch, m.subject, m.sender, m.folder, m.unread,
                   coalesce(p.starred,m.starred) AS starred
            FROM ({}) m LEFT JOIN mail_pending_stars p
              ON p.scope=?1 AND p.account=m.account AND p.folder=coalesce(m.folder,'')
              AND p.epoch=coalesce(m.epoch,0) AND p.id=m.id
            WHERE ?9=0 OR (?9=1 AND coalesce(p.starred,m.starred)=1) OR (?9=2 AND p.revision IS NOT NULL)
            ORDER BY m.address, m.account, m.folder, m.id, m.epoch LIMIT 41 OFFSET ?4
        ) SELECT hits.*, CASE hits.provider {} END
          FROM hits ORDER BY address, account, folder, id, epoch",
        result_queries.join(" UNION ALL "),
        attachment_lookups.join(" "),
    );
    let mut statement = db.prepare(&sql).map_err(|_| "mail_storage")?;
    let mut items = statement.query_map(params![scope, account, query, offset, label, sender, start, end, star_mode], |r| {
        let mut item = json!({
            "account": r.get::<_, String>(0)?, "address": r.get::<_, String>(1)?,
            "provider": r.get::<_, String>(2)?, "id": r.get::<_, String>(3)?,
            "epoch": r.get::<_, Option<u32>>(4)?, "subject": r.get::<_, String>(5)?,
            "sender": r.get::<_, String>(6)?, "folder": r.get::<_, Option<String>>(7)?,
        });
        if let Some(unread) = r.get::<_, Option<bool>>(8)? {
            item["unread"] = json!(unread);
        }
        if let Some(starred) = r.get::<_, Option<bool>>(9)? {
            item["starred"] = json!(starred);
        }
        let metadata = r.get::<_, Option<String>>(10)?;
        if metadata.as_deref().is_some_and(has_attachment_metadata) {
            item["hasAttachment"] = json!(true);
        }
        Ok(item)
    }).map_err(|_| "mail_storage")?.collect::<Result<Vec<_>,_>>().map_err(|_| "mail_storage")?;
    let more = items.len() > 40;
    items.truncate(40);
    Ok(json!({"items":items, "more":more}))
}

fn has_attachment_metadata(metadata: &str) -> bool {
    serde_json::from_str::<Vec<Value>>(metadata).is_ok_and(|attachments| {
        attachments.iter().any(|item| {
            item["id"].as_u64().is_some()
                && item["name"].as_str().is_some_and(|name| !name.trim().is_empty())
                && item["size"].as_u64().is_some()
        })
    })
}

#[cfg(test)]
mod attachment_hint_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mail_preferences_reopen_in_same_profile_and_default_on_for_other_data() {
        let directory = tempfile::tempdir().unwrap();
        let profile = directory.path().join("mail.sqlite3");
        let other_profile = directory.path().join("other-mail.sqlite3");
        let defaults = json!({ "autoDownloadMessageBody": true, "pageSize": 20, "showMessageSnippet": true, "autoMarkRead": false });
        let manual = json!({ "autoDownloadMessageBody": false, "pageSize": 10, "showMessageSnippet": false, "autoMarkRead": true });
        assert_eq!(operate(&profile, "first", Request::ReadPreferences).unwrap(), defaults);
        let save = serde_json::from_value(json!({
            "kind": "writePreferences", "autoDownloadMessageBody": false, "pageSize": 10, "showMessageSnippet": false, "autoMarkRead": true
        })).unwrap();
        assert_eq!(operate(&profile, "first", save).unwrap(), manual);
        assert_eq!(operate(&profile, "second", Request::ReadPreferences).unwrap(), manual);
        assert_eq!(operate(&other_profile, "first", Request::ReadPreferences).unwrap(), defaults);
        let legacy_write = serde_json::from_value(json!({
            "kind": "writePreferences", "autoDownloadMessageBody": true
        })).unwrap();
        let mixed = json!({ "autoDownloadMessageBody": true, "pageSize": 10, "showMessageSnippet": false, "autoMarkRead": true });
        assert_eq!(operate(&profile, "first", legacy_write).unwrap(), mixed);
        for value in [json!(0), json!(15), json!(31), json!(30.0), json!("20"), Value::Null] {
            let invalid = serde_json::from_value(json!({
                "kind": "writePreferences", "autoDownloadMessageBody": false, "pageSize": value
            })).unwrap();
            assert_eq!(operate(&profile, "first", invalid).unwrap_err(), "mail_invalid");
        }
        assert_eq!(operate(&profile, "first", Request::ReadPreferences).unwrap(), mixed);
    }

    #[test]
    fn mail_preferences_migrate_the_old_table_without_overwriting_auto_download() {
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("mail.sqlite3");
        Connection::open(&file).unwrap().execute_batch(
            "CREATE TABLE mail_preferences (
                singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
                auto_download_message_body INTEGER NOT NULL CHECK(auto_download_message_body IN (0, 1))
             );
             INSERT INTO mail_preferences VALUES(1, 0);",
        ).unwrap();
        assert_eq!(operate(&file, "main", Request::ReadPreferences).unwrap(),
            json!({ "autoDownloadMessageBody": false, "pageSize": 20, "showMessageSnippet": true, "autoMarkRead": false }));
        let save = serde_json::from_value(json!({
            "kind": "writePreferences", "pageSize": 30, "showMessageSnippet": false
        })).unwrap();
        let expected = json!({ "autoDownloadMessageBody": false, "pageSize": 30, "showMessageSnippet": false, "autoMarkRead": false });
        assert_eq!(operate(&file, "main", save).unwrap(), expected);
        assert_eq!(operate(&file, "main", Request::ReadPreferences).unwrap(), expected);
    }

    #[test]
    fn unicode_search_reopens_provider_caches_and_keeps_literal_filters_and_pages() {
        let temporary = tempfile::tempdir().unwrap();
        let file = temporary.path().join("mail.sqlite3");
        let mut db = open_mail(&file).unwrap();
        studio_alibaba_mail::initialize_cache(&mut db).unwrap();
        db.execute_batch(
            "CREATE TABLE gmail_cache(workspace TEXT NOT NULL, account TEXT NOT NULL, kind TEXT NOT NULL,
              cache_key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(workspace,account,kind,cache_key));
             INSERT INTO accounts VALUES ('here','gmail','gmail','a@example.test'),
              ('here','ali','alibaba','b@example.test'),('elsewhere','gmail','gmail','private@example.test');
             INSERT INTO alibaba_epoch(scope,account,epoch,folder) VALUES ('here','ali',7,'Archive');",
        ).unwrap();
        for position in 0..41 {
            let id = format!("a{position:02}");
            let subject = match position {
                0 => "REÇU CAFÉ %",
                40 => "CAFÉ Straße",
                _ => "REÇU CAFÉ",
            };
            let sender = if position == 0 {
                "ÉQUIPE DE NUIT"
            } else {
                "Fixture"
            };
            db.execute(
                "INSERT INTO gmail_cache VALUES ('here','gmail','page',?1,?2)",
                params![
                    format!("label:Label_7:member:{id}"),
                    json!({"items":[{"id":id,"subject":subject,"from":sender}]}).to_string()
                ],
            )
            .unwrap();
        }
        db.execute(
            "INSERT INTO gmail_cache VALUES ('here','gmail','page','20:',?1)",
            [
                json!({"items":[{"id":"a00","subject":"REÇU CAFÉ %","from":"ÉQUIPE DE NUIT","unread":false}]})
                    .to_string(),
            ],
        )
        .unwrap();
        db.execute(
            "INSERT INTO gmail_cache VALUES ('elsewhere','gmail','body','a00',?1)",
            [json!({"id":"a00","subject":"CAFÉ secret","from":"Fixture"}).to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO alibaba_inbox(scope,account,folder,epoch,uid,meta,body) VALUES
              ('here','ali','Archive',7,42,?1,'Facture pour le CAFÉ _ ΟΣΤΡΑΚΟ'),
              ('here','ali','Archive',3,42,?1,'Ancien CAFÉ périmé')",
            [json!({"subject":"Facture","sender":"receipts@example.test","senderName":"ÉQUIPE LOCALE 财务团队","unread":true}).to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO gmail_cache VALUES ('here','gmail','body','old',?1)",
            [json!({"id":"old","plainText":"missing headers fixture"}).to_string()],
        )
        .unwrap();
        db.execute(
            "INSERT INTO alibaba_inbox(scope,account,folder,epoch,uid,meta,body)
             VALUES ('here','ali','Archive',7,43,?1,'missing headers fixture')",
            [json!({}).to_string()],
        )
        .unwrap();
        drop(db);

        let search =
            |scope: &str, account: Option<&str>, label: Option<&str>, query: &str, offset| {
                operate(
                    &file,
                    scope,
                    Request::Search {
                        account: account.map(str::to_owned),
                        label: label.map(str::to_owned),
                        query: query.into(),
                        offset,
                    },
                )
                .unwrap()
            };
        let first = search("here", None, None, "  café  ", 0);
        let missing_headers = search("here", None, None, "missing headers fixture", 0);
        let missing_headers = missing_headers["items"].as_array().unwrap();
        assert_eq!(missing_headers.len(), 2);
        assert_eq!(missing_headers[0]["account"], "gmail");
        assert_eq!(missing_headers[1]["account"], "ali");
        for item in missing_headers {
            assert_eq!(item["subject"], "");
            assert_eq!(item["sender"], "");
        }
        assert_eq!(first["items"].as_array().unwrap().len(), 40);
        assert_eq!(first["items"][0]["id"], "a00");
        assert_eq!(first["items"][39]["id"], "a39");
        assert_eq!(first["more"], true);
        let second = search("here", None, None, "cAfÉ", 40);
        assert_eq!(second["items"].as_array().unwrap().len(), 2);
        assert_eq!(second["items"][0]["id"], "a40");
        assert_eq!(second["items"][1]["folder"], "Archive");
        assert_eq!(second["items"][1]["epoch"], 7);
        assert_eq!(second["more"], false);
        assert_eq!(
            search("here", None, None, "STRASSE", 0)["items"][0]["id"],
            "a40"
        );
        let sigma = search("here", Some("ali"), Some("Archive"), "ος", 0);
        assert_eq!(sigma["items"].as_array().unwrap().len(), 1);
        assert_eq!(sigma["items"][0]["epoch"], 7);
        assert_eq!(search("here", None, None, "cafe", 0)["items"], json!([]));

        let label = search("here", Some("gmail"), Some("Label_7"), "équipe de nuit", 0);
        assert_eq!(label["items"].as_array().unwrap().len(), 1);
        assert_eq!(label["items"][0]["sender"], "ÉQUIPE DE NUIT");
        let archive = search("here", Some("ali"), Some("Archive"), "équipe locale", 0);
        assert_eq!(archive["items"].as_array().unwrap().len(), 1);
        assert_eq!(archive["items"][0]["folder"], "Archive");
        assert_eq!(archive["items"][0]["sender"], "receipts@example.test");
        let chinese = search("here", None, None, "财务团队", 0);
        assert_eq!(chinese["items"].as_array().unwrap().len(), 1);
        assert_eq!(chinese["items"][0]["account"], "ali");
        assert_eq!(chinese["items"][0]["epoch"], 7);
        for literal in ["équipe%", "équipe_"] {
            assert_eq!(search("here", Some("ali"), Some("Archive"), literal, 0)["items"], json!([]));
        }
        let address = search("here", None, None, "RECEIPTS@EXAMPLE.TEST", 0);
        assert_eq!(address["items"][0]["id"], "42");
        assert_eq!(
            search("here", Some("ali"), Some("INBOX"), "équipe locale", 0)["items"],
            json!([])
        );
        let legacy = search("here", Some("gmail"), Some("INBOX"), "équipe de nuit", 0);
        assert_eq!(legacy["items"].as_array().unwrap().len(), 1);
        assert_eq!(legacy["items"][0]["id"], "a00");
        assert_eq!(legacy["items"][0]["unread"], false);
        assert_eq!(archive["items"][0]["unread"], true);
        assert!(missing_headers.iter().all(|item| item.get("unread").is_none()));
        for (symbol, account) in [("%", "gmail"), ("_", "ali")] {
            let literal = search("here", None, None, symbol, 0);
            assert_eq!(literal["items"].as_array().unwrap().len(), 1);
            assert_eq!(literal["items"][0]["account"], account);
        }
        assert_eq!(search("here", None, None, "cafÉ %_", 0)["items"], json!([]));
        assert_eq!(search("here", None, None, "secret", 0)["items"], json!([]));
        assert_eq!(
            search("elsewhere", Some("gmail"), None, "café secret", 0)["items"][0]["id"],
            "a00"
        );
        assert_eq!(
            search("elsewhere", Some("ali"), Some("Archive"), "café", 0)["items"],
            json!([])
        );
    }

    #[test]
    fn search_reopens_both_provider_caches_with_workspace_and_uidvalidity_boundaries() {
        let temp = std::env::temp_dir().join(format!("mail-search-{}", Uuid::new_v4()));
        std::fs::create_dir(&temp).unwrap();
        let file = temp.join("mail.sqlite3");
        operate(&file, "main", Request::Accounts).unwrap();
        let search = |scope: &str, account: Option<&str>, query: &str| {
            operate(&file, scope, Request::Search {
                account: account.map(str::to_owned), label: None, query: query.into(), offset: 0
            }).unwrap()["items"].as_array().unwrap().clone()
        };
        assert!(search("main", None, "%_").is_empty());
        let db = Connection::open(&file).unwrap();
        db.execute_batch(r#"INSERT INTO accounts VALUES ('main','a','alibaba','a@example.test'),('main','b','gmail','b@example.test'),('other','b','gmail','hidden@example.test');
          CREATE TABLE gmail_cache(workspace TEXT, account TEXT, kind TEXT, cache_key TEXT,value TEXT);
          CREATE TABLE alibaba_inbox(scope TEXT,account TEXT,epoch INTEGER,uid INTEGER,meta TEXT,body TEXT);
          CREATE TABLE alibaba_epoch(scope TEXT,account TEXT,epoch INTEGER);
          INSERT INTO alibaba_epoch VALUES ('main','a',7);
          INSERT INTO alibaba_inbox VALUES ('main','a',7,42,'{"subject":"same","sender":"Alice"}','中文 %_'),('main','a',3,42,'{"subject":"stale","sender":"Alice"}','中文 %_');
          INSERT INTO gmail_cache VALUES ('main','b','page','one','{"items":[{"id":"42","subject":"same prior title","from":"Bob","snippet":"preview"}]}'),('main','b','body','42','{"id":"42","subject":"same","from":"Bob","plainText":"中文 %_"}'),('other','b','body','42','{"id":"42","subject":"private","from":"Bob","plainText":"other"}');"#).unwrap();
        drop(db);
        assert_eq!(search("main", None, "SAME").len(), 2);
        assert_eq!(search("main", Some("b"), "SAME")[0]["subject"], "same");
        assert_eq!(search("main", None, "中文").len(), 2);
        assert_eq!(search("main", Some("a"), "%_")[0]["epoch"], 7);
        assert_eq!(search("main", Some("a"), "ALICE")[0]["sender"], "Alice");
        assert_eq!(search("main", Some("b"), "preview")[0]["id"], "42");
        assert_eq!(search("main", None, "bob").len(), 1);
        assert!(search("main", None, "private").is_empty());
        assert!(search("main", None, "stale").is_empty());
        assert!(search("other", Some("a"), "same").is_empty());
        Connection::open(&file).unwrap().execute(
            "INSERT INTO gmail_cache VALUES ('main','b','page','label:Label_42:20:',?1)",
            [json!({"items":[{"id":"42","subject":"invoice"}]}).to_string()],
        ).unwrap();
        let in_label = |account: &str, label: &str| operate(&file, "main", Request::Search {
            account: Some(account.into()), label: Some(label.into()), query: "中文".into(), offset: 0,
        }).unwrap()["items"].as_array().unwrap().clone();
        assert_eq!(in_label("b", "Label_42")[0]["id"], "42");
        assert_eq!(in_label("b", "INBOX").len(), 1);
        assert!(in_label("b", "Label_4").is_empty());
        assert!(in_label("a", "Label_42").is_empty());
        let db = Connection::open(&file).unwrap();
        db.execute_batch("INSERT INTO alibaba_epoch(scope,account,folder,epoch) VALUES ('main','a','Archive',7);
            INSERT INTO alibaba_inbox(scope,account,folder,epoch,uid,meta,body)
              SELECT scope,account,'Archive',epoch,uid,meta,body FROM alibaba_inbox WHERE folder='INBOX' AND epoch=7;").unwrap();
        drop(db);
        assert_eq!(in_label("a","Archive")[0]["folder"], "Archive");
        assert_eq!(in_label("a","INBOX")[0]["folder"], "INBOX");
        assert_eq!(search("main",Some("a"),"中文").len(), 2);
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(temp).unwrap();
    }
    #[test]
    fn independent_accounts_restart_conflict_delete_and_profile() {
        let dir = std::env::temp_dir().join(format!("studio-mail-test-{}", Uuid::new_v4()));
        std::fs::create_dir(&dir).unwrap();
        let p = dir.join("local.sqlite");
        let acct = |scope, provider: &str| {
            operate(
                &p,
                scope,
                Request::Add {
                    provider: provider.into(),
                    address: "me@example.test".into(),
                },
            )
            .unwrap()["id"]
                .as_str()
                .unwrap()
                .to_string()
        };
        let a = acct("one", "gmail");
        let b = acct("one", "alibaba");
        let c = acct("two", "gmail");
        let change = |scope, account: &str, id: Option<String>, revision, body: &str| {
            operate(
                &p,
                scope,
                Request::Save {
                    account: account.into(),
                    id,
                    revision,
                    recipient: "friend@example.test".into(),
                    subject: "hello".into(),
                    body: body.into(),
                },
            )
        };
        let saved = change("one", &a, None, 0, "邮件正文").unwrap();
        let id = saved["id"].as_str().unwrap().to_string();
        let list = |scope, account: &str| {
            operate(
                &p,
                scope,
                Request::Drafts {
                    account: account.into(),
                },
            )
            .unwrap()
        };
        assert_eq!(list("one", &a)[0]["body"], "邮件正文");
        assert_eq!(list("one", &b), json!([]));
        assert_eq!(list("two", &c), json!([]));
        assert_eq!(list("two", &a), json!([]));
        assert!(change("one", &b, Some(id.clone()), 1, "wrong").is_err());
        assert!(change("two", &a, None, 0, "wrong").is_err());
        assert_eq!(
            change("one", &a, Some(id.clone()), 1, "updated").unwrap()["revision"],
            2
        );
        assert!(change("one", &a, Some(id.clone()), 1, "stale").is_err());
        let delete = |rev| {
            operate(
                &p,
                "one",
                Request::Delete {
                    account: a.clone(),
                    id: id.clone(),
                    revision: rev,
                },
            )
        };
        assert!(delete(1).is_err());
        assert_eq!(list("one", &a)[0]["body"], "updated");
        attach_file(&p, "one", &a, &id, 2, "proof.bin", vec![0, 255]).unwrap();
        let reopened = list("one", &a);
        let file = &reopened[0]["attachments"][0];
        assert_eq!(file["name"], "proof.bin");
        assert_eq!(file["size"], 2);
        let remove = |account: &str, revision, attachment: &str| operate(&p, "one", Request::RemoveAttachment {
            account:account.into(), id:id.clone(), revision, attachment:attachment.into()
        });
        let attachment = file["id"].as_str().unwrap();
        assert!(remove(&b, 3, attachment).is_err());
        assert!(remove(&a, 2, attachment).is_err());
        assert!(remove(&a, 3, "missing").is_err());
        assert_eq!(list("one", &a), reopened);
        assert_eq!(remove(&a, 3, attachment).unwrap()["revision"], 4);
        assert_eq!(list("one", &a)[0]["attachments"], json!([]));
        delete(4).unwrap();
        assert_eq!(list("one", &a), json!([]));
        assert_eq!(
            operate(
                &dir.join("another-profile.sqlite"),
                "one",
                Request::Accounts
            )
            .unwrap(),
            json!([])
        );
        std::fs::remove_dir_all(dir).unwrap();
    }
}
