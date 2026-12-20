use super::*;

#[tokio::test]
async fn durable_saved_upload_recovers_lost_index_write_without_resending_objects() {
    let server = Server::start().await;
    let (key, recovery) = SyncKey::generate();
    let initial = server.configured(key).unwrap();
    let cancel = CancellationToken::new();
    let mut author = Fixture::new();
    let book = author.book();
    let note = author.note(&book.id);
    let attachment = author
        .vault
        .store_attachment(
            &book.id,
            &note.summary.id,
            "binary.txt",
            "text/plain",
            b"binary bytes\0\xff",
        )
        .unwrap();
    let local_only = author
        .vault
        .vault_root(&book.id)
        .unwrap()
        .join(".zicode/private-draft.json");
    fs::write(&local_only, b"draft must stay here").unwrap();
    let saved = author.vault.capture_sync().unwrap();
    assert_eq!(saved.records.len(), 3);

    server.fail_index(true);
    assert_eq!(
        sync_fixture(&initial, &mut author, &cancel).await.err(),
        Some(SyncError::Http(500))
    );
    let uploads = server.object_put_paths();
    assert_eq!(uploads.len(), saved.records.len());
    assert!(server.index().is_none());
    let staged = ciphertexts(&author.vault);
    assert_eq!(staged.len(), uploads.len());
    assert!(staged.iter().all(|bytes| bytes.starts_with(b"ZNS1")));
    assert!(staged.iter().all(|bytes| saved
        .records
        .values()
        .all(|plaintext| { !bytes.windows(plaintext.len()).any(|part| part == plaintext) })));
    drop(initial);
    let interrupted = scope_dir(&author.vault).join("pending");
    fs::write(&interrupted, b"partial ciphertext").unwrap();
    author.restart();

    server.fail_index(false);
    let next = server
        .configured(SyncKey::from_recovery(&recovery).unwrap())
        .unwrap();
    let outcome = sync_fixture(&next, &mut author, &cancel).await.unwrap();
    let SyncOutcome::Synced { snapshot, .. } = outcome else {
        panic!("expected recovered sync")
    };
    assert_eq!(snapshot, saved.records);
    assert_eq!(server.object_put_paths(), uploads);
    assert_eq!(ciphertexts(&author.vault), staged);
    assert!(!interrupted.exists());
    assert_eq!(fs::read(&local_only).unwrap(), b"draft must stay here");

    let mut reader = Fixture::new();
    let read = server
        .configured(SyncKey::from_recovery(&recovery).unwrap())
        .unwrap();
    sync_fixture(&read, &mut reader, &cancel).await.unwrap();
    let copied = reader.vault.get_note(&book.id, &note.summary.id).unwrap();
    assert_eq!(copied.content, note.content);
    assert_eq!(copied.summary.version, note.summary.version);
    assert_eq!(
        reader
            .vault
            .read_attachment(&book.id, &note.summary.id, &attachment.id)
            .unwrap()
            .0,
        b"binary bytes\0\xff"
    );
    let reader_root = reader.vault.vault_root(&book.id).unwrap();
    assert!(!reader_root.join(".zicode/private-draft.json").exists());
    assert_eq!(reader.vault.capture_sync().unwrap().records, saved.records);
    assert_eq!(server.object_put_paths(), uploads);
}

#[tokio::test]
async fn persisted_retry_deadline_checks_before_any_webdav_request_and_survives_reopen() {
    let server = Server::start().await;
    let (key, recovery) = SyncKey::generate();
    let first = server.configured(key).unwrap();
    let cancel = CancellationToken::new();
    let mut local = Fixture::new();
    local.note(&local.book().id);
    server.set_rate_limit_date(
        "Sun, 06 Nov 1994 08:49:37 GMT",
        "Sun, 06 Nov 1994 08:51:40 GMT",
    );
    let first_error = sync_fixture(&first, &mut local, &cancel).await.err();
    let path = scope_dir(&local.vault).join("retry-at");
    let stored_deadline = u64::from_le_bytes(fs::read(&path).unwrap().try_into().unwrap());
    assert_eq!(
        first_error,
        Some(SyncError::RateLimited {
            retry_after_seconds: 123,
            retry_at_unix_seconds: Some(stored_deadline),
        })
    );
    let before = server.request_count();
    assert_eq!(before, 1);
    drop(first);
    local.restart();

    server.set_status(None);
    let next = server
        .configured(SyncKey::from_recovery(&recovery).unwrap())
        .unwrap();
    let error = sync_fixture(&next, &mut local, &cancel).await.err();
    assert!(matches!(
        error,
        Some(SyncError::RateLimited {
            retry_after_seconds: 1..=123,
            retry_at_unix_seconds: Some(deadline),
        }) if deadline == stored_deadline
    ));
    assert_eq!(server.request_count(), before);
    fs::write(&path, 0_u64.to_le_bytes()).unwrap();
    sync_fixture(&next, &mut local, &cancel).await.unwrap();
    assert!(server.request_count() > before);
    assert!(!path.exists());
}

#[tokio::test]
async fn throttled_object_downloads_resume_serially_after_reopen() {
    let server = Server::start().await;
    let (key, recovery) = SyncKey::generate();
    let author_repository = server.configured(key).unwrap();
    let cancel = CancellationToken::new();
    let mut author = Fixture::new();
    let book = author.book();
    author.note(&book.id);
    let expected = author.vault.capture_sync().unwrap().records;
    assert!(expected.len() > 1);
    sync_fixture(&author_repository, &mut author, &cancel)
        .await
        .unwrap();
    let remote_index = server.index();
    server.throttle_concurrent_object_reads();

    let mut reader = Fixture::new();
    let first = server
        .configured(SyncKey::from_recovery(&recovery).unwrap())
        .unwrap();
    assert!(matches!(
        sync_fixture(&first, &mut reader, &cancel).await.err(),
        Some(SyncError::RateLimited {
            retry_after_seconds: 123,
            retry_at_unix_seconds: Some(_),
        })
    ));
    assert!(reader.vault.capture_sync().unwrap().records.is_empty());
    drop(first);

    let next = server
        .configured(SyncKey::from_recovery(&recovery).unwrap())
        .unwrap();
    let before = server.request_count();
    assert!(matches!(
        sync_fixture(&next, &mut reader, &cancel).await.err(),
        Some(SyncError::RateLimited {
            retry_after_seconds: 1..=123,
            retry_at_unix_seconds: Some(_),
        })
    ));
    assert_eq!(server.request_count(), before);
    // Expire the fixture's retry deadline without a real-time test delay.
    server.wait_for_throttled_object_reads().await;
    fs::write(
        scope_dir(&reader.vault).join("retry-at"),
        0_u64.to_le_bytes(),
    )
    .unwrap();
    sync_fixture(&next, &mut reader, &cancel)
        .await
        .expect("retry must recover with a single request in flight");
    assert_eq!(reader.vault.capture_sync().unwrap().records, expected);
    assert_eq!(server.index(), remote_index);
}
