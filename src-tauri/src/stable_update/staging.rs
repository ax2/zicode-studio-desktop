//! Reuse a verified Windows installer across app restarts.
use super::Candidate;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Seek, SeekFrom},
    mem::size_of,
    os::windows::{fs::OpenOptionsExt, io::AsRawHandle},
    path::{Path, PathBuf},
};
use tokio::io::AsyncReadExt;
use windows_sys::Win32::Storage::FileSystem::{
    FileDispositionInfo, GetFileInformationByHandle, SetFileInformationByHandle,
    BY_HANDLE_FILE_INFORMATION, DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO,
    FILE_FLAG_OPEN_NO_RECALL, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
};

pub(super) struct Package {
    pub(super) path: PathBuf,
    identity: FileIdentity,
    _directory_handles: Vec<File>,
}

#[derive(PartialEq, Eq)]
struct FileIdentity {
    volume: u32,
    index: (u32, u32),
    created: (u32, u32),
}

fn file_identity(file: &File) -> io::Result<FileIdentity> {
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    // The open file handle and the output buffer are valid for this call.
    if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
        return Err(io::Error::last_os_error());
    }
    if !file.metadata()?.is_file()
        || info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0
        || info.nNumberOfLinks != 1
        || (info.nFileIndexHigh == 0 && info.nFileIndexLow == 0)
    {
        return Err(io::Error::other(
            "Expected a regular update package with one link",
        ));
    }
    Ok(FileIdentity {
        volume: info.dwVolumeSerialNumber,
        index: (info.nFileIndexHigh, info.nFileIndexLow),
        created: (
            info.ftCreationTime.dwHighDateTime,
            info.ftCreationTime.dwLowDateTime,
        ),
    })
}

fn options() -> OpenOptions {
    let mut options = OpenOptions::new();
    options
        .read(true)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL);
    options
}

fn exclusive() -> OpenOptions {
    let mut options = options();
    options
        .write(true)
        .access_mode(
            windows_sys::Win32::Foundation::GENERIC_READ
                | windows_sys::Win32::Foundation::GENERIC_WRITE
                | DELETE,
        )
        .share_mode(0);
    options
}

fn delete_by_handle(file: &File) -> io::Result<()> {
    let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
    // This is the validated open file, so a pathname replacement cannot be removed.
    if unsafe {
        SetFileInformationByHandle(
            file.as_raw_handle(),
            FileDispositionInfo,
            (&raw const disposition).cast(),
            size_of::<FILE_DISPOSITION_INFO>() as u32,
        )
    } == 0
    {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn path_for(dir: &Path, c: &Candidate) -> PathBuf {
    let mut digest = Sha256::new();
    digest.update(b"zicode.studio.stable-update.v1\0");
    digest.update(c.version.as_bytes());
    digest.update(b"\0");
    digest.update(c.url.as_bytes());
    digest.update(b"\0");
    digest.update(c.size.to_le_bytes());
    digest.update(c.sha.as_bytes());
    let mut bytes = [0; 16];
    bytes.copy_from_slice(&digest.finalize()[..16]);
    // Version 8 identifies this namespace independently of earlier random v4 names.
    let id = uuid::Builder::from_custom_bytes(bytes).into_uuid();
    dir.join(format!("candidate-{id}.exe"))
}

fn hold_directory(dir: &Path) -> io::Result<Vec<File>> {
    let parent = dir
        .parent()
        .ok_or_else(|| io::Error::other("No update directory parent"))?;
    let mut handles = crate::windows_directory::hold_exact(parent)?;
    match fs::create_dir(dir) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {}
        Err(error) => return Err(error),
    }
    handles.push(crate::windows_directory::open(dir, false)?);
    Ok(handles)
}

impl Package {
    pub(super) fn pin_for_handoff(&self, size: u64) -> Result<File, String> {
        let file = options()
            .share_mode(FILE_SHARE_READ)
            .open(&self.path)
            .map_err(|_| "Staged installer is missing or in use. Stage it again.")?;
        if file_identity(&file).ok().as_ref() != Some(&self.identity)
            || file.metadata().map(|meta| meta.len()).ok() != Some(size)
        {
            return Err("Staged installer changed. Stage it again.".into());
        }
        Ok(file)
    }

    pub(super) fn discard(&self) -> Result<(), String> {
        let file = match exclusive().open(&self.path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(_) => return Err("Cannot remove staged installer while it is in use".into()),
        };
        let identity = file_identity(&file).map_err(|_| "Cannot identify the staged installer")?;
        if identity != self.identity {
            return Ok(());
        }
        delete_by_handle(&file).map_err(|_| "Cannot remove staged installer".into())
    }
}

struct Pending {
    file: File,
    identity: FileIdentity,
    discard_on_drop: bool,
}

impl Pending {
    fn open(path: &Path) -> Result<Self, String> {
        let (file, created) = match exclusive().create_new(true).open(path) {
            Ok(file) => (file, true),
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => (
                exclusive()
                    .open(path)
                    .map_err(|_| "Staged installer is in use or cannot be opened")?,
                false,
            ),
            Err(_) => return Err("Cannot create installer file".into()),
        };
        let identity = file_identity(&file).map_err(|_| "Unsafe staged installer path")?;
        Ok(Self {
            file,
            identity,
            discard_on_drop: created,
        })
    }

    fn stream(&self) -> Result<tokio::fs::File, String> {
        self.file
            .try_clone()
            .map(tokio::fs::File::from_std)
            .map_err(|_| "Cannot read or write the staged installer".into())
    }

    async fn matches(&self, c: &Candidate) -> Result<bool, String> {
        if self.discard_on_drop
            || self
                .file
                .metadata()
                .map_err(|_| "Cannot read installer length")?
                .len()
                != c.size
        {
            return Ok(false);
        }
        let mut reader = self.stream()?;
        let mut digest = Sha256::new();
        let mut buffer = vec![0; 64 * 1024];
        loop {
            let count = reader
                .read(&mut buffer)
                .await
                .map_err(|_| "Cannot verify staged installer")?;
            if count == 0 {
                return Ok(format!("{:x}", digest.finalize()) == c.sha);
            }
            digest.update(&buffer[..count]);
        }
    }

    fn reset(&mut self) -> Result<(), String> {
        self.file
            .set_len(0)
            .map_err(|_| "Cannot replace an incomplete installer")?;
        self.discard_on_drop = true;
        self.file
            .seek(SeekFrom::Start(0))
            .map_err(|_| "Cannot reset installer stream")?;
        Ok(())
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        if self.discard_on_drop {
            let _ = delete_by_handle(&self.file);
        }
    }
}

pub(super) async fn prepare(
    dir: &Path,
    c: &Candidate,
    mut on_verify: impl FnMut(),
    fetch: impl AsyncFnOnce(tokio::fs::File) -> Result<(), String>,
) -> Result<Package, String> {
    let directory_handles =
        hold_directory(dir).map_err(|_| "Cannot open the managed update directory")?;
    let path = path_for(dir, c);
    let mut pending = Pending::open(&path)?;
    if !pending.discard_on_drop {
        on_verify();
    }
    if !pending.matches(c).await? {
        if !pending.discard_on_drop {
            pending.reset()?;
        }
        fetch(pending.stream()?).await?;
    }
    let identity = file_identity(&pending.file).map_err(|_| "Staged installer identity changed")?;
    if identity != pending.identity {
        return Err("Staged installer identity changed".into());
    }
    pending.discard_on_drop = false;
    Ok(Package {
        path,
        identity,
        _directory_handles: directory_handles,
    })
}

#[cfg(test)]
mod tests;
