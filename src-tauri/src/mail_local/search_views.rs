//! Saved search definitions are local to one workspace and account. Free-text
//! searches may contain message content and must never enter the saved record.
use chrono::NaiveDate;
use rusqlite::{params, Connection};
use serde::Deserialize;
use serde_json::{json, Value};
use uuid::Uuid;

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
pub(crate) struct Filters {
    pub(super) sender: String,
    pub(super) folder: String,
    pub(super) start: String,
    pub(super) end: String,
}

impl Filters {
    pub(super) fn validate(&self) -> Result<(), String> {
        let valid_date = |value: &str| {
            value.is_empty()
                || (value.len() == 10
                    && NaiveDate::parse_from_str(value, "%Y-%m-%d")
                        .is_ok_and(|date| date.to_string() == value))
        };
        if self.sender.len() > 512
            || self.folder.len() > 4096
            || self
                .sender
                .chars()
                .chain(self.folder.chars())
                .any(char::is_control)
            || !valid_date(&self.start)
            || !valid_date(&self.end)
            || (!self.end.is_empty() && self.start > self.end)
            || (self.start.is_empty()
                && self.end.is_empty()
                && self.sender.trim().is_empty()
                && self.folder.trim().is_empty())
        {
            return Err("mail_invalid".into());
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    List,
    Save { name: String, filters: Filters },
    Rename { id: String, name: String },
    Delete { id: String },
}

pub(super) fn operate(
    db: &mut Connection,
    scope: &str,
    account: &str,
    action: Action,
) -> Result<Value, String> {
    let tx = db.transaction().map_err(|_| "mail_storage")?;
    super::accounts::require_account(&tx, scope, account)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS mail_search_views(
        scope TEXT NOT NULL, account TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL,
        sender TEXT NOT NULL, folder TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL,
        PRIMARY KEY(scope,account,id), UNIQUE(scope,account,name),
        FOREIGN KEY(scope,account) REFERENCES accounts(scope,id) ON DELETE CASCADE
    )",
    )
    .map_err(|_| "mail_storage")?;
    let id = match action {
        Action::List => None,
        Action::Save { name, filters } => {
            filters.validate()?;
            let id = Uuid::new_v4().to_string();
            tx.execute("INSERT INTO mail_search_views(scope,account,id,name,sender,folder,start,end) VALUES(?,?,?,?,?,?,?,?)",
                params![scope,account,id,valid_name(&name)?,filters.sender.trim(),filters.folder,filters.start,filters.end])
                .map_err(write_error)?;
            Some(id)
        }
        Action::Rename { id, name } => {
            if tx
                .execute(
                    "UPDATE mail_search_views SET name=? WHERE scope=? AND account=? AND id=?",
                    params![valid_name(&name)?, scope, account, id],
                )
                .map_err(write_error)?
                != 1
            {
                return Err("mail_view_missing".into());
            }
            Some(id)
        }
        Action::Delete { id } => {
            if tx
                .execute(
                    "DELETE FROM mail_search_views WHERE scope=? AND account=? AND id=?",
                    params![scope, account, id],
                )
                .map_err(|_| "mail_storage")?
                != 1
            {
                return Err("mail_view_missing".into());
            }
            None
        }
    };
    let views = {
        let mut statement = tx
            .prepare(
                "SELECT id,name,sender,folder,start,end FROM mail_search_views
            WHERE scope=? AND account=? ORDER BY name COLLATE NOCASE,id",
            )
            .map_err(|_| "mail_storage")?;
        let rows = statement
            .query_map(params![scope, account], |row| {
                Ok(
                    json!({"id":row.get::<_,String>(0)?, "name":row.get::<_,String>(1)?,
                "filters":{"sender":row.get::<_,String>(2)?, "folder":row.get::<_,String>(3)?,
                "start":row.get::<_,String>(4)?, "end":row.get::<_,String>(5)?}}),
                )
            })
            .map_err(|_| "mail_storage")?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|_| "mail_storage")?
    };
    tx.commit().map_err(|_| "mail_storage")?;
    Ok(json!({"views":views, "selected":id}))
}

fn valid_name(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 64 || name.chars().any(char::is_control) {
        return Err("mail_invalid".into());
    }
    Ok(name)
}

fn write_error(error: rusqlite::Error) -> &'static str {
    if error
        .sqlite_error()
        .is_some_and(|code| code.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_UNIQUE)
    {
        "mail_view_duplicate"
    } else {
        "mail_storage"
    }
}
#[cfg(test)]
mod tests {
    use super::super::{open_mail, operate, Request};
    use serde_json::{json, Value};

