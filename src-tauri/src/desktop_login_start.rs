//! Login launch of the normal Windows desktop app, separate from the worker.
use tauri::WebviewWindow;

#[cfg(windows)]
pub(crate) const LOGIN_FLAG: &str = "--zicode-studio-login";

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LoginStartAction {
    Status,
    Enable,
    Disable,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum LoginStartState {
    Unavailable,
    #[cfg(windows)]
    Off,
    #[cfg(windows)]
    On,
    #[cfg(windows)]
    WindowsDisabled,
    #[cfg(windows)]
    Conflict,
}

#[tauri::command]
pub(crate) async fn desktop_login_start(
    window: WebviewWindow,
    action: LoginStartAction,
) -> Result<LoginStartState, String> {
    crate::require_workspace_window(&window)?;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || platform::apply(action))
        .await
        .map_err(|error| format!("Windows login start check stopped: {error}"))?;
    #[cfg(not(windows))]
    {
        let _ = action;
        Ok(LoginStartState::Unavailable)
    }
}

#[cfg(windows)]
pub(crate) fn repair_existing() -> Result<(), String> {
    platform::repair_existing()
}

#[cfg(windows)]
mod platform {
    use super::{LoginStartAction, LoginStartState, LOGIN_FLAG};
    use crate::windows_startup::{approval_allows_start, APPROVED_KEY, RUN_KEY};
    use std::{
        ffi::OsStr,
        io::{self, ErrorKind},
        path::{Path, PathBuf},
        sync::Mutex,
    };
    use winreg::{
        enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, REG_BINARY},
        RegKey,
    };

    const ENTRY: &str = "ZiCode Studio Desktop";
    const BIN: &str = "zicode-studio-desktop.exe";
    const INSTALL_KEY: &str =
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\ZiCode Studio Desktop";
    static CHANGES: Mutex<()> = Mutex::new(());

    fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
        match result {
            Ok(value) => Ok(Some(value)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn has_executable_name(path: &Path) -> bool {
        path.file_name()
            .and_then(OsStr::to_str)
            .is_some_and(|name| name.eq_ignore_ascii_case(BIN))
    }

    fn installed_at(key: &RegKey, executable: &Path) -> bool {
        let Ok(location) = key.get_value::<String, _>("InstallLocation") else {
            return false;
        };
        let name = key.get_value::<String, _>("MainBinaryName").ok();
        let location = location
            .strip_prefix('"')
            .and_then(|path| path.strip_suffix('"'))
            .unwrap_or(&location);
        let directory = Path::new(location);
        directory.is_absolute()
            && name.as_deref() == Some(BIN)
            && directory.join("uninstall.exe").is_file()
            && dunce::canonicalize(directory.join(BIN)).is_ok_and(|path| path == executable)
    }

    fn installed_executable() -> Result<Option<PathBuf>, String> {
        if cfg!(debug_assertions) || crate::desktop_profile::is_isolated() {
            return Ok(None);
        }
        let path = std::env::current_exe()
            .and_then(dunce::canonicalize)
            .map_err(|error| format!("Cannot locate the Studio executable: {error}"))?;
        let temporary = dunce::canonicalize(std::env::temp_dir()).ok();
        if !has_executable_name(&path)
            || temporary
                .as_deref()
                .is_some_and(|directory| path.starts_with(directory))
        {
            return Ok(None);
        }
        for hive in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
            if let Some(key) =
                optional(RegKey::predef(hive).open_subkey_with_flags(INSTALL_KEY, KEY_READ))
                    .map_err(registry_error)?
            {
                if installed_at(&key, &path) {
                    return Ok(Some(path));
                }
            }
        }
        Ok(None)
    }

    fn registry_error(error: io::Error) -> String {
        format!("Cannot access Windows login start settings: {error}")
    }

    fn command(executable: &Path) -> Result<String, String> {
        let path = executable
            .to_str()
            .ok_or("The Studio installation path is unavailable")?;
        let command = format!("\"{path}\" {LOGIN_FLAG}");
        // Windows Run accepts a command line up to 260 characters.
        if command.encode_utf16().count() > 260 {
            return Err("The Studio installation path is too long for Windows login start".into());
        }
        Ok(command)
    }

    fn ours(value: &str) -> bool {
        let Some(path) = value
            .strip_prefix('"')
            .and_then(|command| command.strip_suffix(LOGIN_FLAG))
            .and_then(|quoted| quoted.strip_suffix("\" "))
        else {
            return false;
        };
        !path.contains('"') && Path::new(path).is_absolute() && has_executable_name(Path::new(path))
    }

    struct Registration {
        user: RegKey,
        run: &'static str,
        approved: &'static str,
    }

    impl Registration {
        fn current_user() -> Self {
            Self {
                user: RegKey::predef(HKEY_CURRENT_USER),
                run: RUN_KEY,
                approved: APPROVED_KEY,
            }
        }

        fn current(&self) -> io::Result<Option<String>> {
            let Some(key) = optional(self.user.open_subkey_with_flags(self.run, KEY_READ))? else {
                return Ok(None);
            };
            optional(key.get_value(ENTRY))
        }

        fn enabled_in_windows(&self) -> io::Result<bool> {
            let approved = optional(self.user.open_subkey_with_flags(self.approved, KEY_READ))?
                .map(|key| optional(key.get_raw_value(ENTRY)))
                .transpose()?
                .flatten();
            Ok(approved
                .as_ref()
                .is_none_or(|value| value.vtype == REG_BINARY)
                && approval_allows_start(approved.as_ref()))
        }

        fn state(&self) -> io::Result<LoginStartState> {
            match self.current()? {
                None => Ok(LoginStartState::Off),
                Some(value) if !ours(&value) => Ok(LoginStartState::Conflict),
                Some(_) if self.enabled_in_windows()? => Ok(LoginStartState::On),
                Some(_) => Ok(LoginStartState::WindowsDisabled),
            }
        }

        fn write(&self, command: &str) -> io::Result<()> {
            self.user
                .create_subkey(self.run)?
                .0
                .set_value(ENTRY, &command)
        }

        fn change(
            &self,
            action: LoginStartAction,
            executable: &Path,
        ) -> Result<LoginStartState, String> {
            let existing = self.current().map_err(registry_error)?;
            if existing.as_deref().is_some_and(|value| !ours(value)) {
                return Ok(LoginStartState::Conflict);
            }
            match action {
                LoginStartAction::Enable => {
                    let command = command(executable)?;
                    if existing.as_deref() != Some(command.as_str()) {
                        self.write(&command).map_err(registry_error)?;
                    }
                }
                LoginStartAction::Disable if existing.is_some() => {
                    let key = optional(self.user.open_subkey_with_flags(self.run, KEY_SET_VALUE))
                        .map_err(registry_error)?;
                    if let Some(key) = key {
                        optional(key.delete_value(ENTRY)).map_err(registry_error)?;
                    }
                }
                _ => {}
            }
            self.state().map_err(registry_error)
        }

        fn repair(&self, executable: &Path) -> Result<(), String> {
            if self
                .current()
                .map_err(registry_error)?
                .as_deref()
                .is_some_and(ours)
            {
                self.change(LoginStartAction::Enable, executable)?;
            }
            Ok(())
        }
    }

    pub(super) fn apply(action: LoginStartAction) -> Result<LoginStartState, String> {
        let Some(executable) = installed_executable()? else {
            return Ok(LoginStartState::Unavailable);
        };
        let registration = Registration::current_user();
        if matches!(action, LoginStartAction::Status) {
            return registration.state().map_err(registry_error);
        }
        let _guard = CHANGES
            .lock()
            .map_err(|_| "Windows login settings are busy")?;
        registration.change(action, &executable)
    }

    pub(super) fn repair_existing() -> Result<(), String> {
        // A login launch should not modify Run while Windows enumerates startup items.
        if std::env::args_os().any(|argument| argument == LOGIN_FLAG) {
            return Ok(());
        }
        let Some(executable) = installed_executable()? else {
            return Ok(());
        };
        let _guard = CHANGES
            .lock()
            .map_err(|_| "Windows login settings are busy")?;
        Registration::current_user().repair(&executable)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use winreg::RegValue;

        fn fixture() -> (tempfile::TempDir, Registration) {
            // An application hive exercises the Windows registry without touching the user's keys.
            let directory = tempfile::tempdir().unwrap();
            let user = RegKey::load_app_key(directory.path().join("startup.dat"), true).unwrap();
            (
                directory,
                Registration {
                    user,
                    run: RUN_KEY,
                    approved: APPROVED_KEY,
                },
            )
        }

        #[test]
        fn default_off_enable_disable_and_enable_again_without_touching_the_worker() {
            let (_fixture, registration) = fixture();
            let path = Path::new(r"C:\Program Files\ZiCode Studio\zicode-studio-desktop.exe");
            assert_eq!(registration.state().unwrap(), LoginStartState::Off);
            registration.repair(path).unwrap();
            assert!(registration.current().unwrap().is_none());
            let run = registration.user.create_subkey(registration.run).unwrap().0;
            let worker = format!("\"{}\" --zicode-automation-worker", path.display());
            run.set_value("ZiCode Studio Automation", &worker).unwrap();
            assert_eq!(
                registration.change(LoginStartAction::Enable, path).unwrap(),
                LoginStartState::On
            );
            assert_eq!(
                registration.current().unwrap().unwrap(),
                r#""C:\Program Files\ZiCode Studio\zicode-studio-desktop.exe" --zicode-studio-login"#
            );
            assert_eq!(
                registration
                    .change(LoginStartAction::Disable, path)
                    .unwrap(),
                LoginStartState::Off
            );
            assert!(registration.current().unwrap().is_none());
            assert_eq!(
                registration.change(LoginStartAction::Enable, path).unwrap(),
                LoginStartState::On
            );
            assert_eq!(
                run.get_value::<String, _>("ZiCode Studio Automation")
                    .unwrap(),
                worker
            );
        }

        #[test]
        fn repairs_the_path_without_changing_windows_disapproval_and_refuses_foreign_entries() {
            let (_fixture, registration) = fixture();
            let path = Path::new(r"C:\Program Files\ZiCode Studio\zicode-studio-desktop.exe");
            let new_path = Path::new(r"D:\Apps\New Studio\zicode-studio-desktop.exe");
            registration.change(LoginStartAction::Enable, path).unwrap();
            let approval = registration
                .user
                .create_subkey(registration.approved)
                .unwrap()
                .0;
            let disabled = RegValue {
                vtype: REG_BINARY,
                bytes: vec![3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8],
            };
            approval.set_raw_value(ENTRY, &disabled).unwrap();
            assert_eq!(
                registration.state().unwrap(),
                LoginStartState::WindowsDisabled
            );
            registration.repair(new_path).unwrap();
            assert_eq!(
                registration.current().unwrap(),
                Some(command(new_path).unwrap())
            );
            assert_eq!(
                registration
                    .change(LoginStartAction::Enable, new_path)
                    .unwrap(),
                LoginStartState::WindowsDisabled
            );
            assert_eq!(approval.get_raw_value(ENTRY).unwrap().bytes, disabled.bytes);
            assert_eq!(
                registration
                    .change(LoginStartAction::Disable, new_path)
                    .unwrap(),
                LoginStartState::Off
            );
            let other = r#""C:\Other App\app.exe""#;
            registration.write(other).unwrap();
            assert_eq!(
                registration.change(LoginStartAction::Enable, path).unwrap(),
                LoginStartState::Conflict
            );
            assert_eq!(
                registration
                    .change(LoginStartAction::Disable, path)
                    .unwrap(),
                LoginStartState::Conflict
            );
            registration.repair(new_path).unwrap();
            assert_eq!(registration.current().unwrap().as_deref(), Some(other));
        }

        #[test]
        fn detects_the_exact_installed_executable_and_uses_a_normal_secondary_launch() {
            let (_fixture, registration) = fixture();
            let directory = tempfile::tempdir().unwrap();
            let installed = directory.path().join("Official Studio");
            let extracted = directory.path().join("Unpacked Studio");
            for folder in [&installed, &extracted] {
                std::fs::create_dir(folder).unwrap();
                std::fs::write(folder.join(BIN), b"synthetic").unwrap();
            }
            std::fs::write(installed.join("uninstall.exe"), b"synthetic").unwrap();
            let uninstall = registration.user.create_subkey(INSTALL_KEY).unwrap().0;
            uninstall.set_value("MainBinaryName", &BIN).unwrap();
            uninstall
                .set_value("InstallLocation", &format!("\"{}\"", installed.display()))
                .unwrap();
            assert!(installed_at(
                &uninstall,
                &dunce::canonicalize(installed.join(BIN)).unwrap()
            ));
            assert!(!installed_at(
                &uninstall,
                &dunce::canonicalize(extracted.join(BIN)).unwrap()
            ));
            assert!(!ours(r#""C:\Other App\app.exe" --zicode-studio-login"#));
            let executable = std::env::current_exe()
                .unwrap()
                .to_str()
                .unwrap()
                .to_string();
            assert!(crate::explorer_entry::forwarded_intent(&[
                executable.clone(),
                LOGIN_FLAG.into()
            ])
            .unwrap()
            .is_none());
            assert!(crate::explorer_entry::forwarded_intent(&[
                executable,
                LOGIN_FLAG.into(),
                "--tools-only".into(),
            ])
            .is_err());
        }
    }
}
