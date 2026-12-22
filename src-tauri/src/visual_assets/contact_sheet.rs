//! Render only library thumbnails. Neither paths nor client-supplied pixels enter the PNG.
use super::{commands::PREVIEWS, imports, preview::Owner};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, Rgba, RgbaImage};
use rusqlite::Connection;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    io::{Cursor, Write},
    path::Path,
};

const CELL: u32 = 256;
const HEIGHT: u32 = 288;
const LIMIT: usize = 16;
const FAILED: &str = "contact_sheet_failed";
const OCCUPIED: &str = "contact_sheet_exists";

// Fixed pixel glyphs keep numbering identical across machines without loading fonts.
fn number(out: &mut RgbaImage, n: usize, x: u32, y: u32) {
    const DIGITS: [[u8; 5]; 10] = [
        [7, 5, 5, 5, 7],
        [2, 6, 2, 2, 7],
        [7, 1, 7, 4, 7],
        [7, 1, 7, 1, 7],
        [5, 5, 7, 1, 1],
        [7, 4, 7, 1, 7],
        [7, 4, 7, 5, 7],
        [7, 1, 1, 1, 1],
        [7, 5, 7, 5, 7],
        [7, 5, 7, 1, 7],
    ];
    for (offset, digit) in [(0, n / 10), (16, n % 10)] {
        for row in 0..20 {
            for col in 0..12 {
                if DIGITS[digit][row as usize / 4] & (4 >> (col / 4)) != 0 {
                    out.put_pixel(x + offset + col, y + row, Rgba([25, 46, 79, 255]));
                }
            }
        }
    }
}

fn render(ids: &[i64], mut load: impl FnMut(i64) -> Option<RgbaImage>) -> Result<Vec<u8>, String> {
    if ids.is_empty()
        || ids.len() > LIMIT
        || ids
            .iter()
            .enumerate()
            .any(|(i, id)| *id <= 0 || ids[..i].contains(id))
    {
        return Err(FAILED.into());
    }
    let columns = (ids.len() as u32).min(4);
    let rows = (ids.len() as u32).div_ceil(columns);
    let mut out = RgbaImage::from_pixel(CELL * columns, HEIGHT * rows, Rgba([255, 255, 255, 255]));
    for (i, &id) in ids.iter().enumerate() {
        let input = load(id).ok_or_else(|| format!("contact_sheet_missing_{}", i + 1))?;
        let thumb = image::DynamicImage::ImageRgba8(input)
            .thumbnail(232, 232)
            .to_rgba8();
        let x = i as u32 % columns * CELL;
        let y = i as u32 / columns * HEIGHT;
        // Composite transparent previews against a light matte.
        for v in y + 12..y + 244 {
            for u in x + 12..x + 244 {
                out.put_pixel(u, v, Rgba([239, 243, 248, 255]));
            }
        }
        image::imageops::overlay(
            &mut out,
            &thumb,
            i64::from(x + (CELL - thumb.width()) / 2),
            i64::from(y + (CELL - thumb.height()) / 2),
        );
        number(&mut out, i + 1, x + 114, y + 256);
    }
    let mut png = Cursor::new(Vec::new());
    out.write_to(&mut png, ImageFormat::Png)
        .map_err(|_| FAILED)?;
    Ok(png.into_inner())
}

fn publish(path: &Path, bytes: &[u8], current: impl Fn() -> bool) -> Result<(), String> {
    let name = path.file_name().and_then(|s| s.to_str()).ok_or(FAILED)?;
    if !path.is_absolute() || name.contains(':') || !name.to_ascii_lowercase().ends_with(".png") {
        return Err(FAILED.into());
    }
    let (parent, _handles) =
        crate::windows_directory::hold(path.parent().ok_or(FAILED)?).map_err(|_| FAILED)?;
    let target = parent.join(name);
    if target.try_exists().map_err(|_| FAILED)? {
        return Err(OCCUPIED.into());
    }
    let mut tmp = tempfile::NamedTempFile::new_in(parent).map_err(|_| FAILED)?;
    tmp.write_all(bytes).map_err(|_| FAILED)?;
    tmp.as_file().sync_all().map_err(|_| FAILED)?;
    if !current() {
        return Err("visual_assets_window_changed".into());
    }
    tmp.persist_noclobber(target).map_err(|err| {
        if err.error.kind() == std::io::ErrorKind::AlreadyExists {
            OCCUPIED
        } else {
            FAILED
        }
    })?;
    Ok(())
}

pub(super) fn run(
    db: &Connection,
    root: &Path,
    owner: &Owner,
    library: &str,
    ids: &[i64],
    save: Option<(&Path, &str)>,
    current: impl Fn() -> bool,
) -> Result<Value, String> {
    let png = render(ids, |id| {
        if !current() {
            return None;
        }
        // A stale thumbnail must not mask a missing or modified original.
        // Live references are verified by Previews::read before every cache hit.
        if !super::reference_catalog::is_reference(db, id, 1).ok()?
            || super::reference_catalog::is_archived(db, id, 1).ok()?
        {
            imports::read_original(db, root, id, 1).ok()?;
        }
        let mut previews = PREVIEWS.lock().ok()?;
        let ticket = previews.issue(db, owner.clone(), library, id, 1).ok()?;
        let encoded = previews.read(db, root, owner, &ticket.handle).ok()?;
        let bytes = STANDARD.decode(encoded).ok()?;
        Some(
            image::load_from_memory_with_format(&bytes, ImageFormat::Png)
                .ok()?
                .into_rgba8(),
        )
    })?;
    if !current() {
        return Err("visual_assets_window_changed".into());
    }
    let digest = format!("{:x}", Sha256::digest(&png));
    if let Some((path, expected)) = save {
        if expected != digest {
            return Err("contact_sheet_changed".into());
        }
        publish(path, &png, current)?;
        return Ok(json!({"saved":true}));
    }
    Ok(json!({"digest":digest,"base64":STANDARD.encode(png)}))
}

#[cfg(test)]
#[path = "contact_sheet_tests.rs"]
mod tests;
