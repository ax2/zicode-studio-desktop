//! The native picker is the sole source of paths. Only reviewed settings leave this module.
use crate::browser_store::{
    profile_settings::{Preview, MAX_BACKUP_BYTES},
    Store,
};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs,
    io::{Read, Write},
    path::Path,
    time::{Duration, Instant},
};
use uuid::Uuid;

const PREVIEW_LIFETIME: Duration = Duration::from_secs(300);
pub(super) const DEFAULT_FILENAME: &str = "browser-profile-settings.json";

#[derive(Default)]
pub(super) struct Reviews(HashMap<String, Review>);

struct Review {
    id: Uuid,
    preview: Preview,
    created: Instant,
}

impl Reviews {
    pub(super) fn insert(&mut self, owner: String, preview: Preview) -> Result<Value, String> {
        self.0
            .retain(|_, review| review.created.elapsed() < PREVIEW_LIFETIME);
        let id = Uuid::new_v4();
        let response = serde_json::to_value(&preview).map_err(|error| error.to_string())?;
        self.0.insert(
            owner,
            Review {
                id,
                preview,
                created: Instant::now(),
            },
        );
        Ok(json!({"reviewId": id.to_string(), "preview": response}))
    }

    pub(super) fn take(
        &mut self,
        owner: &str,
        profile: &str,
        id: &str,
        confirmed: bool,
    ) -> Result<Preview, String> {
        if !confirmed {
            return Err("Confirm the browser profile settings preview before restoring".into());
        }
        let token = Uuid::parse_str(id).ok();
        if self.0.get(owner).is_some_and(|review| {
            Some(review.id) == token
                && review.preview.profile_id == profile
                && review.created.elapsed() < PREVIEW_LIFETIME
        }) {
            return self
                .0
                .remove(owner)
                .map(|review| review.preview)
                .ok_or_else(|| "Choose the backup file again to review it".into());
        }
        Err("Choose the backup file again to review it".into())
    }

    pub(super) fn cancel(&mut self, owner: &str, id: &str) {
        if self
            .0
            .get(owner)
            .is_some_and(|review| Uuid::parse_str(id).ok() == Some(review.id))
        {
            self.0.remove(owner);
        }
    }
}

fn json_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("json"))
}

pub(super) fn preview_file(store: &Store, profile: String, path: &Path) -> Result<Preview, String> {
    store.preview_portable_settings(profile, &read_file(path)?)
}

pub(super) fn read_file(path: &Path) -> Result<String, String> {
    read_file_limited(path, MAX_BACKUP_BYTES)
}

pub(super) fn read_file_limited(path: &Path, max_bytes: usize) -> Result<String, String> {
    if !json_path(path) {
        return Err("Choose a browser profile settings JSON file".into());
    }
    let file = fs::File::open(path).map_err(|_| "Could not read browser profile settings file")?;
    let metadata = file
        .metadata()
        .map_err(|_| "Could not read browser profile settings file")?;
    if !metadata.is_file() {
        return Err("Choose a browser profile settings JSON file".into());
    }
    if metadata.len() > max_bytes as u64 {
        return Err("Browser profile settings backup is too large".into());
    }
    let mut bytes = Vec::new();
    file.take(max_bytes as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read browser profile settings file")?;
    if bytes.len() > max_bytes {
        return Err("Browser profile settings backup is too large".into());
    }
    String::from_utf8(bytes).map_err(|_| "Choose a UTF-8 browser profile settings JSON file".into())
}

pub(super) fn write_file(path: &Path, backup: &Value) -> Result<Value, String> {
    if !json_path(path) {
        return Err("Choose a JSON filename".into());
    }
    match fs::symlink_metadata(path) {
        Ok(metadata) if unsafe_destination(&metadata) => {
            return Err("Choose a regular JSON file".into())
        }
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            return Err("Could not save browser profile settings file".into())
        }
        _ => {}
    }
    let parent = path
        .parent()
        .ok_or("Invalid browser profile settings destination")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|_| "Could not save browser profile settings file")?;
    serde_json::to_writer_pretty(temporary.as_file_mut(), backup)
        .map_err(|_| "Could not save browser profile settings file")?;
    temporary
        .write_all(b"\n")
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|_| "Could not save browser profile settings file")?;
    temporary
        .persist(path)
        .map_err(|_| "Could not save browser profile settings file")?;
    Ok(
        json!({ "name": path.file_name().and_then(|name| name.to_str()).unwrap_or(DEFAULT_FILENAME) }),
    )
}

