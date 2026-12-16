//! Current-user registration for explicit Windows file and URL destinations.
use std::path::Path;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Entry {
    WebUrl,
    WebFile,
    WebShortcut,
    Pdf,
    NotesBackup,
    NotesText,
}

impl Entry {
    fn argument(self) -> &'static str {
        match self {
            Self::WebUrl => "web-url",
            Self::WebFile => "web-file",
            Self::WebShortcut => "web-shortcut",
            Self::Pdf => "pdf",
            Self::NotesBackup => "notes-backup",
            Self::NotesText => "notes-text",
        }
    }

    fn prog_id(self) -> &'static str {
        match self {
            Self::WebUrl => "ZiCodeStudio.WebUrl",
            Self::WebFile => "ZiCodeStudio.Html",
            Self::WebShortcut => "ZiCodeStudio.InternetShortcut",
            Self::Pdf => "ZiCodeStudio.Pdf",
            Self::NotesBackup => "ZiCodeStudio.NotesBackup",
            Self::NotesText => "ZiCodeStudio.NotesText",
        }
    }
}

const MARKER: &str = "ZiCodeStudioFileIntegrationOwner";
const APPLICATION: &str = "ZiCode Studio Desktop File Integration";
const CAPABILITIES: &str = r"Software\ZiCodeStudio\DesktopFileIntegration\Capabilities";
const REGISTERED_APPLICATIONS: &str = r"Software\RegisteredApplications";
const CLASSES: &str = r"Software\Classes";

#[derive(Clone, Copy, Debug)]
pub enum Group {
    Browser,
    Pdf,
    NotesBackup,
    NotesText,
}

impl Group {
    const ALL: [Self; 4] = [Self::Browser, Self::Pdf, Self::NotesBackup, Self::NotesText];

