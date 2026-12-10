mod check;
mod managed_package;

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

#[tokio::test]
#[ignore = "run alone because this real Host uses a process-wide isolated profile"]
async fn approved_watch_history_package_reads_only_its_registered_workspace() {
    const SCENE: &str = "programming";
    const PACKAGE: &str = "com.zicode.watch.studio-package";
    const BUILTIN: &str = "com.zicode.watch";
    const FIRST: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const SECOND: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const MISSING: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const MANIFEST: &[u8] = include_bytes!("../../../../packages/watch-history-view/plugin.json");
    const PAGE: &[u8] = include_bytes!("../../../../packages/watch-history-view/views/main.html");

    let temp = tempfile::Builder::new()
        .prefix("studio-watch-package-")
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
    let first = temp.path().join("first-workspace");
    let second = temp.path().join("second-workspace");
    fs::create_dir(&public).unwrap();
    fs::write(public.join("index.html"), "<p>Watch package fixture</p>").unwrap();

    let history = |root: &std::path::Path, name| {
        let path = root.join(".zicode/watch/watch.json");
        let items = json!([{
            "id":"legacy-same-id", "name":name, "url":"https://watch-history.invalid/",
            "lastHash":"legacy-hash", "lastCheckedAt":"2026-12-07T00:00:00Z",
            "changeCount":4, "createdAt":"2026-12-06T00:00:00Z"
        }]);
        let original = serde_json::to_vec(&json!({ "items": items })).unwrap();
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(&path, &original).unwrap();
        (path, items, original)
    };
    let (first_file, first_items, first_bytes) = history(&first, "First saved history");
    let (second_file, second_items, second_bytes) = history(&second, "Second saved history");

    let approved = temp.path().join("approved");
    let altered = temp.path().join("altered");
    for source in [&approved, &altered] {
        fs::create_dir_all(source.join("views")).unwrap();
        fs::write(source.join("plugin.json"), MANIFEST).unwrap();
        let mut page = PAGE.to_vec();
        if source == &altered {
            page.extend_from_slice(b"\n<!-- Different harmless View bytes -->\n");
        }
        fs::write(source.join("views/main.html"), page).unwrap();
    }

    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start_with_mode(
        public,
        NativePiManager::new(4),
        auth,
        HashMap::from([(FIRST.into(), first), (SECOND.into(), second)]),
        HostMode::IsolatedDesktop,
    )
    .await
    .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let post = |path: &str, body: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&body)
    };
    let request = |workspace, operation, input: Value| {
        json!({
            "sceneId": SCENE, "workspaceId": workspace, "pluginId": PACKAGE,
            "capabilityId": operation, "input": input
        })
    };
    let call = |workspace, operation, input| {
        post(
            "/v2/plugin-capabilities/invoke",
            request(workspace, operation, input),
        )
    };
    let active = |plugin, enabled| {
        post(
            "/v2/plugins/enablement",
            json!({
                "sceneId": SCENE, "pluginId": plugin, "enabled": enabled
            }),
        )
    };
    let permission = |plugin, name, granted| {
        post(
            "/v2/plugins/permission",
            json!({
                "sceneId": SCENE, "pluginId": plugin, "permission": name, "granted": granted
            }),
        )
    };
    let uninstall = || post("/v2/plugins/uninstall", json!({ "pluginId": PACKAGE }));
    let legacy = |workspace| {
        client
            .get(format!("{}/v2/watch", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .query(&[("sceneId", SCENE), ("workspaceId", workspace)])
    };
    let source = || {
        client
            .get(format!("{}/v2/plugin-views/source", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .query(&[
                ("sceneId", SCENE),
                ("pluginId", PACKAGE),
                ("viewId", "watch.history"),
            ])
    };
    let install = |source: &std::path::Path| {
        let preview = host.preview_developer_plugin(source).unwrap();
        assert_eq!(preview.plugin_id, PACKAGE);
        assert_eq!(preview.permissions, ["storage.plugin"]);
        assert_eq!(preview.capability_count, 1);
        host.install_previewed_developer_plugin(source, &preview.content_sha256)
            .unwrap();
        preview.content_sha256
    };
    let approve = || async {
        let descriptors = response_json(
            client
                .get(format!("{}/v2/plugins", host.origin()))
                .header("x-zicode-desktop-token", host.desktop_token())
                .query(&[("sceneId", SCENE), ("summary", "true")]),
            StatusCode::OK,
        )
        .await;
        let descriptor = descriptors["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == PACKAGE)
            .unwrap();
        response_json(
            post(
                "/v2/plugins/activate-reviewed",
                json!({
                    "sceneId": SCENE, "pluginId": PACKAGE,
                    "review": descriptor["activationReview"], "grants": ["storage.plugin"]
                }),
            ),
            StatusCode::OK,
        )
        .await;
    };

    let altered_digest = install(&altered);
    approve().await;
    let rejected = response_json(
        call(FIRST, "watch.list", json!({})),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_eq!(rejected["error"]["code"], "plugin_not_trusted");
    let altered_view = response_json(source(), StatusCode::FORBIDDEN).await;
    assert_eq!(altered_view["error"]["code"], "plugin_not_trusted");
    response_json(uninstall(), StatusCode::OK).await;

    assert_ne!(install(&approved), altered_digest);
    response_json(source(), StatusCode::FORBIDDEN).await;
    response_json(call(FIRST, "watch.list", json!({})), StatusCode::NOT_FOUND).await;
    approve().await;
    let no_legacy_grant = response_json(source(), StatusCode::FORBIDDEN).await;
    assert_eq!(no_legacy_grant["error"]["code"], "capability_unavailable");
    response_json(call(FIRST, "watch.list", json!({})), StatusCode::NOT_FOUND).await;
    response_json(active(BUILTIN, true), StatusCode::OK).await;

    let view = response_json(source(), StatusCode::OK).await;
    assert_eq!(view["view"]["pluginId"], PACKAGE);
    assert_eq!(view["view"]["viewId"], "watch.history");
    assert_eq!(view["view"]["html"].as_str().unwrap().as_bytes(), PAGE);

    let without_desktop = client
        .post(format!("{}/v2/plugin-capabilities/invoke", host.origin()))
        .json(&request(FIRST, "watch.list", json!({})));
    let denied = response_json(without_desktop, StatusCode::FORBIDDEN).await;
    assert_eq!(denied["error"]["code"], "desktop_only");
    let expected = |items| json!({ "result": { "items":items, "networkAllowed":false } });
    assert_eq!(
        response_json(call(FIRST, "watch.list", json!({})), StatusCode::OK).await,
        expected(&first_items)
    );
    assert_eq!(
        response_json(call(SECOND, "watch.list", json!({})), StatusCode::OK).await,
        expected(&second_items)
    );
    response_json(
        call(FIRST, "watch.list", json!({ "workspaceId": SECOND })),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let unknown = response_json(
        call(MISSING, "watch.list", json!({})),
        StatusCode::INTERNAL_SERVER_ERROR,
    )
    .await;
    assert_eq!(unknown["error"]["code"], "workspace_not_found");
    for capability in ["watch.add", "watch.update", "watch.check", "watch.remove"] {
        response_json(call(FIRST, capability, json!({})), StatusCode::NOT_FOUND).await;
    }

    response_json(permission(BUILTIN, "network.fetch", false), StatusCode::OK).await;
    response_json(source(), StatusCode::OK).await;
    assert_eq!(
        response_json(call(FIRST, "watch.list", json!({})), StatusCode::OK).await,
        expected(&first_items)
    );
    response_json(permission(BUILTIN, "storage.plugin", false), StatusCode::OK).await;
    let legacy_revoked = response_json(source(), StatusCode::FORBIDDEN).await;
    assert_eq!(legacy_revoked["error"]["code"], "capability_unavailable");
    response_json(legacy(FIRST), StatusCode::FORBIDDEN).await;
    response_json(call(FIRST, "watch.list", json!({})), StatusCode::NOT_FOUND).await;
    response_json(permission(BUILTIN, "storage.plugin", true), StatusCode::OK).await;
    response_json(active(BUILTIN, true), StatusCode::OK).await;

    response_json(active(PACKAGE, false), StatusCode::OK).await;
    response_json(source(), StatusCode::FORBIDDEN).await;
    response_json(legacy(FIRST), StatusCode::OK).await;
    response_json(active(PACKAGE, true), StatusCode::OK).await;
    response_json(source(), StatusCode::OK).await;

    response_json(permission(PACKAGE, "storage.plugin", false), StatusCode::OK).await;
    response_json(source(), StatusCode::FORBIDDEN).await;
    response_json(legacy(SECOND), StatusCode::OK).await;
    response_json(call(FIRST, "watch.list", json!({})), StatusCode::NOT_FOUND).await;
    response_json(uninstall(), StatusCode::OK).await;
    response_json(source(), StatusCode::FORBIDDEN).await;
    for (workspace, items) in [(FIRST, first_items), (SECOND, second_items)] {
        assert_eq!(
            response_json(legacy(workspace), StatusCode::OK).await,
            json!({ "items": items, "networkAllowed": false })
        );
    }
    assert_eq!(fs::read(first_file).unwrap(), first_bytes);
    assert_eq!(fs::read(second_file).unwrap(), second_bytes);
    host.stop_and_wait().await.unwrap();
    temp.close().unwrap();
}
