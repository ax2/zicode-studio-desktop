//! Short-lived, workspace-bound destination previews for received attachments.
use super::download_filename;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use uuid::Uuid;

const LIMIT: usize = 20;
const MAX_PLANS: usize = 16;
const EXPIRY: Duration = Duration::from_secs(15 * 60);
const INVALID: &str = "mail_attachment_batch_changed";
const SAVE_FAILED: &str = "mail_attachment_save_failed";
const EXISTS: &str = "mail_attachment_exists";
static PLANS: LazyLock<Mutex<HashMap<Uuid, Plan>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BatchTarget {
    batch_id: Uuid,
    index: usize,
}

#[derive(Deserialize)]
pub(crate) struct Source {
    name: String,
    selection: String,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub(crate) enum Request {
    Prepare { items: Vec<Source> },
    Commit { batch_id: Uuid, indices: Vec<usize> },
    Cancel { batch_id: Uuid },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    batch_id: Uuid,
    rows: Vec<PreviewRow>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewRow {
    file_name: String,
    conflict: bool,
}

struct Plan {
    window: String,
    workspace: String,
    directory: PathBuf,
    expires: Instant,
    committed: bool,
    rows: Vec<Row>,
}

struct Row {
    source: Source,
    file_name: String,
    authorized: bool,
    writing: bool,
    done: bool,
}

#[tauri::command]
pub(crate) async fn mail_attachment_batch(
    window: WebviewWindow,
    workspace_id: String,
    request: Request,
) -> Result<Option<Preview>, String> {
    crate::resource_export_picker::context(&window, &workspace_id)?;
    match request {
        Request::Prepare { items } => tauri::async_runtime::spawn_blocking(move || {
            validate_sources(&items)?;
            let Some(picked) = window
                .app_handle()
                .dialog()
                .file()
                .set_parent(&window)
                .blocking_pick_folder()
            else {
                return Ok(None);
            };
            let path = picked.into_path().map_err(|_| SAVE_FAILED)?;
            crate::resource_export_picker::context(&window, &workspace_id)?;
            prepare(&path, window.label(), &workspace_id, items)
                .map(Some)
                .map_err(Into::into)
        })
        .await
        .map_err(|_| SAVE_FAILED)?,
        Request::Commit { batch_id, indices } => {
            approve(batch_id, window.label(), &workspace_id, indices)?;
            Ok(None)
        }
        Request::Cancel { batch_id } => {
            cancel(batch_id, window.label(), &workspace_id)?;
            Ok(None)
        }
    }
}

fn cancel(batch_id: Uuid, window: &str, workspace: &str) -> Result<(), &'static str> {
    let mut plans = PLANS.lock().map_err(|_| INVALID)?;
    if let Some(plan) = plans.get(&batch_id) {
        if !plan.belongs_to(window, workspace) {
            return Err(INVALID);
        }
        plans.remove(&batch_id);
    }
    Ok(())
}

fn validate_sources(items: &[Source]) -> Result<(), &'static str> {
    let mut seen = HashSet::new();
    if !(1..=LIMIT).contains(&items.len())
        || items.iter().any(|item| {
            item.name.is_empty()
                || item.name.len() > 4096
                || item.selection.len() != 64
                || !item.selection.bytes().all(|byte| byte.is_ascii_hexdigit())
                || !seen.insert(item.selection.as_str())
        })
    {
        return Err(INVALID);
    }
    Ok(())
}

fn same_directory(path: &Path) -> Result<(), &'static str> {
    let metadata = fs::symlink_metadata(path).map_err(|_| SAVE_FAILED)?;
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(SAVE_FAILED);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(SAVE_FAILED);
        }
    }
    if path.canonicalize().map_err(|_| SAVE_FAILED)? != path {
        return Err(SAVE_FAILED);
    }
    Ok(())
}

fn occupied(path: &Path) -> Result<bool, &'static str> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(_) => Err(SAVE_FAILED),
    }
}

fn alternative(name: &str, number: usize) -> String {
    match name.rsplit_once('.') {
        Some((stem, extension)) => format!("{stem} ({number}).{extension}"),
        None => format!("{name} ({number})"),
    }
}

