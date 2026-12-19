use super::*;

#[test]
fn markdown_duplicate_review_preserves_assets_and_remaps_links_after_skip() {
    let profile = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(profile.path().join("plugins")).unwrap();
    let folder = |extra: bool| {
        let mut files = BTreeMap::from([
            (
                "资料/已有.md".to_owned(),
                bytes::Bytes::from_static(b"[asset](asset.txt)"),
            ),
            (
                "资料/asset.txt".to_owned(),
                bytes::Bytes::from_static(b"original attachment"),
            ),
        ]);
        if extra {
            files.insert(
                "资料/新增.md".to_owned(),
                bytes::Bytes::from_static(b"[existing](%E5%B7%B2%E6%9C%89.md)"),
            );
        }
        crate::notes_vault::prepare_folder_import(files).unwrap().0
    };
    let original = folder(false);
    let before = vault.review_external_import(&original).unwrap();
    assert!(before.conflicts.is_empty());
    let first = vault.import_all_export(original).unwrap().remove(0);
    let content = vault.export_notebook(&first.id).unwrap();
    let existing = &content.notes[0];
    drop(vault);
    let vault = NotesVault::new(profile.path().join("plugins")).unwrap();
    let second = folder(false);
    let review = vault.review_external_import(&second).unwrap();
    let same = &review.conflicts[&second.notebooks[0].notebook.id][0];
    assert!(same.same_title && same.same_content);
    // Preview and cancellation do not write a notebook, note, or attachment.
    assert_eq!(vault.list_notebooks().unwrap().len(), 1);
    assert_eq!(
        vault.export_notebook(&first.id).unwrap().attachments.len(),
        1
    );

    let third = folder(false);
    assert_eq!(
        review.digest("source", &second),
        vault
            .review_external_import(&third)
            .unwrap()
            .digest("source", &third)
    );
    let mut with_new_note = folder(true);
    let mixed = vault.review_external_import(&with_new_note).unwrap();
    assert_eq!(mixed.apply(&mut with_new_note), 1);
    let imported = vault.import_all_export(with_new_note).unwrap().remove(0);
    let result = vault.export_notebook(&imported.id).unwrap();
    assert_eq!(result.notes.len(), 1);
    assert!(result.attachments.is_empty());
    assert_eq!(
        result.notes[0].content,
        format!(
            "[existing](zicode-note://{}/{})",
            first.id, existing.summary.id
        )
    );
    let copy = vault.import_all_export(third).unwrap().remove(0);
    let duplicate = vault.export_notebook(&copy.id).unwrap();
    assert_eq!(duplicate.notes.len(), 1);
    assert_eq!(
        duplicate.attachments[0].data_base64,
        content.attachments[0].data_base64
    );
    assert_eq!(
        vault
            .get_note(&first.id, &existing.summary.id)
            .unwrap()
            .content,
        existing.content
    );
}

#[test]
fn jex_reports_same_title_and_same_content_separately_before_copy_or_skip() {
    let book = Uuid::from_u128(3).simple().to_string();
    let note = Uuid::from_u128(4).simple().to_string();
    let asset = Uuid::from_u128(5).simple().to_string();
    let archive = |title: &str, payload: &str| {
        let mut tar = tar::Builder::new(Vec::new());
        for (path, data) in [
            (format!("{book}.md"), format!("库\n\nid: {book}\ntype_: 2")),
            (
                format!("{note}.md"),
                format!("{title}\n\n[附件](:/{asset})\n\nid: {note}\nparent_id: {book}\ntype_: 1"),
            ),
            (format!("resources/{asset}.txt"), payload.to_owned()),
        ] {
            let mut header = tar::Header::new_ustar();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            tar.append_data(&mut header, path, data.as_bytes()).unwrap();
        }
        jex_import::prepare(tar.into_inner().unwrap().as_slice())
            .unwrap()
            .0
    };
    let profile = tempfile::tempdir().unwrap();
    let vault = NotesVault::new(profile.path().join("plugins")).unwrap();
    let original = archive("笔记", "payload");
    assert!(vault
        .review_external_import(&original)
        .unwrap()
        .conflicts
        .is_empty());
    let imported = vault.import_all_export(original).unwrap().remove(0);

    let identical = archive("笔记", "payload");
    let review = vault.review_external_import(&identical).unwrap();
    let report = &review.conflicts[&identical.notebooks[0].notebook.id][0];
    assert!(report.same_title && report.same_content);
    assert_eq!(vault.list_notebooks().unwrap().len(), 1);
    assert_eq!(
        vault
            .export_notebook(&imported.id)
            .unwrap()
            .attachments
            .len(),
        1
    );

    let extra_title = archive("改名", "payload");
    let review = vault.review_external_import(&extra_title).unwrap();
    let report = &review.conflicts[&extra_title.notebooks[0].notebook.id][0];
    assert!(!report.same_title && report.same_content);

    let mut changed_attachment = archive("笔记", "different data");
    let review = vault.review_external_import(&changed_attachment).unwrap();
    let report = &review.conflicts[&changed_attachment.notebooks[0].notebook.id][0];
    assert!(report.same_title && !report.same_content);
    assert_eq!(review.apply(&mut changed_attachment), 1);
    assert!(changed_attachment.notebooks.is_empty());

    let duplicate = vault.import_all_export(identical).unwrap().remove(0);
    assert_ne!(duplicate.id, imported.id);
    let result = vault.export_notebook(&duplicate.id).unwrap();
    assert_eq!(result.notes[0].summary.title, "笔记");
    assert_eq!(
        result.attachments[0].data_base64,
        base64::engine::general_purpose::STANDARD.encode("payload")
    );
}
