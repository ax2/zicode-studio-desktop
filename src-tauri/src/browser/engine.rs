//! Native browser adapter. Must stay on the native UI thread.
//! Wry children are intentionally NOT registered as Tauri webviews. No IPC,
//! Studio credentials or local protocols are installed. Link disposition uses a
//! private Chromium world; the webpage receives no Studio bindings.
#[cfg(test)]
#[path = "native_privacy_tests.rs"]
pub(crate) mod native_privacy_tests;
use super::{policy::BrowserPolicy, proxy_endpoint::HttpProxy};
#[path = "event_lifetime.rs"]
mod event_lifetime;
#[path = "local_pdf.rs"]
pub(super) mod local_pdf;
#[path = "pdf_drop.rs"]
pub(super) mod pdf_drop;
#[path = "native_view.rs"]
mod native_view;
#[path = "native_profile_lifecycle.rs"]
pub(super) mod native_profile_lifecycle;
#[path = "native_process_failure.rs"]
mod native_process_failure;
#[path = "native_suspension.rs"]
mod native_suspension;
#[path = "native_favicon.rs"]
mod native_favicon;
#[path = "native_page_controls.rs"]
pub(super) mod page_controls;
#[path = "native_shortcuts.rs"]
mod native_shortcuts;
#[path = "native_popups.rs"]
pub(super) mod native_popups;
#[path = "native_context_menu.rs"]
mod native_context_menu;
#[path = "native_downloads.rs"]
pub(super) mod native_downloads;
use native_view::{Container, NativeView};
use raw_window_handle::HasWindowHandle;
use serde::Serialize;
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
};
use wry::WebViewBuilderExtWindows;
use wry::{
    dpi::{LogicalPosition, LogicalSize},
    Rect, WebContext, WebView, WebViewBuilder, WebViewExtWindows,
};

pub(super) type VisitId = Arc<std::sync::OnceLock<i64>>;

#[derive(Clone, Debug, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(super) enum EngineEvent {
    DocumentsDropped { tab: String, files: Vec<pdf_drop::Ticket>, unreadable: usize },
    HistoryChanged { tab: String, history: super::windows_policy::HistoryState },
    Favicon { tab: String, image: Option<String> },
    ContextAction { tab: String, action: String },
    ContextMenuReady {
        tab: String,
        actions: Vec<String>,
        #[serde(rename = "disabledActions")]
        disabled_actions: Vec<String>,
        #[serde(rename = "menuId")]
        menu_id: i32,
        label: String,
    },
    Shortcut { tab: String, action: String },
    PageZoomChanged { tab: String },
    Visited {
        tab: String,
        url: String,
        title: String,
        #[serde(rename = "sameDocument")]
        same_document: bool,
        #[serde(skip)]
        transient: bool,
        #[serde(skip)]
        visit: Option<VisitId>,
    },
    Title {
        tab: String,
        title: String,
        #[serde(skip)]
        visit: Option<VisitId>,
    },
    Loading {
        tab: String,
        url: String,
        finished: bool,
    },
    Popup {
        tab: String,
        url: String,
        #[serde(rename = "userInitiated")]
        user_initiated: bool,
        allowed: bool,
        background: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        request: Option<String>,
    },
    PopupClosed { tab: String },
    DownloadChanged { download: native_downloads::Record },
    NavigationBlocked {
        tab: String,
    },
    NativeDownloadBlocked {
        tab: String,
    },
    PermissionBlocked {
        tab: String,
        permission_kind: i32,
    },
    ProcessFailed {
        tab: String,
    },
    NavigationStarted {
        tab: String,
    },
    PdfDocument {
        tab: String,
        #[serde(rename = "documentRevision")]
        document_revision: String,
    },
    NavigationFinished {
        tab: String,
        success: bool,
        canceled: bool,
        #[serde(rename = "documentRevision")]
        document_revision: Option<String>,
    },
}

