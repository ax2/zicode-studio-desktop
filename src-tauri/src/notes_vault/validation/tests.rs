use super::*;
use crate::notes_vault::NotesVault;

#[test]
fn character_limits_and_utf8_byte_limits_are_distinct() {
    let title = "文".repeat(200);
    assert_eq!(validate_title(&format!(" {title} ")).unwrap(), title);
    assert!(validate_title(&format!("{title}字")).is_err());
    assert_eq!(title_from_file_name(&format!("{title}字.md")), title);
    assert_eq!(validate_icon(Some("  ".into())).unwrap(), None);
    assert!(validate_icon(Some("🎨".repeat(8))).is_ok());
    assert!(validate_icon(Some("🎨".repeat(9))).is_err());
    assert!(validate_icon(Some("a\nb".into())).is_err());
    assert!(normalize_tags(vec!["中".repeat(64); 20]).is_ok());
    assert!(normalize_tags(vec!["中".repeat(65)]).is_err());
    assert!(normalize_tags(vec!["tag".into(); 21]).is_err());
    let body = "🎨".repeat(1024 * 1024 / 4);
    assert!(validate_content(&body).is_ok());
    assert_eq!(
        validate_content(&format!("{body}x")).unwrap_err().code,
        "payload_too_large"
    );
}

#[test]
fn rejected_source_and_tag_writes_leave_no_changes_after_reopen() {
    let root = tempfile::tempdir().unwrap();
    let plugins = root.path().join("plugins");
    let vault = NotesVault::new(plugins.clone()).unwrap();
    let book = vault.create_notebook("Local", None, None).unwrap();
    let mut source = NoteSource {
        url: "https://example.org/article".into(),
        captured_at: "2026-12-13T00:00:00Z".into(),
        content_hash: crate::notes_vault::content_hash("body"),
        document_revision: Some("x".repeat(160)),
        author: None,
        published_at: None,
        site_name: None,
        image: None,
    };
    let note = vault
        .create_note(
            &book.id,
            " Draft ",
            "first\r\nsecond\rthird",
            vec![" b ".into(), "a".into(), "b".into()],
            None,
            Some(source.clone()),
        )
        .unwrap();
    let cursor = vault.changes(None, 10).unwrap().next_cursor.unwrap();
    for (url, revision) in [
        ("file:///local", "1".into()),
        ("https://reader@example.org/article", "1".into()),
        ("https://example.org/article", "x".repeat(161)),
        ("https://example.org/article", "bad\nrevision".into()),
    ] {
        source.url = url.into();
        source.document_revision = Some(revision);
        assert_eq!(
            vault
                .create_note(
                    &book.id,
                    "Other",
                    "body",
                    vec![],
                    None,
                    Some(source.clone())
                )
                .unwrap_err()
                .code,
            "invalid_parameters"
        );
    }
    assert_eq!(
        vault
            .save_note(
                &book.id,
                &note.summary.id,
                "Changed",
                "changed",
                vec![" ".into()],
                None,
                &note.summary.version
            )
            .unwrap_err()
            .code,
        "invalid_parameters"
    );
    drop(vault);
    let reopened = NotesVault::new(plugins).unwrap();
    assert_eq!(
        reopened
            .list(Some(&book.id), None, None, false)
            .unwrap()
            .notes
            .len(),
        1
    );
    let saved = reopened.get_note(&book.id, &note.summary.id).unwrap();
    assert_eq!(saved.summary.title, "Draft");
    assert_eq!(saved.summary.tags, ["a", "b"]);
    assert_eq!(saved.summary.version, note.summary.version);
    assert_eq!(saved.content, "first\nsecond\nthird");
    let changes = reopened.changes(Some(&cursor), 10).unwrap();
    assert!(!changes.reset_required);
    assert!(changes.changes.is_empty());
}
