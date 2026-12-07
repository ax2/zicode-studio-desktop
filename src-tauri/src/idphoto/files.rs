//! Read only ordinary image files through handles rooted in the registered workspace.
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, Metadata, OpenOptions, OpenOptionsExt};
use std::io::{self, ErrorKind, Read};
use std::path::{Component, Path};

// Includes the largest supported 300 dpi sheet (A4, under 35 MB of raw RGBA).
const MAX_IMAGE_BYTES: u64 = 64 * 1024 * 1024;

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

pub(super) fn child(parent: &Dir, name: &str) -> io::Result<Dir> {
    reject_link(&parent.symlink_metadata(name)?)?;
    let dir = parent.open_dir_nofollow(name)?;
    reject_link(&dir.dir_metadata()?)?;
    Ok(dir)
}

pub(super) fn read_regular(dir: &Dir, name: &str) -> io::Result<Vec<u8>> {
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(windows)]
    options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK);
    let file = dir.open_with(name, &options)?;
    let metadata = file.metadata()?;
    reject_link(&metadata)?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > MAX_IMAGE_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

pub(super) fn read_source(root: &Path, path: &Path) -> io::Result<Vec<u8>> {
    // Match ordinary user-supplied Windows paths against canonical verbatim roots
    // without resolving the supplied path or opening it with ambient authority.
    #[cfg(windows)]
    let (root, path) = (dunce::simplified(root), dunce::simplified(path));
    let relative = if path.is_absolute() {
        path.strip_prefix(root)
            .map_err(|_| ErrorKind::InvalidInput)?
    } else {
        path
    };
    let mut parts = relative.components().peekable();
    let mut dir = Dir::open_ambient_dir(root, cap_std::ambient_authority())?;
    while let Some(part) = parts.next() {
        let name = match part {
            Component::CurDir => continue,
            Component::Normal(name) => name.to_str().ok_or(ErrorKind::InvalidInput)?,
            _ => return Err(ErrorKind::InvalidInput.into()),
        };
        #[cfg(windows)]
        if name.contains(':')
            || name.ends_with(['.', ' '])
            || crate::portable_path::reserved_windows_device_name(name)
        {
            return Err(ErrorKind::InvalidInput.into());
        }
        if parts.peek().is_none() {
            return read_regular(&dir, name);
        }
        dir = child(&dir, name)?;
    }
    Err(ErrorKind::InvalidInput.into())
}
