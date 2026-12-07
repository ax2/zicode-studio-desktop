//! The original layout engine and the local PNG route share this directory.
//! Never resolve a caller-provided path or create directories on a history read.
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, Metadata, OpenOptions, OpenOptionsExt};
use image::ImageFormat;
use std::io::{self, BufWriter, ErrorKind, Read, Write};
use std::path::Path;

// The largest supported sheet is A4 at 300 dpi (under 35 MB of raw RGBA).
const MAX_PNG: u64 = 64 * 1024 * 1024;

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

fn directory(root: &Path, create: bool) -> io::Result<Dir> {
    let mut dir = Dir::open_ambient_dir(root, cap_std::ambient_authority())?;
    for name in [".zicode", "idphoto"] {
        if create {
            if let Err(error) = dir.create_dir(name) {
                if error.kind() != ErrorKind::AlreadyExists {
                    return Err(error);
                }
            }
        }
        reject_link(&dir.symlink_metadata(name)?)?;
        dir = dir.open_dir_nofollow(name)?;
        reject_link(&dir.dir_metadata()?)?;
    }
    Ok(dir)
}

pub(super) fn save(root: &Path, sheet: &image::RgbaImage) -> Result<String, String> {
    let dir =
        directory(root, true).map_err(|error| format!("Cannot open idphoto directory: {error}"))?;
    let name = format!("idphoto-{}.png", uuid::Uuid::new_v4().simple());
    let mut options = OpenOptions::new();
    options
        .write(true)
        .create_new(true)
        .follow(FollowSymlinks::No);
    let file = dir
        .open_with(&name, &options)
        .map_err(|error| format!("Cannot create idphoto sheet: {error}"))?;
    let mut writer = BufWriter::new(file);
    let result = sheet
        .write_to(&mut writer, ImageFormat::Png)
        .and_then(|()| writer.flush().map_err(image::ImageError::IoError));
    drop(writer);
    if let Err(error) = result {
        let _ = dir.remove_file(&name);
        return Err(format!("Cannot save idphoto sheet: {error}"));
    }
    Ok(name)
}

pub(crate) fn read(root: &Path, name: &str) -> io::Result<Vec<u8>> {
    // All Studio versions have used a UUID in simple (32 hex digit) format.
    let id = name
        .strip_prefix("idphoto-")
        .and_then(|s| s.strip_suffix(".png"));
    if !id.is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let dir = directory(root, false)?;
    let mut options = OpenOptions::new();
    options.read(true).follow(FollowSymlinks::No);
    #[cfg(windows)]
    options.share_mode(windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ);
    #[cfg(unix)]
    options.custom_flags(libc::O_NONBLOCK);
    let file = dir.open_with(name, &options)?;
    let metadata = file.metadata()?;
    reject_link(&metadata)?;
    if !metadata.is_file() || metadata.nlink() != 1 || metadata.len() > MAX_PNG {
        return Err(ErrorKind::InvalidData.into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_PNG + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_PNG || image::guess_format(&bytes).ok() != Some(ImageFormat::Png) {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    const LEGACY: &str = "idphoto-deadbeef12344abc9876543210abcdef.png";

    #[test]
    fn legacy_sheet_round_trips_without_modifying_or_creating_history() {
        let root = tempfile::tempdir().unwrap();
        assert!(read(root.path(), LEGACY).is_err());
        assert!(!root.path().join(".zicode").exists());
        let history = root.path().join(".zicode/idphoto");
        fs::create_dir_all(&history).unwrap();
        let path = history.join(LEGACY);
        image::RgbaImage::new(16, 24).save(&path).unwrap();
        let before = fs::read(&path).unwrap();
        assert_eq!(read(root.path(), LEGACY).unwrap(), before);
        let new = save(root.path(), &image::RgbaImage::new(32, 32)).unwrap();
        assert_ne!(new, LEGACY);
        assert_eq!(read(root.path(), LEGACY).unwrap(), before);
        assert_eq!(fs::read(path).unwrap(), before);
    }

    #[test]
    fn invalid_identifiers_and_non_png_records_are_rejected() {
        let root = tempfile::tempdir().unwrap();
        for invalid in [
            "",
            "idphoto-test.png",
            "idphoto-0000000000000000000000000000000x.png",
            "other.png",
        ] {
            assert_eq!(
                read(root.path(), invalid).unwrap_err().kind(),
                ErrorKind::InvalidInput
            );
        }
        let history = root.path().join(".zicode/idphoto");
        fs::create_dir_all(&history).unwrap();
        let path = history.join(LEGACY);
        fs::write(&path, b"not a PNG").unwrap();
        assert!(read(root.path(), LEGACY).is_err());
        image::RgbaImage::new(2, 2).save(&path).unwrap();
        fs::hard_link(&path, history.join("duplicate.png")).unwrap();
        assert!(read(root.path(), LEGACY).is_err());
    }

    #[test]
    fn refuses_linked_history_on_read_and_export() {
        let root = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let link = root.path().join(".zicode");
        #[cfg(windows)]
        {
            let result = crate::process_command::new_command("cmd.exe")
                .args(["/D", "/C", "mklink", "/J"])
                .arg(&link)
                .arg(destination.path())
                .output()
                .unwrap();
            assert!(result.status.success());
        }
        #[cfg(unix)]
        std::os::unix::fs::symlink(destination.path(), &link).unwrap();
        assert_eq!(
            read(root.path(), LEGACY).unwrap_err().kind(),
            ErrorKind::InvalidData
        );
        assert!(save(root.path(), &image::RgbaImage::new(2, 2)).is_err());
        assert_eq!(fs::read_dir(destination.path()).unwrap().count(), 0);
    }
}
