//! Search the live vault and rebuild its diagnostic index on demand.
mod bounds;
#[cfg(test)]
mod link_target_tests;
mod link_targets;
#[cfg(test)]
mod tests;

use super::{
    atomic_json_write, json, now_iso, read_note_file, validate_opaque_id, NoteSummary, NotesError,
    NotesSnapshot, NotesVault, TaggedNote, VaultInvalidFile, VaultRebuildReport, MAX_NOTES,
    VAULT_SCHEMA_VERSION,
};
use bounds::{scan_complete, CompleteIndex};
use link_targets::{LinkTarget, NotesListing, MAX_LINK_TARGETS};
use std::{collections::BTreeSet, fs};

struct NoteScan {
    notes: Vec<NoteSummary>,
    invalid_markdown: bool,
    complete: bool,
}

fn snippet_for(content: &str, needle: &str) -> Option<String> {
    let needle = needle.trim();
    if needle.is_empty() {
        return None;
    }
    let needle = needle.to_lowercase();
    let lower = content.to_lowercase();
    let index = lower.find(&needle)?;
    // Lowercasing can change byte lengths and even expand one character (İ → i + dot).
    // Map the first and last matched bytes back to whole original characters.
    let (first, last) = if content.is_ascii() {
        (index, index + needle.len())
    } else {
        let mut offset = 0;
        let mut first = None;
        let mut last = None;
        for (pos, ch) in content.char_indices() {
            offset += ch.to_lowercase().map(char::len_utf8).sum::<usize>();
            if offset > index {
                first.get_or_insert(pos);
            }
            if offset >= index + needle.len() {
                last = Some(pos + ch.len_utf8());
                break;
            }
        }
        (first?, last?)
    };
    let start = content[..first]
        .char_indices()
        .rev()
        .nth(39)
        .map_or(0, |(pos, _)| pos);
    let end = content[last..]
        .char_indices()
        .nth(80)
        .map_or(content.len(), |(pos, _)| last + pos);
    let mut snippet = content[start..end].trim().to_string();
    if start > 0 {
        snippet.insert(0, '…');
    }
    if end < content.len() {
        snippet.push('…');
    }
    Some(snippet)
}

impl NotesVault {
    pub fn list(
        &self,
        notebook_id: Option<&str>,
        query: Option<&str>,
        tag: Option<&str>,
        source_only: bool,
    ) -> Result<NotesSnapshot, NotesError> {
        self.list_with_tag_index(notebook_id, query, tag, source_only, false)
            .map(|listing| listing.snapshot)
    }

