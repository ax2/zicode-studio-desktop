//! Exercise the OLE boundary on a test thread. No WebView, file dialog or clipboard.
use super::{target, Ole};
use std::{
    cell::{Cell, RefCell},
    rc::Rc,
};
use windows::{
    core::{Interface, HSTRING},
    Win32::{
        Foundation::POINTL,
        System::{
            Com::IDataObject,
            Ole::{IDropTarget, OleInitialize, DROPEFFECT_COPY, DROPEFFECT_MOVE, DROPEFFECT_NONE},
            SystemServices::MK_LBUTTON,
        },
    },
};

// Use the same shell data format as Explorer, without touching the clipboard.
pub(crate) fn shell_files(directory: &std::path::Path, names: &[&str]) -> IDataObject {
    use windows::Win32::UI::Shell::{BHID_DataObject, IShellItemArray};
    use windows_sys::Win32::UI::Shell::{
        ILCreateFromPathW, ILFree, SHCreateShellItemArrayFromIDLists,
    };
    let paths: Vec<_> = names
        .iter()
        .map(|name| {
            let file = directory.join(name);
            std::fs::write(&file, format!("fixture {name}")).unwrap();
            HSTRING::from(file.as_os_str())
        })
        .collect();
    let ids: Vec<_> = paths
        .iter()
        .map(|path| unsafe { ILCreateFromPathW(path.as_ptr()).cast_const() })
        .collect();
    let mut raw = std::ptr::null_mut();
    if ids.iter().all(|id| !id.is_null()) {
        // The array owns copies of these item lists once the call returns.
        unsafe { SHCreateShellItemArrayFromIDLists(ids.len() as u32, ids.as_ptr(), &mut raw) };
    }
    for id in ids {
        if !id.is_null() {
            unsafe { ILFree(id) };
        }
    }
    assert!(
        !raw.is_null(),
        "Shell did not create the fixture item array"
    );
    let items = unsafe { IShellItemArray::from_raw(raw) };
    unsafe { items.BindToHandler(None, &BHID_DataObject) }.unwrap()
}

pub(crate) fn deliver(target: &IDropTarget, pt: POINTL, data: &IDataObject) {
    let mut effect = DROPEFFECT_COPY | DROPEFFECT_MOVE;
    unsafe {
        target.DragEnter(data, MK_LBUTTON, pt, &mut effect).unwrap();
        assert_eq!(effect, DROPEFFECT_COPY);
        target.DragOver(MK_LBUTTON, pt, &mut effect).unwrap();
        assert_eq!(effect, DROPEFFECT_COPY);
        target
            .Drop(data, Default::default(), pt, &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_COPY);
    }
}

#[test]
fn accepts_only_current_copy_drags_once_and_preserves_shell_order() {
    unsafe { OleInitialize(None) }.unwrap();
    let _ole = Ole;
    let folder = tempfile::tempdir().unwrap();
    let names = [
        "01 页面.html",
        "02 旅行 笔记.md",
        "03 未知.sample",
        "04 文本.txt",
    ];
    let data = shell_files(folder.path(), &names);
    let active = Rc::new(Cell::new(true));
    let visible = active.clone();
    let received = Rc::new(RefCell::new(Vec::new()));
    let out = received.clone();
    let receiver = target::create(
        move || visible.get(),
        move |paths, skipped| out.borrow_mut().push((paths, skipped)),
    );
    let center = POINTL::default();
    let mut effect = DROPEFFECT_MOVE;
    unsafe {
        receiver
            .DragEnter(&data, MK_LBUTTON, center, &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_NONE);
        receiver.DragLeave().unwrap();
        effect = DROPEFFECT_COPY;
        receiver
            .DragEnter(&data, MK_LBUTTON, center, &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_COPY);
        receiver.DragLeave().unwrap();
        receiver
            .Drop(&data, Default::default(), center, &mut effect)
            .unwrap();
        assert_eq!(effect, DROPEFFECT_NONE);
    }
    assert!(received.borrow().is_empty());
    let mut effect = DROPEFFECT_COPY;
    unsafe { receiver.DragEnter(&data, MK_LBUTTON, center, &mut effect) }.unwrap();
    active.set(false);
    unsafe { receiver.Drop(&data, Default::default(), center, &mut effect) }.unwrap();
    assert_eq!(effect, DROPEFFECT_NONE);
    active.set(true);
    deliver(&receiver, center, &data);
    let mut effect = DROPEFFECT_COPY;
    unsafe { receiver.Drop(&data, Default::default(), center, &mut effect) }.unwrap();
    assert_eq!(effect, DROPEFFECT_NONE);
    let events = received.borrow();
    assert_eq!(events.len(), 1);
    let (items, skipped) = &events[0];
    assert_eq!(*skipped, 0);
    assert_eq!(items.len(), names.len());
    for (path, name) in items.iter().zip(names) {
        assert_eq!(
            dunce::simplified(path),
            dunce::simplified(&folder.path().join(name))
        );
    }
}
