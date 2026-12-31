//! Optional visible Windows Shell view next to the actual Studio PDF renderer.
//! The developer supplies the gestures. Only this test's generated names are redeemed.
use super::{marker_pixels, picture, HiddenOwner, NativeBrowserEngine, BOUNDS, TAB, WEB};
use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::{
    sync::Mutex,
    time::{Duration, Instant},
};
use windows::{
    core::{w, HSTRING},
    Win32::{
        Foundation::{HWND, RECT},
        System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
        UI::{
            Shell::{
                ExplorerBrowser, IExplorerBrowser, IShellItem, SHCreateItemFromParsingName,
                EBO_NAVIGATEONCE, EBO_NOPERSISTVIEWSTATE, EBO_NOTRAVELLOG, FOLDERSETTINGS,
                FVM_DETAILS, FWF_NOGROUPING, SBSP_ABSOLUTE,
            },
            WindowsAndMessaging::{
                DispatchMessageW, GetWindowLongPtrW, IsWindow, PeekMessageW, SetWindowLongPtrW,
                SetWindowPos, SetWindowTextW, ShowWindow, TranslateMessage, GWL_EXSTYLE, GWL_STYLE,
                MSG, PM_REMOVE, SWP_NOZORDER, SW_SHOWNORMAL, WS_CLIPCHILDREN, WS_EX_NOACTIVATE,
                WS_EX_TOOLWINDOW,
            },
        },
    },
};

const NAMES: [&str; 4] = [
    "01 HTML.html",
    "02 旅行笔记.md",
    "03 未知.sample",
    "04 文本.txt",
];

struct Folder(IExplorerBrowser);

impl Drop for Folder {
    fn drop(&mut self) {
        let _ = unsafe { self.0.Destroy() };
    }
}

fn show_folder(hwnd: HWND, directory: &std::path::Path) -> Folder {
    let settings = FOLDERSETTINGS {
        ViewMode: FVM_DETAILS.0 as u32,
        fFlags: FWF_NOGROUPING.0 as u32,
    };
    let bounds = RECT {
        left: 0,
        top: 0,
        right: 324,
        bottom: 520,
    };
    unsafe {
        let shell: IExplorerBrowser =
            CoCreateInstance(&ExplorerBrowser, None, CLSCTX_INPROC_SERVER).unwrap();
        shell.Initialize(hwnd, &bounds, Some(&settings)).unwrap();
        let folder = Folder(shell);
        folder
            .0
            .SetOptions(EBO_NAVIGATEONCE | EBO_NOTRAVELLOG | EBO_NOPERSISTVIEWSTATE)
            .unwrap();
        let path = HSTRING::from(dunce::simplified(directory).as_os_str());
        let item: IShellItem = SHCreateItemFromParsingName(&path, None).unwrap();
        folder.0.BrowseToObject(&item, SBSP_ABSOLUTE).unwrap();
        // This owner was created hidden for the noninteractive part of this same test.
        let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        SetWindowLongPtrW(
            hwnd,
            GWL_EXSTYLE,
            style & !((WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW).0 as isize),
        );
        // The STATIC test owner repaints when its title changes. Clip the shell child.
        let style = GetWindowLongPtrW(hwnd, GWL_STYLE);
        SetWindowLongPtrW(hwnd, GWL_STYLE, style | WS_CLIPCHILDREN.0 as isize);
        SetWindowPos(hwnd, None, 60, 60, 990, 568, SWP_NOZORDER).unwrap();
        SetWindowTextW(hwnd, w!("Studio PDF 1684 - Drag 01 onto the PDF")).unwrap();
        let _ = ShowWindow(hwnd, SW_SHOWNORMAL);
        folder
    }
}

fn next_event(hwnd: HWND, received: &Mutex<Vec<serde_json::Value>>) -> serde_json::Value {
    let deadline = Instant::now() + Duration::from_secs(420);
    loop {
        assert!(
            unsafe { IsWindow(Some(hwnd)) }.as_bool(),
            "Explorer fixture closed"
        );
        assert!(
            Instant::now() < deadline,
            "No drop received by the expected control"
        );
        if let Some(event) = received.lock().unwrap().pop() {
            return event;
        }
        unsafe {
            let mut message = MSG::default();
            while PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        std::thread::sleep(Duration::from_millis(12));
    }
}

pub(super) fn verify(
    owner: &HiddenOwner,
    engine: &NativeBrowserEngine,
    received: &Mutex<Vec<serde_json::Value>>,
) {
    let RawWindowHandle::Win32(handle) = owner.window_handle().unwrap().as_raw() else {
        unreachable!()
    };
    let hwnd = HWND(handle.hwnd.get() as _);
    let directory = tempfile::tempdir().unwrap();
    for name in NAMES {
        std::fs::write(directory.path().join(name), format!("sample {name}")).unwrap();
    }
    let _folder = show_folder(hwnd, directory.path());
    let bounds = crate::browser::engine::Bounds {
        x: 328.0,
        width: 640.0,
        height: 520.0,
        ..BOUNDS
    };
    engine.activate(Some(TAB), bounds, false).unwrap();
    for names in [&NAMES[..1], &NAMES[..]] {
        let event = next_event(hwnd, received);
        let files = event["files"].as_array().unwrap();
        assert_eq!(event["tab"], TAB);
        assert_eq!(event["unreadable"], 0);
        assert_eq!(files.len(), names.len());
        for (entry, name) in files.iter().zip(names) {
            assert_eq!(entry["name"], *name);
            let id = entry["id"].as_str().unwrap();
            let actual = engine.take_drop(TAB, id);
            if name.ends_with(".sample") {
                assert!(actual.is_none());
            } else {
                let expected = directory.path().join(name);
                assert_eq!(
                    dunce::simplified(&actual.unwrap()),
                    dunce::simplified(&expected)
                );
                assert_eq!(
                    crate::associated_entry::read_file(&expected, 1024).unwrap(),
                    format!("sample {name}").as_bytes()
                );
            }
            assert!(engine.take_drop(TAB, id).is_none());
        }
        println!(
            "Explorer to PDF body: {} item(s), order and scoped reads verified",
            names.len()
        );
        if names.len() == 1 {
            engine.activate(Some(WEB), bounds, false).unwrap();
            engine.activate(Some(TAB), bounds, false).unwrap();
            unsafe { SetWindowTextW(hwnd, w!("Studio PDF 1684 - Drag all 4 onto the PDF")) }
                .unwrap();
        }
    }
    assert!(marker_pixels(&picture(engine.view(TAB).unwrap())) > 1500);
    engine.activate(Some(WEB), bounds, false).unwrap();
    println!(
        "File picker fixture under TEMP: {}\\{}",
        directory.path().file_name().unwrap().to_string_lossy(),
        NAMES[0]
    );
    unsafe {
        SetWindowTextW(
            hwnd,
            w!("Studio PDF 1684 - Verify 01 in the web file input"),
        )
    }
    .unwrap();
    let page = next_event(hwnd, received);
    assert_eq!(page["tab"], WEB);
    assert_eq!(page["title"], "upload-accepted");
    assert!(received.lock().unwrap().is_empty());
    println!("Ordinary file input received one name and a masked path, no host ticket");
}
