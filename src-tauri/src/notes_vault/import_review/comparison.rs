//! Compare imported and stored notes independently of their generated IDs.
use super::{
    normalize_newlines, references, replace, validate_attachment_id, Identity, NotebookDescriptor,
    MAX_NOTEBOOKS, SEPARATOR_AND_NOTE_ID_BYTES,
};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

pub(super) type Fingerprint = [u8; 32];
const SUFFIX: &str = " (Imported)";

pub(super) fn paths<'a>(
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

pub(super) fn note_names<'a>(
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

pub(super) fn signature(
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
    fn repeated_references_compare_by_attachment_bytes_across_imports() {
        let fingerprint = |note: &str, asset: &str, newline: &str, bytes: Option<&[u8]>| {
            let link = format!("[asset](/attachments/{note}/{asset})");
            let mut reads = 0;
            let hash = signature(
                &format!("{link}{newline}{link}"),
                &("book".into(), note.into()),
                &HashMap::new(),
                |name| {
                    assert_eq!(name, asset);
                    reads += 1;
                    bytes.map(|value| Sha256::digest(value).into())
                },
            );
            assert_eq!(reads, 1);
            hash
        };
        let first = "00000000-0000-0000-0000-000000000001.txt";
        let second = "00000000-0000-0000-0000-000000000002.txt";
        let original = fingerprint("existing", first, "\r\n", Some(b"data")).unwrap();
        assert_eq!(
            fingerprint("incoming", second, "\n", Some(b"data")),
            Some(original)
        );
        assert_eq!(fingerprint("incoming", second, "\n", None), None);
    }
}
