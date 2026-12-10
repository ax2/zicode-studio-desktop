//! A startup surface with its own message pump while the desktop initializes.
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    ptr::null,
    sync::Arc,
    thread,
    time::{Duration, Instant},
};
use windows::{
    core::w,
    Win32::{
        Foundation::{HANDLE, HWND, POINT, WAIT_OBJECT_0},
        Graphics::Gdi::{
            GetMonitorInfoW, MonitorFromPoint, UpdateWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
        },
        UI::{
            HiDpi::GetDpiForWindow,
            WindowsAndMessaging::{
                CreateWindowExW, DestroyWindow, DispatchMessageW, GetCursorPos, IsWindow,
                MsgWaitForMultipleObjectsEx, PeekMessageW, SetWindowPos, ShowWindow,
                TranslateMessage, HWND_TOP, MSG, MWMO_INPUTAVAILABLE, PM_REMOVE, QS_ALLINPUT,
                SWP_NOACTIVATE, SW_SHOWNOACTIVATE, WINDOW_STYLE, WM_QUIT, WS_BORDER,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_POPUP,
            },
        },
    },
};
use windows_sys::Win32::{
    Foundation::WAIT_TIMEOUT,
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject},
};

const GRACE_MS: u32 = 150;
const TIMEOUT: Duration = Duration::from_secs(15);

pub(super) struct Hint(Arc<OwnedHandle>);

impl Hint {
    pub(super) fn start() -> std::io::Result<Self> {
        let stop = unsafe { CreateEventW(null(), 1, 0, null()) };
        if stop.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let stop = Arc::new(unsafe { OwnedHandle::from_raw_handle(stop) });
        let signal = Arc::clone(&stop);
        thread::Builder::new()
            .name("studio-startup-feedback".into())
            .spawn(move || display(&signal))?;
        Ok(Self(stop))
    }
}

impl Drop for Hint {
    fn drop(&mut self) {
        unsafe { SetEvent(self.0.as_raw_handle()) };
    }
}

fn display(stop: &OwnedHandle) {
    if unsafe { WaitForSingleObject(stop.as_raw_handle(), GRACE_MS) } != WAIT_TIMEOUT {
        return;
    }
    let surface = match Surface::new() {
        Ok(surface) => surface,
        Err(error) => {
            log::warn!("[desktop-startup] Failed to create the startup hint: {error}");
            return;
        }
    };
    if unsafe { WaitForSingleObject(stop.as_raw_handle(), 0) } != WAIT_TIMEOUT {
        return;
    }
    unsafe {
        let _ = ShowWindow(surface.0, SW_SHOWNOACTIVATE);
        let _ = UpdateWindow(surface.0);
    }
    crate::desktop_startup_timing::mark("startup_feedback_shown");

    let deadline = Instant::now() + TIMEOUT;
    let handles = [HANDLE(stop.as_raw_handle())];
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() || !unsafe { IsWindow(Some(surface.0)).as_bool() } {
            break;
        }
        let wait = unsafe {
            MsgWaitForMultipleObjectsEx(
                Some(&handles),
                remaining.as_millis() as u32,
                QS_ALLINPUT,
                MWMO_INPUTAVAILABLE,
            )
        };
        if wait.0 != WAIT_OBJECT_0.0 + 1 {
            break;
        }
        let mut message = MSG::default();
        while unsafe { PeekMessageW(&mut message, None, 0, 0, PM_REMOVE).as_bool() } {
            if message.message == WM_QUIT {
                return;
            }
            unsafe {
                let _ = TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
    }
}

struct Surface(HWND);

impl Surface {
    fn new() -> windows::core::Result<Self> {
        let mut pointer = POINT::default();
        // A private desktop may not own the cursor. In that case use the primary monitor.
        if unsafe { GetCursorPos(&mut pointer) }.is_err() {
            pointer = POINT::default();
        }
        let monitor = unsafe { MonitorFromPoint(pointer, MONITOR_DEFAULTTONEAREST) };
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        unsafe { GetMonitorInfoW(monitor, &mut info).ok() }?;
        let work = info.rcWork;
        // The predefined static control draws centered text with system colors.
        let centered = WINDOW_STYLE(0x0001 | 0x0200); // SS_CENTER | SS_CENTERIMAGE
        let surface = Self(unsafe {
            CreateWindowExW(
                WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                w!("STATIC"),
                w!("ZiCode Studio …"),
                WS_POPUP | WS_BORDER | centered,
                work.left,
                work.top,
                1,
                1,
                None,
                None,
                None,
                None,
            )
        }?);
        let dpi = unsafe { GetDpiForWindow(surface.0) }.max(96) as i32;
        let width = (240 * dpi / 96).min(work.right - work.left);
        let height = (86 * dpi / 96).min(work.bottom - work.top);
        unsafe {
            SetWindowPos(
                surface.0,
                Some(HWND_TOP),
                work.left + (work.right - work.left - width) / 2,
                work.top + (work.bottom - work.top - height) / 2,
                width,
                height,
                SWP_NOACTIVATE,
            )
        }?;
        Ok(surface)
    }
}

impl Drop for Surface {
    fn drop(&mut self) {
        if unsafe { IsWindow(Some(self.0)).as_bool() } {
            let _ = unsafe { DestroyWindow(self.0) };
        }
    }
}
