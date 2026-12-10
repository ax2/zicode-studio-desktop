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

pub(super) fn verify_regular(metadata: &Metadata) -> io::Result<()> {
    reject_link(metadata)?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > MAX_IMAGE_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(())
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
    verify_regular(&metadata)?;
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

#[cfg(windows)]
fn local_drive(path: &Path) -> Option<u8> {
    use std::path::Prefix;

    match path.components().next()? {
        Component::Prefix(prefix) => match prefix.kind() {
            Prefix::Disk(drive) | Prefix::VerbatimDisk(drive) => Some(drive),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(windows)]
fn relative_source_path<'a>(root: &Path, path: &'a Path) -> io::Result<&'a Path> {
    if let Ok(relative) = path.strip_prefix(root) {
        return Ok(relative);
    }

    // Windows can spell the same directory differently (for example, using a
    // different case or an 8.3 name). Resolve only the workspace-sized prefix;
    // the photo and every directory below the workspace are opened by handle.
    let drive = local_drive(root).ok_or(ErrorKind::InvalidInput)?;
    if local_drive(path) != Some(drive) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let mut suffix = path.components();
    for _ in root.components() {
        match suffix.next() {
            Some(Component::Prefix(_) | Component::RootDir | Component::Normal(_)) => {}
            _ => return Err(ErrorKind::InvalidInput.into()),
        }
    }
    let relative = suffix.as_path();
    if relative.as_os_str().is_empty() {
        return Err(ErrorKind::InvalidInput.into());
    }
    let prefix = path
        .ancestors()
        .nth(relative.components().count())
        .ok_or(ErrorKind::InvalidInput)?;
    if prefix.canonicalize()? != root.canonicalize()? {
        return Err(ErrorKind::InvalidInput.into());
    }
    Ok(relative)
}

#[cfg(not(windows))]
fn relative_source_path<'a>(root: &Path, path: &'a Path) -> io::Result<&'a Path> {
    path.strip_prefix(root)
        .map_err(|_| ErrorKind::InvalidInput.into())
}

pub(super) fn read_source(root: &Path, path: &Path) -> io::Result<Vec<u8>> {
    #[cfg(windows)]
    let (root, path) = (dunce::simplified(root), dunce::simplified(path));
    let relative = if path.is_absolute() {
        relative_source_path(root, path)?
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

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn reads_absolute_source_when_windows_uses_another_workspace_spelling() {
        let parent = tempfile::tempdir().unwrap();
        let workspace = parent.path().join("MixedCase");
        std::fs::create_dir(&workspace).unwrap();
        std::fs::write(workspace.join("photo.png"), b"photo").unwrap();

        let root = workspace.canonicalize().unwrap();
        let aliased = dunce::simplified(&root)
            .with_file_name("MIXEDCASE")
            .join("photo.png");
        assert!(aliased.strip_prefix(dunce::simplified(&root)).is_err());
        assert_eq!(read_source(&root, &aliased).unwrap(), b"photo");

        let outside = parent.path().join("other");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(outside.join("photo.png"), b"other").unwrap();
        assert!(read_source(&root, &outside.join("photo.png")).is_err());
    }
}
