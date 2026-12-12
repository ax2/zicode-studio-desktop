//! A new Pi can serve a workspace before the first agent turn.
use super::{NativePiManager, PiRpcBridge, RuntimeState, RuntimeTarget, Value};

impl NativePiManager {
    pub(super) fn observe_state_response(
        &self,
        target: &RuntimeTarget,
        bridge: &PiRpcBridge,
        response: &Value,
    ) -> Result<(), String> {
        if response["type"] != "response"
            || response["command"] != "get_state"
            || response["success"] != true
            || response["data"]["sessionId"].as_str().is_none_or(|id| {
                id.trim().is_empty()
                    || (!target.session_id.starts_with("temporary-") && id != target.session_id)
            })
        {
            return Ok(());
        }

        let mut coordinator = self
            .inner
            .coordinator
            .lock()
            .map_err(|_| "Runtime coordinator lock poisoned".to_string())?;
        if !coordinator
            .snapshot(target)
            .is_ok_and(|state| state.state == RuntimeState::Starting)
        {
            return Ok(());
        }
        // Respawn reuses all target IDs. Only the process that actually answered
        // this request may finish startup. Keep registration stable while updating.
        let runtimes = self
            .inner
            .runtimes
            .lock()
            .map_err(|_| "Native runtime registry lock poisoned".to_string())?;
        if runtimes
            .get(&target.instance_id)
            .and_then(|runtime| runtime.bridge.as_ref())
            .is_some_and(|current| current.same_connection(bridge))
        {
            coordinator
                .set_state(target, RuntimeState::Ready)
                .map_err(|error| format!("Runtime state update rejected: {error:?}"))?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn readiness_requires_a_successful_state_reply_from_the_current_process() {
        let manager = NativePiManager::in_memory(4);
        let target = RuntimeTarget::new("workspace", "session", "instance");
        let _process = manager.register_in_memory(target.clone()).unwrap();
        let old = manager.rpc_bridge(&target).unwrap();
        manager.stop(&target).unwrap();
        let _replacement = manager.register_in_memory(target.clone()).unwrap();
        let current = manager.rpc_bridge(&target).unwrap();
        let set_state = |state| {
            manager
                .inner
                .coordinator
                .lock()
                .unwrap()
                .set_state(&target, state)
                .unwrap()
        };
        let state = || manager.snapshot(&target).unwrap().state;
        let valid = json!({"type":"response", "command":"get_state", "success":true, "data":{"sessionId":"session"}});
        set_state(RuntimeState::Starting);
        manager
            .observe_state_response(&target, &old, &valid)
            .unwrap();
        assert_eq!(state(), RuntimeState::Starting);
        for (key, value) in [
            ("success", json!(false)),
            ("command", json!("get_entries")),
            ("type", json!("event")),
            ("data", json!({"sessionId":""})),
            ("data", json!({"sessionId":"different"})),
        ] {
            let mut invalid = valid.clone();
            invalid[key] = value;
            manager
                .observe_state_response(&target, &current, &invalid)
                .unwrap();
            assert_eq!(state(), RuntimeState::Starting);
        }
        manager
            .observe_state_response(&target, &current, &valid)
            .unwrap();
        assert_eq!(state(), RuntimeState::Ready);
        for existing in [
            RuntimeState::Working,
            RuntimeState::Idle,
            RuntimeState::Suspended,
            RuntimeState::Stopped,
            RuntimeState::Crashed,
        ] {
            set_state(existing);
            manager
                .observe_state_response(&target, &current, &valid)
                .unwrap();
            assert_eq!(state(), existing);
        }
        manager.stop(&target).unwrap();
        manager
            .observe_state_response(&target, &current, &valid)
            .unwrap();
        assert!(manager.snapshot(&target).is_err());
    }
}
