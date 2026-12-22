mod astro;
mod attachments;
use attachments::{attachment_mime_from_extension, attachment_mime_from_name, validate_attachment_id};
mod change_log;
#[cfg(test)]
use change_log::compact_change_log;
use astro::{create_astro_vault, run_bun_step};
pub use astro::configure_bundled_bun;
mod backup_note_files;
mod backup_export;
#[cfg(test)]
mod body_whitespace_tests;
#[cfg(test)]
mod move_tests;
mod models;
pub use models::*;
mod move_journal;
mod notebook_trash_transaction;
mod notebooks;
mod move_update;
mod entries;
mod validation;
use validation::{
    normalize_newlines, normalize_tags, title_from_file_name, validate_content, validate_icon,
    validate_opaque_id, validate_source, validate_title,
};
mod index;
mod note_file;
use note_file::{
    frontmatter_line, optional_frontmatter_string, read_note_file, required_frontmatter_string,
    serialize_note, split_frontmatter, version_for,
};
mod import_content;
mod jex;
mod jex_import;
mod enex;
mod external_html;
mod markdown_import;
mod folder_import;
mod folder_links;
pub(crate) use folder_import::{prepare as prepare_folder_import, MAX_FOLDER_BYTES, MAX_FOLDER_FILES};
mod portable_import;
pub(crate) use portable_import::{
    prepare as prepare_external_import,
    supports_existing_notebook as external_import_supports_existing_notebook,
};
mod import_review;
mod import_references;
mod import_transaction;
mod knowledge;
mod references;
mod move_history;
mod relocation;
#[cfg(test)]
mod relocation_tests;
#[cfg(windows)]
mod chapter_page;
mod trash;
mod trash_guard;
mod trash_metadata;
mod workspace_storage;
mod sync;
pub(crate) use sync::{BaselineUpdate, Transfer, TransferBinding};
pub(crate) use sync::conflicts;

use base64::Engine;
use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const NOTES_PLUGIN_ID: &str = "com.zicode.notes";
const VAULT_SCHEMA_VERSION: u32 = 1;
const MAX_NOTE_BYTES: usize = 1024 * 1024;
const MAX_NOTES: usize = 2_000;
const MAX_NOTEBOOKS: usize = 200;
const MAX_TITLE_CHARS: usize = 200;
const MAX_ATTACHMENT_BYTES: usize = 5 * 1024 * 1024;
const MAX_EXPORT_ATTACHMENT_BYTES: usize = 50 * 1024 * 1024;
const MAX_CHANGE_LOG_BYTES: u64 = 10 * 1024 * 1024;
const RETAINED_CHANGE_RECORDS: usize = 10_000;

#[derive(Clone, Debug)]
pub struct NotesError {
    pub code: &'static str,
    pub message: String,
}

impl NotesError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

#[derive(Clone)]
pub struct NotesVault {
    root: PathBuf,
    storage_dir: Option<PathBuf>,
    storage_guard: Option<std::sync::Arc<import_transaction::StorageLock>>,
    workspace_id: Option<String>,
    workspace_roots:
        Option<std::sync::Arc<std::sync::RwLock<std::collections::HashMap<String, PathBuf>>>>,
    system_root: Option<PathBuf>,
}

impl NotesVault {
    fn change_log_path(&self) -> PathBuf {
        self.vaults_dir().join("changes.jsonl")
    }

    pub fn import_markdown(
        &self,
        notebook_id: &str,
        file_name: &str,
        markdown: &str,
    ) -> Result<NoteDocument, NotesError> {
        validate_content(markdown)?;
        let normalized = normalize_newlines(markdown);
        let (title, content, tags) = if normalized.starts_with("---\n") {
            match split_frontmatter(&normalized) {
                Ok((frontmatter, content)) => (
                    optional_frontmatter_string(frontmatter, "title")
                        .unwrap_or_else(|| title_from_file_name(file_name)),
                    content.to_string(),
                    frontmatter_line(frontmatter, "tags")
                        .and_then(|value| serde_json::from_str::<Vec<String>>(value).ok())
                        .unwrap_or_default(),
                ),
                Err(_) => (title_from_file_name(file_name), normalized, Vec::new()),
            }
        } else {
            (title_from_file_name(file_name), normalized, Vec::new())
        };
        self.create_note(notebook_id, &title, &content, tags, None, None)
    }

