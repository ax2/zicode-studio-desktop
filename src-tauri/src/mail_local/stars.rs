//! Only pending star changes are stored here. Confirmed flags live in the
//! provider caches. A revision fences late confirmations from newer intentions.
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    List,
    Stage {
        id: String,
        folder: String,
        epoch: u32,
        starred: bool,
    },
    Confirm {
        revision: String,
    },
}

pub(super) fn ensure(db: &Connection) -> Result<(), String> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS mail_pending_stars(
        scope TEXT NOT NULL, account TEXT NOT NULL, folder TEXT NOT NULL, epoch INTEGER NOT NULL,
        id TEXT NOT NULL, starred INTEGER NOT NULL, revision TEXT NOT NULL UNIQUE,
        PRIMARY KEY(scope,account,folder,epoch,id),
        FOREIGN KEY(scope,account) REFERENCES accounts(scope,id) ON DELETE CASCADE
    )",
    )
    .map_err(|_| "mail_storage".into())
}

pub(super) fn operate(
    db: &mut Connection,
    scope: &str,
    account: &str,
    action: Action,
) -> Result<Value, String> {
    let tx = db
        .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
        .map_err(|_| "mail_storage")?;
    super::accounts::require_account(&tx, scope, account)?;
    ensure(&tx)?;
    let result = match action {
        Action::List => {
            let mut q = tx.prepare("SELECT id,folder,epoch,starred,revision FROM mail_pending_stars WHERE scope=? AND account=?")
                .map_err(|_| "mail_storage")?;
            let rows = q.query_map(params![scope,account], |r| Ok(json!({
                "id":r.get::<_,String>(0)?, "folder":r.get::<_,String>(1)?, "epoch":r.get::<_,u32>(2)?,
                "starred":r.get::<_,bool>(3)?, "revision":r.get::<_,String>(4)?
            }))).map_err(|_| "mail_storage")?;
            Value::Array(
                rows.collect::<Result<Vec<_>, _>>()
                    .map_err(|_| "mail_storage")?,
            )
        }
        Action::Stage {
            id,
            folder,
            epoch,
            starred,
        } => {
            let provider: String = tx
                .query_row(
                    "SELECT provider FROM accounts WHERE scope=? AND id=?",
                    params![scope, account],
                    |r| r.get(0),
                )
                .map_err(|_| "mail_storage")?;
            let current: bool = match provider.as_str() {
                "gmail" if folder.is_empty() && epoch == 0 && !id.is_empty() => tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM gmail_cache WHERE workspace=?1 AND account=?2 AND
                    ((kind='body' AND cache_key=?3 AND json_extract(value,'$.id')=?3)
                    OR (kind='page' AND EXISTS(SELECT 1 FROM json_each(gmail_cache.value,'$.items') AS hit
                    WHERE json_extract(hit.value,'$.id')=?3))))",params![scope,account,id],|r|r.get(0)),
                "alibaba" if epoch > 0 && !folder.is_empty() && id.parse::<u32>().is_ok_and(|n|n>0) => tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM alibaba_inbox JOIN alibaba_epoch USING(scope,account,folder,epoch)
                     WHERE scope=? AND account=? AND folder=? AND epoch=? AND CAST(uid AS TEXT)=?)",
                     params![scope,account,folder,epoch,id],|r|r.get(0)),
                _ => return Err("mail_invalid".into()),
            }.map_err(|_| "mail_storage")?;
            if !current {
                return Err("mail_inbox_changed".into());
            }
            let revision = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO mail_pending_stars(scope,account,folder,epoch,id,starred,revision) VALUES(?,?,?,?,?,?,?)
                ON CONFLICT(scope,account,folder,epoch,id) DO UPDATE SET starred=excluded.starred, revision=excluded.revision",
                params![scope,account,folder,epoch,id,starred,revision]).map_err(|_| "mail_storage")?;
            json!({"revision": revision})
        }
        Action::Confirm { revision } => {
            let removed = tx
                .execute(
                    "DELETE FROM mail_pending_stars WHERE scope=? AND account=? AND revision=?",
                    params![scope, account, revision],
                )
                .map_err(|_| "mail_storage")?;
            if removed != 1 {
                return Err("mail_inbox_changed".into());
            }
            json!({"confirmed":true})
        }
    };
    tx.commit().map_err(|_| "mail_storage")?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::super::{open_mail, operate};
    use serde_json::{json, Value};

    #[test]
    fn pending_stars_reopen_with_exact_account_folder_epoch_and_revision() {
        let temporary = tempfile::tempdir().unwrap();
        let file = temporary.path().join("stars.sqlite");
        let mut db = open_mail(&file).unwrap();
        studio_alibaba_mail::initialize_cache(&mut db).unwrap();
        db.execute_batch(r#"CREATE TABLE gmail_cache(workspace TEXT,account TEXT,kind TEXT,cache_key TEXT,value TEXT);
            INSERT INTO accounts VALUES ('work','a','alibaba','ali@example.test'),
               ('work','b','gmail','gmail@example.test'),('other','a','alibaba','private@example.test');
            INSERT INTO alibaba_epoch(scope,account,folder,epoch) VALUES ('work','a','Archive',7),('work','a','INBOX',7);
            INSERT INTO alibaba_inbox(scope,account,folder,epoch,uid,meta)
               VALUES ('work','a','Archive',7,42,'{"subject":"archived"}'),
                      ('work','a','INBOX',7,42,'{"subject":"inbox","starred":true}');
            INSERT INTO gmail_cache VALUES ('work','b','page','20:','{"items":[{"id":"42","starred":true}]}'),
                ('work','b','page','label:work:20:','{"items":[{"id":"42","starred":true}]}');"#).unwrap();
        drop(db);
        let act = |scope: &str, account: &str, action: Value| {
            operate(
                &file,
                scope,
                serde_json::from_value(json!({
                    "kind":"stars","account":account,"action":action
                }))
                .unwrap(),
            )
        };
        let search = |account: &str, pending: bool| {
            operate(
                &file,
                "work",
                serde_json::from_value(json!({
                    "kind":"starredSearch","account":account,"pending":pending,"offset":0
                }))
                .unwrap(),
            )
            .unwrap()["items"]
                .as_array()
                .unwrap()
                .clone()
        };
        let stage = |epoch: u32, starred: bool| {
            act(
                "work",
                "a",
                json!({
                    "kind":"stage","folder":"Archive","id":"42","epoch":epoch,"starred":starred
                }),
            )
        };
        let list = json!({"kind":"list"});
        assert_eq!(search("b", false).len(), 1);
        assert_eq!(search("a", false)[0]["folder"], "INBOX");
        assert!(stage(8, true).is_err());
        let old = stage(7, true).unwrap();
        assert_eq!(search("a", false).len(), 2);
        assert_eq!(search("a", true)[0]["folder"], "Archive");
        assert_eq!(
            act("work", "a", list.clone()).unwrap()[0]["revision"],
            old["revision"]
        );
        assert_eq!(act("other", "a", list.clone()).unwrap(), json!([]));
        assert_eq!(act("work", "b", list.clone()).unwrap(), json!([]));
        let new = stage(7, false).unwrap();
        let confirm = |v: &Value| json!({"kind":"confirm","revision":v["revision"]});
        assert!(act("work", "a", confirm(&old)).is_err());
        assert_eq!(search("a", false).len(), 1);
        assert_eq!(search("a", true)[0]["starred"], false);
        act("work", "a", confirm(&new)).unwrap();
        assert!(search("a", true).is_empty());
        act(
            "work",
            "b",
            json!({"kind":"stage","id":"42","folder":"","epoch":0,"starred":false}),
        )
        .unwrap();
        assert!(search("b", false).is_empty());
        assert_eq!(search("b", true).len(), 1);
        assert_eq!(act("work", "a", list).unwrap(), json!([]));
    }
}
