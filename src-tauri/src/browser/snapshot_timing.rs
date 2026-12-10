//! Opt-in timings for the native JPEG overlay preview. No page data is recorded.
use std::{
    ffi::OsStr,
    sync::{Arc, Mutex},
    time::Instant,
};

pub(crate) const TARGET: &str = "zicode::browser::snapshot_timing";

pub(crate) fn trace_level() -> log::LevelFilter {
    level_for_flag(std::env::var_os("ZICODE_BROWSER_SNAPSHOT_TRACE").as_deref())
}

fn level_for_flag(value: Option<&OsStr>) -> log::LevelFilter {
    if value == Some(OsStr::new("1")) {
        log::LevelFilter::Trace
    } else {
        log::LevelFilter::Off
    }
}

#[derive(Clone, Copy, Default)]
struct Stages {
    dispatched: Option<u128>,
    capture_started: Option<u128>,
    capture_callback: Option<u128>,
}

pub(super) struct SnapshotTiming {
    started: Instant,
    stages: Mutex<Stages>,
}

impl SnapshotTiming {
    pub(super) fn start() -> Option<Arc<Self>> {
        log::log_enabled!(target: TARGET, log::Level::Trace).then(|| Arc::new(Self::new()))
    }

    fn new() -> Self {
        Self {
            started: Instant::now(),
            stages: Mutex::default(),
        }
    }

    pub(super) fn dispatched(&self) {
        self.mark(|stages| &mut stages.dispatched);
    }

    pub(super) fn capture_started(&self) {
        self.mark(|stages| &mut stages.capture_started);
    }

    pub(super) fn capture_callback(&self) {
        self.mark(|stages| &mut stages.capture_callback);
    }

    fn mark(&self, field: impl FnOnce(&mut Stages) -> &mut Option<u128>) {
        let elapsed = self.started.elapsed().as_micros();
        if let Ok(mut stages) = self.stages.lock() {
            *field(&mut stages) = Some(elapsed);
        }
    }

    pub(super) fn before_encoding(&self) -> SnapshotMeasurements {
        let stages = self.stages.lock().map(|stages| *stages).unwrap_or_default();
        SnapshotMeasurements {
            started: self.started,
            stages,
            payload_received: self.started.elapsed().as_micros(),
        }
    }
}

pub(super) struct SnapshotMeasurements {
    started: Instant,
    stages: Stages,
    payload_received: u128,
}

impl SnapshotMeasurements {
    pub(super) fn log(self, ok: bool) {
        // Relative to entering the snapshot command. The final field is measured
        // before Rust returns to Tauri, so JavaScript IPC transit is excluded.
        log::trace!(
            target: TARGET,
            "ok={ok} ui_dispatch_us={:?} capture_start_us={:?} capture_callback_us={:?} payload_received_us={} return_us={}",
            self.stages.dispatched,
            self.stages.capture_started,
            self.stages.capture_callback,
            self.payload_received,
            self.started.elapsed().as_micros(),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_explicit_trace_opt_in() {
        assert_eq!(level_for_flag(None), log::LevelFilter::Off);
        assert_eq!(level_for_flag(Some(OsStr::new("0"))), log::LevelFilter::Off);
        assert_eq!(
            level_for_flag(Some(OsStr::new("1"))),
            log::LevelFilter::Trace
        );
    }

    #[test]
    fn measurements_only_include_stages_reached_before_encoding() {
        let timing = SnapshotTiming::new();
        timing.dispatched();
        timing.capture_started();
        let partial = timing.before_encoding();
        timing.capture_callback();
        let complete = timing.before_encoding();

        let dispatch = partial.stages.dispatched.unwrap();
        let start = partial.stages.capture_started.unwrap();
        assert!(dispatch <= start);
        assert!(start <= partial.payload_received);
        assert_eq!(partial.stages.capture_callback, None);
        let callback = complete.stages.capture_callback.unwrap();
        assert!(partial.payload_received <= callback);
        assert!(callback <= complete.payload_received);
    }
}
