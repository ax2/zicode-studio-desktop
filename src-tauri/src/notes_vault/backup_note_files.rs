//! Strict discovery for archival export; ordinary UI scans remain tolerant.
use super::{read_note_file, validate_opaque_id, NoteDocument, NotesError, MAX_NOTES};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) fn read(
    directory: &Path,
    notebook: &str,
    missing_is_empty: bool,
) -> Result<Vec<(PathBuf, NoteDocument)>, NotesError> {
    let mut documents = Vec::new();
    visit(directory, notebook, missing_is_empty, |path, document| {
        documents.push((path, document));
        true
    })?;
    Ok(documents)
}

pub(super) fn visit(
    directory: &Path,
    notebook: &str,
    missing_is_empty: bool,
    mut document: impl FnMut(PathBuf, NoteDocument) -> bool,
) -> Result<(), NotesError> {
    let unavailable =
        || NotesError::new("storage_unavailable", "Cannot read Notes files for backup");
    let metadata = match fs::symlink_metadata(directory) {
        Ok(metadata) => metadata,
        Err(error) if missing_is_empty && error.kind() == std::io::ErrorKind::NotFound => {
            return Ok(())
        }
        Err(_) => return Err(unavailable()),
    };
    if !metadata.is_dir() || metadata.file_type().is_symlink() {
        return Err(unavailable());
    }
    let mut count = 0;
    for entry in fs::read_dir(directory).map_err(|_| unavailable())? {
        let entry = entry.map_err(|_| unavailable())?;
        let path = entry.path();
        if path.extension().and_then(|value| value.to_str()) != Some("md") {
            continue;
        }
        let Some(id) = path.file_stem().and_then(|value| value.to_str()) else {
            continue;
        };
        if validate_opaque_id(id).is_err() {
            continue;
        }
        let kind = entry.file_type().map_err(|_| unavailable())?;
        if !kind.is_file() || kind.is_symlink() {
            continue;
        }
        if count >= MAX_NOTES {
            return Err(NotesError::new(
                "quota_exceeded",
                "Notes backup contains too many notes",
            ));
        }
        count += 1;
        let note = read_note_file(&path, notebook)?;
        if !document(path, note) {
            break;
        }
    }
    Ok(())
}
