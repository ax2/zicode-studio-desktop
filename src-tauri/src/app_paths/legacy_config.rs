use std::fs::{self, Metadata, OpenOptions};
use std::io::{self, ErrorKind};
use std::path::Path;

/// Restore missing entries from a legacy tree without replacing current data.
/// An older interrupted migration may already have created the destination.
pub(super) fn migrate(source: &Path, destination: &Path) -> Result<(), String> {
    migrate_tree(source, destination).map_err(|error| {
        format!(
            "Cannot migrate legacy configuration from {} to {}: {error}",
            source.display(),
            destination.display()
        )
    })
}

fn migrate_tree(source: &Path, destination: &Path) -> io::Result<()> {
    match fs::metadata(source) {
        Ok(metadata) if metadata.is_dir() => {}
        Ok(_) => return Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    }

    let parent = destination
        .parent()
        .ok_or_else(|| io::Error::from(ErrorKind::InvalidInput))?;
    let name = destination
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| io::Error::from(ErrorKind::InvalidInput))?;
    let state = parent.join(".legacy-config-migrations");
    fs::create_dir_all(&state)?;
    if !ordinary_directory(&fs::symlink_metadata(&state)?) {
        return Err(io::Error::from(ErrorKind::InvalidData));
    }
    let complete = state.join(format!("{name}.complete"));
    if migration_completed(&complete)? {
        return Ok(());
    }
    let lock = OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(state.join(format!("{name}.lock")))?;
    fs2::FileExt::lock_exclusive(&lock)?;
    if migration_completed(&complete)? {
        return Ok(());
    }
    if !ensure_directory(destination)? {
        // A pre-existing redirected configuration directory already has an
        // owner. Keep the original migration behavior for that directory.
        if fs::metadata(destination)?.is_dir() {
            return Ok(());
        }
        return Err(io::Error::from(ErrorKind::AlreadyExists));
    }
    let staging = state.join(format!("{name}.pending"));
    discard_interrupted_copy(&staging)?;
    merge_missing_files(source, destination, &staging)?;
    publish_new_file(new_staged_file(&staging)?, &complete)
}

fn migration_completed(path: &Path) -> io::Result<bool> {
    match metadata_if_present(path)? {
        Some(metadata) if metadata.is_file() && !is_link(&metadata) && metadata.len() == 0 => {
            Ok(true)
        }
        Some(_) => Err(io::Error::from(ErrorKind::InvalidData)),
        None => Ok(false),
    }
}

fn merge_missing_files(source: &Path, destination: &Path, staging: &Path) -> io::Result<()> {
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        let from = entry.path();
        let to = destination.join(entry.file_name());
        let metadata = fs::symlink_metadata(&from)?;
        if ordinary_directory(&metadata) {
            if ensure_directory(&to)? {
                merge_missing_files(&from, &to, staging)?;
            }
        } else if metadata_if_present(&to)?.is_none() {
            // As in the original migration, a symlink to a regular file may be
            // copied as a file. Directory links are never traversed.
            if !fs::metadata(&from)?.is_file() {
                return Err(io::Error::from(ErrorKind::InvalidData));
            }
            let pending = new_staged_file(staging)?;
            fs::copy(&from, pending.path())?;
            publish_new_file(pending, &to)?;
        }
    }
    Ok(())
}

fn new_staged_file(path: &Path) -> io::Result<tempfile::NamedTempFile> {
    let name = path
        .file_name()
        .ok_or_else(|| io::Error::from(ErrorKind::InvalidInput))?;
    let parent = path
        .parent()
        .ok_or_else(|| io::Error::from(ErrorKind::InvalidInput))?;
    tempfile::Builder::new()
        .prefix(name)
        .rand_bytes(0)
        .tempfile_in(parent)
}

