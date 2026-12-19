use super::*;
use crate::notes_sync_settings::{
    schedule::{change, Change, Mode},
    ScheduledFixture,
};

const PROFILE: &str = "periodic-fixture";
const SCENE: &str = "programming";

#[tokio::test]
#[ignore = "explicit Windows acceptance with temporary scoped credentials and loopback WebDAV"]
async fn periodic_windows_host_resumes_and_transfers_after_restart() {
    verify_restart(false).await;
}

#[tokio::test]
#[ignore = "15 real minutes, temporary Windows credentials and loopback WebDAV"]
async fn periodic_windows_host_waits_a_full_natural_interval() {
    verify_restart(true).await;
}

#[tokio::test]
#[ignore = "explicit Windows acceptance with temporary scoped credentials and loopback WebDAV"]
async fn periodic_windows_host_recovers_then_obeys_rate_limit() {
    let mut server = Server::start().await;
    let (root, host, workspace) = fixture().await;
    let config = ScheduledFixture::new(&root, &workspace, &server);
    create_notebook(&host, &workspace).await;
    let manual = Request::Start {
        workspace_id: workspace.clone(),
        scene_id: SCENE.into(),
        confirmed: true,
        revision: config.revision.clone(),
    };
    assert!(invoke(&host, &root, manual, PROFILE).await.unwrap().running);
    assert_eq!(completed(&host, &workspace).await.state, "synced");
    let grant = change(
        &root,
        Some(PROFILE),
        &workspace,
        SCENE,
        Change {
            revision: config.revision.clone(),
            expected_generation: None,
            mode: Mode::Enabled,
            interval_minutes: 15,
            confirmed: true,
        },
        host.can_enable_notes_schedule(&workspace, SCENE, &config.revision)
            .unwrap(),
    )
    .unwrap();
    let tick = || {
        invoke(
            &host,
            &root,
            Request::Tick {
                workspace_id: workspace.clone(),
                scene_id: SCENE.into(),
            },
            PROFILE,
        )
    };
    assert!(!tick().await.unwrap().running);
    // Unlike a gateway timeout, refusal reaches no HTTP handler. The next
    // attempt must wait for its deadline even if connectivity returns at once.
    let before = server.request_count();
    let index = server.index().expect("initial sync uploaded the notebook");
    server.disconnect().await;
    host.state
        .notes_sync_timers
        .expire_for_test(&grant.generation);
    assert!(tick().await.unwrap().running);
    assert_eq!(completed(&host, &workspace).await.state, "network");
    let server = server.reconnect().await;
    assert!(!tick().await.unwrap().running);
    assert_eq!(server.request_count(), before);
    assert_eq!(server.index().unwrap(), index);

    for (code, state) in [
        (None, "synced"),
        (Some(504), "network"),
        (None, "synced"),
        (Some(429), "rateLimited"),
    ] {
        server.set_status(code);
        host.state
            .notes_sync_timers
            .expire_for_test(&grant.generation);
        let before = server.request_count();
        assert!(tick().await.unwrap().running);
        let result = completed(&host, &workspace).await;
        assert_eq!(result.state, state);
        assert!(server.request_count() > before);
        server.set_status(None);
        if code == Some(429) {
            // Even a due timer cannot bypass server backoff.
            assert!(result.retry_at_unix_seconds.is_some());
            host.state
                .notes_sync_timers
                .expire_for_test(&grant.generation);
        }
        let count = server.request_count();
        let next = tick().await.unwrap();
        assert!(!next.running);
        assert_eq!(next.state, state);
        assert_eq!(next.retry_at_unix_seconds, result.retry_at_unix_seconds);
        assert_eq!(server.request_count(), count);
    }
    drop(config);
    dispose(root, host).await;
}

