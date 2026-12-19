use base64::{engine::general_purpose::STANDARD, Engine as _};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS mail_remote_image_preferences(
    scope TEXT NOT NULL, account TEXT NOT NULL, enabled INTEGER NOT NULL,
    PRIMARY KEY(scope,account), FOREIGN KEY(scope,account) REFERENCES accounts(scope,id) ON DELETE CASCADE);";

const MAX_IMAGES: usize = 4;
const MAX_IMAGE_BYTES: usize = 512 * 1024;

fn preference(db: &Connection, scope: &str, account: &str) -> Result<Option<bool>, String> {
    db.query_row(
        "SELECT enabled=1 FROM mail_remote_image_preferences WHERE scope=? AND account=?",
        params![scope, account],
        |row| row.get(0),
    )
    .optional()
    .map_err(|_| "mail_storage".into())
}

fn enabled(db: &Connection, scope: &str, account: &str) -> Result<bool, String> {
    Ok(preference(db, scope, account)? == Some(true))
}

pub(super) fn annotate_accounts(db: &Connection, scope: &str) -> Result<Value, String> {
    let mut result = json!(
        studio_alibaba_mail::directory_preferences::accounts(db, scope)
            .map_err(|_| "mail_storage")?
    );
    if let Some(accounts) = result.as_array_mut() {
        for row in accounts {
            if let Some(account) = row["id"].as_str() {
                // An explicit block must never be mistaken for an undecided account.
                if let Some(choice) = preference(db, scope, account)? {
                    row["remoteImages"] = json!(choice);
                }
            }
        }
    }
    Ok(result)
}

pub(super) fn set(
    db: &Connection,
    scope: &str,
    account: &str,
    allowed: bool,
) -> Result<Value, String> {
    let updated = db
        .execute(
            "INSERT INTO mail_remote_image_preferences(scope,account,enabled)
         SELECT ?1,?2,?3 WHERE EXISTS(SELECT 1 FROM accounts WHERE scope=?1 AND id=?2)
         ON CONFLICT(scope,account) DO UPDATE SET enabled=excluded.enabled",
            params![scope, account, allowed],
        )
        .map_err(|_| "mail_storage")?;
    if updated != 1 {
        return Err("mail_account_not_found".into());
    }
    Ok(json!({ "remoteImages": allowed }))
}

// The reader can request one bounded batch without persisting an account grant.
// Recheck before each URL. A stale prompt cannot override a later account decision.
fn can_fetch(db: &Connection, scope: &str, account: &str, once: bool) -> Result<bool, String> {
    if !once {
        return enabled(db, scope, account);
    }
    db.query_row(
        "SELECT EXISTS(SELECT 1 FROM accounts a WHERE a.scope=? AND a.id=?
         AND NOT EXISTS(SELECT 1 FROM mail_remote_image_preferences p
                        WHERE p.scope=a.scope AND p.account=a.id))",
        params![scope, account],
        |row| row.get(0),
    )
    .map_err(|_| "mail_storage".into())
}

pub(super) fn fetch(
    db: &Connection,
    scope: &str,
    account: &str,
    urls: Vec<String>,
    once: bool,
) -> Result<Value, String> {
    if urls.is_empty() || urls.len() > MAX_IMAGES || urls.iter().any(|url| url.len() > 2048) {
        return Err("mail_invalid".into());
    }
    let mut images = Vec::new();
    for url in urls {
        if !can_fetch(db, scope, account, once)? {
            break;
        }
        let Ok(page) = crate::public_http::get_https_image(&url, MAX_IMAGE_BYTES) else {
            continue;
        };
        let Some(mime) = studio_alibaba_mail::inline_images::raster_type(&page.bytes) else {
            continue;
        };
        if page.content_type.split(';').next() != Some(mime) {
            continue;
        }
        images.push(json!({ "url": url, "src": format!("data:{mime};base64,{}", STANDARD.encode(page.bytes)) }));
    }
    Ok(json!(images))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_list_preserves_undecided_allowed_and_blocked_after_reopening() {
        use super::super::{operate, Request};

        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("mail.sqlite3");
        for provider in ["gmail", "alibaba"] {
            let account = operate(
                &path,
                provider,
                Request::Add {
                    provider: provider.into(),
                    address: "fixture@example.test".into(),
                },
            )
            .unwrap();
            let list = || operate(&path, provider, Request::Accounts).unwrap();
            assert!(list()[0].get("remoteImages").is_none());
            for choice in [false, true, false] {
                operate(
                    &path,
                    provider,
                    Request::SetRemoteImages {
                        account: account["id"].as_str().unwrap().into(),
                        enabled: choice,
                    },
                )
                .unwrap();
                assert_eq!(list()[0]["remoteImages"], json!(choice));
            }
        }
    }

    #[test]
    fn permission_is_off_by_default_and_isolated_by_profile_and_account() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys=ON;
            CREATE TABLE accounts(scope TEXT, id TEXT, PRIMARY KEY(scope,id));
            INSERT INTO accounts VALUES('scope-one','a'),('scope-one','b'),('scope-two','a');",
        )
        .unwrap();
        db.execute_batch(SCHEMA).unwrap();
        assert!(can_fetch(&db, "scope-one", "a", true).unwrap());
        assert!(!can_fetch(&db, "scope-one", "missing", true).unwrap());
        assert!(!enabled(&db, "scope-one", "a").unwrap());
        set(&db, "scope-one", "a", true).unwrap();
        assert!(enabled(&db, "scope-one", "a").unwrap());
        assert!(!enabled(&db, "scope-one", "b").unwrap());
        assert!(!enabled(&db, "scope-two", "a").unwrap());
        assert!(set(&db, "scope-one", "missing", true).is_err());
        assert_eq!(
            fetch(
                &db,
                "scope-one",
                "b",
                vec!["https://unused.invalid/test".into()],
                false
            )
            .unwrap(),
            json!([])
        );
        set(&db, "scope-one", "a", false).unwrap();
        assert!(!can_fetch(&db, "scope-one", "a", true).unwrap());
        assert!(can_fetch(&db, "scope-two", "a", true).unwrap());
        assert_eq!(
            fetch(
                &db,
                "scope-one",
                "a",
                vec!["https://unused.invalid/test".into()],
                false
            )
            .unwrap(),
            json!([])
        );
        db.execute(
            "DELETE FROM accounts WHERE scope='scope-one' AND id='a'",
            [],
        )
        .unwrap();
        assert!(!enabled(&db, "scope-one", "a").unwrap());
    }
}
