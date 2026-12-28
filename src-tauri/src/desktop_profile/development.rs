//! The Dev selector is separate from both profiles. It contains only a choice,
//! never a path, provider key or copy of the daily user's configuration.
use super::{development_profile, require_unlinked};
use serde::{Deserialize, Serialize};
use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const SOURCE: &str = "data-source";
static ACTIVE: OnceLock<Active> = OnceLock::new();
static SAVE: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Source {
    Separate,
    Daily,
}

struct Active {
    directory: PathBuf,
    current: Source,
    updates: PathBuf,
}

#[derive(Serialize)]
pub(crate) struct Choice {
    current: Source,
    next: Source,
}

fn read(directory: &Path) -> Result<Source, String> {
    let file = directory.join(SOURCE);
    require_unlinked(&file)?;
    match fs::metadata(&file) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Source::Separate),
        Ok(info) if info.is_file() && info.len() <= 16 => {}
        _ => return Err("Cannot read the Studio Dev data preference".into()),
    }
    match fs::read(&file).as_deref() {
        Ok(b"daily") => Ok(Source::Daily),
        Ok(b"separate") => Ok(Source::Separate),
        _ => Err("Invalid Studio Dev data preference. Select a profile in Setup again.".into()),
    }
}

fn save(directory: &Path, expected: Source, next: Source) -> Result<(), String> {
    let _guard = SAVE.lock().map_err(|_| "Dev preference is busy")?;
    if read(directory)? != expected {
        return Err("Dev preference changed. Reopen Settings.".into());
    }
    if next == expected {
        return Ok(());
    }
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    require_unlinked(directory)?;
    let tmp = directory.join(format!(".data-source-{}.tmp", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp)
        .map_err(|e| e.to_string())?;
    let value = match next {
        Source::Daily => "daily",
        Source::Separate => "separate",
    };
    let result = file
        .write_all(value.as_bytes())
        .and_then(|_| file.sync_all());
    drop(file);
    if let Err(e) = result.and_then(|_| fs::rename(&tmp, directory.join(SOURCE))) {
        let _ = fs::remove_file(tmp);
        return Err(e.to_string());
    }
    Ok(())
}

type DailyProfile = Option<(PathBuf, bool)>;

// Preserve existing Dev update preferences, downloads and receipts even when
// switching to daily data on the next launch. If sharing from the first run,
// keep these outside the still-uninitialized separate profile.
fn updates(directory: &Path) -> Result<PathBuf, String> {
    let channel = directory.join("channel");
    let legacy = directory.join("profile");
    require_unlinked(&channel)?;
    require_unlinked(&legacy)?;
    if !channel.try_exists().map_err(|e| e.to_string())? && legacy.join("profile.json").is_file() {
        let data = legacy.join("data");
        require_unlinked(&data)?;
        return Ok(data);
    }
    Ok(channel)
}

fn resolve(
    base: &Path,
    daily: impl FnOnce() -> Result<DailyProfile, String>,
) -> Result<(Active, DailyProfile), String> {
    let separate = development_profile(base)?;
    let directory = base.join("zicode-studio-dev");
    let current = read(&directory)?;
    let selection = match current {
        Source::Separate => Some(separate),
        // None is the real default daily profile (~/.zicode plus local data).
        // For a personal profile retain its own vault permission and lock.
        Source::Daily => daily()?,
    };
    let updates = updates(&directory)?;
    Ok((
        Active {
            directory,
            current,
            updates,
        },
        selection,
    ))
}

pub(super) fn select(
    base: &Path,
    daily: impl FnOnce() -> Result<DailyProfile, String>,
) -> Result<DailyProfile, String> {
    let (active, selection) = resolve(base, daily)?;
    ACTIVE
        .set(active)
        .map_err(|_| "Dev profile already selected")?;
    Ok(selection)
}

pub(crate) fn uses_daily_data() -> bool {
    ACTIVE
        .get()
        .is_some_and(|active| active.current == Source::Daily)
}

pub(super) fn update_root() -> Option<PathBuf> {
    ACTIVE.get().map(|active| active.updates.clone())
}

// A Windows GUI launch has no console, and the settings window cannot be
// opened if the previously selected drive is missing. Never reset it silently.
#[cfg(all(windows, feature = "studio-development"))]
pub(crate) fn show_development_error(error: &str) {
    use windows::core::{w, HSTRING};
    use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};

    let message = HSTRING::from(format!(
        "无法打开所选资料。请检查资料盘，或重新运行开发版安装程序选择独立资料。\n\
         Unable to open the selected profile. Check its drive or run Studio Dev Setup again to choose separate data.\n\n{error}"
    ));
    // SAFETY: startup is on the main thread. Both strings outlive the modal dialog.
    unsafe {
        let _ = MessageBoxW(
            None,
            &message,
            w!("ZiCode Studio Dev"),
            MB_ICONERROR | MB_OK,
        );
    }
}

fn confirm_share(window: &tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    use tauri::Manager;
    use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
    #[cfg(windows)]
    let english = crate::desktop_tray::translation_locale(window.app_handle()).starts_with("en");
    #[cfg(not(windows))]
    let english = true;
    let (message, accept, cancel) = if english {
        ("Use the daily version’s data and model credentials next time? Changes and deletions in either version will affect both. Back up important data and fully quit both versions before switching.", "Share daily data", "Cancel")
    } else {
        ("下次启动使用日常版的资料、配置和模型凭据？两边的修改和删除都会同步生效。建议先备份重要资料，切换前请完全退出两个版本。", "共用日常版资料", "取消")
    };
    window
        .dialog()
        .message(message)
        .parent(window)
        .title("ZiCode Studio Dev")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            accept.into(),
            cancel.into(),
        ))
        .blocking_show()
}

