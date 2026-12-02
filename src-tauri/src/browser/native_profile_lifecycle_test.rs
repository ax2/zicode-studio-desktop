use super::super::super::policy::BrowserPolicy;
use super::super::{native_privacy_tests::HiddenOwner, Bounds, NativeBrowserEngine};
use super::{pending_exit, CLOSING_PROFILE};
use std::{
    path::Path,
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use webview2_com::{
    take_pwstr, GetNonDefaultPermissionSettingsCompletedHandler,
    Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Profile4, ICoreWebView2_13, COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
        COREWEBVIEW2_PERMISSION_STATE, COREWEBVIEW2_PERMISSION_STATE_DENY,
    },
    SetPermissionStateCompletedHandler,
};
use windows::{
    core::{Interface, HSTRING, PWSTR},
    Win32::UI::WindowsAndMessaging::{
        DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
    },
};
use wry::WebViewExtWindows;

const ORIGIN: &str = "https://studio-permission-fixture.example";
const BOUNDS: Bounds = Bounds {
    x: 0.0,
    y: 0.0,
    width: 600.0,
    height: 400.0,
};

fn wait<T>(mut poll: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(15);
    loop {
        if let Some(value) = poll() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "WebView2 profile callback timed out"
        );
        unsafe {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn create(engine: &mut NativeBrowserEngine, owner: &HiddenOwner) -> String {
    let tab = uuid::Uuid::new_v4().to_string();
    engine
        .create(owner, &tab, "about:blank", BOUNDS, 1.0, false)
        .unwrap();
    tab
}

fn engine(directory: &Path) -> NativeBrowserEngine {
    NativeBrowserEngine::new(
        directory.to_owned(),
        BrowserPolicy::public_web(),
        Arc::new(|_| {}),
    )
    .unwrap()
}

fn pid(engine: &NativeBrowserEngine, tab: &str) -> u32 {
    let mut pid = 0;
    unsafe {
        engine
            .view(tab)
            .unwrap()
            .webview()
            .BrowserProcessId(&mut pid)
    }
    .unwrap();
    assert_ne!(pid, 0);
    pid
}

fn profile(engine: &NativeBrowserEngine, tab: &str) -> ICoreWebView2Profile4 {
    unsafe {
        engine
            .view(tab)
            .unwrap()
            .webview()
            .cast::<ICoreWebView2_13>()
            .unwrap()
            .Profile()
            .unwrap()
            .cast()
            .unwrap()
    }
}

fn deny_autoplay(profile: &ICoreWebView2Profile4) {
    let (send, receive) = mpsc::channel();
    unsafe {
        profile
            .SetPermissionState(
                COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
                &HSTRING::from(ORIGIN),
                COREWEBVIEW2_PERMISSION_STATE_DENY,
                &SetPermissionStateCompletedHandler::create(Box::new(move |result| {
                    let _ = send.send(result);
                    Ok(())
                })),
            )
            .unwrap();
    }
    wait(|| receive.try_recv().ok()).unwrap();
}

fn autoplay(profile: &ICoreWebView2Profile4) -> Option<COREWEBVIEW2_PERMISSION_STATE> {
    let (send, receive) = mpsc::channel();
    unsafe {
        profile
            .GetNonDefaultPermissionSettings(
                &GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(
                    move |result, settings| {
                        result?;
                        let settings = settings.unwrap();
                        let mut count = 0;
                        settings.Count(&mut count)?;
                        let mut found = None;
                        for index in 0..count {
                            let item = settings.GetValueAtIndex(index)?;
                            let mut origin = PWSTR::null();
                            let mut kind = Default::default();
                            item.PermissionOrigin(&mut origin)?;
                            item.PermissionKind(&mut kind)?;
                            if tauri::Url::parse(&take_pwstr(origin))
                                .is_ok_and(|url| url.origin().ascii_serialization() == ORIGIN)
                                && kind == COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY
                            {
                                let mut state = Default::default();
                                item.PermissionState(&mut state)?;
                                found = Some(state);
                            }
                        }
                        let _ = send.send(found);
                        Ok(())
                    },
                )),
            )
            .unwrap();
    }
    wait(|| receive.try_recv().ok())
}

#[test]
#[ignore = "Explicit Windows WebView2 acceptance with hidden owners and fresh user data folders"]
fn waits_for_last_controller_across_windows_before_reopening_profile() {
    let root = tempfile::tempdir().unwrap();
    let shared = root.path().join("shared");
    let different = root.path().join("different");
    let first_owner = HiddenOwner::new();
    let peer_owner = HiddenOwner::new();
    let different_owner = HiddenOwner::new();
    let mut first = engine(&shared);
    let mut peer = engine(&shared);
    let mut other = engine(&different);
    let first_tab = create(&mut first, &first_owner);
    let peer_tab = create(&mut peer, &peer_owner);
    let other_tab = create(&mut other, &different_owner);
    let first_pid = pid(&first, &first_tab);
    assert_eq!(pid(&peer, &peer_tab), first_pid);
    assert_ne!(pid(&other, &other_tab), first_pid);

    first.destroy(&first_tab).unwrap();
    assert!(pending_exit(&shared).is_none());
    let same_process_tab = create(&mut first, &first_owner);
    assert_eq!(pid(&first, &same_process_tab), first_pid);
    first.destroy(&same_process_tab).unwrap();

    let denied = Some(COREWEBVIEW2_PERMISSION_STATE_DENY);
    deny_autoplay(&profile(&peer, &peer_tab));
    assert_eq!(autoplay(&profile(&peer, &peer_tab)), denied);
    assert_eq!(autoplay(&profile(&other, &other_tab)), None);
    // Retire the entire last owner. Its transport may be a different environment
    // than the first owner which registered the process exit observation.
    drop(peer);
    let exit = pending_exit(&shared).expect("closing shared profile has an exit barrier");
    assert!(pending_exit(&different).is_none());
    let premature = uuid::Uuid::new_v4().to_string();
    assert_eq!(
        first.create(&first_owner, &premature, "about:blank", BOUNDS, 1.0, false),
        Err(CLOSING_PROFILE.into())
    );
    assert!(first.view(&premature).is_err());
    wait(|| (*exit.borrow()).then_some(()));
    assert!(pending_exit(&shared).is_none());

    let reopened = create(&mut first, &first_owner);
    assert_ne!(pid(&first, &reopened), first_pid);
    assert_eq!(autoplay(&profile(&first, &reopened)), denied);
    assert_eq!(autoplay(&profile(&other, &other_tab)), None);
    drop(first);
    drop(other);
    wait(|| (pending_exit(&shared).is_none() && pending_exit(&different).is_none()).then_some(()));
}