    pub(crate) fn list_with_tag_index(
        &self,
        notebook_id: Option<&str>,
        query: Option<&str>,
        tag: Option<&str>,
        source_only: bool,
        include_tag_index: bool,
    ) -> Result<NotesListing, NotesError> {
        let mut tagged_notes = include_tag_index.then(Vec::new);
        let selected = notebook_id.map(validate_opaque_id).transpose()?;
        let (mut notebooks, complete) = self.notebook_descriptors(include_tag_index)?;
        let mut targets = CompleteIndex::new(include_tag_index && complete, MAX_LINK_TARGETS);
        let query = query
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_lowercase);
        let requested_tag = tag
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_lowercase);
        let mut notes = Vec::new();
        let mut tags = BTreeSet::new();
        let mut repair_notebook_ids = Vec::new();
        for notebook in &mut notebooks {
            let scan = self.scan_notes(&notebook.id)?;
            notebook.note_count = scan.notes.len();
            if !scan.complete {
                targets.invalidate();
            }
            let notebook_matches = selected.as_ref().is_none_or(|id| id == &notebook.id);
            if !notebook_matches && !include_tag_index {
                continue;
            }
            if notebook_matches {
                let root = self.vault_root(&notebook.id)?;
                if scan.invalid_markdown
                    || !readable_index(&root)
                    || orphan_attachment_directories(&root, &scan.notes)
                        .is_ok_and(|dirs| !dirs.is_empty())
                {
                    repair_notebook_ids.push(notebook.id.clone());
                }
            }
            let mut page_open = notebook_matches && notes.len() < MAX_NOTES;
            for (index, mut note) in scan.notes.into_iter().enumerate() {
                if let Some(tagged) = &mut tagged_notes {
                    targets.push(|| LinkTarget::from_summary(&note));
                    if index < MAX_NOTES && !note.tags.is_empty() {
                        tagged.push(TaggedNote {
                            id: note.id.clone(),
                            notebook_id: notebook.id.clone(),
                            title: note.title.clone(),
                            tags: note.tags.clone(),
                        });
                    }
                }
                if !page_open {
                    continue;
                }
                for candidate in &note.tags {
                    tags.insert(candidate.clone());
                }
                if source_only && note.source.is_none() {
                    continue;
                }
                if requested_tag.as_ref().is_some_and(|expected| {
                    !note
                        .tags
                        .iter()
                        .any(|candidate| candidate.to_lowercase() == *expected)
                }) {
                    continue;
                }
                if let Some(needle) = &query {
                    let document = self.get_note(&notebook.id, &note.id)?;
                    let source_url = document
                        .summary
                        .source
                        .as_ref()
                        .map(|source| source.url.as_str())
                        .unwrap_or_default();
                    if !format!(
                        "{}\n{}\n{}\n{}",
                        document.summary.title,
                        document.summary.tags.join("\n"),
                        document.content,
                        source_url
                    )
                    .to_lowercase()
                    .contains(needle)
                    {
                        continue;
                    }
                    note.snippet = snippet_for(&document.content, needle);
                }
                notes.push(note);
                if notes.len() >= MAX_NOTES {
                    if !include_tag_index {
                        break;
                    }
                    page_open = false;
                }
            }
        }
        notes.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        let snapshot = NotesSnapshot {
            repair_notebook_ids,
            notebook_order: self.stored_notebook_order()?,
            notebooks,
            notes,
            tags: tags.into_iter().collect(),
            tagged_notes,
        };
        Ok(NotesListing::new(snapshot, targets))
    }

    pub fn rebuild_index(&self, notebook_id: &str) -> Result<VaultRebuildReport, NotesError> {
        let notebook_id = validate_opaque_id(notebook_id)?;
        self.read_notebook(&notebook_id)?;
        let vault_root = self.vault_root(&notebook_id)?;
        let notes_directory = vault_root.join("src").join("content").join("notes");
        fs::create_dir_all(&notes_directory)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot repair notes directory"))?;
        let mut summaries = Vec::new();
        let mut invalid_files = Vec::new();
        for entry in fs::read_dir(&notes_directory)
            .map_err(|_| NotesError::new("storage_unavailable", "Cannot scan notes directory"))?
            .flatten()
            .take(MAX_NOTES + 1)
        {
            let file_name = entry.file_name().to_string_lossy().to_string();
            if entry.path().extension().and_then(|value| value.to_str()) != Some("md") {
                continue;
            }
            match read_note_file(&entry.path(), &notebook_id) {
                Ok(note) => summaries.push(note.summary),
                Err(error) => invalid_files.push(VaultInvalidFile {
                    file_name,
                    error: error.message,
                }),
            }
        }
        summaries.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        let orphan_attachment_directories = orphan_attachment_directories(&vault_root, &summaries)?;
        let rebuilt_at = now_iso();
        atomic_json_write(
            &vault_root.join(".zicode").join("index.json"),
            &json!({
                "schemaVersion": VAULT_SCHEMA_VERSION,
                "rebuiltAt": rebuilt_at,
                "notes": &summaries,
                "invalidFiles": &invalid_files,
                "orphanAttachmentDirectories": &orphan_attachment_directories,
            }),
        )?;
        Ok(VaultRebuildReport {
            notebook_id,
            valid_notes: summaries.len(),
            invalid_files,
            orphan_attachment_directories,
            rebuilt_at,
        })
    }

    pub fn find_source_duplicate(
        &self,
        content_hash: &str,
    ) -> Result<Option<NoteSummary>, NotesError> {
        for notebook in self.list_notebooks()? {
            if let Some(note) = self
                .scan_notebook_notes(&notebook.id)?
                .into_iter()
                .find(|note| {
                    note.source
                        .as_ref()
                        .is_some_and(|source| source.content_hash == content_hash)
                })
            {
                return Ok(Some(note));
            }
        }
        Ok(None)
    }

    pub(super) fn scan_notebook_notes(
        &self,
        notebook_id: &str,
    ) -> Result<Vec<NoteSummary>, NotesError> {
        self.scan_notes(notebook_id).map(|scan| scan.notes)
    }

    fn scan_notes(&self, notebook_id: &str) -> Result<NoteScan, NotesError> {
        let directory = self
            .vault_root(notebook_id)?
            .join("src")
            .join("content")
            .join("notes");
        let entries = fs::read_dir(directory)
            .map_err(|_| NotesError::new("vault_corrupt", "Notebook notes directory is missing"))?;
        let mut notes = Vec::new();
        let mut invalid_markdown = false;
        let complete = scan_complete(entries, MAX_NOTES + 1, |entry| {
            let Ok(file_type) = entry.file_type() else {
                return false;
            };
            if !file_type.is_file()
                || file_type.is_symlink()
                || entry.path().extension().and_then(|value| value.to_str()) != Some("md")
            {
                return true;
            }
            match read_note_file(&entry.path(), notebook_id) {
                Ok(note) => {
                    notes.push(note.summary);
                    true
                }
                Err(_) => {
                    invalid_markdown = true;
                    false
                }
            }
        });
        Ok(NoteScan {
            notes,
            invalid_markdown,
            complete,
        })
    }
}

fn readable_index(root: &std::path::Path) -> bool {
    // Only validate structure. A diagnostic index can legitimately be older than live notes.
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Index {
        schema_version: u32,
        #[serde(rename = "notes")]
        _notes: Vec<serde::de::IgnoredAny>,
    }

    let Ok(file) = fs::File::open(root.join(".zicode/index.json")) else {
        return false;
    };
    serde_json::from_reader::<_, Index>(std::io::BufReader::new(file))
        .is_ok_and(|index| index.schema_version == VAULT_SCHEMA_VERSION)
}

fn orphan_attachment_directories(
    root: &std::path::Path,
    notes: &[NoteSummary],
) -> Result<Vec<String>, NotesError> {
    let ids: BTreeSet<_> = notes.iter().map(|note| note.id.as_str()).collect();
    let entries = match fs::read_dir(root.join("public/attachments")) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => {
            return Err(NotesError::new(
                "storage_unavailable",
                "Cannot scan attachments",
            ))
        }
    };
    let mut orphans = Vec::new();
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if entry.file_type().is_ok_and(|kind| kind.is_dir())
            && !ids.contains(name.as_str())
            && !root.join(".trash").join(format!("{name}.md")).is_file()
        {
            orphans.push(name);
        }
    }
    Ok(orphans)
}