#[derive(Clone, Copy)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
impl Bounds {
    fn rect(self) -> Result<Rect, String> {
        if ![self.x, self.y, self.width, self.height]
            .iter()
            .all(|n| n.is_finite())
            || self.x < 0.0
            || self.y < 0.0
            || self.width < 1.0
            || self.height < 1.0
            || self.x + self.width > 32768.0
            || self.y + self.height > 32768.0
        {
            return Err("Invalid browser bounds".into());
        }
        Ok(Rect {
            position: LogicalPosition::new(self.x, self.y).into(),
            size: LogicalSize::new(self.width, self.height).into(),
        })
    }
}

enum ViewStart<'a> {
    Navigate(&'a str),
    Restore(&'a str),
    LocalPdf(Arc<local_pdf::Document>),
    Popup(native_popups::Pending),
}

type DocumentRevision = (String, Arc<AtomicU64>);

fn document_stamp((instance, revision): &DocumentRevision) -> String {
    format!("{instance}:{}", revision.load(Ordering::SeqCst))
}

pub struct NativeBrowserEngine {
    pub(super) user_agent: Option<String>,
    pub(super) http_proxy: Option<HttpProxy>,
    pub(super) private:bool,
    // Drop native views before their shared browser context.
    pub menu_chinese: Arc<std::sync::atomic::AtomicBool>,
    pub downloads: std::rc::Rc<native_downloads::Downloads>,
    popups: std::rc::Rc<native_popups::PendingPopups>,
    menu_cache: std::rc::Rc<std::cell::RefCell<native_context_menu::MenuCache>>,
    views: HashMap<String, NativeView>,
    selected: std::cell::RefCell<Option<String>>,
    documents: HashMap<String, DocumentRevision>,
    #[cfg(debug_assertions)]
    pub(super) extension_probe: bool,
    context: WebContext,
    policy: BrowserPolicy,
    emit: Arc<dyn Fn(EngineEvent) + Send + Sync>,
}
impl NativeBrowserEngine {
    pub fn new(
        profile: PathBuf,
        policy: BrowserPolicy,
        emit: Arc<dyn Fn(EngineEvent) + Send + Sync>,
    ) -> Result<Self, String> {
        std::fs::create_dir_all(&profile).map_err(|error| error.to_string())?;
        Ok(Self {
            user_agent: None,
            http_proxy: None,
            private:false,
            menu_chinese: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            downloads: native_downloads::Downloads::new(emit.clone()),
            popups: Default::default(),
            menu_cache: Default::default(),
            views: HashMap::new(),
            selected: Default::default(),
            documents: HashMap::new(),
            // Chromium storage should receive a conventional Win32 path, not
            // Rust canonicalize's verbatim prefix (the owner check may use it).
            #[cfg(debug_assertions)]
            extension_probe: false,
            context: WebContext::new(Some(dunce::simplified(&profile).to_path_buf())),
            policy,
            emit,
        })
    }
    pub fn create(
        &mut self,
        parent: &impl HasWindowHandle,
        tab: &str,
        url: &str,
        bounds: Bounds,
        zoom: f64,
        muted: bool,
    ) -> Result<(), String> {
        self.create_view(parent, tab, ViewStart::Navigate(url), bounds, zoom, muted)
    }
    #[allow(dead_code)] // Standalone engine probes open fresh tabs.
    pub(super) fn create_restored(
        &mut self,
        parent: &impl HasWindowHandle,
        tab: &str,
        url: &str,
        bounds: Bounds,
        zoom: f64,
        muted: bool,
    ) -> Result<(), String> {
        self.create_view(parent, tab, ViewStart::Restore(url), bounds, zoom, muted)
    }

    #[allow(dead_code)] // The standalone general browser probe does not show a file picker.
    pub(super) fn create_local_pdf(&mut self, parent: &impl HasWindowHandle, tab: &str, bounds: Bounds, document: local_pdf::Document) -> Result<(), String> {
        let retained: usize = self.views.values().map(|view| view.local_pdf_bytes).sum();
        if retained + document.len() > local_pdf::WINDOW_BYTES {
            return Err("Close an open local PDF before opening another large PDF.".into());
        }
        self.create_view(parent, tab, ViewStart::LocalPdf(Arc::new(document)), bounds, 1.0, false)
    }
    pub(super) fn take_drop(&self, tab: &str, id: &str) -> Option<std::path::PathBuf> {
        let view = self.views.get(tab)?;
        if view.local_pdf_bytes == 0 || !view.events.is_live() || view.closing.get() { return None; }
        view.drops.take(id)
    }
    pub(super) fn is_local_pdf(&self, tab: &str) -> bool {
        self.views.get(tab).is_some_and(|view| view.local_pdf_bytes > 0)
    }
    #[allow(dead_code)] // The standalone probe has no Studio popup commands.
    pub fn create_popup(&mut self, parent: &impl HasWindowHandle, tab: &str, url: &str, bounds: Bounds, settings: (f64, bool), request: &str) -> Result<(), String> {
        let pending = self.popups.claim(request, url)?;
        self.create_view(parent, tab, ViewStart::Popup(pending), bounds, settings.0, settings.1)
    }
    #[allow(dead_code)]
    pub fn cancel_popup(&self, request: &str) { self.popups.cancel(request); }
    #[allow(dead_code)]
    pub fn popup_opener(&self, tab: &str) -> Option<&str> { self.views.get(tab)?.opener.as_deref() }
    fn validate_opener(&self, request: &native_popups::Pending) -> Result<(), String> {
        let source = self.view(&request.tab)?;
        let (_, revision) = self.documents.get(&request.tab).ok_or("Browser popup source changed")?;
        let mut visible = windows::core::BOOL::default();
        unsafe { source.controller().IsVisible(&mut visible) }.map_err(|error| error.to_string())?;
        if request.expired() || !visible.as_bool() || !Arc::ptr_eq(revision, &request.revision)
            || revision.load(Ordering::SeqCst) != request.stamp
            || source.url().map_err(|error| error.to_string())? != request.source_url {
            return Err("Browser popup source changed".into());
        }
        Ok(())
    }
    fn create_view(&mut self, parent: &impl HasWindowHandle, tab: &str, mut start: ViewStart<'_>, bounds: Bounds, zoom: f64, muted: bool) -> Result<(), String> {
        if uuid::Uuid::parse_str(tab).is_err() || self.views.contains_key(tab) {
            return Err("Invalid or duplicate browser tab identity".into());
        }
        if !self.private
            && self
                .context
                .data_directory()
                .and_then(native_profile_lifecycle::pending_exit)
                .is_some()
        {
            return Err(native_profile_lifecycle::CLOSING_PROFILE.into());
        }
        let startup_error = |stage: &str, error: &dyn std::fmt::Display| {
            log::warn!("Integrated browser initialization failed at {stage}: {error}");
            error.to_string()
        };
        let opener = match &start {
            ViewStart::Navigate(url) | ViewStart::Restore(url) => {
                if !self.policy.permits(url) { return Err("Browser navigation blocked".into()); }
                None
            }
            ViewStart::LocalPdf(_) => None,
            ViewStart::Popup(request) => { self.validate_opener(request)?; Some(request.tab.clone()) }
        };
        let resources_ready = std::rc::Rc::new(std::cell::Cell::new(opener.is_none()));
        let gate = resources_ready.clone();
        let local_pdf = match &start { ViewStart::LocalPdf(document) => Some(document), _ => None };
        let local_pdf_bytes = local_pdf.map_or(0, |document| document.len());
        let local_pdf_url = local_pdf.map(|document| document.url().to_owned());
        let pdf_navigation = local_pdf_url.clone();
        let transient = opener.is_some() || local_pdf_bytes > 0;
        let shared_emit = self.emit.clone();
        let route = std::sync::Mutex::new(event_lifetime::RouteTitle::default());
        let (events, tab_emit) = event_lifetime::EventLifetime::new(Arc::new(move |mut event| {
            if let EngineEvent::Visited { transient: value, .. } = &mut event { *value = transient; }
            if !transient {
                if let Ok(mut route) = route.lock() { route.observe(&mut event); }
            }
            shared_emit(event);
        }));
        let document = (uuid::Uuid::new_v4().to_string(), Arc::new(AtomicU64::new(0)));
        let nav_revision = document.1.clone();
        let favicon = Arc::new(native_favicon::Icon::default());
        let nav_favicon = favicon.clone();
        let nav_policy = self.policy.clone();
        let nav_emit = tab_emit.clone();
        let nav_tab = tab.to_string();
        let title_emit = tab_emit.clone();
        let title_tab = tab.to_string();
        let load_emit = tab_emit.clone();
        let load_tab = tab.to_string();
        let container = Container::new(parent)?;
        let mut initial_bounds = bounds.rect()?;
        initial_bounds.position = LogicalPosition::new(0.0, 0.0).into();
        let environment = opener.as_ref().map(|source| self.view(source).map(WebViewExtWindows::environment)).transpose()?;
        let builder = WebViewBuilder::new_with_web_context(&mut self.context);
        #[cfg(debug_assertions)]
        let builder = builder.with_browser_extensions_enabled(self.extension_probe);
        let builder = match self.user_agent.as_deref() {
            Some(value) => builder.with_user_agent(value),
            None => builder,
        };
        let builder = if let Some(environment) = environment { builder.with_environment(environment) } else { builder };
        // Local PDFs own a separate child HWND. Never intercept ordinary website uploads.
        let drops = std::rc::Rc::new(pdf_drop::Pending::default());
        let builder = if local_pdf.is_some() {
            let pending = drops.clone();
            let emit = tab_emit.clone();
            let tab = tab.to_owned();
            builder.with_drag_drop_handler(move |event| {
                if let wry::DragDropEvent::Drop { paths, .. } = event {
                    let (files, unreadable) = pending.insert(paths);
                    emit(EngineEvent::DocumentsDropped { tab: tab.clone(), files, unreadable });
                }
                true
            })
        } else { builder };
        let view = builder
            .with_incognito(self.private)
            .with_bounds(initial_bounds)
            .with_visible(false)
            .with_focused(false)
            // Preserve SmartScreen; don't inherit Wry's app-shell disabling flag.
            .with_additional_browser_args(HttpProxy::browser_arguments(self.http_proxy.as_ref()))
            .with_devtools(false)
            .with_clipboard(false)
            // General form data must not be retained without a Studio privacy setting.
            .with_general_autofill_enabled(false)
            .with_navigation_handler(move |url| {
                let permitted = gate.get() && match pdf_navigation.as_deref() {
                    Some(document) => url == "about:blank" || local_pdf::Document::owns_url(document, &url),
                    None => nav_policy.permits(&url),
                };
                if permitted {
                    nav_revision.fetch_add(1, Ordering::SeqCst);
                    nav_favicon.clear();
                    nav_emit(EngineEvent::Favicon { tab: nav_tab.clone(), image: None });
                }
                if !permitted {
                    nav_emit(EngineEvent::NavigationBlocked {
                        tab: nav_tab.clone(),
                    });
                }
                permitted
            })
            .with_document_title_changed_handler(move |title| {
                title_emit(EngineEvent::Title {
                    tab: title_tab.clone(),
                    visit: None,
                    title: title.chars().take(512).collect(),
                })
            })
            .with_on_page_load_handler(move |event, url| {
                load_emit(EngineEvent::Loading {
                    tab: load_tab.clone(),
                    url,
                    finished: matches!(event, wry::PageLoadEvent::Finished),
                })
            })
            .build_as_child(&container)
            .map_err(|error| startup_error("create renderer", &error))?;
        if self.private {
            use windows::core::{Interface,BOOL};
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_13;
            let mut enabled=BOOL::default();
            unsafe{view.controller().CoreWebView2().and_then(|v|v.cast::<ICoreWebView2_13>()).and_then(|v|v.Profile()).and_then(|p|p.IsInPrivateModeEnabled(&mut enabled))}
                .map_err(|e|startup_error("verify private profile",&e))?;
            if !enabled.as_bool(){return Err("WebView2 private browsing is unavailable".into())}
        }
        let profile = self.context.data_directory().ok_or("Missing browser profile")?;
        let profile_lease = if self.private {
            None
        } else {
            Some(native_profile_lifecycle::ViewLease::attach(profile, &view)
                .map_err(|error| startup_error("profile lifecycle observer", &error))?)
        };
        let view = NativeView {
            suspension: native_suspension::Suspension::new(&view, &events),
            favicon,
            events,
            opener,
            local_pdf_bytes,
            drops,
            closing: Default::default(),
            navigation: Default::default(),
            profile_lease,
            webview: view,
            container,
        };
        native_process_failure::install(
            &view.webview,
            view.events.on_failure(tab.to_owned(), view.container.hide_callback()),
        )
        .map_err(|error| startup_error("process failure observer", &error))?;
        // Security handlers are installed before any network navigation.
        let download_staging = profile.join("download-staging");
        std::fs::create_dir_all(&download_staging).map_err(|error| error.to_string())?;
        native_favicon::install(&view.webview, tab.to_string(), view.favicon.clone(), tab_emit.clone());
        native_shortcuts::install(&view.webview, tab.to_string(), tab_emit.clone()).map_err(|error| startup_error("shortcuts", &error))?;
        if local_pdf_url.is_some() {
            local_pdf::block_external_navigation(&view.webview).map_err(|error| startup_error("local PDF external navigation policy", &error))?;
        } else {
            native_popups::install(&view.webview, self.policy.clone(), tab.to_string(), document.1.clone(), self.popups.clone(), tab_emit.clone()).map_err(|error| startup_error("popups", &error))?;
        }
        native_context_menu::install(&view.webview, self.policy.clone(), tab.to_string(), self.menu_chinese.clone(), self.menu_cache.clone(), tab_emit.clone()).map_err(|error| startup_error("context menu", &error))?;
        let navigation_document = document.clone();
        super::windows_policy::install(
            &view.webview,
            &view.navigation,
            move || document_stamp(&navigation_document),
            self.policy.clone(),
            &download_staging,
            tab.to_string(),
            tab_emit.clone(),
        )
        .map_err(|error| startup_error("site policy", &error))?;
        self.downloads.install(&view.webview, self.policy.clone(), tab.to_string()).map_err(|error| startup_error("downloads", &error))?;
        page_controls::set_zoom(&view.webview, zoom).map_err(|error| startup_error("zoom", &error))?;
        page_controls::set_muted(&view.webview, muted).map_err(|error| startup_error("audio", &error))?;
        page_controls::observe_zoom(&view.webview, tab.to_string(), view.navigation.web_zoom.clone(), tab_emit.clone())
            .map_err(|error| startup_error("zoom events", &error))?;
        if let ViewStart::Restore(url) = &start {
            view.navigation.restore_visit(url);
        }
        match &mut start {
            ViewStart::Navigate(url) | ViewStart::Restore(url) => {
                super::windows_policy::install_resources(&view.webview, self.policy.clone()).map_err(|error| startup_error("resource policy", &error))?;
                view.webview.load_url(url).map_err(|error| startup_error("navigation", &error))?;
            }
            ViewStart::LocalPdf(document) => {
                super::windows_policy::install_local_pdf(&view.webview, document.clone())
                    .map_err(|error| startup_error("local PDF resource policy", &error))?;
                view.webview.load_url(document.url()).map_err(|error| startup_error("local PDF navigation", &error))?;
            }
            ViewStart::Popup(request) => {
                self.validate_opener(request)?;
                native_popups::install_close(
                    &view.webview,
                    tab.to_string(),
                    view.closing.clone(),
                    tab_emit,
                )
                .map_err(|error| error.to_string())?;
                // WebView2 replaces the underlying content on attachment. Install
                // resource filtering afterwards, before allowing its first navigation.
                let setup = request.attach(&view.webview).and_then(|_| {
                    super::windows_policy::install_resources(&view.webview, self.policy.clone())
                });
                if let Err(error) = setup {
                    let _ = request.complete();
                    return Err(error.to_string());
                }
                resources_ready.set(true);
            }
        }
        self.views.insert(tab.to_string(), view);
        self.documents.insert(tab.to_string(), document);
        if let ViewStart::Popup(request) = &mut start {
            if let Err(error) = request.complete() {
                let _ = self.destroy(tab);
                return Err(error.to_string());
            }
        }
        Ok(())
    }
    #[allow(dead_code)] // Production Host capture uses this; the separate engine probe does not.
    pub fn document_revision(&self, tab: &str) -> Result<String, String> {
        self.view(tab)?;
        self.documents
            .get(tab)
            .map(document_stamp)
            .ok_or_else(|| "Browser tab is no longer available".into())
    }
    #[allow(dead_code)] // Host metadata uses this; the standalone engine probe has no chrome.
    pub fn favicon(&self, tab: &str) -> Option<String> { self.views.get(tab).and_then(|view| view.favicon.image()) }
    #[allow(dead_code)] // Only Studio exports viewport images.
    pub fn export_ready(&self, tab: &str) -> bool {
        self.views.get(tab).is_some_and(|view| !view.closing.get() && view.events.is_live() && view.navigation.ready())
    }
    #[allow(dead_code)] // Only Studio exposes current PDF mode to browser chrome.
    pub(super) fn is_pdf_document(&self, tab: &str) -> bool {
        self.live_view(tab).is_some_and(|view| view.navigation.is_pdf_document())
    }
    #[allow(dead_code)] // The standalone probe does not expose settings to chrome.
    pub(super) fn preserved_web_zoom(&self, tab: &str) -> Option<f64> {
        self.live_view(tab)?.navigation.web_zoom.get()
    }
    #[allow(dead_code)] // Only Studio serializes the effective tab settings.
    pub(super) fn preferred_page_settings(
        &self,
        tab: &str,
        mut settings: page_controls::PageSettings,
    ) -> page_controls::PageSettings {
        if let Some(zoom) = self.preserved_web_zoom(tab) {
            settings.zoom = zoom;
        }
        settings
    }
    pub fn view_if_open(&self, tab: &str) -> Option<&WebView> {
        self.live_view(tab).map(|view| &view.webview)
    }
    fn live_view(&self, tab: &str) -> Option<&NativeView> {
        self.views
            .get(tab)
            .filter(|view| !view.closing.get() && view.events.is_live())
    }
    #[allow(dead_code)] // Studio uses this for asynchronous page operations.
    pub fn begin_page_work(&self, tab: &str) -> Result<(&WebView, native_suspension::PageWork), String> {
        let view = self.live_view(tab).ok_or("Browser tab is no longer available")?;
        Ok((&view.webview, view.suspension.begin_work()?))
    }
    #[allow(dead_code)] // Used by Studio status, outside the standalone engine probe.
    pub fn process_failed(&self, tab: &str) -> bool {
        self.views.get(tab).is_some_and(|view| !view.closing.get() && !view.events.is_live())
    }
    pub fn view(&self, tab: &str) -> Result<&WebView, String> {
        self.view_if_open(tab).ok_or_else(|| "Browser tab is no longer available".into())
    }
    pub(super) fn is_selected(&self, tab: &str) -> bool {
        self.selected.borrow().as_deref() == Some(tab)
    }
    pub fn activate(&self, tab: Option<&str>, bounds: Bounds, focus: bool) -> Result<(), String> {
        bounds.rect()?;
        if let Some(tab) = tab {
            self.view(tab)?;
            let mut selected = self.selected.borrow_mut();
            if selected.as_deref() != Some(tab) {
                *selected = Some(tab.to_owned());
            }
        }
        // A temporary Hide request (overlay, minimize, or other Studio view)
        // does not make the selected tab eligible for suspension.
        self.popups.retain_source(tab);
        for (id, view) in self.views.iter().filter(|(_, view)| !view.closing.get() && view.events.is_live()) {
            if Some(id.as_str()) == tab {
                view.present(bounds, focus)?;
            } else {
                view.hide()?;
            }
        }
        Ok(())
    }
    #[allow(dead_code)] // The standalone engine probe has no Studio tab menu.
    pub fn suspend(&self, tab: &str, complete: impl FnOnce(Result<bool, String>) + 'static) -> Result<(), String> {
        let view = self.live_view(tab).ok_or("Browser tab is no longer available")?;
        let has_live_popup = self.views.values().any(|candidate| {
            candidate.opener.as_deref() == Some(tab) && candidate.events.is_live() && !candidate.closing.get()
        });
        if self.is_selected(tab) || !view.navigation.ready()
            || self.downloads.active_for(tab) || view.opener.is_some() || has_live_popup
            || self.popups.pending_for(tab)
        {
            return Err("This tab is still in use".into());
        }
        view.suspension.request(&view.webview, complete)
    }
    pub fn navigate(&self, tab: &str, url: &str) -> Result<(), String> {
        if self.is_local_pdf(tab) || !self.policy.permits(url) {
            return Err("Browser navigation blocked".into());
        }
        let (view, _work) = self.begin_page_work(tab)?;
        if let Some(native) = self.live_view(tab) {
            native.navigation.cancel_unstarted_restore();
        }
        view.load_url(url)
            .map_err(|error| error.to_string())
    }
    pub fn action(&self, tab: &str, action: &str) -> Result<(), String> {
        let (view, _work) = self.begin_page_work(tab)?;
        if action == "selectAll" {
            // Fixed explicit browser edit action, not an arbitrary page-evaluation API.
            return view.evaluate_script("(() => { const body = document.body; const selection = getSelection(); if (!body || !selection) return; const range = document.createRange(); range.selectNodeContents(body); selection.removeAllRanges(); selection.addRange(range); })()")
                .map_err(|error| error.to_string());
        }
        // Native history, never page-supplied replacements for history methods.
        if matches!(action, "back" | "forward" | "reload" | "stop") {
            if let Some(native) = self.live_view(tab) {
                native.navigation.cancel_unstarted_restore();
            }
        }
        unsafe {
            let native = view.webview();
            match action {
                "back" => native.GoBack(),
                "forward" => native.GoForward(),
                "reload" => native.Reload(),
                "stop" => native.Stop(),
                _ => return Err("Unknown browser navigation action".into()),
            }
            .map_err(|error| error.to_string())
        }
    }
    pub fn destroy(&mut self, tab: &str) -> Result<(), String> {
        if let Some(view) = self.views.get(tab) {
            view.events.retire();
        }
        if self.selected.get_mut().as_deref() == Some(tab) {
            *self.selected.get_mut() = None;
        }
        self.popups.cancel_source(tab);
        self.downloads.cancel_tab(tab);
        self.documents.remove(tab);
        let view = self.views
            .remove(tab)
            .ok_or_else(|| "Browser tab is no longer available".to_string())?;
        drop(view);
        self.downloads.finish_tab_close(tab);
        Ok(())
    }
}

impl Drop for NativeBrowserEngine {
    fn drop(&mut self) {
        // Retire every tab before closing any controller: closing one can pump
        // COM callbacks belonging to another page in the same owner.
        for view in self.views.values() {
            view.events.retire();
        }
        self.downloads.cancel_all();
        self.popups.retain_source(None);
    }
}
