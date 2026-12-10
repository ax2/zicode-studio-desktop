//! Bound replacement of a confirmed JSON destination on a transactional NTFS volume.
use super::*;
use std::io::Seek;
use std::os::windows::{
    ffi::OsStrExt,
    fs::{MetadataExt, OpenOptionsExt},
    io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use std::ptr::{null, null_mut};
use windows_sys::Win32::{
    Foundation::{GENERIC_READ, GENERIC_WRITE, INVALID_HANDLE_VALUE},
    Storage::FileSystem::*,
    System::SystemServices::FILE_SUPPORTS_TRANSACTIONS,
};

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Target {
    object: local_file::files::FileObjectId,
    bytes: u64,
    digest: [u8; 32],
}

impl Target {
    pub(super) fn is_original(&self, originals: &[local_file::files::FileObjectId]) -> bool {
        originals.contains(&self.object)
    }
}

fn unsupported() -> ApiError {
    rejected("resource_export_replace_unavailable")
}

fn target(file: &mut File) -> Result<Target, ApiError> {
    let metadata = file.metadata().map_err(|_| unsupported())?;
    let limit = crate::plugin_resource_execution::json_transform::MAX_OUTPUT as u64;
    if !metadata.is_file()
        || metadata.len() > limit
        || metadata.file_attributes()
            & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_OFFLINE | FILE_ATTRIBUTE_ENCRYPTED)
            != 0
    {
        return Err(unsupported());
    }
    let handle = file.as_raw_handle();
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    let mut flags = 0;
    // The handle refers to a regular local file and all output buffers live for the call.
    let available = unsafe {
        GetFileInformationByHandle(handle, &mut info) != 0
            && GetVolumeInformationByHandleW(
                handle,
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                &mut flags,
                null_mut(),
                0,
            ) != 0
    };
    if !available || info.nNumberOfLinks != 1 || flags & FILE_SUPPORTS_TRANSACTIONS == 0 {
        return Err(unsupported());
    }
    let object = local_file::files::object_id(file).ok_or_else(unsupported)?;
    let mut hash = Sha256::new();
    let mut reader = file.take(limit + 1);
    let mut buffer = [0; 65536];
    let mut bytes = 0;
    loop {
        let n = reader.read(&mut buffer).map_err(|_| unsupported())?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        hash.update(&buffer[..n]);
    }
    if bytes != metadata.len() {
        return Err(rejected("resource_export_destination_changed"));
    }
    Ok(Target {
        object,
        bytes,
        digest: hash.finalize().into(),
    })
}

pub(super) fn inspect(path: &Path) -> Result<Target, ApiError> {
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL)
        .open(path)
        .map_err(|_| unsupported())?;
    target(&mut file)
}

struct Transaction {
    handle: OwnedHandle,
    committed: bool,
}

impl Drop for Transaction {
    fn drop(&mut self) {
        // Also releases an uncommitted writer if authority checks or staging fail.
        if !self.committed {
            unsafe { RollbackTransaction(self.handle.as_raw_handle()) };
        }
    }
}

pub(in crate::host_server::plugin_resources) struct Replacement {
    file: Option<File>,
    transaction: Transaction,
    _parent: Parent,
}

impl Replacement {
    pub(super) fn new(
        destination: &Destination,
        expected: &Target,
        chunks: &[Arc<[u8]>],
        size: usize,
        version: &str,
    ) -> Result<Self, ApiError> {
        let parent = destination.lock()?;
        // A bounded transaction keeps its write lock until commit or rollback.
        let transaction =
            unsafe { CreateTransaction(null_mut(), null_mut(), 0, 0, 0, 15000, null()) };
        if transaction == INVALID_HANDLE_VALUE || transaction.is_null() {
            return Err(unsupported());
        }
        let transaction = Transaction {
            handle: unsafe { OwnedHandle::from_raw_handle(transaction) },
            committed: false,
        };
        let mut path: Vec<u16> = destination.path.as_os_str().encode_wide().collect();
        path.push(0);
        // Open the exact existing name without truncation or following a reparse point.
        let raw = unsafe {
            CreateFileTransactedW(
                path.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL,
                null_mut(),
                transaction.handle.as_raw_handle(),
                null(),
                null(),
            )
        };
        if raw == INVALID_HANDLE_VALUE || raw.is_null() {
            return Err(rejected("resource_export_destination_changed"));
        }
        let mut file = unsafe { File::from_raw_handle(raw) };
        if &target(&mut file)? != expected {
            return Err(rejected("resource_export_destination_changed"));
        }
        file.rewind()
            .map_err(|_| rejected("resource_export_write_failed"))?;
        file.set_len(0)
            .map_err(|_| rejected("resource_export_write_failed"))?;
        write_verified_chunks(&mut file, chunks, size, version)?;
        Ok(Self {
            file: Some(file),
            transaction,
            _parent: parent,
        })
    }

    pub(super) fn publish(mut self) -> Result<(), ApiError> {
        self.file.take();
        if unsafe { CommitTransaction(self.transaction.handle.as_raw_handle()) } == 0 {
            return Err(rejected("resource_export_write_failed"));
        }
        self.transaction.committed = true;
        Ok(())
    }
}
