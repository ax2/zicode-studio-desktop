//! A fixed, local MV3 fixture for the debug engine probe. No caller-supplied extension path.
use super::{
    engine::NativeBrowserEngine, evaluate, policy::BrowserPolicy, require, ui, wait_page, A, BOX,
    ENGINE, SHELL,
};
use serde_json::{json, Value};
use std::{
    path::Path,
    sync::{mpsc, Arc},
    time::Duration,
};
use tauri::{AppHandle, Manager};
use webview2_com::{
    BrowserExtensionEnableCompletedHandler, BrowserExtensionRemoveCompletedHandler,
    Microsoft::Web::WebView2::Win32::{ICoreWebView2Profile7, ICoreWebView2_13},
    ProfileAddBrowserExtensionCompletedHandler, ProfileGetBrowserExtensionsCompletedHandler,
};
use windows::core::{Interface, BOOL, HSTRING};
use wry::WebViewExtWindows;

type Reply<T> = mpsc::Sender<Result<T, String>>;

// Keep COM values on the UI thread. Wait for each native callback on the probe thread.
fn request<T: Send + 'static>(
    app: &AppHandle,
    start: impl FnOnce(ICoreWebView2Profile7, Reply<T>) -> windows::core::Result<()> + Send + 'static,
) -> Result<T, String> {
    let (tx, rx) = mpsc::channel();
    ui(app, move |_| {
        ENGINE.with(|slot| {
            let slot = slot.borrow();
            let view = slot.as_ref().ok_or("Missing engine")?.view(A)?;
            let native = view.webview();
            let mut messages = BOOL::default();
            let mut objects = BOOL::default();
            let profile = unsafe {
                let settings = native.Settings().map_err(|e| e.to_string())?;
                settings
                    .IsWebMessageEnabled(&mut messages)
                    .map_err(|e| e.to_string())?;
                settings
                    .AreHostObjectsAllowed(&mut objects)
                    .map_err(|e| e.to_string())?;
                require(
                    !messages.as_bool() && !objects.as_bool(),
                    "Native bridge unexpectedly enabled",
                )?;
                native
                    .cast::<ICoreWebView2_13>()
                    .and_then(|v| v.Profile())
                    .and_then(|p| p.cast::<ICoreWebView2Profile7>())
            }
            .map_err(|e| e.to_string())?;
            start(profile, tx).map_err(|e| e.to_string())
        })
    })?;
    rx.recv_timeout(Duration::from_secs(10))
        .map_err(|e| e.to_string())?
}

#[derive(Clone, Copy)]
enum Action {
    Absent,
    Disable,
    Enable,
    Remove,
}

fn extension_id(
    item: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2BrowserExtension,
) -> Result<String, String> {
    let mut value = windows::core::PWSTR::null();
    unsafe {
        item.Id(&mut value).map_err(|e| e.to_string())?;
    }
    let id = webview2_com::take_pwstr(value);
    require(!id.is_empty(), "Missing extension identity")?;
    Ok(id)
}

fn change(app: &AppHandle, id: &str, action: Action) -> Result<(), String> {
    let id = id.to_owned();
    request(app, move |profile, tx| unsafe {
        profile.GetBrowserExtensions(&ProfileGetBrowserExtensionsCompletedHandler::create(
            Box::new(move |status, list| {
                let result = (|| -> Result<(), String> {
                    status.map_err(|e| e.to_string())?;
                    let list = list.ok_or("No extension list")?;
                    let mut count = 0;
                    list.Count(&mut count).map_err(|e| e.to_string())?;
                    let mut found = None;
                    for index in 0..count {
                        let candidate = list.GetValueAtIndex(index).map_err(|e| e.to_string())?;
                        if extension_id(&candidate)? == id {
                            require(found.is_none(), "Duplicate extension identity")?;
                            found = Some(candidate);
                        }
                    }
                    if matches!(action, Action::Absent) {
                        return require(found.is_none(), "Fixture unexpectedly registered");
                    }
                    let item = found.ok_or("Missing fixture")?;
                    let mut enabled = BOOL::default();
                    item.IsEnabled(&mut enabled).map_err(|e| e.to_string())?;
                    require(
                        enabled.as_bool() == matches!(action, Action::Disable | Action::Remove),
                        "Unexpected previous extension state",
                    )?;
                    let done = tx.clone();
                    if matches!(action, Action::Enable | Action::Disable) {
                        let value = matches!(action, Action::Enable);
                        item.Enable(
                            value,
                            &BrowserExtensionEnableCompletedHandler::create(Box::new(
                                move |status| {
                                    let _ = done.send(status.map_err(|e| e.to_string()));
                                    Ok(())
                                },
                            )),
                        )
                    } else {
                        item.Remove(&BrowserExtensionRemoveCompletedHandler::create(Box::new(
                            move |status| {
                                let _ = done.send(status.map_err(|e| e.to_string()));
                                Ok(())
                            },
                        )))
                    }
                    .map_err(|e| e.to_string())
                })();
                if result.is_err() || matches!(action, Action::Absent) {
                    let _ = tx.send(result);
                }
                Ok(())
            }),
        ))
    })
}

