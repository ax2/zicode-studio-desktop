//! Settings portability never reads browser engine data or session metadata.
#![cfg_attr(not(any(windows, test)), allow(dead_code))]

#[cfg(windows)]
use super::profile_sync::{Field, STALE};
use super::{profile_preferences::Overrides, validate_user_agent, SearchEngine, Store};
use rusqlite::{Transaction, TransactionBehavior};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

const LEGACY_BACKUP_VERSION: u32 = 1;
const BACKUP_VERSION: u32 = 2;
pub(crate) const MAX_BACKUP_BYTES: usize = 4 * 1024;

#[cfg(test)]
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
    pub profile_id: String,
    current: Settings,
    replacement: Settings,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    inherited: Option<Inherited>,
}

#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Inherited {
    search_engine: SearchEngine,
    vertical_tabs: bool,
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
    pub(crate) fn portable_profile_list(&self, owner: &str) -> Result<Value, String> {
        let default_profile = self.default_profile()?;
        let current_profile = self.profile_for_window(owner)?.map(|profile| profile.id);
        Ok(serde_json::json!({
            "defaultProfileId": default_profile,
            "currentProfileId": current_profile.as_deref().unwrap_or(&default_profile),
            "profiles": self.profiles()?,
        }))
    }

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

    fn inherited_portable_settings(&self) -> Result<Inherited, String> {
        let (search_engine, vertical_tabs) = self.effective_profile_preferences(None)?;
        Ok(Inherited {
            search_engine,
            vertical_tabs,
        })
    }

    pub(crate) fn apply_portable_settings(
        &self,
        profile_id: &str,
        preview: Preview,
        confirmed: bool,
    ) -> Result<bool, String> {
        if !confirmed {
            return Err("Confirm the browser profile settings preview before restoring".into());
        }
        let tx = Transaction::new_unchecked(&self.0, TransactionBehavior::Immediate)
            .map_err(|error| error.to_string())?;
        let changed = self.apply_portable_settings_in_transaction(profile_id, preview)?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(changed)
    }

    pub(super) fn apply_portable_settings_in_transaction(
        &self,
        profile_id: &str,
        preview: Preview,
    ) -> Result<bool, String> {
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
        if version == BACKUP_VERSION
            && preview.inherited.as_ref() != Some(&self.inherited_portable_settings()?)
        {
            return Err("Browser profile settings changed; review the backup again".into());
        }
        let current = self.read_portable_settings(profile_id, version)?;
        if current == preview.replacement {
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
        Ok(true)
    }

    #[cfg(windows)]
    pub(super) fn sync_portable_values(&self, profile_id: &str) -> Result<Value, String> {
        serde_json::to_value(self.read_portable_settings(profile_id, BACKUP_VERSION)?)
            .map_err(|error| error.to_string())
    }

    #[cfg(windows)]
    pub(super) fn preview_sync_patch(
        &self,
        profile_id: &str,
        changes: impl IntoIterator<Item = (&'static str, Value)>,
    ) -> Result<Preview, String> {
        let current = self.read_portable_settings(profile_id, BACKUP_VERSION)?;
        let mut replacement = serde_json::to_value(&current).map_err(|error| error.to_string())?;
        for (field, value) in changes {
            *replacement.get_mut(field).ok_or("Invalid browser sync field")? = value;
        }
        let replacement: ProfileSettings = serde_json::from_value(replacement)
            .map_err(|_| "Invalid browser sync field value")?;
        validate_user_agent(replacement.user_agent.as_deref())?;
        Ok(Preview {
            profile_id: profile_id.into(),
            current,
            replacement: Settings::Profile(replacement),
            inherited: Some(self.inherited_portable_settings()?),
        })
    }

    #[cfg(windows)]
    pub(super) fn apply_sync_patch_in_transaction(
        &self,
        profile_id: &str,
        preview: Preview,
        fields: &[Field],
    ) -> Result<bool, String> {
        let current = self.read_portable_settings(profile_id, BACKUP_VERSION)?;
        let reviewed = serde_json::to_value(&preview.current).map_err(|_| STALE)?;
        let incoming = serde_json::to_value(&preview.replacement).map_err(|_| STALE)?;
        let mut merged = serde_json::to_value(&current).map_err(|_| STALE)?;
        let inherited = self.inherited_portable_settings()?;
        let reviewed_inherited = preview.inherited.ok_or(STALE)?;

        for field in fields {
            let name = field.key();
            let inherited_changed = match field {
                Field::UserAgent => false,
                Field::SearchEngine => inherited.search_engine != reviewed_inherited.search_engine,
                Field::VerticalTabs => inherited.vertical_tabs != reviewed_inherited.vertical_tabs,
            };
            if (merged[name] != reviewed[name] && merged[name] != incoming[name])
                || (inherited_changed && (reviewed[name].is_null() || incoming[name].is_null()))
            {
                return Err(STALE.into());
            }
            merged[name] = incoming[name].clone();
        }

        // Preserve unselected edits in the current settings and keep the normal
        // backup validator and transactional writes as the only apply path.
        let replacement = serde_json::from_value(merged).map_err(|_| STALE)?;
        self.apply_portable_settings_in_transaction(
            profile_id,
            Preview {
                profile_id: preview.profile_id,
                current,
                replacement: Settings::Profile(replacement),
                inherited: Some(inherited),
            },
        )
    }

    pub(crate) fn export_portable_settings(&self, profile_id: &str) -> Result<Value, String> {
        serde_json::to_value(Backup {
            format: Format::BrowserProfileSettings,
            schema_version: BACKUP_VERSION,
            settings: self.portable_snapshot(profile_id, BACKUP_VERSION)?,
        })
        .map_err(|error| error.to_string())
    }

    pub(crate) fn preview_portable_settings(
        &self,
        profile_id: String,
        backup: &str,
    ) -> Result<Preview, String> {
        let replacement = decode(backup)?;
        let version = replacement.version();
        let tx = self
            .0
            .unchecked_transaction()
            .map_err(|error| error.to_string())?;
        let current = self.read_portable_settings(&profile_id, version)?;
        let inherited = (version == BACKUP_VERSION)
            .then(|| self.inherited_portable_settings())
            .transpose()?;
        tx.commit().map_err(|error| error.to_string())?;
        Ok(Preview {
            profile_id,
            current,
            replacement,
            inherited,
        })
    }

    #[cfg(test)]
    pub(crate) fn portable_settings(&self, request: Request) -> Result<Value, String> {
        match request {
            Request::Export { profile_id } => self.export_portable_settings(&profile_id),
            Request::Preview { profile_id, backup } => {
                serde_json::to_value(self.preview_portable_settings(profile_id, &backup)?)
                    .map_err(|error| error.to_string())
            }
            Request::Apply {
                profile_id,
                preview,
                confirmed,
            } => {
                let changed = self.apply_portable_settings(&profile_id, preview, confirmed)?;
                Ok(serde_json::json!({ "profileId": profile_id, "changed": changed }))
            }
        }
    }
}

#[cfg(test)]
#[path = "profile_settings_tests.rs"]
mod tests;
