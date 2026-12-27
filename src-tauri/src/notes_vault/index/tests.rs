use super::{snippet_for, NotesVault};
use std::fs;

#[test]
fn extracts_a_readable_snippet_around_the_query() {
    let content = "A long note body with many words. ".repeat(4)
        + "The unique needle lives here in the middle of the text and is surrounded by other content. "
        + &"More trailing text after the match. ".repeat(4);
    let snippet = snippet_for(&content, "unique needle").unwrap();
    assert!(snippet.contains("unique needle"));
    assert!(snippet.starts_with('…'));
    assert!(snippet.ends_with('…'));
    assert_eq!(snippet_for("", "needle"), None);
    assert_eq!(snippet_for("body", ""), None);
}

#[test]
fn unicode_snippets_keep_original_matches_after_reopen() {
    let root = tempfile::tempdir().unwrap();
    let plugins = root.path().join("plugins");
    let vault = NotesVault::new(plugins.clone()).unwrap();
    let book = vault.create_notebook("Unicode", None, None).unwrap();
    let body = "中".repeat(60) + "🎨目标" + &"文".repeat(90);
    vault
        .create_note(&book.id, "混合", &body, vec![], None, None)
        .unwrap();
    drop(vault);
    let vault = NotesVault::new(plugins).unwrap();
    let result = vault
        .list(Some(&book.id), Some("🎨目标"), None, false)
        .unwrap();
    assert_eq!(result.notes.len(), 1);
    let expected = format!("…{}🎨目标{}…", "中".repeat(40), "文".repeat(80));
    assert_eq!(result.notes[0].snippet.as_deref(), Some(expected.as_str()));
    for prefix in ["İ", "K"] {
        let text = prefix.repeat(150) + "Needle" + &"文".repeat(100);
        let expected = format!("…{}Needle{}…", prefix.repeat(40), "文".repeat(80));
        assert_eq!(snippet_for(&text, "NEEDLE"), Some(expected));
    }
    assert_eq!(snippet_for("İ", "i"), Some("İ".into()));
}

#[test]
fn imports_markdown_and_rebuilds_an_index_with_corruption_diagnostics() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let notebook = vault.create_notebook("Recovery", None, None).unwrap();
    let imported = vault
        .import_markdown(
            &notebook.id,
            "outside-note.md",
            "---\ntitle: \"External note\"\ntags: [\"imported\"]\n---\n\nReadable body.",
        )
        .unwrap();
    assert_eq!(imported.summary.title, "External note");
    assert_eq!(imported.summary.tags, vec!["imported"]);

    let vault_root = root
        .path()
        .join("plugin-data/com.zicode.notes/vaults")
        .join(&notebook.id);
    assert!(vault
        .list(Some(&notebook.id), None, None, false)
        .unwrap()
        .repair_notebook_ids
        .is_empty());
    fs::write(vault_root.join(".zicode/index.json"), "{bad index").unwrap();
    assert_eq!(
        vault
            .list(Some(&notebook.id), None, None, false)
            .unwrap()
            .repair_notebook_ids,
        vec![notebook.id.clone()]
    );
    vault.rebuild_index(&notebook.id).unwrap();
    assert!(vault
        .list(Some(&notebook.id), None, None, false)
        .unwrap()
        .repair_notebook_ids
        .is_empty());
    fs::write(
        vault_root.join("src/content/notes/broken.md"),
        "not frontmatter",
    )
    .unwrap();
    fs::create_dir_all(vault_root.join("public/attachments/orphan")).unwrap();
    assert_eq!(
        vault
            .list(Some(&notebook.id), None, None, false)
            .unwrap()
            .repair_notebook_ids,
        vec![notebook.id.clone()]
    );
    let report = vault.rebuild_index(&notebook.id).unwrap();
    assert_eq!(report.valid_notes, 1);
    assert_eq!(report.invalid_files[0].file_name, "broken.md");
    assert_eq!(report.orphan_attachment_directories, vec!["orphan"]);
    let index = fs::read_to_string(vault_root.join(".zicode/index.json")).unwrap();
    assert!(index.contains("External note"));
    assert!(index.contains("broken.md"));
    drop(vault);
    let reopened = NotesVault::new(root.path().join("plugins")).unwrap();
    let found = reopened
        .list(
            Some(&notebook.id),
            Some("READABLE"),
            Some("Imported"),
            false,
        )
        .unwrap();
    assert_eq!(found.notes.len(), 1);
    assert_eq!(found.notes[0].id, imported.summary.id);
    assert_eq!(found.notes[0].snippet.as_deref(), Some("Readable body."));
    assert!(reopened
        .list(Some(&notebook.id), None, None, true)
        .unwrap()
        .notes
        .is_empty());
    let rebuilt = reopened.rebuild_index(&notebook.id).unwrap();
    assert_eq!(rebuilt.valid_notes, 1);
    assert_eq!(rebuilt.invalid_files[0].file_name, "broken.md");
    assert_eq!(rebuilt.orphan_attachment_directories, vec!["orphan"]);
}

