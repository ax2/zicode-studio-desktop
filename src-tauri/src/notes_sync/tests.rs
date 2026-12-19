use super::*;
use axum::{
    body::{to_bytes, Body},
    extract::State,
    http::{header, Request, Response, StatusCode},
    Router,
};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};
use tokio::{
    sync::{Notify, Semaphore},
    task::JoinHandle,
};

pub(crate) const VAULT: &str = "6901fd89-5c4c-48ca-a215-d8482ced95e1";

#[derive(Default)]
struct ServerState {
    files: BTreeMap<String, Vec<u8>>,
    requests: Vec<(String, String)>,
    ignore_conditions: bool,
    weak_etags: bool,
    fail_object: bool,
    fail_index: bool,
    race_index: bool,
    lose_commit_response: bool,
    status: Option<u16>,
    retry_dates: Option<(&'static str, &'static str)>,
    redirect: Option<String>,
    read_gate: Option<Arc<tokio::sync::Barrier>>,
    held_read: Option<(Arc<Notify>, Arc<Notify>)>,
    object_read_gate: Option<(Arc<Semaphore>, Arc<Semaphore>)>,
    serial_object_reads: Option<Arc<Semaphore>>,
}

pub(crate) struct Server {
    url: String,
    state: Arc<Mutex<ServerState>>,
    task: JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Server {
    pub(crate) async fn start() -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        Self::serve(listener, Arc::default())
    }

    fn serve(listener: tokio::net::TcpListener, state: Arc<Mutex<ServerState>>) -> Self {
        let app = Router::new().fallback(handle).with_state(state.clone());
        let url = format!("http://{}/dav/", listener.local_addr().unwrap());
        let task = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        Self { url, state, task }
    }
    #[cfg(windows)]
    pub(crate) async fn disconnect(&mut self) {
        self.task.abort();
        let _ = (&mut self.task).await;
    }

    #[cfg(windows)]
    pub(crate) async fn reconnect(self) -> Self {
        let address = self
            .url
            .strip_prefix("http://")
            .unwrap()
            .strip_suffix("/dav/")
            .unwrap();
        let listener = tokio::net::TcpListener::bind(address).await.unwrap();
        Self::serve(listener, self.state.clone())
    }

    #[cfg(windows)]
    pub(crate) fn endpoint(&self) -> &str {
        &self.url
    }
    pub(crate) async fn connect(&self, key: SyncKey) -> Result<SyncRepository, SyncError> {
        SyncRepository::connect(
            &self.url,
            "fixture-user".into(),
            "fixture-password".into(),
            VAULT,
            key,
        )
        .await
    }
    pub(crate) fn configured(&self, key: SyncKey) -> Result<SyncRepository, SyncError> {
        SyncRepository::configured(
            &self.url,
            "fixture-user".into(),
            "fixture-password".into(),
            VAULT,
            key,
        )
    }
    pub(crate) fn fail_index(&self, enabled: bool) {
        self.state.lock().unwrap().fail_index = enabled;
    }
    pub(crate) fn object_put_paths(&self) -> Vec<String> {
        self.state
            .lock()
            .unwrap()
            .requests
            .iter()
            .filter(|(method, path)| method == "PUT" && path.contains("/objects/"))
            .map(|(_, path)| path.clone())
            .collect()
    }
    pub(crate) fn request_count(&self) -> usize {
        self.state.lock().unwrap().requests.len()
    }
    pub(crate) fn set_rate_limit_date(&self, sent: &'static str, retry: &'static str) {
        let mut state = self.state.lock().unwrap();
        state.status = Some(503);
        state.retry_dates = Some((sent, retry));
    }

