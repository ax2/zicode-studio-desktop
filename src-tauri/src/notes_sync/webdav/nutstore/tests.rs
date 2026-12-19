use super::*;
use axum::{
    body::{to_bytes, Body},
    extract::State,
    http::{Request, Response as HttpResponse},
    Router,
};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::{net::TcpListener, task::JoinHandle};

use crate::notes_sync::tests::VAULT;

#[derive(Clone, Copy, Default, PartialEq)]
enum Fault {
    #[default]
    None,
    Overwrite,
    IgnoreCas,
    PhantomConflict,
    AlteredStage,
    RateLimit,
    MissingMovedResource,
    DifferentMovedResource,
    InterruptedMove,
    IgnoreIndexUpdate,
    ConcurrentIndexUpdate,
    InterruptAfterUpdate,
    FailIndexRead,
}

#[derive(Default)]
struct ServerState {
    files: HashMap<String, Vec<u8>>,
    deletes: Vec<String>,
    protected_puts: Vec<(String, Option<String>)>,
    fault: Fault,
}

fn etag(bytes: &[u8]) -> String {
    format!("dav.{}", &digest(bytes)[..18])
}

fn response(status: StatusCode) -> HttpResponse<Body> {
    HttpResponse::builder()
        .status(status)
        .body(Body::empty())
        .unwrap()
}

async fn serve(
    State(state): State<Arc<Mutex<ServerState>>>,
    request: Request<Body>,
) -> HttpResponse<Body> {
    let (parts, body) = request.into_parts();
    if parts.method.as_str() == "MKCOL" {
        return response(StatusCode::CREATED);
    }
    let prefix = format!("/dav/zicode-notes/{VAULT}/");
    let Some(path) = parts.uri.path().strip_prefix(&prefix) else {
        return response(StatusCode::NOT_FOUND);
    };
    let bytes = to_bytes(body, MAX_OBJECT_BYTES + 44).await.unwrap();
    let mut state = state.lock().unwrap();
    let current = state.files.get(path);
    match parts.method.as_str() {
        "GET" if path == "index.zns" && state.fault == Fault::FailIndexRead => {
            response(StatusCode::BAD_GATEWAY)
        }
        "GET" => match current {
            Some(current) => HttpResponse::builder()
                .header(header::ETAG, etag(current))
                .body(Body::from(current.clone()))
                .unwrap(),
            None => response(StatusCode::NOT_FOUND),
        },
        "PUT" => {
            let expected = parts
                .headers
                .get(header::IF_MATCH)
                .and_then(|h| h.to_str().ok());
            let exists = current.is_some();
            let correct = current.is_some_and(|current| expected == Some(etag(current).as_str()));
            if path == "index.zns" || path.strip_prefix("objects/").is_some_and(valid_digest) {
                state
                    .protected_puts
                    .push((path.into(), expected.map(str::to_owned)));
            }
            if expected.is_some() && state.fault == Fault::RateLimit {
                return response(StatusCode::TOO_MANY_REQUESTS);
            }
            if expected.is_some() && !correct && state.fault != Fault::IgnoreCas {
                return response(StatusCode::PRECONDITION_FAILED);
            }
            if path == "index.zns" {
                match state.fault {
                    Fault::ConcurrentIndexUpdate => {
                        state.files.insert(path.into(), vec![3]);
                        return response(StatusCode::NO_CONTENT);
                    }
                    Fault::IgnoreIndexUpdate => return response(StatusCode::NO_CONTENT),
                    Fault::InterruptAfterUpdate => state.fault = Fault::FailIndexRead,
                    _ => {}
                }
            }
            // Like Nutstore, this fixture deliberately ignores If-None-Match on PUT.
            state.files.insert(path.to_owned(), bytes.to_vec());
            response(if exists {
                StatusCode::NO_CONTENT
            } else {
                StatusCode::CREATED
            })
        }
        "MOVE" => {
            assert_eq!(parts.headers["Overwrite"], "F");
            let Some(current) = current.cloned() else {
                return response(StatusCode::NOT_FOUND);
            };
            let destination = Url::parse(parts.headers["Destination"].to_str().unwrap()).unwrap();
            let destination = destination.path().strip_prefix(&prefix).unwrap();
            assert_eq!(
                path.rsplit_once('/').map(|(parent, _)| parent),
                destination.rsplit_once('/').map(|(parent, _)| parent)
            );
            if state.fault == Fault::InterruptedMove {
                return response(StatusCode::BAD_GATEWAY);
            }
            if state.fault == Fault::PhantomConflict {
                return response(StatusCode::CONFLICT);
            }
            if state.fault == Fault::AlteredStage {
                state.files.insert(path.into(), vec![9]);
                return response(StatusCode::CONFLICT);
            }
            if state.files.contains_key(destination) && state.fault != Fault::Overwrite {
                return response(StatusCode::CONFLICT);
            }
            state.files.remove(path);
            if state.fault == Fault::MissingMovedResource {
                return response(StatusCode::CREATED);
            }
            if state.fault == Fault::DifferentMovedResource {
                state
                    .files
                    .insert(destination.into(), b"another version".to_vec());
                return response(StatusCode::CREATED);
            }
            state.files.insert(destination.into(), current);
            response(StatusCode::CREATED)
        }
        "DELETE" => {
            state.deletes.push(path.into());
            state.files.remove(path);
            response(StatusCode::NO_CONTENT)
        }
        _ => response(StatusCode::METHOD_NOT_ALLOWED),
    }
}