#[test]
fn tag_index_tracks_active_notes_outside_the_current_filter() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let book = vault.create_notebook("Book", None, None).unwrap();
    let note = vault
        .create_note(
            &book.id,
            "Title",
            "Body",
            vec!["A".into(), "B".into()],
            None,
            None,
        )
        .unwrap();
    let read = || {
        let snapshot = vault
            .list_with_tag_index(None, Some("absent query"), None, false, true)
            .unwrap()
            .snapshot;
        assert!(snapshot.notes.is_empty());
        snapshot.tagged_notes.unwrap()
    };
    assert!(vault
        .list(None, None, None, false)
        .unwrap()
        .tagged_notes
        .is_none());
    assert_eq!(read()[0].tags, ["A", "B"]);
    let saved = vault
        .save_note(
            &book.id,
            &note.summary.id,
            "Renamed",
            "Body",
            vec!["B".into()],
            None,
            &note.summary.version,
        )
        .unwrap();
    let tagged = read();
    assert_eq!(tagged.len(), 1);
    assert_eq!(tagged[0].title, "Renamed");
    assert_eq!(tagged[0].tags, ["B"]);
    vault
        .delete_note(&book.id, &saved.summary.id, &saved.summary.version)
        .unwrap();
    assert!(read().is_empty());
    vault.restore_note(&book.id, &saved.summary.id).unwrap();
    assert_eq!(read()[0].id, note.summary.id);
}

#[test]
fn notebook_filter_preserves_ordinary_results_and_indexes_every_notebook() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let first = vault.create_notebook("One", None, None).unwrap();
    let second = vault.create_notebook("Two", None, None).unwrap();
    let one = vault
        .create_note(&first.id, "One", "Body", vec!["shared".into()], None, None)
        .unwrap();
    let two = vault
        .create_note(
            &second.id,
            "Two",
            "Body",
            vec!["shared".into(), "other".into()],
            None,
            None,
        )
        .unwrap();

    let ordinary = vault
        .list(Some(&first.id), None, Some("shared"), false)
        .unwrap();
    let mut indexed = vault
        .list_with_tag_index(Some(&first.id), None, Some("shared"), false, true)
        .unwrap()
        .snapshot;
    let tagged = indexed.tagged_notes.take().unwrap();
    assert_eq!(
        serde_json::to_value(&ordinary).unwrap(),
        serde_json::to_value(&indexed).unwrap()
    );
    assert_eq!(ordinary.notes.len(), 1);
    assert_eq!(ordinary.notes[0].id, one.summary.id);
    assert_eq!(tagged.len(), 2);
    assert!(tagged
        .iter()
        .all(|note| note.tags.iter().any(|tag| tag == "shared")));
    assert!(tagged.iter().any(|note| note.id == two.summary.id
        && note.notebook_id == second.id
        && note.tags.iter().any(|tag| tag == "other")));
}
