//! User-selected local destinations, with exact object checks before publication.
use super::*;
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
};
#[cfg(windows)]
mod overwrite_windows;

#[derive(Clone)]
pub(in crate::host_server) struct Destination {
    pub path: PathBuf,
    identity: String,
    #[cfg(windows)]
    replacement: Option<overwrite_windows::Target>,
}

struct Parent {
    _handles: Vec<File>,
    identity: String,
}
fn parent(path: &Path) -> Result<Parent, ApiError> {
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(std::path::Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_) | std::path::Prefix::VerbatimDisk(_)))
    {
        return Err(rejected("resource_export_path_invalid"));
    }
    if !path.is_absolute()
        || path.file_name().and_then(|s| s.to_str()).is_none_or(|s| {
            s.is_empty()
                || s.ends_with(['.', ' '])
                || s.chars().any(|c| c.is_control() || ":/\\".contains(c))
        })
    {
        return Err(rejected("resource_export_path_invalid"));
    }
    let mut ancestors: Vec<_> = path
        .parent()
        .ok_or_else(|| rejected("resource_export_path_invalid"))?
        .ancestors()
        .collect();
    ancestors.reverse();
    let mut handles = Vec::new();
    let mut identities = Vec::new();
    for directory in ancestors {
        let meta = fs::symlink_metadata(directory)
            .map_err(|_| rejected("resource_export_directory_unavailable"))?;
        if !meta.is_dir() || meta.file_type().is_symlink() {
            return Err(rejected("resource_export_path_invalid"));
        }
        #[cfg(windows)]
        {
            use std::os::windows::{
                fs::{MetadataExt, OpenOptionsExt},
                io::AsRawHandle,
            };
            use windows_sys::Win32::Storage::FileSystem::*;
            if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return Err(rejected("resource_export_path_invalid"));
            }
            let handle = OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
                .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT)
                .open(directory)
                .map_err(|_| rejected("resource_export_directory_unavailable"))?;
            let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
            if unsafe { GetFileInformationByHandle(handle.as_raw_handle(), &mut info) } == 0
                || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
            {
                return Err(rejected("resource_export_path_invalid"));
            }
            identities.push(format!(
                "{}:{}:{}",
                info.dwVolumeSerialNumber, info.nFileIndexHigh, info.nFileIndexLow
            ));
            handles.push(handle);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            identities.push(format!("{}:{}", meta.dev(), meta.ino()));
            handles.push(
                File::open(directory)
                    .map_err(|_| rejected("resource_export_directory_unavailable"))?,
            );
        }
    }
    Ok(Parent {
        _handles: handles,
        identity: identities.join("/"),
    })
}
fn existing_object_id(path: &Path) -> Option<local_file::files::FileObjectId> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::*;
        let file = OpenOptions::new().access_mode(FILE_READ_ATTRIBUTES)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL)
            .open(path).ok()?;
        local_file::files::object_id(&file)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// These outcomes prove publication did not complete and the displayed
/// destination is no longer the one available to this confirmation.
pub(in crate::host_server) fn destination_requires_preview(error: &ApiError) -> bool {
    matches!(
        error.1.0["error"]["code"].as_str(),
        Some(
            "resource_export_conflict"
                | "resource_export_destination_changed"
                | "resource_export_replace_unavailable"
        )
    )
}


impl Destination {
    pub(in crate::host_server) fn prepare(path: PathBuf) -> Result<Self, ApiError> {
        Self::prepare_with_sources(path, &[], false)
    }

