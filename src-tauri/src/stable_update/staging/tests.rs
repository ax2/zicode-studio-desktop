use super::*;
use crate::stable_update::write_verified;
use bytes::Bytes;
use futures_util::stream;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::{io::AsyncWriteExt, sync::Notify};

fn release(version: &str, bytes: &[u8]) -> Candidate {
    Candidate {
        version: version.into(),
        url: format!(
            "https://github.com/ax2/zicode-studio-desktop/releases/download/v{version}/setup.exe"
        ),
        size: bytes.len() as u64,
        sha: format!("{:x}", Sha256::digest(bytes)),
    }
}

async fn stage(
    dir: &Path,
    release: &Candidate,
    bytes: &'static [u8],
    transfers: &AtomicUsize,
) -> Result<Package, String> {
    prepare(
        dir,
        release,
        || {},
        async |file| {
            transfers.fetch_add(1, Ordering::SeqCst);
            write_verified(
                file,
                stream::iter([Ok::<_, ()>(Bytes::from_static(bytes))]),
                release,
                |_, _| {},
            )
            .await
        },
    )
    .await
}

#[tokio::test]
async fn reuses_one_verified_file_after_reopen_and_respects_handoff_occupancy() {
    const CHILD_PROFILE: &str = "ZICODE_UPDATE_SYNTHETIC_CACHE_CHILD";
    let bytes = b"synthetic Windows installer";
    let release = release("0.8.28", bytes);
    let transfers = AtomicUsize::new(0);
    if let Some(dir) = std::env::var_os(CHILD_PROFILE) {
        let dir = PathBuf::from(dir);
        let reopened = stage(&dir, &release, bytes, &transfers).await.unwrap();
        assert_eq!(fs::read(&reopened.path).unwrap(), bytes);
        assert_eq!(transfers.load(Ordering::SeqCst), 0);
        assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("desktop-updates");
    let first = stage(&dir, &release, bytes, &transfers).await.unwrap();
    let id = first
        .path
        .file_stem()
        .unwrap()
        .to_str()
        .unwrap()
        .strip_prefix("candidate-")
        .unwrap();
    assert_eq!(
        uuid::Uuid::parse_str(id).unwrap().get_version(),
        Some(uuid::Version::Custom)
    );
    let path = first.path.clone();
    drop(first);
    let test_name = format!(
        "{}::reuses_one_verified_file_after_reopen_and_respects_handoff_occupancy",
        module_path!().split_once("::").unwrap().1
    );
    let child = crate::process_command::new_command(std::env::current_exe().unwrap())
        .args(["--exact", &test_name])
        .env(CHILD_PROFILE, &dir)
        .output()
        .unwrap();
    let child_summary = String::from_utf8_lossy(&child.stdout);
    assert!(
        child.status.success() && child_summary.contains("1 passed"),
        "{child_summary}"
    );

    let reopened = stage(&dir, &release, bytes, &transfers).await.unwrap();
    assert_eq!(reopened.path, path);
    assert_eq!(fs::read(&path).unwrap(), bytes);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 1);
    assert_eq!(transfers.load(Ordering::SeqCst), 1);

    // This is the read and share mode of the real installer assistant.
    let helper = reopened.pin_for_handoff(release.size).unwrap();
    let error = stage(&dir, &release, bytes, &transfers)
        .await
        .err()
        .unwrap();
    assert!(error.contains("in use"), "{error}");
    assert!(reopened.discard().is_err());
    assert_eq!(transfers.load(Ordering::SeqCst), 1);
    drop(helper);
    reopened.discard().unwrap();
    assert!(!path.exists());
    let again = stage(&dir, &release, bytes, &transfers).await.unwrap();
    assert_eq!(again.path, path);
    assert_eq!(transfers.load(Ordering::SeqCst), 2);
}

#[tokio::test]
async fn repairs_partial_and_same_length_bad_bytes_but_uses_new_release_identity() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("desktop-updates");
    fs::create_dir(&dir).unwrap();
    let bytes = b"version 1 full bytes";
    let version = release("0.8.28", bytes);
    let cached = path_for(&dir, &version);
    let legacy = dir.join(format!("candidate-{}.exe", uuid::Uuid::new_v4()));
    fs::write(&legacy, b"unrelated historical file").unwrap();
    fs::write(&cached, &bytes[..7]).unwrap();
    let transfers = AtomicUsize::new(0);
    let repaired = stage(&dir, &version, bytes, &transfers).await.unwrap();
    assert_eq!(fs::read(&repaired.path).unwrap(), bytes);
    drop(repaired);

    let wrong_same_size = vec![0u8; bytes.len()];
    fs::write(&cached, &wrong_same_size).unwrap();
    let repaired = stage(&dir, &version, bytes, &transfers).await.unwrap();
    assert_eq!(fs::read(&repaired.path).unwrap(), bytes);
    drop(repaired);
    assert_eq!(transfers.load(Ordering::SeqCst), 2);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 2);

    let reissue = release("0.8.28", b"version 2 full bytes");
    let fresh = stage(&dir, &reissue, b"version 2 full bytes", &transfers)
        .await
        .unwrap();
    let next = release("0.8.29", bytes);
    let upgraded = stage(&dir, &next, bytes, &transfers).await.unwrap();
    assert_ne!(fresh.path, cached);
    assert_ne!(upgraded.path, cached);
    assert_ne!(upgraded.path, fresh.path);
    assert_eq!(transfers.load(Ordering::SeqCst), 4);
    assert_eq!(fs::read_dir(&dir).unwrap().count(), 4);
    assert_eq!(fs::read(legacy).unwrap(), b"unrelated historical file");
    assert_eq!(fs::read(cached).unwrap(), bytes);
}