fn discard_interrupted_copy(path: &Path) -> io::Result<()> {
    let Some(metadata) = metadata_if_present(path)? else {
        return Ok(());
    };
    if !metadata.is_file() || is_link(&metadata) {
        return Err(io::Error::from(ErrorKind::InvalidData));
    }
    #[cfg(windows)]
    #[allow(
        clippy::permissions_set_readonly_false,
        reason = "Clears the Windows DOS read-only attribute only on Studio's abandoned staged file"
    )]
    if metadata.permissions().readonly() {
        let mut permissions = metadata.permissions();
        permissions.set_readonly(false);
        fs::set_permissions(path, permissions)?;
    }
    fs::remove_file(path)
}

fn publish_new_file(file: tempfile::NamedTempFile, target: &Path) -> io::Result<()> {
    file.as_file().sync_all()?;
    match file.persist_noclobber(target) {
        Ok(_) => Ok(()),
        Err(error) if error.error.kind() == ErrorKind::AlreadyExists => Ok(()),
        Err(error) => Err(error.error),
    }
}

fn ensure_directory(path: &Path) -> io::Result<bool> {
    match fs::create_dir(path) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == ErrorKind::AlreadyExists => {
            fs::symlink_metadata(path).map(|metadata| ordinary_directory(&metadata))
        }
        Err(error) => Err(error),
    }
}

fn metadata_if_present(path: &Path) -> io::Result<Option<Metadata>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => Ok(Some(metadata)),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn ordinary_directory(metadata: &Metadata) -> bool {
    metadata.is_dir() && !is_link(metadata)
}

fn is_link(metadata: &Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if metadata.file_attributes() & 0x400 != 0 {
            // FILE_ATTRIBUTE_REPARSE_POINT, including directory junctions.
            return true;
        }
    }
    metadata.file_type().is_symlink()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backfills_partial_directories_once_and_preserves_newer_files() {
        let test = tempfile::tempdir().unwrap();
        let old = test.path().join("legacy");
        let new = test.path().join("system/scenes");
        fs::create_dir_all(old.join("scene")).unwrap();
        fs::create_dir_all(new.join("scene")).unwrap();
        fs::write(old.join("scene/settings.json"), b"older").unwrap();
        fs::write(old.join("scene/models.json"), b"copy").unwrap();
        fs::write(new.join("scene/settings.json"), b"newer").unwrap();
        fs::write(new.join("scene/local.json"), b"current").unwrap();
        let interrupted = test
            .path()
            .join("system/.legacy-config-migrations/scenes.pending");
        fs::create_dir_all(interrupted.parent().unwrap()).unwrap();
        fs::write(&interrupted, b"partial data").unwrap();
        migrate(&old, &new).unwrap();
        assert!(!interrupted.exists());
        assert_eq!(fs::read(new.join("scene/settings.json")).unwrap(), b"newer");
        assert_eq!(fs::read(new.join("scene/local.json")).unwrap(), b"current");
        assert_eq!(fs::read(new.join("scene/models.json")).unwrap(), b"copy");
        assert_eq!(fs::read(old.join("scene/models.json")).unwrap(), b"copy");

        fs::remove_file(new.join("scene/models.json")).unwrap();
        migrate(&old, &new).unwrap();
        assert!(!new.join("scene/models.json").exists());
    }

    #[cfg(windows)]
    #[test]
    fn retries_a_windows_sharing_failure_without_publishing_incomplete_files() {
        use std::os::windows::fs::OpenOptionsExt;

        let test = tempfile::tempdir().unwrap();
        let old = test.path().join("legacy");
        let new = test.path().join("system/credentials");
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("index.json"), b"complete legacy index").unwrap();
        let denied = OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(old.join("index.json"))
            .unwrap();
        assert!(migrate(&old, &new).is_err());
        assert!(!new.join("index.json").exists());
        assert!(!test
            .path()
            .join("system/.legacy-config-migrations/credentials.complete")
            .exists());
        drop(denied);
        migrate(&old, &new).unwrap();
        assert_eq!(
            fs::read(new.join("index.json")).unwrap(),
            b"complete legacy index"
        );
        assert_eq!(
            fs::read(old.join("index.json")).unwrap(),
            b"complete legacy index"
        );
    }
}
