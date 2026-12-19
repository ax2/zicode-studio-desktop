use super::*;
use crate::notes_sync_settings::schedule::{change, status, Change, Mode};

#[test]
fn grants_require_scope_confirmation_and_completed_revision_and_survive_reopen() {
    let root = Scratch::new();
    let secrets = MemorySecrets::default();
    let make = |conn, expected| {
        request(
            conn,
            expected,
            Some("synthetic-password"),
            Some(&SyncKey::generate().1),
        )
    };
    let connection = connection();
    let revision = save(
        &root.0,
        None,
        "workspace",
        true,
        &secrets,
        make(connection.clone(), None),
    )
    .unwrap()
    .revision
    .unwrap();
    let update = |mode, generation, confirmed, eligible| {
        change(
            &root.0,
            None,
            "workspace",
            "scene",
            Change {
                revision: revision.clone(),
                expected_generation: generation,
                mode,
                interval_minutes: 30,
                confirmed,
            },
            eligible,
        )
    };
    assert!(status(&root.0, None, "workspace", "scene")
        .unwrap()
        .is_none());
    let reads = secrets.reads.get();
    assert!(update(Mode::Enabled, None, false, true).is_err());
    assert!(update(Mode::Enabled, None, true, false).is_err());
    let first = update(Mode::Enabled, None, true, true).unwrap();
    assert_eq!(
        status(&root.0, None, "workspace", "scene")
            .unwrap()
            .unwrap()
            .generation,
        first.generation
    );
    assert!(status(&root.0, Some("isolated"), "workspace", "scene")
        .unwrap()
        .is_none());
    assert!(status(&root.0, None, "other", "scene").unwrap().is_none());
    assert!(status(&root.0, None, "workspace", "other")
        .unwrap()
        .is_none());
    let gate = |scene: &str, generation: &str| {
        crate::notes_sync_settings::lock_current_config(
            &root.0,
            None,
            "workspace",
            &revision,
            Some((scene, generation)),
        )
    };
    assert!(gate("scene", &first.generation).is_ok());
    assert!(gate("other", &first.generation).is_err());
    let paused = update(Mode::Paused, Some(first.generation.clone()), false, false).unwrap();
    assert!(gate("scene", &first.generation).is_err());
    assert!(gate("scene", &paused.generation).is_err());
    assert!(crate::notes_sync_settings::resolver::resolve(
        &root.0,
        None,
        "workspace",
        true,
        &revision,
        &secrets,
        Some(("scene", &first.generation))
    )
    .is_err());
    assert!(update(Mode::Enabled, Some(first.generation), true, true).is_err());
    let disabled = update(Mode::Off, Some(paused.generation), false, false).unwrap();
    assert!(gate("scene", &disabled.generation).is_err());
    assert_eq!(disabled.mode, Mode::Off);
    assert_eq!(secrets.reads.get(), reads);
    let second = save(
        &root.0,
        None,
        "workspace",
        true,
        &secrets,
        make(connection, Some(revision.clone())),
    )
    .unwrap()
    .revision
    .unwrap();
    assert!(status(&root.0, None, "workspace", "scene")
        .unwrap()
        .is_none());
    restore(&root.0, None, "workspace", &second, &revision).unwrap();
    assert!(status(&root.0, None, "workspace", "scene")
        .unwrap()
        .is_none());
}

#[test]
fn independent_workspaces_cannot_sync_the_same_saved_cloud_destination_at_once() {
    let root = Scratch::new();
    let secrets = MemorySecrets::default();
    let conn = connection();
    let save_for = |workspace, conn| {
        save(
            &root.0,
            None,
            workspace,
            true,
            &secrets,
            request(conn, None, Some("synthetic"), Some(&SyncKey::generate().1)),
        )
        .unwrap()
        .revision
        .unwrap()
    };
    let a = save_for("one", conn.clone());
    let b = save_for("two", conn);
    let c = save_for("three", connection());
    let open = |workspace, revision| {
        crate::notes_sync_settings::resolver::resolve(
            &root.0, None, workspace, true, revision, &secrets, None,
        )
    };
    let first = open("one", &a).unwrap();
    assert!(matches!(open("two", &b), Err("notes_sync_task_busy")));
    assert!(open("three", &c).is_ok());
    drop(first);
    assert!(open("two", &b).is_ok());
}
