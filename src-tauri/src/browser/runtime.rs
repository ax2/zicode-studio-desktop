//! Main-thread ownership. Webpages never select the parent window or profile.
#[cfg(test)]
#[path = "image_host_tests.rs"]
mod image_host_tests;
use super::{
    engine::{native_profile_lifecycle, Bounds, NativeBrowserEngine},
    policy::BrowserPolicy,
    proxy_endpoint::HttpProxy,
    snapshot_timing::SnapshotTiming,
    Request, Viewport,
};
use serde_json::{json, Value};
use std::{cell::{Cell, RefCell}, collections::HashMap, path::PathBuf, sync::Arc, time::Duration};
use tauri::{Emitter, Manager, WebviewWindow};
use tokio::sync::{oneshot, watch};
struct WindowBrowser {
    engine: NativeBrowserEngine,
    tabs: Vec<String>,
}
thread_local! { static WINDOWS: super::lifecycle::WindowRegistry<WindowBrowser> = super::lifecycle::WindowRegistry::default(); }
thread_local! { static REVISIONS: RefCell<HashMap<String,u64>> = RefCell::new(HashMap::new()); }
thread_local! { static CREATE_OWNERS: RefCell<HashMap<String, watch::Sender<()>>> = RefCell::default(); }
thread_local! { static SHUTTING_DOWN: Cell<bool> = const { Cell::new(false) }; }

pub(super) fn take_drop(owner: &str, tab: &str, id: &str) -> Result<PathBuf, String> {
    WINDOWS.with(|slot| slot.with_mut(|windows| {
        windows.get(owner).and_then(|browser| browser.engine.take_drop(tab, id))
            .ok_or_else(|| "Document drop expired".to_owned())
    }))
}

fn accept_revision(owner: &str, next: u64) -> Result<(), String> {
    REVISIONS.with(|slot| {
        let mut revisions = slot.borrow_mut();
        let previous = revisions.entry(owner.to_owned()).or_default();
        if next <= *previous {
            return Err("Stale browser surface request".into());
        }
        *previous = next;
        Ok(())
    })
}
fn bounds(window: &WebviewWindow, value: Viewport) -> Result<Bounds, String> {
    let size = window
        .inner_size()
        .map_err(|e| e.to_string())?
        .to_logical::<f64>(window.scale_factor().map_err(|e| e.to_string())?);
    if ![value.x, value.y, value.width, value.height]
        .iter()
        .all(|v| v.is_finite())
        || value.x < 0.0
        || value.y < 0.0
        || value.width < 1.0
        || value.height < 1.0
        || value.x + value.width > size.width + 1.0
        || value.y + value.height > size.height + 1.0
    {
        return Err("Browser viewport must fit inside its owner window".into());
    }
    Ok(Bounds {
        x: value.x,
        y: value.y,
        width: value.width,
        height: value.height,
    })
}
// Focus only the visible native tab owned by this trusted Studio window.
fn focus(window: &WebviewWindow, engine: &NativeBrowserEngine, tab: &str, page: bool) -> Result<(), String> {
    use wry::WebViewExtWindows;
    let view = engine.view(tab)?;
    let mut visible = windows::core::BOOL::default();
    unsafe { view.controller().IsVisible(&mut visible) }.map_err(|e| e.to_string())?;
    if !visible.as_bool() { return Err("Browser tab is no longer active".into()); }
    if page { view.focus().map_err(|e| e.to_string()) }
    else { let chrome: &tauri::Webview = window.as_ref(); chrome.set_focus().map_err(|e| e.to_string()) }
}
pub(super) fn ready_web_document<'a>(
    engine: &'a NativeBrowserEngine,
    tab: &str,
    expected_url: &str,
    expected_document_revision: &str,
) -> Result<&'a wry::WebView, String> {
    if engine.is_local_pdf(tab) {
        return Err("This browser action is not available yet".into());
    }
    ready_output_document(engine, tab, expected_url, expected_document_revision)
}

fn ready_output_document<'a>(
    engine: &'a NativeBrowserEngine,
    tab: &str,
    expected_url: &str,
    expected_document_revision: &str,
) -> Result<&'a wry::WebView, String> {
    let view = engine.view(tab)?;
    let url = view.url().map_err(|e| e.to_string())?;
    if !engine.export_ready(tab)
        || url != expected_url
        || !(url.starts_with("https://") || url.starts_with("http://"))
    {
        return Err("Wait for the current page to finish loading".into());
    }
    if engine.document_revision(tab)? != expected_document_revision {
        return Err("Browser page changed".into());
    }
    Ok(view)
}

