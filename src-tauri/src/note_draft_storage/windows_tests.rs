use super::*;

fn draft(id: &str, scope: &str, revision: &str, content: &str) -> Value {
    json!({
        "id": id, "scope": scope, "revision": revision,
        "updatedAt": "2026-12-04T01:00:00.000Z", "content": content,
        "title": "Local draft", "icon": "", "tags": [],
        "note": {"id": "original", "notebookId": "notebook", "title": "Original", "content": "Saved", "tags": []}
    })
}

fn put(root: &Path, draft: Value) -> Result<Value, String> {
    run(root, Request::Put { draft })
}

fn reopen(root: &Path, scope: &str) -> Value {
    run(
        root,
        Request::List {
            scope: scope.into(),
        },
    )
    .unwrap()
}

fn remove(root: &Path, id: &str, revision: &str) {
    assert_eq!(
        run(
            root,
            Request::Remove {
                id: id.into(),
                revision: revision.into()
            }
        )
        .unwrap(),
        Value::Null
    );
}

#[test]
fn encrypted_drafts_survive_reopening_and_keep_scopes_and_profiles_separate() {
    let root = tempfile::tempdir().unwrap();
    let other_profile = tempfile::tempdir().unwrap();
    let scope = r#"["coding","..\note-recovery-secret-workspace"]"#;
    let persisted = draft(
        "draft-a",
        scope,
        "revision-a",
        "Plaintext marker 笔记草稿内容",
    );
    let other = draft("draft-b", "other", "revision-b", "Another scope");
    assert_eq!(put(root.path(), persisted.clone()).unwrap(), Value::Null);
    put(root.path(), other.clone()).unwrap();
    assert_eq!(
        reopen(root.path(), scope),
        json!({"drafts":[persisted], "unreadable":0})
    );
    assert_eq!(
        reopen(root.path(), "other"),
        json!({"drafts":[other], "unreadable":0})
    );
    assert_eq!(
        reopen(root.path(), &scope.to_uppercase()),
        json!({"drafts":[], "unreadable":0})
    );
    assert_eq!(
        reopen(other_profile.path(), scope),
        json!({"drafts":[], "unreadable":0})
    );
    let db_bytes = std::fs::read(root.path().join(DB_NAME)).unwrap();
    for marker in [
        "Plaintext marker",
        "note-recovery-secret-workspace",
        "draft-a",
        "revision-a",
    ] {
        assert!(!db_bytes
            .windows(marker.len())
            .any(|window| window == marker.as_bytes()));
    }
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
}

