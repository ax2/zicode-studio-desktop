use super::Request;
use rusqlite::{params, types::ValueRef, Connection, TransactionBehavior};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{path::Path, ptr, time::Duration};
use windows_sys::Win32::{
    Foundation::LocalFree,
    Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    },
};

const DB_NAME: &str = "note-drafts.sqlite3";
const MAX_BYTES: usize = 8 * 1024 * 1024;
const MAX_PROTECTED_BYTES: usize = MAX_BYTES + 64 * 1024;
const UNAVAILABLE: &str = "note_draft_storage_unavailable";
const INVALID: &str = "note_draft_invalid";
const UNREADABLE: &str = "note_draft_unreadable";

pub(super) fn run(root: &Path, request: Request) -> Result<Value, String> {
    let mut db = open(root)?;
    match request {
        Request::List { scope } => list(&db, &scope),
        Request::Put { draft } => write(&mut db, draft, false),
        Request::ImportLegacy { draft } => write(&mut db, draft, true),
        Request::Remove { id, revision } => {
            db.execute(
                "DELETE FROM drafts WHERE id = ?1 AND revision = ?2",
                params![key(&id)?.as_slice(), key(&revision)?.as_slice()],
            )
            .map_err(|_| UNAVAILABLE)?;
            Ok(Value::Null)
        }
    }
}

fn open(root: &Path) -> Result<Connection, String> {
    std::fs::create_dir_all(root).map_err(|_| UNAVAILABLE)?;
    let db = Connection::open(root.join(DB_NAME)).map_err(|_| UNAVAILABLE)?;
    db.busy_timeout(Duration::from_secs(5))
        .map_err(|_| UNAVAILABLE)?;
    db.pragma_update(None, "synchronous", "FULL")
        .map_err(|_| UNAVAILABLE)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS drafts (
            id BLOB PRIMARY KEY NOT NULL,
            scope BLOB NOT NULL,
            revision BLOB NOT NULL,
            payload BLOB NOT NULL
        );
        CREATE INDEX IF NOT EXISTS drafts_scope ON drafts(scope);",
    )
    .map_err(|_| UNAVAILABLE)?;
    Ok(db)
}

// Keep the natural identifiers inside the encrypted draft. Hashes serve as indexes.
fn key(value: &str) -> Result<[u8; 32], &'static str> {
    if value.is_empty() || value.len() > MAX_BYTES {
        return Err(INVALID);
    }
    Ok(Sha256::digest(value.as_bytes()).into())
}

fn identity(draft: &Value) -> Result<(&str, &str, &str), &'static str> {
    let field = |name| draft.get(name).and_then(Value::as_str).ok_or(INVALID);
    field("updatedAt")?;
    Ok((field("id")?, field("scope")?, field("revision")?))
}

fn write(db: &mut Connection, draft: Value, import_legacy: bool) -> Result<Value, String> {
    let (id, scope, revision) = identity(&draft)?;
    let (id_key, scope_key, revision_key) = (key(id)?, key(scope)?, key(revision)?);
    let plaintext = serde_json::to_vec(&draft).map_err(|_| INVALID)?;
    if plaintext.len() > MAX_BYTES {
        return Err("note_draft_too_large".into());
    }
    let payload = dpapi(&plaintext, true).map_err(|_| UNAVAILABLE)?;
    if payload.bytes().len() > MAX_PROTECTED_BYTES {
        return Err(UNAVAILABLE.into());
    }
    let values = params![
        id_key.as_slice(),
        scope_key.as_slice(),
        revision_key.as_slice(),
        payload.bytes()
    ];
    if !import_legacy {
        let changed = db
            .execute(
                "INSERT INTO drafts (id, scope, revision, payload) VALUES (?1, ?2, ?3, ?4)
            ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, payload = excluded.payload
            WHERE drafts.scope = excluded.scope",
                values,
            )
            .map_err(|_| UNAVAILABLE)?;
        if changed != 1 {
            return Err(INVALID.into());
        }
        return Ok(Value::Null);
    }

    let transaction = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| UNAVAILABLE)?;
    let inserted = transaction.execute(
        "INSERT INTO drafts (id, scope, revision, payload) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO NOTHING",
        values,
    ).map_err(|_| UNAVAILABLE)?;
    let persisted = if inserted == 1 {
        draft
    } else {
        let mut statement = transaction
            .prepare("SELECT id, revision, payload FROM drafts WHERE id = ?1 AND scope = ?2")
            .map_err(|_| UNAVAILABLE)?;
        let mut rows = statement
            .query(params![id_key.as_slice(), scope_key.as_slice()])
            .map_err(|_| UNAVAILABLE)?;
        let result = rows
            .next()
            .map_err(|_| UNAVAILABLE)?
            .and_then(|row| read(row, scope))
            .ok_or(UNREADABLE)?;
        if result["id"].as_str() != Some(id) {
            return Err(UNREADABLE.into());
        }
        result
    };
    transaction.commit().map_err(|_| UNAVAILABLE)?;
    Ok(persisted)
}

