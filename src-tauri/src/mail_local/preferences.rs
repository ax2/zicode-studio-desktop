use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::{Deserialize, Deserializer};
use serde_json::{json, Value};

pub(super) fn present_field<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

fn migrate(db: &Transaction<'_>) -> rusqlite::Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS mail_preferences (
            singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
            auto_download_message_body INTEGER NOT NULL CHECK(auto_download_message_body IN (0, 1)),
            page_size INTEGER NOT NULL DEFAULT 20 CHECK(page_size IN (10, 20, 30)),
            show_message_snippet INTEGER NOT NULL DEFAULT 1 CHECK(show_message_snippet IN (0, 1))
        );",
    )?;
    let mut query = db.prepare("PRAGMA table_info(mail_preferences)")?;
    let columns = query
        .query_map([], |row| row.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(query);
    if !columns.iter().any(|column| column == "page_size") {
        db.execute_batch(
            "ALTER TABLE mail_preferences ADD COLUMN
            page_size INTEGER NOT NULL DEFAULT 20 CHECK(page_size IN (10, 20, 30));",
        )?;
    }
    if !columns
        .iter()
        .any(|column| column == "show_message_snippet")
    {
        db.execute_batch(
            "ALTER TABLE mail_preferences ADD COLUMN
            show_message_snippet INTEGER NOT NULL DEFAULT 1 CHECK(show_message_snippet IN (0, 1));",
        )?;
    }
    Ok(())
}

fn transaction(db: &mut Connection) -> rusqlite::Result<Transaction<'_>> {
    // Serialize the schema check and migration across connections.
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    migrate(&tx)?;
    Ok(tx)
}

fn response(row: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(json!({
        "autoDownloadMessageBody": row.get::<_, bool>(0)?,
        "pageSize": row.get::<_, i64>(1)?,
        "showMessageSnippet": row.get::<_, bool>(2)?,
    }))
}

pub(super) fn read(db: &mut Connection) -> Result<Value, String> {
    let tx = transaction(db).map_err(|_| "mail_storage")?;
    let value = tx.query_row(
        "SELECT auto_download_message_body, page_size, show_message_snippet FROM mail_preferences WHERE singleton = 1",
        [],
        response,
    ).optional().map_err(|_| "mail_storage")?;
    tx.commit().map_err(|_| "mail_storage")?;
    Ok(value.unwrap_or_else(|| {
        json!({
            "autoDownloadMessageBody": true, "pageSize": 20, "showMessageSnippet": true
        })
    }))
}

pub(super) fn write(
    db: &mut Connection,
    auto_download: Option<bool>,
    page_size: Option<Value>,
    show_snippet: Option<bool>,
) -> Result<Value, String> {
    let page_size = page_size
        .map(|value| {
            value
                .as_i64()
                .filter(|size| matches!(size, 10 | 20 | 30))
                .ok_or("mail_invalid")
        })
        .transpose()?;
    let tx = transaction(db).map_err(|_| "mail_storage")?;
    let value = tx.query_row(
        "INSERT INTO mail_preferences(singleton, auto_download_message_body, page_size, show_message_snippet)
         VALUES(1, COALESCE(?1, 1), COALESCE(?2, 20), COALESCE(?3, 1))
         ON CONFLICT(singleton) DO UPDATE SET
            auto_download_message_body = COALESCE(?1, auto_download_message_body),
            page_size = COALESCE(?2, page_size),
            show_message_snippet = COALESCE(?3, show_message_snippet)
         RETURNING auto_download_message_body, page_size, show_message_snippet",
        params![auto_download, page_size, show_snippet],
        response,
    ).map_err(|_| "mail_storage")?;
    tx.commit().map_err(|_| "mail_storage")?;
    Ok(value)
}
