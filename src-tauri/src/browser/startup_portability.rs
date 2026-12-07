//! Global startup preference portability, independent of browser profiles.
use super::{StartupMode, Store};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Backup {
    schema_version: u32,
    startup_mode: StartupMode,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pub current: StartupMode,
    pub replacement: StartupMode,
    #[serde(skip)]
    generation: i64,
}

impl Store {
    pub(crate) fn export_startup_backup(&self) -> Result<Value, String> {
        serde_json::to_value(Backup {
            schema_version: 1,
            startup_mode: self.startup_mode()?,
        })
        .map_err(|error| error.to_string())
    }

    pub(crate) fn preview_startup_backup(&self, text: &str) -> Result<Preview, String> {
        if text.len() > 4096 {
            return Err("Startup settings backup is too large".into());
        }
        let backup: Backup =
            serde_json::from_str(text).map_err(|_| "Invalid startup settings backup")?;
        if backup.schema_version != 1 {
            return Err("Unsupported startup settings backup version".into());
        }
        let (current, generation): (String, i64) = self.0.query_row(
            "SELECT p.startup,g.generation FROM browser_preferences p CROSS JOIN browser_startup_generation g WHERE p.id=1 AND g.id=1",
            [], |row| Ok((row.get(0)?, row.get(1)?)),
        ).map_err(|error| error.to_string())?;
        let current = match current.as_str() {
            "browser" => StartupMode::Browser,
            "workspace" => StartupMode::Workspace,
            _ => return Err("Invalid browser startup preference".into()),
        };
        Ok(Preview {
            current,
            replacement: backup.startup_mode,
            generation,
        })
    }

    pub(crate) fn apply_startup_backup(&self, preview: Preview) -> Result<bool, String> {
        let name = |mode| match mode {
            StartupMode::Browser => "browser",
            StartupMode::Workspace => "workspace",
        };
        let updated = self.0.execute(
            "UPDATE browser_preferences SET startup=?1 WHERE id=1 AND startup=?2 AND (SELECT generation FROM browser_startup_generation WHERE id=1)=?3",
            rusqlite::params![name(preview.replacement), name(preview.current), preview.generation],
        ).map_err(|error| error.to_string())?;
        if updated != 1 {
            return Err("Startup preference changed. Choose the backup again.".into());
        }
        Ok(preview.current != preview.replacement)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restores_only_reviewed_mode_and_rejects_invalid_or_stale_backups() {
        let store = Store::memory().unwrap();
        let backup = store.export_startup_backup().unwrap();
        assert_eq!(
            backup,
            serde_json::json!({"schemaVersion":1,"startupMode":"browser"})
        );
        for text in [
            r#"{"schemaVersion":2,"startupMode":"browser"}"#,
            r#"{"schemaVersion":1,"startupMode":"invalid"}"#,
            r#"{"schemaVersion":1,"startupMode":"browser","extra":true}"#,
        ] {
            assert!(store.preview_startup_backup(text).is_err());
        }
        let preview = store
            .preview_startup_backup(r#"{"schemaVersion":1,"startupMode":"workspace"}"#)
            .unwrap();
        assert!(store.apply_startup_backup(preview).unwrap());
        assert_eq!(store.startup_mode().unwrap(), StartupMode::Workspace);
        let stale = store.preview_startup_backup(&backup.to_string()).unwrap();
        store.set_startup(StartupMode::Browser).unwrap();
        store.set_startup(StartupMode::Workspace).unwrap();
        assert!(store.apply_startup_backup(stale).is_err());
        assert_eq!(store.startup_mode().unwrap(), StartupMode::Workspace);
    }

    #[test]
    fn concurrent_window_change_is_not_overwritten_and_restore_survives_reopen() {
        let root = tempfile::tempdir().unwrap();
        let first = Store::open(root.path()).unwrap();
        let second = Store::open(root.path()).unwrap();
        let preview = first
            .preview_startup_backup(r#"{"schemaVersion":1,"startupMode":"workspace"}"#)
            .unwrap();
        second.set_startup(StartupMode::Workspace).unwrap();
        second.set_startup(StartupMode::Browser).unwrap();
        assert!(first.apply_startup_backup(preview).is_err());
        assert_eq!(second.startup_mode().unwrap(), StartupMode::Browser);
        let review = first
            .preview_startup_backup(r#"{"schemaVersion":1,"startupMode":"workspace"}"#)
            .unwrap();
        assert!(first.apply_startup_backup(review).unwrap());
        drop(first);
        drop(second);
        assert_eq!(
            Store::open(root.path()).unwrap().startup_mode().unwrap(),
            StartupMode::Workspace
        );
    }
}
