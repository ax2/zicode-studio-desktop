use super::{
    bounds::CompleteIndex, link_targets::MAX_LINK_TARGETS, LinkTarget, NotesListing, NotesVault,
    MAX_NOTES,
};
use crate::notes_vault::{serialize_note, MAX_NOTEBOOKS, MAX_TITLE_CHARS};
use serde_json::{json, to_value, Value};
use std::fs;
use uuid::Uuid;

#[test]
fn filtered_link_targets_keep_duplicate_ids_and_only_already_visible_snippets() {
    let temp = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(temp.path().join("plugins")).unwrap();
    let book = vault.create_notebook("First", None, None).unwrap();
    let other = vault.create_notebook("Second", None, None).unwrap();
    let create = |book: &str, body: &str, icon: &str| {
        vault
            .create_note(
                book,
                "Same",
                body,
                vec!["tag".into()],
                Some(icon.into()),
                None,
            )
            .unwrap()
            .summary
    };
    let one = create(&book.id, "Match first", "🍎");
    let two = create(&book.id, "Match second", "🍐");
    let hidden = create(&book.id, "Private third", "🍊");
    let remote = create(&other.id, "Match outside", "🍋");
    let snapshot = to_value(
        vault
            .list_with_tag_index(Some(&book.id), Some("match"), Some("tag"), false, true)
            .unwrap(),
    )
    .unwrap();
    let visible = snapshot["notes"].as_array().unwrap();
    let targets = snapshot["linkTargets"].as_array().unwrap();
    assert_eq!(visible.len(), 2);
    assert_eq!(targets.len(), 4);
    for (target, note) in targets.iter().zip(visible) {
        assert!(note["id"] == one.id || note["id"] == two.id);
        assert_eq!(target["id"], note["id"]);
        assert_eq!(target["snippet"], note["snippet"]);
        assert_eq!(target["icon"], note["icon"]);
    }
    for note in [hidden, remote] {
        assert!(targets.contains(&json!({
            "id":note.id, "notebookId":note.notebook_id, "title":"Same", "icon":note.icon
        })));
    }
    assert!(!snapshot.to_string().contains("Private third"));
    assert!(!snapshot.to_string().contains("Match outside"));
    let filtered = to_value(
        vault
            .list_with_tag_index(None, None, Some("absent"), true, true)
            .unwrap(),
    )
    .unwrap();
    assert_eq!(filtered["notes"], json!([]));
    assert_eq!(filtered["linkTargets"].as_array().unwrap().len(), 4);
}

#[test]
fn link_index_reaches_the_first_overflow_note_without_reopening_the_visible_page() {
    let temp = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(temp.path().join("plugins")).unwrap();
    let book = vault.create_notebook("A", None, None).unwrap();
    let second = vault.create_notebook("B", None, None).unwrap();
    let mut seed = vault
        .create_note(&book.id, "Same", "hidden content", vec![], None, None)
        .unwrap();
    let tail = vault
        .create_note(&second.id, "Same", "second book", vec![], None, None)
        .unwrap();
    let directory = vault.vaults_dir().join(&book.id).join("src/content/notes");
    let mut add = |index: usize| {
        seed.summary.id = Uuid::from_u128(index as u128).to_string();
        fs::write(
            directory.join(format!("{}.md", seed.summary.id)),
            serialize_note(&seed).unwrap(),
        )
        .unwrap();
    };
    for i in 1..=MAX_NOTES {
        add(i);
    }
    let list = || {
        to_value(
            vault
                .list_with_tag_index(None, None, None, false, true)
                .unwrap(),
        )
        .unwrap()
    };
    let indexed = list();
    let visible = indexed["notes"].as_array().unwrap();
    let targets = indexed["linkTargets"].as_array().unwrap();
    assert_eq!(visible.len(), MAX_NOTES);
    assert_eq!(targets.len(), MAX_NOTES + 2);
    assert!(visible.iter().all(|note| note["notebookId"] == book.id));
    assert!(targets.iter().any(|note| note["id"] == tail.summary.id));
    let extra = &targets[MAX_NOTES];
    assert!(!visible.iter().any(|note| note["id"] == extra["id"]));
    let resolved = vault
        .get_note(&book.id, extra["id"].as_str().unwrap())
        .unwrap();
    assert_eq!(resolved.summary.id, extra["id"]);
    assert!(!indexed.to_string().contains("hidden content"));

    add(MAX_NOTES + 1);
    let limited = list();
    assert_eq!(limited["notes"].as_array().unwrap().len(), MAX_NOTES);
    assert_eq!(limited["linkTargets"], json!([]));
    assert!(vault.get_note(&book.id, &resolved.summary.id).is_ok());
}

