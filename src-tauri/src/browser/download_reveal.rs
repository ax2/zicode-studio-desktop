//! Reveal a completed workspace-owned download in Explorer without launching it.
use serde_json::Value;
use std::{
    os::windows::{ffi::OsStrExt, fs::MetadataExt},
    path::{Component, Path, Prefix},
    ptr::{null, null_mut},
};
use tauri::WebviewWindow;
use windows_sys::Win32::{
    Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT,
    System::Com::{CoInitializeEx, CoTaskMemFree, CoUninitialize, COINIT_APARTMENTTHREADED},
    UI::Shell::{SHOpenFolderAndSelectItems, SHParseDisplayName},
};

const MISSING: &str = "The downloaded file is no longer available";
const SHELL_ERROR: &str = "Could not show the downloaded file in File Explorer";

pub async fn reveal(window: WebviewWindow, id: String) -> Result<Value, String> {
    let path = super::download_journal::completed_path(window.label().into(), id).await?;
    tauri::async_runtime::spawn_blocking(move || select_in_explorer(&path))
        .await
        .map_err(|_| SHELL_ERROR)??;
    Ok(Value::Null)
}

pub async fn check(window: WebviewWindow, id: String) -> Result<Value, String> {
    let path = super::download_journal::completed_path(window.label().into(), id).await?;
    tauri::async_runtime::spawn_blocking(move || Value::Bool(checked_shell_path(&path).is_ok()))
        .await
        .map_err(|_| "Could not check the downloaded file".into())
}

pub(super) fn checked_shell_path(path: &Path) -> Result<std::path::PathBuf, String> {
    let shell_path = crate::process_command::working_directory(path);
    if !shell_path.is_absolute()
        || !matches!(shell_path.components().next(), Some(Component::Prefix(prefix))
            if matches!(prefix.kind(), Prefix::Disk(_) | Prefix::UNC(..)))
    {
        return Err(MISSING.into());
    }
    let metadata = std::fs::symlink_metadata(path).map_err(|_| MISSING)?;
    if !metadata.is_file() || metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
        return Err(MISSING.into());
    }
    Ok(shell_path)
}

fn select_in_explorer(path: &Path) -> Result<(), String> {
    let shell_path = checked_shell_path(path)?;
    let mut wide: Vec<_> = shell_path.as_os_str().encode_wide().collect();
    if wide.contains(&0) {
        return Err(MISSING.into());
    }
    wide.push(0);

    // The blocking worker owns this COM initialization and Shell item identifier.
    if unsafe { CoInitializeEx(null(), COINIT_APARTMENTTHREADED as u32) } < 0 {
        return Err(SHELL_ERROR.into());
    }
    let mut item = null_mut();
    let parsed = unsafe { SHParseDisplayName(wide.as_ptr(), null_mut(), &mut item, 0, null_mut()) };
    let selected = parsed >= 0
        && !item.is_null()
        && unsafe { SHOpenFolderAndSelectItems(item, 0, null(), 0) } >= 0;
    unsafe {
        CoTaskMemFree(item.cast());
        CoUninitialize();
    }
    if selected {
        Ok(())
    } else {
        Err(SHELL_ERROR.into())
    }
}

#[cfg(test)]
mod tests {
    use super::checked_shell_path;
    use std::fs;

    #[test]
    fn checks_only_the_original_file_across_move_and_restore() {
        let root = tempfile::tempdir().unwrap();
        let original = root.path().join("original.txt");
        let moved = root.path().join("moved.txt");
        let sibling = root.path().join("other.txt");
        fs::write(&original, b"original").unwrap();
        fs::write(&sibling, b"other").unwrap();
        assert!(checked_shell_path(&original).is_ok());

        fs::rename(&original, &moved).unwrap();
        assert!(checked_shell_path(&original).is_err());
        assert!(checked_shell_path(&sibling).is_ok());
        assert_eq!(fs::read(&moved).unwrap(), b"original");

        fs::rename(&moved, &original).unwrap();
        assert!(checked_shell_path(&original).is_ok());
        assert_eq!(fs::read(&original).unwrap(), b"original");
        assert_eq!(fs::read(&sibling).unwrap(), b"other");
    }
}
