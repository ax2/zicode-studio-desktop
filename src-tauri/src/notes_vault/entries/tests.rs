use super::{NoteSource, NotesVault};
use crate::notes_vault::content_hash;

#[test]
fn stale_writes_after_reopen_do_not_modify_content_or_history() {
    let root = tempfile::tempdir().unwrap();
    let plugins = root.path().join("plugins");
    let vault = NotesVault::new(plugins.clone()).unwrap();
    let book = vault.create_notebook("Drafts", None, None).unwrap();
    let other = vault.create_notebook("Archive", None, None).unwrap();
    let original = vault
        .create_note(&book.id, "Draft", "one", vec![], Some("📌".into()), None)
        .unwrap();
    let id = &original.summary.id;
    let saved = vault
        .save_note(
            &book.id,
            id,
            "Revised",
            "two",
            vec!["review".into()],
            None,
            &original.summary.version,
        )
        .unwrap();
    let cursor = vault.changes(None, 10).unwrap().next_cursor.unwrap();
    drop(vault);

    let reopened = NotesVault::new(plugins).unwrap();
    for version in ["", original.summary.version.as_str()] {
        assert_eq!(
            reopened
                .save_note(&book.id, id, "Old", "stale", vec![], None, version)
                .unwrap_err()
                .code,
            "version_conflict"
        );
        assert_eq!(
            reopened
                .move_note(&book.id, id, &other.id, version)
                .unwrap_err()
                .code,
            "version_conflict"
        );
        assert_eq!(
            reopened
                .delete_note(&book.id, id, version)
                .unwrap_err()
                .code,
            "version_conflict"
        );
    }
    let loaded = reopened.get_note(&book.id, id).unwrap();
    assert_eq!(loaded.summary.version, saved.summary.version);
    assert_eq!(loaded.summary.title, "Revised");
    assert_eq!(loaded.summary.tags, ["review"]);
    assert_eq!(loaded.summary.icon.as_deref(), Some("📌"));
    assert_eq!(loaded.content, "two");
    let changes = reopened.changes(Some(&cursor), 10).unwrap();
    assert!(!changes.reset_required);
    assert!(changes.changes.is_empty());
    assert!(reopened.list_trash(Some(&book.id)).unwrap().is_empty());
}

#[test]
fn enforces_optimistic_versions_and_preserves_source_metadata() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let notebook = vault.create_notebook("Clips", None, None).unwrap();
    let original = vault
        .create_note(
            &notebook.id,
            "Example",
            "Captured body",
            vec!["clip".into()],
            None,
            Some(NoteSource {
                document_revision: None,
                url: "https://example.com/article".into(),
                captured_at: "2026-07-31T00:00:00Z".into(),
                content_hash: content_hash("Captured body"),
                author: Some("Example Author".into()),
                published_at: None,
                site_name: None,
                image: None,
            }),
        )
        .unwrap();
    let updated = vault
        .save_note(
            &notebook.id,
            &original.summary.id,
            "Example edited",
            "Captured body\n\nComment",
            vec!["clip".into()],
            None,
            &original.summary.version,
        )
        .unwrap();
    assert_eq!(
        updated.summary.source.unwrap().url,
        "https://example.com/article"
    );
    assert_eq!(
        vault
            .save_note(
                &notebook.id,
                &original.summary.id,
                "Stale",
                "Overwrite",
                vec![],
                None,
                &original.summary.version,
            )
            .unwrap_err()
            .code,
        "version_conflict"
    );
    let duplicate = vault
        .find_source_duplicate(&content_hash("Captured body"))
        .unwrap()
        .unwrap();
    assert_eq!(duplicate.id, original.summary.id);
}

#[test]
fn emits_incremental_changes_and_delete_tombstones() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let notebook = vault.create_notebook("Sync", None, None).unwrap();
    let created = vault
        .create_note(&notebook.id, "Draft", "one", vec![], None, None)
        .unwrap();
    let first = vault.changes(None, 1).unwrap();
    assert_eq!(first.changes[0].operation, "created");
    let updated = vault
        .save_note(
            &notebook.id,
            &created.summary.id,
            "Draft",
            "two",
            vec![],
            None,
            &created.summary.version,
        )
        .unwrap();
    vault
        .delete_note(&notebook.id, &updated.summary.id, &updated.summary.version)
        .unwrap();
    let remainder = vault.changes(first.next_cursor.as_deref(), 10).unwrap();
    assert_eq!(
        remainder
            .changes
            .iter()
            .map(|change| change.operation.as_str())
            .collect::<Vec<_>>(),
        vec!["updated", "deleted"]
    );
    assert!(remainder.changes[1].version.is_none());
    assert!(!remainder.reset_required);
    assert!(
        vault
            .changes(Some("unknown-cursor"), 10)
            .unwrap()
            .reset_required
    );
}
