mod comparison;

use super::*;
use comparison::{note_names, paths, signature, Fingerprint};
use std::{collections::BTreeMap, ops::Range};

type Identity = (String, String);
const REVIEW_BYTES: usize = 128 * 1024 * 1024;
const REVIEW_NOTES: usize = 8192;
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

#[cfg(test)]
mod tests;
