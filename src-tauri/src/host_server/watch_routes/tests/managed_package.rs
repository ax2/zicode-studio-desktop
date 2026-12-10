use super::*;
use std::sync::mpsc;
use std::time::Duration;

#[tokio::test]
#[ignore = "requires the built Web Watch View and a process-wide isolated Windows profile"]
async fn approved_managed_watch_package_upgrades_checks_and_rolls_back_in_place() {
    const SCENE: &str = "programming";
    const PACKAGE: &str = "com.zicode.watch.studio-package";
    const FIRST: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const SECOND: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let managed = PathBuf::from(
        std::env::var_os("ZICODE_MANAGED_WATCH_PACKAGE")
            .expect("Set exact built package directory"),
    );
    let old = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../packages/watch-history-view");
    let temp = tempfile::Builder::new()
        .prefix("studio-managed-watch-package-")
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
    let first = temp.path().join("first");
    let second = temp.path().join("second");
    for directory in [&public, &first, &second] {
        fs::create_dir(directory).unwrap();
    }
    fs::write(
        public.join("index.html"),
        "<p>Isolated Watch integration</p>",
    )
    .unwrap();
    let legacy = web_watch::add(
        &first,
        "Legacy first",
        "https://8.8.8.8/managed-watch-first",
    )
    .unwrap();
    let other = web_watch::add(
        &second,
        "Legacy second",
        "https://8.8.8.8/managed-watch-second",
    )
    .unwrap();
    let first_path = first.join(".zicode/watch/watch.json");
    let second_path = second.join(".zicode/watch/watch.json");
    let first_original = fs::read(&first_path).unwrap();
    let second_original = fs::read(&second_path).unwrap();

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
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let post = |path: &str, body: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&body)
    };
    let get = |path: &str| {
        client
            .get(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
    };
    let call = |workspace, operation, input: Value| {
        post(
            "/v2/plugin-capabilities/invoke",
            json!({
                "sceneId": SCENE, "workspaceId": workspace, "pluginId": PACKAGE,
                "capabilityId": operation, "input": input
            }),
        )
    };
    let enable = |plugin, enabled| {
        post(
            "/v2/plugins/enablement",
            json!({"sceneId": SCENE, "pluginId": plugin, "enabled": enabled}),
        )
    };
    let permission = |plugin, name, granted| {
        post(
            "/v2/plugins/permission",
            json!({"sceneId": SCENE, "pluginId": plugin, "permission": name, "granted": granted}),
        )
    };
    let source = |view| {
        get("/v2/plugin-views/source").query(&[
            ("sceneId", SCENE),
            ("pluginId", PACKAGE),
            ("viewId", view),
        ])
    };
    let legacy_read =
        |workspace| get("/v2/watch").query(&[("sceneId", SCENE), ("workspaceId", workspace)]);
    let install = |package: &std::path::Path, version, capability_count| {
        let preview = host.preview_developer_plugin(package).unwrap();
        assert_eq!(preview.plugin_id, PACKAGE);
        assert_eq!(preview.version, version);
        assert_eq!(preview.capability_count, capability_count);
        host.install_previewed_developer_plugin(package, &preview.content_sha256)
            .unwrap();
    };
    let approve_storage = || async {
        let descriptors = response_json(
            get("/v2/plugins").query(&[("sceneId", SCENE), ("summary", "true")]),
            StatusCode::OK,
        )
        .await;
        let descriptor = descriptors["plugins"]
            .as_array()
            .unwrap()
            .iter()
            .find(|plugin| plugin["id"] == PACKAGE)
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

    response_json(enable(WATCH_PLUGIN_ID, true), StatusCode::OK).await;
    response_json(
        permission(WATCH_PLUGIN_ID, "network.fetch", true),
        StatusCode::OK,
    )
    .await;
    install(&old, "0.1.0", 1);
    approve_storage().await;
    response_json(source("watch.history"), StatusCode::OK).await;

    let preview = host.preview_developer_plugin(&managed).unwrap();
    assert!(host
        .install_previewed_developer_plugin(&managed, &"0".repeat(64))
        .is_err());
    response_json(source("watch.history"), StatusCode::OK).await;
    install(&managed, "1.0.0", 5);
    assert_eq!(preview.permissions.len(), 2);
    response_json(source("watch.main"), StatusCode::FORBIDDEN).await;
    approve_storage().await;
    let view = response_json(source("watch.main"), StatusCode::OK).await;
    assert_eq!(
        view["view"]["html"].as_str().unwrap().as_bytes(),
        fs::read(managed.join("views/main.html")).unwrap()
    );
    let read_first = || call(FIRST, "watch.list", json!({}));
    let read_second = || call(SECOND, "watch.list", json!({}));
    let check_legacy = || call(FIRST, "watch.check", json!({"id": legacy.id}));
    let history = response_json(read_first(), StatusCode::OK).await;
    assert_eq!(history["result"]["items"], json!([legacy]));
    assert_eq!(history["result"]["networkAllowed"], false);
    response_json(check_legacy(), StatusCode::FORBIDDEN).await;
    assert_eq!(fs::read(&first_path).unwrap(), first_original);

    response_json(permission(PACKAGE, "network.fetch", true), StatusCode::OK).await;
    response_json(
        permission(WATCH_PLUGIN_ID, "network.fetch", false),
        StatusCode::OK,
    )
    .await;
    response_json(check_legacy(), StatusCode::FORBIDDEN).await;
    response_json(
        permission(WATCH_PLUGIN_ID, "network.fetch", true),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        response_json(read_first(), StatusCode::OK).await["result"]["networkAllowed"],
        true
    );
    let added = response_json(
        call(
            FIRST,
            "watch.add",
            json!({"name":"Added first","url":"https://8.8.8.8/managed-watch-added"}),
        ),
        StatusCode::OK,
    )
    .await;
    let id = added["result"]["item"]["id"].as_str().unwrap();
    let updated = response_json(
        call(
            FIRST,
            "watch.update",
            json!({"id":id,"name":"Updated first","url":"https://8.8.8.8/managed-watch-updated"}),
        ),
        StatusCode::OK,
    )
    .await;
    assert_eq!(updated["result"]["item"]["name"], "Updated first");
    let synthetic = |url: &reqwest::Url| {
        assert_eq!(url.as_str(), "https://8.8.8.8/managed-watch-first");
        Ok((
            b"synthetic fetched body".to_vec(),
            Some("Synthetic title".into()),
        ))
    };
    *host.state.watch_fetch.lock().unwrap() = Some(Arc::new(synthetic));
    let checked = response_json(check_legacy(), StatusCode::OK).await;
    assert_eq!(checked["result"]["id"], legacy.id);
    assert_eq!(checked["result"]["title"], "Synthetic title");
    assert_eq!(
        checked["result"]["hash"],
        sha256_hex(b"synthetic fetched body")
    );
    let second = response_json(read_second(), StatusCode::OK).await;
    assert_eq!(second["result"]["items"], json!([other]));
    let before_denied = fs::read(&first_path).unwrap();
    response_json(
        call(
            FIRST,
            "watch.check",
            json!({"id":legacy.id,"url":"https://8.8.8.8/managed-watch-extra"}),
        ),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let missing_here = call(SECOND, "watch.check", json!({"id":legacy.id}));
    assert_eq!(
        response_json(missing_here, StatusCode::INTERNAL_SERVER_ERROR).await["error"]["code"],
        "check_failed"
    );
    assert_eq!(fs::read(&second_path).unwrap(), second_original);

    let (started, watching) = mpsc::channel();
    let (resume, latch) = mpsc::channel();
    let latch = Mutex::new(latch);
    *host.state.watch_fetch.lock().unwrap() = Some(Arc::new(move |url| {
        started.send(()).unwrap();
        latch
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(8))
            .unwrap();
        synthetic(url)
    }));
    let pending = check_legacy();
    let pending = tokio::spawn(async move { response_json(pending, StatusCode::CONFLICT).await });
    tokio::task::spawn_blocking(move || watching.recv_timeout(Duration::from_secs(6)))
        .await
        .unwrap()
        .unwrap();
    response_json(permission(PACKAGE, "network.fetch", false), StatusCode::OK).await;
    assert_eq!(
        response_json(read_first(), StatusCode::OK).await["result"]["networkAllowed"],
        false
    );
    response_json(permission(PACKAGE, "network.fetch", true), StatusCode::OK).await;
    resume.send(()).unwrap();
    assert_eq!(
        pending.await.unwrap()["error"]["code"],
        "capability_changed"
    );
    assert_eq!(fs::read(&first_path).unwrap(), before_denied);

    let removed = response_json(
        call(FIRST, "watch.remove", json!({"id":id})),
        StatusCode::OK,
    )
    .await;
    assert_eq!(removed["result"]["removed"], true);
    let final_bytes = fs::read(&first_path).unwrap();
    let final_items = response_json(read_first(), StatusCode::OK).await["result"]["items"].clone();
    assert_eq!(final_items[0]["lastHash"], checked["result"]["hash"]);
    response_json(enable(PACKAGE, false), StatusCode::OK).await;
    response_json(source("watch.main"), StatusCode::FORBIDDEN).await;
    assert_eq!(
        response_json(legacy_read(FIRST), StatusCode::OK).await["items"],
        final_items
    );
    response_json(
        post("/v2/plugins/uninstall", json!({ "pluginId": PACKAGE })),
        StatusCode::OK,
    )
    .await;
    assert_eq!(
        response_json(legacy_read(FIRST), StatusCode::OK).await["items"],
        final_items
    );
    install(&old, "0.1.0", 1);
    approve_storage().await;
    response_json(source("watch.history"), StatusCode::OK).await;
    assert_eq!(
        response_json(read_first(), StatusCode::OK).await["result"]["items"],
        final_items
    );
    assert_eq!(fs::read(&first_path).unwrap(), final_bytes);
    assert_eq!(fs::read(&second_path).unwrap(), second_original);
    host.stop_and_wait().await.unwrap();
    temp.close().unwrap();
}
