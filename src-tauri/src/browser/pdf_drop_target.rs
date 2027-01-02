//! OLE file drops on the WebView2 descendants of one local PDF.
//! Keep the native handles, file names and event delivery on the UI thread.
use std::{cell::Cell, ffi::OsString, os::windows::ffi::OsStringExt, path::PathBuf};
use windows::{
    core::{implement, Ref, Result},
    Win32::{
        Foundation::{E_POINTER, POINTL, S_OK},
        System::{
            Com::{IDataObject, DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL},
            Ole::{
                IDropTarget, IDropTarget_Impl, ReleaseStgMedium, CF_HDROP, DROPEFFECT,
                DROPEFFECT_COPY, DROPEFFECT_NONE,
            },
            SystemServices::MODIFIERKEYS_FLAGS,
        },
        UI::Shell::{DragQueryFileW, HDROP},
    },
};

fn files_format() -> FORMATETC {
    FORMATETC {
        cfFormat: CF_HDROP.0,
        dwAspect: DVASPECT_CONTENT.0,
        lindex: -1,
        tymed: TYMED_HGLOBAL.0 as u32,
        ..Default::default()
    }
}

fn read_drop(data: &IDataObject) -> Option<(Vec<PathBuf>, usize)> {
    use windows::Win32::System::Com::STGMEDIUM;
    struct Medium(STGMEDIUM);
    impl Drop for Medium {
        fn drop(&mut self) {
            // The sender may own the HGLOBAL. Return the STGMEDIUM to OLE exactly once.
            unsafe { ReleaseStgMedium(&mut self.0) };
        }
    }
    let medium = Medium(unsafe { data.GetData(&files_format()) }.ok()?);
    if medium.0.tymed != TYMED_HGLOBAL.0 as u32 {
        return None;
    }
    let files = HDROP(unsafe { medium.0.u.hGlobal.0 });
    if files.is_invalid() {
        return None;
    }
    let count = unsafe { DragQueryFileW(files, u32::MAX, None) } as usize;
    if count == 0 {
        return None;
    }
    let mut paths = Vec::new();
    for i in 0..count.min(super::super::pdf_drop::MAX_PENDING) {
        let len = unsafe { DragQueryFileW(files, i as u32, None) } as usize;
        if !(1..32768).contains(&len) {
            continue;
        }
        let mut path = vec![0; len + 1];
        if unsafe { DragQueryFileW(files, i as u32, Some(&mut path)) } as usize == len {
            paths.push(PathBuf::from(OsString::from_wide(&path[..len])));
        }
    }
    let skipped = count - paths.len();
    Some((paths, skipped))
}

pub(super) fn create(
    valid: impl Fn() -> bool + 'static,
    receive: impl Fn(Vec<PathBuf>, usize) + 'static,
) -> IDropTarget {
    FileTarget {
        accepts: Cell::new(false),
        valid: Box::new(valid),
        receive: Box::new(receive),
    }
    .into()
}

// COM must marshal back to the WebView UI apartment. The callbacks own thread-local state.
#[implement(IDropTarget, Agile = false)]
struct FileTarget {
    accepts: Cell<bool>,
    valid: Box<dyn Fn() -> bool>,
    receive: Box<dyn Fn(Vec<PathBuf>, usize)>,
}

fn effect(out: *mut DROPEFFECT, enabled: bool) -> Result<bool> {
    let effect = unsafe { out.as_mut() }.ok_or(E_POINTER)?;
    let copy = enabled && effect.0 & DROPEFFECT_COPY.0 != 0;
    *effect = if copy {
        DROPEFFECT_COPY
    } else {
        DROPEFFECT_NONE
    };
    Ok(copy)
}

impl IDropTarget_Impl for FileTarget_Impl {
    fn DragEnter(
        &self,
        data: Ref<'_, IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        out: *mut DROPEFFECT,
    ) -> Result<()> {
        self.accepts.set(false);
        let files = (self.valid)()
            && data
                .as_ref()
                .is_some_and(|data| unsafe { data.QueryGetData(&files_format()) == S_OK });
        self.accepts.set(effect(out, files)?);
        Ok(())
    }

    fn DragOver(&self, _: MODIFIERKEYS_FLAGS, _: &POINTL, out: *mut DROPEFFECT) -> Result<()> {
        effect(out, self.accepts.get() && (self.valid)()).map(|_| ())
    }

    fn DragLeave(&self) -> Result<()> {
        self.accepts.set(false);
        Ok(())
    }

    fn Drop(
        &self,
        data: Ref<'_, IDataObject>,
        _: MODIFIERKEYS_FLAGS,
        _: &POINTL,
        out: *mut DROPEFFECT,
    ) -> Result<()> {
        if effect(out, self.accepts.replace(false) && (self.valid)())? {
            // Shell data acquisition can pump messages and close or move this tab.
            if let Some((paths, skipped)) =
                data.as_ref().and_then(read_drop).filter(|_| (self.valid)())
            {
                (self.receive)(paths, skipped);
            } else {
                effect(out, false)?;
            }
        }
        Ok(())
    }
}