    pub(crate) fn set_status(&self, status: Option<u16>) {
        let mut state = self.state.lock().unwrap();
        state.status = status;
        state.retry_dates = None;
    }
    pub(crate) fn throttle_concurrent_object_reads(&self) {
        self.state.lock().unwrap().serial_object_reads = Some(Arc::new(Semaphore::new(1)));
    }
    pub(crate) async fn wait_for_throttled_object_reads(&self) {
        let reads = self
            .state
            .lock()
            .unwrap()
            .serial_object_reads
            .clone()
            .unwrap();
        drop(reads.acquire().await.unwrap());
    }
    pub(crate) fn hold_index_read(&self, observed: Arc<Notify>) {
        self.state.lock().unwrap().held_read = Some((observed, Arc::new(Notify::new())));
    }
    pub(crate) fn release_index_read(&self) {
        if let Some((_, release)) = self.state.lock().unwrap().held_read.take() {
            release.notify_one();
        }
    }
    pub(crate) fn index(&self) -> Option<Vec<u8>> {
        self.state.lock().unwrap().files.get(&index_path()).cloned()
    }
    fn writes(&self) -> usize {
        self.state
            .lock()
            .unwrap()
            .requests
            .iter()
            .filter(|(m, p)| m == "PUT" && p.ends_with("index.zns"))
            .count()
    }
}

fn index_path() -> String {
    format!("/dav/zicode-notes/{VAULT}/index.zns")
}

fn respond(status: StatusCode, bytes: Vec<u8>, weak: bool) -> Response<Body> {
    let etag = format!(
        "{}\"{}\"",
        if weak { "W/" } else { "" },
        crypto::digest(&bytes)
    );
    Response::builder()
        .status(status)
        .header(header::ETAG, etag)
        .body(Body::from(bytes))
        .unwrap()
}

async fn handle(
    State(state): State<Arc<Mutex<ServerState>>>,
    request: Request<Body>,
) -> Response<Body> {
    let (parts, body) = request.into_parts();
    let bytes = to_bytes(body, MAX_OBJECT_BYTES + 1024)
        .await
        .unwrap_or_default()
        .to_vec();
    let held = {
        let state = state.lock().unwrap();
        (parts.method == "GET" && parts.uri.path().ends_with("index.zns"))
            .then(|| state.held_read.clone())
            .flatten()
    };
    if let Some((observed, release)) = held {
        observed.notify_one();
        release.notified().await;
    }
    let (object_gate, serial_object_reads) = {
        let state = state.lock().unwrap();
        if parts.method == "GET" && parts.uri.path().contains("/objects/") {
            (
                state.object_read_gate.clone(),
                state.serial_object_reads.clone(),
            )
        } else {
            (None, None)
        }
    };
    if let Some((observed, release)) = object_gate {
        observed.add_permits(1);
        release.acquire().await.unwrap().forget();
    }
    let _read_permit = if let Some(serial_object_reads) = serial_object_reads {
        let Ok(permit) = serial_object_reads.try_acquire_owned() else {
            return Response::builder()
                .status(StatusCode::TOO_MANY_REQUESTS)
                .header(header::RETRY_AFTER, "123")
                .body(Body::empty())
                .unwrap();
        };
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        Some(permit)
    } else {
        None
    };
    let gated = {
        let mut state = state.lock().unwrap();
        if parts.method == "GET" && parts.uri.path().ends_with("index.zns") {
            state.read_gate.clone().map(|gate| {
                state.requests.push(("GET".into(), parts.uri.path().into()));
                (gate, state.files.get(parts.uri.path()).cloned())
            })
        } else {
            None
        }
    };
    if let Some((gate, current)) = gated {
        gate.wait().await;
        return match current {
            Some(bytes) => respond(StatusCode::OK, bytes, false),
            None => respond(StatusCode::NOT_FOUND, vec![], false),
        };
    }
    let mut state = state.lock().unwrap();
    let path = parts.uri.path().to_string();
    let method = parts.method.as_str();
    state.requests.push((method.to_string(), path.clone()));
    if parts
        .headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        != Some("Basic Zml4dHVyZS11c2VyOmZpeHR1cmUtcGFzc3dvcmQ=")
    {
        return respond(StatusCode::UNAUTHORIZED, vec![], false);
    }
    if let Some(location) = &state.redirect {
        return Response::builder()
            .status(307)
            .header(header::LOCATION, location)
            .body(Body::empty())
            .unwrap();
    }
    if let Some(code) = state.status {
        let response = Response::builder().status(code);
        let response = match state.retry_dates {
            Some((sent, retry)) => response
                .header(header::DATE, sent)
                .header(header::RETRY_AFTER, retry),
            None => response.header(header::RETRY_AFTER, "123"),
        };
        return response.body(Body::empty()).unwrap();
    }
    if method == "MKCOL" {
        return respond(StatusCode::CREATED, vec![], false);
    }
    let current = state.files.get(&path).cloned();
    let etag = current
        .as_ref()
        .map(|b| format!("\"{}\"", crypto::digest(b)));
    if matches!(method, "PUT" | "DELETE") && !state.ignore_conditions {
        let if_match = parts
            .headers
            .get(header::IF_MATCH)
            .and_then(|h| h.to_str().ok());
        if if_match.is_some_and(|v| Some(v) != etag.as_deref())
            || (parts.headers.contains_key(header::IF_NONE_MATCH) && current.is_some())
        {
            return respond(StatusCode::PRECONDITION_FAILED, vec![], false);
        }
    }
    match method {
        "GET" => match current {
            Some(bytes) => respond(StatusCode::OK, bytes, state.weak_etags),
            None => respond(StatusCode::NOT_FOUND, vec![], false),
        },
        "PUT" => {
            if (state.fail_object && path.contains("/objects/"))
                || (state.fail_index && path.ends_with("index.zns"))
            {
                return respond(StatusCode::INTERNAL_SERVER_ERROR, vec![], false);
            }
            if state.race_index && path.ends_with("index.zns") {
                state.race_index = false;
                return respond(StatusCode::PRECONDITION_FAILED, vec![], false);
            }
            let status = if current.is_some() {
                StatusCode::NO_CONTENT
            } else {
                StatusCode::CREATED
            };
            state.files.insert(path.clone(), bytes.clone());
            if state.lose_commit_response && path.ends_with("index.zns") {
                state.lose_commit_response = false;
                return respond(StatusCode::INTERNAL_SERVER_ERROR, vec![], false);
            }
            respond(status, bytes, false)
        }
        "DELETE" => {
            state.files.remove(&path);
            respond(StatusCode::NO_CONTENT, vec![], false)
        }
        _ => respond(StatusCode::METHOD_NOT_ALLOWED, vec![], false),
    }
}

