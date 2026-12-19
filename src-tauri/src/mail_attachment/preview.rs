use base64::{engine::general_purpose::STANDARD, Engine};
use image::{ImageFormat, ImageReader};
use serde_json::{json, Value};
use std::io::Cursor;

#[cfg(windows)]
mod pdf;

pub(crate) const LIMIT: u64 = 1024 * 1024;

#[derive(Clone, Copy)]
pub(crate) enum Format {
    Text,
    Png,
    Jpeg,
    #[cfg(windows)]
    Pdf,
}

impl Format {
    pub(crate) fn select(name: &str, size: u64) -> Result<Self, &'static str> {
        if size > LIMIT {
            return Err("mail_preview_too_large");
        }
        match name
            .rsplit_once('.')
            .map(|(_, ext)| ext.to_ascii_lowercase())
            .as_deref()
        {
            #[cfg(windows)]
            Some("pdf") => Ok(Self::Pdf),
            Some("txt") => Ok(Self::Text),
            Some("png") => Ok(Self::Png),
            Some("jpg" | "jpeg") => Ok(Self::Jpeg),
            _ => Err("mail_preview_unsupported"),
        }
    }

    #[cfg(test)]
    fn render(self, bytes: &[u8]) -> Result<Value, &'static str> {
        self.render_active(bytes, &tokio_util::sync::CancellationToken::new())
    }

    pub(crate) fn render_active(
        self,
        bytes: &[u8],
        stop: &tokio_util::sync::CancellationToken,
    ) -> Result<Value, &'static str> {
        if stop.is_cancelled() {
            return Err("mail_preview_cancelled");
        }
        if bytes.len() as u64 > LIMIT {
            return Err("mail_preview_too_large");
        }
        #[cfg(windows)]
        if matches!(self, Self::Pdf) {
            return pdf::render(bytes, stop);
        }
        if matches!(self, Self::Text) {
            let text = std::str::from_utf8(bytes).map_err(|_| "mail_preview_unsupported")?;
            if text
                .chars()
                .any(|ch| ch.is_control() && !matches!(ch, '\n' | '\r' | '\t'))
            {
                return Err("mail_preview_unsupported");
            }
            return Ok(json!({"kind":"text","text":text}));
        }
        let format = if matches!(self, Self::Png) {
            ImageFormat::Png
        } else {
            ImageFormat::Jpeg
        };
        let reader = || ImageReader::with_format(Cursor::new(bytes), format);
        let (width, height) = reader()
            .into_dimensions()
            .map_err(|_| "mail_preview_invalid")?;
        if width.max(height) > 4096 || u64::from(width) * u64::from(height) > 4_000_000 {
            return Err("mail_preview_too_large");
        }
        let decoded = reader().decode().map_err(|_| "mail_preview_invalid")?;
        let mut png = Cursor::new(Vec::new());
        let preview = if width.max(height) > 1024 {
            decoded.thumbnail(1024, 1024)
        } else {
            decoded
        };
        preview
            .write_to(&mut png, ImageFormat::Png)
            .map_err(|_| "mail_preview_invalid")?;
        Ok(json!({"kind":"image","png":STANDARD.encode(png.into_inner())}))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_is_returned_as_text_and_limits_apply_to_metadata_and_content() {
        assert_eq!(
            Format::Text.render(b"<script>literal</script>").unwrap()["kind"],
            "text"
        );
        assert!(Format::Text.render(b"x\0y").is_err());
        assert!(Format::Text.render(&vec![0; LIMIT as usize + 1]).is_err());
        assert!(Format::select("report.exe", 42).is_err());
        assert!(Format::select("image.svg", 42).is_err());
        assert!(Format::select("photo.jpg", LIMIT + 1).is_err());
        assert!(Format::Png.render(b"<svg/>").is_err());
    }

    #[test]
    fn preview_decodes_only_the_named_image_format_and_returns_a_new_png() {
        let image = image::RgbImage::from_pixel(3, 2, image::Rgb([255, 0, 0]));
        for (source, kind) in [
            (ImageFormat::Png, Format::Png),
            (ImageFormat::Jpeg, Format::Jpeg),
        ] {
            let mut original = Cursor::new(Vec::new());
            image.write_to(&mut original, source).unwrap();
            let preview = kind.render(original.get_ref()).unwrap();
            let data = STANDARD.decode(preview["png"].as_str().unwrap()).unwrap();
            assert_eq!(image::guess_format(&data).unwrap(), ImageFormat::Png);
        }
    }
}
