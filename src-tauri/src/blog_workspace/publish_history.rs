use chrono::{SecondsFormat, Utc};
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::{fs, io::ErrorKind, path::Path, time::Duration};

const NAME: &str = "blog-publish-history.sqlite3";
pub(super) const UNAVAILABLE: &str = "blog_publish_history_unavailable";

pub(super) struct History(Connection);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Entry {
    id: i64,
    source: String,
    destination: String,
    digest: String,
    files: u32,
    started_at: String,
    completed_at: Option<String>,
    outcome: String,
    error: Option<String>,
}

impl History {
    pub(super) fn open(profile: &Path) -> Result<Self, &'static str> {
        fs::create_dir_all(profile).map_err(|_| UNAVAILABLE)?;
        let db = Connection::open(profile.join(NAME)).map_err(|_| UNAVAILABLE)?;
        db.busy_timeout(Duration::from_secs(3))
            .map_err(|_| UNAVAILABLE)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS publications (
                id INTEGER PRIMARY KEY,
                site TEXT NOT NULL,
                source TEXT NOT NULL,
                destination TEXT NOT NULL,
                digest TEXT NOT NULL,
                files INTEGER NOT NULL,
                started_at TEXT NOT NULL,
                completed_at TEXT,
                outcome TEXT NOT NULL DEFAULT 'pending',
                error TEXT
            );
            CREATE INDEX IF NOT EXISTS publications_by_site ON publications (site, id DESC);",
        )
        .map_err(|_| UNAVAILABLE)?;
        Ok(Self(db))
    }

    pub(super) fn start(
        &self,
        site: &Path,
        source: &Path,
        destination: &Path,
        digest: &str,
        files: usize,
    ) -> Result<i64, &'static str> {
        self.0
            .execute(
                "INSERT INTO publications (site, source, destination, digest, files, started_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    site.to_str().ok_or(UNAVAILABLE)?,
                    source.to_str().ok_or(UNAVAILABLE)?,
                    destination.to_str().ok_or(UNAVAILABLE)?,
                    digest,
                    files,
                    now()
                ],
            )
            .map_err(|_| UNAVAILABLE)?;
        Ok(self.0.last_insert_rowid())
    }

    pub(super) fn finish(
        &self,
        id: i64,
        outcome: &str,
        error: Option<&str>,
    ) -> Result<(), &'static str> {
        let updated = self
            .0
            .execute(
                "UPDATE publications SET completed_at = ?1, outcome = ?2, error = ?3
             WHERE id = ?4 AND completed_at IS NULL",
                params![now(), outcome, error, id],
            )
            .map_err(|_| UNAVAILABLE)?;
        if updated != 1 {
            return Err(UNAVAILABLE);
        }
        Ok(())
    }
}

pub(super) fn recent(profile: &Path, site: &Path) -> Result<Vec<Entry>, &'static str> {
    let path = profile.join(NAME);
    match path.metadata() {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(UNAVAILABLE),
        Ok(_) => {}
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|_| UNAVAILABLE)?;
    db.busy_timeout(Duration::from_secs(3))
        .map_err(|_| UNAVAILABLE)?;
    let mut query = db.prepare(
        "SELECT id, source, destination, digest, files, started_at, completed_at, outcome, error
         FROM publications WHERE site = ?1 ORDER BY id DESC LIMIT 25",
    ).map_err(|_| UNAVAILABLE)?;
    let rows = query
        .query_map([site.to_str().ok_or(UNAVAILABLE)?], |row| {
            Ok(Entry {
                id: row.get(0)?,
                source: row.get(1)?,
                destination: row.get(2)?,
                digest: row.get(3)?,
                files: row.get(4)?,
                started_at: row.get(5)?,
                completed_at: row.get(6)?,
                outcome: row.get(7)?,
                error: row.get(8)?,
            })
        })
        .map_err(|_| UNAVAILABLE)?;
    rows.collect::<rusqlite::Result<_>>()
        .map_err(|_| UNAVAILABLE)
}

fn now() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true)
}
