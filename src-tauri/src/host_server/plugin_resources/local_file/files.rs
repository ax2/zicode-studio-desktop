use super::*;
use std::fs::{File, OpenOptions};

pub(in crate::host_server::plugin_resources) fn components(
    relative: &str,
) -> Result<Vec<&str>, ApiError> {
    if relative.is_empty() || relative.len() > 4096 || relative.split('/').count() > 64 {
        return Err(rejected("resource_file_path_invalid"));
    }
    let parts: Vec<_> = relative.split('/').collect();
    for part in &parts {
        if part.is_empty()
            || matches!(*part, "." | "..")
            || part.len() > 255
            || part.ends_with(['.', ' '])
            || crate::portable_path::reserved_windows_device_name(part)
            || part.chars().any(|c| {
                c.is_control() || matches!(c, '\\' | ':' | '<' | '>' | '"' | '|' | '?' | '*')
            })
        {
            return Err(rejected("resource_file_path_invalid"));
        }
    }
    Ok(parts)
}

#[cfg(unix)]
pub(in crate::host_server::plugin_resources) fn open(root: &Path, relative: &str) -> Result<File, ApiError> {
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::OpenOptionsExt;
    let parts = components(relative)?;
    let mut directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(root)
        .map_err(|_| rejected("resource_file_unavailable"))?;
    for (index, part) in parts.iter().enumerate() {
        let name =
            std::ffi::CString::new(*part).map_err(|_| rejected("resource_file_path_invalid"))?;
        let flags = libc::O_RDONLY
            | libc::O_NOFOLLOW
            | libc::O_CLOEXEC
            | libc::O_NONBLOCK
            | if index + 1 == parts.len() {
                0
            } else {
                libc::O_DIRECTORY
            };
        let fd = unsafe { libc::openat(directory.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return Err(rejected("resource_file_unavailable"));
        }
        directory = unsafe { File::from_raw_fd(fd) };
    }
    stamp(&directory)?; // Reject devices, FIFO, directories and oversized files before any content read.
    Ok(directory)
}

#[cfg(windows)]
pub(in crate::host_server::plugin_resources) fn open(root: &Path, relative: &str) -> Result<File, ApiError> {
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::*;
    let parts = components(relative)?;
    // This first profile is local-volume only; do not silently open a network share.
    if !matches!(root.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err(rejected("resource_file_path_invalid"));
    }
    let mut path = root.to_path_buf();
    for part in parts {
        path.push(part);
        let meta =
            std::fs::symlink_metadata(&path).map_err(|_| rejected("resource_file_unavailable"))?;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(rejected("resource_file_path_invalid"));
        }
    }
    let file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
        .open(&path)
        .map_err(|_| rejected("resource_file_unavailable"))?;
    let mut buffer = vec![0u16; 32768];
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            buffer.as_mut_ptr(),
            buffer.len() as u32,
            0,
        )
    } as usize;
    if length == 0 || length >= buffer.len() {
        return Err(rejected("resource_file_unavailable"));
    }
    let resolved = PathBuf::from(
        String::from_utf16(&buffer[..length])
            .map_err(|_| rejected("resource_file_path_invalid"))?,
    );
    // Validate the object actually opened, not merely the earlier path walk.
    if !resolved.starts_with(root) {
        return Err(rejected("resource_file_path_invalid"));
    }
    stamp(&file)?;
    Ok(file)
}

pub(in crate::host_server::plugin_resources) fn stamp(file: &File) -> Result<(String, usize), ApiError> {
    let (identity, length) = regular_file_identity(file)?;
    if length > MAX_BYTES as u64 {
        return Err(rejected("resource_budget_exceeded"));
    }
    Ok((identity, length as usize))
}

pub(in crate::host_server::plugin_resources) fn regular_file_identity(
    file: &File,
) -> Result<(String, u64), ApiError> {
    let meta = file
        .metadata()
        .map_err(|_| rejected("resource_file_unavailable"))?;
    if !meta.is_file() {
        return Err(rejected("resource_file_not_regular"));
    }
    #[cfg(windows)]
    let identity = {
        use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::*;
        if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(rejected("resource_file_path_invalid"));
        }
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(rejected("resource_file_unavailable"));
        }
        format!(
            "{}:{}:{}:{}:{}:{}",
            info.dwVolumeSerialNumber,
            info.nFileIndexHigh,
            info.nFileIndexLow,
            meta.creation_time(),
            meta.last_write_time(),
            meta.file_size()
        )
    };
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        format!(
            "{}:{}:{}:{}:{}:{}:{}",
            meta.dev(),
            meta.ino(),
            meta.len(),
            meta.mtime(),
            meta.mtime_nsec(),
            meta.ctime(),
            meta.ctime_nsec()
        )
    };
    Ok((sha256_hex(identity.as_bytes()), meta.len()))
}

pub(in crate::host_server::plugin_resources) type FileObjectId = (u64, [u8; 16]);

pub(in crate::host_server::plugin_resources) fn object_id(file: &File) -> Option<FileObjectId> {
    #[cfg(windows)]
    {
        use std::os::windows::{fs::MetadataExt, io::AsRawHandle};
        use windows_sys::Win32::Storage::FileSystem::{FileIdInfo, GetFileInformationByHandleEx, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ID_INFO};
        let metadata = file.metadata().ok()?;
        if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return None;
        }
        let mut info = FILE_ID_INFO::default();
        // The buffer matches FileIdInfo, which describes the file behind this handle.
        let found = unsafe { GetFileInformationByHandleEx(file.as_raw_handle(), FileIdInfo, (&raw mut info).cast(), std::mem::size_of::<FILE_ID_INFO>() as u32) };
        (found != 0 && info.FileId.Identifier != [0; 16]).then_some((info.VolumeSerialNumber, info.FileId.Identifier))
    }
    #[cfg(not(windows))]
    {
        let _ = file;
        None
    }
}

#[cfg(test)]
pub(super) fn snapshot(root: &Path, relative: &str, expected: &str) -> Result<Vec<u8>, ApiError> {
    snapshot_controlled(
        root,
        relative,
        expected,
        &reading::Control::new(Instant::now() + TTL),
    )
}

pub(in crate::host_server::plugin_resources) fn snapshot_controlled(
    root: &Path,
    relative: &str,
    expected: &str,
    control: &reading::Control,
) -> Result<Vec<u8>, ApiError> {
    control.check()?;
    snapshot_opened(open(root, relative)?, expected, control)
}

pub(in crate::host_server::plugin_resources) fn snapshot_opened(mut file: File, expected: &str, control: &reading::Control) -> Result<Vec<u8>, ApiError> {
    control.check()?;
    let (before, length) = stamp(&file)?;
    if before != expected {
        return Err(rejected("resource_file_changed"));
    }
    let bytes = reading::read(&mut file, length, control)?;
    if bytes.len() != length || stamp(&file)?.0 != before {
        return Err(rejected("resource_file_changed"));
    }
    control.check()?;
    Ok(bytes)
}
