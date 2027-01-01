use super::*;
use flate2::{write::GzEncoder, Compression};
use std::io::Write;

fn gzip(data: &[u8]) -> Vec<u8> {
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(data).unwrap();
    encoder.finish().unwrap()
}

#[test]
fn negotiates_only_a_single_known_encoding() {
    let mut headers = HeaderMap::new();
    assert_eq!(is_gzip(&headers), Ok(false));
    for (name, compressed) in [("identity", false), ("GZip", true)] {
        headers.insert(CONTENT_ENCODING, name.parse().unwrap());
        assert_eq!(is_gzip(&headers), Ok(compressed));
    }
    for name in ["br", "gzip, gzip", "gzip, identity", ""] {
        headers.insert(CONTENT_ENCODING, name.parse().unwrap());
        assert!(is_gzip(&headers).is_err());
    }
    headers.insert(CONTENT_ENCODING, "gzip".parse().unwrap());
    headers.append(CONTENT_ENCODING, "identity".parse().unwrap());
    assert!(is_gzip(&headers).is_err());
}

#[test]
fn plain_and_compressed_pages_preserve_the_same_installer_and_release_notes() {
    let data = r#"[{"tag_name":"v0.8.28","draft":false,"prerelease":false,"body":"更新说明",
      "assets":[{"name":"ZiCode.Studio.Desktop_0.8.28_x64-setup.exe","size":177,
      "browser_download_url":"https://github.com/ax2/zicode-studio-desktop/releases/download/v0.8.28/ZiCode.Studio.Desktop_0.8.28_x64-setup.exe",
      "digest":"sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210","state":"uploaded"}]}]"#;
    let current = semver::Version::new(0, 8, 27);
    let read = |body, compressed| {
        let page = decode_page(body, compressed).unwrap();
        let (release, candidate) = installable(page, &current).unwrap().unwrap();
        assert_eq!(release.body.as_deref(), Some("更新说明"));
        candidate
    };
    let plain = read(data.as_bytes().to_vec(), false);
    assert_eq!(plain.version, "0.8.28");
    assert_eq!(plain, read(gzip(data.as_bytes()), true));
    let without_digest = data.replace("sha256:", "missing:");
    let page = decode_page(gzip(without_digest.as_bytes()), true).unwrap();
    assert!(installable(page, &current).is_err());
}

#[test]
fn a_complete_json_prefix_does_not_hide_truncation_corruption_or_trailing_bytes() {
    let valid = gzip(b"[]");
    assert!(decode_page(valid.clone(), true).unwrap().is_empty());
    assert!(decode_page(valid.clone(), false).is_err());
    assert!(decode_page(b"[]".to_vec(), true).is_err());
    assert!(decode_page(gzip(b"{}"), true).is_err());
    let mut damaged = valid.clone();
    damaged[valid.len() - 8] ^= 1;
    assert!(decode_page(damaged, true).is_err());
    assert!(decode_page(valid[..valid.len() - 1].to_vec(), true).is_err());
    assert!(decode_page([valid.as_slice(), b"x"].concat(), true).is_err());
}

#[test]
fn bounds_received_and_inflated_bytes_independently() {
    let mut wire = vec![b' '; PAGE_LIMIT - 2];
    append_chunk(&mut wire, b"[]").unwrap();
    assert_eq!(append_chunk(&mut wire, b" "), Err(TOO_LARGE));
    assert!(decode_page(gzip(&wire), true).unwrap().is_empty());
    wire.push(b' ');
    assert_eq!(decode_page(gzip(&wire), true).err(), Some(TOO_LARGE));
}