fn unsafe_destination(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    !metadata.is_file() || metadata.is_symlink()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser_store::{SearchEngine, StartupMode};

    #[test]
    fn picked_backup_keeps_target_confirmation_and_reopening_separate() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let profile_a = store.state("window-a").unwrap().profile_id;
        let profile_b = store.add_profile("测试配置 B").unwrap();
        store.bind_profile("window-b", &profile_b).unwrap();
        store.set_startup(StartupMode::Workspace).unwrap();
        store.set_search_engine(SearchEngine::Baidu).unwrap();
        store.set_vertical_tabs(true).unwrap();
        store
            .set_window_search_engine("window-a", SearchEngine::Google)
            .unwrap();
        store.set_window_vertical_tabs("window-a", false).unwrap();
        store.set_user_agent(&profile_a, Some("Fixture/A")).unwrap();
        assert_eq!(
            store.portable_profile_list("window-b").unwrap()["currentProfileId"],
            profile_b
        );
        let selected_path = root.path().join("配置备份.json");
        let backup = store.export_portable_settings(&profile_a).unwrap();
        fs::write(&selected_path, "existing file").unwrap();
        assert_eq!(
            write_file(&selected_path, &backup).unwrap(),
            json!({"name": "配置备份.json"})
        );
        let saved_bytes = fs::read(&selected_path).unwrap();
        let mut reviews = Reviews::default();
        let preview = preview_file(&store, profile_b.clone(), &selected_path).unwrap();
        let first = reviews.insert("window-a".into(), preview).unwrap();
        assert_eq!(
            first["preview"]["inherited"],
            json!({"searchEngine": "baidu", "verticalTabs": true})
        );
        assert_eq!(first["preview"]["current"]["searchEngine"], Value::Null);
        assert_eq!(first["preview"]["replacement"]["verticalTabs"], false);
        let id = first["reviewId"].as_str().unwrap();
        assert!(reviews.take("window-b", &profile_b, id, true).is_err());
        assert!(reviews.take("window-a", &profile_a, id, true).is_err());
        assert!(reviews.take("window-a", &profile_b, id, false).is_err());
        reviews.cancel("window-b", id);
        assert_eq!(
            store.state("window-b").unwrap().search_engine,
            SearchEngine::Baidu
        );
        reviews.cancel("window-a", id);
        assert!(reviews.take("window-a", &profile_b, id, true).is_err());

        let second = reviews
            .insert(
                "window-a".into(),
                preview_file(&store, profile_b.clone(), &selected_path).unwrap(),
            )
            .unwrap();
        let id = second["reviewId"].as_str().unwrap();
        let approved = reviews.take("window-a", &profile_b, id, true).unwrap();
        assert!(store
            .apply_portable_settings(&profile_b, approved, true)
            .unwrap());
        assert!(reviews.take("window-a", &profile_b, id, true).is_err());
        let repeated = preview_file(&store, profile_b.clone(), &selected_path).unwrap();
        assert!(!store
            .apply_portable_settings(&profile_b, repeated, true)
            .unwrap());
        drop(store);

        let store = Store::open(root.path()).unwrap();
        assert_eq!(store.export_portable_settings(&profile_b).unwrap(), backup);
        assert_eq!(store.export_portable_settings(&profile_a).unwrap(), backup);
        assert_eq!(store.startup_mode().unwrap(), StartupMode::Workspace);
        assert_eq!(fs::read(&selected_path).unwrap(), saved_bytes);
    }

    #[test]
    fn failed_file_and_expired_review_do_not_authorize_restore() {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let profile = store.state("window").unwrap().profile_id;
        let original = store.export_portable_settings(&profile).unwrap();
        let path = root.path().join("backup.json");
        for fixture in [
            vec![0xff],
            vec![b' '; MAX_BACKUP_BYTES + 1],
            b"{broken".to_vec(),
        ] {
            fs::write(&path, fixture).unwrap();
            assert!(preview_file(&store, profile.clone(), &path).is_err());
        }
        assert!(write_file(&root.path().join("backup.exe"), &original).is_err());
        fs::create_dir(root.path().join("folder.json")).unwrap();
        assert!(write_file(&root.path().join("folder.json"), &original).is_err());
        write_file(&path, &original).unwrap();
        let preview = preview_file(&store, profile.clone(), &path).unwrap();
        let mut reviews = Reviews::default();
        let response = reviews.insert("window".into(), preview).unwrap();
        reviews.0.get_mut("window").unwrap().created -= PREVIEW_LIFETIME;
        assert!(reviews
            .take(
                "window",
                &profile,
                response["reviewId"].as_str().unwrap(),
                true
            )
            .is_err());
        assert_eq!(store.export_portable_settings(&profile).unwrap(), original);
    }
}
