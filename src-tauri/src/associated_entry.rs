//! File and protocol associations using explicit, single-value native launch requests.
use std::ffi::OsStr;
use std::fs::File;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum Association {
    WebUrl(String),
    WebFile(PathBuf),
    WebShortcut(PathBuf),
    Pdf(PathBuf),
    NotesBackup(PathBuf),
    NotesText(PathBuf),
}

impl Association {
    pub(crate) fn parse(kind: &str, value: &OsStr) -> Result<Self, String> {
        if !cfg!(windows) {
            return Err("Desktop file associations are available on Windows only".into());
        }
        if kind == "web-url" {
            return public_url(value.to_str().ok_or("Invalid website address")?).map(Self::WebUrl);
        }
        let path = Path::new(value);
        validate_file_name(path, kind)?;
        let path = selected_path(path)?;
        match kind {
            "web-file" => Ok(Self::WebFile(path)),
            "web-shortcut" => Ok(Self::WebShortcut(path)),
            "pdf" => Ok(Self::Pdf(path)),
            "notes-backup" => Ok(Self::NotesBackup(path)),
            "notes-text" => Ok(Self::NotesText(path)),
            _ => Err("Unsupported file association".into()),
        }
    }

    pub(crate) fn mode(&self) -> &'static str {
        match self {
            Self::WebUrl(_) => "web-url",
            Self::WebFile(_) => "web-file",
            Self::WebShortcut(_) => "web-shortcut",
            Self::Pdf(_) => "pdf",
            Self::NotesBackup(_) => "notes-backup",
            Self::NotesText(_) => "notes-text",
        }
    }

    pub(crate) fn into_payload(self) -> Result<Vec<u8>, String> {
        let mode = self.mode();
        let (name, url, bytes) = match self {
            Self::WebUrl(url) => (None, Some(url), Vec::new()),
            Self::WebShortcut(path) => (
                None,
                Some(shortcut_url(&read_file(&path, 16 * 1024)?)?),
                Vec::new(),
            ),
            Self::WebFile(path) | Self::NotesBackup(path) | Self::NotesText(path) => {
                let name = path
                    .file_name()
                    .and_then(OsStr::to_str)
                    .ok_or("Invalid file name")?;
                let limit = (if mode == "notes-backup" { 70 } else { 1 }) * 1024 * 1024;
                (Some(name.to_owned()), None, read_file(&path, limit)?)
            }
            Self::Pdf(_) => return Err("Open the associated PDF from the browser".into()),
        };
        // A length-prefixed header avoids JSON expansion of large backup file bytes.
        let header =
            serde_json::to_vec(&serde_json::json!({ "kind": mode, "name": name, "url": url }))
                .map_err(|_| "Could not prepare desktop file data")?;
        let mut payload = Vec::with_capacity(4 + header.len() + bytes.len());
        payload.extend_from_slice(&(header.len() as u32).to_le_bytes());
        payload.extend(header);
        payload.extend(bytes);
        Ok(payload)
    }
}

fn validate_file_name(path: &Path, kind: &str) -> Result<(), String> {
    let name = path
        .file_name()
        .and_then(OsStr::to_str)
        .ok_or("Invalid file name")?
        .to_ascii_lowercase();
    let extension = name.rsplit_once('.').map(|(_, extension)| extension);
    let matches = match kind {
        "web-file" => matches!(extension, Some("htm" | "html")),
        "web-shortcut" => extension == Some("url"),
        "pdf" => extension == Some("pdf"),
        "notes-backup" => {
            extension == Some("zicode-notes")
                || name.ends_with(".zicode-notes.json")
                || (name.starts_with("zicode-notes-all-") && extension == Some("json"))
        }
        "notes-text" => matches!(extension, Some("txt" | "md" | "markdown")),
        _ => false,
    };
    if matches {
        Ok(())
    } else {
        Err("File does not match its desktop association".into())
    }
}

fn public_url(value: &str) -> Result<String, String> {
    if value.len() > 16 * 1024 || value.chars().any(char::is_control) {
        return Err("Invalid website address".into());
    }
    #[cfg(windows)]
    if let Some(url) = crate::browser::associated_web_url(value) {
        return Ok(url);
    }
    Err("Choose a public HTTP or HTTPS address".into())
}

