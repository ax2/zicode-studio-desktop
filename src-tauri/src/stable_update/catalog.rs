//! Only catalog requests negotiate compression. Installer bytes and digests
//! must stay exactly as delivered by the official release asset.
use super::{client, development_installable, installable, Candidate, Release};
use flate2::bufread::GzDecoder;
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, ACCEPT_ENCODING, CONTENT_ENCODING};
use std::{io::Read, time::Duration};

const API: &str = "https://api.github.com/repos/ax2/zicode-studio-desktop/releases";
const PAGE_LIMIT: usize = 8 * 1024 * 1024;
const TOO_LARGE: &str = "Official release metadata exceeds limit";
const INVALID: &str = "Invalid official release metadata";

fn is_gzip(headers: &HeaderMap) -> Result<bool, &'static str> {
    let mut encodings = headers.get_all(CONTENT_ENCODING).iter();
    let Some(value) = encodings.next() else {
        return Ok(false);
    };
    let encoding = value.to_str().map_err(|_| INVALID)?.trim();
    if encodings.next().is_some() {
        return Err(INVALID);
    }
    if encoding.eq_ignore_ascii_case("gzip") {
        Ok(true)
    } else if encoding.eq_ignore_ascii_case("identity") {
        Ok(false)
    } else {
        Err(INVALID)
    }
}

fn append_chunk(bytes: &mut Vec<u8>, chunk: &[u8]) -> Result<(), &'static str> {
    if chunk.len() > PAGE_LIMIT.saturating_sub(bytes.len()) {
        return Err(TOO_LARGE);
    }
    bytes.extend_from_slice(chunk);
    Ok(())
}

fn decode_page(bytes: Vec<u8>, compressed: bool) -> Result<Vec<Release>, &'static str> {
    let json = if compressed {
        // Read through the footer to verify the CRC. Reject trailing data, even
        // if the first member contains a complete, valid release list.
        let mut decoder = GzDecoder::new(bytes.as_slice());
        let mut decoded = Vec::new();
        decoder
            .by_ref()
            .take(PAGE_LIMIT as u64 + 1)
            .read_to_end(&mut decoded)
            .map_err(|_| INVALID)?;
        if decoded.len() > PAGE_LIMIT {
            return Err(TOO_LARGE);
        }
        if !decoder.into_inner().is_empty() {
            return Err(INVALID);
        }
        decoded
    } else {
        bytes
    };
    serde_json::from_slice(&json).map_err(|_| INVALID)
}

pub(super) async fn latest(
    current: &semver::Version,
) -> Result<Option<(Release, Candidate)>, String> {
    let client = client()?;
    let mut releases = Vec::new();
    for page in 1..=20 {
        let url = format!("{API}?per_page=100&page={page}");
        let response = client
            .get(&url)
            .header("Accept", "application/vnd.github+json")
            .header(ACCEPT_ENCODING, "gzip")
            .header("Cache-Control", "no-cache")
            .header("Pragma", "no-cache")
            .timeout(Duration::from_secs(25))
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|_| "Could not read the official GitHub releases")?;
        if response.url().as_str() != url {
            return Err("Unexpected release metadata source".into());
        }
        let more = response
            .headers()
            .get(reqwest::header::LINK)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|value| {
                value
                    .split(',')
                    .any(|part| part.trim_end().ends_with("rel=\"next\""))
            });
        let compressed = is_gzip(response.headers())?;
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| "Incomplete official release metadata")?;
            append_chunk(&mut bytes, &chunk)?;
        }
        releases.extend(decode_page(bytes, compressed)?);
        if !more {
            if cfg!(feature = "studio-development") {
                return development_installable(releases, current);
            }
            return installable(releases, current);
        }
    }
    Err("Official release catalog exceeds limit".into())
}

#[cfg(test)]
mod tests;
