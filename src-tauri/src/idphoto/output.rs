//! The original layout engine and the local PNG route share this directory.
//! Never resolve a caller-provided path or create directories on a history read.
use super::files;
use cap_fs_ext::{FollowSymlinks, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use image::ImageFormat;
use std::io::{self, BufWriter, ErrorKind, Write};
use std::path::Path;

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
        dir = files::child(&dir, name)?;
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

fn is_sheet_name(name: &str) -> bool {
    // All Studio versions have used a UUID in simple (32 hex digit) format.
    let id = name
        .strip_prefix("idphoto-")
        .and_then(|s| s.strip_suffix(".png"));
    id.is_some_and(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
}

pub(crate) fn read(root: &Path, name: &str) -> io::Result<Vec<u8>> {
    if !is_sheet_name(name) {
        return Err(ErrorKind::InvalidInput.into());
    }
    let dir = directory(root, false)?;
    let bytes = files::read_regular(&dir, name)?;
    if image::guess_format(&bytes).ok() != Some(ImageFormat::Png) {
        return Err(ErrorKind::InvalidData.into());
    }
    Ok(bytes)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryItem {
    file_name: String,
    modified_at: Option<String>,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryPage {
    items: Vec<HistoryItem>,
    has_more: bool,
}

pub(crate) fn history(root: &Path, offset: usize) -> io::Result<HistoryPage> {
    const PAGE_SIZE: usize = 100;
    let dir = match directory(root, false) {
        Ok(dir) => dir,
        Err(error) if error.kind() == ErrorKind::NotFound => {
            return Ok(HistoryPage {
                items: Vec::new(),
                has_more: false,
            });
        }
        Err(error) => return Err(error),
    };
    let mut items = Vec::new();
    for entry in dir.entries()? {
        let entry = entry?;
        let Ok(file_name) = entry.file_name().into_string() else {
            continue;
        };
        if !is_sheet_name(&file_name) {
            continue;
        }
        let metadata = match dir.symlink_metadata(&file_name) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if files::verify_regular(&metadata).is_err() {
            continue;
        }
        let modified_at = metadata.modified().ok().map(|time| time.into_std());
        items.push((modified_at, file_name));
    }
    items.sort_unstable_by(|left, right| right.0.cmp(&left.0).then_with(|| left.1.cmp(&right.1)));
    let has_more = items.len() > offset.saturating_add(PAGE_SIZE);
    let items = items
        .into_iter()
        .skip(offset)
        .take(PAGE_SIZE)
        .map(|(modified_at, file_name)| HistoryItem {
            file_name,
            modified_at: modified_at
                .map(|time| chrono::DateTime::<chrono::Utc>::from(time).to_rfc3339()),
        })
        .collect();
    Ok(HistoryPage { items, has_more })
}

pub(crate) fn preview(root: &Path, file: &str) -> io::Result<Vec<u8>> {
    let original = read(root, file)?;
    let mut decoder = super::photo_decoder(&original, Some(ImageFormat::Png))
        .map_err(|_| ErrorKind::InvalidData)?;
    decoder.limits(super::photo_decode_limits());
    let thumbnail = decoder
        .decode()
        .map_err(|_| ErrorKind::InvalidData)?
        .thumbnail(360, 360);
    let mut png = std::io::Cursor::new(Vec::new());
    thumbnail
        .write_to(&mut png, ImageFormat::Png)
        .map_err(|_| ErrorKind::InvalidData)?;
    Ok(png.into_inner())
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
