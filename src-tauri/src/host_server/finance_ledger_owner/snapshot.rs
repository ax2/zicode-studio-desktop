//! Open the fixed legacy Finance file under the selected Studio profile.
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, Metadata, OpenOptions, OpenOptionsExt};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{self, ErrorKind, Read},
    path::{Component, Path},
};

const MAX_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Deserialize)]
struct Legacy {
    version: u64,
    accounts: BTreeMap<String, serde::de::IgnoredAny>,
}

pub(super) struct Snapshot {
    pub digest: String,
    // Keep the snapshot open through the SQLite commit. Windows sharing
    // prevents a concurrent write or rename of this exact file.
    _file: File,
}

pub(super) fn read(root: &Path) -> io::Result<Option<Snapshot>> {
    let opened = match open(root) {
        Ok(opened) => opened,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(error),
    };
    let (mut file, mut bytes) = (opened, Vec::new());
    (&mut file).take(MAX_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    let v1: Legacy = serde_json::from_slice(&bytes).map_err(|_| ErrorKind::InvalidData)?;
    if v1.version != 1 || v1.accounts.is_empty() {
        return if v1.version == 1 {
            Ok(None)
        } else {
            Err(ErrorKind::InvalidData.into())
        };
    }
    Ok(Some(Snapshot {
        digest: hex_digest(&bytes),
        _file: file,
    }))
}

pub(super) fn hex_digest(value: &[u8]) -> String {
    format!("{:x}", Sha256::digest(value))
}

fn reject_link(metadata: &Metadata) -> io::Result<()> {
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        if metadata.file_attributes()
            & windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT
            != 0
        {
            return Err(ErrorKind::InvalidData.into());
        }
    }
    if metadata.file_type().is_symlink() {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(())
}

fn open(root: &Path) -> io::Result<File> {
    let source = crate::runtime_isolation::scene_agent_dir(root, "finance").join("finance");
    let relative = source
        .strip_prefix(root)
        .map_err(|_| ErrorKind::InvalidInput)?;
    let mut directory = Dir::open_ambient_dir(root, cap_std::ambient_authority())?;
    for part in relative.components() {
        let Component::Normal(name) = part else {
            return Err(ErrorKind::InvalidInput.into());
        };
        reject_link(&directory.symlink_metadata(name)?)?;
        let child = directory.open_dir_nofollow(name)?;
        reject_link(&child.dir_metadata()?)?;
        directory = child;
    }
    let name = "paper-accounts.json";
    reject_link(&directory.symlink_metadata(name)?)?;
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(windows)]
    options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK);
    let file = directory.open_with(name, &options)?;
    let metadata = file.metadata()?;
    reject_link(&metadata)?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > MAX_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(file)
}
