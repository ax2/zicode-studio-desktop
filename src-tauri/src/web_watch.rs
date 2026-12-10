//! Web watch: detect when a public web page changes, with a content hash diff.

use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use uuid::Uuid;

static STORE_MUTATION: Mutex<()> = Mutex::new(());
const MAX_WATCHERS: usize = 200;
const MAX_NAME_CHARS: usize = 120;
const MAX_BODY_BYTES: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchItem {
    pub id: String,
    pub name: String,
    pub url: String,
    pub last_hash: Option<String>,
    pub last_checked_at: Option<String>,
    pub change_count: usize,
    pub created_at: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WatchCheckResult {
    pub id: String,
    pub changed: bool,
    pub hash: String,
    pub content_length: usize,
    pub checked_at: String,
    pub previous_hash: Option<String>,
    pub title: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct WatchFile {
    items: Vec<WatchItem>,
}

fn watch_path(workspace_root: &Path) -> PathBuf {
    workspace_root
        .join(".zicode")
        .join("watch")
        .join("watch.json")
}

fn read_file(workspace_root: &Path) -> Result<WatchFile, String> {
    match std::fs::read(watch_path(workspace_root)) {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|_| "Watch history is invalid and was not changed".to_string()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(WatchFile::default()),
        Err(_) => Err("Watch history could not be read and was not changed".to_string()),
    }
}

// Only hold the lock over the local read-modify-replace, never over DNS or page fetches.
fn mutate<T>(
    workspace_root: &Path,
    apply: impl FnOnce(&mut WatchFile) -> Result<T, String>,
) -> Result<T, String> {
    let _guard = STORE_MUTATION
        .lock()
        .map_err(|_| "Cannot lock watch history")?;
    let mut file = read_file(workspace_root)?;
    let result = apply(&mut file)?;
    let path = watch_path(workspace_root);
    let parent = path.parent().ok_or("Cannot find watch directory")?;
    let save_error = |error: std::io::Error| format!("Cannot save watch list: {error}");
    std::fs::create_dir_all(parent).map_err(save_error)?;
    let mut temp = tempfile::NamedTempFile::new_in(parent).map_err(save_error)?;
    let bytes = serde_json::to_vec_pretty(&file)
        .map_err(|e| format!("Cannot serialize watch list: {e}"))?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(save_error)?;
    temp.persist(path).map_err(|e| save_error(e.error))?;
    Ok(result)
}

pub(crate) fn validate_url(raw_url: &str) -> Result<reqwest::Url, String> {
    crate::public_http::validate_url(raw_url.trim())
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

pub(crate) fn fetch_page(url: &reqwest::Url) -> Result<(Vec<u8>, Option<String>), String> {
    let page = crate::public_http::get(
        url.as_str(),
        MAX_BODY_BYTES,
        std::time::Duration::from_secs(30),
        "ZiCode-WebWatch/1.0",
        None,
        true,
    )?;
    let text = crate::web_extract::decode_html_bytes(&page.bytes, &page.content_type);
    let title = crate::web_extract::extract(&text, page.url.as_str()).title;
    Ok((page.bytes, Some(title)))
}

pub(crate) struct PreparedWatchTarget {
    name: String,
    url: String,
}

pub(crate) fn prepare_target(name: &str, url: &str) -> Result<PreparedWatchTarget, String> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty() {
        return Err("Watch name is required".to_string());
    }
    if trimmed_name.chars().count() > MAX_NAME_CHARS {
        return Err(format!(
            "Watch name exceeds the {MAX_NAME_CHARS} character limit"
        ));
    }
    validate_url(url)?;
    Ok(PreparedWatchTarget {
        name: trimmed_name.to_string(),
        url: url.trim().to_string(),
    })
}

pub fn add(workspace_root: &Path, name: &str, url: &str) -> Result<WatchItem, String> {
    add_prepared(workspace_root, prepare_target(name, url)?)
}

pub(crate) fn add_prepared(
    workspace_root: &Path,
    target: PreparedWatchTarget,
) -> Result<WatchItem, String> {
    mutate(workspace_root, |file| {
        if file.items.len() >= MAX_WATCHERS {
            return Err(format!(
                "The maximum of {MAX_WATCHERS} watchers has been reached"
            ));
        }
        let item = WatchItem {
            id: Uuid::new_v4().simple().to_string(),
            name: target.name,
            url: target.url,
            last_hash: None,
            last_checked_at: None,
            change_count: 0,
            created_at: Utc::now().to_rfc3339(),
        };
        file.items.insert(0, item.clone());
        Ok(item)
    })
}

pub fn list(workspace_root: &Path) -> Result<Vec<WatchItem>, String> {
    Ok(read_file(workspace_root)?.items)
}

pub fn remove(workspace_root: &Path, id: &str) -> Result<bool, String> {
    mutate(workspace_root, |file| {
        let before = file.items.len();
        file.items.retain(|item| item.id != id);
        Ok(file.items.len() < before)
    })
}

pub fn update(workspace_root: &Path, id: &str, name: &str, url: &str) -> Result<WatchItem, String> {
    update_prepared(workspace_root, id, prepare_target(name, url)?)
}

pub(crate) fn update_prepared(
    workspace_root: &Path,
    id: &str,
    target: PreparedWatchTarget,
) -> Result<WatchItem, String> {
    mutate(workspace_root, |file| {
        let item = file
            .items
            .iter_mut()
            .find(|item| item.id == id)
            .ok_or_else(|| "Watcher not found".to_string())?;
        item.name = target.name;
        item.url = target.url;
        Ok(item.clone())
    })
}

pub(crate) fn prepare_check(workspace_root: &Path, id: &str) -> Result<WatchItem, String> {
    read_file(workspace_root)?
        .items
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| "Watcher not found".to_owned())
}

pub(crate) fn record_check(
    root: &Path,
    before: &WatchItem,
    bytes: &[u8],
    title: Option<String>,
) -> Result<WatchCheckResult, String> {
    let hash = sha256_hex(bytes);
    mutate(root, |file| {
        let item = file
            .items
            .iter_mut()
            .find(|item| item.id == before.id)
            .ok_or("Watcher not found")?;
        if item.url != before.url
            || item.last_checked_at != before.last_checked_at
            || item.last_hash != before.last_hash
        {
            return Err("Watcher changed during check. Check again.".to_string());
        }
        let previous_hash = item.last_hash.replace(hash.clone());
        let changed = previous_hash.as_deref() != Some(hash.as_str());
        if changed {
            item.change_count = item.change_count.saturating_add(1);
        }
        let checked_at = Utc::now().to_rfc3339();
        item.last_checked_at = Some(checked_at.clone());
        Ok(WatchCheckResult {
            id: item.id.clone(),
            changed,
            hash,
            content_length: bytes.len(),
            checked_at,
            previous_hash,
            title,
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupt_or_unreadable_history_is_not_an_empty_watch_list() {
        let root = tempfile::tempdir().unwrap();
        let path = watch_path(root.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"{").unwrap();
        assert!(list(root.path()).is_err());
        assert!(add(root.path(), "New", "https://8.8.8.8/").is_err());
        assert!(remove(root.path(), "absent").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"{");
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert!(list(root.path()).is_err());
        assert!(remove(root.path(), "absent").is_err());
        assert!(path.is_dir());
    }

    #[test]
    fn concurrent_checks_merge_and_late_results_cannot_restore_or_retarget_items() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        let a = add(root, "A", "https://8.8.8.8/").unwrap();
        let b = add(root, "B", "https://1.1.1.1/").unwrap();
        std::thread::scope(|scope| {
            for item in [&a, &b] {
                scope.spawn(move || record_check(root, item, b"first", None).unwrap());
            }
        });
        let items = list(root).unwrap();
        assert_eq!(items.len(), 2);
        assert!(items
            .iter()
            .all(|item| item.change_count == 1 && item.last_checked_at.is_some()));
        assert!(record_check(root, &a, b"stale", None).is_err());
        let [b, a] = items.as_slice() else { panic!() };
        update(root, &a.id, "New", "https://1.1.1.1/").unwrap();
        remove(root, &b.id).unwrap();
        let before = std::fs::read(watch_path(root)).unwrap();
        assert!(record_check(root, a, b"late", None).is_err());
        assert!(record_check(root, b, b"late", None).is_err());
        assert_eq!(std::fs::read(watch_path(root)).unwrap(), before);
    }

    fn tmp_root() -> PathBuf {
        std::env::temp_dir().join(format!("web-watch-test-{}", Uuid::new_v4().simple()))
    }

    #[test]
    fn adds_lists_and_removes_watchers() {
        let root = tmp_root();
        // CRUD does not fetch the page; use a public literal to avoid external DNS.
        let item = add(&root, "  Example  ", "https://8.8.8.8/").unwrap();
        assert_eq!(item.name, "Example");
        assert_eq!(list(&root).unwrap().len(), 1);
        assert!(remove(&root, &item.id).unwrap());
        assert!(list(&root).unwrap().is_empty());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn rejects_private_and_invalid_urls() {
        let root = tmp_root();
        assert!(add(&root, "local", "http://127.0.0.1/x").is_err());
        assert!(add(&root, "local", "ftp://example.com/x").is_err());
        assert!(add(&root, "missing host", "not a url").is_err());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn updates_a_watcher_name_and_url() {
        let root = tmp_root();
        let item = add(&root, "Example", "https://8.8.8.8/").unwrap();
        let updated = update(&root, &item.id, "Renamed", "https://1.1.1.1/").unwrap();
        assert_eq!(updated.name, "Renamed");
        assert_eq!(updated.url, "https://1.1.1.1/");
        assert_eq!(list(&root).unwrap()[0].name, "Renamed");
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn hashes_pages_deterministically() {
        assert_eq!(sha256_hex(b"abc"), sha256_hex(b"abc"));
        assert_ne!(sha256_hex(b"abc"), sha256_hex(b"abd"));
    }
}