pub(super) struct EngineProfile {
    pub(super) directory: PathBuf,
    pub(super) user_agent: Option<String>,
    pub(super) proxy: Option<HttpProxy>,
    pub(super) restore_history: bool,
}

const PROFILE_EXIT_TIMEOUT: Duration = Duration::from_secs(10);

struct CreateRequest {
    profile: EngineProfile,
    request: Request,
    local_pdf: Option<super::engine::local_pdf::Document>,
    owner: Option<watch::Receiver<()>>,
}

enum CreateStep {
    Complete(Result<Value, String>),
    Wait(Box<CreateRequest>, watch::Receiver<bool>),
}

impl CreateRequest {
    fn dispatch(mut self, window: &WebviewWindow) -> CreateStep {
        if SHUTTING_DOWN.with(Cell::get) {
            return CreateStep::Complete(Err("Browser is shutting down".into()));
        }
        let owner = self.owner.get_or_insert_with(|| create_owner(window.label()));
        if let Err(error) = crate::require_workspace_window(window) {
            return CreateStep::Complete(Err(error));
        }
        let exit = if crate::browser_windows::private(window.label()) {
            None
        } else {
            native_profile_lifecycle::pending_exit(&self.profile.directory)
        };
        if owner.has_changed().is_err() {
            return CreateStep::Complete(Err("Browser window closed".into()));
        }
        if let Some(exit) = exit {
            return CreateStep::Wait(Box::new(self), exit);
        }
        CreateStep::Complete(execute_with_local_pdf(window, Some(self.profile), self.request, self.local_pdf))
    }
}

fn create_owner(label: &str) -> watch::Receiver<()> {
    CREATE_OWNERS.with(|owners| {
        owners.borrow_mut().entry(label.to_owned())
            .or_insert_with(|| watch::channel(()).0).subscribe()
    })
}

pub(super) async fn create(
    window: WebviewWindow,
    profile: EngineProfile,
    request: Request,
    local_pdf: Option<super::engine::local_pdf::Document>,
) -> Result<Value, String> {
    let mut create = CreateRequest { profile, request, local_pdf, owner: None };
    let mut deadline = None;
    loop {
        let (send, receive) = oneshot::channel();
        let queued_window = window.clone();
        window.run_on_main_thread(move || {
            if !send.is_closed() { let _ = send.send(create.dispatch(&queued_window)); }
        }).map_err(|error| error.to_string())?;
        match receive.await.map_err(|_| "Browser UI thread stopped")? {
            CreateStep::Complete(result) => return result,
            CreateStep::Wait(mut waiting, mut exit) => {
                let owner = waiting.owner.as_mut().ok_or("Browser window closed")?;
                let deadline = *deadline.get_or_insert_with(|| tokio::time::Instant::now() + PROFILE_EXIT_TIMEOUT);
                wait_for_profile_exit(owner, &mut exit, deadline).await?;
                create = *waiting;
            }
        }
    }
}

async fn wait_for_profile_exit(
    owner: &mut watch::Receiver<()>,
    exit: &mut watch::Receiver<bool>,
    deadline: tokio::time::Instant,
) -> Result<(), String> {
    tokio::select! {
        biased;
        _ = owner.changed() => Err("Browser window closed".into()),
        result = tokio::time::timeout_at(deadline, exit.wait_for(|exited| *exited)) => {
            result.map_err(|_| native_profile_lifecycle::CLOSING_PROFILE)?
                .map_err(|_| "Browser profile shutdown could not be confirmed")?;
            Ok(())
        }
    }
}

pub(super) fn execute(
    window: &WebviewWindow,
    profile: Option<EngineProfile>,
    request: Request,
) -> Result<Value, String> {
    execute_with_local_pdf(window, profile, request, None)
}

