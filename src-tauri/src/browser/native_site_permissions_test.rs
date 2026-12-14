//! Native acceptance with loopback pages and synthetic browser profiles.
use super::*;
#[path = "native_download_acceptance.rs"]
mod native_download_acceptance;
use crate::browser::{
    engine::{native_privacy_tests::HiddenOwner, Bounds, EngineEvent, NativeBrowserEngine},
    policy::BrowserPolicy,
};
use std::{
    net::TcpListener,
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use webview2_com::BrowserProcessExitedEventHandler;
use windows::Win32::UI::WindowsAndMessaging::{
    DispatchMessageW, PeekMessageW, TranslateMessage, MSG, PM_REMOVE,
};

const BOUNDS: Bounds = Bounds {
    x: 0.0,
    y: 0.0,
    width: 600.0,
    height: 400.0,
};

struct TestSite {
    origin: String,
    _runtime: tokio::runtime::Runtime,
}

impl std::ops::Deref for TestSite {
    type Target = str;
    fn deref(&self) -> &str {
        &self.origin
    }
}

fn site() -> TestSite {
    site_with_page("ok")
}

fn site_with_page(page: &'static str) -> TestSite {
    site_with_routes(axum::Router::new().route("/", axum::routing::get(move || async move {
        ([("cache-control", "no-store")], axum::response::Html(page))
    })))
}

fn site_with_routes(routes: axum::Router) -> TestSite {
    let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let addr = listener.local_addr().unwrap();
    listener.set_nonblocking(true).unwrap();
    // Service preconnects independently and only reply to complete HTTP requests.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(1)
        .enable_all()
        .build()
        .unwrap();
    runtime.spawn(async move {
        let listener = tokio::net::TcpListener::from_std(listener).unwrap();
        axum::serve(listener, routes).await.unwrap();
    });
    TestSite { origin: format!("http://{addr}"), _runtime: runtime }
}

#[track_caller]
fn wait<T>(poll: impl FnMut() -> Option<T>) -> T {
    wait_for(Duration::from_secs(15), poll)
}

#[track_caller]
fn wait_for<T>(timeout: Duration, mut poll: impl FnMut() -> Option<T>) -> T {
    let deadline = Instant::now() + timeout;
    loop {
        if let Some(value) = poll() {
            return value;
        }
        assert!(
            Instant::now() < deadline,
            "Native WebView2 callback timed out after {timeout:?}"
        );
        unsafe {
            let mut msg = MSG::default();
            while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}
fn open(
    owner: &HiddenOwner,
    path: &std::path::Path,
    origin: &str,
    emit: impl Fn(EngineEvent) + Send + Sync + 'static,
) -> (NativeBrowserEngine, String) {
    let mut engine = NativeBrowserEngine::new(
        path.to_owned(),
        BrowserPolicy::isolated_probe(origin).unwrap(),
        Arc::new(emit),
    )
    .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    engine
        .create(owner, &id, origin, BOUNDS, 1.0, false)
        .unwrap();
    wait(|| engine.export_ready(&id).then_some(()));
    engine.activate(Some(&id), BOUNDS, false).unwrap();
    (engine, id)
}

fn close_profile(engine: NativeBrowserEngine, tab: &str) {
    let environment: ICoreWebView2Environment5 =
        engine.view(tab).unwrap().environment().cast().unwrap();
    let (send, receive) = mpsc::channel();
    let mut token = 0;
    unsafe {
        environment
            .add_BrowserProcessExited(
                &BrowserProcessExitedEventHandler::create(Box::new(move |_, args| {
                    let reason = args.map(|args| {
                        let mut kind = COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND::default();
                        args.BrowserProcessExitKind(&mut kind).map(|()| kind)
                    });
                    let _ = send.send(reason);
                    Ok(())
                })),
                &mut token,
            )
            .unwrap();
    }
    // Closing the last controller does not synchronously release the profile.
    // Reopening while its browser process is still shutting down is not a restart.
    drop(engine);
    let reason = wait(|| receive.try_recv().ok());
    unsafe { environment.remove_BrowserProcessExited(token).unwrap() };
    assert_eq!(
        reason.expect("Expected a WebView2 browser exit reason").unwrap(),
        COREWEBVIEW2_BROWSER_PROCESS_EXIT_KIND_NORMAL,
    );
}

fn seed(view: &wry::WebView, origin: &str) {
    let (tx, rx) = mpsc::channel();
    let profile: ICoreWebView2Profile4 = unsafe {
        view.webview()
            .cast::<ICoreWebView2_13>()
            .unwrap()
            .Profile()
            .unwrap()
            .cast()
            .unwrap()
    };
    unsafe {
        profile
            .SetPermissionState(
                COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY,
                &HSTRING::from(origin),
                COREWEBVIEW2_PERMISSION_STATE_ALLOW,
                &SetPermissionStateCompletedHandler::create(Box::new(move |status| {
                    let _ = tx.send(status);
                    Ok(())
                })),
            )
            .unwrap();
    }
    wait(|| rx.try_recv().ok()).unwrap();
}
fn action(engine: &NativeBrowserEngine, tab: &str, origin: &str, action: SiteAction) -> Result<Value, String> {
    scoped_action(engine, tab, origin, &engine.document_revision(tab)?, action)
}

// Keep the element unmuted for the policy check, but use silent PCM samples.
const MEDIA_PAGE: &str = r#"<!doctype html><script>
        async function tryPlayback() {
            const report = result => document.title = "media:" + result;
            if (document.hidden) {
                report("unexpected hidden document");
                return;
            }
            if (navigator.userActivation.hasBeenActive) {
                report("unexpected user gesture");
                return;
            }
            const wav = new Uint8Array(8044);
            wav.set([82,73,70,70,100,31,0,0,87,65,86,69,102,109,116,32,
                16,0,0,0,1,0,1,0,64,31,0,0,64,31,0,0,1,0,8,0,
                100,97,116,97,64,31,0,0]);
            wav.fill(128, 44);
            const url = URL.createObjectURL(new Blob([wav], { type: "audio/wav" }));
            const audio = new Audio(url);
            try {
                await audio.play();
                report(audio.paused || audio.muted ? "inactive" : "playing");
            } catch (error) {
                report(error.name);
            } finally {
                audio.pause();
                URL.revokeObjectURL(url);
            }
        }
        // Studio creates the WebView hidden. Exercise foreground playback only
        // after activation, without a synthetic click or a retry after rejection.
        function onVisible() {
            if (document.hidden) return;
            document.removeEventListener("visibilitychange", onVisible);
            requestAnimationFrame(() => requestAnimationFrame(tryPlayback));
        }
        document.addEventListener("visibilitychange", onVisible);
        onVisible();
    </script>"#;

fn autoplay_result(view: &wry::WebView) -> String {
    // ExecuteScript itself activates the document. Only observe the native title.
    wait(|| {
        let mut title = PWSTR::null();
        unsafe { view.webview().DocumentTitle(&mut title).unwrap() };
        take_pwstr(title).strip_prefix("media:").map(str::to_owned)
    })
}

#[test]
#[ignore = "Explicit Windows WebView2 media acceptance; silent local WAV only"]
fn autoplay_obeys_grant_and_revocation_on_fresh_documents() {
    let root = tempfile::tempdir().unwrap();
    let owner = HiddenOwner::new();
    let origin = site_with_page(MEDIA_PAGE);
    let media_tab = || open(&owner, root.path(), &origin, |event| {
        if let EngineEvent::PermissionBlocked { permission_kind, .. } = event {
            eprintln!("blocked kind {permission_kind}");
        }
    });
    let (engine, tab) = media_tab();
    let initial = autoplay_result(engine.view(&tab).unwrap());
    action(&engine, &tab, &origin, SiteAction::AllowAutoplay { confirmed: true }).unwrap();
    close_profile(engine, &tab);
    let (send, blocked) = mpsc::channel();
    let (engine, tab) = open(&owner, root.path(), &origin, move |event| {
        if let EngineEvent::PermissionBlocked { permission_kind, .. } = event {
            let _ = send.send(permission_kind);
        }
    });
    let autoplay_only = json!([{"permission":COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY.0,"allowed":true}]);
    assert_eq!(action(&engine, &tab, &origin, SiteAction::List).unwrap(), autoplay_only);
    let granted = autoplay_result(engine.view(&tab).unwrap());
    // Only execute script after the unassisted media outcome is final. Never
    // inspect position data, even if the browser unexpectedly grants access.
    let view = engine.view(&tab).unwrap();
    view.evaluate_script(r#"navigator.geolocation.getCurrentPosition(
        () => { document.title = "location:unexpected"; },
        error => { document.title = "location:" + error.code; }
    )"#).unwrap();
    assert_eq!(wait(|| blocked.try_recv().ok()), COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION.0);
    let result = wait(|| {
        let mut title = PWSTR::null();
        unsafe { view.webview().DocumentTitle(&mut title).unwrap() };
        take_pwstr(title).strip_prefix("location:").map(str::to_owned)
    });
    assert_eq!(result, "1", "expected PERMISSION_DENIED");
    assert_eq!(action(&engine, &tab, &origin, SiteAction::List).unwrap(), autoplay_only);
    action(&engine, &tab, &origin, SiteAction::Revoke {
        permission: COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY.0,
        confirmed: true,
    }).unwrap();
    close_profile(engine, &tab);
    let (engine, tab) = media_tab();
    let revoked = autoplay_result(engine.view(&tab).unwrap());
    close_profile(engine, &tab);
    assert_eq!(
        (initial.as_str(), granted.as_str(), revoked.as_str()),
        ("NotAllowedError", "playing", "NotAllowedError")
    );
}

fn scoped_action(
    engine: &NativeBrowserEngine, tab: &str, origin: &str, revision: &str, action: SiteAction,
) -> Result<Value, String> {
    let (tx, rx) = mpsc::channel();
    run(engine, tab, origin, revision, action, move |res| {
        let _ = tx.send(res);
    })?;
    wait(|| rx.try_recv().ok())
}
#[test]
#[ignore = "Explicit Windows WebView2 acceptance; private fixture, loopback only"]
fn remembered_autoplay_revocation_preserves_other_origin() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let owner = HiddenOwner::new();
    let first = site();
    let neighbor = site();
    let kind = COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY.0;
    let grant = json!([{"permission":kind,"allowed":true}]);
    let deny = json!([{"permission":kind,"allowed":false}]);
    {
        let (engine, id) = open(&owner, &profile, &first, |_| {});
        let view = engine.view(&id).unwrap();
        assert_eq!(action(&engine, &id, &first, SiteAction::AllowAutoplay { confirmed: false }).unwrap_err(), "Confirmation required");
        assert!(action(&engine, &id, &neighbor, SiteAction::AllowAutoplay { confirmed: true }).is_err());
        assert_eq!(action(&engine, &id, &first, SiteAction::List).unwrap(), json!([]));
        action(&engine, &id, &first, SiteAction::AllowAutoplay { confirmed: true }).unwrap();
        seed(view, &neighbor);
        assert_eq!(action(&engine, &id, &first, SiteAction::List).unwrap(), grant);
        close_profile(engine, &id);
    }
    {
        let (engine, id) = open(&owner, &profile, &first, |_| {});
        assert_eq!(action(&engine, &id, &first, SiteAction::List).unwrap(), grant);
        assert!(action(
            &engine,
            &id,
            &neighbor,
            SiteAction::Revoke {
                permission: kind,
                confirmed: true
            }
        )
        .is_err());
        assert!(action(
            &engine,
            &id,
            &first,
            SiteAction::Revoke {
                permission: kind,
                confirmed: false
            }
        )
        .is_err());
        assert_eq!(action(&engine, &id, &first, SiteAction::List).unwrap(), grant);
        action(
            &engine,
            &id,
            &first,
            SiteAction::Revoke {
                permission: kind,
                confirmed: true,
            },
        )
        .unwrap();
        assert_eq!(action(&engine, &id, &first, SiteAction::List).unwrap(), deny);
        close_profile(engine, &id);
    }
    {
        let (engine, id) = open(&owner, &profile, &neighbor, |_| {});
        assert_eq!(
            action(&engine, &id, &neighbor, SiteAction::List).unwrap(),
            grant
        );
        close_profile(engine, &id);
    }
    let (engine, id) = open(&owner, &profile, &first, |_| {});
    assert_eq!(
        action(&engine, &id, &first, SiteAction::List).unwrap(),
        deny
    );
    close_profile(engine, &id);
}

#[test]
#[ignore = "Explicit Windows WebView2 acceptance; private fixture, loopback only"]
fn automatic_denial_stays_out_of_saved_site_permissions() {
    let root = tempfile::tempdir().unwrap();
    let profile = root.path().join("profile");
    let owner = HiddenOwner::new();
    let origin = site();
    let (send, blocked) = mpsc::channel();
    {
        let (engine, id) = open(&owner, &profile, &origin, move |event| {
            if let EngineEvent::PermissionBlocked { permission_kind, .. } = event {
                let _ = send.send(permission_kind);
            }
        });
        let view = engine.view(&id).unwrap();
        let (send_state, state) = mpsc::channel();
        view.evaluate_script_with_callback(
            "({secure: isSecureContext, visible: document.visibilityState === 'visible'})",
            move |value| {
                let _ = send_state.send(value);
            },
        )
        .unwrap();
        let page: Value = serde_json::from_str(&wait(|| state.try_recv().ok())).unwrap();
        assert_eq!(page, json!({"secure":true,"visible":true}));
        assert_eq!(action(&engine, &id, &origin, SiteAction::List).unwrap(), json!([]));
        view.evaluate_script("navigator.geolocation.getCurrentPosition(() => {}, () => {});")
            .unwrap();
        assert_eq!(
            wait(|| blocked.try_recv().ok()),
            COREWEBVIEW2_PERMISSION_KIND_GEOLOCATION.0
        );
        assert_eq!(action(&engine, &id, &origin, SiteAction::List).unwrap(), json!([]));
        close_profile(engine, &id);
    }
    let (engine, id) = open(&owner, &profile, &origin, |_| {});
    assert_eq!(
        action(&engine, &id, &origin, SiteAction::List).unwrap(),
        json!([])
    );
    close_profile(engine, &id);
}

#[test]
#[ignore = "Explicit Windows WebView2 acceptance; private fixture, loopback only"]
fn selection_and_reload_retire_site_settings_reviews() {
    let profile = tempfile::tempdir().unwrap();
    let owner = HiddenOwner::new();
    let origin = site();
    let (mut engine, first) = open(&owner, profile.path(), &origin, |_| {});
    let peer = uuid::Uuid::new_v4().to_string();
    engine.create(&owner, &peer, &origin, BOUNDS, 1.0, false).unwrap();
    wait(|| engine.export_ready(&peer).then_some(()));

    let original = engine.document_revision(&first).unwrap();
    let view = engine.view(&first).unwrap();
    seed(view, &origin);
    let kind = COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY.0;
    let grant = json!([{"permission":kind,"allowed":true}]);
    let revoke = || SiteAction::Revoke { permission: kind, confirmed: true };
    let allow = || SiteAction::AllowAutoplay { confirmed: true };
    assert_eq!(action(&engine, &first, &origin, SiteAction::List).unwrap(), grant);
    assert_eq!(
        action(&engine, &first, &origin, SiteAction::Revoke { permission: kind, confirmed: false }).unwrap_err(),
        "Confirmation required"
    );

    engine.activate(Some(&peer), BOUNDS, false).unwrap();
    assert!(scoped_action(&engine, &first, &origin, &original, allow()).is_err());
    assert_eq!(
        scoped_action(&engine, &first, &origin, &original, revoke()).unwrap_err(),
        "Site changed. Open site settings again."
    );
    assert_eq!(action(&engine, &peer, &origin, SiteAction::List).unwrap(), grant);
    engine.activate(Some(&first), BOUNDS, false).unwrap();
    view.reload().unwrap();
    wait(|| {
        let current = engine.document_revision(&first).ok()?;
        (current != original && engine.export_ready(&first)).then_some(())
    });
    assert_eq!(
        scoped_action(&engine, &first, &origin, &original, revoke()).unwrap_err(),
        "Site changed. Open site settings again."
    );
    assert_eq!(action(&engine, &first, &origin, SiteAction::List).unwrap(), grant);

    // The settings panel hides the child view while retaining the same selected tab.
    engine.activate(None, BOUNDS, false).unwrap();
    action(&engine, &first, &origin, revoke()).unwrap();
    assert!(scoped_action(&engine, &first, &origin, &original, allow()).is_err());
    assert_eq!(
        action(&engine, &first, &origin, SiteAction::List).unwrap(),
        json!([{"permission":kind,"allowed":false}])
    );
}

#[test]
#[ignore = "Explicit Windows WebView2 acceptance; private fixture, loopback only"]
fn site_data_cleanup_requires_new_confirmation_after_same_url_reload() {
    let profile = tempfile::tempdir().unwrap();
    let owner = HiddenOwner::new();
    let origin = site();
    let (engine, tab) = open(&owner, profile.path(), &origin, |_| {});
    let view = engine.view(&tab).unwrap();
    let run_page = |script: &str| -> Value {
        let (send, receive) = mpsc::channel();
        view.evaluate_script_with_callback(script, move |result| {
            let _ = send.send(result);
        })
        .unwrap();
        serde_json::from_str(&wait(|| receive.try_recv().ok())).unwrap()
    };
    let snapshot = concat!(
        "[localStorage.getItem('studioOwnedStorage'), ",
        "document.cookie.split('; ').includes('studioOwnedCookie=fixture')]"
    );
    let starting = json!(["fixture", true]);
    assert_eq!(run_page(snapshot), json!([null, false]));
    run_page(concat!(
        "localStorage.setItem('studioOwnedStorage', 'fixture'); ",
        "document.cookie = 'studioOwnedCookie=fixture; Path=/; SameSite=Lax'; true"
    ));
    assert_eq!(run_page(snapshot), starting);

    let reviewed = engine.document_revision(&tab).unwrap();
    view.reload().unwrap();
    wait(|| {
        let current = engine.document_revision(&tab).ok()?;
        (current != reviewed && engine.export_ready(&tab)).then_some(())
    });

    for operation in [
        SiteAction::ClearStorage { confirmed: true },
        SiteAction::ClearHostCookies { confirmed: true },
    ] {
        assert_eq!(
            scoped_action(&engine, &tab, &origin, &reviewed, operation).unwrap_err(),
            "Site changed. Open site settings again."
        );
        assert_eq!(run_page(snapshot), starting);
    }
    for operation in [
        SiteAction::ClearStorage { confirmed: false },
        SiteAction::ClearHostCookies { confirmed: false },
    ] {
        assert_eq!(
            action(&engine, &tab, &origin, operation).unwrap_err(),
            "Confirmation required"
        );
        assert_eq!(run_page(snapshot), starting);
    }

    engine.activate(None, BOUNDS, false).unwrap();
    action(
        &engine,
        &tab,
        &origin,
        SiteAction::ClearStorage { confirmed: true },
    )
    .unwrap();
    assert_eq!(run_page(snapshot), json!([null, true]));
    action(
        &engine,
        &tab,
        &origin,
        SiteAction::ClearHostCookies { confirmed: true },
    )
    .unwrap();
    assert_eq!(run_page(snapshot), json!([null, false]));
    close_profile(engine, &tab);
}

#[test]
#[ignore = "Explicit Windows WebView2 reader acceptance, loopback only"]
fn reading_extracts_inline_links_and_keeps_unsafe_destinations_as_text() {
    let profile = tempfile::tempdir().unwrap();
    let owner = HiddenOwner::new();
    let origin = site_with_page(
        r##"<meta charset="utf-8"><main><p>📘 <a href="#part">中<span>文</span></a> <a href="/reference">English</a> <a href="javascript:void(0)">Unsafe</a></p><h2 id="part">Details</h2></main>"##,
    );
    let (engine, tab) = open(&owner, profile.path(), &origin, |_| {});
    let (send, receive) = mpsc::channel();
    engine
        .view(&tab)
        .unwrap()
        .evaluate_script_with_callback(include_str!("reader.js"), move |result| {
            let _ = send.send(result);
        })
        .unwrap();
    let article: Value = serde_json::from_str(&wait(|| receive.try_recv().ok())).unwrap();
    let paragraph = &article["blocks"][0];
    assert_eq!(paragraph["text"], "📘 中文 English Unsafe");
    assert_eq!(
        paragraph["links"],
        json!([
            {"start":3,"end":5,"url":format!("{}/#part", &*origin)},
            {"start":6,"end":13,"url":format!("{}/reference", &*origin)}
        ])
    );
    assert_eq!(article["blocks"][1]["fragment"], "part");
    close_profile(engine, &tab);
}
