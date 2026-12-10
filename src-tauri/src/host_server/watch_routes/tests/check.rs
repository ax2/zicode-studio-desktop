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

struct DelayedCapability {
    release: std::sync::mpsc::Sender<()>,
    task: tokio::task::JoinHandle<reqwest::Response>,
}

impl DelayedCapability {
    async fn begin(state: &HostState, request: reqwest::RequestBuilder) -> Self {
        let (entered, waiting) = tokio::sync::oneshot::channel();
        let (release, allow_result) = std::sync::mpsc::channel();
        let channels = Mutex::new(Some((entered, allow_result)));
        *state.watch_fetch.lock().unwrap() = Some(Arc::new(move |url| {
            assert_eq!(url.as_str(), ORIGINAL_URL);
            let (entered, allow_result) =
                channels.lock().unwrap().take().expect("One fetch per call");
            entered.send(()).unwrap();
            allow_result.recv_timeout(Duration::from_secs(8)).unwrap();
            Ok((
                b"synthetic capability page".to_vec(),
                Some("Capability title".into()),
            ))
        }));
        let task = tokio::spawn(async move { request.send().await.unwrap() });
        tokio::time::timeout(Duration::from_secs(4), waiting)
            .await
            .unwrap()
            .unwrap();
        Self { release, task }
    }

    async fn finish(self, status: StatusCode) -> Value {
        self.release.send(()).unwrap();
        let reply = self.task.await.unwrap();
        let actual = reply.status();
        let body: Value = reply.json().await.unwrap();
        assert_eq!(actual, status, "{body}");
        body
    }
}