pub(super) fn execute_with_local_pdf(
    window: &WebviewWindow,
    profile: Option<EngineProfile>,
    request: Request,
    local_pdf: Option<super::engine::local_pdf::Document>,
) -> Result<Value, String> {
    if SHUTTING_DOWN.with(Cell::get) {
        return Err("Browser is shutting down".into());
    }
    if let Request::Fullscreen { enabled } = request { return super::window_controls::fullscreen(window, enabled); }
    WINDOWS.with(|slot| slot.with_mut(|windows| {
        if matches!(&request, Request::Status) {
            let revision=REVISIONS.with(|values|values.borrow().get(window.label()).copied().unwrap_or(0));
            let tabs=if let Some(browser)=windows.get(window.label()) {
                browser.tabs.iter().filter_map(|id| {
                    use wry::WebViewExtWindows;
                    let crashed = || Ok(json!({"id":id,"processFailed":true,"popupOpener":browser.engine.popup_opener(id)}));
                    if browser.engine.process_failed(id) { return Some(crashed()); }
                    let view = browser.engine.view_if_open(id)?;
                    let read = || -> Result<Value, String> {
                        let mut visible = windows::core::BOOL::default();
                        unsafe { view.controller().IsVisible(&mut visible) }.map_err(|e|e.to_string())?;
                        let mut title = windows::core::PWSTR::null();
                        let title_result = unsafe { view.webview().DocumentTitle(&mut title) };
                        let title = webview2_com::take_pwstr(title).chars().take(512).collect::<String>();
                        title_result.map_err(|error| error.to_string())?;
                        let history = super::windows_policy::history_state(&view.webview()).map_err(|e|e.to_string())?;
                        Ok(json!({"id":id,"history":history,"title":title,"popupOpener":browser.engine.popup_opener(id),"localPdf":browser.engine.is_local_pdf(id),"url":view.url().map_err(|e|e.to_string())?,"visible":visible.as_bool(),"favicon":browser.engine.favicon(id),"settings":browser.engine.preferred_page_settings(id, super::engine::page_controls::read(view)?),
                            "pdfDocument":browser.engine.is_pdf_document(id),
                            "documentRevision":browser.engine.export_ready(id).then(|| browser.engine.document_revision(id)).transpose()?}))
                    };
                    let snapshot = read();
                    // COM calls can dispatch WindowCloseRequested while reading status.
                    if browser.engine.process_failed(id) { return Some(crashed()); }
                    browser.engine.view_if_open(id).map(|_| snapshot)
                }).collect::<Result<Vec<_>,String>>()?
            } else {Vec::new()};
            return Ok(json!({"surfaceRevision":revision,"tabs":tabs}));
        }
        if let Request::Create {
            url,
            bounds: viewport,
            tab_id, zoom, muted, popup_request, ..
        } = request
        {
            let EngineProfile { directory, user_agent, proxy, restore_history } = profile.ok_or("Browser profile unavailable")?;
            let rect = bounds(window, viewport)?;
            if local_pdf.is_none() && !BrowserPolicy::public_web().permits(&url) {
                return Err("Browser navigation blocked".into());
            }
            let tab = tab_id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            if let std::collections::hash_map::Entry::Vacant(entry) =
                windows.entry(window.label().to_owned())
            {
                let app = window.app_handle().clone();
                let owner = window.label().to_owned();
                let mut engine = NativeBrowserEngine::new(
                    directory,
                    BrowserPolicy::public_web(),
                    Arc::new(move |event| {
                        if let super::engine::EngineEvent::Popup { request: Some(request), .. } = &event {
                            let app = app.clone(); let owner = owner.clone(); let request = request.clone();
                            tauri::async_runtime::spawn(async move {
                                tokio::time::sleep(super::engine::native_popups::EXPIRY).await;
                                // Wry construction can temporarily borrow the registry while pumping messages.
                                loop {
                                    let (tx, rx) = tokio::sync::oneshot::channel();
                                    let owner = owner.clone(); let request = request.clone();
                                    if app.run_on_main_thread(move || {
                                        let result = WINDOWS.with(|slot| slot.with_mut(|windows| {
                                            if let Some(browser) = windows.get(&owner) { browser.engine.cancel_popup(&request); }
                                            Ok(())
                                        }));
                                        let _ = tx.send(result.is_ok());
                                    }).is_err() { break; }
                                    if !matches!(rx.await, Ok(false)) { break; }
                                    tokio::time::sleep(std::time::Duration::from_millis(100)).await;
                                }
                            });
                        }
                        let history_failure = || {
                            let error_app = app.clone(); let error_owner = owner.clone();
                            move |_error: String| {
                                let _ = error_app.emit_to(tauri::EventTarget::webview_window(&error_owner), "zicode:browser-event", json!({"kind":"historyFailed"}));
                            }
                        };
                        let queued = match &event {
                            super::engine::EngineEvent::Visited { url, title, visit, transient: false, .. } =>
                                super::history_worker::record(owner.clone(), url.clone(), title.clone(), visit.clone(), history_failure()),
                            super::engine::EngineEvent::Title { title, visit: Some(id), .. } =>
                                super::history_worker::retitle(owner.clone(), id.clone(), title.clone(), history_failure()),
                            _ => Ok(()),
                        };
                        if let Err(error) = queued {
                            history_failure()(error);
                        }
                        if let super::engine::EngineEvent::DownloadChanged { download } = &event {
                            let error_app = app.clone(); let error_owner = owner.clone();
                            let failed = move |_error: String| { let _ = error_app.emit_to(tauri::EventTarget::webview_window(&error_owner), "zicode:browser-event", json!({"kind":"downloadHistoryFailed"})); };
                            match serde_json::to_value(download) {
                                Ok(value) => { if super::download_journal::record(owner.clone(), value, failed).is_err() { let _ = app.emit_to(tauri::EventTarget::webview_window(&owner), "zicode:browser-event", json!({"kind":"downloadHistoryFailed"})); } },
                                Err(error) => failed(error.to_string()),
                            }
                        }
                        let _ = app.emit_to(
                            tauri::EventTarget::webview_window(&owner),
                            "zicode:browser-event",
                            event,
                        );
                    }),
                )?;
                engine.private=crate::browser_windows::private(window.label());
                engine.http_proxy = proxy;
                entry.insert(WindowBrowser { engine, tabs: Vec::new() });
            }
            let browser = windows
                .get_mut(window.label())
                .ok_or("Browser unavailable")?;
            browser.engine.user_agent = user_agent;
            let opened = if let Some(document) = local_pdf {
                let name = document.name().to_owned();
                browser.engine.create_local_pdf(window, &tab, rect, document)?;
                json!({"tab":tab,"name":name,"url":url})
            } else {
                if let Some(request) = popup_request {
                    browser.engine.create_popup(window, &tab, &url, rect, (zoom, muted), &request)?;
                } else {
                    if restore_history {
                        browser.engine.create_restored(window, &tab, &url, rect, zoom, muted)?;
                    } else {
                        browser.engine.create(window, &tab, &url, rect, zoom, muted)?;
                    }
                }
                json!({"tab":tab})
            };
            browser.tabs.push(tab);
            return Ok(opened);
        }
        if matches!(&request, Request::DownloadLive) && !windows.contains_key(window.label()) { return Ok(json!([])); }
        // Keep the hide revision even before the first native view is created.
        if !windows.contains_key(window.label()) {
            if let Request::Hide { revision } = &request {
                accept_revision(window.label(), *revision)?;
                return Ok(Value::Null);
            }
        }
        let browser = windows
            .get_mut(window.label())
            .ok_or("Browser unavailable")?;
        match request {
            Request::Present {
                tab,
                bounds: viewport,
                revision,
                focus,
            } => {
                let rect = bounds(window, viewport)?;
                accept_revision(window.label(), revision)?;
                browser.engine.activate(tab.as_deref(), rect, focus)?;
            }
            Request::Hide { revision } => {
                accept_revision(window.label(), revision)?;
                browser.engine.activate(
                    None,
                    Bounds {
                        x: 0.0,
                        y: 0.0,
                        width: 1.0,
                        height: 1.0,
                    },
                    false,
                )?;
            }
            Request::DownloadLive => return serde_json::to_value(browser.engine.downloads.list()).map_err(|e| e.to_string()),
            Request::DownloadName { id } => return Ok(json!(browser.engine.downloads.name(&id)?)),
            Request::DownloadSave { id } => {
                use super::{
                    download_commands::default_download_directory,
                    engine::native_downloads::files::DEFAULT_FOLDER_UNAVAILABLE,
                };
                let directory = default_download_directory(window.app_handle())
                    .ok_or(DEFAULT_FOLDER_UNAVAILABLE)?;
                browser.engine.downloads.save_in_default_folder(&id, &directory)?;
            },
            Request::DownloadCancel { id } => browser.engine.downloads.cancel(&id)?,
            Request::DownloadPause { id } => browser.engine.downloads.set_paused(&id, true)?,
            Request::DownloadResume { id } => browser.engine.downloads.set_paused(&id, false)?,
            Request::Downloads { .. } | Request::DownloadChoose { .. } | Request::DownloadRemove { .. }
            | Request::DownloadCheckFile { .. }
            | Request::DownloadReveal { .. } => unreachable!(),
            Request::CancelPopup { request } => browser.engine.cancel_popup(&request),
            Request::MenuLanguage { chinese } => browser.engine.menu_chinese.store(chinese, std::sync::atomic::Ordering::Relaxed),
            Request::Navigate { tab, url } => browser.engine.navigate(&tab, &url)?,
            Request::Action { tab, action } => browser.engine.action(&tab, &action)?,
            Request::Close { tab } => {browser.engine.destroy(&tab)?; browser.tabs.retain(|id| id != &tab);},
            Request::FocusChrome { tab } => focus(window, &browser.engine, &tab, false)?,
            Request::FocusPage { tab } => focus(window, &browser.engine, &tab, true)?,
            Request::FindStatus { tab } => return super::native_find::status(browser.engine.view(&tab)?),
            Request::FindStep { tab, backward } => {
                if browser.engine.is_pdf_document(&tab) {
                    return Err("PDF search shows the first match and total count.".into());
                }
                super::native_find::step(browser.engine.view(&tab)?, backward)?;
            }
            Request::FindStop { tab } => super::native_find::stop(browser.engine.view(&tab)?)?,
            Request::PrintPage { tab, expected_url, expected_document_revision } => {
                let engine = &browser.engine;
                if !engine.is_selected(&tab) {
                    return Err("Browser page is not visible".into());
                }
                let view = ready_output_document(engine, &tab, &expected_url, &expected_document_revision)?;
                if engine.is_local_pdf(&tab) {
                    if !engine.is_pdf_document(&tab) {
                        return Err("Wait for the current page to finish loading".into());
                    }
                    // The top-level WebView2 print command prints the PDF viewer
                    // controls instead of the document rendered inside it.
                    return Err("Use the Print button in the PDF viewer toolbar.".into());
                }
                super::page_output::show_print_dialog(view)?;
            }
            Request::OpenDeveloperTools { tab, expected_url, expected_document_revision } => {
                use wry::WebViewExtWindows;
                let view = ready_web_document(&browser.engine, &tab, &expected_url, &expected_document_revision)?;
                let mut visible = windows::core::BOOL::default();
                unsafe { view.controller().IsVisible(&mut visible) }.map_err(|e| e.to_string())?;
                if !visible.as_bool() {
                    return Err("Browser page is not visible".into());
                }
                if !browser.engine.export_ready(&tab)
                    || browser.engine.document_revision(&tab)? != expected_document_revision
                {
                    return Err("Browser page changed".into());
                }
                // Browser tabs keep automatic DevTools entry points disabled.
                unsafe { view.webview().OpenDevToolsWindow() }.map_err(|e| e.to_string())?;
            }
            Request::PageSettings { tab } => {
                let live = super::engine::page_controls::read(browser.engine.view(&tab)?)?;
                let settings = browser.engine.preferred_page_settings(&tab, live);
                return Ok(json!({ "zoom": settings.zoom, "muted": settings.muted, "pdfDocument": browser.engine.is_pdf_document(&tab) }));
            }
            Request::SetZoom { tab, zoom } => {
                if browser.engine.is_pdf_document(&tab) {
                    return Err("Use the PDF toolbar for zoom.".into());
                }
                if browser.engine.preserved_web_zoom(&tab).is_some() {
                    return Err("Wait for the current page to finish loading".into());
                }
                return serde_json::to_value(super::engine::page_controls::set_zoom(browser.engine.view(&tab)?, zoom)?).map_err(|e| e.to_string());
            }
            Request::SetMuted { tab, muted } => {
                let live = super::engine::page_controls::set_muted(browser.engine.view(&tab)?, muted)?;
                return serde_json::to_value(browser.engine.preferred_page_settings(&tab, live)).map_err(|e| e.to_string());
            }
            Request::Url { tab } => {
                return Ok(
                    json!({"url":browser.engine.view(&tab)?.url().map_err(|e|e.to_string())?}),
                )
            }
            Request::GetUserAgent | Request::SetUserAgent { .. } | Request::ProfileSettings { .. } | Request::ProfileSync { .. } | Request::StartupSettings { .. } | Request::SessionTransfer { .. } | Request::GetHttpProxy | Request::SetHttpProxy { .. } | Request::Create { .. } | Request::OpenLocalPdf { .. } | Request::OpenAssociatedPdf { .. } | Request::Status | Request::Fullscreen { .. } | Request::FindStart { .. } | Request::Suspend { .. } | Request::Snapshot { .. } | Request::SaveScreenshot { .. } | Request::SavePdf { .. } | Request::SiteSettings { .. } => unreachable!(),
        }
        Ok(Value::Null)
    }))
}
pub(super) fn save_download(window: &WebviewWindow, id: &str, path: &std::path::Path) -> Result<(), String> {
    WINDOWS.with(|slot| slot.with_mut(|windows| windows.get(window.label()).ok_or("Browser unavailable".to_owned())?.engine.downloads.save(id,path)))
}
pub(super) fn shutdown() -> Result<(), String> {
    SHUTTING_DOWN.with(|state| state.set(true));
    CREATE_OWNERS.with(|owners| owners.borrow_mut().clear());
    let browsers = WINDOWS.with(|registry| {
        registry.with_mut(|windows| Ok(std::mem::take(windows)))
    })?;
    // Engine destruction retires callbacks, cancels downloads and closes controllers.
    // Release the profile's COM observers while the UI thread still pumps messages.
    drop(browsers);
    native_profile_lifecycle::shutdown();
    Ok(())
}
pub(super) fn site_settings(
    window: &WebviewWindow, tab: &str, expected_origin: &str, expected_document_revision: &str, action: super::SiteAction,
    sender: tokio::sync::oneshot::Sender<Result<Value, String>>,
) {
    let sender = std::rc::Rc::new(RefCell::new(Some(sender)));
    let completion = sender.clone();
    let result = WINDOWS.with(|slot| slot.with_mut(|windows| {
        let browser = windows.get(window.label()).ok_or("Browser unavailable")?;
        super::site_settings::run(&browser.engine, tab, expected_origin, expected_document_revision, action, move |result| {
            if let Some(tx) = completion.borrow_mut().take() { let _ = tx.send(result); }
        })
    }));
    if let Err(error) = result {
        if let Some(tx) = sender.borrow_mut().take() { let _ = tx.send(Err(error)); }
    }
}

