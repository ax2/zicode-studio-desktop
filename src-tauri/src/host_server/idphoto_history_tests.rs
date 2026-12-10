use super::*;
use crate::metadata_store::MetadataStore;
use std::fs;
use std::time::{Duration, UNIX_EPOCH};

const SCENE: &str = "programming";
const FIRST: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECOND: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const SHARED: &str = "idphoto-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";
const NEWER: &str = "idphoto-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.png";

async fn response_json(request: reqwest::RequestBuilder, expected: StatusCode) -> Value {
    let response = request.send().await.unwrap();
    let status = response.status();
    let reply: Value = response.json().await.unwrap();
    assert_eq!(status, expected, "{reply}");
    reply
}

fn sheet(root: &Path, file: &str, color: [u8; 4], modified: u64) -> PathBuf {
    let directory = root.join(".zicode/idphoto");
    fs::create_dir_all(&directory).unwrap();
    let path = directory.join(file);
    image::RgbaImage::from_pixel(480, 720, image::Rgba(color))
        .save(&path)
        .unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(fs::FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(modified)))
        .unwrap();
    path
}

fn assert_preview(reply: &Value, color: [u8; 4]) {
    let image = base64::engine::general_purpose::STANDARD
        .decode(reply["png"].as_str().unwrap())
        .unwrap();
    let thumbnail = image::load_from_memory(&image).unwrap().into_rgba8();
    assert_eq!(thumbnail.dimensions(), (240, 360));
    assert_eq!(thumbnail.get_pixel(20, 20).0, color);
}

