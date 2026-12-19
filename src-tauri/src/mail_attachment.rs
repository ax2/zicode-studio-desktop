use std::{
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

pub(crate) mod batch;
pub(crate) mod cancellation;
pub(crate) mod selection;
pub(crate) mod preview;

#[cfg(windows)]
use crate::browser::download_filename;
#[cfg(not(windows))]
#[path = "download_filename.rs"]
mod names;
#[cfg(not(windows))]
use names::filename as download_filename;

pub(super) enum ReadTarget {
    Save(Destination),
    Preview(preview::Format, tokio_util::sync::CancellationToken),
}

impl ReadTarget {
    pub(super) fn verify(&self) -> Result<(), &'static str> {
        match self {
            Self::Save(target) => target.verify(),
            Self::Preview(..) => Ok(()),
        }
    }
    pub(super) fn present(&self, bytes: &[u8]) -> Result<serde_json::Value, &'static str> {
        match self {
            Self::Save(target) => {
                save(target.path(), bytes)?;
                Ok(serde_json::json!({"saved": true}))
            }
            Self::Preview(format, stop) => format.render_active(bytes, stop),
        }
    }
    pub(super) fn complete(self) {
        if let Self::Save(target) = self { target.complete(); }
    }
}

pub(super) enum Destination {
    Single(PathBuf),
    Batch(batch::Claim),
}

impl Destination {
    pub(super) fn path(&self) -> &Path {
        match self {
            Self::Single(path) => path,
            Self::Batch(claim) => claim.path(),
        }
    }

    pub(super) fn verify(&self) -> Result<(), &'static str> {
        match self {
            Self::Single(_) => Ok(()),
            Self::Batch(claim) => claim.verify(),
        }
    }

    pub(super) fn complete(self) {
        if let Self::Batch(claim) = self {
            claim.complete();
        }
    }
}

pub(super) fn destination(
    window: &WebviewWindow,
    workspace: &str,
    name: &str,
    selection: &str,
    batch: Option<batch::BatchTarget>,
) -> Result<Option<Destination>, &'static str> {
    if let Some(batch) = batch {
        return batch::Claim::acquire(batch, window.label(), workspace, name, selection)
            .map(Destination::Batch)
            .map(Some);
    }
    choose(window, name).map(|picked| picked.map(Destination::Single))
}

pub fn choose(window: &WebviewWindow, name: &str) -> Result<Option<PathBuf>, &'static str> {
    let Some(picked) = window
        .app_handle()
        .dialog()
        .file()
        .set_parent(window)
        .set_file_name(download_filename(name))
        .blocking_save_file()
    else {
        return Ok(None);
    };
    let path = picked
        .into_path()
        .map_err(|_| "mail_attachment_save_failed")?;
    if path
        .try_exists()
        .map_err(|_| "mail_attachment_save_failed")?
    {
        return Err("mail_attachment_exists");
    }
    Ok(Some(path))
}

pub fn save(path: &Path, bytes: &[u8]) -> Result<(), &'static str> {
    let mut file =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("mail_attachment_save_failed")?)
            .map_err(|_| "mail_attachment_save_failed")?;
    file.write_all(bytes)
        .and_then(|_| file.as_file().sync_all())
        .map_err(|_| "mail_attachment_save_failed")?;
    file.persist_noclobber(path).map_err(|error| {
        if error.error.kind() == std::io::ErrorKind::AlreadyExists {
            "mail_attachment_exists"
        } else {
            "mail_attachment_save_failed"
        }
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn save_preserves_existing_bytes_and_commits_a_complete_new_file() {
        let directory = tempfile::tempdir().unwrap();
        let destination = directory.path().join("proof.bin");
        save(&destination, &[0, 255, 17]).unwrap();
        assert_eq!(save(&destination, b"second"), Err("mail_attachment_exists"));
        assert_eq!(std::fs::read(destination).unwrap(), [0, 255, 17]);
        assert_eq!(directory.path().read_dir().unwrap().count(), 1);
    }
}