pub(super) fn start_suspend(
    window: &WebviewWindow,
    tab: &str,
    sender: tokio::sync::oneshot::Sender<Result<Value, String>>,
) {
    let sender = std::rc::Rc::new(RefCell::new(Some(sender)));
    let completion = sender.clone();
    let result = WINDOWS.with(|slot| slot.with_mut(|windows| {
        let browser = windows.get(window.label()).ok_or("Browser unavailable")?;
        browser.engine.suspend(tab, move |result| {
            if let Some(sender) = completion.borrow_mut().take() {
                let _ = sender.send(result.map(|suspended| json!({"suspended":suspended})));
            }
        })
    }));
    if let Err(error) = result {
        if let Some(sender) = sender.borrow_mut().take() {
            let _ = sender.send(Err(error));
        }
    }
}
pub(super) fn start_find(window: &WebviewWindow, tab: String, text: String, case_sensitive: bool,
    sender: tokio::sync::oneshot::Sender<Result<Value, String>>) {
    let sender = std::rc::Rc::new(RefCell::new(Some(sender)));
    let completion = sender.clone();
    let result = WINDOWS.with(|slot| slot.with_mut(|windows| {
        let browser = windows.get(window.label()).ok_or("Browser unavailable")?;
        let (view, work) = browser.engine.begin_page_work(&tab)?;
        super::native_find::start(view, &text, case_sensitive, move |result| {
            drop(work);
            if let Some(sender) = completion.borrow_mut().take() { let _ = sender.send(result); }
        })
    }));
    if let Err(error) = result { if let Some(sender) = sender.borrow_mut().take() { let _ = sender.send(Err(error)); } }
}
pub(super) fn forget(label: &str) {
    CREATE_OWNERS.with(|owners| { owners.borrow_mut().remove(label); });
    REVISIONS.with(|slot| {
        slot.borrow_mut().remove(label);
    });
    WINDOWS.with(|slot| slot.retire(label));
}