    pub fn argument(self) -> &'static str {
        match self {
            Self::Browser => "browser",
            Self::Pdf => "pdf",
            Self::NotesBackup => "notes-backup",
            Self::NotesText => "notes-text",
        }
    }

    pub fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|group| group.argument() == name)
    }

    fn associations(self) -> &'static [(&'static str, Entry)] {
        match self {
            Self::Browser => &[
                ("http", Entry::WebUrl),
                ("https", Entry::WebUrl),
                (".html", Entry::WebFile),
                (".htm", Entry::WebFile),
                (".url", Entry::WebShortcut),
            ],
            Self::Pdf => &[(".pdf", Entry::Pdf)],
            Self::NotesBackup => &[(".zicode-notes", Entry::NotesBackup)],
            Self::NotesText => &[
                (".txt", Entry::NotesText),
                (".md", Entry::NotesText),
                (".markdown", Entry::NotesText),
            ],
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub enum Surface {
    Association,
    ContextMenu,
}

#[derive(Debug, Eq, PartialEq)]
struct OwnedKey {
    path: String,
    values: Vec<(String, String)>,
}

#[derive(Debug, Eq, PartialEq)]
struct SharedValue {
    path: String,
    name: String,
    value: Option<String>,
}

#[derive(Debug, Default)]
struct Registration {
    owned: Vec<OwnedKey>,
    shared: Vec<SharedValue>,
}

fn command(exe: &str, entry: Entry) -> Result<String, String> {
    if !Path::new(exe).is_absolute() || exe.contains(['"', '\r', '\n', '\0']) {
        return Err("Invalid Windows file integration executable path".into());
    }
    Ok(format!(
        "\"{exe}\" --open-associated {} \"%1\"",
        entry.argument()
    ))
}

fn label(entry: Entry) -> &'static str {
    match entry {
        Entry::WebUrl | Entry::WebShortcut => "Open in ZiCode Studio Browser",
        Entry::WebFile => "Preview HTML in ZiCode Studio",
        Entry::Pdf => "Read PDF in ZiCode Studio",
        Entry::NotesBackup => "Restore ZiCode Studio notes",
        Entry::NotesText => "Import into ZiCode Studio Notes",
    }
}

fn values(entries: &[(&str, &str)]) -> Vec<(String, String)> {
    entries
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect()
}

fn add_menu_verb(plan: &mut Registration, path: String, entry: Entry, exe: &str, command: &str) {
    plan.owned.push(OwnedKey {
        path: path.clone(),
        values: values(&[
            (MARKER, exe),
            ("MUIVerb", label(entry)),
            ("Icon", exe),
            ("MultiSelectModel", "Single"),
        ]),
    });
    plan.owned.push(OwnedKey {
        path: format!(r"{path}\command"),
        values: values(&[("", command)]),
    });
}

fn registration(group: Group, surface: Surface, exe: &str) -> Result<Registration, String> {
    let mut plan = Registration::default();
    for &(extension, entry) in group.associations() {
        let file = extension.starts_with('.');
        let command = command(exe, entry)?;
        match surface {
            // The built-in local HTML reader is a preview, not a general HTML document handler.
            Surface::Association if entry == Entry::WebFile => {}
            Surface::Association => {
                let path = format!(r"{CLASSES}\{}", entry.prog_id());
                if !plan.owned.iter().any(|key| key.path == path) {
                    let mut root_values = values(&[("", label(entry)), (MARKER, exe)]);
                    if !file {
                        root_values.push(("URL Protocol".into(), String::new()));
                    }
                    plan.owned.push(OwnedKey {
                        path: path.clone(),
                        values: root_values,
                    });
                    plan.owned.push(OwnedKey {
                        path: format!(r"{path}\shell\open\command"),
                        values: values(&[("", &command)]),
                    });
                }
                let kind = if file {
                    "FileAssociations"
                } else {
                    "URLAssociations"
                };
                plan.shared.push(SharedValue {
                    path: format!(r"{CAPABILITIES}\{kind}"),
                    name: extension.into(),
                    value: Some(entry.prog_id().into()),
                });
                if file {
                    plan.shared.push(SharedValue {
                        path: format!(r"{CLASSES}\{extension}\OpenWithProgids"),
                        name: entry.prog_id().into(),
                        value: None,
                    });
                }
            }
            Surface::ContextMenu if file => {
                let path = format!(
                    r"{CLASSES}\SystemFileAssociations\{extension}\shell\ZiCodeStudio.{}",
                    entry.argument()
                );
                add_menu_verb(&mut plan, path, entry, exe, &command);
            }
            Surface::ContextMenu => {}
        }
    }
    Ok(plan)
}

#[cfg(windows)]
mod registry {
    use std::io;
    use std::sync::Mutex;

    use super::*;
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_SET_VALUE, REG_NONE};
    use winreg::{RegKey, RegValue};

    static UPDATE_LOCK: Mutex<()> = Mutex::new(());
    const SHORTCUT_CLASS: &str = r"Software\Classes\IE.AssocFile.URL";
    const SHORTCUT_SHELL: &str = r"Software\Classes\IE.AssocFile.URL\shell";
    const SHORTCUT_VERB: &str =
        r"Software\Classes\IE.AssocFile.URL\shell\ZiCodeStudio.web-shortcut";
    const SHORTCUT_PARENTS: [(&str, &str); 2] = [
        (SHORTCUT_SHELL, "ZiCodeStudioCreatedShortcutShell"),
        (SHORTCUT_CLASS, "ZiCodeStudioCreatedShortcutClass"),
    ];

    #[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
    #[serde(rename_all = "camelCase")]
    pub enum State {
        Enabled,
        Disabled,
        Incomplete,
        OtherInstallation,
    }

    fn optional<T>(result: io::Result<T>) -> io::Result<Option<T>> {
        match result {
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
            other => other.map(Some),
        }
    }

    fn open(root: &RegKey, path: &str) -> io::Result<Option<RegKey>> {
        optional(root.open_subkey_with_flags(path, KEY_READ))
    }

    fn owner(root: &RegKey, path: &str, exe: &str) -> io::Result<State> {
        let Some(key) = open(root, path)? else {
            return Ok(State::Disabled);
        };
        let value: Option<String> = optional(key.get_value(MARKER))?;
        if value.is_some_and(|registered| same_executable(&registered, exe)) {
            return Ok(State::Enabled);
        }
        Ok(State::OtherInstallation)
    }

    fn same_executable(actual: &str, expected: &str) -> bool {
        // The marker is data. Do not resolve a potentially foreign path from it.
        actual.eq_ignore_ascii_case(expected)
    }

    fn same_value(key: &RegKey, name: &str, value: Option<&str>) -> io::Result<bool> {
        if let Some(value) = value {
            let actual: Option<String> = optional(key.get_value(name))?;
            return Ok(actual.as_deref() == Some(value));
        }
        Ok(optional(key.get_raw_value(name))?
            .is_some_and(|reg_value| reg_value.vtype == REG_NONE && reg_value.bytes.is_empty()))
    }

    fn write_values(root: &RegKey, key: &OwnedKey) -> io::Result<()> {
        let mut created_parents = Vec::new();
        if key.path == SHORTCUT_VERB && open(root, SHORTCUT_VERB)?.is_none() {
            for (parent, marker) in SHORTCUT_PARENTS {
                if open(root, parent)?.is_none() {
                    created_parents.push(marker);
                }
            }
        }
        let (target, _) = root.create_subkey(&key.path)?;
        for (name, value) in &key.values {
            target.set_value(name, value)?;
        }
        for marker in created_parents {
            target.set_value(marker, &"true")?;
        }
        Ok(())
    }

    fn remove_owned_key(root: &RegKey, path: &str) -> io::Result<()> {
        let mut created_parents = Vec::new();
        if path == SHORTCUT_VERB {
            if let Some(verb) = open(root, path)? {
                for (parent, marker) in SHORTCUT_PARENTS {
                    if same_value(&verb, marker, Some("true"))? {
                        created_parents.push(parent);
                    }
                }
            }
        }
        root.delete_subkey_all(path)?;
        // Empty per-user ancestors can shadow the system class. Remove only those
        // created for this verb, and leave all keys containing other data intact.
        for parent in created_parents {
            if let Some(key) = open(root, parent)? {
                let info = key.query_info()?;
                if info.sub_keys == 0 && info.values == 0 {
                    drop(key);
                    root.delete_subkey(parent)?;
                }
            }
        }
        Ok(())
    }

    fn extend_shortcut_menu(plan: &mut Registration, exe: &str) -> Result<(), String> {
        let entry = Entry::WebShortcut;
        add_menu_verb(
            plan,
            SHORTCUT_VERB.into(),
            entry,
            exe,
            &command(exe, entry)?,
        );
        Ok(())
    }

    fn available_registration(
        root: &RegKey,
        machine: &RegKey,
        group: Group,
        surface: Surface,
        exe: &str,
    ) -> Result<Registration, String> {
        let mut plan = registration(group, surface, exe)?;
        if matches!((group, surface), (Group::Browser, Surface::ContextMenu)) {
            // Read one allowlisted Windows class. A per-user key left from a
            // previous configuration must neither enable a new registration
            // nor prevent this installation from removing its existing verb.
            let available = open(machine, SHORTCUT_CLASS)
                .map_err(|error| error.to_string())?
                .is_some();
            let already_owned = owner(root, SHORTCUT_VERB, exe)
                .map_err(|error| error.to_string())?
                == State::Enabled;
            if available || already_owned {
                extend_shortcut_menu(&mut plan, exe)?;
            }
        }
        Ok(plan)
    }

    fn check_links(root: &RegKey, entries: &[SharedValue]) -> io::Result<bool> {
        for value in entries {
            let Some(key) = open(root, &value.path)? else {
                return Ok(false);
            };
            if !same_value(&key, &value.name, value.value.as_deref())? {
                return Ok(false);
            }
        }
        Ok(true)
    }

    fn app_link() -> SharedValue {
        SharedValue {
            path: REGISTERED_APPLICATIONS.into(),
            name: APPLICATION.into(),
            value: Some(CAPABILITIES.into()),
        }
    }

    fn app_link_owned(root: &RegKey) -> io::Result<bool> {
        let Some(key) = open(root, REGISTERED_APPLICATIONS)? else {
            return Ok(true);
        };
        let target: Option<String> = optional(key.get_value(APPLICATION))?;
        Ok(target.is_none_or(|target| target == CAPABILITIES))
    }

    fn inspect(
        root: &RegKey,
        plan: &Registration,
        surface: Surface,
        exe: &str,
    ) -> io::Result<State> {
        let state = check_plan(root, plan, exe)?;
        if matches!(surface, Surface::Association) {
            let capability = owner(root, CAPABILITIES, exe)?;
            if capability == State::OtherInstallation || !app_link_owned(root)? {
                return Ok(State::OtherInstallation);
            }
            if state == State::Enabled
                && (capability != State::Enabled || !check_links(root, &[app_link()])?)
            {
                return Ok(State::Incomplete);
            }
        }
        Ok(state)
    }

    fn check_plan(root: &RegKey, plan: &Registration, exe: &str) -> io::Result<State> {
        let roots = plan
            .owned
            .iter()
            .filter(|key| key.values.iter().any(|(name, _)| name == MARKER));
        let mut owned_count = 0;
        let mut expected_count = 0;
        for key in roots {
            expected_count += 1;
            match owner(root, &key.path, exe)? {
                State::Enabled => owned_count += 1,
                State::OtherInstallation => return Ok(State::OtherInstallation),
                State::Disabled | State::Incomplete => {}
            }
        }
        if owned_count == 0 {
            return Ok(State::Disabled);
        }
        if owned_count != expected_count {
            return Ok(State::Incomplete);
        }
        for key in &plan.owned {
            let Some(registered) = open(root, &key.path)? else {
                return Ok(State::Incomplete);
            };
            for (name, value) in &key.values {
                if name != MARKER && !same_value(&registered, name, Some(value))? {
                    return Ok(State::Incomplete);
                }
            }
        }
        Ok(if check_links(root, &plan.shared)? {
            State::Enabled
        } else {
            State::Incomplete
        })
    }

    fn update_links(root: &RegKey, entries: &[SharedValue], enabled: bool) -> io::Result<()> {
        for entry in entries {
            if enabled {
                let (key, _) = root.create_subkey(&entry.path)?;
                if let Some(value) = &entry.value {
                    key.set_value(&entry.name, value)?;
                } else {
                    key.set_raw_value(
                        &entry.name,
                        &RegValue {
                            vtype: REG_NONE,
                            bytes: Vec::new(),
                        },
                    )?;
                }
            } else if let Some(key) =
                optional(root.open_subkey_with_flags(&entry.path, KEY_READ | KEY_SET_VALUE))?
            {
                if same_value(&key, &entry.name, entry.value.as_deref())? {
                    key.delete_value(&entry.name)?;
                }
            }
        }
        Ok(())
    }

    fn apply(
        root: &RegKey,
        group: Group,
        surface: Surface,
        exe: &str,
        enabled: bool,
    ) -> Result<State, String> {
        let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
        let plan = available_registration(root, &machine, group, surface, exe)?;
        apply_plan(root, &plan, surface, exe, enabled)
            .map_err(|error| format!("Windows file integration: {error}"))
    }

    fn apply_plan(
        root: &RegKey,
        plan: &Registration,
        surface: Surface,
        exe: &str,
        enabled: bool,
    ) -> io::Result<State> {
        let assoc = matches!(surface, Surface::Association);
        let state = inspect(root, plan, surface, exe)?;
        if state == State::OtherInstallation
            || (state == State::Disabled
                && !enabled
                && (!assoc || owner(root, CAPABILITIES, exe)? != State::Enabled))
            || (state == State::Enabled && enabled)
        {
            return Ok(state);
        }
        if enabled {
            if assoc {
                write_values(
                    root,
                    &OwnedKey {
                        path: CAPABILITIES.into(),
                        values: values(&[
                            (MARKER, exe),
                            ("ApplicationName", "ZiCode Studio Desktop"),
                            (
                                "ApplicationDescription",
                                "Open browser documents, PDFs or import notes",
                            ),
                            ("ApplicationIcon", exe),
                        ]),
                    },
                )?;
            }
            for entry in &plan.owned {
                write_values(root, entry)?;
            }
            update_links(root, &plan.shared, true)?;
            if assoc {
                update_links(root, &[app_link()], true)?;
            }
        } else {
            update_links(root, &plan.shared, false)?;
            for entry in &plan.owned {
                if entry.values.iter().any(|(name, _)| name == MARKER)
                    && owner(root, &entry.path, exe)? == State::Enabled
                {
                    remove_owned_key(root, &entry.path)?;
                }
            }
            if assoc && owner(root, CAPABILITIES, exe)? == State::Enabled {
                let capabilities = [
                    format!(r"{CAPABILITIES}\FileAssociations"),
                    format!(r"{CAPABILITIES}\URLAssociations"),
                ];
                let mut remaining = false;
                for path in capabilities {
                    if let Some(key) = open(root, &path)? {
                        remaining |= key.query_info()?.values > 0;
                    }
                }
                if !remaining {
                    update_links(root, &[app_link()], false)?;
                    root.delete_subkey_all(CAPABILITIES)?;
                }
            }
        }
        inspect(root, plan, surface, exe)
    }

    fn notify_shell() {
        use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
        // Windows only requires the event; there are no associated item pointers.
        unsafe {
            SHChangeNotify(
                SHCNE_ASSOCCHANGED as i32,
                SHCNF_IDLIST,
                std::ptr::null(),
                std::ptr::null(),
            );
        }
    }

    pub fn configure(
        group: Group,
        surface: Surface,
        enabled: Option<bool>,
    ) -> Result<State, String> {
        let _guard = UPDATE_LOCK
            .lock()
            .map_err(|_| "Windows file registration is locked")?;
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        let exe = exe.to_str().ok_or("Executable path must be Unicode")?;
        let root = RegKey::predef(HKEY_CURRENT_USER);
        if let Some(enabled) = enabled {
            let state = apply(&root, group, surface, exe, enabled)?;
            if state != State::OtherInstallation {
                notify_shell();
            }
            return Ok(state);
        }
        let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
        let plan = available_registration(&root, &machine, group, surface, exe)?;
        inspect(&root, &plan, surface, exe).map_err(|error| error.to_string())
    }

    pub fn remove_current() -> Result<(), String> {
        let _guard = UPDATE_LOCK
            .lock()
            .map_err(|_| "Windows file registration is locked")?;
        let exe = std::env::current_exe().map_err(|error| error.to_string())?;
        let exe = exe.to_str().ok_or("Executable path must be Unicode")?;
        let root = RegKey::predef(HKEY_CURRENT_USER);
        let mut errors = Vec::new();
        for group in Group::ALL {
            for surface in [Surface::Association, Surface::ContextMenu] {
                if let Err(error) = apply(&root, group, surface, exe, false) {
                    errors.push(error);
                }
            }
        }
        notify_shell();
        if errors.is_empty() {
            Ok(())
        } else {
            Err(errors.join("\n"))
        }
    }
    #[cfg(test)]
    mod tests {
        use super::*;

        const EXE: &str = r"C:\Program Files\工作台\Studio.exe";
        const OTHER_EXE: &str = r"D:\Other Copy\Studio.exe";

        #[test]
        fn app_hive_roundtrip_keeps_defaults_and_other_apps() {
            let temp = tempfile::tempdir().unwrap();
            let root =
                RegKey::load_app_key(temp.path().join("file-integration.dat"), true).unwrap();
            let (pdf, _) = root.create_subkey(r"Software\Classes\.pdf").unwrap();
            pdf.set_value("", &"Existing.App").unwrap();
            let (open_with, _) = pdf.create_subkey("OpenWithProgids").unwrap();
            open_with.set_value("Existing.App", &"").unwrap();

            assert!(
                apply(&root, Group::Pdf, Surface::Association, EXE, true).unwrap()
                    == State::Enabled
            );
            assert!(
                apply(&root, Group::Pdf, Surface::ContextMenu, EXE, true).unwrap()
                    == State::Enabled
            );
            assert!(
                apply(&root, Group::Browser, Surface::Association, EXE, true).unwrap()
                    == State::Enabled
            );
            assert!(
                apply(&root, Group::Pdf, Surface::Association, OTHER_EXE, false).unwrap()
                    == State::OtherInstallation
            );
            assert!(
                apply(&root, Group::Pdf, Surface::ContextMenu, OTHER_EXE, false).unwrap()
                    == State::OtherInstallation
            );
            assert!(
                apply(&root, Group::Pdf, Surface::Association, EXE, false).unwrap()
                    == State::Disabled
            );
            assert!(
                inspect(
                    &root,
                    &registration(Group::Pdf, Surface::ContextMenu, EXE).unwrap(),
                    Surface::ContextMenu,
                    EXE
                )
                .unwrap()
                    == State::Enabled
            );
            assert!(check_links(&root, &[app_link()]).unwrap());
            assert!(
                apply(&root, Group::Browser, Surface::Association, EXE, false).unwrap()
                    == State::Disabled
            );
            assert!(!check_links(&root, &[app_link()]).unwrap());
            assert!(
                apply(&root, Group::Pdf, Surface::ContextMenu, EXE, false).unwrap()
                    == State::Disabled
            );
            assert_eq!(pdf.get_value::<String, _>("").unwrap(), "Existing.App");
            assert_eq!(
                open_with.get_value::<String, _>("Existing.App").unwrap(),
                ""
            );
            assert!(open(
                &root,
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.pdf\UserChoice"
            )
            .unwrap()
            .is_none());
        }

        #[test]
        fn shortcut_class_repairs_legacy_menu_and_removes_only_owned_entries() {
            let temp = tempfile::tempdir().unwrap();
            let root = RegKey::load_app_key(temp.path().join("user.dat"), true).unwrap();
            let machine = RegKey::load_app_key(temp.path().join("machine.dat"), true).unwrap();
            let surface = Surface::ContextMenu;
            let group = Group::Browser;
            let baseline = available_registration(&root, &machine, group, surface, EXE).unwrap();
            assert!(apply_plan(&root, &baseline, surface, EXE, true).unwrap() == State::Enabled);
            assert!(open(&root, SHORTCUT_CLASS).unwrap().is_none());
            let (existing, _) = machine
                .create_subkey(format!(r"{SHORTCUT_SHELL}\open\command"))
                .unwrap();
            existing.set_value("", &"Original shortcut opener").unwrap();
            let plan = available_registration(&root, &machine, group, surface, EXE).unwrap();
            assert!(inspect(&root, &plan, surface, EXE).unwrap() == State::Incomplete);
            assert!(apply_plan(&root, &plan, surface, EXE, true).unwrap() == State::Enabled);
            assert!(owner(&root, SHORTCUT_VERB, EXE).unwrap() == State::Enabled);
            assert!(open(&root, &format!(r"{SHORTCUT_SHELL}\open"))
                .unwrap()
                .is_none());
            assert_eq!(
                existing.get_value::<String, _>("").unwrap(),
                "Original shortcut opener"
            );

            // The previously owned verb remains removable if the machine class goes away.
            drop(existing);
            machine.delete_subkey_all(SHORTCUT_CLASS).unwrap();
            let cleanup = available_registration(&root, &machine, group, surface, EXE).unwrap();
            assert!(apply_plan(&root, &cleanup, surface, EXE, false).unwrap() == State::Disabled);
            assert!(open(&root, SHORTCUT_CLASS).unwrap().is_none());

            // A pre-existing per-user class is preserved, including its empty shell branch.
            root.create_subkey(SHORTCUT_SHELL).unwrap();
            assert!(apply_plan(&root, &plan, surface, EXE, true).unwrap() == State::Enabled);
            assert!(apply_plan(&root, &plan, surface, EXE, false).unwrap() == State::Disabled);
            assert!(open(&root, SHORTCUT_SHELL).unwrap().is_some());
            assert!(open(&root, SHORTCUT_VERB).unwrap().is_none());
        }

        #[test]
        fn partially_owned_registration_repairs_its_own_data_and_preserves_foreign_keys() {
            let temp = tempfile::tempdir().unwrap();
            let root =
                RegKey::load_app_key(temp.path().join("file-integration.dat"), true).unwrap();
            let plan = registration(Group::NotesText, Surface::Association, EXE).unwrap();
            write_values(&root, &plan.owned[0]).unwrap();
            assert!(inspect(&root, &plan, Surface::Association, EXE).unwrap() == State::Incomplete);
            assert!(
                apply(&root, Group::NotesText, Surface::Association, EXE, true).unwrap()
                    == State::Enabled
            );

            let another_plan = registration(Group::NotesBackup, Surface::ContextMenu, EXE).unwrap();
            let (foreign, _) = root.create_subkey(&another_plan.owned[0].path).unwrap();
            foreign.set_value("MUIVerb", &"Foreign action").unwrap();
            assert!(
                apply(&root, Group::NotesBackup, Surface::ContextMenu, EXE, true).unwrap()
                    == State::OtherInstallation
            );
            assert!(
                apply(&root, Group::NotesBackup, Surface::ContextMenu, EXE, false).unwrap()
                    == State::OtherInstallation
            );
            assert_eq!(
                foreign.get_value::<String, _>("MUIVerb").unwrap(),
                "Foreign action"
            );
        }
    }
}

