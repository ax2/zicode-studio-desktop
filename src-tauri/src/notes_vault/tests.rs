use super::{compact_change_log, now_iso, NoteChange, NotesVault, VaultExportBundle};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

fn root() -> PathBuf {
    std::env::temp_dir().join(format!(
        "zicode-notes-vault-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ))
}

#[test]
fn full_backup_rejects_a_notebook_missing_from_the_tolerant_list() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let bad = vault.create_notebook("Broken", None, None).unwrap();
    vault.create_notebook("Healthy", None, None).unwrap();
    let metadata = vault
        .vaults_dir()
        .join(bad.id)
        .join(".zicode")
        .join("vault.json");
    fs::write(metadata, b"{broken").unwrap();
    assert_eq!(vault.list_notebooks().unwrap().len(), 1);
    assert!(vault.export_all_notebooks().is_err());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn creates_astro_compatible_vault_and_round_trips_markdown() {
    let root = root();
    let plugin_root = root.join("plugins");
    let vault = NotesVault::new(plugin_root).unwrap();
    let notebook = vault
        .create_notebook("Research", Some("🚀".into()), None)
        .unwrap();
    assert_eq!(notebook.icon.as_deref(), Some("🚀"));
    let note = vault
        .create_note(
            &notebook.id,
            "Roadmap",
            "# Roadmap\n\nCapability broker.",
            vec!["plugin".into(), "roadmap".into()],
            Some("⭐".into()),
            None,
        )
        .unwrap();
    assert_eq!(note.summary.icon.as_deref(), Some("⭐"));
    let round_trip = vault
        .get_note(&notebook.id, &note.summary.id)
        .expect("icon survives a Markdown round trip");
    assert_eq!(round_trip.summary.icon.as_deref(), Some("⭐"));
    let markdown = root
        .join("plugin-data/com.zicode.notes/vaults")
        .join(&notebook.id)
        .join("src/content/notes")
        .join(format!("{}.md", note.summary.id));
    assert!(markdown.is_file());
    let frontmatter = fs::read_to_string(&markdown).unwrap();
    assert!(frontmatter.contains("icon: \"⭐\""));
    assert!(markdown
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .join("content.config.ts")
        .is_file());
    let vault_root = markdown
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap()
        .parent()
        .unwrap();
    let package: serde_json::Value =
        serde_json::from_slice(&fs::read(vault_root.join("package.json")).unwrap()).unwrap();
    assert_eq!(package["scripts"]["build"], "astro build");
    assert!(vault_root.join("src/pages/index.astro").is_file());
    assert!(vault_root.join("src/pages/notes/[...id].astro").is_file());
    let text = fs::read_to_string(&markdown).unwrap();
    assert!(text.contains("title: \"Roadmap\""));
    assert!(text.contains("# Roadmap"));
    let loaded = vault.get_note(&notebook.id, &note.summary.id).unwrap();
    assert_eq!(loaded.content, "# Roadmap\n\nCapability broker.");
    assert_eq!(loaded.summary.tags, vec!["plugin", "roadmap"]);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn exports_every_notebook_as_one_workspace_bundle() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let first = vault.create_notebook("Alpha", None, None).unwrap();
    vault
        .create_note(&first.id, "A1", "# A1", vec![], None, None)
        .unwrap();
    let second = vault.create_notebook("Beta", None, None).unwrap();
    vault
        .create_note(&second.id, "B1", "# B1", vec![], None, None)
        .unwrap();

    let exports = vault.export_all_notebooks().unwrap();
    let titles: Vec<String> = exports
        .iter()
        .map(|export| export.notebook.title.clone())
        .collect();
    assert_eq!(titles, vec!["Alpha", "Beta"]);
    assert_eq!(exports[0].notes.len(), 1);
    assert_eq!(exports[1].notes.len(), 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn restores_every_notebook_from_a_workspace_bundle() {
    let root = root();
    let source = NotesVault::new(root.join("source")).unwrap();
    let first = source.create_notebook("Alpha", None, None).unwrap();
    source
        .create_note(&first.id, "A1", "# A1", vec![], None, None)
        .unwrap();
    let second = source.create_notebook("Beta", None, None).unwrap();
    source
        .create_note(&second.id, "B1", "# B1", vec![], None, None)
        .unwrap();
    let exports = source.export_all_notebooks().unwrap();
    let bundle = VaultExportBundle {
        schema_version: 1,
        notebooks: exports,
    };

    let target = NotesVault::new(root.join("target")).unwrap();
    let imported = target.import_all_export(bundle).unwrap();
    let titles: Vec<String> = imported.iter().map(|n| n.title.clone()).collect();
    assert_eq!(titles, vec!["Alpha (Imported)", "Beta (Imported)"]);
    assert_eq!(imported[0].note_count, 1);
    assert_eq!(imported[1].note_count, 1);
    fs::remove_dir_all(root).unwrap();
}

#[test]
#[ignore = "downloads the pinned Astro dependency"]
fn publishes_a_notebook_as_a_static_astro_site() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let notebook = vault.create_notebook("Publish test", None, None).unwrap();
    vault
        .create_note(
            &notebook.id,
            "Hello",
            "# Built\n\nThis page was generated by Astro.",
            vec!["publish".into()],
            None,
            None,
        )
        .unwrap();

    let report = vault.publish_astro(&notebook.id).unwrap();

    assert_eq!(report.note_count, 1);
    assert!(vault
        .vault_root(&notebook.id)
        .unwrap()
        .join("dist/index.html")
        .is_file());
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn derives_links_backlinks_and_tag_similarity_from_readable_markdown() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let notebook = vault.create_notebook("Knowledge", None, None).unwrap();
    let target = vault
        .create_note(
            &notebook.id,
            "Architecture",
            "Host and runtime boundaries.",
            vec!["design".into(), "runtime".into()],
            None,
            None,
        )
        .unwrap();
    let source = vault
        .create_note(
            &notebook.id,
            "Decision",
            &format!(
                "See [[Architecture]] and zicode-note://{}/{}.",
                notebook.id, target.summary.id
            ),
            vec!["design".into(), "decision".into()],
            None,
            None,
        )
        .unwrap();
    let unique = vault.knowledge().unwrap();
    assert_eq!(
        unique.links.len(),
        2,
        "unique title and explicit reference both resolve"
    );
    vault
        .create_note(
            &notebook.id,
            "Architecture",
            "A conflicting architecture proposal.",
            vec![],
            None,
            None,
        )
        .unwrap();
    let snapshot = vault.knowledge().unwrap();
    assert_eq!(
        snapshot.links.len(),
        1,
        "ambiguous titles must not choose an arbitrary note"
    );
    assert_eq!(snapshot.links[0].kind, "reference");
    assert_eq!(snapshot.links[0].to_note_id, target.summary.id);
    assert!(snapshot
        .links
        .iter()
        .all(|link| link.from_note_id == source.summary.id));
    assert_eq!(snapshot.similar.len(), 1);
    assert_eq!(snapshot.similar[0].shared_tags, vec!["design"]);
    assert_eq!(snapshot.conflicts.len(), 1);
    assert_eq!(snapshot.conflicts[0].reason, "duplicate_title");
    let _ = fs::remove_dir_all(root);
}

#[test]
fn scoped_vaults_isolate_workspaces_and_claim_legacy_notebooks_once() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let workspace_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let workspace_b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let scoped_a = vault.scoped(workspace_a).unwrap();
    let scoped_b = vault.scoped(workspace_b).unwrap();
    let notebook_a = scoped_a.create_notebook("Project A", None, None).unwrap();
    let notebook_b = scoped_b.create_notebook("Project B", None, None).unwrap();
    assert_eq!(notebook_a.workspace_id, workspace_a);
    assert_eq!(notebook_b.workspace_id, workspace_b);
    assert_eq!(
        scoped_a
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .len(),
        1
    );
    assert_eq!(
        scoped_b
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .len(),
        1
    );
    // Legacy bare vault dirs are claimed by the first scoped workspace.
    let legacy_root = std::env::temp_dir().join(format!("zicode-notes-legacy-{}", Uuid::new_v4()));
    let legacy = NotesVault::new(legacy_root.join("plugins")).unwrap();
    let legacy_id = Uuid::new_v4().to_string();
    fs::create_dir_all(
        legacy_root
            .join("plugin-data")
            .join("com.zicode.notes")
            .join("vaults")
            .join(&legacy_id),
    )
    .unwrap();
    let report = legacy.migrate_legacy(workspace_a).unwrap();
    assert_eq!(report.moved_notebooks, 1);
    assert!(legacy_root
        .join("plugin-data")
        .join("com.zicode.notes")
        .join("vaults")
        .join(workspace_a)
        .join(&legacy_id)
        .is_dir());
    let again = legacy.migrate_legacy(workspace_a).unwrap();
    assert!(again.skipped);
    let _ = fs::remove_dir_all(legacy_root);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn trash_round_trips_restore_and_purge() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let notebook = vault.create_notebook("Research", None, None).unwrap();
    let note = vault
        .create_note(
            &notebook.id,
            "Draft",
            "Recoverable body",
            vec![],
            Some("📝".into()),
            None,
        )
        .unwrap();

    vault
        .delete_note(&notebook.id, &note.summary.id, &note.summary.version)
        .unwrap();
    assert!(vault.get_note(&notebook.id, &note.summary.id).is_err());

    let trash = vault.list_trash(None).unwrap();
    assert_eq!(trash.len(), 1);
    assert_eq!(trash[0].notebook_id, notebook.id);
    assert_eq!(trash[0].note.id, note.summary.id);
    assert!(!trash[0].deleted_at.is_empty());

    // The note is no longer in the active index after trashing.
    assert_eq!(
        vault
            .delete_note(&notebook.id, &note.summary.id, "stale")
            .unwrap_err()
            .code,
        "note_not_found"
    );
    assert_eq!(vault.list_trash(None).unwrap().len(), 1);

    let restored = vault.restore_note(&notebook.id, &note.summary.id).unwrap();
    assert_eq!(restored.content, "Recoverable body");
    assert!(vault.list_trash(None).unwrap().is_empty());
    assert_eq!(
        vault
            .get_note(&notebook.id, &note.summary.id)
            .unwrap()
            .summary
            .id,
        note.summary.id
    );

    vault
        .delete_note(&notebook.id, &note.summary.id, &restored.summary.version)
        .unwrap();
    vault.purge_note(&notebook.id, &note.summary.id).unwrap();
    assert!(vault.list_trash(None).unwrap().is_empty());
    assert!(vault.purge_note(&notebook.id, &note.summary.id).is_err());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn trash_is_isolated_between_workspaces() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let workspace_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let workspace_b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let scoped_a = vault.scoped(workspace_a).unwrap();
    let scoped_b = vault.scoped(workspace_b).unwrap();
    let notebook_a = scoped_a.create_notebook("Project A", None, None).unwrap();
    let note = scoped_a
        .create_note(&notebook_a.id, "Secret", "Body", vec![], None, None)
        .unwrap();
    scoped_a
        .delete_note(&notebook_a.id, &note.summary.id, &note.summary.version)
        .unwrap();
    assert_eq!(scoped_a.list_trash(None).unwrap().len(), 1);
    assert!(scoped_b.list_trash(None).unwrap().is_empty());
    let _ = fs::remove_dir_all(root);
}

#[test]
fn empty_trash_purges_every_trashed_note() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let notebook = vault.create_notebook("Research", None, None).unwrap();
    let first = vault
        .create_note(&notebook.id, "First", "Body one", vec![], None, None)
        .unwrap();
    let second = vault
        .create_note(&notebook.id, "Second", "Body two", vec![], None, None)
        .unwrap();
    vault
        .delete_note(&notebook.id, &first.summary.id, &first.summary.version)
        .unwrap();
    vault
        .delete_note(&notebook.id, &second.summary.id, &second.summary.version)
        .unwrap();
    assert_eq!(vault.list_trash(None).unwrap().len(), 2);

    assert_eq!(vault.empty_trash(None).unwrap(), 2);
    assert!(vault.list_trash(None).unwrap().is_empty());
    assert_eq!(
        vault
            .restore_note(&notebook.id, &first.summary.id)
            .unwrap_err()
            .code,
        "trash_empty"
    );
    let _ = fs::remove_dir_all(root);
}

#[test]
fn trash_purges_entries_older_than_retention() {
    let root = root();
    let vault = NotesVault::new(root.join("plugins")).unwrap();
    let notebook = vault.create_notebook("Research", None, None).unwrap();
    let note = vault
        .create_note(&notebook.id, "Expired", "Old body", vec![], None, None)
        .unwrap();
    vault
        .delete_note(&notebook.id, &note.summary.id, &note.summary.version)
        .unwrap();

    // A zero-day retention purges everything on the next listing.
    assert!(vault.list_trash_with_retention(None, 0).unwrap().is_empty());
    assert!(vault.list_trash(None).unwrap().is_empty());
    assert!(vault.restore_note(&notebook.id, &note.summary.id).is_err());

    // A long retention keeps fresh entries.
    let fresh = vault
        .create_note(&notebook.id, "Fresh", "New body", vec![], None, None)
        .unwrap();
    vault
        .delete_note(&notebook.id, &fresh.summary.id, &fresh.summary.version)
        .unwrap();
    assert_eq!(vault.list_trash_with_retention(None, 365).unwrap().len(), 1);
    assert_eq!(vault.list_trash(None).unwrap().len(), 1);
    let _ = fs::remove_dir_all(root);
}

#[test]
fn compacts_change_logs_without_blocking_future_writes() {
    let root = std::env::temp_dir().join(format!("zicode-change-compact-{}", Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let path = root.join("changes.jsonl");
    let records = (0..3)
        .map(|index| NoteChange {
            cursor: format!("cursor-{index}"),
            operation: "updated".to_string(),
            notebook_id: Uuid::new_v4().to_string(),
            note_id: Uuid::new_v4().to_string(),
            version: Some(format!("version-{index}")),
            changed_at: now_iso(),
        })
        .collect::<Vec<_>>();
    let contents = records
        .iter()
        .map(|record| serde_json::to_string(record).unwrap())
        .collect::<Vec<_>>()
        .join("\n");
    fs::write(&path, format!("{contents}\n")).unwrap();

    compact_change_log(&path, 1, 2).unwrap();

    let compacted = fs::read_to_string(&path).unwrap();
    assert!(!compacted.contains("cursor-0"));
    assert!(compacted.contains("cursor-1"));
    assert!(compacted.contains("cursor-2"));
    fs::remove_dir_all(root).unwrap();
}
