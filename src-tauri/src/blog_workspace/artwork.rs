//! Imports only locally rendered blog artwork. No caller-supplied filename,
//! arbitrary asset lookup, overwrite, or ability to write outside uploads.
use super::site::{self, Layout};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader, Limits};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Cursor, Read, Write},
    path::Path,
};

const INVALID: &str = "blog_image_invalid";
const MAX: usize = 8 * 1024 * 1024;
const PREFIX: &str = "data:image/png;base64,";

fn folder(layout: Layout) -> &'static str {
    match layout {
        Layout::Astro => "public/uploads",
        Layout::Hugo(_) => "static/uploads",
    }
}

fn validate(data: &[u8]) -> Result<(), String> {
    if data.len() > MAX || !data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err(INVALID.into());
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(4096);
    limits.max_image_height = Some(4096);
    limits.max_alloc = Some(64 * 1024 * 1024);
    let mut image = ImageReader::with_format(Cursor::new(data), ImageFormat::Png);
    image.limits(limits);
    image.decode().map_err(|_| INVALID)?;
    Ok(())
}

fn checked_bytes(root: &Path, relative: &str, hash: &str) -> Result<Vec<u8>, String> {
    let path = site::checked(root, relative, false)?;
    let file = fs::File::open(&path).map_err(|_| INVALID)?;
    let info = file.metadata().map_err(|_| INVALID)?;
    if !info.is_file() || info.len() > MAX as u64 {
        return Err(INVALID.into());
    }
    let mut data = Vec::new();
    file.take(MAX as u64 + 1)
        .read_to_end(&mut data)
        .map_err(|_| INVALID)?;
    if data.len() > MAX || format!("{:x}", Sha256::digest(&data)) != hash {
        return Err("blog_file_changed".into());
    }
    Ok(data)
}

pub(super) fn import(root: &Path, layout: Layout, uri: &str) -> Result<String, String> {
    let raw = uri
        .strip_prefix(PREFIX)
        .filter(|s| s.len() <= MAX.div_ceil(3) * 4)
        .ok_or(INVALID)?;
    let data = STANDARD.decode(raw).map_err(|_| INVALID)?;
    validate(&data)?;
    let hash = format!("{:x}", Sha256::digest(&data));
    let folder = folder(layout);
    let dir = site::checked(root, folder, true)?;
    fs::create_dir_all(&dir).map_err(|_| "blog_write_failed")?;
    let dir = site::checked(root, folder, false)?;
    let relative = format!("{folder}/{hash}.png");
    let dest = site::checked(root, &relative, true)?;
    if !dest.exists() {
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "blog_write_failed")?;
        tmp.write_all(&data).map_err(|_| "blog_write_failed")?;
        tmp.persist_noclobber(dest)
            .map_err(|_| "blog_write_failed")?;
    }
    checked_bytes(root, &relative, &hash)?;
    Ok(format!("/uploads/{hash}.png"))
}

pub(super) fn read(root: &Path, layout: Layout, path: &str) -> Result<String, String> {
    let hash = path
        .strip_prefix("/uploads/")
        .and_then(|s| s.strip_suffix(".png"))
        .filter(|s| {
            s.len() == 64
                && s.bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .ok_or(INVALID)?;
    let data = checked_bytes(root, &format!("{}/{hash}.png", folder(layout)), hash)?;
    validate(&data)?;
    Ok(format!("{PREFIX}{}", STANDARD.encode(data)))
}

#[cfg(test)]
mod tests {
    use super::*;
    const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    #[test]
    fn blog_art_roundtrip_and_collision() {
        let temp = tempfile::tempdir().unwrap();
        for layout in [Layout::Astro, Layout::Hugo("content/posts")] {
            let root = temp.path();
            let path = import(root, layout, PNG).unwrap();
            assert_eq!(import(root, layout, PNG).unwrap(), path);
            assert_eq!(read(root, layout, &path).unwrap(), PNG);
            let disk = root
                .join(folder(layout))
                .join(path.trim_start_matches("/uploads/"));
            fs::write(&disk, "changed").unwrap();
            assert!(read(root, layout, &path).is_err());
            assert!(import(root, layout, PNG).is_err());
            assert_eq!(fs::read(disk).unwrap(), b"changed");
        }
    }
    #[test]
    fn blog_art_refuses_paths_and_non_images() {
        let temp = tempfile::tempdir().unwrap();
        for value in [
            "data:image/png;base64,YWJj",
            "data:text/plain;base64,YWJj",
            "/uploads/../config.png",
        ] {
            assert!(import(temp.path(), Layout::Astro, value).is_err());
            assert!(read(temp.path(), Layout::Astro, value).is_err());
        }
        assert!(!temp.path().join("public").exists());
    }
}
