use super::Status;
use std::{
    collections::HashMap,
    sync::Mutex,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Default)]
pub(crate) struct Timers(Mutex<HashMap<String, Instant>>);

impl Timers {
    #[cfg(all(test, windows))]
    pub(crate) fn expire_for_test(&self, generation: &str) {
        let mut deadlines = self.0.lock().unwrap();
        *deadlines
            .get_mut(generation)
            .expect("first tick registered a deadline") = Instant::now();
    }

    // The persisted random generation is unique to each consent. On restart or
    // consent change wait a full interval. Never replay missed ticks on wake.
    pub(crate) fn due(&self, generation: &str, minutes: u16, now: Instant) -> Result<bool, String> {
        let mut deadlines = self.0.lock().map_err(|_| "notes_sync_task_unavailable")?;
        if deadlines.len() >= 128 && !deadlines.contains_key(generation) {
            deadlines.retain(|_, deadline| {
                now.saturating_duration_since(*deadline) < Duration::from_secs(3600)
            });
            if deadlines.len() >= 128 {
                return Err("notes_sync_task_busy".into());
            }
        }
        let next = now + Duration::from_secs(u64::from(minutes) * 60);
        let deadline = deadlines.entry(generation.to_owned()).or_insert(next);
        if now < *deadline {
            return Ok(false);
        }
        *deadline = next;
        Ok(true)
    }
}

impl Status {
    pub(crate) fn can_schedule(&self) -> bool {
        if self.running || self.conflict_count != 0 {
            return false;
        }
        match self.state.as_str() {
            "idle" | "synced" | "network" | "busy" | "localChanged" | "remoteChanged"
            | "cancelled" => true,
            "rateLimited" => self.retry_at_unix_seconds.is_some_and(|retry| {
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .is_ok_and(|now| now.as_secs() >= retry)
            }),
            _ => false,
        }
    }
}

#[test]
fn notes_sync_ticks_are_single_use_and_never_catch_up() {
    let timers = Timers::default();
    let start = Instant::now();
    let tick = |key, seconds| {
        timers
            .due(key, 15, start + Duration::from_secs(seconds))
            .unwrap()
    };
    assert!(!tick("a", 0));
    assert!(!tick("a", 899));
    assert!(tick("a", 900));
    assert!(!tick("a", 900));
    assert!(!tick("b", 900));
    assert!(tick("a", 9000));
    assert!(!tick("a", 9001));
    assert!(!Timers::default().due("a", 15, start).unwrap());
}

#[test]
fn notes_sync_tick_respects_review_and_backoff() {
    let mut status = Status {
        state: "network".into(),
        ..Default::default()
    };
    assert!(status.can_schedule());
    status.running = true;
    assert!(!status.can_schedule());
    status.running = false;
    for state in [
        "conflicts",
        "authentication",
        "remoteReset",
        "failed",
        "rateLimited",
    ] {
        status.state = state.into();
        assert!(!status.can_schedule());
    }
    status.retry_at_unix_seconds = Some(u64::MAX);
    assert!(!status.can_schedule());
    status.retry_at_unix_seconds = Some(1);
    assert!(status.can_schedule());
}
