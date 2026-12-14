//! WebView2 keeps a browser process and its writes alive after the last controller closes.
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::{Path, PathBuf},
    rc::Rc,
};
use tokio::sync::watch;
use webview2_com::{
    BrowserProcessExitedEventHandler, Microsoft::Web::WebView2::Win32::ICoreWebView2Environment5,
};
use windows::core::Interface;
use wry::{WebView, WebViewExtWindows};

#[cfg(all(test, debug_assertions))]
#[path = "native_profile_lifecycle_test.rs"]
mod tests;

pub(in super::super) const CLOSING_PROFILE: &str =
    "Browser is still closing this profile; retry opening the tab";

thread_local! {
    static PROFILES: RefCell<HashMap<PathBuf, Rc<BrowserProcess>>> = RefCell::default();
}

struct BrowserProcess {
    pid: u32,
    views: Cell<usize>,
    exited: watch::Receiver<bool>,
    environment: ICoreWebView2Environment5,
    token: i64,
}

impl BrowserProcess {
    fn observe(pid: u32, view: &WebView) -> windows::core::Result<Self> {
        let environment: ICoreWebView2Environment5 = view.environment().cast()?;
        let (exit, exited) = watch::channel(false);
        let mut token = 0;
        unsafe {
            environment.add_BrowserProcessExited(
                &BrowserProcessExitedEventHandler::create(Box::new(move |_, args| {
                    if let Some(args) = args {
                        let mut exited_pid = 0;
                        args.BrowserProcessId(&mut exited_pid)?;
                        if exited_pid == pid {
                            exit.send_replace(true);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        Ok(Self {
            pid,
            views: Cell::new(0),
            exited,
            environment,
            token,
        })
    }
}

impl Drop for BrowserProcess {
    fn drop(&mut self) {
        let _ = unsafe { self.environment.remove_BrowserProcessExited(self.token) };
    }
}

/// The UI thread must release the lease before closing its controller.
pub(super) struct ViewLease(Rc<BrowserProcess>);

impl ViewLease {
    pub(super) fn attach(directory: &Path, view: &WebView) -> windows::core::Result<Self> {
        let mut pid = 0;
        unsafe { view.webview().BrowserProcessId(&mut pid)? };
        let existing = PROFILES.with(|profiles| profiles.borrow().get(directory).cloned());
        let process = match existing {
            Some(process) if process.pid == pid && !*process.exited.borrow() => process,
            _ => {
                let process = Rc::new(BrowserProcess::observe(pid, view)?);
                let previous = PROFILES.with(|profiles| {
                    profiles
                        .borrow_mut()
                        .insert(directory.to_owned(), process.clone())
                });
                // Dropping the old COM subscription can dispatch native messages.
                drop(previous);
                process
            }
        };
        process.views.set(process.views.get() + 1);
        Ok(Self(process))
    }
}

impl Drop for ViewLease {
    fn drop(&mut self) {
        self.0.views.set(self.0.views.get() - 1);
    }
}

/// Called on the UI thread after all browser controllers have been retired.
#[allow(
    dead_code,
    reason = "The standalone engine probe does not include Studio runtime shutdown"
)]
pub(in super::super) fn shutdown() {
    let processes = PROFILES.with(|profiles| std::mem::take(&mut *profiles.borrow_mut()));
    // Unregistering a WebView2 event can dispatch native messages.
    drop(processes);
}

/// Only the final controller of this user data directory can make creation wait.
pub(in super::super) fn pending_exit(directory: &Path) -> Option<watch::Receiver<bool>> {
    let directory = dunce::simplified(directory);
    let finished = PROFILES.with(|profiles| {
        profiles
            .borrow_mut()
            .extract_if(|_, process| process.views.get() == 0 && *process.exited.borrow())
            .map(|(_, process)| process)
            .collect::<Vec<_>>()
    });
    drop(finished);
    PROFILES.with(|profiles| {
        let profiles = profiles.borrow();
        let process = profiles.get(directory)?;
        (process.views.get() == 0 && !*process.exited.borrow()).then(|| process.exited.clone())
    })
}
