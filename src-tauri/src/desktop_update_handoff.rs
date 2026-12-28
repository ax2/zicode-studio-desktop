//! Hand a checked NSIS installer to an independent Windows process before Studio exits.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    io::{BufRead, BufReader},
    path::Path,
    process::{Child, Stdio},
    sync::mpsc,
    time::Duration,
};

mod instances;
#[cfg(test)]
mod tests;

const OCCUPIED: &str = "Close other Studio instances before installing the update";
const NOT_READY: &str = "Windows update helper did not become ready";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Handoff<'a> {
    development: bool,
    pid: u32,
    executable: &'a Path,
    installer: &'a Path,
    expected_sha256: &'a str,
    publisher_certificate_sha256: Option<&'static str>,
    version: &'a str,
    updates_dir: &'a Path,
    arguments: Vec<String>,
    relaunch: bool,
}

pub(crate) fn restart_arguments(tools_only: bool) -> Result<Vec<String>, String> {
    let mut arguments = Vec::new();
    if crate::desktop_profile::requires_explicit_argument() {
        let root = crate::desktop_profile::root().ok_or("Missing active isolated profile")?;
        arguments.extend(["--isolated-profile".to_owned(), root.display().to_string()]);
        if let Some(name) = crate::desktop_profile::test_profile_name() {
            arguments.extend(["--test-profile".to_owned(), name.to_owned()]);
        }
    }
    if tools_only {
        arguments.push("--tools-only".to_owned());
    }
    Ok(arguments)
}

pub(crate) fn start(
    installer: &Path,
    expected_sha256: &str,
    expected_version: &str,
    updates_dir: &Path,
    relaunch: bool,
) -> Result<(), String> {
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    if instances::same_install_running(&executable) {
        return Err(OCCUPIED.into());
    }
    let arguments = restart_arguments(std::env::args_os().any(|arg| arg == "--tools-only"))?;
    let data = Handoff {
        development: cfg!(feature = "studio-development"),
        pid: std::process::id(),
        executable: &executable,
        installer,
        expected_sha256,
        // Only the build can opt in. Download metadata and runtime settings never supply this pin.
        publisher_certificate_sha256: option_env!("ZICODE_WINDOWS_UPDATE_PUBLISHER_SHA256"),
        version: expected_version,
        updates_dir,
        arguments,
        relaunch,
    };
    let json = serde_json::to_vec(&data).map_err(|e| e.to_string())?;
    let script = include_str!("desktop_update_handoff.ps1");
    let encoded: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    let system = std::env::var_os("SystemRoot").ok_or("Missing Windows system root")?;
    let child = crate::process_command::new_command(
        Path::new(&system).join("System32/WindowsPowerShell/v1.0/powershell.exe"),
    )
    .args([
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        "-EncodedCommand",
    ])
    .arg(STANDARD.encode(encoded))
    .env("ZICODE_UPDATE_HANDOFF", STANDARD.encode(json))
    .current_dir(updates_dir)
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::null())
    .spawn()
    .map_err(|e| format!("Could not start the Windows update helper: {e}"))?;
    wait_for_ready(child, &executable, Duration::from_secs(45))
}

fn wait_for_ready(mut child: Child, executable: &Path, timeout: Duration) -> Result<(), String> {
    let stdout = child
        .stdout
        .take()
        .ok_or("Missing update helper handshake")?;
    let (send, receive) = mpsc::channel();
    std::thread::spawn(move || {
        let mut first = String::new();
        let _ = BufReader::new(stdout).read_line(&mut first);
        let _ = send.send(first.trim().to_owned());
    });
    match receive.recv_timeout(timeout) {
        Ok(line) if line == "ready" => Ok(()),
        status => {
            let _ = child.kill();
            let _ = child.wait();
            // The helper conservatively blocks any matching name. A peer may also have
            // arrived while PowerShell was starting. Only diagnose a confirmed live peer.
            let message = status.unwrap_or_default();
            if !message.is_empty() && message != OCCUPIED {
                return Err(message);
            }
            if instances::same_install_running(executable) {
                return Err(OCCUPIED.into());
            }
            Err(NOT_READY.into())
        }
    }
}