#[cfg(windows)]
pub use registry::{configure, remove_current};

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn old_generic_json_is_never_taken_as_the_notes_backup_default() {
        let plan = registration(
            Group::NotesBackup,
            Surface::Association,
            r"C:\Program Files\ZiCode Studio\studio.exe",
        )
        .unwrap();
        assert!(plan
            .shared
            .iter()
            .all(|entry| !entry.path.contains(".json") && entry.name != ".json"));
        assert!(plan
            .shared
            .iter()
            .any(|entry| entry.name == ".zicode-notes"));
        assert_eq!(
            plan.owned[1].values[0].1,
            r#""C:\Program Files\ZiCode Studio\studio.exe" --open-associated notes-backup "%1""#
        );
    }

    #[test]
    fn menu_does_not_register_defaults_or_protocols() {
        let plan = registration(
            Group::Browser,
            Surface::ContextMenu,
            r"C:\Studio 路径\studio.exe",
        )
        .unwrap();
        assert!(plan.shared.is_empty());
        assert_eq!(plan.owned.len(), 6);
        assert!(plan
            .owned
            .iter()
            .all(|entry| entry.path.contains(r"\SystemFileAssociations\.")));
        assert!(!plan.owned.iter().any(|entry| entry.path.contains("http")));
        assert!(plan
            .owned
            .iter()
            .any(|entry| entry.values.iter().any(
                |(name, value)| name == "MUIVerb" && value == "Preview HTML in ZiCode Studio"
            )));
        let association = registration(
            Group::Browser,
            Surface::Association,
            r"C:\Studio\studio.exe",
        )
        .unwrap();
        assert!(association.shared.iter().any(|entry| entry.name == "https"));
        assert!(!association
            .shared
            .iter()
            .any(|entry| [".html", ".htm"].contains(&entry.name.as_str())));
        assert!(command(r#"C:\bad"path\studio.exe"#, Entry::WebFile).is_err());
    }
}
