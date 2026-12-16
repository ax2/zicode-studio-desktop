use super::{local_publish::Manifest, site};
use axum::{
    body::Body,
    http::{header, HeaderValue, Request, StatusCode},
    middleware::{self, Next},
    response::IntoResponse,
    Router,
};
use std::{
    collections::HashMap,
    fs,
    net::{Ipv4Addr, TcpListener},
    path::Path,
    sync::{Arc, LazyLock, Mutex},
    time::Duration,
};
use tokio_util::sync::CancellationToken;
use tower_http::services::ServeDir;

const UNAVAILABLE: &str = "blog_site_preview_unavailable";
static SESSIONS: LazyLock<Mutex<HashMap<String, (String, CancellationToken)>>> =
    LazyLock::new(Default::default);

fn target(path: &str, root: &Path) -> bool {
    let Some(relative) = path.strip_prefix('/') else {
        return false;
    };
    let Ok(decoded) = percent_encoding::percent_decode_str(relative).decode_utf8() else {
        return false;
    };
    let file = decoded.trim_end_matches('/');
    if file.is_empty() {
        return relative.is_empty()
            && site::checked(root, "index.html", false).is_ok_and(|path| path.is_file());
    }
    if file
        .split('/')
        .any(|part| part.starts_with('.') || part.is_empty())
    {
        return false;
    }
    let Ok(selected) = site::checked(root, file, false) else {
        return false;
    };
    selected.is_file()
        || (selected.is_dir()
            && site::checked(root, &format!("{file}/index.html"), false)
                .is_ok_and(|path| path.is_file()))
}

pub(super) fn snapshot(site_root: &Path, storage: &Path) -> Result<Arc<tempfile::TempDir>, String> {
    let layout = site::Layout::at(site_root)?;
    let homepage = site::checked(site_root, layout.default_homepage(), false)
        .map_err(|_| "blog_site_preview_no_output")?;
    let source = homepage.parent().ok_or(UNAVAILABLE)?;
    let manifest = Manifest::read(source)?;
    let output = tempfile::Builder::new()
        .prefix("blog-preview-")
        .tempdir_in(storage)
        .map_err(|_| UNAVAILABLE)?;
    let target = output.path().join("public");
    fs::create_dir(&target).map_err(|_| UNAVAILABLE)?;
    let target = target.canonicalize().map_err(|_| UNAVAILABLE)?;
    manifest.copy_pinned(source, &target, || Ok(()))?;
    Ok(Arc::new(output))
}

pub(super) fn open(
    owner: &str,
    parent_origin: &str,
    output: Arc<tempfile::TempDir>,
) -> Result<String, String> {
    let root = output.path().join("public");
    if !root
        .symlink_metadata()
        .is_ok_and(|m| m.is_dir() && !site::linked(&m))
        || !target("/", &root)
    {
        return Err(UNAVAILABLE.into());
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|_| UNAVAILABLE)?;
    listener.set_nonblocking(true).map_err(|_| UNAVAILABLE)?;
    let host = listener.local_addr().map_err(|_| UNAVAILABLE)?.to_string();
    let url = format!("http://{host}/");
    let policy = HeaderValue::from_str(&format!(
        "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; script-src 'none'; form-action 'none'; base-uri 'self'; sandbox allow-same-origin; frame-ancestors {parent_origin}"
    )).map_err(|_| UNAVAILABLE)?;
    let files = Router::new()
        .fallback_service(ServeDir::new(&root))
        .layer(middleware::from_fn(
            move |request: Request<Body>, next: Next| {
                let accepted = request
                    .headers()
                    .get(header::HOST)
                    .is_some_and(|value| value.as_bytes() == host.as_bytes())
                    && target(request.uri().path(), &root);
                let policy = policy.clone();
                async move {
                    if !accepted {
                        return StatusCode::NOT_FOUND.into_response();
                    }
                    let mut response = next.run(request).await;
                    let headers = response.headers_mut();
                    headers.insert(header::CONTENT_SECURITY_POLICY, policy);
                    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
                    headers.insert(
                        header::X_CONTENT_TYPE_OPTIONS,
                        HeaderValue::from_static("nosniff"),
                    );
                    headers.insert(
                        header::REFERRER_POLICY,
                        HeaderValue::from_static("no-referrer"),
                    );
                    response
                }
            },
        ));
    let stop = CancellationToken::new();
    let mut sessions = SESSIONS.lock().map_err(|_| UNAVAILABLE)?;
    if let Some((_, current)) = sessions.insert(owner.to_owned(), (url.clone(), stop.clone())) {
        current.cancel();
    }
    tauri::async_runtime::spawn(async move {
        let _output = output;
        let Ok(listener) = tokio::net::TcpListener::from_std(listener) else {
            return;
        };
        let _ = axum::serve(listener, files)
            .with_graceful_shutdown(async move {
                tokio::select! {
                    _ = stop.cancelled() => {},
                    _ = tokio::time::sleep(Duration::from_secs(30 * 60)) => {},
                }
            })
            .await;
    });
    Ok(url)
}

