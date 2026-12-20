//! Batch repair is scoped to the trusted picker, window and current library.
use super::{
    preview::Owner,
    reference_commands::Selection,
    reference_grants::Grants,
    reference_source::{Fingerprint, Root},
    Result,
};
use rusqlite::{params, Connection, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Action {
    Preview { assets: Vec<i64> },
    Cancel { token: String },
    Apply { token: String, choices: Vec<Choice> },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Choice {
    asset: i64,
    file: usize,
}

#[derive(PartialEq)]
struct Record {
    asset: i64,
    root: String,
    relative: String,
    original: String,
    digest: String,
}

fn record(db: &Connection, asset: i64) -> Result<Record> {
    let r = db.query_row(
        "SELECT a.root_id,a.relative_path,a.fingerprint,r.digest
         FROM asset_reference a JOIN revision r USING(asset,version)
         WHERE a.asset=?1 AND a.version=1 AND NOT EXISTS
         (SELECT 1 FROM archived_reference WHERE asset=?1 AND version=1)",
        [asset],
        |row| {
            Ok(Record {
                asset,
                root: row.get(0)?,
                relative: row.get(1)?,
                original: row.get(2)?,
                digest: row.get(3)?,
            })
        },
    )?;
    if serde_json::from_str::<Fingerprint>(&r.original)?.sha256 != r.digest {
        return Err("invalid reference".into());
    }
    Ok(r)
}

struct Plan {
    token: String,
    created: Instant,
    owner: Owner,
    library: String,
    root: Root,
    files: Vec<(PathBuf, Fingerprint)>,
    records: Vec<Record>,
}

// Native paths never come from IPC. Only relative display labels leave this module.
static PLANS: Mutex<Vec<Plan>> = Mutex::new(Vec::new());
fn plans() -> Result<std::sync::MutexGuard<'static, Vec<Plan>>> {
    let mut plans = PLANS.lock().map_err(|_| "unavailable")?;
    plans.retain(|p| p.created.elapsed() < Duration::from_secs(300));
    Ok(plans)
}

fn preview(
    db: &Connection,
    owner: Owner,
    library: String,
    selection: Selection,
    assets: Vec<i64>,
) -> Result<Value> {
    if assets.is_empty()
        || assets.len() > 50
        || assets.iter().collect::<HashSet<_>>().len() != assets.len()
    {
        return Err("invalid selection".into());
    }
    let mut files = Vec::new();
    let mut unavailable = 0;
    for path in selection.files {
        match selection.root.read(&path, None) {
            Ok((_, fingerprint)) if path.to_str().is_some() => files.push((path, fingerprint)),
            _ => unavailable += 1,
        }
    }
    let mut records = Vec::new();
    let mut rows = Vec::new();
    for asset in assets {
        let r = record(db, asset)?;
        let mut conflict = false;
        let mut matches = Vec::new();
        for (file, (path, fp)) in files.iter().enumerate() {
            if fp.sha256 == r.digest {
                matches.push(file);
            } else if path.file_name() == Path::new(&r.relative).file_name() {
                conflict = true;
            }
        }
        rows.push(
            json!({"asset":asset,"previous":r.relative,"matches":matches,"conflict":conflict}),
        );
        records.push(r);
    }
    let token = uuid::Uuid::new_v4().to_string();
    let result = json!({"token":token,"rows":rows,"unavailable":unavailable,
        "files":files.iter().map(|(path,_)|path).collect::<Vec<_>>()});
    let mut all = plans()?;
    all.retain(|p| p.owner != owner);
    if all.len() >= 16 {
        return Err("too many previews".into());
    }
    all.push(Plan {
        token,
        created: Instant::now(),
        owner,
        library,
        root: selection.root,
        files,
        records,
    });
    Ok(result)
}

fn apply(
    tx: &Transaction<'_>,
    profile: &Path,
    plan: Plan,
    choices: Vec<Choice>,
    current: impl Fn() -> bool,
) -> Result<Value> {
    let mut seen = HashSet::new();
    if choices.is_empty() || choices.len() > plan.records.len() {
        return Err("invalid selection".into());
    }
    for choice in &choices {
        let saved = record(tx, choice.asset)?;
        let (path, fp) = plan.files.get(choice.file).ok_or("invalid file")?;
        if !seen.insert(choice.asset) || !plan.records.contains(&saved) || fp.sha256 != saved.digest
        {
            return Err("stale selection".into());
        }
        plan.root.read(path, Some(fp))?;
    }
    if !current() {
        return Err("window changed".into());
    }
    let grant = Grants::open(profile)?.register(&plan.library, &plan.root)?;
    for choice in &choices {
        let (path, fp) = &plan.files[choice.file];
        if tx.execute(
            "UPDATE asset_reference SET root_id=?1,relative_path=?2,fingerprint=?3
            WHERE asset=?4 AND version=1",
            params![
                grant,
                path.to_str(),
                serde_json::to_string(fp)?,
                choice.asset
            ],
        )? != 1
        {
            return Err("reference changed".into());
        }
    }
    Ok(json!({"updated":choices.len()}))
}

pub(super) fn handle(
    tx: &Transaction<'_>,
    profile: &Path,
    owner: Owner,
    library: String,
    action: Action,
    selection: Option<Selection>,
    current: impl Fn() -> bool,
) -> Result<Value> {
    let take = |token: String| -> Result<Plan> {
        let mut all = plans()?;
        let index = all
            .iter()
            .position(|p| p.token == token && p.owner == owner && p.library == library)
            .ok_or("expired preview")?;
        Ok(all.swap_remove(index))
    };
    match action {
        Action::Preview { assets } => {
            preview(tx, owner, library, selection.ok_or("no selection")?, assets)
        }
        Action::Cancel { token } => {
            take(token)?;
            Ok(json!({"cancelled":true}))
        }
        Action::Apply { token, choices } => apply(tx, profile, take(token)?, choices, current),
    }
}

#[cfg(test)]
#[path = "reference_relink_tests.rs"]
mod tests;