fn check_page(app: &AppHandle, origin: &str, path: &str, expected: &str) -> Result<(), String> {
    let url = format!("{origin}/{path}?visit={}", uuid::Uuid::new_v4());
    let target = url.clone();
    ui(app, move |_| {
        ENGINE.with(|slot| {
            slot.borrow()
                .as_ref()
                .ok_or("Missing engine")?
                .navigate(A, &target)
        })
    })?;
    let page = wait_page(app, A, &format!("Browser fixture {}", path.to_uppercase()))?;
    require(page["url"] == url, "Unexpected fixture URL")?;
    for key in ["tauri", "internal", "token"] {
        require(page[key] == "undefined", "Page bridge exposed")?;
    }
    require(
        evaluate(app, A, "typeof window.__zicodeHostFetch")? == "undefined",
        "Studio Host adapter exposed to page",
    )?;
    for _ in 0..30 {
        let value = evaluate(
            app,
            A,
            "document.documentElement.dataset.extensionProof || ''",
        )?;
        if value != "" && (expected.is_empty() || value != "pending") {
            return require(value == expected, "Unexpected content script proof");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    require(expected.is_empty(), "Missing extension proof")
}

fn open_profile(app: &AppHandle, profile: std::path::PathBuf, origin: &str) -> Result<(), String> {
    let policy = BrowserPolicy::isolated_probe(origin)?;
    ui(app, move |app| {
        let parent = app.get_webview_window(SHELL).ok_or("Missing shell")?;
        let mut engine = NativeBrowserEngine::new(profile, policy, Arc::new(|_| {}))?;
        engine.extension_probe = true;
        engine.create(&parent, A, "about:blank", BOX, 1.0, false)?;
        ENGINE.with(|slot| *slot.borrow_mut() = Some(engine));
        Ok(())
    })
}

// A second profile has extension support but must not inherit the first profile's add-on.
fn verify_peer(app: &AppHandle, dir: &Path, origin: &str, id: &str) -> Result<(), String> {
    thread_local! {
        static SAVED: std::cell::RefCell<Option<NativeBrowserEngine>> = const { std::cell::RefCell::new(None) };
    }
    let swap = |_: &AppHandle| {
        ENGINE.with(|current| SAVED.with(|saved| current.swap(saved)));
        Ok(())
    };
    ui(app, swap)?;
    let result = (|| {
        open_profile(app, dir.join("peer"), origin)?;
        change(app, id, Action::Absent)?;
        check_page(app, origin, "a", "")
    })();
    ui(app, swap)?;
    ui(app, |_| {
        SAVED.with(|slot| drop(slot.take()));
        Ok(())
    })?;
    result
}

fn browser_pid(app: &AppHandle) -> Result<u32, String> {
    ui(app, |_| {
        ENGINE.with(|slot| {
            let slot = slot.borrow();
            let native = slot.as_ref().ok_or("Missing engine")?.view(A)?.webview();
            let mut pid = 0;
            unsafe {
                native
                    .BrowserProcessId(&mut pid)
                    .map_err(|e| e.to_string())?;
            }
            require(pid != 0, "Missing browser process")?;
            Ok(pid)
        })
    })
}

pub fn verify(app: &AppHandle, root: &Path, origin: &str, phase: &str) -> Result<Value, String> {
    let dir = root.join("extension-probe");
    let fixture = dir.join("fixture");
    let profile = dir.join("profile");
    let manifest = json!({"manifest_version":3,"name":"Studio native probe","version":"1.0","permissions":["storage"],
        "background":{"service_worker":"worker.js"},
        "content_scripts":[{"matches":["http://127.0.0.1/a*"],"js":["sample.js"],"run_at":"document_end"}]});
    // Both isolated worlds must be free of Studio capabilities. Send only a
    // fixed proof, never page data, through the extension's internal channel.
    let isolated = r#"["__TAURI__","__TAURI_INTERNALS__","__zicodeDesktopToken","__zicodeHostFetch"]
        .every(key => typeof globalThis[key] === "undefined") && !globalThis.chrome?.webview"#;
    let worker = format!(
        r#"chrome.runtime.onMessage.addListener((message, sender, reply) => {{
        if (message !== "check" || sender.id !== chrome.runtime.id ||
            !sender.url || new URL(sender.url).origin !== {} || !({isolated})) return false;
        chrome.storage.local.get("marker").then(({{marker}}) => reply(marker), () => reply("failed"));
        return true;
    }});"#,
        json!(origin)
    );
    let script = format!(
        r#"if(location.origin==={}) (async()=>{{
        const d=document.documentElement.dataset;
        d.extensionProof="pending";
        if(!({isolated})){{d.extensionProof="bridge";return;}}
        const {{marker}}=await chrome.storage.local.get("marker");
        await chrome.storage.local.set({{marker:"saved"}});
        const proof=await chrome.runtime.sendMessage("check");
        d.extensionProof=proof==="saved" ? (marker || "fresh") : "worker-failed";
    }})().catch(()=>document.documentElement.dataset.extensionProof="failed");"#,
        json!(origin)
    );
    let files = [
        ("manifest.json", manifest.to_string()),
        ("sample.js", script),
        ("worker.js", worker),
    ];
    if phase != "extension" {
        for path in [&dir, &fixture, &profile] {
            require(
                path.canonicalize().as_ref().ok() == Some(path) && path.is_dir(),
                "Unexpected profile or fixture directory",
            )?;
        }
        for (name, expected) in files {
            let path = fixture.join(name);
            require(
                path.canonicalize().as_ref().ok() == Some(&path)
                    && std::fs::read_to_string(path).ok() == Some(expected),
                "Fixture changed before restart",
            )?;
        }
        let previous = if phase == "extension-resume" {
            "extension"
        } else {
            "extension-resume"
        };
        let report: Value = serde_json::from_slice(
            &std::fs::read(root.join(format!("report-{previous}.json")))
                .map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        require(
            report["status"] == "passed" && report["phase"] == previous,
            "Invalid prior extension report",
        )?;
        let id = report["id"].as_str().ok_or("Missing fixture identity")?;
        require(
            id.len() == 32 && id.bytes().all(|ch| (b'a'..=b'p').contains(&ch)),
            "Invalid fixture identity",
        )?;
        open_profile(app, profile, origin)?;
        let pid = browser_pid(app)?;
        require(
            report["browserPid"]
                .as_u64()
                .ok_or("Missing previous browser PID")?
                != u64::from(pid),
            "Previous browser still in use",
        )?;
        if phase == "extension-removed" {
            change(app, id, Action::Absent)?;
            check_page(app, origin, "a", "")?;
            return Ok(
                json!({"status":"passed","phase":phase,"browserPid":pid,"id":id,"absentAfterRestart":true}),
            );
        }
        check_page(app, origin, "a", "")?;
        change(app, id, Action::Enable)?;
        check_page(app, origin, "b", "")?;
        check_page(app, origin, "a", "saved")?;
        change(app, id, Action::Remove)?;
        change(app, id, Action::Absent)?;
        check_page(app, origin, "b", "")?;
        check_page(app, origin, "a", "")?;

        return Ok(
            json!({"status":"passed","phase":phase,"browserPid":pid,"id":id,"disabledAfterRestart":true,"removed":true,"storage":"saved","workerReply":true}),
        );
    }
    std::fs::create_dir(&dir)
        .and_then(|_| std::fs::create_dir(&fixture))
        .map_err(|e| e.to_string())?;
    for (name, contents) in files {
        std::fs::write(fixture.join(name), contents).map_err(|e| e.to_string())?;
    }
    open_profile(app, profile, origin)?;
    let id = request(app, move |profile, tx| unsafe {
        profile.AddBrowserExtension(
            &HSTRING::from(dunce::simplified(&fixture).as_os_str()),
            &ProfileAddBrowserExtensionCompletedHandler::create(Box::new(move |status, item| {
                let _ = tx.send(
                    status
                        .map_err(|e| e.to_string())
                        .and_then(|_| extension_id(&item.ok_or("No extension returned")?)),
                );
                Ok(())
            })),
        )
    })?;
    check_page(app, origin, "a", "fresh")?;
    check_page(app, origin, "b", "")?;
    verify_peer(app, &dir, origin, &id)?;
    change(app, &id, Action::Disable)?;
    check_page(app, origin, "a", "")?;
    let pid = browser_pid(app)?;
    Ok(
        json!({"status":"passed","phase":phase,"browserPid":pid,"id":id,"nativeBridgesDisabled":true,"workerReply":true,"peerIsolated":true,"matched":true,"disabled":true,"nonMatching":true}),
    )
}