#[tokio::test]
async fn failed_and_cancelled_streams_remove_only_the_owned_pending_package() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("desktop-updates");
    let bytes = b"complete bytes";
    let release = release("0.8.28", bytes);
    let path = path_for(&dir, &release);
    let failure = prepare(
        &dir,
        &release,
        || {},
        async |file| {
            write_verified(
                file,
                stream::iter([Ok(Bytes::from_static(b"partial")), Err(())]),
                &release,
                |_, _| {},
            )
            .await
        },
    )
    .await
    .err()
    .unwrap();
    assert_eq!(failure, "Installer download interrupted");
    assert!(!path.exists());

    // Retry immediately, without yielding to give an outstanding write time to finish.
    let retries = AtomicUsize::new(0);
    let retried = stage(&dir, &release, bytes, &retries).await.unwrap();
    assert_eq!(retries.load(Ordering::SeqCst), 1);
    assert_eq!(fs::read(&retried.path).unwrap(), bytes);
    retried.discard().unwrap();
    drop(retried);

    let other = dir.join("other.exe");
    fs::write(&other, b"unchanged").unwrap();
    let written = Notify::new();
    let mut active = Box::pin(prepare(
        &dir,
        &release,
        || {},
        async |mut file| {
            file.write_all(b"partial").await.unwrap();
            file.sync_all().await.unwrap();
            written.notify_one();
            std::future::pending::<Result<(), String>>().await
        },
    ));
    tokio::select! {
        _ = written.notified() => {},
        _ = &mut active => panic!("Download completed before cancellation")
    };
    let transfers = AtomicUsize::new(0);
    assert!(stage(&dir, &release, bytes, &transfers).await.is_err());
    assert_eq!(transfers.load(Ordering::SeqCst), 0);
    drop(active);
    assert!(!path.exists());
    assert_eq!(fs::read(other).unwrap(), b"unchanged");
    assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
}

#[tokio::test]
async fn rejects_hard_links_and_does_not_cancel_a_path_replaced_after_readiness() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("desktop-updates");
    fs::create_dir(&dir).unwrap();
    let bytes = b"synthetic installer";
    let release = release("0.8.28", bytes);
    let path = path_for(&dir, &release);
    let other = temp.path().join("original");
    fs::write(&other, bytes).unwrap();
    fs::hard_link(&other, &path).unwrap();
    let transfers = AtomicUsize::new(0);
    assert!(stage(&dir, &release, bytes, &transfers).await.is_err());
    assert_eq!(transfers.load(Ordering::SeqCst), 0);
    assert_eq!(fs::read(&other).unwrap(), bytes);
    fs::remove_file(&path).unwrap();

    let ready = stage(&dir, &release, bytes, &transfers).await.unwrap();
    let prior = dir.join("previous");
    fs::rename(&path, &prior).unwrap();
    fs::write(&path, bytes).unwrap();
    ready.discard().unwrap();
    assert!(ready.pin_for_handoff(release.size).is_err());
    assert_eq!(fs::read(path).unwrap(), bytes);
    assert_eq!(fs::read(prior).unwrap(), bytes);
}

#[tokio::test]
async fn refuses_a_linked_update_directory_without_creating_a_package_outside() {
    let temp = tempfile::tempdir().unwrap();
    let dir = temp.path().join("desktop-updates");
    let external = temp.path().join("other-folder");
    fs::create_dir(&external).unwrap();
    if let Err(error) = std::os::windows::fs::symlink_dir(&external, &dir) {
        assert!(
            error.raw_os_error() == Some(1314) || error.kind() == io::ErrorKind::PermissionDenied,
            "Unexpected symbolic link creation error: {error}"
        );
        // A Windows junction exercises the same boundary when symbolic links
        // require privileges. The fixed relative arguments belong to this fixture.
        let system = std::env::var_os("SystemRoot").unwrap();
        let system = PathBuf::from(system);
        let output = crate::process_command::new_command(
            system.join("System32/WindowsPowerShell/v1.0/powershell.exe"),
        )
        .args(["-NoProfile", "-NonInteractive", "-Command",
            "$ErrorActionPreference = 'Stop'; New-Item -ItemType Junction -Path $env:STUDIO_JUNCTION_PATH -Target $env:STUDIO_JUNCTION_TARGET | Out-Null"])
        .env("STUDIO_JUNCTION_PATH", crate::process_command::working_directory(&dir))
        .env("STUDIO_JUNCTION_TARGET", crate::process_command::working_directory(&external))
        .output()
        .unwrap();
        assert!(
            output.status.success(),
            "Could not create private test junction: {}, {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
    }
    use std::os::windows::fs::MetadataExt;
    assert_ne!(
        fs::symlink_metadata(&dir).unwrap().file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT,
        0
    );
    let bytes = b"synthetic installer";
    let release = release("0.8.28", bytes);
    let transfers = AtomicUsize::new(0);
    let result = stage(&dir, &release, bytes, &transfers).await;
    fs::remove_dir(&dir).unwrap();
    assert!(result.is_err());
    assert_eq!(transfers.load(Ordering::SeqCst), 0);
    assert_eq!(fs::read_dir(external).unwrap().count(), 0);
}
