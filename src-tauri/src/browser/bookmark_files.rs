//! File choices stay in the native picker. Webpages never receive file paths.
use super::bookmark_html;
use crate::browser_store::bookmarks;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{io::{Read, Write}, path::Path};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum Request {
    Import,
    Export {
        #[serde(rename = "expectedRevision")]
        expected_revision: i64,
    },
    ExportFolders {
        #[serde(rename = "expectedRevision")]
        expected_revision: i64,
        #[serde(rename = "folderIds")]
        folder_ids: Vec<String>,
    },
}

fn select_folders(library: &mut bookmarks::Library, ids: &[String]) -> Result<(), String> {
    use std::collections::{HashMap, HashSet};
    let invalid = "Choose bookmark folders again";
    if ids.is_empty() || ids.len() > bookmarks::MAX_FOLDERS {
        return Err(invalid.into());
    }
    let mut children = HashMap::<_, Vec<_>>::new();
    for folder in &library.folders {
        children.entry(folder.parent_id.as_deref()).or_default().push(folder);
    }
    for rows in children.values_mut() {
        rows.sort_by_key(|folder| folder.position);
    }
    let selected: HashSet<_> = ids.iter().map(String::as_str).collect();
    let mut included = HashSet::new();
    let mut roots = HashMap::new();
    let mut pending = children.remove(&None).unwrap_or_default();
    pending.reverse();
    while let Some(folder) = pending.pop() {
        let nested = folder.parent_id.as_ref().is_some_and(|id| included.contains(id));
        if nested || selected.contains(folder.id.as_str()) {
            if !nested {
                roots.insert(folder.id.clone(), roots.len() as u32);
            }
            included.insert(folder.id.clone());
        }
        if let Some(rows) = children.remove(&Some(folder.id.as_str())) {
            pending.extend(rows.into_iter().rev());
        }
    }
    if !ids.iter().all(|id| included.contains(id)) {
        return Err(invalid.into());
    }
    library.folders.retain_mut(|folder| {
        if let Some(position) = roots.get(&folder.id) {
            folder.parent_id = None;
            folder.position = Some(*position);
        }
        included.contains(&folder.id)
    });
    library.bookmarks.retain(|link| link.folder_id.as_ref().is_some_and(|id| included.contains(id)));
    Ok(())
}