    pub(super) fn prepare_with_sources(
        path: PathBuf,
        originals: &[local_file::files::FileObjectId],
        allow_replacement: bool,
    ) -> Result<Self, ApiError> {
        let locked = parent(&path)?;
        #[cfg(windows)]
        let mut replacement = None;
        match fs::symlink_metadata(&path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Ok(metadata) if metadata.is_file() && !originals.is_empty() && existing_object_id(&path).is_some_and(|id| originals.contains(&id)) => {
                return Err(rejected("resource_export_source_conflict"));
            }
            Ok(metadata) if allow_replacement && originals.len() == 1 && metadata.is_file()
                && path.extension().and_then(|extension| extension.to_str())
                    .is_some_and(|extension| extension.eq_ignore_ascii_case("json")) =>
            {
                #[cfg(windows)]
                {
                    let target = overwrite_windows::inspect(&path)?;
                    if target.is_original(originals) {
                        return Err(rejected("resource_export_source_conflict"));
                    }
                    replacement = Some(target);
                }
                #[cfg(not(windows))]
                return Err(rejected("resource_export_replace_unavailable"));
            }
            _ => return Err(rejected("resource_export_conflict")),
        }
        Ok(Self {
            path,
            identity: locked.identity,
            #[cfg(windows)]
            replacement,
        })
    }
    pub(super) fn operation(&self) -> &'static str {
        #[cfg(windows)]
        if self.replacement.is_some() {
            return "replace_existing_file";
        }
        "create_new_file"
    }
    pub(super) fn stage(
        &self, chunks: &[Arc<[u8]>], size: usize, version: &str,
    ) -> Result<PreparedExport, ApiError> {
        #[cfg(windows)]
        if let Some(target) = &self.replacement {
            return overwrite_windows::Replacement::new(self, target, chunks, size, version)
                .map(PreparedExport::Replacement);
        }
        Staged::new(self, chunks, size, version).map(PreparedExport::New)
    }
    fn lock(&self) -> Result<Parent, ApiError> {
        let p = parent(&self.path).map_err(|_| rejected("resource_export_destination_changed"))?;
        if p.identity != self.identity {
            return Err(rejected("resource_export_destination_changed"));
        }
        Ok(p)
    }
    pub(in crate::host_server) fn verify(&self, size: usize, version: &str) -> Result<(), ApiError> {
        let _parent = self.lock()?;
        let mut options = OpenOptions::new();
        options.read(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::*;
            options
                .share_mode(FILE_SHARE_READ)
                .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
        }
        let mut file = options
            .open(&self.path)
            .map_err(|_| rejected("resource_export_not_verified"))?;
        let meta = file
            .metadata()
            .map_err(|_| rejected("resource_export_not_verified"))?;
        if !meta.is_file() || meta.len() != size as u64 {
            return Err(rejected("resource_export_not_verified"));
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return Err(rejected("resource_export_not_verified"));
            }
        }
        let mut hash = Sha256::new();
        let mut buffer = [0u8; 65536];
        let mut read = 0usize;
        loop {
            let n = file
                .read(&mut buffer)
                .map_err(|_| rejected("resource_export_not_verified"))?;
            if n == 0 {
                break;
            }
            read += n;
            if read > size {
                return Err(rejected("resource_export_not_verified"));
            }
            hash.update(&buffer[..n]);
        }
        if read != size || format!("{:x}", hash.finalize()) != version {
            return Err(rejected("resource_export_not_verified"));
        }
        Ok(())
    }
}

pub(super) enum PreparedExport {
    New(Staged),
    #[cfg(windows)]
    Replacement(overwrite_windows::Replacement),
}

impl PreparedExport {
    pub(super) fn publish(self) -> Result<(), ApiError> {
        match self {
            Self::New(staged) => staged.publish(),
            #[cfg(windows)]
            Self::Replacement(staged) => staged.publish(),
        }
    }
}

fn write_verified_chunks(
    file: &mut File, chunks: &[Arc<[u8]>], size: usize, version: &str,
) -> Result<(), ApiError> {
    let mut hash = Sha256::new();
    let mut length = 0usize;
    for chunk in chunks {
        length = length.checked_add(chunk.len()).ok_or_else(|| rejected("resource_budget_exceeded"))?;
        if length > size {
            return Err(rejected("resource_content_mismatch"));
        }
        file.write_all(chunk).map_err(|_| rejected("resource_export_write_failed"))?;
        hash.update(chunk);
    }
    if length != size || format!("{:x}", hash.finalize()) != version {
        return Err(rejected("resource_content_mismatch"));
    }
    file.sync_all().map_err(|_| rejected("resource_export_write_failed"))
}

