//! Active and retained signed package metadata, shared with execution-time integrity checks.
use super::{manifest::valid_semver, PluginRegistry};
use crate::plugin_package::publisher_is_trusted;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SignedInstallMetadata {
    pub(super) plugin_id: String,
    pub(super) version: String,
    pub(super) publisher_key_id: String,
    pub(super) publisher_public_key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(super) integrity: Option<Value>,
}

pub(super) fn active_path(root: &Path, plugin_id: &str) -> PathBuf {
    root.join("signed-metadata")
        .join(format!("{plugin_id}.json"))
}

pub(super) fn read_active(root: &Path, plugin_id: &str) -> Result<SignedInstallMetadata, String> {
    let bytes = read_metadata_file(&active_path(root, plugin_id))
        .map_err(|error| format!("Cannot read signed plugin metadata: {error}"))?;
    serde_json::from_slice(&bytes)
        .map_err(|error| format!("Signed plugin metadata is invalid: {error}"))
}

fn read_metadata_file(path: &Path) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("Cannot inspect signed metadata: {error}"))?;
    #[cfg(windows)]
    let linked = {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let linked = metadata.file_type().is_symlink();
    const MAX_METADATA_BYTES: u64 = 2 * 1024 * 1024;
    if linked || !metadata.is_file() || metadata.len() > MAX_METADATA_BYTES {
        return Err("Signed metadata must be a regular file no larger than 2 MiB".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .map_err(|error| format!("Cannot open signed metadata: {error}"))?
        .take(MAX_METADATA_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Cannot read signed metadata: {error}"))?;
    if bytes.len() as u64 > MAX_METADATA_BYTES {
        return Err("Signed metadata exceeds 2 MiB".into());
    }
    Ok(bytes)
}

impl PluginRegistry {
    pub(super) fn signed_retained_versions(&self, plugin_id: &str) -> Vec<String> {
        let root = self.root.join("signed-versions").join(plugin_id);
        let Ok(entries) = fs::read_dir(root) else {
            return Vec::new();
        };
        let mut versions: Vec<String> = entries
            .flatten()
            .filter(|entry| entry.path().is_dir())
            .filter_map(|entry| entry.file_name().to_str().map(str::to_string))
            .filter(|version| valid_semver(version))
            .filter(|version| {
                self.read_signed_version_metadata(plugin_id, version)
                    .is_ok_and(|metadata| {
                        metadata.version == *version
                            && publisher_is_trusted(
                                &self.root,
                                &metadata.publisher_key_id,
                                &metadata.publisher_public_key,
                            )
                    })
            })
            .collect();
        versions.sort();
        versions.reverse();
        versions
    }

    pub(super) fn signed_version_metadata_path(&self, plugin_id: &str, version: &str) -> PathBuf {
        self.root
            .join("signed-version-metadata")
            .join(plugin_id)
            .join(format!("{version}.json"))
    }

    pub(super) fn read_signed_version_metadata(
        &self,
        plugin_id: &str,
        version: &str,
    ) -> Result<SignedInstallMetadata, String> {
        let bytes = read_metadata_file(&self.signed_version_metadata_path(plugin_id, version))
            .map_err(|error| format!("Cannot read signed rollback metadata: {error}"))?;
        serde_json::from_slice(&bytes)
            .map_err(|error| format!("Signed rollback metadata is invalid: {error}"))
    }

    pub(super) fn write_signed_version_metadata(
        &self,
        metadata: &SignedInstallMetadata,
    ) -> Result<(), String> {
        let path = self.signed_version_metadata_path(&metadata.plugin_id, &metadata.version);
        let parent = path
            .parent()
            .ok_or_else(|| "Signed rollback metadata path is invalid".to_string())?;
        fs::create_dir_all(parent).map_err(|error| {
            format!("Cannot create signed rollback metadata directory: {error}")
        })?;
        let bytes = serde_json::to_vec_pretty(metadata)
            .map_err(|error| format!("Cannot serialize signed rollback metadata: {error}"))?;
        let temporary = parent.join(format!(".rollback-{}.tmp", uuid::Uuid::new_v4().simple()));
        fs::write(&temporary, bytes)
            .map_err(|error| format!("Cannot write signed rollback metadata: {error}"))?;
        fs::rename(&temporary, path).map_err(|error| {
            let _ = fs::remove_file(&temporary);
            format!("Cannot commit signed rollback metadata: {error}")
        })
    }

    pub(super) fn write_signed_metadata(
        &self,
        metadata: &SignedInstallMetadata,
    ) -> Result<(), String> {
        let path = active_path(&self.root, &metadata.plugin_id);
        let parent = path
            .parent()
            .ok_or_else(|| "Signed plugin metadata path is invalid".to_string())?;
        fs::create_dir_all(parent)
            .map_err(|error| format!("Cannot create signed plugin metadata directory: {error}"))?;
        let temporary = parent.join(format!(
            ".{}-{}.tmp",
            metadata.plugin_id,
            uuid::Uuid::new_v4().simple()
        ));
        let bytes = serde_json::to_vec_pretty(metadata)
            .map_err(|error| format!("Cannot serialize signed plugin metadata: {error}"))?;
        fs::write(&temporary, bytes)
            .map_err(|error| format!("Cannot write signed plugin metadata: {error}"))?;
        fs::rename(&temporary, &path).map_err(|error| {
            let _ = fs::remove_file(&temporary);
            format!("Cannot commit signed plugin metadata: {error}")
        })
    }

    pub(super) fn restore_signed_metadata(
        &self,
        plugin_id: &str,
        metadata: Option<&SignedInstallMetadata>,
    ) {
        if let Some(metadata) = metadata {
            let _ = self.write_signed_metadata(metadata);
        } else {
            let path = active_path(&self.root, plugin_id);
            if path.is_file() {
                let _ = fs::remove_file(path);
            }
        }
    }
}
