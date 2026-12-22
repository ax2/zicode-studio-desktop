pub(crate) mod capture;
pub(crate) mod image_ocr;
pub(crate) mod reader;
pub(crate) mod selection;
mod bookmark_html;
pub(crate) mod bookmark_files;
#[cfg(windows)]
mod profile_backup_dialog;
#[cfg(windows)]
mod startup_backup_dialog;
#[cfg(windows)]
mod session_transfer;
#[cfg(any(windows, test))]
mod startup_backup_review;
#[cfg(any(windows, test))]
mod profile_backup_files;
#[cfg(windows)]
pub(crate) mod download_journal;
#[cfg(windows)]
mod download_commands;
#[cfg(windows)]
mod download_reveal;
pub(crate) mod history_worker;
pub(crate) mod startup;
use serde::Deserialize;
use serde_json::Value;
use tauri::WebviewWindow;
#[cfg(windows)]
use tauri::Manager;
#[cfg(windows)]
mod engine;
#[cfg(windows)]
pub(crate) use engine::native_downloads::files::filename as download_filename;
mod policy;
pub(crate) mod search_template;
#[cfg(windows)]
pub(crate) fn associated_web_url(value: &str) -> Option<String> {
    let url = reqwest::Url::parse(value).ok()?;
    (matches!(url.scheme(), "http" | "https") && policy::BrowserPolicy::public_web().permits(url.as_str()))
        .then(|| url.into())
}
#[cfg(windows)]
mod runtime;
#[cfg(windows)]
mod content_world;
#[cfg(windows)]
mod proxy;
#[cfg(all(windows, test))]
mod native_boundary_test;
#[cfg(all(windows, test))]
mod native_proxy_test;
#[cfg(all(windows, test))]
mod native_pdf_viewer_probe;
#[cfg(any(windows, test))]
pub(crate) mod proxy_endpoint;
#[cfg(windows)]
mod native_find;
#[cfg(windows)]
mod site_settings;
#[cfg(windows)]
mod page_output;
#[cfg(windows)]
pub(crate) mod snapshot_timing;
#[cfg(windows)]
mod lifecycle;
#[cfg(windows)]
mod windows_policy;
#[cfg(windows)]
mod window_controls;