fn prepare(
    path: &Path,
    label: &str,
    workspace: &str,
    items: Vec<Source>,
) -> Result<Preview, &'static str> {
    let directory = path.canonicalize().map_err(|_| SAVE_FAILED)?;
    same_directory(&directory)?;
    let mut existing = HashSet::new();
    let mut previews = Vec::with_capacity(items.len());
    let mut rows = Vec::with_capacity(items.len());
    for source in items {
        let requested = download_filename(&source.name);
        let mut number = 1;
        let mut chosen = requested.clone();
        while existing.contains(&chosen.to_lowercase()) || occupied(&directory.join(&chosen))? {
            number += 1;
            if number > 1000 {
                return Err(EXISTS);
            }
            chosen = alternative(&requested, number);
        }
        existing.insert(chosen.to_lowercase());
        previews.push(PreviewRow {
            conflict: chosen != requested,
            file_name: chosen.clone(),
        });
        rows.push(Row {
            source,
            file_name: chosen,
            authorized: false,
            writing: false,
            done: false,
        });
    }
    let batch_id = Uuid::new_v4();
    let mut plans = PLANS.lock().map_err(|_| INVALID)?;
    let now = Instant::now();
    plans.retain(|_, plan| plan.expires > now && plan.window != label);
    if plans.len() >= MAX_PLANS {
        return Err(INVALID);
    }
    plans.insert(
        batch_id,
        Plan {
            window: label.to_owned(),
            workspace: workspace.to_owned(),
            directory,
            expires: now + EXPIRY,
            committed: false,
            rows,
        },
    );
    Ok(Preview {
        batch_id,
        rows: previews,
    })
}

fn approve(
    id: Uuid,
    window: &str,
    workspace: &str,
    indices: Vec<usize>,
) -> Result<(), &'static str> {
    if !(1..=LIMIT).contains(&indices.len()) {
        return Err(INVALID);
    }
    let selected: HashSet<_> = indices.iter().copied().collect();
    let mut plans = PLANS.lock().map_err(|_| INVALID)?;
    let plan = plans.get_mut(&id).ok_or(INVALID)?;
    if !plan.belongs_to(window, workspace)
        || plan.expires <= Instant::now()
        || plan.committed
        || selected.len() != indices.len()
        || selected.iter().any(|index| *index >= plan.rows.len())
    {
        return Err(INVALID);
    }
    same_directory(&plan.directory)?;
    for (index, row) in plan.rows.iter_mut().enumerate() {
        row.authorized = selected.contains(&index);
    }
    plan.committed = true;
    Ok(())
}

impl Plan {
    fn belongs_to(&self, window: &str, workspace: &str) -> bool {
        self.window == window && self.workspace == workspace
    }
}

pub(crate) struct Claim {
    key: BatchTarget,
    path: PathBuf,
    finished: bool,
}

impl Claim {
    pub(super) fn acquire(
        key: BatchTarget,
        window: &str,
        workspace: &str,
        selected_name: &str,
        selection: &str,
    ) -> Result<Self, &'static str> {
        let mut plans = PLANS.lock().map_err(|_| INVALID)?;
        let plan = plans.get_mut(&key.batch_id).ok_or(INVALID)?;
        if !plan.belongs_to(window, workspace) || plan.expires <= Instant::now() {
            return Err(INVALID);
        }
        let row = plan.rows.get_mut(key.index).ok_or(INVALID)?;
        if !row.authorized
            || row.writing
            || row.done
            || row.source.selection != selection
            || row.source.name != selected_name
        {
            return Err(INVALID);
        }
        same_directory(&plan.directory)?;
        let path = plan.directory.join(&row.file_name);
        if occupied(&path)? {
            return Err(EXISTS);
        }
        row.writing = true;
        Ok(Self {
            key,
            path,
            finished: false,
        })
    }

    pub(super) fn path(&self) -> &Path {
        &self.path
    }

    pub(super) fn verify(&self) -> Result<(), &'static str> {
        let plans = PLANS.lock().map_err(|_| INVALID)?;
        let plan = plans.get(&self.key.batch_id).ok_or(INVALID)?;
        let row = plan.rows.get(self.key.index).ok_or(INVALID)?;
        if plan.expires <= Instant::now() || !row.writing || row.done {
            return Err(INVALID);
        }
        same_directory(&plan.directory)?;
        if occupied(&self.path)? {
            return Err(EXISTS);
        }
        Ok(())
    }

    pub(super) fn complete(mut self) {
        self.finished = true;
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        if let Ok(mut plans) = PLANS.lock() {
            if let Some(row) = plans
                .get_mut(&self.key.batch_id)
                .and_then(|plan| plan.rows.get_mut(self.key.index))
            {
                row.writing = false;
                row.done |= self.finished;
            }
        }
    }
}

