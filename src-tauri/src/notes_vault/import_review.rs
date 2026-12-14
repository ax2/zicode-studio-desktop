use super::*;
use std::{collections::BTreeMap, ops::Range};

type Identity = (String, String);
type Fingerprint = [u8; 32];
const REVIEW_BYTES: usize = 128 * 1024 * 1024;
const REVIEW_NOTES: usize = 8192;
const SUFFIX: &str = " (Imported)";
const SEPARATOR_AND_NOTE_ID_BYTES: usize = "/00000000-0000-0000-0000-000000000000".len();

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ImportConflict {
    pub title: String,
    pub same_title: bool,
    pub same_content: bool,
    pub existing_notebook: String,
    pub existing_title: String,
}

struct Entry {
    address: Identity,
    title: String,
    content: String,
    version: String,
}

#[derive(Default)]
pub(crate) struct ImportReview {
    pub conflicts: HashMap<String, Vec<ImportConflict>>,
    skip: HashMap<Identity, MatchedNote>,
    pub incomplete: bool,
}

struct MatchedNote {
    address: Identity,
    version: String,
    same_title: bool,
    same_content: bool,
}

impl ImportReview {
    // Source ordering is stable even when the parser assigns fresh IDs. Bind
    // the confirmation to exactly the existing destinations the review found.
    pub(crate) fn digest(&self, source: &str, bundle: &VaultExportBundle) -> String {
        let mut hash = Sha256::new();
        hash.update(source);
        hash.update([self.incomplete as u8]);
        for book in &bundle.notebooks {
            for note in &book.notes {
                if let Some(matched) = self.skip.get(&identity(note)) {
                    hash.update([
                        1,
                        u8::from(matched.same_title),
                        u8::from(matched.same_content),
                    ]);
                    hash.update(&matched.address.0);
                    hash.update(&matched.address.1);
                    hash.update(&matched.version);
                } else {
                    hash.update([0]);
                }
            }
        }
        format!("{:x}", hash.finalize())
    }

    pub(crate) fn apply(self, bundle: &mut VaultExportBundle) -> usize {
        let mut keep = BTreeSet::new();
        let parents: HashMap<_, _> = bundle
            .notebooks
            .iter()
            .map(|book| (book.notebook.id.clone(), book.notebook.parent_id.clone()))
            .collect();
        for book in &mut bundle.notebooks {
            let had_notes = !book.notes.is_empty();
            let book_id = &book.notebook.id;
            book.notes
                .retain(|note| !self.skip.contains_key(&identity(note)));
            book.attachments.retain(|asset| {
                !self
                    .skip
                    .contains_key(&(book_id.clone(), asset.note_id.clone()))
            });
            for note in &mut book.notes {
                let mut replacements = Vec::new();
                references::scan(&note.content, |reference| {
                    if let references::Reference::Resource {
                        book,
                        note,
                        book_range,
                    } = reference
                    {
                        if let Some(matched) = self.skip.get(&(book, note)) {
                            replacements.push((
                                book_range.start..book_range.end + SEPARATOR_AND_NOTE_ID_BYTES,
                                format!("{}/{}", matched.address.0, matched.address.1),
                            ));
                        }
                    }
                });
                replace(&mut note.content, replacements);
            }
            book.notebook.note_count = book.notes.len();
            if !had_notes || !book.notes.is_empty() {
                let mut cursor = Some(book_id);
                while let Some(id) = cursor {
                    if !keep.insert(id.clone()) {
                        break;
                    }
                    cursor = parents.get(id).and_then(Option::as_ref);
                }
            }
        }
        bundle
            .notebooks
            .retain(|book| keep.contains(&book.notebook.id));
        self.skip.len()
    }
}

