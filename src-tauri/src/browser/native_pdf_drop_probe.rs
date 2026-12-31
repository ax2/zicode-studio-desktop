//! Opt-in Windows check using a real hidden WebView2 and shell file objects.
//! Never move the desktop cursor, use Explorer windows, or touch the clipboard.
use super::{inline_pdf, marker_pixels, pdf_fixture, picture, wait, BOUNDS, TAB};
use crate::browser::{
    engine::{
        local_pdf::Document,
        native_privacy_tests::HiddenOwner,
        native_profile_lifecycle,
        pdf_drop_surface::tests::{deliver, shell_files},
        EngineEvent, NativeBrowserEngine,
    },
    policy::BrowserPolicy,
};
use std::{
    borrow::Cow,
    sync::{atomic::AtomicBool, Arc, Mutex},
};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller4;
use windows::{
    core::{Interface, BOOL},
    Win32::{
        Foundation::{HWND, POINTL, RECT},
        System::{
            Ole::{IDropTarget, DROPEFFECT_COPY, DROPEFFECT_NONE},
            SystemServices::MK_LBUTTON,
        },
        UI::WindowsAndMessaging::{GetClassNameW, GetWindowRect, IsChild},
    },
};
use wry::WebViewExtWindows;

const WEB: &str = "313795fd-cb64-427f-9807-a6982cac1548";

#[path = "native_pdf_explorer_probe.rs"]
mod explorer;

// An ordinary browser file control. This loopback-only fixture has no form or upload.
pub(super) const UPLOAD_PAGE: &[u8] = br#"<!doctype html><title>File control</title>
<label>Choose 01 HTML here. This test does not submit the file.
<input type="file" style="display:block;width:95%;height:70vh;border:dashed"></label>
<script>
document.querySelector("input").onchange = function () {
  const safe = this.files.length === 1 && this.files[0].name === "01 HTML.html"
    && !this.files[0].webkitRelativePath && this.value === "C:\\fakepath\\01 HTML.html";
  document.title = safe ? "upload-accepted" : "upload-unexpected";
};
</script>"#;

fn allows_page_drops(view: &wry::WebView) -> bool {
    let control = view
        .controller()
        .cast::<ICoreWebView2Controller4>()
        .unwrap();
    let mut allowed = BOOL::default();
    unsafe { control.AllowExternalDrop(&mut allowed) }.unwrap();
    allowed.as_bool()
}

fn pdf_body(engine: &NativeBrowserEngine) -> (IDropTarget, POINTL) {
    let mut frame = HWND::default();
    let mut rect = RECT::default();
    unsafe {
        engine
            .view(TAB)
            .unwrap()
            .controller()
            .ParentWindow(&mut frame)
            .unwrap();
        GetWindowRect(frame, &mut rect).unwrap();
    }
    let pt = POINTL {
        x: (rect.left + rect.right) / 2,
        y: (rect.top + rect.bottom) / 2,
    };
    // The renderer class is a diagnostic assertion only. Production selects by PID and ancestry.
    wait(
        "the renderer under the PDF center has its own OLE drop target",
        || {
            engine
                .pdf_drop_targets(TAB)
                .into_iter()
                .find_map(|(hwnd, target)| {
                    let mut name = [0; 128];
                    let len = unsafe { GetClassNameW(hwnd, &mut name) } as usize;
                    if String::from_utf16_lossy(&name[..len]) != "Chrome_RenderWidgetHostHWND" {
                        return None;
                    }
                    let mut bounds = RECT::default();
                    unsafe {
                        assert!(IsChild(frame, hwnd).as_bool());
                        GetWindowRect(hwnd, &mut bounds).unwrap();
                    }
                    ((bounds.left..bounds.right).contains(&pt.x)
                        && (bounds.top..bounds.bottom).contains(&pt.y))
                    .then_some((target, pt))
                })
        },
    )
}

