use super::*;

#[tokio::test]
async fn edit_delete_conflicts_keep_the_deletion_and_a_readable_edited_copy_in_either_direction() {
    for local_deleted in [true, false] {
        let mut pair = Pair::new().await;
        let (deleted, edited) = if local_deleted {
            (&pair.local, &pair.remote)
        } else {
            (&pair.remote, &pair.local)
        };
        let note = deleted.vault.get_note(&pair.book, &pair.note).unwrap();
        deleted
            .vault
            .delete_note(&pair.book, &pair.note, &note.summary.version)
            .unwrap();
        edit(
            edited,
            &pair.book,
            &pair.note,
            "edited survivor",
            "  edited body\n\n",
        );
        let pending = pair.conflict().await;
        let local_storage = storage(&mut pair.local);
        let result = pair
            .local_repo
            .apply_saved_choices(
                &local_storage,
                &pair.local.workspace_id,
                &pending,
                &Pair::choices(&pending),
                CopyLocale::En,
            )
            .unwrap();
        assert_eq!(result.copied_notes, 1);
        assert!(result.pending_upload);
        pair.local.restart();
        assert!(pair.local.vault.get_note(&pair.book, &pair.note).is_err());
        assert!(pair
            .local
            .vault
            .list_trash(Some(&pair.book))
            .unwrap()
            .iter()
            .any(|entry| entry.note.id == pair.note));
        let copy = pair
            .local
            .vault
            .list_notebooks()
            .unwrap()
            .into_iter()
            .find(|book| book.id != pair.book)
            .unwrap();
        assert_eq!(
            pair.local
                .vault
                .get_note(&copy.id, &pair.note)
                .unwrap()
                .content,
            "  edited body\n\n"
        );
        assert_eq!(
            pair.local
                .vault
                .read_attachment(&copy.id, &pair.note, &pair.attachment)
                .unwrap()
                .0,
            b"original\0bytes"
        );
    }
}

#[tokio::test]
async fn purged_note_and_new_edits_are_preserved_without_reviving_the_deleted_identity() {
    let mut pair = Pair::new().await;
    let note = pair.local.vault.get_note(&pair.book, &pair.note).unwrap();
    pair.local
        .vault
        .delete_note(&pair.book, &pair.note, &note.summary.version)
        .unwrap();
    pair.local.vault.purge_note(&pair.book, &pair.note).unwrap();
    edit(
        &pair.remote,
        &pair.book,
        &pair.note,
        "cloud survivor",
        "cloud body",
    );
    let pending = pair.conflict().await;
    let local_storage = storage(&mut pair.local);
    pair.local_repo
        .apply_saved_choices(
            &local_storage,
            &pair.local.workspace_id,
            &pending,
            &Pair::choices(&pending),
            CopyLocale::En,
        )
        .unwrap();
    pair.local.restart();
    assert!(pair.local.vault.get_note(&pair.book, &pair.note).is_err());
    let copy = pair
        .local
        .vault
        .list_notebooks()
        .unwrap()
        .into_iter()
        .find(|book| book.id != pair.book)
        .unwrap();
    assert_eq!(
        pair.local
            .vault
            .get_note(&copy.id, &pair.note)
            .unwrap()
            .content,
        "cloud body"
    );
}

#[tokio::test]
async fn notebook_deletion_conflict_requires_safe_both_and_keeps_the_complete_active_copy() {
    let mut pair = Pair::new().await;
    let metadata = pair
        .local
        .vault
        .vault_root(&pair.book)
        .unwrap()
        .join(".zicode/vault.json");
    let mut value: Value = serde_json::from_slice(&fs::read(&metadata).unwrap()).unwrap();
    value["title"] = json!("Local renamed notebook");
    fs::write(metadata, serde_json::to_vec(&value).unwrap()).unwrap();
    pair.remote.vault.delete_notebook(&pair.book).unwrap();
    let pending = pair.conflict().await;
    let local_storage = storage(&mut pair.local);
    let listed = pair
        .local_repo
        .conflict_list(&local_storage, &pair.local.workspace_id, &pending, 0)
        .unwrap();
    assert!(listed
        .rows
        .iter()
        .all(|row| row.allowed_choices == vec![Choice::Both]));
    let forbidden = pending
        .conflicts
        .iter()
        .map(|entry| (entry.id.clone(), Choice::Local))
        .collect();
    assert!(matches!(
        pair.local_repo.apply_saved_choices(
            &local_storage,
            &pair.local.workspace_id,
            &pending,
            &forbidden,
            CopyLocale::En
        ),
        Err(SyncError::InvalidData)
    ));
    pair.local_repo
        .apply_saved_choices(
            &local_storage,
            &pair.local.workspace_id,
            &pending,
            &Pair::choices(&pending),
            CopyLocale::En,
        )
        .unwrap();
    pair.local.restart();
    assert!(pair.local.vault.get_note(&pair.book, &pair.note).is_err());
    let copies = pair.local.vault.list_notebooks().unwrap();
    assert_eq!(copies.len(), 1);
    assert!(copies[0].title.starts_with("Local renamed notebook"));
    assert_eq!(
        pair.local
            .vault
            .get_note(&copies[0].id, &pair.note)
            .unwrap()
            .content,
        pair.markdown
    );
    assert_eq!(
        pair.local
            .vault
            .read_attachment(&copies[0].id, &pair.note, &pair.attachment)
            .unwrap()
            .0,
        b"original\0bytes"
    );
}
