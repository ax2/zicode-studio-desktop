use super::*;
use crate::metadata_store::MetadataStore;
use std::fs;

async fn response_json(request: reqwest::RequestBuilder, status: StatusCode) -> Value {
    let response = request.send().await.unwrap();
    let actual = response.status();
    let body: Value = response.json().await.unwrap();
    assert_eq!(actual, status, "{body}");
    body
}

#[tokio::test]
#[ignore = "run alone because the real Host initializes a process-wide isolated profile"]
async fn watch_history_remains_accessible_after_network_revocation() {
    const WORKSPACE: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const OTHER: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const PLUGIN: &str = "com.zicode.watch";
    const SCENE: &str = "programming";

    let temp = tempfile::Builder::new()
        .prefix("studio-watch-http-")
        .tempdir()
        .unwrap();
    let profile = temp.path().join("profile");
    crate::desktop_profile::initialize(["--isolated-profile".into(), profile.clone().into()])
        .unwrap();
    assert_eq!(
        crate::desktop_profile::root().unwrap(),
        profile.canonicalize().unwrap()
    );
    let public = temp.path().join("public");
    let workspace = temp.path().join("workspace");
    let other = temp.path().join("other");
    for path in [&public, &workspace, &other] {
        fs::create_dir(path).unwrap();
    }
    fs::write(public.join("index.html"), "<p>Web Watch HTTP fixture</p>").unwrap();
    let storage = workspace.join(".zicode/watch/watch.json");
    fs::create_dir_all(storage.parent().unwrap()).unwrap();
    // A private literal in the synthetic legacy file proves the normal
    // outbound URL policy is still applied after permission is restored.
    let legacy = json!({"items": [{
        "id": "existing-watch", "name": "Existing watch", "url": "http://127.0.0.1/",
        "lastHash": "saved-hash", "lastCheckedAt": "2026-12-04T00:00:00Z",
        "changeCount": 3, "createdAt": "2026-12-03T00:00:00Z"
    }]});
    let history = |allowed: bool| json!({"items": legacy["items"], "networkAllowed": allowed});
    let original = serde_json::to_vec(&legacy).unwrap();
    fs::write(&storage, &original).unwrap();

    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start_with_mode(
        public,
        NativePiManager::new(4),
        auth,
        HashMap::from([(WORKSPACE.into(), workspace), (OTHER.into(), other)]),
        HostMode::IsolatedDesktop,
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let get = |path: &str| {
        client
            .get(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
    };
    let list =
        |workspace| get("/v2/watch").query(&[("workspaceId", workspace), ("sceneId", SCENE)]);
    let post = |path: &str, payload: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&payload)
    };
    let enable = |enabled| {
        post(
            "/v2/plugins/enablement",
            json!({
                "sceneId": SCENE, "pluginId": PLUGIN, "enabled": enabled
            }),
        )
    };
    let permission = |name: &str, granted| {
        post(
            "/v2/plugins/permission",
            json!({
                "sceneId": SCENE, "pluginId": PLUGIN, "permission": name, "granted": granted
            }),
        )
    };
    let watch_id = json!({"sceneId": SCENE, "workspaceId": WORKSPACE, "id": "existing-watch"});
    let check = || post("/v2/watch/check", watch_id.clone());
    let pi_tools = || {
        host.state
            .plugins
            .lock()
            .unwrap()
            .pi_tools(SCENE)
            .into_iter()
            .filter(|tool| tool.plugin_id == PLUGIN)
            .map(|tool| tool.name)
            .collect::<Vec<_>>()
    };
    let capability = |id: &str, input: Value| {
        post(
            "/v2/plugin-capabilities/invoke",
            json!({
                "sceneId": SCENE, "workspaceId": WORKSPACE, "pluginId": PLUGIN,
                "capabilityId": id, "input": input
            }),
        )
    };

    let disabled = response_json(list(WORKSPACE), StatusCode::FORBIDDEN).await;
    assert_eq!(disabled["error"]["code"], "plugin_not_enabled");
    response_json(enable(true), StatusCode::OK).await;
    assert_eq!(
        response_json(list(WORKSPACE), StatusCode::OK).await,
        history(true)
    );
    assert_eq!(pi_tools(), ["watch_add", "watch_check"]);

    response_json(permission("network.fetch", false), StatusCode::OK).await;
    assert_eq!(
        response_json(list(WORKSPACE), StatusCode::OK).await,
        history(false)
    );
    assert!(pi_tools().is_empty());
    assert_eq!(
        response_json(list(OTHER), StatusCode::OK).await,
        json!({"items": [], "networkAllowed": false})
    );
    let denied = response_json(check(), StatusCode::FORBIDDEN).await;
    assert_eq!(denied["error"]["code"], "permission_denied");
    for (path, payload) in [
        (
            "/v2/watch/add",
            json!({"sceneId": SCENE, "workspaceId": WORKSPACE,
            "name": "Additional watch", "url": "https://8.8.8.8/"}),
        ),
        (
            "/v2/watch/update",
            json!({"sceneId": SCENE, "workspaceId": WORKSPACE,
            "id": "existing-watch", "name": "Changed watch", "url": "https://8.8.8.8/"}),
        ),
    ] {
        let denied = response_json(post(path, payload), StatusCode::FORBIDDEN).await;
        assert_eq!(denied["error"]["code"], "permission_denied");
    }
    for (id, input) in [
        (
            "watch.add",
            json!({"name": "Additional watch", "url": "https://8.8.8.8/"}),
        ),
        ("watch.check", json!({"id": "existing-watch"})),
    ] {
        let denied = response_json(capability(id, input), StatusCode::NOT_FOUND).await;
        assert_eq!(denied["error"]["code"], "capability_unavailable");
    }
    assert_eq!(fs::read(&storage).unwrap(), original);

    response_json(permission("network.fetch", true), StatusCode::OK).await;
    assert_eq!(
        response_json(list(WORKSPACE), StatusCode::OK).await,
        history(true)
    );
    assert_eq!(pi_tools(), ["watch_add", "watch_check"]);
    let blocked = response_json(check(), StatusCode::BAD_REQUEST).await;
    assert_eq!(blocked["error"]["code"], "check_failed");
    assert!(blocked["error"]["message"]
        .as_str()
        .unwrap()
        .contains("private network"));
    assert_eq!(fs::read(&storage).unwrap(), original);

    response_json(permission("storage.plugin", false), StatusCode::OK).await;
    response_json(list(WORKSPACE), StatusCode::FORBIDDEN).await;
    response_json(
        post("/v2/watch/remove", watch_id.clone()),
        StatusCode::FORBIDDEN,
    )
    .await;
    response_json(permission("storage.plugin", true), StatusCode::OK).await;
    response_json(list(WORKSPACE), StatusCode::FORBIDDEN).await;
    assert_eq!(fs::read(&storage).unwrap(), original);

    response_json(permission("network.fetch", false), StatusCode::OK).await;
    response_json(enable(true), StatusCode::OK).await;
    assert_eq!(
        response_json(list(WORKSPACE), StatusCode::OK).await,
        history(false)
    );
    let removed = response_json(post("/v2/watch/remove", watch_id.clone()), StatusCode::OK).await;
    assert_eq!(removed["removed"], true);
    assert_eq!(
        response_json(list(WORKSPACE), StatusCode::OK).await,
        json!({"items": [], "networkAllowed": false})
    );

    fs::write(&storage, b"{").unwrap();
    let failed = response_json(list(WORKSPACE), StatusCode::INTERNAL_SERVER_ERROR).await;
    assert_eq!(failed["error"]["code"], "watch_history_unavailable");
    response_json(post("/v2/watch/remove", watch_id), StatusCode::BAD_REQUEST).await;
    assert_eq!(fs::read(&storage).unwrap(), b"{");
}
