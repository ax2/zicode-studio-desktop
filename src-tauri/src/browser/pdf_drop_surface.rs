//! Track only the browser-process descendants of one local PDF controller.
//! WebView2 can attach or replace those windows after the initial Wry enumeration.
#[path = "pdf_drop_target.rs"]
mod target;
#[cfg(test)]
#[path = "pdf_drop_target_tests.rs"]
pub(crate) mod tests;

use super::{event_lifetime::Emit, pdf_drop::Pending, EngineEvent};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    rc::{Rc, Weak},
};
use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller4;
use windows::{
    core::{Interface, Result, Weak as ComWeak, BOOL},
    Win32::{
        Foundation::{DRAGDROP_E_ALREADYREGISTERED, E_INVALIDARG, HWND, LPARAM},
        System::Ole::{
            IDropTarget, OleInitialize, OleUninitialize, RegisterDragDrop, RevokeDragDrop,
        },
        UI::{
            Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK},
            WindowsAndMessaging::{
                EnumChildWindows, GetWindowThreadProcessId, IsChild, CHILDID_SELF,
                EVENT_OBJECT_CREATE, EVENT_OBJECT_PARENTCHANGE, EVENT_OBJECT_SHOW, OBJID_WINDOW,
                WINEVENT_OUTOFCONTEXT,
            },
        },
    },
};
use wry::WebViewExtWindows;

thread_local! {
    static SCOPES: RefCell<HashMap<isize, Weak<Scope>>> = RefCell::default();
}

struct Ole;
impl Drop for Ole {
    fn drop(&mut self) {
        unsafe { OleUninitialize() };
    }
}

struct Registered {
    hwnd: HWND,
    // A drag source can retain its interface across a tab switch. Never revive an old drag.
    _lifetime: Rc<()>,
    // OLE owns the reference. If the browser revoked it, we must not remove a replacement.
    target: ComWeak<IDropTarget>,
}

struct Scope {
    frame: HWND,
    pid: u32,
    active: Cell<bool>,
    live: Box<dyn Fn() -> bool>,
    refreshing: Cell<bool>,
    changed: Cell<bool>,
    targets: RefCell<Vec<Registered>>,
    pending: Rc<Pending>,
    emit: Emit,
    tab: String,
}

pub(super) struct Surface {
    scope: Rc<Scope>,
    hooks: RefCell<Vec<HWINEVENTHOOK>>,
    _ole: Ole,
}

impl Surface {
    pub(super) fn attach(
        view: &wry::WebView,
        tab: &str,
        pending: Rc<Pending>,
        live: impl Fn() -> bool + 'static,
        emit: Emit,
    ) -> Result<Self> {
        let mut frame = HWND::default();
        let mut pid = 0;
        unsafe {
            let controller = view.controller();
            controller
                .cast::<ICoreWebView2Controller4>()?
                .SetAllowExternalDrop(false)?;
            controller.ParentWindow(&mut frame)?;
            view.webview().BrowserProcessId(&mut pid)?;
        }
        // Never install a process-wide or system-wide observer when the PID is missing.
        if frame.is_invalid() || pid == 0 || pid == std::process::id() {
            return Err(E_INVALIDARG.into());
        }
        unsafe { OleInitialize(None)? };
        Ok(Self {
            scope: Rc::new(Scope {
                frame,
                pid,
                pending,
                emit,
                live: Box::new(live),
                tab: tab.to_owned(),
                active: Cell::new(false),
                refreshing: Cell::new(false),
                changed: Cell::new(false),
                targets: RefCell::default(),
            }),
            hooks: RefCell::default(),
            _ole: Ole,
        })
    }

