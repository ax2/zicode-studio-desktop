//! Backup snapshot tree copying and content fingerprints shared by creation and restore.
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::Path};

pub(super) fn is_plain_directory_metadata(metadata: &fs::Metadata) -> bool {
    metadata.file_type().is_dir() && !is_reparse_point(metadata)
}

pub(super) fn is_reparse_point(metadata: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
    }
    #[cfg(not(windows))]
    {
        metadata.file_type().is_symlink()
    }
}

/// Copy a directory tree, returning the total bytes written.
pub(super) fn copy_tree(source: &Path, target: &Path) -> Result<u64, String> {
    fs::create_dir_all(target)
        .map_err(|error| format!("Cannot create {}: {error}", target.display()))?;
    let mut total = 0u64;
    for entry in fs::read_dir(source)
        .map_err(|error| format!("Cannot read {}: {error}", source.display()))?
    {
        let entry = entry.map_err(|error| format!("Cannot read {}: {error}", source.display()))?;
        let from = entry.path();
        let metadata = fs::symlink_metadata(&from)
            .map_err(|error| format!("Cannot inspect {}: {error}", from.display()))?;
        let to = target.join(entry.file_name());
        if is_plain_directory_metadata(&metadata) {
            total += copy_tree(&from, &to)?;
        } else if metadata.file_type().is_file() && !is_reparse_point(&metadata) {
            total += fs::copy(&from, &to)
                .map_err(|error| format!("Cannot copy {}: {error}", from.display()))?;
        } else {
            return Err(format!(
                "Cannot back up unsupported entry: {}",
                from.display()
            ));
        }
    }
    Ok(total)
}

fn backup_entry_name(name: &std::ffi::OsStr) -> Vec<u8> {
    if let Some(text) = name.to_str() {
        let mut bytes = vec![0];
        bytes.extend_from_slice(text.as_bytes());
        return bytes;
    }
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let mut bytes = vec![1];
        bytes.extend_from_slice(name.as_bytes());
        bytes
    }
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        let mut bytes = vec![2];
        for code in name.encode_wide() {
            bytes.extend_from_slice(&code.to_le_bytes());
        }
        bytes
    }
}

fn hash_entry_name(hash: &mut Sha256, name: &[u8]) {
    hash.update((name.len() as u64).to_le_bytes());
    hash.update(name);
}

fn hash_tree(path: &Path, name: &[u8], hash: &mut Sha256, size: &mut u64) -> Result<(), String> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|error| format!("Cannot inspect {}: {error}", path.display()))?;
    if is_plain_directory_metadata(&metadata) {
        hash.update(b"D");
        hash_entry_name(hash, name);
        let mut entries = fs::read_dir(path)
            .map_err(|error| format!("Cannot read {}: {error}", path.display()))?
            .map(|entry| {
                let entry =
                    entry.map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
                Ok::<_, String>((backup_entry_name(&entry.file_name()), entry))
            })
            .collect::<Result<Vec<_>, _>>()?;
        entries.sort_by(|left, right| left.0.cmp(&right.0));
        for (child_name, entry) in entries {
            hash_tree(&entry.path(), &child_name, hash, size)?;
        }
        hash.update(b"E");
    } else if metadata.file_type().is_file() && !is_reparse_point(&metadata) {
        hash.update(b"F");
        hash_entry_name(hash, name);
        hash.update(metadata.len().to_le_bytes());
        let mut file = fs::File::open(path)
            .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
        let mut buffer = [0u8; 64 * 1024];
        let mut read_bytes = 0u64;
        loop {
            let count = file
                .read(&mut buffer)
                .map_err(|error| format!("Cannot read {}: {error}", path.display()))?;
            if count == 0 {
                break;
            }
            read_bytes += count as u64;
            hash.update(&buffer[..count]);
        }
        if read_bytes != metadata.len() {
            return Err(format!("File changed while hashing: {}", path.display()));
        }
        *size = size.checked_add(read_bytes).ok_or("Backup size overflow")?;
    } else {
        return Err(format!("Cannot hash unsupported entry: {}", path.display()));
    }
    Ok(())
}

pub(super) fn checksum_apps(root: &Path, apps: &[String]) -> Result<String, String> {
    Ok(checksum_and_size_apps(root, apps)?.0)
}

pub(super) fn checksum_and_size_apps(
    root: &Path,
    apps: &[String],
) -> Result<(String, u64), String> {
    let mut hash = Sha256::new();
    let mut size = 0u64;
    hash.update(b"zicode-workspace-backup-v1\0");
    let mut names = apps.to_vec();
    names.sort();
    for name in names {
        hash_tree(
            &root.join(&name),
            &backup_entry_name(name.as_ref()),
            &mut hash,
            &mut size,
        )?;
    }
    Ok((format!("{:x}", hash.finalize()), size))
}
