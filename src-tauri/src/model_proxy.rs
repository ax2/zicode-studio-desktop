//! Explicit HTTP proxy settings for model traffic, scoped to the Studio profile.

use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{ErrorKind, Read, Write};
use std::path::Path;

const FILE_NAME: &str = "model-proxy.json";
const SCHEMA_VERSION: u32 = 1;
const MAX_PROXY_LEN: usize = 512;
const MAX_DOCUMENT_LEN: u64 = 2048;
const INVALID: &str = "model_proxy_invalid";
const UNAVAILABLE: &str = "model_proxy_unavailable";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Settings {
    schema_version: u32,
    proxy_url: Option<String>,
}

fn normalize(proxy: &str) -> Result<String, String> {
    let proxy = proxy.trim();
    let authority = proxy
        .get(7..)
        .filter(|_| proxy[..7].eq_ignore_ascii_case("http://"))
        .ok_or(INVALID)?;
    let authority = authority.strip_suffix('/').unwrap_or(authority);
    if proxy.len() > MAX_PROXY_LEN
        || authority.is_empty()
        || authority.contains(['/', '\\', '@', '?', '#'])
        || authority
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(INVALID.into());
    }
    let url = reqwest::Url::parse(proxy).map_err(|_| INVALID)?;
    if url.scheme() != "http"
        || url.host_str().is_none()
        || url.port() == Some(0)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(INVALID.into());
    }
    Ok(url.origin().ascii_serialization())
}

fn check_file(path: &Path) -> Result<bool, String> {
    match fs::symlink_metadata(path) {
        Ok(info) if info.is_file() => Ok(true),
        Ok(_) => Err(UNAVAILABLE.into()),
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(_) => Err(UNAVAILABLE.into()),
    }
}

fn read(root: &Path) -> Result<Option<String>, String> {
    let path = root.join(FILE_NAME);
    if !check_file(&path)? {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    File::open(path)
        .map_err(|_| UNAVAILABLE)?
        .take(MAX_DOCUMENT_LEN + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| UNAVAILABLE)?;
    if bytes.len() as u64 > MAX_DOCUMENT_LEN {
        return Err(INVALID.into());
    }
    let settings: Settings = serde_json::from_slice(&bytes).map_err(|_| INVALID)?;
    if settings.schema_version != SCHEMA_VERSION {
        return Err(INVALID.into());
    }
    settings.proxy_url.as_deref().map(normalize).transpose()
}

fn write(root: &Path, proxy_url: Option<String>) -> Result<Option<String>, String> {
    let proxy_url = proxy_url.as_deref().map(normalize).transpose()?;
    fs::create_dir_all(root).map_err(|_| UNAVAILABLE)?;
    let path = root.join(FILE_NAME);
    check_file(&path)?;
    let settings = Settings {
        schema_version: SCHEMA_VERSION,
        proxy_url,
    };
    let mut staged = tempfile::NamedTempFile::new_in(root).map_err(|_| UNAVAILABLE)?;
    serde_json::to_writer(staged.as_file_mut(), &settings).map_err(|_| UNAVAILABLE)?;
    staged.write_all(b"\n").map_err(|_| UNAVAILABLE)?;
    staged.as_file().sync_all().map_err(|_| UNAVAILABLE)?;
    staged.persist(path).map_err(|_| UNAVAILABLE)?;
    Ok(settings.proxy_url)
}

pub(crate) fn configured() -> Result<Option<String>, String> {
    read(&crate::app_paths::system_root().map_err(|_| UNAVAILABLE)?)
}

#[tauri::command]
pub(crate) fn desktop_model_proxy_get(
    window: tauri::WebviewWindow,
) -> Result<Option<String>, String> {
    crate::require_workspace_window(&window).map_err(|_| UNAVAILABLE)?;
    configured()
}

#[tauri::command]
pub(crate) fn desktop_model_proxy_set(
    window: tauri::WebviewWindow,
    proxy_url: Option<String>,
) -> Result<Option<String>, String> {
    crate::require_workspace_window(&window).map_err(|_| UNAVAILABLE)?;
    write(
        &crate::app_paths::system_root().map_err(|_| UNAVAILABLE)?,
        proxy_url,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supports_explicit_http_origins_and_rejects_ambiguous_or_secret_urls() {
        assert_eq!(
            normalize(" HTTP://127.0.0.1:1080/ ").unwrap(),
            "http://127.0.0.1:1080"
        );
        assert_eq!(normalize("http://[::1]:1080").unwrap(), "http://[::1]:1080");
        for invalid in [
            "https://127.0.0.1:1080",
            "socks5://127.0.0.1:1080",
            "http:///127.0.0.1:1080",
            "http://127.0.0.1:0",
            "http://127.0.0.1:1080/extra",
            "http://127.0.0.1:1080/?secret=value",
            "http://127.0.0.1:1080/#fragment",
            "http://user:secret@127.0.0.1:1080",
            "http://@127.0.0.1:1080",
        ] {
            assert_eq!(normalize(invalid), Err(INVALID.into()), "{invalid}");
        }
    }

    #[test]
    fn saves_and_clears_only_the_selected_profile() {
        let first = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let proxy = Some("http://127.0.0.1:1080".to_string());
        assert_eq!(read(first.path()).unwrap(), None);
        assert_eq!(write(first.path(), proxy.clone()).unwrap(), proxy);
        assert_eq!(read(first.path()).unwrap(), proxy);
        assert_eq!(read(other.path()).unwrap(), None);
        assert_eq!(write(first.path(), None).unwrap(), None);
        assert_eq!(read(first.path()).unwrap(), None);
    }

    #[test]
    fn invalid_values_leave_existing_proxy_available_for_retry() {
        let root = tempfile::tempdir().unwrap();
        let proxy = Some("http://127.0.0.1:1080".to_string());
        write(root.path(), proxy.clone()).unwrap();
        assert_eq!(
            write(root.path(), Some("wrong".into())),
            Err(INVALID.into())
        );
        assert_eq!(read(root.path()).unwrap(), proxy);
        fs::write(root.path().join(FILE_NAME), vec![b' '; 2049]).unwrap();
        assert_eq!(read(root.path()), Err(INVALID.into()));
    }
}
