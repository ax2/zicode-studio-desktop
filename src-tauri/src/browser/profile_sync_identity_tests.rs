use super::*;
use crate::browser_store::SavedTab;

fn preview(device: &mut Device) -> Value {
    device
        .request(json!({ "kind": "previewRecovery" }))
        .unwrap()
}

fn approval(review: &Value, confirmed: bool) -> Value {
    json!({ "kind": "approveRecovery", "reviewId": review["reviewId"], "confirmed": confirmed })
}

fn sync_rows(device: &Device) -> Value {
    let db = &device.store.0;
    let query = |sql| {
        db.query_row(sql, [], |row| row.get::<_, String>(0))
            .unwrap()
    };
    json!([
        query("SELECT json_group_array(json_array(hex(signing), hex(exchange))) FROM browser_sync_device"),
        query("SELECT json_group_array(json_array(profile, generation, peer, sent, received))
               FROM (SELECT * FROM browser_sync_bindings ORDER BY profile)"),
        query("SELECT json_group_array(json_array(profile, owner))
               FROM (SELECT * FROM browser_sync_bookmark_scopes ORDER BY profile)"),
    ])
}

fn corrupt(device: &Device) {
    device
        .store
        .0
        .execute("UPDATE browser_sync_device SET signing=x'0102'", [])
        .unwrap();
}

#[test]
fn fresh_state_still_initializes_a_key_and_lookup_failures_do_not_offer_recovery() {
    let mut a = Device::new();
    assert!(a.request(json!({ "kind": "previewRecovery" })).is_err());
    let fingerprint = a.state()["deviceFingerprint"].clone();
    a.open();
    assert_eq!(a.state()["deviceFingerprint"], fingerprint);
    assert!(a.request(json!({ "kind": "previewRecovery" })).is_err());
    a.store
        .0
        .execute("UPDATE browser_sync_device SET signing='not a blob'", [])
        .unwrap();
    assert_eq!(
        a.request(json!({ "kind": "state" })).unwrap_err(),
        "Browser profile sync storage is unavailable"
    );
}

#[test]
fn unreadable_identity_requires_owner_review_and_rejects_cancelled_or_changed_snapshots() {
    let (mut a, mut b) = (Device::new(), Device::new());
    pair(&mut a, &mut b);
    let second = a.store.add_profile("Synthetic other profile").unwrap();
    corrupt(&a);
    let old = sync_rows(&a);
    assert_eq!(
        a.state(),
        json!({ "identityRecovery": "keyUnreadable", "canReviewRecovery": true })
    );
    assert_eq!(
        a.request(json!({ "kind": "state", "profileId": second }))
            .unwrap(),
        json!({ "identityRecovery": "keyUnreadable", "canReviewRecovery": false })
    );
    assert!(a
        .request(json!({ "kind": "previewRecovery", "profileId": second }))
        .is_err());
    assert!(a
        .request(json!({ "kind": "previewPeer", "card": b.state()["card"] }))
        .is_err());
    let stale = preview(&mut a);
    let mut wrong_owner = approval(&stale, true);
    wrong_owner["profileId"] = json!(a.profile);
    assert!(a
        .store
        .handle_profile_sync(
            "other-normal-window",
            serde_json::from_value(wrong_owner).unwrap(),
            &mut a.reviews
        )
        .is_err());
    assert!(a.request(approval(&stale, false)).is_err());
    assert_eq!(sync_rows(&a), old);
    a.request(json!({ "kind": "cancel", "reviewId": stale["reviewId"] }))
        .unwrap();
    assert!(a.request(approval(&stale, true)).is_err());
    assert_eq!(sync_rows(&a), old);
    let stale = preview(&mut a);
    a.store
        .0
        .execute("UPDATE browser_sync_bindings SET sent = 1", [])
        .unwrap();
    let changed = sync_rows(&a);
    assert!(a.request(approval(&stale, true)).is_err());
    assert_eq!(sync_rows(&a), changed);
    let stale = preview(&mut a);
    a.store.bind_profile(OWNER, &second).unwrap();
    assert!(a.request(approval(&stale, true)).is_err());
    assert_eq!(sync_rows(&a), changed);
}

#[test]
fn missing_identity_and_failed_recovery_writes_preserve_all_remaining_sync_rows() {
    let (mut a, mut b) = (Device::new(), Device::new());
    pair(&mut a, &mut b);
    a.store
        .0
        .execute("DELETE FROM browser_sync_device", [])
        .unwrap();
    let old = sync_rows(&a);
    assert_eq!(a.state()["identityRecovery"], "keyMissingWithSyncState");
    let pending = preview(&mut a);
    assert_eq!(sync_rows(&a), old);
    a.store
        .0
        .execute_batch(
            "CREATE TRIGGER refuse_scope_cleanup BEFORE DELETE ON browser_sync_bookmark_scopes
        BEGIN SELECT RAISE(ABORT, 'synthetic recovery write failure'); END;",
        )
        .unwrap();
    assert!(a.request(approval(&pending, true)).is_err());
    assert_eq!(
        sync_rows(&a),
        old,
        "Identity insert and binding deletion must roll back"
    );
    a.open();
    assert_eq!(a.state()["identityRecovery"], "keyMissingWithSyncState");
    assert_eq!(sync_rows(&a), old);
}

#[test]
fn rebuilding_one_local_identity_retires_both_profiles_and_all_reviews_without_changing_browser_data(
) {
    let (mut a, mut b, mut c) = (Device::new(), Device::new(), Device::new());
    let first = a.profile;
    let second = Uuid::parse_str(&a.store.add_profile("Synthetic profile B").unwrap()).unwrap();
    let original_fingerprint = a.state()["deviceFingerprint"].clone();
    pair(&mut a, &mut b);
    a.profile = second;
    let secondary_owner = "other-normal-window";
    a.store
        .bind_profile(secondary_owner, &second.to_string())
        .unwrap();
    let do_secondary = |device: &mut Device, kind: Value| {
        device.store.handle_profile_sync(
            secondary_owner,
            serde_json::from_value(kind).unwrap(),
            &mut device.reviews,
        )
    };
    let a_secondary =
        do_secondary(&mut a, json!({ "kind": "state", "profileId": second })).unwrap();
    assert_eq!(a_secondary["deviceFingerprint"], original_fingerprint);
    let a_review = do_secondary(
        &mut a,
        json!({ "kind": "previewPeer", "profileId": second, "card": c.state()["card"] }),
    )
    .unwrap();
    do_secondary(&mut a, json!({ "kind": "approve", "profileId": second,
        "reviewId": a_review["reviewId"], "fingerprint": a_review["peerFingerprint"], "confirmed": true })).unwrap();
    let secondary_bookmarks = a
        .store
        .bookmarks(
            secondary_owner,
            bookmarks::Request::Save {
                expected_revision: 0,
                folders: vec![],
                bookmarks: vec![link(
                    Uuid::new_v4(),
                    "other profile bookmark",
                    "https://other.invalid/",
                    None,
                    0,
                )],
            },
        )
        .unwrap();
    let primary_bookmarks = save(
        &mut a,
        vec![],
        vec![link(
            Uuid::new_v4(),
            "kept bookmark",
            "https://keep.invalid/",
            None,
            0,
        )],
    );
    let tab_id = Uuid::new_v4().to_string();
    let tabs = a
        .store
        .save(
            OWNER,
            0,
            vec![SavedTab {
                id: tab_id.clone(),
                url: "https://keep.invalid/".into(),
                title: "Saved tab".into(),
                zoom: 1.0,
                muted: false,
                pinned: false,
                group: None,
            }],
            Some(tab_id),
        )
        .unwrap();
    a.store
        .set_user_agent(&second.to_string(), Some("Studio/Synthetic profile B kept"))
        .unwrap();
    let secondary_settings = a.settings();
    a.profile = first;
    let primary_settings = a.settings();
    let site_file = a.root.path().join("synthetic-site-state");
    std::fs::write(&site_file, b"original bytes").unwrap();

    b.store
        .set_user_agent(&b.profile.to_string(), Some("Studio/Synthetic sender"))
        .unwrap();
    let send = b
        .request(json!({ "kind": "previewSend", "fields": ["userAgent"] }))
        .unwrap();
    let old_code = b.approve(&send, true).unwrap()["transfer"].clone();
    let old_review = a
        .request(json!({ "kind": "previewReceive", "transfer": old_code }))
        .unwrap();
    corrupt(&a);
    let secondary_review = do_secondary(
        &mut a,
        json!({ "kind": "previewRecovery", "profileId": second }),
    )
    .unwrap();
    let approved = preview(&mut a);
    assert_eq!(approved["affectedProfileCount"], 2);
    assert_eq!(
        a.request(approval(&approved, true)).unwrap()["kind"],
        "identityRecovered"
    );
    let reset = sync_rows(&a);
    assert_eq!(reset[1], "[]");
    assert_eq!(reset[2], "[]");
    assert!(do_secondary(
        &mut a,
        json!({ "kind": "approveRecovery", "profileId": second,
        "reviewId": secondary_review["reviewId"], "confirmed": true })
    )
    .is_err());
    assert!(a.approve(&old_review, true).is_err());
    assert_eq!(sync_rows(&a), reset);

    a.open();
    let fresh = a.state();
    assert_ne!(fresh["deviceFingerprint"], original_fingerprint);
    assert!(fresh["peerFingerprint"].is_null());
    let other_fresh =
        do_secondary(&mut a, json!({ "kind": "state", "profileId": second })).unwrap();
    assert_eq!(other_fresh["deviceFingerprint"], fresh["deviceFingerprint"]);
    assert!(other_fresh["peerFingerprint"].is_null());
    assert_eq!(a.settings(), primary_settings);
    assert_eq!(
        a.store
            .export_portable_settings(&second.to_string())
            .unwrap()["settings"],
        secondary_settings
    );
    assert_eq!(library(&mut a), primary_bookmarks);
    assert_eq!(
        a.store
            .bookmarks(secondary_owner, bookmarks::Request::List)
            .unwrap(),
        secondary_bookmarks
    );
    assert_eq!(a.store.state(OWNER).unwrap().session, tabs);
    assert_eq!(std::fs::read(site_file).unwrap(), b"original bytes");

    let revoke = b.request(json!({ "kind": "previewRevoke" })).unwrap();
    b.approve(&revoke, true).unwrap();
    pair(&mut a, &mut b);
    assert!(a
        .request(json!({ "kind": "previewReceive", "transfer": old_code }))
        .is_err());
    let send = b
        .request(json!({ "kind": "previewSend", "fields": ["userAgent"] }))
        .unwrap();
    let new_code = b.approve(&send, true).unwrap()["transfer"].clone();
    let receive = a
        .request(json!({ "kind": "previewReceive", "transfer": new_code }))
        .unwrap();
    a.approve(&receive, true).unwrap();
    assert_eq!(a.settings()["userAgent"], "Studio/Synthetic sender");
}