#[test]
#[ignore = "Real WebView2 in a hidden owner and shell objects from test files only"]
fn local_pdf_surface_receives_shell_drops() {
    let owner = HiddenOwner::new();
    let profile = tempfile::tempdir().unwrap();
    let origin = inline_pdf(Arc::new(AtomicBool::new(false)));
    let received = Arc::new(Mutex::new(Vec::new()));
    let out = received.clone();
    let mut engine = NativeBrowserEngine::new(
        profile.path().join("browser"),
        BrowserPolicy::isolated_probe(&origin).unwrap(),
        Arc::new(move |event| {
            if matches!(event, EngineEvent::DocumentsDropped { .. })
                || matches!(&event, EngineEvent::Title { tab, title, .. }
                    if tab == WEB && title.starts_with("upload-"))
            {
                out.lock()
                    .unwrap()
                    .push(serde_json::to_value(event).unwrap());
            }
        }),
    )
    .unwrap();
    let doc =
        Document::from_bytes("demo.pdf", Cow::Owned(pdf_fixture(&["0.89 0.13 0.63"]))).unwrap();
    engine.create_local_pdf(&owner, TAB, BOUNDS, doc).unwrap();
    engine.activate(Some(TAB), BOUNDS, false).unwrap();
    let view = engine.view(TAB).unwrap();
    assert!(!allows_page_drops(view));
    let bitmap = wait("PDF image received", || {
        let bitmap = picture(view);
        (marker_pixels(&bitmap) > 1500).then_some(bitmap)
    });
    if let Some(path) = std::env::var_os("STUDIO_LOCAL_PDF_DROP_CAPTURE") {
        std::fs::write(path, &bitmap).unwrap();
    }
    println!("PDF marker pixels {}", marker_pixels(&bitmap));
    let (first, center) = pdf_body(&engine);
    let html = shell_files(profile.path(), &["01 页面.html"]);
    deliver(&first, center, &html);
    // Start another drag while this is still the active registration.
    let mut interrupted = DROPEFFECT_COPY;
    unsafe { first.DragEnter(&html, MK_LBUTTON, center, &mut interrupted) }.unwrap();
    assert_eq!(interrupted, DROPEFFECT_COPY);
    engine
        .create(
            &owner,
            WEB,
            &format!("{origin}/drop-input"),
            BOUNDS,
            1.0,
            false,
        )
        .unwrap();
    engine.activate(Some(WEB), BOUNDS, false).unwrap();
    assert!(allows_page_drops(engine.view(WEB).unwrap()));
    assert!(engine.pdf_drop_targets(WEB).is_empty());
    assert!(engine.pdf_drop_targets(TAB).is_empty());
    wait("ordinary file input loaded", || {
        engine.export_ready(WEB).then_some(())
    });
    engine.activate(Some(TAB), BOUNDS, false).unwrap();
    let (second, center) = pdf_body(&engine);
    // An earlier drag cannot leak into the new registration after the user returns.
    unsafe { first.Drop(&html, Default::default(), center, &mut interrupted) }.unwrap();
    assert_eq!(interrupted, DROPEFFECT_NONE);
    let mut effect = DROPEFFECT_COPY;
    unsafe { first.DragEnter(&html, MK_LBUTTON, center, &mut effect) }.unwrap();
    assert_eq!(effect, DROPEFFECT_NONE);
    let batch = ["旅行 笔记.md", "不能打开.sample", "文本.txt"];
    deliver(&second, center, &shell_files(profile.path(), &batch));

    let events = std::mem::take(&mut *received.lock().unwrap());
    assert_eq!(events.len(), 2);
    for (event, expected) in events.iter().zip([&["01 页面.html"][..], &batch[..]]) {
        assert_eq!(event["kind"], "documentsDropped");
        assert_eq!(event["tab"], TAB);
        assert_eq!(event["unreadable"], 0);
        assert!(!event
            .to_string()
            .contains(profile.path().file_name().unwrap().to_str().unwrap()));
        let files = event["files"].as_array().unwrap();
        assert_eq!(files.len(), expected.len());
        for (file, name) in files.iter().zip(expected.iter().copied()) {
            assert_eq!(file["name"], name);
            let id = file["id"].as_str().unwrap();
            assert!(engine.take_drop(WEB, id).is_none());
            if name.ends_with(".sample") {
                assert!(engine.take_drop(TAB, id).is_none());
                continue;
            }
            let path = engine.take_drop(TAB, id).unwrap();
            assert_eq!(
                crate::associated_entry::read_file(&path, 1024).unwrap(),
                format!("fixture {name}").as_bytes()
            );
            assert!(engine.take_drop(TAB, id).is_none());
        }
    }
    assert!(engine.is_local_pdf(TAB));
    assert!(marker_pixels(&picture(engine.view(TAB).unwrap())) > 1500);
    if std::env::var("STUDIO_PDF_DROP_EXPLORER").as_deref() == Ok("1") {
        explorer::verify(&owner, &engine, &received);
    }
    engine.destroy(TAB).unwrap();
    let mut effect = DROPEFFECT_COPY;
    unsafe { second.DragEnter(&html, MK_LBUTTON, center, &mut effect) }.unwrap();
    assert_eq!(effect, DROPEFFECT_NONE);
    engine.destroy(WEB).unwrap();
    drop(engine);
    wait("test WebView2 profile has been released", || {
        native_profile_lifecycle::pending_exit(&profile.path().join("browser"))
            .is_none()
            .then_some(())
    });
    native_profile_lifecycle::shutdown();
}