struct Fixture {
    endpoint: String,
    state: Arc<Mutex<ServerState>>,
    task: JoinHandle<()>,
}

impl Fixture {
    async fn new(fault: Fault) -> Self {
        let state = Arc::new(Mutex::new(ServerState {
            fault,
            ..Default::default()
        }));
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("http://{}/dav/", listener.local_addr().unwrap());
        let router = Router::new().fallback(serve).with_state(state.clone());
        let task = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
        Self {
            endpoint,
            state,
            task,
        }
    }

    fn client(&self, vendor: bool) -> WebDav {
        let mut dav = WebDav::new(&self.endpoint, "fixture".into(), "test".into(), VAULT).unwrap();
        dav.nutstore = vendor.then(Nutstore::default);
        dav
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[test]
fn limits_compatibility_to_exact_https_endpoint_and_bare_strong_versions() {
    for endpoint in [
        "https://dav.jianguoyun.com/dav/",
        "https://dav.jianguoyun.com:443/dav/",
    ] {
        assert!(supports(&Url::parse(endpoint).unwrap()));
    }
    for endpoint in [
        "http://dav.jianguoyun.com/dav/",
        "https://dav.jianguoyun.com:8443/dav/",
        "https://dav.jianguoyun.com.example/dav/",
        "https://dav.jianguoyun.com./dav/",
    ] {
        assert!(!supports(&Url::parse(endpoint).unwrap()));
    }
    assert_eq!(
        bare_etag("aBCd.01234-56_78EFGH12"),
        Ok("aBCd.01234-56_78EFGH12")
    );
    for invalid in [
        "*",
        "short",
        "aBCd.01234,56_78EFGH12",
        "\"aBCd.01234-56_78EFGH12\"",
        "W/\"aBCd.01234-56_78EFGH12\"",
    ] {
        assert_eq!(bare_etag(invalid), Err(SyncError::UnsupportedServer));
    }
}

#[tokio::test]
async fn preserves_concurrent_index_creation_and_raw_cas() {
    let fixture = Fixture::new(Fault::None).await;
    let a = fixture.client(true);
    let b = fixture.client(true);
    a.initialize().await.unwrap();
    b.initialize().await.unwrap();

    let (first, second) = tokio::join!(a.commit(vec![1], None), b.commit(vec![2], None));
    let winner = match (first, second) {
        (Ok(()), Err(SyncError::RemoteChanged)) => 1,
        (Err(SyncError::RemoteChanged), Ok(())) => 2,
        result => panic!("concurrent creation did not have exactly one winner: {result:?}"),
    };
    {
        let state = fixture.state.lock().unwrap();
        assert_eq!(state.files.len(), 1);
        assert_eq!(state.files["index.zns"], vec![winner]);
        assert!(state.protected_puts.is_empty());
        assert_eq!(state.deletes.len(), 9);
        assert!(state.deletes.iter().all(|path| path
            .rsplit('/')
            .next()
            .unwrap()
            .starts_with(STAGING_PREFIX)));
    }

    let current = a.get("index.zns", 1).await.unwrap().unwrap();
    assert_eq!(current.bytes, vec![winner]);
    a.commit(vec![3], Some(&current.etag)).await.unwrap();
    assert_eq!(
        b.commit(vec![4], Some(&current.etag)).await,
        Err(SyncError::RemoteChanged)
    );
    assert_eq!(b.get("index.zns", 1).await.unwrap().unwrap().bytes, vec![3]);
    assert!(matches!(
        b.get("index.zns", 0).await,
        Err(SyncError::TooLarge)
    ));
    let state = fixture.state.lock().unwrap();
    assert!(state
        .protected_puts
        .iter()
        .all(|(_, expected)| expected.as_deref() == Some(current.etag.as_str())));
}

#[tokio::test]
async fn matches_existing_object_bytes_and_never_deletes_destinations() {
    let fixture = Fixture::new(Fault::None).await;
    let dav = fixture.client(true);
    dav.initialize().await.unwrap();
    let object = format!("objects/{}", digest(b"content"));
    dav.create_object(&object, b"sealed".to_vec())
        .await
        .unwrap();
    dav.create_object(&object, b"sealed".to_vec())
        .await
        .unwrap();
    assert_eq!(
        dav.create_object(&object, b"other".to_vec()).await,
        Err(SyncError::InvalidData)
    );
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files.len(), 1);
    assert_eq!(state.files[&object], b"sealed");
    assert!(state.protected_puts.is_empty());
    assert!(!state.deletes.contains(&object));
}

#[tokio::test]
async fn stops_before_real_writes_when_probes_fail() {
    for (fault, expected) in [
        (Fault::IgnoreCas, SyncError::UnsupportedServer),
        (Fault::Overwrite, SyncError::UnsupportedServer),
        (
            Fault::RateLimit,
            SyncError::RateLimited {
                retry_after_seconds: 60,
                retry_at_unix_seconds: None,
            },
        ),
    ] {
        let fixture = Fixture::new(fault).await;
        let dav = fixture.client(true);
        assert_eq!(dav.initialize().await, Err(expected));
        assert_eq!(
            dav.commit(vec![1], None).await,
            Err(SyncError::UnsupportedServer)
        );
        let state = fixture.state.lock().unwrap();
        assert!(state.protected_puts.is_empty());
        assert!(!state.files.contains_key("index.zns"));
    }
}

#[tokio::test]
async fn verifies_conflict_and_leaves_any_modified_stage_untouched() {
    let fixture = Fixture::new(Fault::None).await;
    let dav = fixture.client(true);
    dav.initialize().await.unwrap();
    fixture.state.lock().unwrap().fault = Fault::PhantomConflict;
    assert_eq!(
        dav.commit(vec![1], None).await,
        Err(SyncError::UnsupportedServer)
    );
    assert!(fixture.state.lock().unwrap().files.is_empty());
    fixture.state.lock().unwrap().fault = Fault::None;
    dav.commit(vec![1], None).await.unwrap();
    fixture.state.lock().unwrap().fault = Fault::AlteredStage;
    assert_eq!(
        dav.commit(vec![2], None).await,
        Err(SyncError::UnsupportedServer)
    );
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files["index.zns"], vec![1]);
    assert_eq!(state.files.len(), 2);
    assert!(state
        .files
        .iter()
        .any(|(name, data)| name.starts_with(STAGING_PREFIX)
            && data == &[9]
            && !state.deletes.contains(name)));
}