#[test]
fn invalid_notes_titles_and_notebook_metadata_disable_the_entire_index() {
    let temp = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(temp.path().join("plugins")).unwrap();
    let book = vault.create_notebook("Book", None, None).unwrap();
    let mut seed = vault
        .create_note(&book.id, "Same", "body", vec![], None, None)
        .unwrap();
    let read = || -> Value {
        to_value(
            vault
                .list_with_tag_index(None, Some("not found"), None, false, true)
                .unwrap(),
        )
        .unwrap()["linkTargets"]
            .take()
    };
    assert_eq!(read().as_array().unwrap().len(), 1);
    let directory = vault.vaults_dir().join(&book.id).join("src/content/notes");
    seed.summary.id = Uuid::new_v4().to_string();
    let path = directory.join(format!("{}.md", seed.summary.id));
    fs::write(&path, "bad file").unwrap();
    assert_eq!(read(), json!([]));
    seed.summary.title = "测".repeat(MAX_TITLE_CHARS + 1);
    fs::write(&path, serialize_note(&seed).unwrap()).unwrap();
    assert_eq!(read(), json!([]));
    fs::remove_file(path).unwrap();
    assert_eq!(read().as_array().unwrap().len(), 1);
    fs::create_dir(vault.vaults_dir().join(Uuid::new_v4().to_string())).unwrap();
    assert_eq!(read(), json!([]));
}

#[test]
fn link_targets_reject_over_budget_and_noncanonical_ids() {
    let temp = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(temp.path().join("plugins")).unwrap();
    let book = vault.create_notebook("Book", None, None).unwrap();
    let mut note = vault
        .create_note(&book.id, "Title", "body", vec![], None, None)
        .unwrap()
        .summary;
    let mut snapshot = vault.list(None, None, None, false).unwrap();
    assert!(LinkTarget::from_summary(&note).is_some());
    for invalid in [
        "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
        "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
        "aaaaaaaaaaaa4aaa8aaaaaaaaaaaaaaa",
    ] {
        let mut malformed = note.clone();
        malformed.id = invalid.into();
        assert!(LinkTarget::from_summary(&malformed).is_none());
        let mut malformed_book = note.clone();
        malformed_book.notebook_id = invalid.into();
        assert!(LinkTarget::from_summary(&malformed_book).is_none());
    }
    snapshot.tagged_notes = Some(Vec::new());
    let mut targets = CompleteIndex::new(true, MAX_LINK_TARGETS);
    for i in 0..=MAX_LINK_TARGETS {
        note.id = Uuid::from_u128(i as u128).to_string();
        targets.push(|| LinkTarget::from_summary(&note));
    }
    let over = to_value(NotesListing::new(snapshot, targets)).unwrap();
    assert_eq!(over["linkTargets"], json!([]));
    assert_eq!(over["notes"].as_array().unwrap().len(), 1);
}

#[test]
fn unrelated_root_metadata_never_hides_books_from_the_indexed_page() {
    let temp = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(temp.path().join("plugins")).unwrap();
    fs::create_dir_all(vault.vaults_dir()).unwrap();
    for i in 0..2 * MAX_NOTEBOOKS {
        fs::write(vault.vaults_dir().join(format!("!unrelated-{i}")), []).unwrap();
    }
    let book = vault.create_notebook("Book", None, None).unwrap();
    let note = vault
        .create_note(&book.id, "Title", "body", vec![], None, None)
        .unwrap();
    let mut indexed = to_value(
        vault
            .list_with_tag_index(None, None, None, false, true)
            .unwrap(),
    )
    .unwrap();
    let ordinary = to_value(vault.list(None, None, None, false).unwrap()).unwrap();
    assert_eq!(ordinary["notes"][0]["id"], note.summary.id);
    let fields = indexed.as_object_mut().unwrap();
    assert_eq!(
        fields.remove("linkTargets").unwrap(),
        json!([{"id":note.summary.id,"notebookId":book.id,"title":"Title"}])
    );
    assert_eq!(fields.remove("taggedNotes").unwrap(), json!([]));
    assert_eq!(indexed, ordinary);
    assert_eq!(vault.list_notebooks().unwrap()[0].note_count, 1);
}