#[derive(Clone, Copy, Deserialize)]
#[serde(deny_unknown_fields)]
// Keep the same deserialization contract on platforms without an engine.
#[cfg_attr(not(windows), allow(dead_code))]
pub struct Viewport {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
// Keep the same deserialization contract on platforms without an engine.
#[cfg_attr(not(windows), allow(dead_code))]
pub enum Request {
    SiteSettings {
        tab: String,
        #[serde(rename = "expectedOrigin")]
        expected_origin: String,
        #[serde(rename = "expectedDocumentRevision")]
        expected_document_revision: String,
        action: SiteAction,
    },
    Status,
    OpenLocalPdf { tab: String },
    OpenAssociatedPdf { tab: String },
    Fullscreen { enabled: Option<bool> },
    Downloads { before: Option<i64>, query: Option<String> },
    DownloadSave { id: String },
    DownloadChoose { id: String },
    DownloadCancel { id: String },
    DownloadPause { id: String },
    DownloadResume { id: String },
    DownloadRemove { id: String },
    DownloadReveal { id: String },
    DownloadCheckFile { id: String },
    #[serde(skip)]
    DownloadLive,
    #[serde(skip)]
    DownloadName { id: String },
    Snapshot { tab: String },
    SaveScreenshot {
        tab: String,
        #[serde(rename = "expectedUrl")]
        expected_url: String,
        #[serde(rename = "expectedDocumentRevision")]
        expected_document_revision: String,
    },
    PrintPage {
        tab: String,
        #[serde(rename = "expectedUrl")]
        expected_url: String,
        #[serde(rename = "expectedDocumentRevision")]
        expected_document_revision: String,
    },
    OpenDeveloperTools {
        tab: String,
        #[serde(rename = "expectedUrl")]
        expected_url: String,
        #[serde(rename = "expectedDocumentRevision")]
        expected_document_revision: String,
    },
    SavePdf {
        tab: String,
        #[serde(rename = "expectedUrl")]
        expected_url: String,
        #[serde(rename = "expectedDocumentRevision")]
        expected_document_revision: String,
    },
    GetUserAgent,
    SetUserAgent { value: Option<String> },
    #[cfg(windows)]
    ProfileSettings { request: profile_backup_dialog::Request },
    #[cfg(windows)]
    ProfileSync { request: crate::browser_store::profile_sync::Request },
    #[cfg(windows)]
    SessionTransfer { request: session_transfer::Request },
    #[cfg(windows)]
    StartupSettings { request: startup_backup_dialog::Request },
    GetHttpProxy,
    SetHttpProxy { value: Option<String> },
    MenuLanguage { chinese: bool },
    CancelPopup { request: String },
    Suspend { tab: String },
    Create {
        url: String,
        bounds: Viewport,
        #[serde(rename = "tabId")]
        tab_id: Option<String>,
        #[serde(rename = "popupRequest")]
        popup_request: Option<String>,
        #[serde(default)]
        restore: bool,
        #[serde(default = "crate::browser_store::default_zoom")]
        zoom: f64,
        #[serde(default)]
        muted: bool,
    },
    Present {
        tab: Option<String>,
        bounds: Viewport,
        revision: u64,
        focus: bool,
    },
    Hide {
        revision: u64,
    },
    Navigate {
        tab: String,
        url: String,
    },
    Action {
        tab: String,
        action: String,
    },
    FindStart { tab: String, text: String, #[serde(rename = "caseSensitive")] case_sensitive: bool },
    FocusChrome { tab: String },
    FocusPage { tab: String },
    FindStatus { tab: String },
    FindStep { tab: String, backward: bool },
    FindStop { tab: String },
    PageSettings { tab: String },
    SetZoom { tab: String, zoom: f64 },
    SetMuted { tab: String, muted: bool },
    Close {
        tab: String,
    },
    Url {
        tab: String,
    },
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
#[cfg_attr(not(windows), allow(dead_code))]
pub enum SiteAction {
    List,
    AllowAutoplay { confirmed: bool },
    Revoke { permission: i32, confirmed: bool },
    ClearStorage { confirmed: bool },
    ClearHostCookies { confirmed: bool },
}

#[tauri::command]
pub(crate) async fn browser_control(
    window: WebviewWindow,
    request: Request,
) -> Result<Value, String> {
    crate::require_workspace_window(&window)?;
    #[cfg(windows)]
    return handle_browser_request(window, request, None).await;
    #[cfg(not(windows))]
    {
        let _ = request;
        Err("Integrated browser is currently available on Windows".into())
    }
}

#[cfg(windows)]
async fn handle_browser_request(
    window: WebviewWindow,
    request: Request,
    mut local_pdf: Option<engine::local_pdf::Document>,
) -> Result<Value, String> {
    let request = match request {
        request @ (Request::OpenLocalPdf { .. } | Request::OpenAssociatedPdf { .. }) => {
            let (tab, associated) = match request {
                Request::OpenLocalPdf { tab } => (tab, None),
                Request::OpenAssociatedPdf { tab } => {
                    let Some(crate::associated_entry::Association::Pdf(path)) =
                        crate::explorer_entry::take_associated(&window, "pdf")?
                    else { return Ok(Value::Null); };
                    (tab, Some(path))
                }
                _ => unreachable!(),
            };
            if uuid::Uuid::parse_str(&tab).is_err() { return Err("Invalid browser tab identity".into()); }
            use tauri_plugin_dialog::DialogExt;
            let parent = window.clone();
            let document = tauri::async_runtime::spawn_blocking(move || {
                if let Some(path) = associated {
                    let file = crate::associated_entry::open_verified(&path)?;
                    return engine::local_pdf::Document::read_opened(&path, file).map(Some);
                }
                let selected = parent.dialog().file().set_parent(&parent).add_filter("PDF", &["pdf"]).blocking_pick_file();
                selected.map(|file| {
                    let path = file.into_path().map_err(|_| "Choose a PDF file.")?;
                    engine::local_pdf::Document::read(&path)
                }).transpose()
            }).await.map_err(|_| "Could not open the selected PDF.")??;
            let Some(document) = document else { return Ok(Value::Null); };
            let url = document.url().to_owned();
            local_pdf = Some(document);
            Request::Create { url, bounds: Viewport { x: 0.0, y: 0.0, width: 1.0, height: 1.0 },
                tab_id: Some(tab), popup_request: None, restore: false, zoom: 1.0, muted: false }
        }
        Request::ProfileSettings { request } => return profile_backup_dialog::handle(window, request).await,
        Request::ProfileSync { request } => {
            use crate::browser_store::{profile_sync::Reviews, Store};
            use std::sync::{LazyLock, Mutex};
            static REVIEWS: LazyLock<Mutex<Reviews>> = LazyLock::new(Default::default);

            let owner = window.label().to_owned();
            if crate::browser_windows::private(&owner) {
                return Err("Browser profile sync is unavailable in private windows".into());
            }
            let root = crate::app_paths::data_root()?.join("browser");
            return tauri::async_runtime::spawn_blocking(move || {
                let store = Store::open(&root)?;
                let mut reviews = REVIEWS.lock().map_err(|_| "Browser sync preview is unavailable")?;
                store.handle_profile_sync(&owner, request, &mut reviews)
            }).await.map_err(|_| "Browser sync worker stopped")?;
        },
        Request::SessionTransfer { request } => return session_transfer::handle(window, request).await,
        #[cfg(windows)]
        Request::StartupSettings { request } => return startup_backup_dialog::handle(window, request).await,
        action @ (Request::GetUserAgent | Request::SetUserAgent { .. }) => {
            let owner = window.label().to_owned();
            let root = crate::app_paths::data_root()?.join("browser");
            return tauri::async_runtime::spawn_blocking(move || crate::browser_private::store(&root, &owner, |store| {
                let profile = store.state(&owner)?.profile_id;
                if let Request::SetUserAgent { value } = action {
                    store.set_user_agent(&profile, value.as_deref())?;
                }
                Ok(serde_json::json!(store.user_agent(&profile)?))
            })).await.map_err(|_| "Browser metadata worker stopped")?;
        }
        action @ (Request::GetHttpProxy | Request::SetHttpProxy { .. }) => {
            let owner = window.label().to_owned();
            if crate::browser_windows::private(&owner) {
                return Err("Proxy settings are unavailable in private browser windows".into());
            }
            let root = crate::app_paths::data_root()?.join("browser");
            return tauri::async_runtime::spawn_blocking(move || {
                let store = crate::browser_store::Store::open(&root)?;
                let id = store.state(&owner)?.profile_id;
                let directory = root.join("profiles").join(&id).join("engine");
                let settings = match action {
                    Request::SetHttpProxy { value } => {
                        let replacement = value.as_deref().map(proxy_endpoint::HttpProxy::parse).transpose()?;
                        proxy::save(&store, &directory, &id, replacement)?
                    }
                    _ => proxy::read(&store, &directory, &id)?,
                };
                serde_json::to_value(settings).map_err(|error| error.to_string())
            }).await.map_err(|_| "Browser metadata worker stopped")?;
        }
        Request::Downloads { before, query } => return download_commands::list(window, before, query).await,
        Request::DownloadChoose { id } => return download_commands::choose(window, id).await,
        Request::DownloadRemove { id } => return download_commands::remove(window, id).await,
        Request::DownloadCheckFile { id } => return download_reveal::check(window, id).await,
        Request::DownloadReveal { id } => {
            return download_reveal::reveal(window, id).await;
        }
        Request::Snapshot { tab } => return page_output::snapshot(window, tab).await,
        Request::SaveScreenshot { tab, expected_url, expected_document_revision } => {
            return page_output::save(window, tab, expected_url, expected_document_revision, page_output::Format::Png).await;
        }
        Request::SavePdf { tab, expected_url, expected_document_revision } => {
            return page_output::save(window, tab, expected_url, expected_document_revision, page_output::Format::Pdf).await;
        }
        request => request,
    };
    let root = crate::app_paths::data_root()?.join("browser");
    let profile = if let Request::Create { restore, tab_id, popup_request, url, .. } = &request {
        let owner = window.label().to_owned();
        let restore_target = if *restore && popup_request.is_none() {
            tab_id.clone().map(|tab| (tab, url.clone()))
        } else {
            None
        };
        Some(
            tauri::async_runtime::spawn_blocking(move || {
                let private_directory = if crate::browser_windows::private(&owner) {
                    Some(crate::browser_private::engine(&owner)?)
                } else {
                    None
                };
                crate::browser_private::store(&root, &owner, |store| {
                    let state = store.state(&owner)?;
                    let restore_history = restore_target.as_ref().is_some_and(|(tab, url)| {
                        state.session.tabs.iter().any(|saved| &saved.id == tab && &saved.url == url)
                    });
                    let id = state.profile_id;
                    let user_agent = store.user_agent(&id)?;
                    let (directory, proxy) = if let Some(directory) = private_directory {
                        (directory, None)
                    } else {
                        let directory = root.join("profiles").join(&id).join("engine");
                        let proxy = proxy::read(store, &directory, &id)?.active;
                        (directory, proxy)
                    };
                    Ok(runtime::EngineProfile { directory, user_agent, proxy, restore_history })
                })
            })
            .await
            .map_err(|_| "Browser profile worker stopped")??,
        )
    } else {
        None
    };
    if let Some(profile) = profile {
        return runtime::create(window, profile, request, local_pdf).await;
    }
    let deadline = match &request {
        Request::SiteSettings { .. } => Some("Site settings request timed out"),
        Request::FindStart { .. } => Some("Page search timed out"),
        Request::Suspend { .. } => Some("Could not confirm tab suspension"),
        _ => None,
    };
    let (tx, rx) = tokio::sync::oneshot::channel();
    let app = window.app_handle().clone();
    app.run_on_main_thread(move || {
        // Origin may have changed while the UI-thread job was queued.
        if let Err(error) = crate::require_workspace_window(&window) { let _ = tx.send(Err(error)); return; }
        match request {
            Request::SiteSettings { tab, expected_origin, expected_document_revision, action } => {
                runtime::site_settings(&window, &tab, &expected_origin, &expected_document_revision, action, tx)
            }
            Request::FindStart { tab, text, case_sensitive } => runtime::start_find(&window, tab, text, case_sensitive, tx),
            Request::Suspend { tab } => runtime::start_suspend(&window, &tab, tx),
            request => { let _ = tx.send(runtime::execute(&window, None, request)); }
        }
    })
    .map_err(|e| e.to_string())?;
    if let Some(message) = deadline {
        tokio::time::timeout(std::time::Duration::from_secs(10), rx).await
            .map_err(|_| message)?.map_err(|_| "Browser UI thread stopped")?
    } else { rx.await.map_err(|_| "Browser UI thread stopped")? }
}

#[tauri::command]
pub(crate) async fn browser_take_pdf_drop(
    window: WebviewWindow, tab: String, id: String,
) -> Result<tauri::ipc::Response, String> {
    crate::require_workspace_window(&window)?;
    #[cfg(windows)]
    {
        let (tx, rx) = tokio::sync::oneshot::channel();
        window.app_handle().clone().run_on_main_thread(move || {
            let _ = tx.send(crate::require_workspace_window(&window)
                .and_then(|_| runtime::take_drop(window.label(), &tab, &id)));
        }).map_err(|e| e.to_string())?;
        let path = rx.await.map_err(|_| "Browser UI thread stopped")??;
        tauri::async_runtime::spawn_blocking(move || {
            let limit = engine::pdf_drop::limit(&path).ok_or("Unsupported document")?;
            crate::associated_entry::read_file(&path, limit).map(tauri::ipc::Response::new)
        }).await.map_err(|_| "Cannot read dropped document")?
    }
    #[cfg(not(windows))]
    {
        let _ = (tab, id);
        Err("Local PDF drops require Windows".into())
    }
}

#[tauri::command]
pub(crate) async fn browser_open_dropped_pdf(
    window: WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<Value, String> {
    crate::require_workspace_window(&window)?;
    #[cfg(windows)]
    {
        use tauri::ipc::InvokeBody;
        // The trusted chrome submits only bytes from the Explorer drop, never a path.
        let InvokeBody::Raw(payload) = request.body() else {
            return Err("Invalid dropped PDF".into());
        };
        let tab = request.headers().get("x-studio-pdf-tab")
            .and_then(|header| header.to_str().ok())
            .filter(|tab| uuid::Uuid::parse_str(tab).is_ok())
            .ok_or("Invalid browser tab identity")?
            .to_owned();
        let name_length = payload.get(..2).map(|bytes| u16::from_le_bytes([bytes[0], bytes[1]]) as usize)
            .filter(|size| (1..=1024).contains(size))
            .ok_or("Invalid dropped PDF name")?;
        let name = payload.get(2..2 + name_length).and_then(|bytes| std::str::from_utf8(bytes).ok())
            .ok_or("Invalid dropped PDF name")?;
        if name.contains(['/', '\\'])
            || !name
                .rsplit_once('.')
                .is_some_and(|(_, extension)| extension.eq_ignore_ascii_case("pdf"))
        {
            return Err("Choose a PDF file.".into());
        }
        let bytes = &payload[2 + name_length..];
        let document =
            engine::local_pdf::Document::from_bytes(name, std::borrow::Cow::Borrowed(bytes))?;
        let url = document.url().to_owned();
        let create = Request::Create {
            url, bounds: Viewport { x: 0.0, y: 0.0, width: 1.0, height: 1.0 },
            tab_id: Some(tab), popup_request: None, restore: false, zoom: 1.0, muted: false,
        };
        handle_browser_request(window, create, Some(document)).await
    }
    #[cfg(not(windows))]
    {
        let _ = request;
        Err("Integrated browser is currently available on Windows".into())
    }
}

#[cfg(windows)]
pub(crate) fn shutdown() {
    if let Err(error) = runtime::shutdown() {
        log::warn!("[browser-shutdown] {error}");
    }
    if let Err(error) = download_journal::flush() { log::warn!("[browser-downloads] {error}"); }
}
pub(crate) fn forget_window(label: &str) {
    #[cfg(windows)]
    runtime::forget(label);
    if crate::browser_windows::private(label){crate::browser_private::finish(label);}
    #[cfg(not(windows))]
    let _ = label;
}

pub(crate) fn manifest() -> Value {
    serde_json::json!({"schemaVersion":1,"id":"com.zicode.browser","name":"Browser","description":"Browse the web inside Studio","version":"0.1.0","publisher":"zicode","engines":{"zicode":">=0.4.2 <1.0.0","pluginApi":"^1.0.0"},"activationEvents":["onView:browser.main"],"contributes":{"activities":[{"id":"browser","title":"Browser","order":-10}],"views":[{"id":"browser.main","activity":"browser","location":"main","title":"Browser"}]},"permissions":{"required":[],"optional":[]}})
}