#[cfg(test)]
mod profile_wait_tests {
    use super::*;

    #[tokio::test]
    async fn closing_and_reopening_a_label_cancels_the_old_request() {
        let label = "retired-browser-owner";
        let mut old_owner = create_owner(label);
        forget(label);
        let mut new_owner = create_owner(label);
        let (_completed, exit) = watch::channel(true);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(1);

        assert_eq!(
            wait_for_profile_exit(&mut old_owner, &mut exit.clone(), deadline).await,
            Err("Browser window closed".into())
        );
        wait_for_profile_exit(&mut new_owner, &mut exit.clone(), deadline).await.unwrap();
        forget(label);
    }

    #[tokio::test]
    async fn unconfirmed_profile_exit_never_releases_its_waiter() {
        let (_owner, mut owner) = watch::channel(());
        let (_sender, mut exit) = watch::channel(false);
        assert_eq!(
            wait_for_profile_exit(&mut owner, &mut exit, tokio::time::Instant::now()).await,
            Err(native_profile_lifecycle::CLOSING_PROFILE.into())
        );
        assert!(!*exit.borrow());
    }
}

pub(super) fn capture<T: Send + 'static>(
    window: &WebviewWindow,
    tab: String,
    expected_url: String,
    expected_revision: Option<String>,
    script: &super::capture::Script<T>,
    decode: fn(&str, &str) -> Result<T, String>,
    sender: tokio::sync::oneshot::Sender<Result<super::capture::Capture<T>, String>>,
) {
    // Share a single sender between setup failure and asynchronous completion.
    let sender = Arc::new(std::sync::Mutex::new(Some(sender)));
    let completion = sender.clone();
    let result = (|| {
        crate::require_workspace_window(window)?;
        WINDOWS.with(|slot| {
            slot.with_mut(|windows| {
                let browser = windows.get(window.label()).ok_or("Browser unavailable")?;
                let (view, work) = browser.engine.begin_page_work(&tab)?;
                let work = std::sync::Mutex::new(Some(work));
                let url = view.url().map_err(|e| e.to_string())?;
                if url != expected_url {
                    return Err("Browser page changed; read it again".into());
                }
                let stamp = browser.engine.document_revision(&tab)?;
                if expected_revision.as_ref().is_some_and(|revision| revision != &stamp) {
                    return Err("Browser page changed; read it again".into());
                }
                let surface =
                    REVISIONS.with(|s| s.borrow().get(window.label()).copied().unwrap_or(0));
                let owner = window.clone();
                let finish = move |raw: Result<String, String>, decode: fn(&str, &str) -> Result<T, String>| {
                    if let Ok(mut work) = work.lock() { work.take(); }
                    let owner = owner.clone();
                    let tab = tab.clone();
                    let url = url.clone();
                    let stamp = stamp.clone();
                    let app = owner.app_handle().clone();
                    let queued = completion.clone();
                    let dispatched = app.run_on_main_thread(move || {
                        let result = (|| {
                            crate::require_workspace_window(&owner)?;
                            WINDOWS.with(|s| {
                                s.with_mut(|windows| {
                                    let browser =
                                        windows.get(owner.label()).ok_or("Browser was closed")?;
                                    let current = browser
                                        .engine
                                        .view(&tab)?
                                        .url()
                                        .map_err(|e| e.to_string())?;
                                    let same_surface = REVISIONS.with(|v| {
                                        v.borrow().get(owner.label()).copied().unwrap_or(0)
                                            == surface
                                    });
                                    if current != url
                                        || browser.engine.document_revision(&tab)? != stamp
                                        || !same_surface
                                    {
                                        return Err(
                                            "Browser page or selection changed; read it again"
                                                .into(),
                                        );
                                    }
                                    Ok(super::capture::Capture {
                                        tab,
                                        document_revision: stamp,
                                        captured_at: chrono::Utc::now().to_rfc3339(),
                                        source_trust: "untrusted-web-content",
                                        page: decode(&raw?, &url)?,
                                    })
                                })
                            })
                        })();
                        if let Ok(mut sender) = queued.lock() {
                            if let Some(sender) = sender.take() {
                                let _ = sender.send(result);
                            }
                        }
                    });
                    if let Err(error) = dispatched {
                        if let Ok(mut sender) = completion.lock() {
                            if let Some(sender) = sender.take() {
                                let _ = sender.send(Err(error.to_string()));
                            }
                        }
                    }
                };
                match script {
                    super::capture::Script::Page(script) => view
                        .evaluate_script_with_callback(script, move |raw| finish(Ok(raw), decode))
                        .map_err(|error| error.to_string()),
                    super::capture::Script::Isolated { source, fallback } => {
                        let metadata_only = fallback.as_ref().map(|fallback| fallback.decode);
                        super::content_world::evaluate(
                            view, source, fallback.as_ref().map(|fallback| fallback.source.as_str()),
                            move |raw, used_fallback| {
                                finish(raw, metadata_only.filter(|_| used_fallback).unwrap_or(decode));
                            },
                        );
                        Ok(())
                    }
                }
            })
        })
    })();
    if let Err(error) = result {
        if let Ok(mut sender) = sender.lock() {
            if let Some(sender) = sender.take() {
                let _ = sender.send(Err(error));
            }
        }
    }
}