    pub fn publish_astro(&self, notebook_id: &str) -> Result<AstroPublishReport, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        self.read_notebook(&notebook_id)?;
        let note_count = self
            .list(Some(&notebook_id), None, None, false)?
            .notes
            .len();
        let root = self.vault_root(&notebook_id)?;
        let package_path = root.join("package.json");
        let config_path = root.join("astro.config.mjs");
        if !package_path.is_file() || !config_path.is_file() {
            return Err(NotesError::new(
                "invalid_vault",
                "The notebook does not contain a complete Astro project",
            ));
        }
        let package: Value = serde_json::from_str(
            &fs::read_to_string(&package_path)
                .map_err(|_| NotesError::new("storage_unavailable", "Cannot read package.json"))?,
        )
        .map_err(|_| NotesError::new("invalid_vault", "package.json is not valid JSON"))?;
        if package["scripts"]["build"].as_str() != Some("astro build") {
            return Err(NotesError::new(
                "unsafe_build",
                "The Astro build script was modified and cannot be executed",
            ));
        }
        let log_path = root.join(".zicode").join("publish.log");
        fs::write(&log_path, b"").map_err(|error| {
            NotesError::new(
                "storage_unavailable",
                format!("Cannot reset Astro publish log: {error}"),
            )
        })?;
        run_bun_step(&root, &["install", "--ignore-scripts"], &log_path, 300)?;
        run_bun_step(&root, &["run", "build"], &log_path, 300)?;
        let output = root.join("dist").join("index.html");
        if !output.is_file() {
            return Err(NotesError::new(
                "build_failed",
                "Astro finished without producing dist/index.html",
            ));
        }
        Ok(AstroPublishReport {
            notebook_id,
            note_count,
            output_directory: "dist".to_string(),
            built_at: now_iso(),
        })
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct VaultMetadata {
    schema_version: u32,
    id: String,
    title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    icon: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    parent_id: Option<String>,
    created_at: String,
    updated_at: String,
}

pub fn content_hash(content: &str) -> String {
    version_for(normalize_newlines(content).trim().as_bytes())
}

pub fn now_iso() -> String {
    Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true)
}

fn atomic_json_write(path: &Path, value: &impl Serialize) -> Result<(), NotesError> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|_| NotesError::new("serialization_failed", "Cannot encode Notes metadata"))?;
    atomic_write(path, &bytes)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), NotesError> {
    let parent = path
        .parent()
        .ok_or_else(|| NotesError::new("storage_unavailable", "Invalid Notes storage path"))?;
    fs::create_dir_all(parent)
        .map_err(|_| NotesError::new("storage_unavailable", "Cannot create Notes directory"))?;
    let suffix = Uuid::new_v4().simple().to_string();
    let temporary = parent.join(format!(".write-{suffix}.tmp"));
    let backup = parent.join(format!(".write-{suffix}.bak"));
    if fs::write(&temporary, bytes).is_err() {
        let _ = fs::remove_file(&temporary);
        return Err(NotesError::new("storage_unavailable", "Cannot write Notes data"));
    }
    let had_previous = path.is_file();
    if had_previous && fs::rename(path, &backup).is_err() {
        let _ = fs::remove_file(&temporary);
        return Err(NotesError::new("storage_unavailable", "Cannot prepare Notes update"));
    }
    if let Err(error) = fs::rename(&temporary, path) {
        if had_previous {
            let _ = fs::rename(&backup, path);
        }
        let _ = fs::remove_file(&temporary);
        return Err(NotesError::new(
            "storage_unavailable",
            format!("Cannot finish Notes update: {error}"),
        ));
    }
    if had_previous {
        let _ = fs::remove_file(backup);
    }
    Ok(())
}

#[cfg(test)]
mod tests;