#[tokio::test]
async fn verifies_destinations_after_exclusive_move() {
    let fixture = Fixture::new(Fault::None).await;
    let dav = fixture.client(true);
    dav.initialize().await.unwrap();
    fixture.state.lock().unwrap().fault = Fault::MissingMovedResource;
    assert_eq!(
        dav.commit(vec![1], None).await,
        Err(SyncError::UnsupportedServer)
    );
    assert!(fixture.state.lock().unwrap().files.is_empty());

    fixture.state.lock().unwrap().fault = Fault::DifferentMovedResource;
    assert_eq!(
        dav.commit(vec![2], None).await,
        Err(SyncError::RemoteChanged)
    );
    let object = format!("objects/{}", digest(b"fixture"));
    assert_eq!(
        dav.create_object(&object, b"sealed".to_vec()).await,
        Err(SyncError::InvalidData),
    );
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files.len(), 2);
    assert_eq!(state.files["index.zns"], b"another version");
    assert_eq!(state.files[&object], b"another version");
    assert!(state.protected_puts.is_empty());
    assert!(!state.deletes.contains(&object));
    assert!(!state.deletes.iter().any(|path| path == "index.zns"));
}

#[tokio::test]
async fn generic_transport_does_not_accept_the_vendor_bare_etag() {
    let fixture = Fixture::new(Fault::None).await;
    let vendor = fixture.client(true);
    vendor.initialize().await.unwrap();
    vendor.commit(vec![1], None).await.unwrap();
    let generic = fixture.client(false);
    assert!(matches!(
        generic.get("index.zns", 1).await,
        Err(SyncError::UnsupportedServer)
    ));
}