/// This changes only the next launch. Never switch a running Host's databases
/// or key namespace. A workspace cannot select a directory or bypass consent.
#[tauri::command]
pub(crate) async fn desktop_development_data(
    window: tauri::WebviewWindow,
    select: Option<Source>,
    expected: Option<Source>,
) -> Result<Option<Choice>, String> {
    crate::require_workspace_window(&window)?;
    let Some(active) = ACTIVE.get() else {
        // Stable and explicit --isolated-profile / named tests do not opt in.
        return Ok(None);
    };
    if let Some(next) = select {
        let prev = expected.ok_or("Missing previous data preference")?;
        if next == Source::Daily && next != prev {
            let approved = tauri::async_runtime::spawn_blocking(move || confirm_share(&window))
                .await
                .map_err(|_| "Unable to confirm data sharing")?;
            if !approved {
                return Ok(Some(Choice {
                    current: active.current,
                    next: read(&active.directory)?,
                }));
            }
        }
        save(&active.directory, prev, next)?;
    }
    Ok(Some(Choice {
        current: active.current,
        next: read(&active.directory)?,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop_profile::tests::Fixture;

    #[test]
    fn default_never_reads_the_personal_selector_and_switching_is_reversible() {
        let fixture = Fixture::new();
        let base = fixture.path();
        let (active, independent) = resolve(base, || panic!("not opted in")).unwrap();
        let (original, permission) = independent.unwrap();
        assert!(permission);
        assert_eq!(original, base.join("zicode-studio-dev/profile"));
        let _prepared = crate::desktop_profile::prepare(&original).unwrap();
        let note = original.join("sample.txt");
        fs::write(&note, "dev only").unwrap();
        save(&active.directory, Source::Separate, Source::Daily).unwrap();
        assert_eq!(active.current, Source::Separate);
        let (daily, ordinary) = resolve(base, || Ok(None)).unwrap();
        assert_eq!(daily.current, Source::Daily);
        assert_eq!(ordinary, None);
        for enabled in [false, true] {
            let custom = Some((base.join("custom"), enabled));
            let (_, selection) = resolve(base, || Ok(custom.clone())).unwrap();
            assert_eq!(selection, custom);
        }
        assert!(resolve(base, || Err("missing drive".into())).is_err());
        assert!(save(&active.directory, Source::Separate, Source::Daily).is_err());
        save(&active.directory, Source::Daily, Source::Separate).unwrap();
        let (_, independent) = resolve(base, || panic!("already switched back")).unwrap();
        assert_eq!(independent, Some((original, true)));
        assert_eq!(fs::read_to_string(note).unwrap(), "dev only");
    }

    #[test]
    fn daily_never_redirects_dev_updates_or_loses_existing_receipts() {
        for existing in [false, true] {
            let fixture = Fixture::new();
            let dir = fixture.path().join("zicode-studio-dev");
            let separate = dir.join("profile");
            if existing {
                drop(crate::desktop_profile::prepare(&separate).unwrap());
            }
            save(&dir, Source::Separate, Source::Daily).unwrap();
            let (shared, _) = resolve(fixture.path(), || Ok(None)).unwrap();
            let expected = if existing {
                separate.join("data")
            } else {
                dir.join("channel")
            };
            assert_eq!(shared.updates, expected);
            fs::create_dir_all(&shared.updates).unwrap();
            drop(crate::desktop_profile::prepare(&separate).unwrap());
            save(&dir, Source::Daily, Source::Separate).unwrap();
            let (dev, _) = resolve(fixture.path(), || panic!("unexpected sharing")).unwrap();
            assert_eq!(dev.updates, expected);
        }
    }

    #[test]
    fn reject_path_values_and_never_share_on_malformed_preferences() {
        let fixture = Fixture::new();
        let dir = fixture.path().join("zicode-studio-dev");
        fs::create_dir(&dir).unwrap();
        for value in [
            "",
            "../profile",
            "daily\n",
            "daily with arbitrary file path",
        ] {
            fs::write(dir.join(SOURCE), value).unwrap();
            assert!(resolve(fixture.path(), || panic!("invalid selector")).is_err());
        }
    }

    #[test]
    fn personal_profile_cannot_be_locked_for_writing_by_both_versions() {
        let fixture = Fixture::new();
        let personal = fixture.path().join("personal");
        let daily = crate::desktop_profile::prepare(&personal).unwrap();
        let dir = fixture.path().join("zicode-studio-dev");
        save(&dir, Source::Separate, Source::Daily).unwrap();
        let (_, chosen) = resolve(fixture.path(), || Ok(Some((personal.clone(), false)))).unwrap();
        let dev = crate::desktop_profile::prepare(&chosen.unwrap().0).unwrap();
        assert!(daily._lock.is_some());
        assert!(dev._lock.is_none());
        drop(daily);
        assert!(crate::desktop_profile::prepare(&personal)
            .unwrap()
            ._lock
            .is_some());
    }
}
