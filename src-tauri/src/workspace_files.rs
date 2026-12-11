//! No-follow filesystem checks for directories held inside a workspace.
use cap_fs_ext::DirExt;
use cap_std::fs::{Dir, Metadata};
use std::io::{self, ErrorKind};
use std::path::Path;

pub(crate) fn reject_link(metadata: &Metadata) -> io::Result<()> {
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

pub(crate) fn child(parent: &Dir, name: impl AsRef<Path>) -> io::Result<Dir> {
    let name = name.as_ref();
    reject_link(&parent.symlink_metadata(name)?)?;
    let dir = parent.open_dir_nofollow(name)?;
    reject_link(&dir.dir_metadata()?)?;
    Ok(dir)
}