fn shortcut_url(bytes: &[u8]) -> Result<String, String> {
    let error = "Invalid Internet Shortcut";
    let text = if let Some(wide) = bytes.strip_prefix(&[0xff, 0xfe]) {
        let (chunks, remainder) = wide.as_chunks::<2>();
        if !remainder.is_empty() {
            return Err(error.into());
        }
        String::from_utf16(
            &chunks
                .iter().copied().map(u16::from_le_bytes)
                .collect::<Vec<_>>(),
        )
        .map_err(|_| error)?
    } else {
        std::str::from_utf8(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
            .map_err(|_| error)?
            .to_owned()
    };
    let mut internet_shortcut = false;
    let mut url = None;
    for line in text.lines().map(str::trim) {
        if line.starts_with('[') {
            internet_shortcut = line.eq_ignore_ascii_case("[InternetShortcut]");
            continue;
        }
        let entry = line.split_once('=').filter(|(key, _)| {
            internet_shortcut && key.trim().eq_ignore_ascii_case("URL")
        });
        if entry.is_some_and(|(_, value)| url.replace(value.trim()).is_some()) {
            return Err(error.into());
        }
    }
    public_url(url.ok_or(error)?)
}

fn selected_path(path: &Path) -> Result<PathBuf, String> {
    if path.components().any(|component| match component {
        Component::ParentDir => true,
        Component::Normal(part) => part.to_str().is_none_or(|part| {
            part.ends_with(['.', ' '])
                || crate::portable_path::reserved_windows_device_name(part)
                || part
                    .chars()
                    .any(|c| c.is_control() || matches!(c, ':' | '?' | '*'))
        }),
        _ => false,
    }) {
        return Err("Invalid desktop file path".into());
    }
    #[cfg(windows)]
    {
        use std::path::Prefix;
        use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
        let Some(Component::Prefix(prefix)) = path.components().next() else {
            return Err("Choose a local drive file".into());
        };
        let (Prefix::Disk(drive) | Prefix::VerbatimDisk(drive)) = prefix.kind() else {
            return Err("Choose a local drive file".into());
        };
        let volume = [drive as u16, b':' as u16, b'\\' as u16, 0];
        if !matches!(unsafe { GetDriveTypeW(volume.as_ptr()) }, 2 | 3 | 5 | 6) {
            return Err("Choose a local drive file".into());
        }
    }
    super::explorer_entry::local_file(path.to_path_buf())
}

pub(crate) fn open_verified(path: &Path) -> Result<File, String> {
    let path = selected_path(path)?;
    let unavailable = "Could not open the associated file";
    #[cfg(windows)]
    let file = {
        use std::os::windows::{
            fs::{MetadataExt, OpenOptionsExt},
            io::AsRawHandle,
        };
        use windows_sys::Win32::Storage::FileSystem::{
            GetFinalPathNameByHandleW, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_NO_RECALL,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_READ,
        };
        let file = std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL)
            .open(&path)
            .map_err(|_| unavailable)?;
        let mut name = vec![0u16; 32768];
        let length = unsafe {
            GetFinalPathNameByHandleW(
                file.as_raw_handle(),
                name.as_mut_ptr(),
                name.len() as u32,
                0,
            )
        } as usize;
        if length == 0
            || length >= name.len()
            || Path::new(&String::from_utf16(&name[..length]).map_err(|_| unavailable)?) != path
            || file.metadata().map_err(|_| unavailable)?.file_attributes()
                & FILE_ATTRIBUTE_REPARSE_POINT
                != 0
        {
            return Err(unavailable.into());
        }
        file
    };
    #[cfg(not(windows))]
    let file = File::open(path).map_err(|_| unavailable)?;
    if !file.metadata().map_err(|_| unavailable)?.is_file() {
        return Err(unavailable.into());
    }
    Ok(file)
}

pub(crate) fn read_file(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let file = open_verified(path)?;
    if file
        .metadata()
        .map_err(|_| "Could not measure the associated file")?
        .len()
        > limit as u64
    {
        return Err("Associated file exceeds the size limit".into());
    }
    let mut bytes = Vec::new();
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Could not read the associated file")?;
    if bytes.len() > limit {
        return Err("Associated file exceeds the size limit".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(windows)]
    #[test]
    fn pdf_drop_reads_only_bounded_regular_files() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("旅行 笔记.md");
        let bytes = "中文  空格".as_bytes();
        std::fs::write(&file, bytes).unwrap();
        assert_eq!(read_file(&file, bytes.len()).unwrap(), bytes);
        assert!(read_file(&file, bytes.len() - 1).is_err());
        assert!(read_file(dir.path(), 1024).is_err());
    }

    #[test]
    fn rejects_unrecognized_file_kinds_and_generic_json() {
        for (filename, kind) in [
            ("backup.json", "notes-backup"),
            ("notes.txt", "pdf"),
            ("site.html", "notes-text"),
        ] {
            assert!(validate_file_name(Path::new(filename), kind).is_err());
        }
        for filename in [
            "backup.ZICODE-NOTES",
            "book.zicode-notes.json",
            "zicode-notes-all-1.json",
        ] {
            assert!(validate_file_name(Path::new(filename), "notes-backup").is_ok());
        }
    }

    #[cfg(windows)]
    #[test]
    fn shortcuts_accept_only_one_public_url_in_the_shortcut_section() {
        let text = "[InternetShortcut]\r\nURL=https://example.org/?a=b\r\nIconFile=C:\\foreign\r\n";
        assert_eq!(
            shortcut_url(text.as_bytes()).unwrap(),
            "https://example.org/?a=b"
        );
        let wide = [0xff, 0xfe]
            .into_iter()
            .chain(text.encode_utf16().flat_map(u16::to_le_bytes))
            .collect::<Vec<_>>();
        assert_eq!(shortcut_url(&wide).unwrap(), "https://example.org/?a=b");
        for input in [
            "[Other]\nURL=https://example.org/",
            "[InternetShortcut]\nURL=javascript:alert(1)",
            "[InternetShortcut]\nURL=http://localhost/",
            "[InternetShortcut]\nURL=https://example.org/\nURL=https://example.org/another",
            "[InternetShortcut]\nURL=https://user@example.org/",
        ] {
            assert!(shortcut_url(input.as_bytes()).is_err(), "{input}");
        }
    }
}