impl NotesVault {
    pub(crate) fn review_external_import(
        &self,
        bundle: &VaultExportBundle,
    ) -> Result<ImportReview, NotesError> {
        let mut budget = REVIEW_BYTES;
        let mut incomplete = false;
        let books = self.list_notebooks()?;
        let existing_paths = paths(books.iter(), true);
        let source_paths = paths(bundle.notebooks.iter().map(|book| &book.notebook), false);

        let mut rows = Vec::new();
        let mut ordered = books.iter().collect::<Vec<_>>();
        ordered.sort_by(|left, right| left.id.cmp(&right.id));
        for book in ordered {
            let path = self.vault_root(&book.id)?.join("src/content/notes");
            let scanned = backup_note_files::visit(&path, &book.id, false, |_, note| {
                if rows.len() == REVIEW_NOTES || budget < note.content.len() {
                    incomplete = true;
                    return false;
                }
                budget -= note.content.len();
                rows.push(entry(note));
                true
            });
            if scanned.is_err() {
                incomplete = true;
            }
            if incomplete {
                break;
            }
        }

        let existing_names = note_names(
            rows.iter()
                .map(|row| (row.address.clone(), row.title.as_str())),
            &existing_paths,
        );
        let source = bundle.notebooks.iter().flat_map(|book| book.notes.iter());
        let source_names = note_names(
            source
                .clone()
                .map(|note| (identity(note), note.summary.title.as_str())),
            &source_paths,
        );
        let source_attachments: HashMap<_, _> = bundle
            .notebooks
            .iter()
            .flat_map(|book| {
                book.attachments.iter().map(move |asset| {
                    (
                        (
                            book.notebook.id.as_str(),
                            asset.note_id.as_str(),
                            asset.file_name.as_str(),
                        ),
                        asset,
                    )
                })
            })
            .collect();

        let mut title_matches = BTreeMap::<(&[String], String), &Entry>::new();
        let mut content_matches = BTreeMap::<Fingerprint, &Entry>::new();
        let mut scoped_content_matches =
            BTreeMap::<(&[String], String, Fingerprint), &Entry>::new();
        rows.sort_by(|left, right| left.address.cmp(&right.address));
        for row in &rows {
            let path = existing_paths[&row.address.0].as_slice();
            let title = row.title.to_lowercase();
            title_matches.entry((path, title.clone())).or_insert(row);
            let fingerprint = signature(&row.content, &row.address, &existing_names, |name| {
                if budget == 0 {
                    incomplete = true;
                    return None;
                }
                let (bytes, _) = self
                    .read_attachment(&row.address.0, &row.address.1, name)
                    .ok()?;
                if budget < bytes.len() {
                    budget = 0;
                    incomplete = true;
                    return None;
                }
                budget -= bytes.len();
                Some(Sha256::digest(bytes).into())
            });
            if let Some(value) = fingerprint {
                content_matches.entry(value).or_insert(row);
                scoped_content_matches
                    .entry((path, title, value))
                    .or_insert(row);
            }
        }

        let mut review = ImportReview {
            incomplete,
            ..ImportReview::default()
        };
        for note in source {
            let key = identity(note);
            let path = source_paths[&key.0].as_slice();
            let title = note.summary.title.to_lowercase();
            let named = title_matches.get(&(path, title.clone()));
            let hash = signature(&note.content, &key, &source_names, |name| {
                let asset = source_attachments.get(&(key.0.as_str(), key.1.as_str(), name))?;
                let bytes = base64::engine::general_purpose::STANDARD
                    .decode(&asset.data_base64)
                    .ok()?;
                Some(Sha256::digest(bytes).into())
            });
            let content = hash.and_then(|hash| {
                scoped_content_matches
                    .get(&(path, title, hash))
                    .or_else(|| content_matches.get(&hash))
            });
            if let Some(matched) = content.or(named) {
                review
                    .conflicts
                    .entry(key.0.clone())
                    .or_default()
                    .push(ImportConflict {
                        title: note.summary.title.clone(),
                        same_title: named.is_some(),
                        same_content: content.is_some(),
                        existing_notebook: existing_paths[&matched.address.0].join(" / "),
                        existing_title: matched.title.clone(),
                    });
                review.skip.insert(
                    key,
                    MatchedNote {
                        address: matched.address.clone(),
                        version: matched.version.clone(),
                        same_title: named.is_some(),
                        same_content: content.is_some(),
                    },
                );
            }
        }
        Ok(review)
    }
}

fn identity(note: &NoteDocument) -> Identity {
    (note.summary.notebook_id.clone(), note.summary.id.clone())
}

fn entry(note: NoteDocument) -> Entry {
    Entry {
        address: identity(&note),
        title: note.summary.title,
        content: note.content,
        version: note.summary.version,
    }
}

