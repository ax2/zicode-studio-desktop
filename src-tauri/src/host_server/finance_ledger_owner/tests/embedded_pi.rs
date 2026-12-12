use super::*;
use crate::{host_router::RoutedAction, native_pi_manager::NativeLaunchSpec};

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "run alone with fetched Pi and a process-wide isolated Studio profile"]
async fn finance_ownership_after_embedded_pi_snapshot_without_prompt() {
    let temp = tempfile::tempdir().unwrap();
    crate::desktop_profile::initialize([
        "--isolated-profile".into(),
        temp.path().join("runtime-profile").into_os_string(),
    ])
    .unwrap();
    let fixture = Fixture::new(temp.path().join("profile"));
    let (host, [left, _], _pi) = fixture.host().await;
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    grant(&host, &client, true).await;
    let manager = &host.state.runtimes;
    manager.stop(&left).unwrap();
    let mut temporary = left;
    temporary.session_id = format!("temporary-{}", Uuid::new_v4());
    let home = temp.path().to_string_lossy().into_owned();
    let launch = NativeLaunchSpec {
        binary: PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources/pi")
            .join(if cfg!(windows) { "pi.exe" } else { "pi" }),
        cwd: fixture.first.clone(),
        session_path: None,
        extensions: vec![],
        pi_version: crate::pi_launch::locked_pi_version().into(),
        path_env: std::env::var("PATH").unwrap_or_default(),
        disable_auto_discovery: true,
        environment: [
            ("HOME".into(), home.clone()),
            ("USERPROFILE".into(), home),
            (
                "PI_CODING_AGENT_DIR".into(),
                temp.path().join("agent").to_string_lossy().into_owned(),
            ),
        ]
        .into(),
    };
    manager.spawn(temporary.clone(), launch).unwrap();
    let denied = async |target: &RuntimeTarget| {
        ownership(
            &host,
            &client,
            target,
            json!({"action":"status"}),
            StatusCode::FORBIDDEN,
        )
        .await
    };
    assert_eq!(
        denied(&temporary).await["error"]["code"],
        "finance_owner_scope_denied"
    );
    let snapshot = crate::host_server::dispatch(
        RoutedAction::Runtime {
            client_id: "desktop".into(),
            request_id: "snapshot".into(),
            frame: json!({"type":"runtime_snapshot_request","sessionId":temporary.session_id}),
        },
        &host.state,
    )
    .await
    .unwrap();
    let target: RuntimeTarget = serde_json::from_value(snapshot["target"].clone()).unwrap();
    assert_ne!(target.session_id, temporary.session_id);
    assert_eq!(snapshot["state"]["lifecycle"], "ready");
    assert_eq!(
        status(&host, &client, &target).await["status"],
        "unassigned"
    );
    assert_eq!(
        review(&host, &client, &target, "assign").await["workspace"],
        "workspace-a"
    );
    denied(&temporary).await;
    manager.stop(&target).unwrap();
    denied(&target).await;
    assert_eq!(fs::read_to_string(&fixture.file).unwrap(), LEGACY);
    host.stop_and_wait().await.unwrap();
}
