use super::*;
use crate::process_command::new_command;
use std::{fs, path::PathBuf};

fn system32() -> PathBuf {
    PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32")
}

// A private image in an isolated directory. EOF on its stdin lets it exit normally.
fn peer(image: &Path) -> Child {
    fs::copy(system32().join("cmd.exe"), image).unwrap();
    new_command(image)
        .args(["/d", "/q", "/c", "set /p input="])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

fn helper(command: &str) -> Child {
    new_command(system32().join("WindowsPowerShell/v1.0/powershell.exe"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            command,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .unwrap()
}

#[test]
fn same_name_elsewhere_is_not_evidence_of_occupation() {
    let dir = tempfile::tempdir().unwrap();
    let name = format!("peer-{}.exe", uuid::Uuid::new_v4());
    let image = dir.path().join(&name);
    let mut other = peer(&image);
    let unrelated = dir.path().join("other").join(name);
    assert!(!instances::same_install_running(&unrelated));
    let failure = helper(&format!("Write-Output '{OCCUPIED}'"));
    assert_eq!(
        wait_for_ready(failure, &unrelated, Duration::from_secs(15)),
        Err(NOT_READY.into())
    );
    assert!(other.try_wait().unwrap().is_none());
    other.wait().unwrap();
}

#[test]
fn timeout_checks_a_live_peer_without_terminating_it_and_allows_retry() {
    let dir = tempfile::tempdir().unwrap();
    let image = dir.path().join("Studio 测试.exe");
    let mut other = peer(&image);
    assert!(instances::same_install_running(&image));
    let timeout = || {
        wait_for_ready(
            helper("Start-Sleep -Seconds 30"),
            &image,
            Duration::from_millis(250),
        )
    };
    assert_eq!(timeout(), Err(OCCUPIED.into()));
    let checksum = "Downloaded installer checksum changed";
    assert_eq!(
        wait_for_ready(
            helper(&format!("Write-Output '{checksum}'")),
            &image,
            Duration::from_secs(15)
        ),
        Err(checksum.into())
    );
    assert!(other.try_wait().unwrap().is_none());
    other.wait().unwrap();
    assert!(!instances::same_install_running(&image));
    assert_eq!(timeout(), Err(NOT_READY.into()));
    assert!(wait_for_ready(
        helper("Write-Output ready"),
        &image,
        Duration::from_secs(15)
    )
    .is_ok());
}
