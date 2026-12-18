use super::*;

#[test]
fn upload_aliases_do_not_relax_stored_attachment_ids() {
    let id = Uuid::new_v4();
    for (extension, mime, image) in [
        ("png", "image/png", true),
        ("jpg", "image/jpeg", true),
        ("gif", "image/gif", true),
        ("webp", "image/webp", true),
        ("pdf", "application/pdf", false),
        ("txt", "text/plain", false),
        ("md", "text/markdown", false),
        ("csv", "text/csv", false),
        ("json", "application/json", false),
    ] {
        let filename = format!("{id}.{extension}");
        assert_eq!(
            validate_attachment(&filename, mime).unwrap(),
            (extension, mime, image)
        );
        assert_eq!(validate_attachment_id(&filename).unwrap(), filename);
        assert_eq!(attachment_mime_from_name(&filename).unwrap(), mime);
    }
    assert_eq!(
        validate_attachment("Photo.JPEG", "IMAGE/JPEG").unwrap(),
        ("jpg", "image/jpeg", true)
    );
    assert_eq!(
        validate_attachment("note.md", "text/plain").unwrap().1,
        "text/markdown"
    );
    assert_eq!(
        validate_attachment("table.csv", "application/vnd.ms-excel")
            .unwrap()
            .1,
        "text/csv"
    );
    assert!(validate_attachment("note.md", "image/png").is_err());
    for suffix in ["JPEG", "jpeg", "JPG", "exe"] {
        assert!(validate_attachment_id(&format!("{id}.{suffix}")).is_err());
    }
}

#[test]
fn stores_safe_attachments_and_round_trips_readable_backups() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let notebook = vault.create_notebook("Portable", None, None).unwrap();
    let note = vault
        .create_note(
            &notebook.id,
            "With image",
            "Attachment below.",
            vec![],
            None,
            None,
        )
        .unwrap();
    let attachment = vault
        .store_attachment(
            &notebook.id,
            &note.summary.id,
            "diagram.png",
            "image/png",
            b"safe-png-test-bytes",
        )
        .unwrap();
    assert!(attachment.markdown.starts_with("![diagram.png]"));
    let (loaded, mime) = vault
        .read_attachment(&notebook.id, &note.summary.id, &attachment.id)
        .unwrap();
    assert_eq!(loaded, b"safe-png-test-bytes");
    assert_eq!(mime, "image/png");
    assert_eq!(
        vault
            .store_attachment(
                &notebook.id,
                &note.summary.id,
                "payload.exe",
                "application/octet-stream",
                b"MZ"
            )
            .unwrap_err()
            .code,
        "invalid_parameters"
    );

    let backup = vault.export_notebook(&notebook.id).unwrap();
    assert_eq!(backup.notes.len(), 1);
    assert_eq!(backup.attachments.len(), 1);
    let imported = vault.import_export(backup).unwrap();
    assert_eq!(imported.note_count, 1);
    let imported_note = vault
        .get_note(&imported.id, &note.summary.id)
        .expect("backup preserves stable note IDs inside the new vault");
    assert_eq!(imported_note.content, "Attachment below.");
    let (imported_bytes, imported_mime) = vault
        .read_attachment(&imported.id, &note.summary.id, &attachment.id)
        .unwrap();
    assert_eq!(imported_bytes, b"safe-png-test-bytes");
    assert_eq!(imported_mime, "image/png");
}

#[test]
fn backups_include_trashed_notes_and_their_attachments() {
    let root = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(root.path().join("plugins")).unwrap();
    let notebook = vault.create_notebook("Archive", None, None).unwrap();
    let note = vault
        .create_note(
            &notebook.id,
            "Retired",
            "Trash me later",
            vec![],
            None,
            None,
        )
        .unwrap();
    let attachment = vault
        .store_attachment(
            &notebook.id,
            &note.summary.id,
            "proof.txt",
            "text/plain",
            b"trash attachment",
        )
        .unwrap();
    vault
        .delete_note(&notebook.id, &note.summary.id, &note.summary.version)
        .unwrap();

    let backup = vault.export_notebook(&notebook.id).unwrap();
    assert!(vault.list(Some(&notebook.id), None, None, false).unwrap().repair_notebook_ids.is_empty());
    assert!(backup.notes.is_empty());
    assert_eq!(backup.trashed_notes.len(), 1);
    assert_eq!(backup.trashed_notes[0].note.summary.title, "Retired");
    assert!(!backup.trashed_notes[0].deleted_at.is_empty());
    assert_eq!(backup.attachments.len(), 1);

    let imported = vault.import_export(backup).unwrap();
    let trash = vault.list_trash(Some(&imported.id)).unwrap();
    assert_eq!(trash.len(), 1);
    assert_eq!(trash[0].note.title, "Retired");
    let restored = vault.restore_note(&imported.id, &note.summary.id).unwrap();
    assert_eq!(restored.content, "Trash me later");
    let (bytes, mime) = vault
        .read_attachment(&imported.id, &note.summary.id, &attachment.id)
        .unwrap();
    assert_eq!(bytes, b"trash attachment");
    assert_eq!(mime, "text/plain");
}