    fn observe(&self) {
        for (start, end) in [
            (EVENT_OBJECT_CREATE, EVENT_OBJECT_SHOW),
            (EVENT_OBJECT_PARENTCHANGE, EVENT_OBJECT_PARENTCHANGE),
        ] {
            let hook = unsafe {
                SetWinEventHook(
                    start,
                    end,
                    None,
                    Some(on_window),
                    self.scope.pid,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
            };
            if hook.is_invalid() {
                log::warn!("PDF drop observer unavailable; refreshing on presentation only");
                continue;
            }
            SCOPES.with(|scopes| {
                scopes
                    .borrow_mut()
                    .insert(hook.0 as isize, Rc::downgrade(&self.scope));
            });
            self.hooks.borrow_mut().push(hook);
        }
    }

    pub(super) fn present(&self, active: bool) {
        // Layout can present the same view every frame. Only a visible PDF needs hooks.
        if self.scope.active.replace(active) == active {
            if active && (self.hooks.borrow().len() < 2 || self.scope.targets.borrow().is_empty()) {
                self.scope.refresh();
            }
            return;
        }
        if active {
            self.observe();
        } else {
            for hook in self.hooks.take() {
                let _ = SCOPES.try_with(|scopes| scopes.borrow_mut().remove(&(hook.0 as isize)));
                let _ = unsafe { UnhookWinEvent(hook) };
            }
        }
        self.scope.refresh();
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        self.present(false);
    }
}

unsafe extern "system" fn on_window(
    hook: HWINEVENTHOOK,
    _: u32,
    hwnd: HWND,
    object: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    if object != OBJID_WINDOW.0 || child != CHILDID_SELF as i32 || hwnd.is_invalid() {
        return;
    }
    let Ok(Some(scope)) = SCOPES.try_with(|scopes| {
        scopes
            .borrow()
            .get(&(hook.0 as isize))
            .and_then(Weak::upgrade)
    }) else {
        return;
    };
    if scope.active.get()
        && (scope.owns(hwnd) || scope.targets.borrow().iter().any(|t| t.hwnd == hwnd))
    {
        scope.refresh();
    }
}

fn descendants(frame: HWND) -> Vec<HWND> {
    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
        // EnumChildWindows is synchronous. Do not call COM from inside the enumeration.
        unsafe { &mut *(data.0 as *mut Vec<HWND>) }.push(hwnd);
        true.into()
    }
    let mut children = Vec::new();
    let _ = unsafe {
        EnumChildWindows(
            Some(frame),
            Some(collect),
            LPARAM(std::ptr::from_mut(&mut children) as isize),
        )
    };
    children
}

fn process(hwnd: HWND) -> u32 {
    let mut pid = 0;
    unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
    pid
}

impl Scope {
    fn owns(&self, hwnd: HWND) -> bool {
        process(hwnd) == self.pid && unsafe { IsChild(self.frame, hwnd).as_bool() }
    }

    fn accepts(&self, hwnd: HWND) -> bool {
        self.active.get() && (self.live)() && self.owns(hwnd)
    }

    fn refresh(self: &Rc<Self>) {
        // Cross-process OLE registration can dispatch nested window events.
        if self.refreshing.replace(true) {
            self.changed.set(true);
            return;
        }
        loop {
            self.changed.set(false);
            let mut keep = Vec::new();
            for item in self.targets.take() {
                if item.target.upgrade().is_none() || process(item.hwnd) != self.pid {
                    continue;
                }
                if self.accepts(item.hwnd) {
                    keep.push(item);
                } else {
                    let _ = unsafe { RevokeDragDrop(item.hwnd) };
                }
            }
            if self.active.get() && (self.live)() {
                for hwnd in descendants(self.frame) {
                    if !self.accepts(hwnd) || keep.iter().any(|entry| entry.hwnd == hwnd) {
                        continue;
                    }
                    match self.register(hwnd) {
                        Ok(item) => keep.push(item),
                        Err(e) if e.code() == DRAGDROP_E_ALREADYREGISTERED => {}
                        Err(e) => log::debug!("Local PDF drop target unavailable: {}", e.code()),
                    }
                }
            }
            self.targets.replace(keep);
            if !self.changed.get() {
                break;
            }
        }
        self.refreshing.set(false);
    }

    fn register(self: &Rc<Self>, hwnd: HWND) -> Result<Registered> {
        let lifetime = Rc::new(());
        let current = Rc::downgrade(&lifetime);
        let valid = Rc::downgrade(self);
        let receiver = valid.clone();
        let target = target::create(
            move || {
                current.upgrade().is_some()
                    && valid.upgrade().is_some_and(|scope| scope.accepts(hwnd))
            },
            move |paths, skipped| {
                if let Some(scope) = receiver.upgrade() {
                    let (files, unreadable) = scope.pending.insert(paths);
                    (scope.emit)(EngineEvent::DocumentsDropped {
                        tab: scope.tab.clone(),
                        files,
                        unreadable: unreadable + skipped,
                    });
                }
            },
        );
        let weak = target.downgrade()?;
        // Leave every existing target alone, including the browser's own controls.
        unsafe { RegisterDragDrop(hwnd, &target)? };
        Ok(Registered {
            hwnd,
            target: weak,
            _lifetime: lifetime,
        })
    }
}

#[cfg(test)]
impl super::NativeBrowserEngine {
    pub(in super::super) fn pdf_drop_targets(&self, tab: &str) -> Vec<(HWND, IDropTarget)> {
        let Some(surface) = self
            .views
            .get(tab)
            .and_then(|view| view.drop_surface.as_ref())
        else {
            return Vec::new();
        };
        surface
            .scope
            .targets
            .borrow()
            .iter()
            .filter_map(|item| Some((item.hwnd, item.target.upgrade()?)))
            .collect()
    }
}
