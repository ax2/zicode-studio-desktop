use super::*;
use crate::host_server::{HostMode, HostServer};
use crate::{
    metadata_store::MetadataStore, native_pi_manager::NativePiManager,
    pi_rpc_bridge::InMemoryPiProcess, remote_auth::RemoteAuth,
};
use std::{fs, sync::Mutex};

mod embedded_pi;

const LEGACY: &str = r#"{"version":1,"accounts":{"sample":{"id":"sample","name":"Synthetic private label","baseCurrency":"CNY","initialCash":10000,"fills":[{"id":"fixture-fill","symbol":"TEST","side":"buy","quantity":1,"price":100}],"orders":[{"id":"fixture-order","status":"pending","symbol":"TEST"}]}}}"#;

struct Fixture {
    base: PathBuf,
    file: PathBuf,
    first: PathBuf,
    second: PathBuf,
}

impl Fixture {
    fn new(base: PathBuf) -> Self {
        let file = crate::runtime_isolation::scene_agent_dir(
            &base.join("finance-test-profile"),
            "finance",
        )
        .join("finance/paper-accounts.json");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, LEGACY).unwrap();
        let first = base.join("workspace-a");
        let second = base.join("workspace-b");
        for directory in [base.join("public"), first.clone(), second.clone()] {
            fs::create_dir_all(directory).unwrap();
        }
        fs::write(
            base.join("public/index.html"),
            "<p>Finance ownership fixture</p>",
        )
        .unwrap();
        Self {
            base,
            first,
            second,
            file,
        }
    }

    async fn host(&self) -> (HostServer, [RuntimeTarget; 2], [InMemoryPiProcess; 2]) {
        let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(
            MetadataStore::open(&self.base.join("metadata/picot.sqlite3")).unwrap(),
        )))));
        let host = HostServer::start_with_mode(
            self.base.join("public"),
            NativePiManager::new(4),
            auth,
            HashMap::from([
                ("left".into(), self.first.clone()),
                ("right".into(), self.second.clone()),
            ]),
            HostMode::IsolatedDesktop,
        )
        .await
        .unwrap();
        let [left, right] = ["left", "right"].map(|workspace| {
            RuntimeTarget::new(
                workspace,
                Uuid::new_v4().to_string(),
                Uuid::new_v4().to_string(),
            )
            .with_scene("finance")
        });
        let pi_left = host
            .state
            .runtimes
            .register_in_memory(left.clone())
            .unwrap();
        let pi_right = host
            .state
            .runtimes
            .register_in_memory(right.clone())
            .unwrap();
        (host, [left, right], [pi_left, pi_right])
    }
}

async fn send(request: reqwest::RequestBuilder, expected: StatusCode) -> Value {
    let response = request.send().await.unwrap();
    let status = response.status();
    let payload: Value = response.json().await.unwrap();
    assert_eq!(status, expected, "{payload}");
    let rendered = payload.to_string();
    for sensitive in [
        "Synthetic private label",
        "fixture-fill",
        "fixture-order",
        "profile_key",
        "workspace_key",
        "digest",
    ] {
        assert!(!rendered.contains(sensitive));
    }
    payload
}