    #[test]
    fn views_reopen_and_filter_cached_headers_before_paging_without_crossing_accounts() {
        let temporary = tempfile::tempdir().unwrap();
        let file = temporary.path().join("mail.sqlite3");
        let mut db = open_mail(&file).unwrap();
        studio_alibaba_mail::initialize_cache(&mut db).unwrap();
        db.execute_batch(
            "CREATE TABLE gmail_cache(workspace TEXT,account TEXT,kind TEXT,cache_key TEXT,value TEXT);
             INSERT INTO accounts VALUES ('here','g','gmail','a@example.test'),
               ('here','a','alibaba','b@example.test'),('other','g','gmail','c@example.test');
             INSERT INTO alibaba_epoch(scope,account,epoch,folder) VALUES ('here','a',7,'Archive');
             INSERT INTO alibaba_inbox(scope,account,folder,epoch,uid,meta,body)
               VALUES('here','a','Archive',7,42,'{\"senderName\":\"Équipe\",\"sentAtMs\":1735732800000}', 'private text');"
        ).unwrap();
        let mut items: Vec<_> = (0..41).map(|i| json!({"id":i.to_string(),"subject":"Équipe","from":"Other","sentAtMs":1735732800000_i64})).collect();
        items.push(json!({"id":"before","from":"Équipe","sentAtMs":1735473600000_i64}));
        items.push(json!({"id":"missing","from":"Équipe"}));
        items.push(json!({"id":"match","from":"Équipe","internalDate":1735732800000_i64}));
        db.execute(
            "INSERT INTO gmail_cache VALUES ('here','g','page','label:Archive:20:',?)",
            [json!({"items":items}).to_string()],
        )
        .unwrap();
        drop(db);
        let views = |scope: &str, account: &str, action: Value| {
            operate(
                &file,
                scope,
                serde_json::from_value(
                    json!({"kind":"searchViews","account":account,"action":action}),
                )
                .unwrap(),
            )
        };
        // Use the local calendar day even on machines east or west of UTC.
        let day = chrono::DateTime::from_timestamp_millis(1735732800000)
            .unwrap()
            .with_timezone(&chrono::Local)
            .date_naive()
            .to_string();
        let filters = json!({"sender":"ÉQUIPE","folder":"Archive","start":day,"end":day});
        let save = json!({"kind":"save","name":"Recent","filters":filters});
        let list = json!({"kind":"list"});
        let saved = views("here", "g", save.clone()).unwrap();
        let id = &saved["selected"];
        assert!(id.is_string());
        assert_eq!(
            views("here", "g", save.clone()).unwrap_err(),
            "mail_view_duplicate"
        );
        assert_eq!(
            views("here", "g", list.clone()).unwrap()["views"][0]["filters"],
            filters
        );
        for (scope, account) in [("here", "a"), ("other", "g")] {
            assert_eq!(
                views(scope, account, list.clone()).unwrap()["views"],
                json!([])
            );
            assert!(views(scope, account, json!({"kind":"delete","id":id})).is_err());
        }
        let renamed = views("here", "g", json!({"kind":"rename","id":id,"name":"Team"})).unwrap();
        assert_eq!(renamed["views"][0]["name"], "Team");
        let search = |account: &str| {
            operate(&file,"here",serde_json::from_value(json!({
            "kind":"filteredSearch","account":account,"filters":filters,"query":"","offset":0
        })).unwrap())
        };
        for (account, expected) in [("g", "match"), ("a", "42")] {
            let page = search(account).unwrap();
            assert_eq!(page["items"].as_array().unwrap().len(), 1);
            assert_eq!(page["items"][0]["id"], expected);
        }
        views("here", "g", json!({"kind":"delete","id":id})).unwrap();
        assert_eq!(
            views("here", "g", list.clone()).unwrap()["views"],
            json!([])
        );
        assert_eq!(search("g").unwrap()["items"][0]["id"], "match");
        views("here", "g", save).unwrap();
        operate(
            &file,
            "here",
            Request::RemoveAccount {
                account: "g".into(),
                confirm_drafts: true,
            },
        )
        .unwrap();
        assert_eq!(search("g").unwrap_err(), "mail_account_not_found");
        assert!(views("here", "g", list).is_err());
        assert_eq!(
            open_mail(&file)
                .unwrap()
                .query_row("SELECT count(*) FROM mail_search_views", [], |r| r
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn only_structured_filters_can_be_saved() {
        let filters = json!({"sender":"Alice","folder":"","start":"","end":""});
        for extra in ["body", "password", "query", "token"] {
            let mut invalid = filters.clone();
            invalid[extra] = json!("not a filter");
            assert!(
                serde_json::from_value::<Request>(json!({"kind":"searchViews","account":"a",
                "action":{"kind":"save","name":"test","filters":invalid}}))
                .is_err()
            );
        }
        for (start, end) in [("2026-02-29", ""), ("2026-03-02", "2026-03-01")] {
            let mut invalid = filters.clone();
            invalid["start"] = json!(start);
            invalid["end"] = json!(end);
            assert!(serde_json::from_value::<super::Filters>(invalid)
                .unwrap()
                .validate()
                .is_err());
        }
    }
}