#[tokio::test]
#[ignore = "requires the built ID Photo History View and a process-wide isolated profile"]
async fn idphoto_history_package_renders_legacy_files_and_falls_back_without_writes() {
    let package = PathBuf::from(
        std::env::var_os("ZICODE_IDPHOTO_HISTORY_PACKAGE")
            .expect("Set the verified built package directory"),
    );
    let temp = tempfile::Builder::new()
        .prefix("studio-idphoto-history-")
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
    fs::create_dir(&public).unwrap();
    fs::write(
        public.join("index.html"),
        "<p>ID Photo isolated fixture</p>",
    )
    .unwrap();
    let first_color = [32, 80, 160, 255];
    let second_color = [130, 53, 30, 255];
    let first_file = sheet(&first, SHARED, first_color, 1_700_000_010);
    let first_newer = sheet(&first, NEWER, [60, 18, 32, 255], 1_700_000_020);
    let second_file = sheet(&second, SHARED, second_color, 1_700_000_010);
    let expected_bytes =
        [&first_file, &first_newer, &second_file].map(|file| fs::read(file).unwrap());

    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(
        MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap(),
    )))));
    let paired_token = {
        let mut auth = auth.lock().unwrap();
        let pairing = auth.create_pairing(1_000);
        let token = auth
            .exchange(&pairing.token, "paired-device", "History fixture", 1_001)
            .unwrap();
        assert!(auth.authorize(&token).is_ok());
        token
    };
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
    let get = |path: &str| {
        client
            .get(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
    };
    let post = |path: &str, body: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&body)
    };
    let package_call = |workspace, capability, input| {
        post(
            "/v2/plugin-capabilities/invoke",
            json!({
                "sceneId": SCENE, "workspaceId": workspace, "pluginId": PACKAGE_ID,
                "capabilityId": capability, "input": input, "captureResult": true,
            }),
        )
    };
    let source = || {
        get("/v2/plugin-views/source").query(&[
            ("sceneId", SCENE),
            ("pluginId", PACKAGE_ID),
            ("viewId", "idphoto.history"),
        ])
    };
    let builtin_history = |workspace| {
        get("/v2/idphoto/history").query(&[("sceneId", SCENE), ("workspaceId", workspace)])
    };
    let permission = |id, granted| {
        post(
            "/v2/plugins/permission",
            json!({
                "sceneId": SCENE, "pluginId": id, "permission":"storage.plugin", "granted":granted,
            }),
        )
    };
    let enable = |id, enabled| {
        post(
            "/v2/plugins/enablement",
            json!({
                "sceneId": SCENE, "pluginId": id, "enabled":enabled,
            }),
        )
    };
    let install = |directory: &Path| {
        let preview = host.preview_developer_plugin(directory).unwrap();
        assert_eq!(preview.plugin_id, PACKAGE_ID);
        assert_eq!(preview.permissions, ["storage.plugin"]);
        assert_eq!(preview.capability_count, 2);
        host.install_previewed_developer_plugin(directory, &preview.content_sha256)
            .unwrap();
    };
    let approve =
        || async {
            let registry = response_json(
                get("/v2/plugins").query(&[("sceneId", SCENE), ("summary", "true")]),
                StatusCode::OK,
            )
            .await;
            let item = registry["plugins"]
                .as_array()
                .unwrap()
                .iter()
                .find(|plugin| plugin["id"] == PACKAGE_ID)
                .unwrap();
            response_json(post("/v2/plugins/activate-reviewed", json!({
            "sceneId": SCENE, "pluginId": PACKAGE_ID, "review": item["activationReview"],
            "grants": ["storage.plugin"],
        })), StatusCode::OK).await;
        };
    let uninstall = || post("/v2/plugins/uninstall", json!({"pluginId": PACKAGE_ID}));
    response_json(enable(LEGACY_ID, true), StatusCode::OK).await;
    let anonymous_history = || {
        client
            .get(format!("{}/v2/idphoto/history", host.origin()))
            .query(&[("sceneId", SCENE), ("workspaceId", FIRST)])
    };
    for request in [
        anonymous_history(),
        anonymous_history().query(&[("fileName", SHARED)]),
        anonymous_history().bearer_auth(&paired_token),
        anonymous_history()
            .query(&[("fileName", SHARED)])
            .header("cookie", format!("zicode_device_token={paired_token}")),
    ] {
        let denied = response_json(request, StatusCode::FORBIDDEN).await;
        assert_eq!(denied["error"]["code"], "desktop_only");
        assert!(denied.get("items").is_none() && denied.get("png").is_none());
    }
    let history = response_json(builtin_history(FIRST), StatusCode::OK).await;
    assert_eq!(history["items"][0]["fileName"], NEWER);
    let preview = response_json(
        builtin_history(FIRST).query(&[("fileName", SHARED)]),
        StatusCode::OK,
    )
    .await;
    assert_preview(&preview, first_color);

    let altered = temp.path().join("altered");
    fs::create_dir_all(altered.join("views")).unwrap();
    fs::copy(package.join("plugin.json"), altered.join("plugin.json")).unwrap();
    fs::write(altered.join("views/main.html"), "<p>Altered content</p>").unwrap();
    install(&altered);
    approve().await;
    response_json(source(), StatusCode::FORBIDDEN).await;
    response_json(
        package_call(FIRST, "idphoto.history.list", json!({})),
        StatusCode::FORBIDDEN,
    )
    .await;
    response_json(uninstall(), StatusCode::OK).await;

    install(&package);
    response_json(source(), StatusCode::FORBIDDEN).await;
    approve().await;
    let view = response_json(source(), StatusCode::OK).await;
    assert_eq!(
        view["view"]["html"].as_str().unwrap().as_bytes(),
        fs::read(package.join("views/main.html")).unwrap()
    );
    let no_desktop = client
        .post(format!("{}/v2/plugin-capabilities/invoke", host.origin()))
        .json(&json!({
            "sceneId": SCENE, "workspaceId": FIRST, "pluginId": PACKAGE_ID,
            "capabilityId": "idphoto.history.list", "input": {},
        }));
    response_json(no_desktop, StatusCode::FORBIDDEN).await;

    // Exercise the same detail and prepare negotiation the normal desktop View uses.
    let revision = view["catalogRevision"].as_str().unwrap();
    let detail = response_json(
        get("/v2/plugin-tool-directory/detail").query(&[
            ("sceneId", SCENE),
            ("pluginId", PACKAGE_ID),
            ("capabilityId", "idphoto.history.list"),
            ("revision", revision),
        ]),
        StatusCode::OK,
    )
    .await;
    assert_eq!(detail["version"], "0.1.0");
    let preparation = response_json(post("/v2/plugin-capabilities/prepare-call", json!({
        "sceneId": SCENE, "workspaceId": FIRST, "pluginId": PACKAGE_ID,
        "capabilityId": "idphoto.history.list", "input": {}, "captureResult": true, "catalogRevision": revision,
    })), StatusCode::CONFLICT).await;
    assert_eq!(
        preparation["error"]["code"],
        "manual_call_runtime_unsupported"
    );
    let package_list = || package_call(FIRST, "idphoto.history.list", json!({}));
    let package_preview = |workspace| {
        package_call(
            workspace,
            "idphoto.history.preview",
            json!({"fileName":SHARED}),
        )
    };
    let response = response_json(package_list(), StatusCode::OK).await;
    assert!(response.get("resultRef").is_none());
    let result = response["result"].clone();
    assert_eq!(result["items"][0]["fileName"], NEWER);
    assert_eq!(result["items"][1]["fileName"], SHARED);
    assert_eq!(result["hasMore"], false);
    let offset = response_json(
        package_call(FIRST, "idphoto.history.list", json!({"offset": 1})),
        StatusCode::OK,
    )
    .await;
    assert_eq!(offset["result"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(offset["result"]["items"][0]["fileName"], SHARED);
    assert_eq!(
        response_json(builtin_history(FIRST), StatusCode::OK).await,
        result
    );
    assert_preview(
        &response_json(package_preview(FIRST), StatusCode::OK).await["result"],
        first_color,
    );
    assert_preview(
        &response_json(package_preview(SECOND), StatusCode::OK).await["result"],
        second_color,
    );
    assert_eq!(
        response_json(
            package_call(SECOND, "idphoto.history.preview", json!({"fileName":NEWER})),
            StatusCode::NOT_FOUND
        )
        .await["error"]["code"],
        "file_not_found",
    );
    response_json(
        package_call(
            FIRST,
            "idphoto.history.preview",
            json!({"fileName":"unrelated.png"}),
        ),
        StatusCode::BAD_REQUEST,
    )
    .await;
    response_json(
        package_call(
            FIRST,
            "idphoto.history.preview",
            json!({"fileName":SHARED,"workspaceId":SECOND}),
        ),
        StatusCode::BAD_REQUEST,
    )
    .await;

    response_json(permission(PACKAGE_ID, false), StatusCode::OK).await;
    response_json(package_preview(FIRST), StatusCode::FORBIDDEN).await;
    assert_eq!(
        response_json(builtin_history(FIRST), StatusCode::OK).await,
        result
    );
    response_json(permission(PACKAGE_ID, true), StatusCode::OK).await;
    response_json(enable(PACKAGE_ID, true), StatusCode::OK).await;
    response_json(permission(LEGACY_ID, false), StatusCode::OK).await;
    response_json(source(), StatusCode::FORBIDDEN).await;
    response_json(package_preview(FIRST), StatusCode::FORBIDDEN).await;
    response_json(builtin_history(FIRST), StatusCode::FORBIDDEN).await;
    response_json(permission(LEGACY_ID, true), StatusCode::OK).await;
    response_json(enable(LEGACY_ID, true), StatusCode::OK).await;
    response_json(enable(PACKAGE_ID, false), StatusCode::OK).await;
    assert_eq!(
        response_json(builtin_history(FIRST), StatusCode::OK).await,
        result
    );
    response_json(uninstall(), StatusCode::OK).await;
    let old_preview = response_json(
        builtin_history(FIRST).query(&[("fileName", SHARED)]),
        StatusCode::OK,
    )
    .await;
    assert_preview(&old_preview, first_color);
    let original = get("/v2/idphoto/file")
        .query(&[("workspaceId", FIRST), ("file", SHARED)])
        .send()
        .await
        .unwrap();
    assert_eq!(original.status(), StatusCode::OK);
    assert_eq!(
        original.bytes().await.unwrap().as_ref(),
        expected_bytes[0].as_slice()
    );
    for (path, expected) in [first_file, first_newer, second_file]
        .into_iter()
        .zip(expected_bytes)
    {
        assert_eq!(fs::read(path).unwrap(), expected);
    }
    host.stop_and_wait().await.unwrap();
    temp.close().unwrap();
}