async fn ownership(
    host: &HostServer,
    client: &reqwest::Client,
    target: &RuntimeTarget,
    command: Value,
    expected: StatusCode,
) -> Value {
    send(
        client
            .post(format!("{}{PATH}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&json!({"target": target, "command": command})),
        expected,
    )
    .await
}

async fn grant(host: &HostServer, client: &reqwest::Client, allowed: bool) {
    send(client.post(format!("{}/v2/plugins/permission", host.origin()))
        .header("x-zicode-desktop-token", host.desktop_token())
        .json(&json!({"pluginId": FINANCE, "sceneId": "finance", "permission": "pi.runtime.read", "granted": allowed})),
        StatusCode::OK).await;
}

async fn review(
    host: &HostServer,
    client: &reqwest::Client,
    target: &RuntimeTarget,
    kind: &str,
) -> Value {
    ownership(
        host,
        client,
        target,
        json!({"action":"prepare","kind":kind}),
        StatusCode::OK,
    )
    .await
}

async fn confirm(
    host: &HostServer,
    client: &reqwest::Client,
    target: &RuntimeTarget,
    code: &Value,
    expected: StatusCode,
) -> Value {
    ownership(
        host,
        client,
        target,
        json!({"action":"confirm","id":code["reviewId"],"confirmed":true}),
        expected,
    )
    .await
}

async fn status(host: &HostServer, client: &reqwest::Client, target: &RuntimeTarget) -> Value {
    ownership(
        host,
        client,
        target,
        json!({"action":"status"}),
        StatusCode::OK,
    )
    .await
}

#[tokio::test]
#[ignore = "run alone because the complete host uses a process-wide isolated Studio profile"]
async fn finance_ownership_http_keeps_legacy_bytes_and_checks_profile_workspaces_session_and_consent(
) {
    let temp = tempfile::tempdir().unwrap();
    crate::desktop_profile::initialize([
        "--isolated-profile".into(),
        temp.path().join("runtime-profile").into_os_string(),
    ])
    .unwrap();
    let first = Fixture::new(temp.path().join("profile-a"));
    let second = Fixture::new(temp.path().join("profile-b"));
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let (host, [left, right], _pi) = first.host().await;
    let request = client
        .post(format!("{}{PATH}", host.origin()))
        .json(&json!({"target": left, "command":{"action":"status"}}));
    assert_eq!(
        request.send().await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    grant(&host, &client, false).await;
    assert_eq!(
        ownership(
            &host,
            &client,
            &left,
            json!({"action":"status"}),
            StatusCode::FORBIDDEN
        )
        .await["error"]["code"],
        "finance_owner_permission_required"
    );
    grant(&host, &client, true).await;
    assert_eq!(status(&host, &client, &left).await["status"], "unassigned");
    assert_eq!(status(&host, &client, &right).await["status"], "unassigned");

    let mut wrong_scene = left.clone();
    wrong_scene.scene_id = "programming".into();
    assert_eq!(
        ownership(
            &host,
            &client,
            &wrong_scene,
            json!({"action":"status"}),
            StatusCode::FORBIDDEN
        )
        .await["error"]["code"],
        "finance_owner_scope_denied"
    );

    let cancelled = review(&host, &client, &left, "assign").await;
    assert_eq!(cancelled["workspace"], "workspace-a");
    confirm(&host, &client, &right, &cancelled, StatusCode::CONFLICT).await;
    ownership(
        &host,
        &client,
        &left,
        json!({"action":"confirm","id":cancelled["reviewId"],"confirmed":false}),
        StatusCode::BAD_REQUEST,
    )
    .await;
    ownership(
        &host,
        &client,
        &left,
        json!({"action":"cancel","id":cancelled["reviewId"]}),
        StatusCode::OK,
    )
    .await;
    confirm(&host, &client, &left, &cancelled, StatusCode::CONFLICT).await;
    assert_eq!(status(&host, &client, &left).await["status"], "unassigned");

    let revoked = review(&host, &client, &left, "assign").await;
    grant(&host, &client, false).await;
    confirm(&host, &client, &left, &revoked, StatusCode::FORBIDDEN).await;
    grant(&host, &client, true).await;
    confirm(&host, &client, &left, &revoked, StatusCode::CONFLICT).await;
    assert_eq!(status(&host, &client, &left).await["status"], "unassigned");

    let first_review = review(&host, &client, &left, "assign").await;
    let concurrent = review(&host, &client, &right, "assign").await;
    let mut wrong_session = left.clone();
    wrong_session.session_id = right.session_id.clone();
    confirm(
        &host,
        &client,
        &wrong_session,
        &first_review,
        StatusCode::FORBIDDEN,
    )
    .await;
    assert_eq!(
        confirm(&host, &client, &left, &first_review, StatusCode::OK).await["assigned"],
        true
    );
    confirm(&host, &client, &right, &concurrent, StatusCode::CONFLICT).await;
    confirm(&host, &client, &left, &first_review, StatusCode::CONFLICT).await;
    assert_eq!(
        status(&host, &client, &right).await["status"],
        "otherWorkspace"
    );
    ownership(
        &host,
        &client,
        &right,
        json!({"action":"prepare","kind":"revoke"}),
        StatusCode::CONFLICT,
    )
    .await;
    let restart = review(&host, &client, &left, "revoke").await;
    host.stop_and_wait().await.unwrap();
    drop(_pi);

    let (host, [left, right], _pi) = first.host().await;
    assert_eq!(status(&host, &client, &left).await["status"], "assigned");
    assert_eq!(
        status(&host, &client, &right).await["status"],
        "otherWorkspace"
    );
    confirm(&host, &client, &left, &restart, StatusCode::CONFLICT).await;
    let (isolated, [isolated_left, _], _other_pi) = second.host().await;
    grant(&isolated, &client, true).await;
    assert_eq!(
        status(&isolated, &client, &isolated_left).await["status"],
        "unassigned"
    );
    confirm(
        &isolated,
        &client,
        &isolated_left,
        &restart,
        StatusCode::CONFLICT,
    )
    .await;
    assert_eq!(fs::read_to_string(&second.file).unwrap(), LEGACY);

    let stale = review(&host, &client, &left, "assign").await;
    fs::write(&first.file, format!("{LEGACY}\n")).unwrap(); // External writer fixture.
    assert_eq!(
        status(&host, &client, &left).await["status"],
        "reviewRequired"
    );
    confirm(&host, &client, &left, &stale, StatusCode::CONFLICT).await;
    fs::write(&first.file, LEGACY).unwrap();

    let revoke = review(&host, &client, &left, "revoke").await;
    assert_eq!(
        confirm(&host, &client, &left, &revoke, StatusCode::OK).await["assigned"],
        false
    );
    confirm(&host, &client, &left, &revoke, StatusCode::CONFLICT).await;
    assert_eq!(status(&host, &client, &left).await["status"], "unassigned");
    let new_owner = review(&host, &client, &right, "assign").await;
    assert_eq!(
        confirm(&host, &client, &right, &new_owner, StatusCode::OK).await["assigned"],
        true
    );
    assert_eq!(
        status(&host, &client, &left).await["status"],
        "otherWorkspace"
    );
    assert_eq!(status(&host, &client, &right).await["status"], "assigned");
    assert_eq!(fs::read_to_string(&first.file).unwrap(), LEGACY);
    isolated.stop_and_wait().await.unwrap();
    host.stop_and_wait().await.unwrap();
}

#[tokio::test]
#[ignore = "run alone against a process-wide isolated Windows profile"]
async fn finance_view_receipts_follow_confirmed_ownership_runtime_and_package_revisions() {
    let temp = tempfile::tempdir().unwrap();
    crate::desktop_profile::initialize([
        "--isolated-profile".into(),
        temp.path().join("runtime-profile").into_os_string(),
    ])
    .unwrap();
    let fixture = Fixture::new(temp.path().join("first-profile"));
    let other_fixture = Fixture::new(temp.path().join("second-profile"));
    fs::write(
        &other_fixture.file,
        LEGACY.replace("sample", "other-sample"),
    )
    .unwrap();
    let client = reqwest::Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .build()
        .unwrap();
    let (host, [left, right], _pi) = fixture.host().await;
    let request = |target: &RuntimeTarget, command: Value| {
        client
            .post(format!("{}{}", host.origin(), session_view::PATH))
            .json(&json!({"target":target,"command":command}))
    };
    let view = |target: &RuntimeTarget, command: Value, status| {
        send(
            request(target, command).header("x-zicode-desktop-token", host.desktop_token()),
            status,
        )
    };
    let plugin_request = |path, body: Value| {
        client
            .post(format!("{}{path}", host.origin()))
            .header("x-zicode-desktop-token", host.desktop_token())
            .json(&body)
    };
    let package_id = session_view::PACKAGE_ID;
    let enable = |enabled| {
        plugin_request(
            "/v2/plugins/enablement",
            json!({"pluginId":package_id,"sceneId":"finance","enabled":enabled}),
        )
    };
    assert_eq!(
        request(&left, json!({"action":"prepare"}))
            .send()
            .await
            .unwrap()
            .status(),
        StatusCode::FORBIDDEN
    );
    grant(&host, &client, true).await;
    let owner_review = review(&host, &client, &left, "assign").await;
    confirm(&host, &client, &left, &owner_review, StatusCode::OK).await;
    view(&left, json!({"action":"prepare"}), StatusCode::FORBIDDEN).await;

    let package = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../packages/finance-ledger-view");
    let preview = host.preview_developer_plugin(&package).unwrap();
    assert_eq!(preview.plugin_id, package_id);
    host.install_previewed_developer_plugin(&package, &preview.content_sha256)
        .unwrap();
    let catalog: Value = client
        .get(format!("{}/v2/plugins", host.origin()))
        .query(&[("sceneId", "finance"), ("summary", "true")])
        .header("x-zicode-desktop-token", host.desktop_token())
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let package_item = catalog["plugins"]
        .as_array()
        .unwrap()
        .iter()
        .find(|plugin| plugin["id"] == package_id)
        .unwrap();
    send(plugin_request("/v2/plugins/activate-reviewed",json!({
        "sceneId":"finance","pluginId":package_id,"review":package_item["activationReview"],"grants":["storage.plugin"],
    })),StatusCode::OK).await;

    let prepare = || view(&left, json!({"action":"prepare"}), StatusCode::OK);
    let pending = prepare().await;
    let id = &pending["id"];
    assert_eq!(pending["workspace"], "workspace-a");
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::CONFLICT,
    )
    .await;
    view(
        &left,
        json!({"action":"confirm","id":id,"confirmed":false}),
        StatusCode::BAD_REQUEST,
    )
    .await;
    view(
        &right,
        json!({"action":"confirm","id":id,"confirmed":true}),
        StatusCode::CONFLICT,
    )
    .await;
    let another_session = RuntimeTarget::new(
        "left",
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    )
    .with_scene("finance");
    let _other_pi = host
        .state
        .runtimes
        .register_in_memory(another_session.clone())
        .unwrap();
    view(
        &another_session,
        json!({"action":"confirm","id":id,"confirmed":true}),
        StatusCode::CONFLICT,
    )
    .await;
    view(
        &left,
        json!({"action":"confirm","id":id,"confirmed":true}),
        StatusCode::OK,
    )
    .await;
    view(&left, json!({"action":"check","id":id}), StatusCode::OK).await;
    assert_eq!(
        view(&left, json!({"action":"observe","id":id}), StatusCode::OK).await,
        json!({"active":true})
    );
    view(
        &another_session,
        json!({"action":"check","id":id}),
        StatusCode::CONFLICT,
    )
    .await;

    let (other_host, [other_left, _], _other_pi) = other_fixture.host().await;
    grant(&other_host, &client, true).await;
    send(
        client
            .post(format!("{}{}", other_host.origin(), session_view::PATH))
            .header("x-zicode-desktop-token", other_host.desktop_token())
            .json(&json!({"target":other_left,"command":{"action":"check","id":id}})),
        StatusCode::CONFLICT,
    )
    .await;
    fs::write(&fixture.file, LEGACY.replace("10000", "12000")).unwrap();
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::CONFLICT,
    )
    .await;
    fs::write(&fixture.file, LEGACY).unwrap();

    view(&left, json!({"action":"revoke","id":id}), StatusCode::OK).await;
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::CONFLICT,
    )
    .await;
    let pending = prepare().await;
    let id = &pending["id"];
    view(
        &left,
        json!({"action":"confirm","id":id,"confirmed":true}),
        StatusCode::OK,
    )
    .await;
    send(enable(false), StatusCode::OK).await;
    view(
        &left,
        json!({"action":"observe","id":id}),
        StatusCode::FORBIDDEN,
    )
    .await;
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::FORBIDDEN,
    )
    .await;
    send(enable(true), StatusCode::OK).await;
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::CONFLICT,
    )
    .await;

    let pending = prepare().await;
    let id = &pending["id"];
    view(
        &left,
        json!({"action":"confirm","id":id,"confirmed":true}),
        StatusCode::OK,
    )
    .await;
    let reset = review(&host, &client, &left, "revoke").await;
    confirm(&host, &client, &left, &reset, StatusCode::OK).await;
    let reassign = review(&host, &client, &left, "assign").await;
    confirm(&host, &client, &left, &reassign, StatusCode::OK).await;
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::CONFLICT,
    )
    .await;

    let pending = prepare().await;
    let id = &pending["id"];
    view(
        &left,
        json!({"action":"confirm","id":id,"confirmed":true}),
        StatusCode::OK,
    )
    .await;
    send(
        plugin_request("/v2/plugins/uninstall", json!({"pluginId":package_id})),
        StatusCode::OK,
    )
    .await;
    view(
        &left,
        json!({"action":"check","id":id}),
        StatusCode::FORBIDDEN,
    )
    .await;
    assert_eq!(fs::read_to_string(&fixture.file).unwrap(), LEGACY);
    assert_eq!(
        fs::read_to_string(&other_fixture.file).unwrap(),
        LEGACY.replace("sample", "other-sample")
    );
}
