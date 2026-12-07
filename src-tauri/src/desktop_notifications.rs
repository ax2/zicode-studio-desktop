//! Desktop notification command and backend smoke test.

/// Show a best-effort desktop notification for background work on supported
/// Windows, macOS and Linux notification backends.
/// Best-effort: failures are logged and never surface to the caller.
#[tauri::command]
pub fn send_desktop_notification(title: String, body: String) {
    let title: String = title.chars().take(120).collect();
    let body: String = body.chars().take(240).collect();
    if title.is_empty() {
        return;
    }
    let _ = std::thread::spawn(move || {
        if let Err(error) = notify_rust::Notification::new()
            .appname("ZiCode Studio Desktop")
            .summary(&title)
            .body(&body)
            .show()
        {
            log::warn!("[notification] failed to show desktop notification: {error}");
        }
    });
}

#[cfg(test)]
mod desktop_notification_tests {
    #[test]
    fn notification_backend_is_available_on_host() {
        // Smoke test: the Windows toast backend must accept a notification on
        // this machine. Failing here means the toast plumbing is broken (for
        // example no AppUserModelID), which the command would otherwise only
        // surface as a log warning at runtime.
        let result = notify_rust::Notification::new()
            .appname("ZiCode Studio Desktop")
            .summary("ZiCode Studio Desktop")
            .body("Desktop notification backend smoke test")
            .show();
        assert!(
            result.is_ok(),
            "desktop notification backend failed: {result:?}",
        );
    }
}
