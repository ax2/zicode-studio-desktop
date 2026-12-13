use super::NotesVault;

#[test]
fn metadata_survives_rename_reparent_touch_and_reopen() {
    let root = tempfile::tempdir().unwrap();
    let plugins = root.path().join("plugins");
    let vault = NotesVault::new(plugins.clone()).unwrap();
    let parent = vault.create_notebook("Parent", None, None).unwrap();
    let book = vault.create_notebook("Draft", None, None).unwrap();
    vault
        .update_notebook(
            &book.id,
            Some("Revised".into()),
            Some("📚".into()),
            Some(parent.id.clone()),
        )
        .unwrap();
    vault
        .create_note(&book.id, "Page", "Body", vec![], None, None)
        .unwrap();
    drop(vault);

    let reopened = NotesVault::new(plugins).unwrap();
    let saved = reopened
        .list_notebooks()
        .unwrap()
        .into_iter()
        .find(|entry| entry.id == book.id)
        .unwrap();
    assert_eq!(saved.title, "Revised");
    assert_eq!(saved.icon.as_deref(), Some("📚"));
    assert_eq!(saved.parent_id.as_ref(), Some(&parent.id));
    assert_eq!(saved.created_at, book.created_at);
    assert_eq!(saved.note_count, 1);
    reopened
        .update_notebook(&book.id, None, None, Some(String::new()))
        .unwrap();
    assert!(reopened
        .read_notebook(&book.id)
        .unwrap()
        .parent_id
        .is_none());
}

#[test]
fn rejects_reparenting_a_notebook_into_its_own_descendant() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let parent = vault.create_notebook("Parent", None, None).unwrap();
    let child = vault
        .create_notebook("Child", None, Some(parent.id.clone()))
        .unwrap();
    let grandchild = vault
        .create_notebook("Grandchild", None, Some(child.id.clone()))
        .unwrap();

    // Moving a notebook under its own descendant would create a cycle.
    let cycle = vault
        .update_notebook(&parent.id, None, None, Some(grandchild.id.clone()))
        .unwrap_err();
    assert_eq!(cycle.code, "invalid_parent");

    // Moving a notebook under itself is also rejected.
    let self_parent = vault
        .update_notebook(&child.id, None, None, Some(child.id.clone()))
        .unwrap_err();
    assert_eq!(self_parent.code, "invalid_parent");

    // Moving to an unrelated notebook still works.
    let sibling = vault.create_notebook("Sibling", None, None).unwrap();
    let updated = vault
        .update_notebook(&grandchild.id, None, None, Some(sibling.id.clone()))
        .unwrap();
    assert_eq!(updated.parent_id.as_deref(), Some(sibling.id.as_str()));
}

#[test]
fn supports_nested_notebooks_and_moves_notes_between_them() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let parent = vault.create_notebook("Parent", None, None).unwrap();
    let child = vault
        .create_notebook("Child", Some("📂".into()), Some(parent.id.clone()))
        .unwrap();
    assert_eq!(child.parent_id.as_deref(), Some(parent.id.as_str()));
    let note = vault
        .create_note(&parent.id, "Draft", "body", vec![], None, None)
        .unwrap();
    let moved = vault
        .move_note(
            &parent.id,
            &note.summary.id,
            &child.id,
            &note.summary.version,
        )
        .unwrap();
    assert_eq!(moved.summary.notebook_id, child.id);
    assert!(vault.get_note(&child.id, &note.summary.id).is_ok());
    assert!(vault.get_note(&parent.id, &note.summary.id).is_err());
}

#[test]
fn deletes_a_notebook_within_its_workspace_scope() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let workspace_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let workspace_b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let scoped_a = vault.scoped(workspace_a).unwrap();
    let scoped_b = vault.scoped(workspace_b).unwrap();
    let notebook_a = scoped_a.create_notebook("To delete", None, None).unwrap();
    let notebook_b = scoped_b.create_notebook("Keep me", None, None).unwrap();

    scoped_a.delete_notebook(&notebook_a.id).unwrap();

    assert_eq!(
        scoped_a
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .len(),
        0
    );
    assert_eq!(
        scoped_b
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .len(),
        1
    );
    assert!(scoped_a.get_note(&notebook_a.id, "x").is_err());
    assert_eq!(
        notebook_b.id,
        scoped_b.list(None, None, None, false).unwrap().notebooks[0].id
    );
}

#[test]
fn deleting_a_notebook_moves_notes_to_trash_and_restores_them() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let workspace_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let scoped_a = vault.scoped(workspace_a).unwrap();
    let notebook = scoped_a.create_notebook("Trash me", None, None).unwrap();
    let note = scoped_a
        .create_note(&notebook.id, "Recoverable", "body", vec![], None, None)
        .unwrap();

    scoped_a.delete_notebook(&notebook.id).unwrap();

    // The notebook disappears from the active list but its note is in
    // the workspace trash, tagged with the notebook title.
    assert_eq!(
        scoped_a
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .len(),
        0
    );
    let trash = scoped_a.list_trash(None).unwrap();
    assert_eq!(trash.len(), 1);
    assert_eq!(trash[0].notebook_id, notebook.id);
    assert_eq!(trash[0].notebook_title.as_deref(), Some("Trash me"));
    assert_eq!(trash[0].note.id, note.summary.id);

    // Restoring the note brings the notebook back and makes it readable.
    let restored = scoped_a
        .restore_note(&notebook.id, &note.summary.id)
        .unwrap();
    assert_eq!(restored.summary.id, note.summary.id);
    assert_eq!(
        scoped_a
            .list(None, None, None, false)
            .unwrap()
            .notebooks
            .len(),
        1
    );
    assert!(scoped_a.get_note(&notebook.id, &note.summary.id).is_ok());

    // Delete again and empty the trash to purge permanently.
    scoped_a.delete_notebook(&notebook.id).unwrap();
    assert_eq!(scoped_a.empty_trash(None).unwrap(), 1);
    assert!(scoped_a.list_trash(None).unwrap().is_empty());
}

#[test]
fn deleting_a_parent_notebook_moves_descendants_to_trash() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let workspace_a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let scoped_a = vault.scoped(workspace_a).unwrap();
    let parent = scoped_a.create_notebook("Parent", None, None).unwrap();
    let child = scoped_a
        .create_notebook("Child", None, Some(parent.id.clone()))
        .unwrap();
    let parent_note = scoped_a
        .create_note(&parent.id, "P", "p", vec![], None, None)
        .unwrap();
    let child_note = scoped_a
        .create_note(&child.id, "C", "c", vec![], None, None)
        .unwrap();

    scoped_a.delete_notebook(&parent.id).unwrap();

    assert!(scoped_a
        .list(None, None, None, false)
        .unwrap()
        .notebooks
        .is_empty());
    let trash = scoped_a.list_trash(None).unwrap();
    assert_eq!(trash.len(), 2);
    assert!(trash
        .iter()
        .any(|entry| entry.note.id == parent_note.summary.id));
    assert!(trash
        .iter()
        .any(|entry| entry.note.id == child_note.summary.id));
    assert!(trash.iter().all(|entry| entry.notebook_title.is_some()));
}