fn snapshot(values: &[(&str, &[u8])]) -> Snapshot {
    values
        .iter()
        .map(|(id, bytes)| (id.to_string(), bytes.to_vec()))
        .collect()
}

fn synced(result: Result<SyncOutcome, SyncError>) -> (Manifest, Snapshot) {
    match result.unwrap() {
        SyncOutcome::Synced {
            manifest, snapshot, ..
        } => (manifest, snapshot),
        SyncOutcome::Conflicts(_) => panic!("Unexpected conflict"),
    }
}

mod failures;
mod protocol;

#[test]
fn recovery_round_trip_random_nonce_and_authenticated_context() {
    let (key, recovery) = SyncKey::generate();
    let recovered = SyncKey::from_recovery(&recovery).unwrap();
    let sealed = key
        .seal(VAULT, "object", "私有笔记正文".as_bytes())
        .unwrap();
    assert_eq!(
        recovered.open(VAULT, "object", &sealed).unwrap(),
        "私有笔记正文".as_bytes()
    );
    assert_ne!(
        sealed,
        key.seal(VAULT, "object", "私有笔记正文".as_bytes())
            .unwrap()
    );
    assert!(recovered.open("other-vault", "object", &sealed).is_err());
    assert!(recovered.open(VAULT, "index", &sealed).is_err());
    let (wrong, _) = SyncKey::generate();
    assert_eq!(
        wrong.open(VAULT, "object", &sealed).unwrap_err(),
        SyncError::Decryption
    );
    let mut damaged = sealed.clone();
    damaged[30] ^= 1;
    assert!(key.open(VAULT, "object", &damaged).is_err());
    assert!(SyncKey::from_recovery("ZNS1-not-a-recovery-code").is_err());
}

mod resolution;