#[tokio::test]
#[ignore = "run alone because the real Host initializes a process-wide isolated profile"]
async fn desktop_and_pi_watch_capabilities_revalidate_before_saving_and_replay_once() {
    let temp = tempfile::Builder::new()
        .prefix("studio-watch-capability-")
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
    fs::write(public.join("index.html"), "<p>Watch capability fixture</p>").unwrap();
    let workspace = temp.path().join("workspace");
    let replacement = temp.path().join("replacement");
    let (file, original) = saved_watch(&workspace, "Original watch");
    let (replacement_file, replacement_bytes) = saved_watch(&replacement, "Replacement workspace");
    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let pi = NativePiManager::new(4);
    let target = RuntimeTarget::new(
        WORKSPACE,
        "temporary-watch-fixture-session",
        "watch-fixture-runtime",
    );
    let _runtime = pi.register_in_memory(target.clone()).unwrap();
    let host = HostServer::start_with_mode(
        public,
        pi,
        auth,
        HashMap::from([(WORKSPACE.into(), workspace.clone())]),
        HostMode::IsolatedDesktop,
    )
    .await
    .unwrap();
    let token = "isolated-watch-capability-token";
    host.state.plugin_tokens.lock().unwrap().insert(
        target.instance_id.clone(),
        RuntimePluginToken {
            token_hash: sha256_hex(token.as_bytes()),
            target: target.clone(),
            expires_at: SystemTime::now() + PLUGIN_BROKER_TOKEN_TTL,
        },
    );
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(6))
        .build()
        .unwrap();
    let desktop = |path: &str, input: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&input)
    };
    let permission = |name, allowed| {
        desktop(
            "/v2/plugins/permission",
            json!({
                "sceneId":SCENE, "pluginId":WATCH_PLUGIN_ID, "permission":name, "granted":allowed
            }),
        )
    };
    let capability = || {
        desktop(
            "/v2/plugin-capabilities/invoke",
            json!({
                "sceneId":SCENE, "workspaceId":WORKSPACE, "pluginId":WATCH_PLUGIN_ID, "capabilityId":"watch.check",
                "input":{"id":WATCH_ID}
            }),
        )
    };
    let pi_tool = |call, id| {
        client
            .post(format!("{}/v2/plugin-tools/invoke", host.origin()))
            .bearer_auth(token)
            .json(&json!({
                "runtimeId":target.instance_id, "sessionId":target.session_id,
                "toolCallId":call, "toolName":"watch_check", "input":{"id":id}
            }))
    };
    let cancel_pi = |call| {
        client.post(format!("{}/v2/plugin-tools/cancel", host.origin()))
        .bearer_auth(token).json(&json!({
            "schemaVersion":1, "runtimeId":target.instance_id, "sessionId":target.session_id, "toolCallId":call
        }))
    };
    response_json(
        desktop(
            "/v2/plugins/enablement",
            json!({
                "sceneId":SCENE, "pluginId":WATCH_PLUGIN_ID, "enabled":true
            }),
        ),
        StatusCode::OK,
    )
    .await;
    response_json(permission("network.fetch", false), StatusCode::OK).await;
    response_json(permission("pi.tools.register", true), StatusCode::OK).await;

    let unknown = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    let denied_fetch = Arc::new(AtomicBool::new(false));
    let observed = denied_fetch.clone();
    *host.state.watch_fetch.lock().unwrap() = Some(Arc::new(move |_| {
        observed.store(true, Ordering::Release);
        Err("a rejected request reached the fetch step".into())
    }));
    for workspace_id in [WORKSPACE, unknown] {
        let blocked_http = response_json(
            desktop(
                "/v2/watch/check",
                json!({
                    "sceneId":SCENE, "workspaceId":workspace_id, "id":WATCH_ID
                }),
            ),
            StatusCode::FORBIDDEN,
        )
        .await;
        assert_eq!(blocked_http["error"]["code"], "permission_denied");
        let blocked_capability = response_json(
            desktop(
                "/v2/plugin-capabilities/invoke",
                json!({
                    "sceneId":SCENE, "workspaceId":workspace_id, "pluginId":WATCH_PLUGIN_ID,
                    "capabilityId":"watch.check", "input":{"id":WATCH_ID}
                }),
            ),
            StatusCode::NOT_FOUND,
        )
        .await;
        assert_eq!(
            blocked_capability["error"]["code"],
            "capability_unavailable"
        );
        assert!(!host
            .state
            .workspace_write_gates
            .0
            .lock()
            .unwrap()
            .contains_key(workspace_id));
    }
    response_json(permission("network.fetch", true), StatusCode::OK).await;

    let rejected_capture = response_json(
        client
            .post(format!("{}/v2/plugin-capabilities/invoke", host.origin()))
            .json(&json!({
                "sceneId":SCENE, "workspaceId":unknown, "pluginId":WATCH_PLUGIN_ID,
                "capabilityId":"watch.check", "input":{"id":WATCH_ID}, "captureResult":true
            })),
        StatusCode::FORBIDDEN,
    )
    .await;
    assert_eq!(rejected_capture["error"]["code"], "desktop_only");
    let stale_catalog = response_json(desktop("/v2/plugin-capabilities/invoke", json!({
        "sceneId":SCENE, "workspaceId":unknown, "pluginId":WATCH_PLUGIN_ID,
        "capabilityId":"watch.check", "input":{"id":WATCH_ID}, "catalogRevision":"0".repeat(64)
    })), StatusCode::CONFLICT).await;
    assert_eq!(stale_catalog["error"]["code"], "catalog_changed");
    let invalid_input = response_json(
        desktop(
            "/v2/plugin-capabilities/invoke",
            json!({
                "sceneId":SCENE, "workspaceId":unknown, "pluginId":WATCH_PLUGIN_ID,
                "capabilityId":"watch.check", "input":{"id":65}
            }),
        ),
        StatusCode::BAD_REQUEST,
    )
    .await;
    assert_eq!(invalid_input["error"]["code"], "invalid_parameters");
    for (path, request) in [
        (
            "/v2/watch/check",
            json!({"sceneId":SCENE, "workspaceId":unknown, "id":WATCH_ID}),
        ),
        (
            "/v2/plugin-capabilities/invoke",
            json!({
                "sceneId":SCENE, "workspaceId":unknown, "pluginId":WATCH_PLUGIN_ID,
                "capabilityId":"watch.check", "input":{"id":WATCH_ID}
            }),
        ),
    ] {
        let rejected = response_json(desktop(path, request), StatusCode::BAD_REQUEST).await;
        assert_eq!(rejected["error"]["code"], "workspace_unavailable");
    }
    assert!(!host
        .state
        .workspace_write_gates
        .0
        .lock()
        .unwrap()
        .contains_key(unknown));
    assert!(!denied_fetch.load(Ordering::Acquire));
    assert_eq!(fs::read(&file).unwrap(), original);

    let stale = DelayedCapability::begin(&host.state, capability()).await;
    assert!(host.state.capability_broker.try_lock().is_ok());
    response_json(permission("network.fetch", false), StatusCode::OK).await;
    response_json(permission("network.fetch", true), StatusCode::OK).await;
    assert_eq!(
        stale.finish(StatusCode::CONFLICT).await["error"]["code"],
        "watch_scope_changed"
    );
    assert_eq!(fs::read(&file).unwrap(), original);

    let cancelled = DelayedCapability::begin(&host.state, pi_tool("cancelled", WATCH_ID)).await;
    let pending = response_json(pi_tool("cancelled", WATCH_ID), StatusCode::CONFLICT).await;
    assert_eq!(pending["error"]["code"], "plugin_call_in_progress");
    response_json(cancel_pi("cancelled"), StatusCode::OK).await;
    assert_eq!(
        cancelled.finish(StatusCode::CONFLICT).await["error"]["code"],
        "worker_cancelled"
    );
    assert_eq!(fs::read(&file).unwrap(), original);

    let completed = DelayedCapability::begin(&host.state, pi_tool("saved", WATCH_ID)).await;
    let saved = completed.finish(StatusCode::OK).await;
    assert_eq!(saved["result"]["previousHash"], "original-hash");
    assert_eq!(saved["result"]["title"], "Capability title");
    let checked = fs::read(&file).unwrap();
    let persisted: Value = serde_json::from_slice(&checked).unwrap();
    assert_eq!(persisted["items"][0]["changeCount"], 4);
    assert_eq!(persisted["items"][0]["lastHash"], saved["result"]["hash"]);
    // The fetch fixture is one-shot. A repeat must return the receipt without running again.
    assert_eq!(
        response_json(pi_tool("saved", WATCH_ID), StatusCode::OK).await,
        saved
    );
    assert_eq!(fs::read(&file).unwrap(), checked);
    let conflict = response_json(pi_tool("saved", "different-watch"), StatusCode::CONFLICT).await;
    assert_eq!(conflict["error"]["code"], "idempotency_conflict");

    host.register_workspace(WORKSPACE, replacement.clone())
        .unwrap();
    let moved = response_json(pi_tool("saved", WATCH_ID), StatusCode::CONFLICT).await;
    assert_eq!(moved["error"]["code"], "idempotency_authority_changed");
    assert_eq!(fs::read(&replacement_file).unwrap(), replacement_bytes);
    host.register_workspace(WORKSPACE, workspace.clone())
        .unwrap();

    let reopened_cache =
        DelayedCapability::begin(&host.state, pi_tool("same-root-cache", WATCH_ID)).await;
    let new_receipt = reopened_cache.finish(StatusCode::OK).await;
    let checked = fs::read(&file).unwrap();
    assert_eq!(
        response_json(pi_tool("same-root-cache", WATCH_ID), StatusCode::OK).await,
        new_receipt
    );
    let registered_root = host.state.data.workspace_root_path(WORKSPACE).unwrap();
    host.register_workspace(WORKSPACE, workspace.clone())
        .unwrap();
    assert_eq!(
        host.state.data.workspace_root_path(WORKSPACE).unwrap(),
        registered_root
    );
    let stale_receipt =
        response_json(pi_tool("same-root-cache", WATCH_ID), StatusCode::CONFLICT).await;
    assert_eq!(
        stale_receipt["error"]["code"],
        "idempotency_authority_changed"
    );
    assert_eq!(fs::read(&file).unwrap(), checked);

    let changed_session =
        DelayedCapability::begin(&host.state, pi_tool("changed-session", WATCH_ID)).await;
    let bound = host
        .state
        .runtimes
        .bind_session_id(&target, "new-watch-fixture-session")
        .unwrap();
    assert_ne!(bound.session_id, target.session_id);
    assert_eq!(
        changed_session.finish(StatusCode::CONFLICT).await["error"]["code"],
        "runtime_scope_changed"
    );
    assert_eq!(fs::read(&file).unwrap(), checked);

    let desktop_check = DelayedCapability::begin(&host.state, capability()).await;
    let desktop_result = desktop_check.finish(StatusCode::OK).await;
    assert_eq!(desktop_result["result"]["hash"], saved["result"]["hash"]);
    assert_eq!(desktop_result["result"]["changed"], false);

    let check_http = || {
        desktop(
            "/v2/watch/check",
            json!({
                "sceneId":SCENE, "workspaceId":WORKSPACE, "id":WATCH_ID
            }),
        )
    };
    let checked = fs::read(&file).unwrap();
    for request in [capability(), check_http()] {
        let previous_workspace = DelayedCapability::begin(&host.state, request).await;
        host.close_workspace(WORKSPACE).unwrap();
        host.register_workspace(WORKSPACE, workspace.clone())
            .unwrap();
        assert_eq!(
            host.state.data.workspace_root_path(WORKSPACE).unwrap(),
            registered_root
        );
        let stale = previous_workspace.finish(StatusCode::CONFLICT).await;
        assert_eq!(stale["error"]["code"], "watch_scope_changed");
        assert_eq!(fs::read(&file).unwrap(), checked);
    }
    let reopened_capability = DelayedCapability::begin(&host.state, capability()).await;
    let current_capability = reopened_capability.finish(StatusCode::OK).await;
    assert_eq!(
        current_capability["result"]["hash"],
        saved["result"]["hash"]
    );
    let reopened_direct = DelayedCapability::begin(&host.state, check_http()).await;
    let current_direct = reopened_direct.finish(StatusCode::OK).await;
    assert_eq!(current_direct["hash"], saved["result"]["hash"]);
    let final_bytes = fs::read(&file).unwrap();
    let final_history: Value = serde_json::from_slice(&final_bytes).unwrap();
    assert_eq!(
        final_history["items"][0]["lastCheckedAt"],
        current_direct["checkedAt"]
    );

    host.close_workspace(WORKSPACE).unwrap();
    response_json(permission("network.fetch", false), StatusCode::OK).await;
    let closed_http = response_json(check_http(), StatusCode::FORBIDDEN).await;
    assert_eq!(closed_http["error"]["code"], "permission_denied");
    let closed_capability = response_json(capability(), StatusCode::NOT_FOUND).await;
    assert_eq!(closed_capability["error"]["code"], "capability_unavailable");
    assert_eq!(fs::read(&file).unwrap(), final_bytes);

    host.stop_and_wait().await.unwrap();
    temp.close().unwrap();
}
