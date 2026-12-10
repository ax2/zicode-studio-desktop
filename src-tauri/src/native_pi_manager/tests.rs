use super::{NativeLaunchSpec, NativePiManager};
use crate::runtime_coordinator::RuntimeTarget;
use serde_json::json;
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[tokio::test]
async fn tool_sessions_own_plugins_without_pi_transport_or_automatic_upgrade() {
    let manager = NativePiManager::new(8);
    let target = RuntimeTarget::new("workspace-tools", "tools-a", "instance-tools");
    manager.register_tool_session(target.clone()).unwrap();
    {
        let runtimes = manager.inner.runtimes.lock().unwrap();
        let runtime = runtimes.get(&target.instance_id).unwrap();
        assert!(runtime.bridge.is_none());
        assert!(runtime.process.is_none());
        assert!(runtime.launch.is_none());
    }
    assert!(manager.is_instance_live(&target.instance_id).unwrap());
    assert_eq!(manager.broker_target(&target), Some(target.clone()));
    assert_eq!(manager.broker_call_target(&target), Some(target.clone()));
    assert_eq!(
        manager.snapshot(&target).unwrap().state,
        crate::runtime_coordinator::RuntimeState::Ready
    );
    for command in [
        json!({"type":"get_state"}),
        json!({"type":"prompt","message":"never"}),
    ] {
        let error = manager
            .request(&target, command, Some("same-key"), Duration::from_secs(1))
            .await
            .unwrap_err();
        assert!(error.starts_with("TOOL_SESSION_AI_UNAVAILABLE:"));
    }
    assert!(manager
        .respond_extension_ui(&target, json!({"type":"extension_ui_response"}))
        .await
        .unwrap_err()
        .starts_with("TOOL_SESSION_AI_UNAVAILABLE:"));
    assert!(manager.bind_session_id(&target, "ai-session").is_err());
    assert!(manager.inner.last_respawn.lock().unwrap().is_empty());
    assert!(manager.inner.pending_ui.lock().unwrap().is_empty());
    assert!(manager.register_tool_session(target.clone()).is_err());
    let forged = RuntimeTarget::new("wrong-workspace", "tools-a", "instance-tools");
    assert!(manager.broker_target(&forged).is_none());
    assert!(manager
        .request(
            &forged,
            json!({"type":"get_state"}),
            None,
            Duration::from_secs(1)
        )
        .await
        .unwrap_err()
        .contains("IdentityMismatch"));

    // A separate AI session keeps its own transport and lifetime.
    let ai = RuntimeTarget::new("workspace-ai", "ai-a", "instance-ai");
    let _fake = manager.register_in_memory(ai.clone()).unwrap();
    manager.stop(&target).unwrap();
    assert!(!manager.is_instance_live(&target.instance_id).unwrap());
    assert!(manager.broker_target(&target).is_none());
    assert!(manager.broker_call_target(&target).is_none());
    assert!(manager.snapshot(&target).is_err());
    assert!(manager.is_instance_live(&ai.instance_id).unwrap());
    manager.stop_all();
    assert!(manager.statuses().unwrap().is_empty());
}

#[test]
fn launch_spec_has_no_tcp_port_and_resumes_only_at_process_start() {
    let spec = NativeLaunchSpec {
        binary: PathBuf::from("/embedded/pi"),
        cwd: PathBuf::from("/workspace"),
        session_path: Some(PathBuf::from("/sessions/a.jsonl")),
        extensions: vec![PathBuf::from("/extensions/picot-bridge.mjs")],
        pi_version: env!("PI_STUDIO_PI_VERSION_BUNDLED").into(),
        path_env: "/usr/bin".into(),
        environment: BTreeMap::from([("PI_CODING_AGENT_DIR".into(), "/isolated/agent".into())]),
        disable_auto_discovery: false,
    };
    let launch = spec.command_description();
    assert_eq!(launch.program, PathBuf::from("/embedded/pi"));
    assert!(launch.args.windows(2).any(|pair| pair == ["--mode", "rpc"]));
    assert!(launch
        .args
        .windows(2)
        .any(|pair| pair == ["--session", "/sessions/a.jsonl"]));
    assert!(!launch.environment.contains_key("PI_STUDIO_PORT"));
    assert_eq!(launch.environment["PI_CODING_AGENT_DIR"], "/isolated/agent");
    assert!(!launch
        .args
        .iter()
        .any(|argument| argument.parse::<u16>().is_ok()));
}

#[tokio::test]
async fn reaps_abandoned_temporary_runtimes_after_grace() {
    let manager = NativePiManager::in_memory(8);
    let temp = RuntimeTarget::new("ws-1", "temporary-abc", "inst-temp");
    manager.register_in_memory(temp.clone()).unwrap();
    let real = RuntimeTarget::new("ws-1", "real-session", "inst-real");
    manager.register_in_memory(real.clone()).unwrap();

    // A brand-new temporary runtime stays alive (within the grace period).
    assert_eq!(
        manager.reap_stale_temporary_runtimes(Duration::from_secs(15 * 60)),
        0
    );

    // After the grace period, the abandoned temporary runtime is reaped
    // while the permanent session runtime is untouched.
    manager.backdate_runtime("inst-temp", Instant::now() - Duration::from_secs(60 * 60));
    assert_eq!(
        manager.reap_stale_temporary_runtimes(Duration::from_secs(15 * 60)),
        1
    );
    assert!(manager
        .target_for_session("ws-1", "temporary-abc")
        .is_none());
    assert!(manager.target_for_session("ws-1", "real-session").is_some());
}