fn paths<'a>(
    books: impl Iterator<Item = &'a NotebookDescriptor>,
    imported: bool,
) -> HashMap<String, Vec<String>> {
    let books: HashMap<_, _> = books.map(|book| (book.id.as_str(), book)).collect();
    books
        .values()
        .map(|book| {
            let mut path = Vec::new();
            let mut cursor = Some(*book);
            while let Some(part) = cursor {
                if path.len() == MAX_NOTEBOOKS {
                    break;
                }
                let title = if imported {
                    part.title.strip_suffix(SUFFIX).unwrap_or(&part.title)
                } else {
                    &part.title
                };
                path.push(title.to_lowercase());
                cursor = part
                    .parent_id
                    .as_deref()
                    .and_then(|id| books.get(id).copied());
            }
            path.reverse();
            (book.id.clone(), path)
        })
        .collect()
}

fn note_names<'a>(
    notes: impl Iterator<Item = (Identity, &'a str)>,
    paths: &HashMap<String, Vec<String>>,
) -> HashMap<Identity, String> {
    notes
        .map(|(address, title)| {
            let label = serde_json::to_string(&(&paths[&address.0], title)).unwrap_or_default();
            (address, label)
        })
        .collect()
}

fn replace(content: &mut String, mut replacements: Vec<(Range<usize>, String)>) {
    replacements.sort_by_key(|(range, _)| range.start);
    if replacements.is_empty() {
        return;
    }
    let mut cursor = 0;
    let mut rewritten = String::with_capacity(content.len());
    for (range, value) in replacements {
        if range.start < cursor {
            continue;
        }
        rewritten.push_str(&content[cursor..range.start]);
        rewritten.push_str(&value);
        cursor = range.end;
    }
    rewritten.push_str(&content[cursor..]);
    *content = rewritten;
}

