//! UI-thread-only native downloads. No webpage IPC, HTTP proxy or file execution.
use super::{EngineEvent, BrowserPolicy};
use std::{cell::RefCell, collections::HashMap, path::{Path, PathBuf}, rc::Rc, sync::Arc, time::{Duration, Instant}};
use serde::Serialize;
use webview2_com::{take_pwstr, DownloadStartingEventHandler, StateChangedEventHandler, Microsoft::Web::WebView2::Win32::*};
use windows::core::{BOOL, Interface, HSTRING, PWSTR};
use wry::WebViewExtWindows;
#[path = "download_files.rs"]
pub(crate) mod files;

const PROGRESS_NOTICE_DELAY: Duration = Duration::from_secs(5);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Record {
    pub id: String,
    pub tab: String,
    pub url: String,
    pub name: String,
    pub state: String,
    pub can_resume: bool,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub stalled: bool,
    pub received: i64,
    pub total: Option<i64>,
    pub path: Option<String>,
    pub partial_path: Option<String>,
    pub error: Option<String>,
    pub created_at: String,
}
struct Entry {
    record: Record,
    operation: Option<ICoreWebView2DownloadOperation>,
    pending: Option<(ICoreWebView2DownloadStartingEventArgs, ICoreWebView2Deferral)>,
    staging: Option<PathBuf>,
    cancelling: bool,
    last_progress: Option<Instant>,
}
impl Entry {
    fn mark_cancelled(&mut self) {
        self.pending = None;
        self.record.state = "cancelled".into();
        self.record.can_resume = false;
        self.record.error = None;
        if let Some(path) = &self.staging {
            match std::fs::remove_file(path) {
                Ok(()) => {
                    self.staging = None;
                    self.record.partial_path = None;
                }
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    self.staging = None;
                    self.record.partial_path = None;
                }
                Err(_) => self.record.error = Some("Download stopped; its partial file remains at the displayed location".into()),
            }
        }
    }
}
pub struct Downloads {
    entries: RefCell<HashMap<String, Entry>>,
    emit: Arc<dyn Fn(EngineEvent) + Send + Sync>,
}
impl Downloads {
    pub fn new(emit: Arc<dyn Fn(EngineEvent) + Send + Sync>) -> Rc<Self> {
        Rc::new(Self { entries: RefCell::new(HashMap::new()), emit })
    }
    fn emit(&self, record: Record) { (self.emit)(EngineEvent::DownloadChanged { download: record }); }
    pub fn install(self: &Rc<Self>, view: &wry::WebView, policy: BrowserPolicy, tab: String) -> windows::core::Result<()> {
        let weak = Rc::downgrade(self);
        let controller = view.controller();
        unsafe { view.webview().cast::<ICoreWebView2_4>()?.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let result: windows::core::Result<()> = (|| {
                let Some(args) = args else { return Ok(()); };
                args.SetHandled(true)?;
                args.SetCancel(true)?; // Fails closed, including any setup/deferral error.
                let Some(downloads) = weak.upgrade() else { return Ok(()); };
                let mut visible = BOOL::default(); controller.IsVisible(&mut visible)?;
                let operation = args.DownloadOperation()?;
                let mut raw = PWSTR::null(); operation.Uri(&mut raw)?;
                let url = take_pwstr(raw);
                let permitted = visible.as_bool() && url.len() <= 16384 && url != "about:blank"
                    && policy.permits_download(&url);
                if !permitted || downloads.entries.borrow().values().filter(|e| active(&e.record.state)).count() >= 16 {
                    (downloads.emit)(EngineEvent::NativeDownloadBlocked { tab: tab.clone() });
                    return Ok(());
                }
                // Terminal records are already queued in the persistent store.
                { let mut entries = downloads.entries.borrow_mut();
                  if entries.len() >= 128 {
                    let oldest = entries.values().filter(|e| !active(&e.record.state)).min_by_key(|e| &e.record.created_at).map(|e| e.record.id.clone());
                    if let Some(id) = oldest { entries.remove(&id); }
                  }
                }
                let mut suggested = PWSTR::null(); args.ResultFilePath(&mut suggested)?;
                let mut total = 0; operation.TotalBytesToReceive(&mut total)?;
                let mut received = 0;
                let _ = operation.BytesReceived(&mut received);
                let id = uuid::Uuid::new_v4().to_string();
                let record = Record { id: id.clone(), tab: tab.clone(), url,
                    name: files::filename(&take_pwstr(suggested)), state: "waiting".into(), can_resume: false, stalled: false, received: received.max(0),
                    total: (total > 0).then_some(total), path: None, partial_path: None, error: None, created_at: chrono::Utc::now().to_rfc3339() };
                let pending = (args.clone(), args.GetDeferral()?);
                let callback_id = id.clone(); let changed = Rc::downgrade(&downloads);
                let mut token = 0;
                if let Err(error) = operation.add_StateChanged(&StateChangedEventHandler::create(Box::new(move |_, _| {
                    if let Some(downloads) = changed.upgrade() { downloads.update(&callback_id); }
                    Ok(())
                })), &mut token) { pending.1.Complete()?; return Err(error); }
                downloads.entries.borrow_mut().insert(id, Entry { record: record.clone(), operation: Some(operation), pending: Some(pending), staging: None, cancelling: false, last_progress: None });
                downloads.emit(record);
                Ok(())
                })();
                if let Err(error) = &result {
                    log::warn!("Browser download setup failed: {error}");
                }
                result
            })), &mut 0) }
    }
    #[allow(dead_code)] // The standalone engine probe has no trusted save/list chrome.
