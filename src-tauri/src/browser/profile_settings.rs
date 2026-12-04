//! Settings portability never reads browser engine data or session metadata.
#![cfg_attr(not(any(windows, test)), allow(dead_code))]

use super::{validate_user_agent, Store};
use rusqlite::{Transaction, TransactionBehavior};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

const BACKUP_VERSION: u32 = 1;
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
struct Settings {
    // A missing key is invalid. An explicit null restores the default user agent.
    #[serde(deserialize_with = "required_user_agent")]
    user_agent: Option<String>,
}

fn required_user_agent<'de, D: Deserializer<'de>>(input: D) -> Result<Option<String>, D::Error> {
    Option::deserialize(input)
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
    if header.schema_version != BACKUP_VERSION {
        return Err("Unsupported browser profile settings backup version".into());
    }
    let backup: Backup = serde_json::from_str(text)
        .map_err(|_| "Invalid or unsupported fields in the browser profile settings backup")?;
    validate_user_agent(backup.settings.user_agent.as_deref())?;
    Ok(backup.settings)
}

impl Store {
    fn read_portable_settings(&self, profile_id: &str) -> Result<Settings, String> {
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
        Ok(Settings {
            user_agent: self.user_agent(profile_id)?,
        })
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
        validate_user_agent(preview.replacement.user_agent.as_deref())?;
        let tx = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let current = self.read_portable_settings(profile_id)?;
        if current == preview.replacement {
            tx.commit().map_err(|error| error.to_string())?;
            return Ok(false);
        }
        if current != preview.current {
            return Err("Browser profile settings changed; review the backup again".into());
        }
        self.set_user_agent(profile_id, preview.replacement.user_agent.as_deref())?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(true)
    }

    pub(crate) fn portable_settings(&self, request: Request) -> Result<Value, String> {
        match request {
            Request::Export { profile_id } => serde_json::to_value(Backup {
                format: Format::BrowserProfileSettings,
                schema_version: BACKUP_VERSION,
                settings: self.read_portable_settings(&profile_id)?,
            })
            .map_err(|error| error.to_string()),
            Request::Preview { profile_id, backup } => serde_json::to_value(Preview {
                current: self.read_portable_settings(&profile_id)?,
                replacement: decode(&backup)?,
                profile_id,
            })
            .map_err(|error| error.to_string()),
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