#[tokio::test]
async fn routes_native_requests_by_opaque_target_and_rejects_session_replacement() {
    let manager = NativePiManager::in_memory(8);
    let target = RuntimeTarget::new("workspace-a", "session-a", "instance-a");
    let mut events = manager.subscribe();
    let mut fake = manager.register_in_memory(target.clone()).unwrap();

    fake.write_frame(json!({ "type": "agent_start" }))
        .await
        .unwrap();
    let event = events.recv().await.unwrap();
    assert_eq!(event.target, target);
    assert_eq!(event.sequence, 1);
    assert_eq!(event.event["type"], "agent_start");

    let request = tokio::spawn({
        let manager = manager.clone();
        let target = target.clone();
        async move {
            manager
                .request(
                    &target,
                    json!({ "type": "get_state" }),
                    None,
                    Duration::from_secs(1),
                )
                .await
        }
    });
    let outbound = fake.read_request().await.unwrap();
    let id = outbound["id"].as_str().unwrap();
    fake.write_frame(json!({
        "id": id,
        "type": "response",
        "command": "get_state",
        "success": true
    }))
    .await
    .unwrap();
    assert!(request.await.unwrap().unwrap()["success"]
        .as_bool()
        .unwrap());

    let first_prompt = tokio::spawn({
        let manager = manager.clone();
        let target = target.clone();
        async move {
            manager
                .request(
                    &target,
                    json!({ "type": "prompt", "message": "once" }),
                    Some("prompt-intent"),
                    Duration::from_secs(1),
                )
                .await
        }
    });
    let outbound = fake.read_request().await.unwrap();
    let id = outbound["id"].as_str().unwrap();
    fake.write_frame(json!({
        "id": id,
        "type": "response",
        "command": "prompt",
        "success": true
    }))
    .await
    .unwrap();
    let accepted = first_prompt.await.unwrap().unwrap();
    let duplicate = manager
        .request(
            &target,
            json!({ "type": "prompt", "message": "once" }),
            Some("prompt-intent"),
            Duration::from_secs(1),
        )
        .await
        .unwrap();
    assert_eq!(duplicate, accepted);
    assert!(fake.try_read_request().is_none());

    assert!(manager
        .request(
            &target,
            json!({ "type": "switch_session", "sessionPath": "/other.jsonl" }),
            Some("intent-1"),
            Duration::from_secs(1),
        )
        .await
        .is_err());
}

#[tokio::test]
async fn binds_a_temporary_session_once_and_routes_future_events_to_the_formal_target() {
    let manager = NativePiManager::in_memory(8);
    let temporary = RuntimeTarget::new("workspace-a", "temporary-a", "instance-a");
    let mut events = manager.subscribe();
    let mut fake = manager.register_in_memory(temporary.clone()).unwrap();
    assert_eq!(
        manager.broker_call_target(&temporary),
        Some(temporary.clone())
    );

    let formal = manager.bind_session_id(&temporary, "session-a").unwrap();
    assert_eq!(manager.broker_target(&temporary), Some(formal.clone()));
    assert_eq!(manager.broker_target(&formal), Some(formal.clone()));
    assert_eq!(manager.broker_call_target(&formal), Some(temporary.clone()));
    let mut forged = temporary.clone();
    forged.session_id = "temporary-foreign".into();
    assert_eq!(manager.broker_target(&forged), None);
    assert_eq!(manager.broker_call_target(&forged), None);
    forged = temporary.clone();
    forged.workspace_id = "foreign".into();
    assert_eq!(manager.broker_target(&forged), None);
    let binding = events.recv().await.unwrap();
    assert_eq!(binding.target, temporary);
    assert_eq!(binding.event["type"], "session_bound");
    assert_eq!(binding.event["sessionId"], "session-a");
    assert_eq!(formal.instance_id, "instance-a");

    fake.write_frame(json!({ "type": "agent_start" }))
        .await
        .unwrap();
    let event = events.recv().await.unwrap();
    assert_eq!(event.target, formal);
    assert_eq!(manager.target_for_session_id("session-a"), Some(formal));
}

#[tokio::test]
async fn respawn_without_launch_spec_reports_a_clear_error() {
    let manager = NativePiManager::in_memory(8);
    let target = RuntimeTarget::new("workspace-a", "session-a", "instance-a");
    manager.register_in_memory(target.clone()).unwrap();

    let error = manager.respawn(&target).unwrap_err();
    assert!(error.contains("no launch spec"), "{error}");
    // The dead runtime is removed even when respawn cannot rebuild it, so a
    // follow-up request fails with a deterministic "not running" error
    // instead of hanging on a broken bridge.
    assert!(manager
        .request(
            &target,
            json!({ "type": "get_state" }),
            None,
            Duration::from_secs(1),
        )
        .await
        .is_err_and(|error| error.contains("not running")));
}