fn read(path: &Path) -> Result<bookmark_html::Imported, String> {
    let file = std::fs::File::open(path).map_err(|_| "Could not read bookmark file")?;
    let metadata = file.metadata().map_err(|_| "Could not read bookmark file")?;
    if !metadata.is_file() || metadata.len() > bookmark_html::MAX_FILE_BYTES as u64 { return Err("Bookmark file is too large".into()); }
    let mut bytes = vec![];
    file.take(bookmark_html::MAX_FILE_BYTES as u64 + 1).read_to_end(&mut bytes).map_err(|_| "Could not read bookmark file")?;
    if bytes.len() > bookmark_html::MAX_FILE_BYTES { return Err("Bookmark file is too large".into()); }
    let text = String::from_utf8(bytes).map_err(|_| "Choose a UTF-8 bookmarks HTML file")?;
    bookmark_html::parse(&text)
}
fn write(path: &Path, bytes: &[u8], commit: impl FnOnce(&Path) -> Result<(), String>) -> Result<(), String> {
    if !path.extension().and_then(|e|e.to_str()).is_some_and(|e|e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")) { return Err("Choose an HTML filename".into()); }
    if path.exists() && (!path.is_file() || path.is_symlink()) { return Err("Choose a regular HTML file".into()); }
    let parent = path.parent().ok_or("Invalid bookmark destination")?;
    let temporary = parent.join(format!(".zicode-bookmarks-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = std::fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|_| "Could not save bookmark file")?;
    let result = (|| {
        file.write_all(bytes).and_then(|_|file.sync_all()).map_err(|_| "Could not save bookmark file")?;
        drop(file);
        commit(&temporary)
    })();
    if result.is_err() { let _ = std::fs::remove_file(&temporary); }
    result
}
#[tauri::command]
pub(crate) async fn browser_bookmark_file(window: WebviewWindow, request: Request) -> Result<Option<Value>, String> {
    crate::require_workspace_window(&window)?;
    let app = window.app_handle().clone();
    match request {
        Request::Import => {
            let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().add_filter("Bookmarks HTML", &["html","htm"]).blocking_pick_file()).await.map_err(|_| "Bookmark file picker unavailable")?;
            let Some(picked) = picked else { return Ok(None); };
            crate::require_workspace_window(&window)?;
            let path = picked.into_path().map_err(|_| "Invalid bookmark file")?;
            tauri::async_runtime::spawn_blocking(move || read(&path).and_then(|v|serde_json::to_value(v).map_err(|e|e.to_string())).map(Some)).await.map_err(|_| "Bookmark import worker stopped")?
        }
        Request::Export { expected_revision } | Request::ExportFolders { expected_revision, .. } => {
            let root = crate::app_paths::data_root()?.join("browser");
            let owner = window.label().to_owned();
            let source = root.clone();
            let label = owner.clone();
            let (html, folders, bookmarks) = tauri::async_runtime::spawn_blocking(move || {
                let mut library = crate::browser_private::store(&source, &label, |store|
                    store.bookmarks(&label, bookmarks::Request::List))?;
                if library.revision != expected_revision {
                    return Err("Bookmarks changed; reload before saving".to_owned());
                }
                if let Request::ExportFolders { folder_ids, .. } = request {
                    select_folders(&mut library, &folder_ids)?;
                }
                Ok((bookmark_html::export(&library), library.folders.len(), library.bookmarks.len()))
            }).await.map_err(|_| "Bookmark export worker stopped")??;
            let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_file_name("bookmarks.html").add_filter("Bookmarks HTML", &["html","htm"]).blocking_save_file()).await.map_err(|_| "Bookmark file picker unavailable")?;
            let Some(picked) = picked else { return Ok(None); };
            crate::require_workspace_window(&window)?;
            let path = picked.into_path().map_err(|_| "Invalid bookmark destination")?;
            tauri::async_runtime::spawn_blocking(move || {
                write(&path, html.as_bytes(), |temporary| {
                    crate::browser_private::store(&root, &owner, |store| {
                        store.with_bookmark_revision(&owner, expected_revision, || {
                            std::fs::rename(temporary, &path).map_err(|_| "Could not save bookmark file".to_owned())
                        })
                    })
                })?;
                Ok(Some(json!({
                    "name": path.file_name().and_then(|n|n.to_str()).unwrap_or("bookmarks.html"),
                    "bytes": html.len(), "folders": folders, "bookmarks": bookmarks
                })))
            }).await.map_err(|_| "Bookmark export worker stopped")?
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn write(path: &Path, bytes: &[u8]) -> Result<(), String> {
        super::write(path, bytes, |tmp| std::fs::rename(tmp, path).map_err(|err| err.to_string()))
    }

    #[test]
    fn exports_only_selected_trees_once_in_library_order() {
        let source = bookmark_html::parse(r#"<DL><DT><A HREF="https://root.test/">root</A>
            <DT><H3>outside</H3><DL><DT><H3>empty</H3><DL></DL></DL>
            <DT><H3>selected</H3><DL><DT><A HREF="https://a.test/">a</A>
            <DT><H3>child</H3><DL><DT><A HREF="https://b.test/">b</A></DL></DL></DL>"#).unwrap();
        let mut library = bookmarks::Library { revision: 1, folders: source.folders, bookmarks: source.bookmarks };
        assert!(select_folders(&mut library, &[]).is_err());
        assert!(select_folders(&mut library, &["unknown".into()]).is_err());
        let ids = [3, 2, 1].map(|i| library.folders[i].id.clone());
        select_folders(&mut library, &ids).unwrap();
        let html = bookmark_html::export(&library);
        assert!(!html.contains("root.test") && !html.contains("outside"));
        let parsed = bookmark_html::parse(&html).unwrap();
        assert_eq!(parsed.folders.iter().map(|f| f.title.as_str()).collect::<Vec<_>>(), ["empty","selected","child"]);
        assert_eq!(parsed.folders[2].parent_id.as_ref(), Some(&parsed.folders[1].id));
        assert_eq!(parsed.bookmarks.len(), 2);
    }

    #[test]
    fn rejects_stale_export_without_replacing_the_destination_or_leaving_a_temp_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.html");
        write(&path, b"original").unwrap();
        let mut store = crate::browser_store::Store::open(dir.path()).unwrap();
        let result = super::write(&path, b"stale", |tmp| {
            store.with_bookmark_revision("a", 1, || std::fs::rename(tmp, &path).map_err(|err| err.to_string()))
        });
        assert_eq!(result.unwrap_err(), "Bookmarks changed; reload before saving");
        assert_eq!(std::fs::read(&path).unwrap(), b"original");
        assert!(!std::fs::read_dir(dir.path()).unwrap().any(|entry| entry.unwrap().file_name().to_string_lossy().starts_with(".zicode-bookmarks-")));
    }
    #[test]
    fn saves_utf8_replaces_whole_file_and_rejects_unsafe_destinations() {
        let root = std::env::temp_dir().join(format!("bookmark-export-{}", uuid::Uuid::new_v4())); std::fs::create_dir(&root).unwrap();
        let path = root.join("书签.html");write(&path,b"old").unwrap();write(&path,"中文完整内容".as_bytes()).unwrap();assert_eq!(std::fs::read_to_string(&path).unwrap(),"中文完整内容");
        let folder = root.join("folder.html"); std::fs::create_dir(&folder).unwrap();assert!(write(&folder,b"no").is_err());assert!(write(&root.join("file.exe"),b"no").is_err());assert!(!root.join("file.exe").exists());
        assert_eq!(std::fs::read_dir(&root).unwrap().count(),2);
    }
}