pub fn name(&self, id: &str) -> Result<String, String> {
        let entries = self.entries.borrow(); let entry = entries.get(id).ok_or("Download is no longer available")?;
        if entry.pending.is_none() { return Err("Download is no longer waiting for approval".into()); }
        Ok(entry.record.name.clone())
    }
    #[allow(dead_code)] // The standalone engine probe has no trusted save/list chrome.
    pub fn save(&self, id: &str, target: &Path) -> Result<(), String> {
        self.save_with_reservation(id, target, files::prepare)
    }

    #[allow(dead_code)] // Standalone engine probes do not resolve the system Downloads folder.
    pub fn save_in_default_folder(
        &self,
        id: &str,
        directory: &Path,
    ) -> Result<(), String> {
        let target = files::default_target(directory, &self.name(id)?)
            .map_err(|error| files::default_folder_error(directory, error))?;
        self.save_with_reservation(id, &target, |target, id| {
            files::prepare_existing_parent(target, id)
                .map_err(|error| files::default_folder_error(directory, error))
        })
    }

    fn save_with_reservation(
        &self,
        id: &str,
        target: &Path,
        prepare: impl FnOnce(&Path, &str) -> Result<PathBuf, String>,
    ) -> Result<(), String> {
        self.name(id)?;
        let staging = prepare(target, id)?;
        let (args, deferral, record) = {
            let mut entries = self.entries.borrow_mut(); let entry = entries.get_mut(id).ok_or("Download is no longer available")?;
            let (args, deferral) = entry.pending.take().ok_or("Download is no longer waiting for approval")?;
            entry.record.state = "downloading".into(); entry.record.path = Some(target.to_string_lossy().into_owned());
            entry.record.name = target.file_name().unwrap_or_default().to_string_lossy().into_owned();
            entry.record.partial_path = Some(staging.to_string_lossy().into_owned());
            entry.staging = Some(staging.clone());
            // An approved operation can stall before its first body byte.
            entry.last_progress = Some(Instant::now());
            (args, deferral, entry.record.clone())
        };
        self.emit(record);
        // Complete may synchronously re-enter StateChanged: no RefCell borrow survives.
        let result = unsafe {
            args.SetResultFilePath(&HSTRING::from(dunce::simplified(&staging).as_os_str()))
                .and_then(|_| args.SetCancel(false))
        };
        if result.is_err() { let _ = unsafe { args.SetCancel(true) }; }
        let completion = unsafe { deferral.Complete() };
        if let Err(error) = result.and(completion) {
            let _ = self.cancel(id);
            return Err(error.to_string());
        }
        self.update(id); Ok(())
    }
    #[allow(dead_code)] // The standalone probe has no download controls.
    pub fn set_paused(&self, id: &str, paused: bool) -> Result<(), String> {
        self.update(id);
        let operation = {
            let entries = self.entries.borrow();
            let entry = entries.get(id).ok_or("Download is no longer available")?;
            let operation = match (paused, entry.record.state.as_str()) {
                (true, "paused") | (false, "downloading") => return Ok(()),
                (true, "downloading") => entry.operation.as_ref(),
                (false, "paused") if entry.record.can_resume => entry.operation.as_ref(),
                (false, "paused") => return Err("This download cannot continue".into()),
                _ => return Err("Download is not ready to pause or continue".into()),
            };
            operation.cloned().ok_or("Download is no longer available")?
        };
        // Native state-change events may run synchronously inside these calls.
        let result = unsafe { if paused { operation.Pause() } else { operation.Resume() } };
        self.update(id);
        result.map_err(|error| error.to_string())
    }
    fn update(&self, id: &str) {
        let operation = self.entries.borrow().get(id)
            .filter(|entry| !entry.cancelling && active(&entry.record.state))
            .and_then(|entry| entry.operation.clone().map(|operation| (operation, entry.pending.is_some())));
        let Some((operation, waiting)) = operation else { return; };
        let mut received = 0;
        if unsafe { operation.BytesReceived(&mut received) }.is_err() { return; }
        let received = received.max(0);
        if waiting {
            // The engine may receive data before approval. Update only the count
            // for this operation, keeping the pending decision and file access intact.
            if let Some(entry) = self.entries.borrow_mut().get_mut(id) {
                if entry.pending.is_some() && !entry.cancelling {
                    entry.record.received = received;
                }
            }
            return;
        }
        let mut state = COREWEBVIEW2_DOWNLOAD_STATE::default();
        let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
        if unsafe { operation.State(&mut state) }.is_err() { return; }
        let interrupted = state == COREWEBVIEW2_DOWNLOAD_STATE_INTERRUPTED;
        if interrupted && unsafe { operation.InterruptReason(&mut reason) }.is_err() { return; }
        let mut resumable = BOOL::default();
        let can_resume = interrupted && reason != COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED
            && unsafe { operation.CanResume(&mut resumable) }.is_ok() && resumable.as_bool();
        let notification = {
            let mut entries = self.entries.borrow_mut(); let Some(entry) = entries.get_mut(id) else { return; };
            if entry.pending.is_some() || entry.cancelling || !active(&entry.record.state) { return; }
            if entry.record.received != received {
                entry.record.received = received;
                // WebView2 can reset the counter during a retry of a partial download.
                if received > 0 || entry.last_progress.is_some() {
                    entry.last_progress = Some(Instant::now());
                }
            }
            if state == COREWEBVIEW2_DOWNLOAD_STATE_COMPLETED {
                let result = entry.staging.as_deref().zip(entry.record.path.as_deref()).ok_or("Missing download destination".to_owned())
                    .and_then(|(staging, target)| files::finish(staging, Path::new(target)));
                match result { Ok(()) => { entry.record.state = "completed".into(); entry.staging = None; entry.record.partial_path = None; entry.record.error = None; },
                    Err(error) => { entry.record.state = "failed".into(); entry.record.error = Some(format!("Could not finish saving download: {error}")); } }
            } else if interrupted {
                let (next_state, error) = interrupted_status(reason, can_resume);
                if entry.record.state == next_state && entry.record.can_resume == can_resume
                    && entry.record.error == error
                {
                    return;
                }
                if next_state == "cancelled" {
                    entry.mark_cancelled();
                } else {
                    entry.record.state = next_state.into();
                    entry.record.error = error;
                }
            } else if state == COREWEBVIEW2_DOWNLOAD_STATE_IN_PROGRESS && entry.record.state == "paused" {
                entry.record.state = "downloading".into();
                entry.record.error = None;
                entry.last_progress = entry.last_progress.map(|_| Instant::now());
            } else { return; }
            entry.record.can_resume = can_resume;
            Some(entry.record.clone())
        };
        if let Some(record) = notification { self.emit(record); }
    }
    pub fn cancel(&self, id: &str) -> Result<(), String> {
        self.update(id);
        let (pending, operation) = {
            let mut entries = self.entries.borrow_mut(); let entry = entries.get_mut(id).ok_or("Download is no longer available")?;
            if !active(&entry.record.state) || entry.cancelling { return Ok(()); }
            let operation = entry.operation.clone().ok_or("Download is no longer available")?;
            entry.cancelling = true;
            (entry.pending.clone(), operation)
        };
        let was_pending = pending.is_some();
        let result = unsafe { if let Some((args, deferral)) = pending {
            let result = args.SetCancel(true); let completion = deferral.Complete(); result.and(completion)
        } else { operation.Cancel() } };
        self.entries.borrow_mut().get_mut(id).ok_or("Download is no longer available")?.cancelling = false;
        if !was_pending {
            // Even S_OK can leave the original operation active after WebView2
            // creates a separate operation for an HTTP retry. Only a native
            // terminal state may finalize the record or remove its partial file.
            self.update(id);
        }
        let notification = {
            let mut entries = self.entries.borrow_mut(); let entry = entries.get_mut(id).ok_or("Download is no longer available")?;
            if entry.record.state == "completed" {
                return Ok(());
            }
            if active(&entry.record.state) {
                match &result {
                    Ok(()) if was_pending => entry.mark_cancelled(),
                    Ok(()) => entry.record.error = Some("The browser has not confirmed that the download stopped. You can try cancelling again.".into()),
                    Err(error) => entry.record.error = Some(format!("Could not cancel download: {error}")),
                }
                Some(entry.record.clone())
            } else {
                None
            }
        };
        if let Some(record) = notification { self.emit(record); }
        result.map_err(|e| e.to_string())
    }
    pub(super) fn active_for(&self, tab: &str) -> bool {
        self.entries.borrow().values().any(|entry| entry.record.tab == tab && active(&entry.record.state))
    }
    pub fn cancel_tab(&self, tab: &str) {
        let ids: Vec<_> = self.entries.borrow().values().filter(|e| e.record.tab == tab && active(&e.record.state)).map(|e| e.record.id.clone()).collect();
        for id in ids { let _ = self.cancel(&id); }
    }
    pub(super) fn finish_tab_close(&self, tab: &str) {
        let ids: Vec<_> = self.entries.borrow().values()
            .filter(|entry| entry.record.tab == tab && active(&entry.record.state))
            .map(|entry| entry.record.id.clone())
            .collect();
        for id in ids {
            self.update(&id);
            let (record, operation, pending) = {
                let mut entries = self.entries.borrow_mut();
                let Some(entry) = entries.get_mut(&id).filter(|entry| active(&entry.record.state)) else { continue; };
                // A closed controller can leave WebView2's operation in progress
                // indefinitely, even after Cancel succeeds. Keep the staged file.
                entry.record.state = "interrupted".into();
                entry.record.can_resume = false;
                entry.record.error = Some("The tab was closed before the browser confirmed that the download stopped.".into());
                (entry.record.clone(), entry.operation.take(), entry.pending.take())
            };
            // Release these COM references outside the entries borrow.
            drop((operation, pending));
            self.emit(record);
        }
    }
    #[allow(dead_code)] // The standalone engine probe has no trusted save/list chrome.
