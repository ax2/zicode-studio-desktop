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