#[cfg(test)]
mod loopback_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn previews_same_named_parts_and_only_retries_the_failed_claim() {
        let temporary = tempfile::tempdir().unwrap();
        let path = temporary.path();
        fs::write(path.join("invoice.pdf"), b"existing bytes").unwrap();
        let selected = |byte: char| byte.to_string().repeat(64);
        let sources = || {
            ['a', 'b', 'c']
                .into_iter()
                .map(|byte| Source {
                    name: "invoice.pdf".into(),
                    selection: selected(byte),
                })
                .collect()
        };
        let preview = prepare(path, "mail", "workspace", sources()).unwrap();
        assert_eq!(
            preview
                .rows
                .iter()
                .map(|row| (row.file_name.as_str(), row.conflict))
                .collect::<Vec<_>>(),
            [
                ("invoice (2).pdf", true),
                ("invoice (3).pdf", true),
                ("invoice (4).pdf", true)
            ]
        );
        PLANS.lock().unwrap().remove(&preview.batch_id);
        assert_eq!(path.read_dir().unwrap().count(), 1);

        let preview = prepare(path, "mail", "workspace", sources()).unwrap();
        let key = |index| BatchTarget {
            batch_id: preview.batch_id,
            index,
        };
        let claim = |index, byte| {
            Claim::acquire(
                key(index),
                "mail",
                "workspace",
                "invoice.pdf",
                &selected(byte),
            )
        };
        assert!(claim(0, 'a').is_err());
        assert!(approve(preview.batch_id, "mail", "workspace", vec![0, 0]).is_err());
        approve(preview.batch_id, "mail", "workspace", vec![0, 1]).unwrap();
        assert!(claim(1, 'a').is_err());
        assert!(claim(2, 'c').is_err());
        assert!(Claim::acquire(
            key(0),
            "other-window",
            "workspace",
            "invoice.pdf",
            &selected('a')
        )
        .is_err());

        let first = claim(0, 'a').unwrap();
        assert!(claim(0, 'a').is_err());
        crate::mail_attachment::save(first.path(), b"attachment from message A").unwrap();
        first.complete();
        assert!(claim(0, 'a').is_err());

        let failed = claim(1, 'b').unwrap();
        fs::write(failed.path(), b"racing writer").unwrap();
        assert_eq!(failed.verify(), Err(EXISTS));
        assert_eq!(
            crate::mail_attachment::save(failed.path(), b"overwrite"),
            Err(EXISTS)
        );
        drop(failed);
        fs::remove_file(path.join("invoice (3).pdf")).unwrap();
        let retry = claim(1, 'b').unwrap();
        retry.verify().unwrap();
        crate::mail_attachment::save(retry.path(), b"attachment from message B").unwrap();
        retry.complete();
        assert_eq!(
            fs::read(path.join("invoice.pdf")).unwrap(),
            b"existing bytes"
        );
        assert_eq!(
            fs::read(path.join("invoice (2).pdf")).unwrap(),
            b"attachment from message A"
        );
        assert_eq!(
            fs::read(path.join("invoice (3).pdf")).unwrap(),
            b"attachment from message B"
        );
        PLANS.lock().unwrap().remove(&preview.batch_id);
    }
}