fn read(row: &rusqlite::Row<'_>, scope: &str) -> Option<Value> {
    let ValueRef::Blob(payload) = row.get_ref(2).ok()? else {
        return None;
    };
    if payload.len() > MAX_PROTECTED_BYTES {
        return None;
    }
    let plaintext = dpapi(payload, false).ok()?;
    let bytes = plaintext.bytes();
    if bytes.len() > MAX_BYTES {
        return None;
    }
    let draft = serde_json::from_slice(bytes).ok()?;
    let (id, stored_scope, revision) = identity(&draft).ok()?;
    let ValueRef::Blob(id_index) = row.get_ref(0).ok()? else {
        return None;
    };
    let ValueRef::Blob(revision_index) = row.get_ref(1).ok()? else {
        return None;
    };
    if stored_scope != scope
        || key(id).ok()?.as_slice() != id_index
        || key(revision).ok()?.as_slice() != revision_index
    {
        return None;
    }
    Some(draft)
}

fn list(db: &Connection, scope: &str) -> Result<Value, String> {
    let mut statement = db
        .prepare("SELECT id, revision, payload FROM drafts WHERE scope = ?1")
        .map_err(|_| UNAVAILABLE)?;
    let mut rows = statement
        .query([key(scope)?.as_slice()])
        .map_err(|_| UNAVAILABLE)?;
    let mut drafts = Vec::new();
    let mut unreadable = 0;
    while let Some(row) = rows.next().map_err(|_| UNAVAILABLE)? {
        match read(row, scope) {
            Some(draft) => drafts.push(draft),
            None => unreadable += 1,
        }
    }
    drafts.sort_by(|left, right| right["updatedAt"].as_str().cmp(&left["updatedAt"].as_str()));
    Ok(json!({"drafts": drafts, "unreadable": unreadable}))
}

struct DataBlob(CRYPT_INTEGER_BLOB);

impl DataBlob {
    fn bytes(&self) -> &[u8] {
        // A successful DPAPI call returned a non-null buffer owned by this blob.
        unsafe { std::slice::from_raw_parts(self.0.pbData, self.0.cbData as usize) }
    }
}

impl Drop for DataBlob {
    fn drop(&mut self) {
        if !self.0.pbData.is_null() {
            // DPAPI allocates the output buffer using LocalAlloc.
            unsafe { LocalFree(self.0.pbData.cast()) };
        }
    }
}

fn dpapi(bytes: &[u8], protect: bool) -> Result<DataBlob, ()> {
    let source = CRYPT_INTEGER_BLOB {
        cbData: u32::try_from(bytes.len()).map_err(|_| ())?,
        // DPAPI borrows the source buffer for read-only access.
        pbData: bytes.as_ptr().cast_mut(),
    };
    let mut output = DataBlob(CRYPT_INTEGER_BLOB::default());
    // All optional pointers are null. Default DPAPI protection is bound to the Windows user.
    let success = unsafe {
        if protect {
            CryptProtectData(
                &source,
                ptr::null(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        } else {
            CryptUnprotectData(
                &source,
                ptr::null_mut(),
                ptr::null(),
                ptr::null(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output.0,
            )
        }
    };
    if success == 0 || output.0.pbData.is_null() {
        return Err(());
    }
    Ok(output)
}

#[cfg(test)]
#[path = "windows_tests.rs"]
mod tests;
