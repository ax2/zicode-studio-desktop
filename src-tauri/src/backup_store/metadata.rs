use serde::{Deserialize, Serialize};

pub(super) const CURRENT_BACKUP_FORMAT: u8 = 2;
pub(super) const BACKUP_APPS: &[&str] = &[
    "sessions",
    "notes",
    "artifacts",
    "tasks",
    "automation",
    "finance",
    "idphoto",
    "imagetools",
    "clipboard",
    "habits",
    "watch",
];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBackup {
    #[serde(default = "legacy_backup_format")]
    pub format_version: u8,
    pub id: String,
    pub workspace_id: String,
    pub workspace_root: String,
    pub created_at: String,
    pub size_bytes: u64,
    pub apps: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub content_sha256: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub damaged: bool,
}

fn legacy_backup_format() -> u8 {
    1
}

fn is_false(value: &bool) -> bool {
    !value
}

pub(super) fn has_valid_backup_structure(backup: &WorkspaceBackup) -> bool {
    if chrono::DateTime::parse_from_rfc3339(&backup.created_at).is_err()
        || backup.apps.is_empty()
        || backup.apps.len() > BACKUP_APPS.len()
    {
        return false;
    }
    backup.apps.iter().enumerate().all(|(index, app)| {
        BACKUP_APPS.contains(&app.as_str()) && !backup.apps[..index].contains(app)
    })
}

pub(super) fn has_restorable_metadata(backup: &WorkspaceBackup) -> bool {
    !backup.damaged
        && has_valid_backup_structure(backup)
        && matches!(backup.format_version, 1 | CURRENT_BACKUP_FORMAT)
        && (backup.format_version != CURRENT_BACKUP_FORMAT || backup.content_sha256.is_some())
        && backup.content_sha256.as_ref().is_none_or(|checksum| {
            checksum.len() == 64 && checksum.bytes().all(|byte| byte.is_ascii_hexdigit())
        })
}

pub(super) fn not_future_dated(backup: &WorkspaceBackup, now_secs: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(&backup.created_at)
        .is_ok_and(|created| created.timestamp() <= now_secs)
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RestoreReport {
    pub backup_id: String,
    pub pre_restore_backup_id: String,
    pub apps: Vec<String>,
    pub size_bytes: u64,
}