#[tokio::test]
async fn syncs_incremental_changes_and_restores_from_an_empty_client() {
    use crate::notes_sync::{Manifest, Snapshot, SyncKey, SyncOutcome, SyncRepository};

    fn synced(outcome: SyncOutcome) -> (Manifest, Snapshot) {
        match outcome {
            SyncOutcome::Synced {
                manifest, snapshot, ..
            } => (manifest, snapshot),
            SyncOutcome::Conflicts(_) => panic!("unexpected conflict"),
        }
    }

    let fixture = Fixture::new(Fault::None).await;
    let (key, recovery) = SyncKey::generate();
    let writer = SyncRepository::connect_fixture(fixture.client(true), VAULT, key)
        .await
        .unwrap();
    let empty = Manifest::empty(VAULT).unwrap();
    let mut local = Snapshot::from([
        ("notebook/one".into(), b"fixture notebook".to_vec()),
        ("note/one".into(), b"first revision".to_vec()),
        ("attachment/one".into(), vec![0, 255, 13, 10]),
    ]);
    let (first, saved) = synced(writer.synchronize(&empty, &local).await.unwrap());
    assert_eq!(saved, local);
    assert_eq!(first.generation, 1);
    let first_version = {
        let state = fixture.state.lock().unwrap();
        assert!(state.protected_puts.is_empty());
        assert_eq!(state.files.len(), 4);
        etag(&state.files["index.zns"])
    };

    local.insert("note/one".into(), b"second revision".to_vec());
    let (next, saved) = synced(writer.synchronize(&first, &local).await.unwrap());
    assert_eq!(saved, local);
    assert_eq!(next.generation, 2);
    assert_eq!(
        first.entries["attachment/one"],
        next.entries["attachment/one"]
    );
    assert_eq!(first.entries["notebook/one"], next.entries["notebook/one"]);
    let after_update = {
        let state = fixture.state.lock().unwrap();
        assert_eq!(
            state.protected_puts,
            [("index.zns".to_string(), Some(first_version))]
        );
        assert_eq!(state.files.len(), 5);
        state.files.clone()
    };
    drop(writer);

    let reader = SyncRepository::connect_fixture(
        fixture.client(true),
        VAULT,
        SyncKey::from_recovery(&recovery).unwrap(),
    )
    .await
    .unwrap();
    let (restored, data) = synced(reader.synchronize(&empty, &Snapshot::new()).await.unwrap());
    assert_eq!(restored, next);
    assert_eq!(data, local);
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files, after_update);
    assert_eq!(state.protected_puts.len(), 1);
}

