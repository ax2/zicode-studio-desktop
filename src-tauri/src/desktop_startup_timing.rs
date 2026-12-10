//! Opt-in Windows startup spans for the existing Studio diagnostic log.
use std::ffi::OsStr;
use std::sync::OnceLock;
use std::time::Instant;

static STARTED_AT: OnceLock<Instant> = OnceLock::new();

pub(crate) fn begin() {
    if cfg!(windows)
        && std::env::var_os("ZICODE_STUDIO_STARTUP_TIMING").as_deref() == Some(OsStr::new("1"))
    {
        let _ = STARTED_AT.set(Instant::now());
    }
}

pub(crate) fn enabled() -> bool {
    STARTED_AT.get().is_some()
}

pub(crate) fn mark(phase: &'static str) {
    if let Some(start) = STARTED_AT.get() {
        log::info!(
            target: "studio_startup",
            "phase={phase} elapsed_ms={:.3}",
            start.elapsed().as_secs_f64() * 1_000.0
        );
    }
}
