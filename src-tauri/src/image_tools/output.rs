//! Local generated images stored under the registered workspace.
use crate::workspace_files::{child, reject_link};
use cap_fs_ext::{FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, File, OpenOptions, OpenOptionsExt};
use std::io::{self, ErrorKind, Read, Write};
use std::path::Path;

pub(super) struct Directory {
    output: Dir,
    _parents: [Dir; 2],
    #[cfg(windows)]
    _ancestors: Vec<std::fs::File>,
}

impl Directory {
    pub(super) fn open(root: &Path, create: bool) -> io::Result<Self> {
        #[cfg(windows)]
        let (workspace, ancestors) = {
            // The registry supplies a canonical path. Pin that exact path without
            // following a replacement link, including while the file is in use.
            let mut handles = crate::windows_directory::hold_exact(root)?;
            let workspace = Dir::from_std_file(handles.pop().ok_or(ErrorKind::InvalidInput)?);
            (workspace, handles)
        };
        #[cfg(not(windows))]
        let workspace = open_workspace(root)?;
        let private = open_child(&workspace, ".zicode", create)?;
        let output = open_child(&private, "imagetools", create)?;
        Ok(Self {
            output,
            _parents: [workspace, private],
            #[cfg(windows)]
            _ancestors: ancestors,
        })
    }

    pub(super) fn write_new(&self, name: &str, bytes: &[u8]) -> io::Result<()> {
        if result_mime(name).is_none() {
            return Err(ErrorKind::InvalidInput.into());
        }
        let mut options = OpenOptions::new();
        options
            .write(true)
            .create_new(true)
            .follow(FollowSymlinks::No);
        #[cfg(windows)]
        let (mut file, can_discard) = {
            use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_GENERIC_WRITE};
            options
                .access_mode(FILE_GENERIC_WRITE | DELETE)
                .share_mode(0);
            match self.output.open_with(name, &options) {
                Ok(file) => (file, true),
                Err(error) if error.kind() == ErrorKind::PermissionDenied => {
                    // A workspace can allow writes while withholding DELETE.
                    // Keep exclusive creation without requiring cleanup access.
                    options.access_mode(FILE_GENERIC_WRITE);
                    (self.output.open_with(name, &options)?, false)
                }
                Err(error) => return Err(error),
            }
        };
        #[cfg(not(windows))]
        let mut file = self.output.open_with(name, &options)?;
        if let Err(error) = file.write_all(bytes) {
            #[cfg(windows)]
            if can_discard {
                discard_open_file(&file);
            }
            #[cfg(not(windows))]
            discard_file(&self.output, name, &file);
            return Err(error);
        }
        Ok(())
    }
}

fn open_child(parent: &Dir, name: &str, create: bool) -> io::Result<Dir> {
    match child(parent, name) {
        Err(error) if create && error.kind() == ErrorKind::NotFound => {
            match parent.create_dir(name) {
                Ok(()) => {}
                Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
            child(parent, name)
        }
        result => result,
    }
}

#[cfg(not(windows))]
fn open_workspace(root: &Path) -> io::Result<Dir> {
    use std::path::Component;
    let mut components = root.components();
    if components.next() != Some(Component::RootDir) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let mut workspace = Dir::open_ambient_dir("/", cap_std::ambient_authority())?;
    for component in components {
        match component {
            Component::Normal(name) => workspace = child(&workspace, name)?,
            _ => return Err(ErrorKind::InvalidInput.into()),
        }
    }
    Ok(workspace)
}

pub(crate) fn result_mime(name: &str) -> Option<&'static str> {
    let (id, extension) = name.strip_prefix("image-")?.split_once('.')?;
    if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return None;
    }
    match extension {
        "png" => Some("image/png"),
        "jpg" => Some("image/jpeg"),
        "webp" => Some("image/webp"),
        _ => None,
    }
}

pub(crate) fn read(root: &Path, name: &str) -> io::Result<Vec<u8>> {
    if result_mime(name).is_none() {
        return Err(ErrorKind::InvalidInput.into());
    }
    let directory = Directory::open(root, false)?;
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(windows)]
    options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK);
    let mut file = directory.output.open_with(name, &options)?;
    let metadata = file.metadata()?;
    reject_link(&metadata)?;
    if !metadata.is_file() || metadata.nlink() != 1 {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)?;
    Ok(bytes)
}

#[cfg(windows)]
fn discard_open_file(file: &File) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileDispositionInfo, SetFileInformationByHandle, FILE_DISPOSITION_INFO,
    };
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // The handle owns the exclusively created file. Delete it on close without
    // looking up its name again.
    unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&disposition as *const FILE_DISPOSITION_INFO).cast(),
            std::mem::size_of::<FILE_DISPOSITION_INFO>() as u32,
        );
    }
}

#[cfg(not(windows))]
fn discard_file(dir: &Dir, name: &str, file: &File) {
    if let (Ok(created), Ok(current)) = (file.metadata(), dir.symlink_metadata(name)) {
        if current.is_file() && created.dev() == current.dev() && created.ino() == current.ino() {
            let _ = dir.remove_file(name);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_existing_result_is_never_replaced() {
        let root = tempfile::tempdir().unwrap();
        let directory = Directory::open(root.path(), true).unwrap();
        let name = "image-abcdefabcdefabcdefabcdefabcdefab.jpg";
        directory.write_new(name, b"original fixture").unwrap();
        let error = directory
            .write_new(name, b"replacement fixture")
            .unwrap_err();
        assert_eq!(error.kind(), ErrorKind::AlreadyExists);
        assert_eq!(read(root.path(), name).unwrap(), b"original fixture");
    }
}
