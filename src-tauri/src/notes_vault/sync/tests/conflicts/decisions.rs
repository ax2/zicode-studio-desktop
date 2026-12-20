use super::*;

#[tokio::test]
async fn incomplete_unknown_and_stale_choices_never_apply_or_publish() {
    let mut pair = Pair::new().await;
    edit(&pair.local, &pair.book, &pair.note, "local", "local body");
    edit(
        &pair.remote,
        &pair.book,
        &pair.note,
        "remote",
        "remote body",
    );
    let pending = pair.conflict().await;
    let original = pair.local.vault.capture_sync().unwrap().records;
    let local_storage = storage(&mut pair.local);
    let requests = pair.server.request_count();
    for choices in [
        BTreeMap::new(),
        BTreeMap::from([("note/not-authorized".into(), Choice::Both)]),
    ] {
        assert!(matches!(
            pair.local_repo.apply_saved_choices(
                &local_storage,
                &pair.local.workspace_id,
                &pending,
                &choices,
                CopyLocale::En
            ),
            Err(SyncError::InvalidData)
        ));
    }
    pair.local.restart();
    assert_eq!(pair.local.vault.capture_sync().unwrap().records, original);
    edit(
        &pair.local,
        &pair.book,
        &pair.note,
        "latest local",
        "must survive review",
    );
    let latest = pair.local.vault.capture_sync().unwrap().records;
    let local_storage = storage(&mut pair.local);
    assert!(matches!(
        pair.local_repo
            .conflict_list(&local_storage, &pair.local.workspace_id, &pending, 0),
        Err(SyncError::LocalChanged)
    ));
    assert!(matches!(
        pair.local_repo.apply_saved_choices(
            &local_storage,
            &pair.local.workspace_id,
            &pending,
            &Pair::choices(&pending),
            CopyLocale::En
        ),
        Err(SyncError::LocalChanged)
    ));
    assert_eq!(pair.server.request_count(), requests);
    pair.local.restart();
    assert_eq!(pair.local.vault.capture_sync().unwrap().records, latest);
}

#[tokio::test]
async fn replacement_transfer_identity_and_write_failures_preserve_complete_saved_versions() {
    let mut pair = Pair::new().await;
    edit(&pair.local, &pair.book, &pair.note, "local", "local body");
    edit(
        &pair.remote,
        &pair.book,
        &pair.note,
        "remote",
        "remote body",
    );
    pair.remote
        .vault
        .create_note(
            &pair.book,
            "independent sibling",
            "non-conflicting remote edit",
            vec![],
            None,
            None,
        )
        .unwrap();
    let pending = pair.conflict().await;
    let original = pair.local.vault.capture_sync().unwrap();
    let desired = crate::notes_vault::conflicts::resolve(
        &pending,
        &original.records,
        &Pair::choices(&pending),
        CopyLocale::En,
    )
    .unwrap()
    .records;
    let mut rolled_back = 0;
    let mut committed = 0;
    for step in 1..=128 {
        let mut candidate = Fixture::new();
        transfer(&pair.local.vault, &candidate.vault);
        let before = candidate.vault.capture_sync().unwrap();
        let result = candidate.vault.apply_sync_inner(
            &before.revision,
            &desired,
            transaction::Run {
                fail_at: Some(step),
                ..Default::default()
            },
        );
        assert!(result.is_err(), "failure hook {step} did not execute");
        candidate.restart();
        let after = candidate.vault.capture_sync().unwrap();
        if after.records == before.records {
            rolled_back += 1;
        } else if after.records == desired {
            committed += 1;
            break;
        }
        assert!(
            after.records == before.records || after.records == desired,
            "failed step {step} exposed a partial version"
        );
    }
    assert!(
        rolled_back > 0 && committed > 0,
        "cover rollback and durable-commit recovery"
    );
    let root = pair.local.vault.vaults_dir();
    let transfers = root.join(".sync-transfers");
    let scope = fs::read_dir(&transfers)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .path();
    let local_storage = storage(&mut pair.local);
    fs::rename(
        scope.join("transfer.lock"),
        scope.join("original-transfer.lock"),
    )
    .unwrap();
    fs::write(scope.join("transfer.lock"), b"").unwrap();
    assert!(matches!(
        pair.local_repo.apply_saved_choices(
            &local_storage,
            &pair.local.workspace_id,
            &pending,
            &Pair::choices(&pending),
            CopyLocale::En
        ),
        Err(SyncError::LocalChanged)
    ));
    pair.local.restart();
    assert_eq!(
        pair.local.vault.capture_sync().unwrap().records,
        original.records
    );
}