// Capture only the current owner-bound native page and discard late results.
pub(super) fn page_output(
    window: &WebviewWindow,
    tab: String,
    expected: Option<super::page_output::ExpectedDocument>,
    format: super::page_output::Format,
    timing: Option<Arc<SnapshotTiming>>,
    sender: tokio::sync::oneshot::Sender<Result<Vec<u8>, String>>,
) {
    let sender = Arc::new(std::sync::Mutex::new(Some(sender)));
    let completion = sender.clone();
    let result = crate::require_workspace_window(window).and_then(|_| {
        WINDOWS.with(|slot| slot.with_mut(|windows| {
            let browser = windows.get(window.label()).ok_or("Browser unavailable")?;
            let (view, work) = browser.engine.begin_page_work(&tab)?;
            let stamp = browser.engine.document_revision(&tab)?;
            let surface = REVISIONS.with(|revisions| revisions.borrow().get(window.label()).copied());
            if let Some(expected) = &expected {
                ready_web_document(&browser.engine, &tab, &expected.url, &expected.revision)?;
            }
            let owner = window.clone();
            super::page_output::capture(view, format, timing, move |output| {
                drop(work);
                let queued = completion.clone();
                let app = owner.app_handle().clone();
                let dispatched = app.run_on_main_thread(move || {
                    let result = crate::require_workspace_window(&owner).and_then(|_| {
                        WINDOWS.with(|slot| slot.with_mut(|windows| {
                            let browser = windows.get(owner.label()).ok_or("Browser unavailable")?;
                            if browser.engine.document_revision(&tab)? != stamp {
                                return Err("Browser page changed".into());
                            }
                            if let Some(expected) = expected {
                                let current = REVISIONS.with(|revisions| revisions.borrow().get(owner.label()).copied());
                                let url = browser.engine.view(&tab)?.url().map_err(|error| error.to_string())?;
                                if current != surface || url != expected.url || !browser.engine.export_ready(&tab) {
                                    return Err("Browser page changed".into());
                                }
                            }
                            output
                        }))
                    });
                    if let Ok(mut sender) = queued.lock() {
                        if let Some(sender) = sender.take() {
                            let _ = sender.send(result);
                        }
                    }
                });
                if let Err(error) = dispatched {
                    if let Ok(mut sender) = completion.lock() {
                        if let Some(sender) = sender.take() {
                            let _ = sender.send(Err(error.to_string()));
                        }
                    }
                }
            })
        }))
    });
    if let Err(error) = result {
        if let Ok(mut sender) = sender.lock() {
            if let Some(sender) = sender.take() {
                let _ = sender.send(Err(error));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hide_before_creation_rejects_late_show_and_isolates_windows() {
        let owner = uuid::Uuid::new_v4().to_string();
        let peer = uuid::Uuid::new_v4().to_string();
        assert!(accept_revision(&owner, 3).is_ok());
        assert!(accept_revision(&owner, 2).is_err());
        assert!(accept_revision(&owner, 3).is_err());
        assert!(accept_revision(&peer, 1).is_ok());
        assert!(accept_revision(&owner, 4).is_ok());
        forget(&owner);
        forget(&peer);
    }
}