#[test]
fn corrupt_payloads_and_payloads_copied_to_another_id_are_retained_and_counted() {
    let root = tempfile::tempdir().unwrap();
    let scope = "owned";
    let clear = draft("good", scope, "good", "Readable draft");
    let corrupt = draft("damaged", scope, "bad", "Damaged draft");
    let copied = draft(
        "copied",
        scope,
        "good",
        "Draft with a transplanted ciphertext",
    );
    for value in [clear.clone(), corrupt.clone(), copied] {
        put(root.path(), value).unwrap();
    }
    let connection = open(root.path()).unwrap();
    let good = key("good").unwrap();
    let damaged = key("damaged").unwrap();
    let copied = key("copied").unwrap();
    let replacement: Vec<u8> = connection
        .query_row(
            "SELECT payload FROM drafts WHERE id = ?1",
            [good.as_slice()],
            |row| row.get(0),
        )
        .unwrap();
    connection
        .execute(
            "UPDATE drafts SET payload = ?1 WHERE id = ?2",
            params![&replacement, copied.as_slice()],
        )
        .unwrap();
    connection
        .execute(
            "UPDATE drafts SET payload = ?1 WHERE id = ?2",
            params![&[0_u8, 1][..], damaged.as_slice()],
        )
        .unwrap();
    assert_eq!(
        reopen(root.path(), scope),
        json!({"drafts":[clear], "unreadable":2})
    );
    assert_eq!(
        run(root.path(), Request::ImportLegacy { draft: corrupt }).unwrap_err(),
        UNREADABLE
    );
    let count: i64 = connection
        .query_row("SELECT count(*) FROM drafts", [], |row| row.get(0))
        .unwrap();
    assert_eq!(count, 3);
    let stayed: Vec<u8> = connection
        .query_row(
            "SELECT payload FROM drafts WHERE id = ?1",
            [damaged.as_slice()],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(stayed, [0, 1]);
}

#[test]
fn stale_revisions_and_a_failed_upsert_leave_the_newer_draft_intact() {
    let root = tempfile::tempdir().unwrap();
    let old = draft("shared-id", "first", "r1", "Older");
    let newer = draft("shared-id", "first", "r2", "Newer");
    put(root.path(), old).unwrap();
    put(root.path(), newer.clone()).unwrap();
    remove(root.path(), "shared-id", "r1");
    assert_eq!(
        put(
            root.path(),
            draft("shared-id", "second", "r3", "Wrong scope")
        )
        .unwrap_err(),
        INVALID
    );
    let connection = open(root.path()).unwrap();
    connection.execute_batch(
        "CREATE TRIGGER reject_upsert BEFORE UPDATE ON drafts BEGIN SELECT RAISE(ABORT, 'test failure'); END;",
    ).unwrap();
    assert_eq!(
        put(
            root.path(),
            draft("shared-id", "first", "r3", "Failed update")
        )
        .unwrap_err(),
        UNAVAILABLE
    );
    assert_eq!(
        reopen(root.path(), "first"),
        json!({"drafts":[newer], "unreadable":0})
    );
    remove(root.path(), "shared-id", "r2");
    assert_eq!(
        reopen(root.path(), "first"),
        json!({"drafts":[], "unreadable":0})
    );
}

#[test]
fn legacy_import_is_atomic_and_never_replaces_an_existing_revision() {
    let root = tempfile::tempdir().unwrap();
    let legacy = draft("legacy", "owned", "legacy-1", "Old copy");
    let newer = draft("legacy", "owned", "local-2", "New local edit");
    let request = || Request::ImportLegacy {
        draft: legacy.clone(),
    };
    assert_eq!(run(root.path(), request()).unwrap(), legacy);
    put(root.path(), newer.clone()).unwrap();
    assert_eq!(run(root.path(), request()).unwrap(), newer);
    remove(root.path(), "legacy", "local-2");

    let barrier = std::sync::Barrier::new(2);
    std::thread::scope(|threads| {
        let import = threads.spawn(|| {
            barrier.wait();
            run(root.path(), request()).unwrap()
        });
        barrier.wait();
        put(root.path(), newer.clone()).unwrap();
        let persisted_during_import = import.join().unwrap();
        assert!(persisted_during_import == legacy || persisted_during_import == newer);
    });
    assert_eq!(
        reopen(root.path(), "owned"),
        json!({"drafts":[newer], "unreadable":0})
    );
}

#[test]
fn byte_limit_includes_json_and_never_truncates_existing_draft() {
    let root = tempfile::tempdir().unwrap();
    let mut at_limit = draft("large", "owned", "r1", "");
    let overhead = serde_json::to_vec(&at_limit).unwrap().len();
    at_limit["content"] = Value::String("x".repeat(MAX_BYTES - overhead));
    put(root.path(), at_limit.clone()).unwrap();
    let mut too_large = at_limit.clone();
    too_large["revision"] = Value::String("r2".to_string());
    let mut content = too_large["content"].as_str().unwrap().to_string();
    content.push('x');
    too_large["content"] = Value::String(content);
    assert_eq!(
        put(root.path(), too_large).unwrap_err(),
        "note_draft_too_large"
    );
    assert_eq!(
        reopen(root.path(), "owned"),
        json!({"drafts":[at_limit], "unreadable":0})
    );
}

#[test]
fn request_contract_rejects_storage_path_overrides() {
    let request = json!({"kind":"importLegacy","draft":draft("id", "scope", "r", "content")});
    assert!(matches!(
        serde_json::from_value::<Request>(request).unwrap(),
        Request::ImportLegacy { .. }
    ));
    assert!(serde_json::from_value::<Request>(
        json!({"kind":"list","scope":"scope","path":"outside.sqlite3"})
    )
    .is_err());
}