fn signature(
    content: &str,
    key: &Identity,
    names: &HashMap<Identity, String>,
    mut attachment: impl FnMut(&str) -> Option<Fingerprint>,
) -> Option<Fingerprint> {
    if content.trim().is_empty() {
        return None;
    }
    let mut replacements = Vec::new();
    references::scan(content, |reference| {
        if let references::Reference::Resource {
            book,
            note,
            book_range,
        } = reference
        {
            if let Some(label) = names.get(&(book, note)) {
                replacements.push((
                    book_range.start..book_range.end + SEPARATOR_AND_NOTE_ID_BYTES,
                    label.clone(),
                ));
            }
        }
    });
    let prefix = format!("](/attachments/{}/", key.1);
    let mut assets = HashMap::new();
    for (index, _) in content.match_indices(&prefix) {
        let start = index + 2;
        let rest = &content[index + prefix.len()..];
        let Some(end) = rest.find(')') else {
            continue;
        };
        let name = &rest[..end];
        if validate_attachment_id(name).is_err() {
            continue;
        }
        let hash = match assets.get(name) {
            Some(hash) => *hash,
            None => {
                let hash = attachment(name)?;
                assets.insert(name, hash);
                hash
            }
        };
        replacements.push((
            start..index + prefix.len() + end,
            format!(
                "studio-asset:{:x}",
                sha2::digest::Output::<Sha256>::from(hash)
            ),
        ));
    }
    let mut normalized = content.to_owned();
    replace(&mut normalized, replacements);
    Some(Sha256::digest(normalize_newlines(&normalized)).into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_duplicate_review_preserves_assets_and_remaps_links_after_skip() {
        let profile = tempfile::tempdir().unwrap();
        let vault = NotesVault::new(profile.path().join("plugins")).unwrap();
        let folder = |extra: bool| {
            let mut files = BTreeMap::from([
                (
                    "资料/已有.md".to_owned(),
                    bytes::Bytes::from_static(b"[asset](asset.txt)"),
                ),
                (
                    "资料/asset.txt".to_owned(),
                    bytes::Bytes::from_static(b"original attachment"),
                ),
            ]);
            if extra {
                files.insert(
                    "资料/新增.md".to_owned(),
                    bytes::Bytes::from_static(b"[existing](%E5%B7%B2%E6%9C%89.md)"),
                );
            }
            crate::notes_vault::prepare_folder_import(files).unwrap().0
        };
        let original = folder(false);
        let before = vault.review_external_import(&original).unwrap();
        assert!(before.conflicts.is_empty());
        let first = vault.import_all_export(original).unwrap().remove(0);
        let content = vault.export_notebook(&first.id).unwrap();
        let existing = &content.notes[0];
        let second = folder(false);
        let review = vault.review_external_import(&second).unwrap();
        let same = &review.conflicts[&second.notebooks[0].notebook.id][0];
        assert!(same.same_title && same.same_content);
        // Preview and cancellation do not write a notebook, note, or attachment.
        assert_eq!(vault.list_notebooks().unwrap().len(), 1);
        assert_eq!(
            vault.export_notebook(&first.id).unwrap().attachments.len(),
            1
        );

        let third = folder(false);
        assert_eq!(
            review.digest("source", &second),
            vault
                .review_external_import(&third)
                .unwrap()
                .digest("source", &third)
        );
        let mut with_new_note = folder(true);
        let mixed = vault.review_external_import(&with_new_note).unwrap();
        assert_eq!(mixed.apply(&mut with_new_note), 1);
        let imported = vault.import_all_export(with_new_note).unwrap().remove(0);
        let result = vault.export_notebook(&imported.id).unwrap();
        assert_eq!(result.notes.len(), 1);
        assert!(result.attachments.is_empty());
        assert_eq!(
            result.notes[0].content,
            format!(
                "[existing](zicode-note://{}/{})",
                first.id, existing.summary.id
            )
        );
        let copy = vault.import_all_export(third).unwrap().remove(0);
        let duplicate = vault.export_notebook(&copy.id).unwrap();
        assert_eq!(duplicate.notes.len(), 1);
        assert_eq!(
            duplicate.attachments[0].data_base64,
            content.attachments[0].data_base64
        );
        assert_eq!(
            vault
                .get_note(&first.id, &existing.summary.id)
                .unwrap()
                .content,
            existing.content
        );
    }

    #[test]
    fn jex_reports_same_title_and_same_content_separately_before_copy_or_skip() {
        let book = Uuid::from_u128(3).simple().to_string();
        let note = Uuid::from_u128(4).simple().to_string();
        let asset = Uuid::from_u128(5).simple().to_string();
        let archive = |title: &str, payload: &str| {
            let mut tar = tar::Builder::new(Vec::new());
            for (path, data) in [
                (format!("{book}.md"), format!("库\n\nid: {book}\ntype_: 2")),
                (
                    format!("{note}.md"),
                    format!(
                        "{title}\n\n[附件](:/{asset})\n\nid: {note}\nparent_id: {book}\ntype_: 1"
                    ),
                ),
                (format!("resources/{asset}.txt"), payload.to_owned()),
            ] {
                let mut header = tar::Header::new_ustar();
                header.set_size(data.len() as u64);
                header.set_mode(0o644);
                header.set_cksum();
                tar.append_data(&mut header, path, data.as_bytes()).unwrap();
            }
            jex_import::prepare(tar.into_inner().unwrap().as_slice())
                .unwrap()
                .0
        };
        let profile = tempfile::tempdir().unwrap();
        let vault = NotesVault::new(profile.path().join("plugins")).unwrap();
        let original = archive("笔记", "payload");
        assert!(vault
            .review_external_import(&original)
            .unwrap()
            .conflicts
            .is_empty());
        let imported = vault.import_all_export(original).unwrap().remove(0);

        let identical = archive("笔记", "payload");
        let review = vault.review_external_import(&identical).unwrap();
        let report = &review.conflicts[&identical.notebooks[0].notebook.id][0];
        assert!(report.same_title && report.same_content);
        assert_eq!(vault.list_notebooks().unwrap().len(), 1);
        assert_eq!(
            vault
                .export_notebook(&imported.id)
                .unwrap()
                .attachments
                .len(),
            1
        );

        let extra_title = archive("改名", "payload");
        let review = vault.review_external_import(&extra_title).unwrap();
        let report = &review.conflicts[&extra_title.notebooks[0].notebook.id][0];
        assert!(!report.same_title && report.same_content);

        let mut changed_attachment = archive("笔记", "different data");
        let review = vault.review_external_import(&changed_attachment).unwrap();
        let report = &review.conflicts[&changed_attachment.notebooks[0].notebook.id][0];
        assert!(report.same_title && !report.same_content);
        assert_eq!(review.apply(&mut changed_attachment), 1);
        assert!(changed_attachment.notebooks.is_empty());

        let duplicate = vault.import_all_export(identical).unwrap().remove(0);
        assert_ne!(duplicate.id, imported.id);
        let result = vault.export_notebook(&duplicate.id).unwrap();
        assert_eq!(result.notes[0].summary.title, "笔记");
        assert_eq!(
            result.attachments[0].data_base64,
            base64::engine::general_purpose::STANDARD.encode("payload")
        );
    }
}
