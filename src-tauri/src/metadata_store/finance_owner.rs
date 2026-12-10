//! Single-publisher record for the shared v1 Finance simulation ledger.
use super::MetadataStore;
use rusqlite::{Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};

const KEY: &str = "finance.legacy-ledger-owner.v1";

#[derive(Clone, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Scope {
    pub profile_key: String,
    pub workspace_id: String,
    pub workspace_key: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Ownership {
    pub scope: Scope,
    pub digest: String,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Saved {
    pub revision: Option<String>,
    pub owner: Option<Ownership>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Error {
    Storage,
    Changed,
}

fn read(db: &Connection) -> Result<Saved, Error> {
    let value = db.query_row(
        "SELECT CASE WHEN length(CAST(value_json AS BLOB)) <= 4096 THEN value_json ELSE NULL END FROM preferences WHERE key = ?1",
        [KEY],
        |row| row.get::<_, String>(0),
    ).optional().map_err(|_| Error::Storage)?;
    match value {
        Some(value) => serde_json::from_str(&value).map_err(|_| Error::Storage),
        None => Ok(Saved::default()),
    }
}

impl MetadataStore {
    pub(crate) fn finance_owner(&self) -> Result<Saved, Error> {
        read(&self.connection)
    }

    pub(crate) fn set_finance_owner(
        &mut self,
        expected: Option<&str>,
        owner: Option<Ownership>,
    ) -> Result<(), Error> {
        let write = self
            .connection
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(|_| Error::Storage)?;
        if read(&write)?.revision.as_deref() != expected {
            return Err(Error::Changed);
        }
        let next = serde_json::to_string(&Saved {
            revision: Some(uuid::Uuid::new_v4().to_string()),
            owner,
        })
        .map_err(|_| Error::Storage)?;
        write
            .execute(
                "INSERT INTO preferences (key, value_json) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json",
                (KEY, next),
            )
            .map_err(|_| Error::Storage)?;
        write.commit().map_err(|_| Error::Storage)
    }
}