pub fn list(&self) -> Vec<Record> {
        let ids: Vec<_> = self.entries.borrow().keys().cloned().collect();
        for id in ids { self.update(&id); }
        self.entries.borrow().values().map(|entry| {
            let mut record = entry.record.clone();
            // Receiving every byte does not confirm that WebView2 finished saving.
            record.stalled = record.state == "downloading"
                && entry.last_progress.is_some_and(|progress| progress.elapsed() >= PROGRESS_NOTICE_DELAY);
            record
        }).collect()
    }
    pub fn cancel_all(&self) {
        let ids: Vec<_> = self.entries.borrow().keys().cloned().collect();
        for id in ids { let _ = self.cancel(&id); }
    }
}
impl Drop for Downloads {
    fn drop(&mut self) {
        self.cancel_all();
    }
}
pub fn active(state: &str) -> bool { matches!(state, "waiting" | "downloading" | "paused") }

fn interrupted_status(
    reason: COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON,
    can_resume: bool,
) -> (&'static str, Option<String>) {
    match reason {
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED => ("cancelled", None),
        COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED => ("paused", None),
        _ if can_resume => (
            "paused",
            Some("Download interrupted. You can continue it.".into()),
        ),
        _ => (
            "failed",
            Some(format!("Download interrupted (code {})", reason.0)),
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn interrupted_operation_stays_active_only_if_paused_or_resumable() {
        let dropped = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_DISCONNECTED;
        let (recoverable, notice) = interrupted_status(dropped, true);
        assert!(active(recoverable));
        assert_eq!(notice.as_deref(), Some("Download interrupted. You can continue it."));

        let (failed, notice) = interrupted_status(dropped, false);
        assert!(!active(failed));
        assert_eq!(notice, Some(format!("Download interrupted (code {})", dropped.0)));

        let paused = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED;
        assert_eq!(interrupted_status(paused, false), ("paused", None));
        let cancelled = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED;
        assert_eq!(interrupted_status(cancelled, false), ("cancelled", None));
    }
}
