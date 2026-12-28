pub(crate) const PRODUCT: &str = if cfg!(feature = "studio-development") {
    "ZiCode Studio Dev"
} else {
    "ZiCode Studio Desktop"
};

/// Expand the context macro once per binary: macOS emits an embedded Info.plist
/// symbol at each expansion, including calls used by the headless worker.
pub(crate) fn create() -> tauri::Context<tauri::Wry> {
    tauri::generate_context!()
}

fn instance_id(mut identifier: String, daily: bool, root: Option<&std::path::Path>) -> String {
    use sha2::{Digest, Sha256};

    // Match the existing daily binary's startup gate and single-instance IPC,
    // including older versions which do not know about the Dev selector.
    // The package name, executable, updater and installer remain channel-specific.
    if daily {
        identifier = "com.zicode.studio.desktop".into();
    }
    if let Some(root) = root {
        let digest = Sha256::digest(root.to_string_lossy().as_bytes());
        let hash = format!("{digest:x}");
        identifier.push_str(".isolated.");
        identifier.push_str(&hash[..12]);
    }
    identifier
}

/// Keep local debug and isolated acceptance processes out of the installed
/// application's single-instance namespace.
pub(crate) fn create_desktop() -> tauri::Context<tauri::Wry> {
    let mut context = create();
    let mut identifier = context.config().identifier.clone();
    if !cfg!(debug_assertions) {
        assert_eq!(
            identifier == "com.zicode.studio.desktop.development",
            cfg!(feature = "studio-development"),
            "Mismatched Studio channel and application identifier"
        );
    }
    if cfg!(debug_assertions) && !crate::desktop_profile::is_isolated() {
        identifier.push_str(".dev");
    }
    context.config_mut().identifier = instance_id(
        identifier,
        crate::desktop_profile::uses_daily_data(),
        crate::desktop_profile::root(),
    );
    context
}

#[cfg(test)]
mod tests {
    #[test]
    fn sharing_joins_the_daily_instance_only_for_the_same_data() {
        let daily = "com.zicode.studio.desktop";
        let dev = "com.zicode.studio.desktop.development";
        let root = std::path::Path::new("personal");
        for path in [None, Some(root)] {
            let id = super::instance_id(daily.into(), false, path);
            assert_eq!(super::instance_id(dev.into(), true, path), id);
            assert_ne!(super::instance_id(dev.into(), false, path), id);
        }
        assert_ne!(super::instance_id(dev.into(), true, Some(root)), daily);
    }

    #[test]
    fn debug_identity_differs_from_installed_identity() {
        let context = super::create_desktop();
        if cfg!(debug_assertions) {
            assert!(context.config().identifier.ends_with(".dev"));
            assert_ne!(
                context.config().identifier,
                super::create().config().identifier
            );
        }
    }
}