pub(in crate::host_server) struct Staged {
    destination: Destination,
    temporary: PathBuf,
    file: Option<File>,
    _parent: Parent,
    published: bool,
}
impl Staged {
    pub(in crate::host_server) fn new(
        destination: &Destination,
        chunks: &[Arc<[u8]>],
        size: usize,
        version: &str,
    ) -> Result<Self, ApiError> {
        let locked = destination.lock()?;
        match fs::symlink_metadata(&destination.path) {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Ok(_) => return Err(rejected("resource_export_conflict")),
            Err(_) => return Err(rejected("resource_export_write_failed")),
        }
        let temporary = destination
            .path
            .parent()
            .unwrap()
            .join(format!(".zicode-export-{}.pending", uuid::Uuid::new_v4()));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            use windows_sys::Win32::Storage::FileSystem::{DELETE, FILE_SHARE_READ};
            options
                .access_mode(0x40000000 | DELETE)
                .share_mode(FILE_SHARE_READ);
        }
        let file = options
            .open(&temporary)
            .map_err(|_| rejected("resource_export_write_failed"))?;
        let mut staged = Self {
            destination: destination.clone(),
            temporary,
            file: Some(file),
            _parent: locked,
            published: false,
        };
        write_verified_chunks(staged.file.as_mut().unwrap(), chunks, size, version)?;
        Ok(staged)
    }
    pub(in crate::host_server) fn publish(mut self) -> Result<(), ApiError> {
        #[cfg(windows)]
        {
            use std::os::windows::{ffi::OsStrExt, io::AsRawHandle};
            use windows_sys::Win32::Storage::FileSystem::*;
            let filename: Vec<u16> = self.destination.path.as_os_str().encode_wide().collect();
            let offset = std::mem::offset_of!(FILE_RENAME_INFO, FileName);
            // FileNameLength excludes the terminator, but the Win32 FileName
            // contract requires NUL termination. Do not depend on incidental
            // allocation padding: aligned path lengths had no trailing zero.
            let length = offset + (filename.len() + 1) * 2;
            // usize allocation supplies alignment and zero-initializes both
            // ReplaceIfExists=false and the explicit final UTF-16 NUL.
            let mut buffer = vec![0usize; length.div_ceil(std::mem::size_of::<usize>())];
            let info = buffer.as_mut_ptr().cast::<FILE_RENAME_INFO>();
            unsafe {
                (*info).FileNameLength = (filename.len() * 2) as u32;
                std::ptr::copy_nonoverlapping(
                    filename.as_ptr(),
                    buffer.as_mut_ptr().cast::<u8>().add(offset).cast::<u16>(),
                    filename.len(),
                );
            }
            if unsafe {
                SetFileInformationByHandle(
                    self.file.as_ref().unwrap().as_raw_handle(),
                    FileRenameInfo,
                    info.cast(),
                    length as u32,
                )
            } == 0
            {
                let code = match std::io::Error::last_os_error().raw_os_error() {
                    Some(80 | 183) => "resource_export_conflict",
                    _ => "resource_export_write_failed",
                };
                return Err(rejected(code));
            }
        }
        #[cfg(not(windows))]
        {
            fs::hard_link(&self.temporary, &self.destination.path)
                .map_err(|_| rejected("resource_export_conflict"))?;
            fs::remove_file(&self.temporary)
                .map_err(|_| rejected("resource_export_write_failed"))?;
        }
        self.published = true;
        Ok(())
    }
}
impl Drop for Staged {
    fn drop(&mut self) {
        self.file.take();
        if !self.published {
            let _ = fs::remove_file(&self.temporary);
        }
    }
}

#[cfg(test)]
mod tests;
