//! Only a live peer with the same image path is evidence of an occupied installation.
use std::{
    ffi::OsString,
    os::windows::{
        ffi::OsStringExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
};
use windows_sys::Win32::{
    Foundation::{INVALID_HANDLE_VALUE, WAIT_TIMEOUT},
    System::{
        Diagnostics::ToolHelp::{
            CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
            TH32CS_SNAPPROCESS,
        },
        Threading::{
            OpenProcess, QueryFullProcessImageNameW, WaitForSingleObject,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SYNCHRONIZE,
        },
    },
};

pub(super) fn same_install_running(executable: &Path) -> bool {
    let Some(name) = executable.file_name() else {
        return false;
    };
    // SAFETY: own each successful snapshot, and pass an initialized entry of the required size.
    unsafe {
        let raw = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if raw == INVALID_HANDLE_VALUE {
            return false;
        }
        let snapshot = OwnedHandle::from_raw_handle(raw);
        let mut entry = PROCESSENTRY32W {
            dwSize: size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut valid = Process32FirstW(snapshot.as_raw_handle(), &mut entry);
        while valid != 0 {
            let len = entry
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(entry.szExeFile.len());
            if entry.th32ProcessID != std::process::id()
                && OsString::from_wide(&entry.szExeFile[..len]).eq_ignore_ascii_case(name)
                && matches_live_image(entry.th32ProcessID, executable)
            {
                return true;
            }
            valid = Process32NextW(snapshot.as_raw_handle(), &mut entry);
        }
    }
    false
}

fn matches_live_image(pid: u32, executable: &Path) -> bool {
    // SAFETY: query and poll the same owned, read-only handle. The buffer length is in WCHARs.
    unsafe {
        let raw = OpenProcess(
            PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_SYNCHRONIZE,
            0,
            pid,
        );
        if raw.is_null() {
            return false;
        }
        let process = OwnedHandle::from_raw_handle(raw);
        let mut image = vec![0u16; 32768];
        let mut len = image.len() as u32;
        if QueryFullProcessImageNameW(process.as_raw_handle(), 0, image.as_mut_ptr(), &mut len) == 0
        {
            return false;
        }
        let path = OsString::from_wide(&image[..len as usize]);
        dunce::simplified(executable)
            .as_os_str()
            .eq_ignore_ascii_case(dunce::simplified(Path::new(&path)).as_os_str())
            && WaitForSingleObject(process.as_raw_handle(), 0) == WAIT_TIMEOUT
    }
}
