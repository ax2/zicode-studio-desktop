use super::{engine::NativeBrowserEngine, SiteAction};
#[cfg(all(test,debug_assertions))]
#[path="native_site_permissions_test.rs"]
mod native_site_permissions_test;
use serde_json::{json, Value};
use webview2_com::{
    take_pwstr, CallDevToolsProtocolMethodCompletedHandler, GetCookiesCompletedHandler, GetNonDefaultPermissionSettingsCompletedHandler,
    SetPermissionStateCompletedHandler, Microsoft::Web::WebView2::Win32::*,
};
use windows::core::{Interface, HSTRING, PWSTR};
use wry::WebViewExtWindows;

fn autoplay_origin(url: &tauri::Url) -> bool {
    url.scheme() == "https" || (url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
}

#[test]
fn autoplay_grant_is_specific_and_requires_confirmation() {
    let permits = |s| autoplay_origin(&tauri::Url::parse(s).unwrap());
    assert!(permits("https://media.example:8443"));
    assert!(permits("http://127.0.0.1:8080"));
    assert!(!permits("http://127.0.0.1.example"));
    assert!(!permits("http://media.example"));
    for invalid in [
        json!({"type":"allowAutoplay"}),
        json!({"type":"allowAutoplay","confirmed":true,"permission":2}),
    ] {
        assert!(serde_json::from_value::<SiteAction>(invalid).is_err());
    }
    assert!(matches!(
        serde_json::from_value::<SiteAction>(json!({"type":"allowAutoplay","confirmed":true})),
        Ok(SiteAction::AllowAutoplay { confirmed: true })
    ));
}

fn entries(settings: ICoreWebView2PermissionSettingCollectionView, origin: &str) -> windows::core::Result<Value> {
    let mut result = Vec::new();
    unsafe {
        let mut count = 0;
        settings.Count(&mut count)?;
        for index in 0..count {
            let item = settings.GetValueAtIndex(index)?;
            let mut raw = PWSTR::null();
            item.PermissionOrigin(&mut raw)?;
            let saved = take_pwstr(raw);
            if tauri::Url::parse(&saved).ok().map(|url| url.origin().ascii_serialization()).as_deref() != Some(origin) { continue; }
            let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
            let mut state = COREWEBVIEW2_PERMISSION_STATE::default();
            item.PermissionKind(&mut kind)?;
            item.PermissionState(&mut state)?;
            result.push(json!({"permission":kind.0, "allowed":state == COREWEBVIEW2_PERMISSION_STATE_ALLOW}));
        }
    }
    Ok(json!(result))
}

pub(super) fn run(
    engine: &NativeBrowserEngine,
    tab: &str,
    expected_origin: &str,
    expected_document_revision: &str,
    action: SiteAction,
    done: impl FnOnce(Result<Value, String>) + 'static,
) -> Result<(), String> {
    let (view, work) = engine.begin_page_work(tab)?;
    let url = tauri::Url::parse(&view.url().map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let origin = url.origin().ascii_serialization();
    if !matches!(url.scheme(), "https" | "http")
        || origin != expected_origin
        || !engine.is_selected(tab)
        || !engine.export_ready(tab)
        || engine.document_revision(tab)? != expected_document_revision
    {
        return Err("Site changed. Open site settings again.".into());
    }
    let done = move |result| {
        drop(work);
        done(result);
    };
    let native = view.webview();
    unsafe {
        match action {
            SiteAction::ClearHostCookies { confirmed: true } => {
                let host = url.host_str().ok_or("Missing site host")?.to_owned();
                let manager = native.cast::<ICoreWebView2_2>().and_then(|n| n.CookieManager()).map_err(|e| e.to_string())?;
                let remove = manager.clone();
                // A URI query omits cookies at other paths. Inspect only domains, never cookie values.
                manager.GetCookies(&HSTRING::new(), &GetCookiesCompletedHandler::create(Box::new(move |status, cookies| {
                    let result = status.and_then(|_| {
                        let cookies = cookies.ok_or_else(windows::core::Error::empty)?;
                        let mut count = 0;
                        cookies.Count(&mut count)?;
                        for index in 0..count {
                            let cookie = cookies.GetValueAtIndex(index)?;
                            let mut raw = PWSTR::null();
                            cookie.Domain(&mut raw)?;
                            if take_pwstr(raw).eq_ignore_ascii_case(&host) { remove.DeleteCookie(&cookie)?; }
                        }
                        Ok(Value::Null)
                    });
                    done(result.map_err(|e| e.to_string())); Ok(())
                })))
            }
            SiteAction::ClearStorage { confirmed: true } => {
                // Cookies can be shared by sibling origins. Only clear the explicitly listed origin stores.
                let params = json!({"origin":origin,"storageTypes":"local_storage,indexeddb,cache_storage,service_workers"});
                native.CallDevToolsProtocolMethod(&HSTRING::from("Storage.clearDataForOrigin"), &HSTRING::from(params.to_string()),
                    &CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |status, _| {
                        done(status.map(|_| Value::Null).map_err(|e| e.to_string())); Ok(())
                    })))
            }
            SiteAction::List => {
                let profile = native.cast::<ICoreWebView2_13>().and_then(|n| n.Profile()).and_then(|p| p.cast::<ICoreWebView2Profile4>()).map_err(|e| e.to_string())?;
                profile.GetNonDefaultPermissionSettings(&GetNonDefaultPermissionSettingsCompletedHandler::create(Box::new(move |status, settings| {
                    let result = status.and_then(|_| entries(settings.ok_or_else(windows::core::Error::empty)?, &origin));
                    done(result.map_err(|e| e.to_string())); Ok(())
                })))
            }
            SiteAction::AllowAutoplay { confirmed: true } | SiteAction::Revoke { confirmed: true, .. } => {
                let (kind, state) = match action {
                    SiteAction::Revoke { permission, .. } => (COREWEBVIEW2_PERMISSION_KIND(permission), COREWEBVIEW2_PERMISSION_STATE_DENY),
                    SiteAction::AllowAutoplay { .. } if autoplay_origin(&url) =>
                        (COREWEBVIEW2_PERMISSION_KIND_AUTOPLAY, COREWEBVIEW2_PERMISSION_STATE_ALLOW),
                    _ => return Err("Autoplay unavailable for this site".into()),
                };
                let profile = native.cast::<ICoreWebView2_13>().and_then(|n| n.Profile()).and_then(|p| p.cast::<ICoreWebView2Profile4>()).map_err(|e| e.to_string())?;
                profile.SetPermissionState(kind, &HSTRING::from(origin), state,
                    &SetPermissionStateCompletedHandler::create(Box::new(move |status| {
                        done(status.map(|_| Value::Null).map_err(|e| e.to_string())); Ok(())
                    })))
            }
            _ => return Err("Confirmation required".into()),
        }.map_err(|e| e.to_string())
    }
}
