//! Local attachments only. Never launch a file saved by the browser.
use super::*;
use axum::{response::Html, routing::get, Router};
use std::{fs, path::Path};

fn download(root: &Path, name: &'static str, bytes: Vec<u8>, approve: bool) {
    let target = root.join(name);
    let marker = root.join("ran");
    let disposition = format!("attachment; filename=\"{name}\"");
    let payload = axum::body::Bytes::copy_from_slice(&bytes);
    let site = site_with_routes(
        Router::new()
            .route(
                "/",
                get(|| async { Html(r#"<a href="/file" download>Save</a>"#) }),
            )
            .route(
                "/file",
                get(move || async move {
                    (
                        [
                            ("content-type", "application/octet-stream".to_string()),
                            ("content-disposition", disposition),
                        ],
                        payload,
                    )
                }),
            ),
    );
    let owner = HiddenOwner::new();
    let (engine, tab) = open(&owner, &root.join("profile"), &site, |_| {});
    engine
        .view(&tab)
        .unwrap()
        .evaluate_script("document.querySelector('a').click()")
        .unwrap();
    let request = wait(|| engine.downloads.list().pop());
    assert_eq!(request.tab, tab);
    assert_eq!(request.state, "waiting");
    assert!(request.path.is_none() && request.partial_path.is_none());
    assert!(!target.try_exists().unwrap() && !marker.try_exists().unwrap());
    if !approve {
        engine.downloads.cancel(&request.id).unwrap();
        assert!(engine.downloads.save(&request.id, &target).is_err());
        let cancelled = engine.downloads.list().pop().unwrap();
        assert_eq!(cancelled.id, request.id);
        assert_eq!(cancelled.state, "cancelled");
        assert!(cancelled.path.is_none() && cancelled.partial_path.is_none());
        close_profile(engine, &tab);
        assert!(!target.try_exists().unwrap());
        return;
    }
    engine.downloads.save(&request.id, &target).unwrap();
    let start = Instant::now();
    let result = wait_for(Duration::from_secs(95), || {
        let current = engine
            .downloads
            .list()
            .into_iter()
            .find(|r| r.id == request.id)?;
        assert!(!marker.try_exists().unwrap());
        (current.state != "downloading" || start.elapsed() >= Duration::from_secs(90))
            .then_some(current)
    });
    eprintln!(
        "{name}: {:?} {} bytes={} total={:?} stalled={} error={:?}",
        start.elapsed(),
        result.state,
        result.received,
        result.total,
        result.stalled,
        result.error
    );
    if result.state == "downloading" {
        engine.downloads.cancel(&request.id).unwrap();
    }
    let observe = Instant::now();
    wait(|| {
        assert!(!marker.try_exists().unwrap());
        (observe.elapsed() >= Duration::from_secs(5)).then_some(())
    });
    close_profile(engine, &tab);
    assert!(!marker.try_exists().unwrap());
    assert_eq!(result.state, "completed");
    assert!(result.partial_path.is_none());
    assert_eq!(result.received, bytes.len() as i64);
    assert!(fs::read(target).unwrap() == bytes);
}

#[test]
#[ignore = "Explicit Windows WebView2 download acceptance, loopback only"]
fn saves_approved_attachment() {
    let root = tempfile::tempdir().unwrap();
    download(
        root.path(),
        "document.txt",
        b"Local attachment\n".to_vec(),
        true,
    );
    let original = root.path().join("document.txt");
    let moved = root.path().join("moved.txt");
    let other = root.path().join("other.txt");
    fs::write(&other, b"unchanged").unwrap();
    let check = crate::browser::download_reveal::checked_shell_path;
    assert!(check(&original).is_ok());
    fs::rename(&original, &moved).unwrap();
    assert!(check(&original).is_err());
    assert!(check(&other).is_ok());
    fs::rename(&moved, &original).unwrap();
    assert!(check(&original).is_ok());
    assert_eq!(fs::read(original).unwrap(), b"Local attachment\n");
    assert_eq!(fs::read(other).unwrap(), b"unchanged");
}

#[test]
#[ignore = "Explicit Windows WebView2 download acceptance, loopback only"]
fn cancelled_request_cannot_be_saved() {
    let root = tempfile::tempdir().unwrap();
    download(root.path(), "cancel.txt", b"Cancelled".to_vec(), false);
}

#[test]
#[ignore = "Explicit Windows WebView2 acceptance with locally compiled marker program"]
fn executable_is_saved_without_launch() {
    use crate::process_command::new_command;
    let root = tempfile::tempdir().unwrap();
    let source = root.path().join("control.rs");
    let control = root.path().join("control.exe");
    let marker = root.path().join("ran");
    fs::write(
        &source,
        format!(r#"fn main() {{ std::fs::write({marker:?}, b"ran").unwrap(); }}"#),
    )
    .unwrap();
    assert!(new_command("rustc")
        .arg(source)
        .arg("-o")
        .arg(&control)
        .status()
        .unwrap()
        .success());
    // Positive control before starting the server or opening any browser.
    assert!(new_command(&control).status().unwrap().success());
    assert_eq!(fs::read(&marker).unwrap(), b"ran");
    fs::remove_file(marker).unwrap();
    download(
        root.path(),
        "attachment.exe",
        fs::read(control).unwrap(),
        true,
    );
}

#[test]
#[ignore = "Explicit Windows WebView2 download acceptance, loopback only"]
fn cancelling_active_transfer_removes_only_its_partial_file() {
    use futures_util::{stream, StreamExt};

    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("incomplete.txt");
    let sibling = root.path().join("keep.txt");
    fs::write(&sibling, b"keep").unwrap();
    let site = site_with_routes(
        Router::new()
            .route(
                "/",
                get(|| async { Html(r#"<a href="/file" download>Save</a>"#) }),
            )
            .route(
                "/file",
                get(|| async {
                    // Keep the response open until the native download is cancelled.
                    let first = Ok::<_, std::io::Error>(vec![b'x'; 256 * 1024]);
                    let body = stream::iter([first]).chain(stream::pending());
                    (
                        [
                            ("content-type", "application/octet-stream"),
                            ("content-disposition", "attachment; filename=incomplete.txt"),
                            ("content-length", "524288"),
                        ],
                        axum::body::Body::from_stream(body),
                    )
                }),
            ),
    );
    let owner = HiddenOwner::new();
    let (engine, tab) = open(&owner, &root.path().join("profile"), &site, |_| {});
    engine
        .view(&tab)
        .unwrap()
        .evaluate_script("document.querySelector('a').click()")
        .unwrap();
    let request = wait(|| engine.downloads.list().pop());
    assert_eq!(request.state, "waiting");
    engine.downloads.save(&request.id, &target).unwrap();
    let active = wait(|| {
        let current = engine
            .downloads
            .list()
            .into_iter()
            .find(|r| r.id == request.id)?;
        assert_eq!(current.state, "downloading");
        (current.received > 0).then_some(current)
    });
    let partial = active.partial_path.unwrap();
    assert!(Path::new(&partial).try_exists().unwrap());
    assert!(!target.try_exists().unwrap());
    engine.downloads.cancel(&request.id).unwrap();
    let stopped = wait(|| {
        let current = engine
            .downloads
            .list()
            .into_iter()
            .find(|r| r.id == request.id)?;
        (current.state != "downloading").then_some(current)
    });
    assert_eq!(stopped.state, "cancelled");
    assert!(stopped.partial_path.is_none(), "{:?}", stopped.error);
    assert!(!Path::new(&partial).try_exists().unwrap());
    close_profile(engine, &tab);
    assert!(!target.try_exists().unwrap());
    assert_eq!(fs::read(sibling).unwrap(), b"keep");
}

#[test]
#[ignore = "Windows WebView2 interrupted download, loopback text only"]
fn interrupted_transfer_keeps_retry_separate() {
    interrupted_transfer(RetryResponse::Unavailable);
}

#[test]
#[ignore = "Windows WebView2 partial-content retry, loopback text only"]
fn interrupted_transfer_approves_206_separately() {
    interrupted_transfer(RetryResponse::Partial);
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum RetryResponse {
    Unavailable,
    Partial,
}

fn interrupted_transfer(mode: RetryResponse) {
    use axum::{
        body::Body,
        http::{HeaderMap, StatusCode},
        response::IntoResponse,
    };
    use futures_util::{stream, StreamExt};
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    use wry::WebViewExtWindows;
    let root = tempfile::tempdir().unwrap();
    let target = root.path().join("original.txt");
    let retry = root.path().join("retry.txt");
    let healthy = Arc::new(AtomicBool::new(false));
    let ranges = Arc::new(AtomicUsize::new(0));
    let starts = Arc::new(AtomicUsize::new(0));
    let initial = starts.clone();
    let ready = healthy.clone();
    let seen = ranges.clone();
    let site = site_with_routes(
        Router::new()
            .route(
                "/",
                get(|| async { Html(r#"<a href="/file" download>Save</a>"#) }),
            )
            .route(
                "/file",
                get(move |headers: HeaderMap| async move {
                    let response = [
                        ("content-type", "application/octet-stream"),
                        ("content-disposition", "attachment; filename=sample.txt"),
                        ("content-length", "2097152"),
                        ("accept-ranges", "bytes"),
                        ("etag", "\"local-text-v1\""),
                        ("cache-control", "no-store"),
                    ];
                    if ready.load(Ordering::SeqCst) {
                        return (response, vec![b'x'; 2097152]).into_response();
                    }
                    if let Some(range) = headers.get("range") {
                        if mode == RetryResponse::Partial {
                            if range != "bytes=262144-"
                                || headers.get("if-range").and_then(|v| v.to_str().ok())
                                    != Some("\"local-text-v1\"")
                            {
                                return StatusCode::RANGE_NOT_SATISFIABLE.into_response();
                            }
                            seen.fetch_add(1, Ordering::SeqCst);
                            eprintln!("206 bytes=262144- If-Range matched");
                            // Different prefix and suffix catch truncation, replay and wrong joins.
                            let mut partial =
                                (response, vec![b'y'; 2097152 - 262144]).into_response();
                            *partial.status_mut() = StatusCode::PARTIAL_CONTENT;
                            partial
                                .headers_mut()
                                .insert("content-length", "1835008".parse().unwrap());
                            partial.headers_mut().insert(
                                "content-range",
                                "bytes 262144-2097151/2097152".parse().unwrap(),
                            );
                            return partial;
                        }
                        seen.fetch_add(1, Ordering::SeqCst);
                        return (
                            StatusCode::SERVICE_UNAVAILABLE,
                            [("content-disposition", "attachment; filename=sample.txt")],
                            "unavailable",
                        )
                            .into_response();
                    }
                    initial.fetch_add(1, Ordering::SeqCst);
                    let first = Ok::<_, std::io::Error>(vec![b'x'; 262144]);
                    let interrupted = stream::once(async {
                        tokio::time::sleep(Duration::from_millis(1200)).await;
                        Err(std::io::Error::from(std::io::ErrorKind::ConnectionAborted))
                    });
                    (
                        response,
                        Body::from_stream(stream::iter([first]).chain(interrupted)),
                    )
                        .into_response()
                }),
            ),
    );
    let owner = HiddenOwner::new();
    let (mut engine, tab) = open(&owner, &root.path().join("profile"), &site, |_| {});
    let mut version = windows::core::PWSTR::null();
    unsafe {
        engine
            .view(&tab)
            .unwrap()
            .environment()
            .BrowserVersionString(&mut version)
    }
    .unwrap();
    eprintln!("WebView2 {}", webview2_com::take_pwstr(version));
    let click = || {
        engine
            .view(&tab)
            .unwrap()
            .evaluate_script("document.querySelector('a').click()")
            .unwrap()
    };
    click();
    let original = wait(|| engine.downloads.list().pop());
    assert_eq!(original.state, "waiting");
    engine.downloads.save(&original.id, &target).unwrap();
    let extra = wait_for(Duration::from_secs(25), || {
        engine
            .downloads
            .list()
            .into_iter()
            .find(|entry| entry.id != original.id)
    });
    assert!(
        ranges.load(Ordering::SeqCst) > 0,
        "No Range request observed"
    );
    assert_eq!(extra.tab, tab);
    assert_eq!(extra.url, original.url);
    assert_eq!(extra.state, "waiting");
    assert!(extra.path.is_none() && extra.partial_path.is_none());
    if mode == RetryResponse::Partial {
        let existing = root.path().join("existing.txt");
        fs::write(&existing, b"keep").unwrap();
        assert!(engine.downloads.save(&extra.id, &existing).is_err());
        assert_eq!(fs::read(&existing).unwrap(), b"keep");
        assert!(!target.exists() && !retry.exists());
        // Only approve the new ID. The original path and staging reservation are not reused.
        engine.downloads.save(&extra.id, &retry).unwrap();
        let finished = wait(|| {
            engine
                .downloads
                .list()
                .into_iter()
                .find(|entry| entry.id == extra.id && entry.state == "completed")
        });
        assert!(finished.partial_path.is_none());
        let bytes = fs::read(&retry).unwrap();
        assert_eq!(bytes.len(), 2097152);
        assert!(bytes[..262144].iter().all(|&b| b == b'x'));
        assert!(bytes[262144..].iter().all(|&b| b == b'y'));
        assert_eq!(fs::read(&existing).unwrap(), b"keep");
        eprintln!(
            "206 completed: independent approval, existing file preserved, 2097152 bytes verified"
        );
    } else {
        engine.downloads.cancel(&extra.id).unwrap();
        assert!(engine.downloads.save(&extra.id, &retry).is_err());
    }
    let current = || {
        engine
            .downloads
            .list()
            .into_iter()
            .find(|entry| entry.id == original.id)
            .unwrap()
    };
    assert_eq!(current().received, 262144);
    engine.downloads.cancel(&original.id).unwrap();
    let cancel = Instant::now();
    let after = wait(|| {
        let entry = current();
        (entry.state != "downloading" || cancel.elapsed() >= Duration::from_secs(6))
            .then_some(entry)
    });
    eprintln!(
        "after cancel={} stalled={} received={} error={:?}",
        after.state, after.stalled, after.received, after.error
    );
    assert!(!target.exists());
    assert_eq!(retry.exists(), mode == RetryResponse::Partial);
    if after.state == "downloading" {
        assert!(after.stalled && after.error.is_some());
        let retained = after.partial_path.as_deref().unwrap();
        assert!(Path::new(retained).try_exists().unwrap());
        eprintln!("source staging retained while cancellation is unconfirmed");
    }
    // Keep a second controller alive while the owner closes. Never infer an
    // interrupted operation's terminal state from another download's URL.
    let next = uuid::Uuid::new_v4().to_string();
    engine
        .create(&owner, &next, &site, BOUNDS, 1.0, false)
        .unwrap();
    wait(|| engine.export_ready(&next).then_some(()));
    engine.activate(Some(&next), BOUNDS, false).unwrap();
    engine.destroy(&tab).unwrap();
    let closed = engine
        .downloads
        .list()
        .into_iter()
        .find(|r| r.id == original.id)
        .unwrap();
    assert!(matches!(
        closed.state.as_str(),
        "interrupted" | "cancelled" | "failed"
    ));
    assert!(!closed.can_resume);
    eprintln!("after source close={}", closed.state);
    if mode == RetryResponse::Partial {
        assert_eq!(starts.load(Ordering::SeqCst), 1);
        assert_eq!(ranges.load(Ordering::SeqCst), 1);
        assert!(!target.exists());
        close_profile(engine, &next);
        assert!(retry.exists() && !target.exists());
        return;
    }
    healthy.store(true, Ordering::SeqCst);
    engine
        .view(&next)
        .unwrap()
        .evaluate_script("document.querySelector('a').click()")
        .unwrap();
    let request = wait(|| {
        engine
            .downloads
            .list()
            .into_iter()
            .find(|entry| entry.state == "waiting")
    });
    assert_eq!(request.tab, next);
    assert_ne!(request.id, original.id);
    assert_ne!(request.id, extra.id);
    assert!(request.path.is_none() && request.partial_path.is_none());
    engine.downloads.save(&request.id, &retry).unwrap();
    wait(|| {
        engine
            .downloads
            .list()
            .into_iter()
            .find(|entry| entry.id == request.id && entry.state == "completed")
    });
    assert!(fs::read(&retry).unwrap() == vec![b'x'; 2097152]);
    assert!(!target.exists());
    eprintln!("fresh download verified");
    close_profile(engine, &next);
}
