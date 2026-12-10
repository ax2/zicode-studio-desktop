use super::*;

#[test]
fn profile_sync_bookmarks_previews_only_addable_selections_and_keeps_others_intact() {
    let (mut source, mut target) = (Device::new(), Device::new());
    let [shared, renamed, nested, existing, blocked, new_child, independent] =
        std::array::from_fn(|_| Uuid::new_v4());
    let original_source = save(
        &mut source,
        vec![
            folder(shared, "Common parent", None, 0),
            folder(renamed, "Source folder", None, 1),
            folder(nested, "Nested folder", Some(renamed), 2),
        ],
        vec![
            link(
                existing,
                "Already transferred",
                "https://existing.invalid/",
                None,
                3,
            ),
            link(
                blocked,
                "Cannot add under renamed parent",
                "https://blocked.invalid/",
                Some(nested),
                4,
            ),
            link(
                new_child,
                "New child",
                "https://child.invalid/",
                Some(shared),
                5,
            ),
            link(
                independent,
                "Independent bookmark",
                "https://new.invalid/",
                None,
                6,
            ),
        ],
    );
    let original_target = save(
        &mut target,
        vec![
            folder(renamed, "Local folder name", None, 0),
            folder(shared, "Common parent", None, 2),
        ],
        vec![link(
            existing,
            "Local bookmark title",
            "https://local.invalid/",
            None,
            1,
        )],
    );
    pair(&mut source, &mut target);
    let transfer = send_bookmarks(&mut source, &[existing, blocked, new_child, independent]);
    let preview = |device: &mut Device| {
        device
            .request(json!({ "kind": "previewReceive", "transfer": transfer }))
            .unwrap()
    };
    let review = preview(&mut target);
    assert_eq!(
        review["preview"]["selectionExclusions"],
        json!([
            { "id": shared, "reason": "existingParent" },
            { "id": renamed, "reason": "incompatibleFolder" },
            { "id": nested, "reason": "incompatibleFolder" },
            { "id": existing, "reason": "existingBookmark" },
            { "id": blocked, "reason": "incompatibleFolder" },
        ])
    );
    assert_eq!(library(&mut target), original_target);
    assert!(approve_bookmarks(&mut target, &review, &[new_child, blocked], true).is_err());
    assert_eq!(library(&mut target), original_target);
    let review = preview(&mut target);
    assert!(approve_bookmarks(&mut target, &review, &[new_child, independent], false).is_err());
    assert_eq!(library(&mut target), original_target);
    approve_bookmarks(&mut target, &review, &[new_child, independent], true).unwrap();
    target.open();
    let result = library(&mut target);
    assert_eq!(result.folders, original_target.folders);
    assert_eq!(result.revision, original_target.revision + 1);
    assert_eq!(result.bookmarks[0], original_target.bookmarks[0]);
    assert_eq!(result.bookmarks.len(), 3);
    assert_eq!(result.bookmarks[1].id, new_child.to_string());
    assert_eq!(result.bookmarks[1].folder_id, Some(shared.to_string()));
    assert_eq!(result.bookmarks[2].id, independent.to_string());
    assert!(result.bookmarks[2].folder_id.is_none());
    assert_eq!(library(&mut source), original_source);
    assert!(target
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
}
