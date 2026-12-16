use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde::{Deserialize, Serialize};

pub const MAX_INLINE_IMAGES: usize = 4;
pub const MAX_INLINE_BYTES: usize = 256 * 1024;

#[derive(Serialize, Deserialize)]
pub struct InlineImage {
    pub cid: String,
    pub src: String,
}

pub fn raster_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(&[0xff, 0xd8, 0xff]) {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

pub fn content_id(raw: &str) -> Option<&str> {
    let id = raw.trim().trim_start_matches('<').trim_end_matches('>');
    (id.len() <= 255
        && !id.is_empty()
        && !id.chars().any(|ch| {
            ch.is_whitespace() || ch.is_control() || matches!(ch, '<' | '>' | '"' | '\'')
        }))
    .then_some(id)
}

pub fn referenced(html_lowercase: &str, cid: &str) -> bool {
    let cid = cid.to_ascii_lowercase();
    let href = format!("cid:{cid}");
    let url_encoded = href.replace('@', "%40");
    [href, url_encoded].iter().any(|href| {
        html_lowercase.match_indices(href).any(|(idx, _)| {
            html_lowercase[idx + href.len()..]
                .chars()
                .next()
                .is_none_or(|ch| ch.is_whitespace() || matches!(ch, '"' | '\'' | '>'))
        })
    })
}

pub fn inline_image(cid: &str, media_type: &str, bytes: &[u8]) -> Option<InlineImage> {
    if bytes.len() > MAX_INLINE_BYTES {
        return None;
    }
    let mime = raster_type(bytes)?;
    if !mime.eq_ignore_ascii_case(media_type) {
        return None;
    }
    Some(InlineImage {
        cid: content_id(cid)?.to_owned(),
        src: format!("data:{mime};base64,{}", STANDARD.encode(bytes)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inline_images_allow_only_matching_raster_bytes_and_actual_cid_references() {
        let png = b"\x89PNG\r\n\x1a\n";
        assert_eq!(
            inline_image("<mail@example.test>", "image/png", png)
                .unwrap()
                .cid,
            "mail@example.test"
        );
        assert!(inline_image("image", "image/svg+xml", png).is_none());
        assert!(inline_image("image", "image/png", b"<svg></svg>").is_none());
        assert!(referenced(
            "<img src='cid:mail%40example.test'>",
            "Mail@example.test"
        ));
        assert!(!referenced(
            "<img src='cid:mail@example.test-other'>",
            "mail@example.test"
        ));
    }
}