pub(super) fn close(owner: &str, url: Option<&str>) {
    if let Ok(mut sessions) = SESSIONS.lock() {
        if url.is_some_and(|url| {
            sessions
                .get(owner)
                .is_none_or(|(current, _)| current != url)
        }) {
            return;
        }
        if let Some((_, stop)) = sessions.remove(owner) {
            stop.cancel();
        }
    }
}

pub(super) fn detach(owner: &str) {
    close(owner, None);
}

pub(super) fn shutdown() {
    if let Ok(mut sessions) = SESSIONS.lock() {
        for (_, (_, stop)) in sessions.drain() {
            stop.cancel();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn serves_generated_pages_and_isolates_the_preview_origin() {
        use std::io::{Read, Write};

        fn get(host: &str, host_header: &str, path: &str) -> String {
            let mut socket = std::net::TcpStream::connect(host).unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(4)))
                .unwrap();
            write!(
                socket,
                "GET {path} HTTP/1.1\r\nHost: {host_header}\r\nConnection: close\r\n\r\n"
            )
            .unwrap();
            let mut response = String::new();
            socket.read_to_string(&mut response).unwrap();
            response
        }

        let output = Arc::new(
            tempfile::Builder::new()
                .prefix("blog-preview-test-")
                .tempdir()
                .unwrap(),
        );
        let root = output.path().join("public");
        fs::create_dir_all(root.join("posts/article")).unwrap();
        fs::write(
            root.join("index.html"),
            "<a href='posts/article/'>Article</a>",
        )
        .unwrap();
        fs::write(
            root.join("posts/article/index.html"),
            "<link rel='stylesheet' href='../../theme.css'>Article",
        )
        .unwrap();
        fs::write(root.join("theme.css"), "body { color: red; }").unwrap();
        fs::write(output.path().join("private.txt"), "outside published root").unwrap();

        let owner = "blog-site-preview-http-test";
        let url = open(owner, "http://tauri.localhost", output).unwrap();
        let host = url.trim_start_matches("http://").trim_end_matches('/');
        close(owner, Some("http://127.0.0.1:1/"));
        assert!(get(host, host, "/").contains("posts/article/"));
        let article = get(host, host, "/posts/article/");
        assert!(article.starts_with("HTTP/1.1 200"));
        assert!(article.contains("../../theme.css"));
        assert!(article.contains("script-src 'none'"));
        assert!(article.contains("frame-ancestors http://tauri.localhost"));
        assert!(get(host, host, "/theme.css").contains("color: red"));
        assert!(get(host, host, "/%2e%2e/private.txt").starts_with("HTTP/1.1 404"));
        assert!(get(host, "different.example", "/").starts_with("HTTP/1.1 404"));
        close(owner, Some(&url));
        assert!(!SESSIONS.lock().unwrap().contains_key(owner));
    }

    #[test]
    fn permits_only_generated_pages_and_site_assets() {
        let root = tempfile::Builder::new()
            .prefix("blog-preview-test-")
            .tempdir()
            .unwrap();
        let dir = root.path();
        fs::create_dir_all(dir.join("posts/owned")).unwrap();
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("index.html"), "home").unwrap();
        fs::write(dir.join("posts/owned/index.html"), "article").unwrap();
        fs::write(dir.join("assets/theme.css"), "body {}").unwrap();
        fs::write(dir.join("assets/站点.png"), "image").unwrap();
        for path in [
            "/",
            "/posts/owned",
            "/posts/owned/",
            "/assets/theme.css",
            "/assets/%E7%AB%99%E7%82%B9.png",
        ] {
            assert!(target(path, dir), "{path}");
        }
        for path in [
            "/posts",
            "/%2e%2e/other",
            "/.%2findex.html",
            "/.git/config",
            "/unknown.js",
            "/assets/%FF",
        ] {
            assert!(!target(path, dir), "{path}");
        }
    }
}
