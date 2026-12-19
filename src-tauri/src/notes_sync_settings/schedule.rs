//! Per-connection consent for future periodic transfers, independent of credentials and history.
use super::{configuration_key, read, valid_id, Result, Storage};
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

use sha2::{Digest, Sha256};

fn file(scene: &str) -> String {
    format!("schedule-{:x}.json", Sha256::digest(scene.as_bytes()))
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    Off,
    Paused,
    Enabled,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Policy {
    pub generation: String,
    pub(crate) revision: String,
    scene: String,
    pub mode: Mode,
    pub interval_minutes: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Change {
    pub revision: String,
    pub expected_generation: Option<String>,
    pub mode: Mode,
    pub interval_minutes: u16,
    pub confirmed: bool,
}

fn valid_interval(minutes: u16) -> bool {
    matches!(minutes, 15 | 30 | 60 | 240)
}

fn read_policy(store: &Storage, revision: &str, scene: &str) -> Result<Option<Policy>> {
    let Some(bytes) = store.read(&file(scene))? else {
        return Ok(None);
    };
    let policy: Policy =
        serde_json::from_slice(&bytes).map_err(|_| "notes_sync_settings_invalid")?;
    if !valid_id(&policy.generation)
        || !valid_id(&policy.revision)
        || !valid_interval(policy.interval_minutes)
    {
        return Err("notes_sync_settings_invalid");
    }
    Ok((policy.revision == revision && policy.scene == scene).then_some(policy))
}

// Caller holds the configuration lease. Manual operations need no timer grant.
pub(super) fn check_grant(
    store: &Storage,
    revision: &str,
    grant: Option<(&str, &str)>,
) -> Result<()> {
    if let Some((scene, generation)) = grant {
        if !read_policy(store, revision, scene)?
            .is_some_and(|p| p.mode == Mode::Enabled && p.generation == generation)
        {
            return Err("notes_sync_settings_changed");
        }
    }
    Ok(())
}

pub(crate) fn status(
    root: &Path,
    profile: Option<&str>,
    workspace: &str,
    scene: &str,
) -> Result<Option<Policy>> {
    let Some(store) = Storage::open(root, &configuration_key(workspace, profile)?, false)? else {
        return Ok(None);
    };
    let _lock = store.lock()?;
    let Some(config) = read(&store, workspace)? else {
        return Ok(None);
    };
    read_policy(&store, &config.revision, scene)
}

pub(crate) fn change(
    root: &Path,
    profile: Option<&str>,
    workspace: &str,
    scene: &str,
    change: Change,
    eligible: bool,
) -> Result<Policy> {
    if scene.trim().is_empty()
        || scene.len() > 128
        || scene.chars().any(char::is_control)
        || !valid_interval(change.interval_minutes)
    {
        return Err("notes_sync_settings_invalid");
    }
    let store = Storage::open(root, &configuration_key(workspace, profile)?, false)?
        .ok_or("notes_sync_settings_changed")?;
    let _lock = store.lock()?;
    let config = read(&store, workspace)?.ok_or("notes_sync_settings_changed")?;
    if config.revision != change.revision {
        return Err("notes_sync_settings_changed");
    }
    let previous = read_policy(&store, &config.revision, scene)?;
    if previous.as_ref().map(|p| &p.generation) != change.expected_generation.as_ref() {
        return Err("notes_sync_settings_changed");
    }
    if change.mode != Mode::Enabled && previous.is_none() {
        return Err("notes_sync_settings_changed");
    }
    if change.mode == Mode::Enabled
        && (!change.confirmed
            || !eligible
            || config.key_ref.is_none()
            || config.password_ref.is_none())
    {
        return Err("notes_sync_schedule_confirmation_required");
    }
    let policy = Policy {
        generation: Uuid::new_v4().to_string(),
        revision: config.revision,
        scene: scene.to_owned(),
        mode: change.mode,
        interval_minutes: change.interval_minutes,
    };
    store.replace(
        &file(scene),
        &serde_json::to_vec(&policy).map_err(|_| "notes_sync_settings_invalid")?,
    )?;
    Ok(policy)
}
