use super::*;

const SCENE: &str = "programming";
const WORKSPACE: &str = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const WATCH_ID: &str = "scope-fixture";
const ORIGINAL_URL: &str = "https://8.8.8.8/original-watch-fixture";
const EDITED_URL: &str = "https://8.8.8.8/edited-watch-fixture";

struct DelayedCheck {
    release: std::sync::mpsc::Sender<()>,
    task: tokio::task::JoinHandle<Result<Json<Value>, WatchApiError>>,
}

impl DelayedCheck {
    async fn begin(state: Arc<HostState>, expected_url: &'static str) -> Self {
        let (entered, waiting) = tokio::sync::oneshot::channel();
        let (release, allow_result) = std::sync::mpsc::channel();
        let task = tokio::spawn(run_watch_check(
            state,
            WatchIdRequest {
                scene_id: SCENE.into(),
                workspace_id: WORKSPACE.into(),
                id: WATCH_ID.into(),
            },
            move |validated_url| {
                assert_eq!(validated_url.as_str(), expected_url);
                entered.send(()).unwrap();
                allow_result.recv_timeout(Duration::from_secs(8)).unwrap();
                Ok((
                    b"synthetic checked page".to_vec(),
                    Some("Fixture title".into()),
                ))
            },
        ));
        tokio::time::timeout(Duration::from_secs(4), waiting)
            .await
            .unwrap()
            .unwrap();
        Self { release, task }
    }

    async fn finish(self) -> Result<Json<Value>, WatchApiError> {
        self.release.send(()).unwrap();
        self.task.await.unwrap()
    }
}

fn saved_watch(root: &std::path::Path, name: &str) -> (PathBuf, Vec<u8>) {
    let store = root.join(".zicode/watch/watch.json");
    fs::create_dir_all(store.parent().unwrap()).unwrap();
    let original = serde_json::to_vec(&json!({
        "items": [{
            "id": WATCH_ID, "name": name, "url": ORIGINAL_URL, "lastHash":"original-hash",
            "lastCheckedAt":"2026-12-04T00:00:00Z", "changeCount":3, "createdAt":"2026-12-03T00:00:00Z"
        }]
    })).unwrap();
    fs::write(&store, &original).unwrap();
    (store, original)
}

#[tokio::test]
#[ignore = "run alone because the real Host initializes a process-wide isolated profile"]
async fn check_writeback_revalidates_authorization_and_workspace_while_fetching_off_lock() {
    let temp = tempfile::Builder::new()
        .prefix("studio-watch-writeback-")
        .tempdir()
        .unwrap();
    let profile = temp.path().join("profile");
    crate::desktop_profile::initialize(["--isolated-profile".into(), profile.clone().into()])
        .unwrap();
    assert_eq!(
        crate::desktop_profile::root().unwrap(),
        profile.canonicalize().unwrap()
    );
    assert!(!crate::desktop_profile::system_credentials_enabled());
    let public = temp.path().join("public");
    fs::create_dir(&public).unwrap();
    fs::write(public.join("index.html"), "<p>Watch writeback fixture</p>").unwrap();
    let workspace = temp.path().join("first-workspace");
    let replacement = temp.path().join("replacement-workspace");
    let (file, original) = saved_watch(&workspace, "Original watch");
    let (replacement_file, replacement_bytes) = saved_watch(&replacement, "Different workspace");
    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start_with_mode(
        public,
        NativePiManager::new(4),
        auth,
        HashMap::from([(WORKSPACE.into(), workspace.clone())]),
        HostMode::IsolatedDesktop,
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(2))
        .build()
        .unwrap();
    let post = |path: &str, payload: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&payload)
    };
    let network = |granted| {
        post(
            "/v2/plugins/permission",
            json!({
                "sceneId":SCENE,"pluginId":WATCH_PLUGIN_ID,"permission":"network.fetch","granted":granted
            }),
        )
    };
    let edit = |name: &str, url: &str| {
        post(
            "/v2/watch/update",
            json!({
                "sceneId":SCENE,"workspaceId":WORKSPACE,"id":WATCH_ID,"name":name,"url":url
            }),
        )
    };
    let list = || {
        client
            .get(format!("{}/v2/watch", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .query(&[("sceneId", SCENE), ("workspaceId", WORKSPACE)])
    };
    response_json(
        post(
            "/v2/plugins/enablement",
            json!({
                "sceneId": SCENE, "pluginId": WATCH_PLUGIN_ID, "enabled": true
            }),
        ),
        StatusCode::OK,
    )
    .await;

    // The fetch stage substitutes owned bytes after the unchanged URL policy.
    // The actual loopback Host must still handle permission and history calls while it waits.
    let revoked = DelayedCheck::begin(host.state.clone(), ORIGINAL_URL).await;
    response_json(network(false), StatusCode::OK).await;
    let offline = response_json(list(), StatusCode::OK).await;
    assert_eq!(offline["networkAllowed"], false);
    assert_eq!(offline["items"][0]["lastHash"], "original-hash");
    let (status, Json(reply)) = revoked.finish().await.unwrap_err();
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(reply["error"]["code"], "permission_denied");
    assert_eq!(fs::read(&file).unwrap(), original);

    response_json(network(true), StatusCode::OK).await;
    let old_authorization = DelayedCheck::begin(host.state.clone(), ORIGINAL_URL).await;
    response_json(network(false), StatusCode::OK).await;
    response_json(network(true), StatusCode::OK).await;
    let (status, Json(reply)) = old_authorization.finish().await.unwrap_err();
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reply["error"]["code"], "watch_scope_changed");
    assert_eq!(fs::read(&file).unwrap(), original);

    let renamed = DelayedCheck::begin(host.state.clone(), ORIGINAL_URL).await;
    response_json(edit("Renamed during check", ORIGINAL_URL), StatusCode::OK).await;
    let result = renamed.finish().await.unwrap().0;
    assert_eq!(result["id"], WATCH_ID);
    assert_eq!(result["title"], "Fixture title");
    assert_eq!(result["previousHash"], "original-hash");
    let saved = response_json(list(), StatusCode::OK).await;
    assert_eq!(saved["items"][0]["name"], "Renamed during check");
    assert_eq!(saved["items"][0]["lastHash"], result["hash"]);
    assert_eq!(saved["items"][0]["changeCount"], 4);

    let retargeted = DelayedCheck::begin(host.state.clone(), ORIGINAL_URL).await;
    response_json(edit("Retargeted during check", EDITED_URL), StatusCode::OK).await;
    let updated = fs::read(&file).unwrap();
    let (status, Json(reply)) = retargeted.finish().await.unwrap_err();
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(reply["error"]["code"], "check_failed");
    assert_eq!(fs::read(&file).unwrap(), updated);

    let moved = DelayedCheck::begin(host.state.clone(), EDITED_URL).await;
    host.register_workspace(WORKSPACE, replacement).unwrap();
    let (status, Json(reply)) = moved.finish().await.unwrap_err();
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reply["error"]["code"], "watch_scope_changed");
    assert_eq!(fs::read(&file).unwrap(), updated);
    assert_eq!(fs::read(replacement_file).unwrap(), replacement_bytes);

    host.register_workspace(WORKSPACE, workspace).unwrap();
    let closed = DelayedCheck::begin(host.state.clone(), EDITED_URL).await;
    host.close_workspace(WORKSPACE).unwrap();
    let (status, Json(reply)) = closed.finish().await.unwrap_err();
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(reply["error"]["code"], "watch_scope_changed");
    assert_eq!(fs::read(&file).unwrap(), updated);

    host.stop_and_wait().await.unwrap();
    temp.close().unwrap();
}