#[tokio::test]
async fn cleans_an_interrupted_move_before_retrying_without_overwrite() {
    let fixture = Fixture::new(Fault::None).await;
    let dav = fixture.client(true);
    dav.initialize().await.unwrap();
    fixture.state.lock().unwrap().fault = Fault::InterruptedMove;
    assert_eq!(dav.commit(vec![1], None).await, Err(SyncError::Http(502)));
    assert!(fixture.state.lock().unwrap().files.is_empty());
    fixture.state.lock().unwrap().fault = Fault::None;
    dav.commit(vec![1], None).await.unwrap();
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files.len(), 1);
    assert_eq!(state.files["index.zns"], [1]);
    assert!(state.protected_puts.is_empty());
    assert!(!state.deletes.iter().any(|name| name == "index.zns"));
}

#[tokio::test]
async fn rejects_unconfirmed_and_superseded_conditional_index_updates() {
    let fixture = Fixture::new(Fault::None).await;
    let dav = fixture.client(true);
    dav.initialize().await.unwrap();
    dav.commit(vec![1], None).await.unwrap();
    fixture.state.lock().unwrap().fault = Fault::IgnoreIndexUpdate;
    let original = etag(&[1]);
    assert_eq!(
        dav.commit(vec![2], Some(&original)).await,
        Err(SyncError::UnsupportedServer)
    );
    {
        let mut state = fixture.state.lock().unwrap();
        assert_eq!(state.files["index.zns"], [1]);
        state.fault = Fault::ConcurrentIndexUpdate;
    }
    assert_eq!(
        dav.commit(vec![2], Some(&original)).await,
        Err(SyncError::RemoteChanged)
    );
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files["index.zns"], [3]);
    assert_eq!(state.protected_puts.len(), 2);
    assert!(state
        .protected_puts
        .iter()
        .all(|(path, tag)| { path == "index.zns" && tag.as_deref() == Some(original.as_str()) }));
}

#[tokio::test]
async fn retries_an_unconfirmed_incremental_sync_without_rewriting_the_index() {
    use crate::notes_sync::{Manifest, Snapshot, SyncKey, SyncOutcome, SyncRepository};

    let fixture = Fixture::new(Fault::None).await;
    let (key, _) = SyncKey::generate();
    let writer = SyncRepository::connect_fixture(fixture.client(true), VAULT, key)
        .await
        .unwrap();
    let empty = Manifest::empty(VAULT).unwrap();
    let mut local = Snapshot::from([("note/one".into(), b"first".to_vec())]);
    let SyncOutcome::Synced { manifest, .. } = writer.synchronize(&empty, &local).await.unwrap()
    else {
        panic!("initial sync failed");
    };
    local.insert("note/one".into(), b"updated".to_vec());
    fixture.state.lock().unwrap().fault = Fault::InterruptAfterUpdate;
    assert!(matches!(
        writer.synchronize(&manifest, &local).await,
        Err(SyncError::Http(502))
    ));
    let committed = {
        let mut state = fixture.state.lock().unwrap();
        state.fault = Fault::None;
        state.files.clone()
    };
    let SyncOutcome::Synced {
        manifest, snapshot, ..
    } = writer.synchronize(&manifest, &local).await.unwrap()
    else {
        panic!("retry failed");
    };
    assert_eq!(manifest.generation, 2);
    assert_eq!(snapshot, local);
    let state = fixture.state.lock().unwrap();
    assert_eq!(state.files, committed);
    assert_eq!(state.protected_puts.len(), 1);
    assert!(state.protected_puts[0].1.is_some());
}