async fn verify_restart(real_time: bool) {
    let server = Server::start().await;
    let (root, host, workspace) = fixture().await;
    let config = ScheduledFixture::new(&root, &workspace, &server);
    let manual = || Request::Start {
        workspace_id: workspace.clone(),
        scene_id: SCENE.into(),
        confirmed: true,
        revision: config.revision.clone(),
    };
    let tick = || Request::Tick {
        workspace_id: workspace.clone(),
        scene_id: SCENE.into(),
    };
    let policy = |host: &HostServer, mode, expected_generation| {
        change(
            &root,
            Some(PROFILE),
            &workspace,
            SCENE,
            Change {
                revision: config.revision.clone(),
                expected_generation,
                mode,
                interval_minutes: 15,
                confirmed: mode == Mode::Enabled,
            },
            host.can_enable_notes_schedule(&workspace, SCENE, &config.revision)
                .unwrap(),
        )
    };

    assert!(policy(&host, Mode::Enabled, None).is_err());
    assert!(!invoke(&host, &root, tick(), PROFILE).await.unwrap().running);
    assert_eq!(server.request_count(), 0);
    assert!(
        invoke(&host, &root, manual(), PROFILE)
            .await
            .unwrap()
            .running
    );
    assert_eq!(completed(&host, &workspace).await.state, "synced");
    let grant = policy(&host, Mode::Enabled, None).unwrap();
    host.stop_and_wait().await.unwrap();

    let host = open_host(&root, &workspace).await;
    let before = server.request_count();
    let start = std::time::Instant::now();
    assert!(!invoke(&host, &root, tick(), PROFILE).await.unwrap().running);
    assert_eq!(server.request_count(), before);
    create_notebook(&host, &workspace).await;
    if real_time {
        // Use the desktop pulse cadence and the actual monotonic clock. After a
        // suspended machine wakes, skip missed pulses rather than replaying them.
        let registered = std::time::Instant::now();
        let interval = Duration::from_secs(15 * 60);
        loop {
            tokio::time::sleep(Duration::from_secs(30)).await;
            if start.elapsed() >= interval {
                tokio::time::sleep(interval.saturating_sub(registered.elapsed())).await;
                break;
            }
            assert!(!invoke(&host, &root, tick(), PROFILE).await.unwrap().running);
            assert_eq!(server.request_count(), before);
        }
    } else {
        host.state
            .notes_sync_timers
            .expire_for_test(&grant.generation);
    }
    assert!(
        !invoke(&host, &root, tick(), "other-profile")
            .await
            .unwrap()
            .running
    );
    assert_eq!(server.request_count(), before);
    let observed = Arc::new(tokio::sync::Notify::new());
    server.hold_index_read(observed.clone());
    let receipt = invoke(&host, &root, tick(), PROFILE).await.unwrap();
    assert!(receipt.running);
    tokio::time::timeout(Duration::from_secs(5), observed.notified())
        .await
        .unwrap();
    assert_eq!(
        invoke(&host, &root, tick(), PROFILE).await.unwrap().run_id,
        receipt.run_id
    );
    assert_eq!(
        invoke(&host, &root, manual(), PROFILE)
            .await
            .err()
            .as_deref(),
        Some("notes_sync_task_busy")
    );
    server.release_index_read();
    assert_eq!(completed(&host, &workspace).await.state, "synced");
    assert!(server.index().unwrap().starts_with(b"ZNS1"));
    assert!(!server.object_put_paths().is_empty());
    let count = server.request_count();
    let paused = policy(&host, Mode::Paused, Some(grant.generation.clone())).unwrap();
    if !real_time {
        host.state
            .notes_sync_timers
            .expire_for_test(&grant.generation);
    }
    assert!(!invoke(&host, &root, tick(), PROFILE).await.unwrap().running);
    policy(&host, Mode::Off, Some(paused.generation)).unwrap();
    assert!(!invoke(&host, &root, tick(), PROFILE).await.unwrap().running);
    assert_eq!(server.request_count(), count);
    drop(config);
    dispose(root, host).await;
}

async fn create_notebook(host: &HostServer, workspace: &str) {
    reqwest::Client::builder()
        .no_proxy()
        .build()
        .unwrap()
        .post(format!("{}/v2/notes/notebooks", host.origin()))
        .json(&json!({"workspaceId":workspace,"sceneId":SCENE,"title":"After restart"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
}

async fn invoke(
    host: &HostServer,
    root: &std::path::Path,
    request: Request,
    profile: &str,
) -> Result<Status, String> {
    host.notes_sync_task(request, root.to_owned(), Some(profile.into()), true, |_| {})
        .await
}
