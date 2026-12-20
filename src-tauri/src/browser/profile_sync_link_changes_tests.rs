use super::*;

fn review(target: &mut Device, transfer: &Value) -> Value {
    target
        .request(json!({"kind":"previewReceive","transfer":transfer}))
        .unwrap()
}

fn confirm(target: &mut Device, pending: &Value, id: Uuid) -> Result<Value, String> {
    target.request(json!({
        "kind":"approve","reviewId":pending["reviewId"],"fingerprint":pending["peerFingerprint"],
        "confirmed":true,"bookmarkIds":[id],"reviewedChanges":[id]
    }))
}

#[test]
fn received_links_merge_independent_edits_and_require_exact_approval() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let id = Uuid::new_v4();
    let initial = link(id, "初始", "https://example.test/old", None, 0);
    save(&mut a, vec![], vec![initial.clone()]);
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    b.open();
    let mut local = initial.clone();
    local.url = "https://example.test/local?private=1#note".into();
    local.shortcut = true;
    let previous = save(&mut b, vec![], vec![local.clone()]);
    let mut remote = initial;
    remote.title = "远端更新".repeat(80);
    save(&mut a, vec![], vec![remote.clone()]);
    let transfer = send_bookmarks(&mut a, &[id]);
    let pending = review(&mut b, &transfer);
    let change = &pending["preview"]["linkChanges"][id.to_string()];
    assert_eq!(change["kind"], "update");
    assert_eq!(change["previousTitle"], "初始");
    assert_eq!(change["title"], remote.title);
    assert!(change["url"].is_null());
    assert!(!pending.to_string().contains("private=1"));
    assert!(approve_bookmarks(&mut b, &pending, &[id], true).is_err());
    assert_eq!(library(&mut b), previous);
    let pending = review(&mut b, &transfer);
    confirm(&mut b, &pending, id).unwrap();
    b.open();
    local.title = remote.title.clone();
    assert_eq!(library(&mut b).bookmarks, vec![local.clone()]);
    remote.url = "https://example.test/conflict".into();
    save(&mut a, vec![], vec![remote]);
    let pending = review(&mut b, &send_bookmarks(&mut a, &[id]));
    assert_eq!(
        pending["preview"]["selectionExclusions"][0]["reason"],
        "changedOnBothDevices"
    );
    assert!(approve_bookmarks(&mut b, &pending, &[id], true).is_err());
    assert_eq!(library(&mut b).bookmarks, vec![local]);
}

#[test]
fn deleted_link_requires_review_and_revocation_forgets_baseline() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let id = Uuid::new_v4();
    save(
        &mut a,
        vec![],
        vec![link(id, "最初", "https://example.test/a", None, 0)],
    );
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    save(&mut b, vec![], vec![]);
    save(
        &mut a,
        vec![],
        vec![link(id, "改名", "https://example.test/b", None, 0)],
    );
    let transfer = send_bookmarks(&mut a, &[id]);
    let pending = review(&mut b, &transfer);
    assert_eq!(
        pending["preview"]["linkChanges"][id.to_string()]["kind"],
        "restore"
    );
    assert!(approve_bookmarks(&mut b, &pending, &[id], true).is_err());
    assert!(library(&mut b).bookmarks.is_empty());
    let pending = review(&mut b, &transfer);
    confirm(&mut b, &pending, id).unwrap();
    let revoke = b.request(json!({"kind":"previewRevoke"})).unwrap();
    b.approve(&revoke, true).unwrap();
    assert_eq!(
        b.store
            .0
            .query_row(
                "SELECT count(*) FROM browser_sync_received_links",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
    assert_eq!(library(&mut b).bookmarks[0].title, "改名");
}

#[test]
fn url_update_keeps_local_title_and_rechecks_revision_and_selection() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [id, other] = std::array::from_fn(|_| Uuid::new_v4());
    let same = link(other, "相同网址", "https://example.test/initial", None, 1);
    save(
        &mut a,
        vec![],
        vec![
            link(id, "原名", "https://example.test/initial", None, 0),
            same.clone(),
        ],
    );
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id, other]));
    approve_bookmarks(&mut b, &first, &[id, other], true).unwrap();
    save(
        &mut a,
        vec![],
        vec![
            link(id, "原名", "https://example.test/new?hidden=1", None, 0),
            same.clone(),
        ],
    );
    let transfer = send_bookmarks(&mut a, &[id, other]);
    let stale = review(&mut b, &transfer);
    let before = save(
        &mut b,
        vec![],
        vec![
            link(id, "本机改名", "https://example.test/initial", None, 0),
            same.clone(),
        ],
    );
    assert!(confirm(&mut b, &stale, id).is_err());
    assert_eq!(library(&mut b), before);
    let fresh = review(&mut b, &transfer);
    assert!(!fresh.to_string().contains("hidden=1"));
    assert_eq!(
        fresh["preview"]["linkChanges"][id.to_string()]["url"],
        "https://example.test/new"
    );
    confirm(&mut b, &fresh, id).unwrap();
    let after = library(&mut b);
    assert_eq!(after.bookmarks[0].title, "本机改名");
    assert_eq!(after.bookmarks[0].url, "https://example.test/new");
    assert_eq!(after.bookmarks[1], same);
}

#[test]
fn divergent_edits_need_a_decision_for_every_conflicting_field() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let id = Uuid::new_v4();
    let store =
        |device: &mut Device, title, url| save(device, vec![], vec![link(id, title, url, None, 0)]);
    store(&mut a, "原名", "https://example.test/base");
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    let original = store(&mut b, "本机", "https://example.test/local");
    store(&mut a, "对端", "https://example.test/remote");
    let transfer = send_bookmarks(&mut a, &[id]);
    let decide = |b: &mut Device, choices: Value| {
        let pending = review(b, &transfer);
        let diff = &pending["preview"]["linkChanges"][id.to_string()];
        assert_eq!(diff["titleConflict"], true);
        assert_eq!(diff["urlConflict"], true);
        assert_eq!(diff["previousTitle"], "本机");
        assert_eq!(diff["previousUrl"], "https://example.test/local");
        b.request(json!({
           "kind":"approve","reviewId":pending["reviewId"],"fingerprint":pending["peerFingerprint"],
           "confirmed":true,"bookmarkIds":[id],"reviewedChanges":[id],"conflictChoices":choices
        }))
    };
    let selected = json!({"title":"local","url":"incoming"});
    for choices in [
        json!({}),
        json!({(id.to_string()):{"title":"incoming"}}),
        json!({(id.to_string()):selected,"other":{"title":"local"}}),
    ] {
        assert!(decide(&mut b, choices).is_err());
        assert_eq!(library(&mut b), original);
    }
    decide(&mut b, json!({(id.to_string()):selected})).unwrap();
    b.open();
    let merged = library(&mut b);
    assert_eq!(merged.bookmarks[0].title, "本机");
    assert_eq!(merged.bookmarks[0].url, "https://example.test/remote");
    let repeated = review(&mut b, &send_bookmarks(&mut a, &[id]));
    assert_eq!(repeated["preview"]["linkChanges"], json!({}));
}
