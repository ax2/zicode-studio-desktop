//! Settings portability never reads browser engine data or session metadata.
#![cfg_attr(not(any(windows, test)), allow(dead_code))]

use super::{profile_preferences::Overrides, validate_user_agent, SearchEngine, Store};
use rusqlite::{Transaction, TransactionBehavior};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

const LEGACY_BACKUP_VERSION: u32 = 1;
const BACKUP_VERSION: u32 = 2;
const MAX_BACKUP_BYTES: usize = 4 * 1024;

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub(crate) enum Request {
    Export {
        profile_id: String,
    },
    Preview {
        profile_id: String,
        backup: String,
    },
    Apply {
        profile_id: String,
        preview: Preview,
        confirmed: bool,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LegacySettings {
    // A missing key is invalid. An explicit null restores the default user agent.
    #[serde(deserialize_with = "required_option")]
    user_agent: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileSettings {
    #[serde(deserialize_with = "required_option")]
    user_agent: Option<String>,
    // Null inherits the target's legacy default. A concrete value overrides it.
    #[serde(deserialize_with = "required_option")]
    search_engine: Option<SearchEngine>,
    #[serde(deserialize_with = "required_option")]
    vertical_tabs: Option<bool>,
}

fn required_option<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
    input: D,
) -> Result<Option<T>, D::Error> {
    Option::<T>::deserialize(input)
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(untagged)]
enum Settings {
    Profile(ProfileSettings),
    Legacy(LegacySettings),
}

impl Settings {
    fn user_agent(&self) -> Option<&str> {
        match self {
            Self::Profile(value) => value.user_agent.as_deref(),
            Self::Legacy(value) => value.user_agent.as_deref(),
        }
    }

    fn version(&self) -> u32 {
        match self {
            Self::Profile(_) => BACKUP_VERSION,
            Self::Legacy(_) => LEGACY_BACKUP_VERSION,
        }
    }
}

#[derive(Deserialize, Serialize)]
enum Format {
    #[serde(rename = "zicode-browser-profile-settings")]
    BrowserProfileSettings,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Backup {
    format: Format,
    schema_version: u32,
    settings: Settings,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    schema_version: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Preview {
    profile_id: String,
    current: Settings,
    replacement: Settings,
}

fn decode(text: &str) -> Result<Settings, String> {
    if text.len() > MAX_BACKUP_BYTES {
        return Err("Browser profile settings backup is too large".into());
    }
    let header: Header =
        serde_json::from_str(text).map_err(|_| "Invalid browser profile settings backup")?;
    if !matches!(
        header.schema_version,
        LEGACY_BACKUP_VERSION | BACKUP_VERSION
    ) {
        return Err("Unsupported browser profile settings backup version".into());
    }
    let backup: Backup = serde_json::from_str(text)
        .map_err(|_| "Invalid or unsupported fields in the browser profile settings backup")?;
    if backup.settings.version() != backup.schema_version {
        return Err("Browser profile settings fields do not match the backup version".into());
    }
    validate_user_agent(backup.settings.user_agent())?;
    Ok(backup.settings)
}

impl Store {
    fn read_portable_settings(&self, profile_id: &str, version: u32) -> Result<Settings, String> {
        uuid::Uuid::parse_str(profile_id).map_err(|_| "Invalid browser profile identity")?;
        let exists = self
            .0
            .query_row(
                "SELECT EXISTS(
                SELECT 1 FROM browser_preferences WHERE id=1 AND profile=?1
                UNION ALL SELECT 1 FROM browser_named_profiles WHERE id=?1
            )",
                [profile_id],
                |row| row.get::<_, bool>(0),
            )
            .map_err(|error| error.to_string())?;
        if !exists {
            return Err("Browser profile is unavailable".into());
        }
        let user_agent = self.user_agent(profile_id)?;
        if version == LEGACY_BACKUP_VERSION {
            return Ok(Settings::Legacy(LegacySettings { user_agent }));
        }
        let Overrides {
            search_engine,
            vertical_tabs,
        } = self.profile_overrides(profile_id)?;
        Ok(Settings::Profile(ProfileSettings {
            user_agent,
            search_engine,
            vertical_tabs,
        }))
    }

    fn portable_snapshot(&self, profile_id: &str, version: u32) -> Result<Settings, String> {
        let tx = self
            .0
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        let settings = self.read_portable_settings(profile_id, version)?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(settings)
    }

    fn apply_portable_settings(
        &self,
        profile_id: &str,
        preview: Preview,
        confirmed: bool,
    ) -> Result<bool, String> {
        if !confirmed {
            return Err("Confirm the browser profile settings preview before restoring".into());
        }
        if profile_id != preview.profile_id {
            return Err("Browser profile changed; review the backup again".into());
        }
        let version = preview.replacement.version();
        if preview.current.version() != version {
            return Err(
                "Browser profile settings preview is invalid; review the backup again".into(),
            );
        }
        validate_user_agent(preview.replacement.user_agent())?;
        let tx = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let current = self.read_portable_settings(profile_id, version)?;
        if current == preview.replacement {
            tx.commit().map_err(|error| error.to_string())?;
            return Ok(false);
        }
        if current != preview.current {
            return Err("Browser profile settings changed; review the backup again".into());
        }
        if current.user_agent() != preview.replacement.user_agent() {
            self.set_user_agent(profile_id, preview.replacement.user_agent())?;
        }
        if let Settings::Profile(ProfileSettings {
            search_engine,
            vertical_tabs,
            ..
        }) = preview.replacement
        {
            self.set_profile_overrides(
                profile_id,
                &Overrides {
                    search_engine,
                    vertical_tabs,
                },
            )?;
        }
        tx.commit().map_err(|error| error.to_string())?;
        Ok(true)
    }

    pub(crate) fn portable_settings(&self, request: Request) -> Result<Value, String> {
        match request {
            Request::Export { profile_id } => serde_json::to_value(Backup {
                format: Format::BrowserProfileSettings,
                schema_version: BACKUP_VERSION,
                settings: self.portable_snapshot(&profile_id, BACKUP_VERSION)?,
            })
            .map_err(|error| error.to_string()),
            Request::Preview { profile_id, backup } => {
                let replacement = decode(&backup)?;
                serde_json::to_value(Preview {
                    current: self.portable_snapshot(&profile_id, replacement.version())?,
                    replacement,
                    profile_id,
                })
                .map_err(|error| error.to_string())
            }
            Request::Apply {
                profile_id,
                preview,
                confirmed,
            } => {
                let changed = self.apply_portable_settings(&profile_id, preview, confirmed)?;
                Ok(json!({ "profileId": profile_id, "changed": changed }))
            }
        }
    }
}

#[cfg(test)]
#[path = "profile_settings_tests.rs"]
mod tests;
