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

#[test]
fn local_move_keeps_destination_during_remote_edit_without_recreating_deleted_parent() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [id, from, to] = std::array::from_fn(|_| Uuid::new_v4());
    let source = folder(from, "共享", None, 0);
    let destination = folder(to, "本机", None, 1);
    let mut remote = link(id, "初始", "https://example.test/a", Some(from), 1);
    save(&mut a, vec![source.clone()], vec![remote.clone()]);
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    remote.title = "对方改名".into();
    save(&mut a, vec![source.clone()], vec![remote]);
    let transfer = send_bookmarks(&mut a, &[id]);
    let moved = link(id, "初始", "https://example.test/a", Some(to), 2);
    let before = save(&mut b, vec![destination.clone()], vec![moved.clone()]);
    let blocked = review(&mut b, &transfer);
    assert_eq!(blocked["preview"]["linkChanges"], json!({}));
    assert!(confirm(&mut b, &blocked, id).is_err());
    assert_eq!(library(&mut b), before);
    save(&mut b, vec![source, destination], vec![moved]);
    let pending = review(&mut b, &transfer);
    assert_eq!(
        pending["preview"]["linkChanges"][id.to_string()]["title"],
        "对方改名"
    );
    confirm(&mut b, &pending, id).unwrap();
    b.open();
    let after = library(&mut b);
    assert_eq!(after.folders.len(), 2);
    assert_eq!(after.bookmarks[0].folder_id, Some(to.to_string()));
    assert_eq!(after.bookmarks[0].title, "对方改名");
    assert_eq!(after.bookmarks[0].position, Some(2));
}

#[test]
fn destination_change_requires_convergence_before_content_merge() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [id, to] = std::array::from_fn(|_| Uuid::new_v4());
    let destination = folder(to, "资料", None, 0);
    let mut initial = link(id, "初始", "https://example.test/a", None, 0);
    save(&mut a, vec![], vec![initial.clone()]);
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    initial.folder_id = Some(to.to_string());
    initial.position = Some(1);
    let mut remote = initial.clone();
    remote.title = "已整理".into();
    save(&mut a, vec![destination.clone()], vec![remote]);
    let transfer = send_bookmarks(&mut a, &[id]);
    let before = library(&mut b);
    let pending = review(&mut b, &transfer);
    assert_eq!(pending["preview"]["linkChanges"], json!({}));
    assert!(confirm(&mut b, &pending, id).is_err());
    assert_eq!(library(&mut b), before);
    save(&mut b, vec![destination], vec![initial]);
    let aligned = review(&mut b, &transfer);
    confirm(&mut b, &aligned, id).unwrap();
    let after = library(&mut b);
    assert_eq!(after.folders.len(), 1);
    assert_eq!(after.bookmarks[0].title, "已整理");
    assert_eq!(after.bookmarks[0].folder_id, Some(to.to_string()));
}

#[test]
fn review_moves_between_known_folders_and_root_without_taking_an_arbitrary_target() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [id, base, left, right] = std::array::from_fn(|_| Uuid::new_v4());
    let folders = vec![
        folder(base, "共享", None, 0),
        folder(left, "本机", Some(base), 1),
        folder(right, "对方", Some(base), 2),
    ];
    let entry = |parent| link(id, "条目", "https://example.test/a", parent, 3);
    save(&mut a, folders.clone(), vec![entry(Some(base))]);
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    let before = save(&mut b, folders.clone(), vec![entry(Some(left))]);
    save(&mut a, folders.clone(), vec![entry(Some(right))]);
    let transfer = send_bookmarks(&mut a, &[id]);
    let pending = review(&mut b, &transfer);
    assert_eq!(
        pending["preview"]["linkChanges"][id.to_string()]["destination"],
        json!({"previous":["共享","本机"],"incoming":["共享","对方"]})
    );
    let decide = |b: &mut Device, pending: &Value, choice: &str| {
        b.request(json!({
            "kind":"approve","reviewId":pending["reviewId"],"fingerprint":pending["peerFingerprint"],
            "confirmed":true,"bookmarkIds":[id],"reviewedChanges":[id],
            "conflictChoices":{(id.to_string()):{"destination":choice}}
        }))
    };
    assert!(confirm(&mut b, &pending, id).is_err());
    assert_eq!(library(&mut b), before);
    assert!(decide(&mut b, &pending, "local").is_err());
    let pending = review(&mut b, &transfer);
    decide(&mut b, &pending, "local").unwrap();
    assert_eq!(library(&mut b).bookmarks[0], entry(Some(left)));
    let again = review(&mut b, &send_bookmarks(&mut a, &[id]));
    assert_eq!(again["preview"]["linkChanges"], json!({}));
    for target in [None, Some(base)] {
        save(&mut a, folders.clone(), vec![entry(target)]);
        let pending = review(&mut b, &send_bookmarks(&mut a, &[id]));
        decide(&mut b, &pending, "incoming").unwrap();
        b.open();
        assert_eq!(library(&mut b).bookmarks[0], entry(target));
        assert_eq!(library(&mut b).folders, folders);
    }
}

#[test]
fn bookmark_history_is_opt_in_bounded_and_restores_without_replaying_the_peer() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [id, other] = std::array::from_fn(|_| Uuid::new_v4());
    pair(&mut a, &mut b);
    let decide = |b: &mut Device, p: &Value, first: bool, keep: bool, restore: bool| {
        b.request(json!({"kind":"approve","reviewId":p["reviewId"],"fingerprint":p["peerFingerprint"],
            "confirmed":true,"bookmarkIds":[id],"keepVersion":keep,
            "reviewedChanges":if first {json!([])}else{json!([id])},
            "conflictChoices":if restore {json!({(id.to_string()):{"title":"incoming"}})}else{json!({})}
        }))
    };
    for i in 0..=11 {
        save(
            &mut a,
            vec![],
            vec![
                link(
                    id,
                    &format!("版本{i}"),
                    "https://example.test/a?private=1",
                    None,
                    0,
                ),
                link(other, "不选", "https://example.test/other", None, 1),
            ],
        );
        let pending = review(&mut b, &send_bookmarks(&mut a, &[id, other]));
        decide(&mut b, &pending, i == 0, i != 0, false).unwrap();
        if i == 0 {
            assert_eq!(b.state()["bookmarkHistory"], json!([]));
        }
    }
    b.open();
    let state = b.state();
    let history = state["bookmarkHistory"].as_array().unwrap();
    assert_eq!(history.len(), 10);
    let snapshot = &history[9]["id"];
    let restore = json!({"kind":"previewBookmarkHistory","snapshot":snapshot});
    let pending = b.request(restore.clone()).unwrap();
    assert_eq!(
        pending["preview"]["tree"]["bookmarks"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        pending["preview"]["linkChanges"][id.to_string()]["title"],
        "版本2"
    );
    assert!(!pending.to_string().contains("private=1"));
    let before = save(
        &mut b,
        vec![],
        vec![link(id, "手改", "https://example.test/a", None, 0)],
    );
    assert!(decide(&mut b, &pending, false, false, true).is_err());
    assert_eq!(library(&mut b), before);
    let pending = b.request(restore).unwrap();
    decide(&mut b, &pending, false, false, true).unwrap();
    b.open();
    assert_eq!(library(&mut b).bookmarks[0].title, "版本2");
    let after = b.state();
    assert_eq!(after["peerFingerprint"], state["peerFingerprint"]);
    assert_ne!(after["bookmarkHistory"][0]["id"], history[0]["id"]);
    let next = review(&mut b, &send_bookmarks(&mut a, &[id]));
    assert_eq!(next["preview"]["linkChanges"], json!({}));
    let bad = json!({"kind":"previewBookmarkHistory","snapshot":history[0]["id"]});
    let pending = b.request(bad.clone()).unwrap();
    b.store
        .0
        .execute("UPDATE browser_sync_history SET payload=x'0001'", [])
        .unwrap();
    assert!(decide(&mut b, &pending, false, false, true).is_err());
    assert!(b.request(bad).is_err());
    assert_eq!(library(&mut b).bookmarks[0].title, "版本2");
    let revoke = b.request(json!({"kind":"previewRevoke"})).unwrap();
    b.approve(&revoke, true).unwrap();
    assert!(b.store.bookmark_history(b.profile).unwrap().is_empty());
}

#[test]
fn folder_rename_needs_a_known_pair_explicit_choice_and_unchanged_parent() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [id, child, parent] = std::array::from_fn(|_| Uuid::new_v4());
    save(&mut a, vec![folder(id, "空文件夹", None, 0)], vec![]);
    pair(&mut a, &mut b);
    let first = review(&mut b, &send_bookmarks(&mut a, &[id]));
    approve_bookmarks(&mut b, &first, &[id], true).unwrap();
    let local = save(&mut b, vec![folder(id, "本机", None, 0)], vec![]);
    let incoming = folder(id, "另一台设备", None, 0);
    save(
        &mut a,
        vec![incoming.clone(), folder(child, "未批准", Some(id), 1)],
        vec![],
    );
    let transfer = send_bookmarks(&mut a, &[child]);
    let pending = review(&mut b, &transfer);
    assert_eq!(
        pending["preview"]["linkChanges"][id.to_string()]["kind"],
        "folderTitle"
    );
    assert_eq!(
        pending["preview"]["selectionExclusions"][0]["reason"],
        "incompatibleFolder"
    );
    assert!(confirm(&mut b, &pending, id).is_err());
    let choose = |b: &mut Device, transfer: &Value, ids: Vec<Uuid>, choice: &str| {
        let p = review(b, transfer);
        b.request(
            json!({"kind":"approve","reviewId":p["reviewId"],"fingerprint":p["peerFingerprint"],
                "confirmed":true,"bookmarkIds":ids,"reviewedChanges":[id],
                "conflictChoices":{(id.to_string()):{"title":choice}}
            }),
        )
    };
    assert!(choose(&mut b, &transfer, vec![id, child], "incoming").is_err());
    assert_eq!(library(&mut b), local);
    choose(&mut b, &transfer, vec![id], "local").unwrap();
    assert_eq!(library(&mut b).folders, local.folders);
    let again = send_bookmarks(&mut a, &[id]);
    choose(&mut b, &again, vec![id], "incoming").unwrap();
    b.open();
    assert_eq!(library(&mut b).folders, vec![incoming]);
    save(
        &mut a,
        vec![
            folder(parent, "上级", None, 0),
            folder(id, "移动后", Some(parent), 1),
        ],
        vec![],
    );
    let moved = review(&mut b, &send_bookmarks(&mut a, &[id]));
    assert!(moved["preview"]["linkChanges"][id.to_string()].is_null());
    let revoke = b.request(json!({"kind":"previewRevoke"})).unwrap();
    b.approve(&revoke, true).unwrap();
    assert_eq!(
        b.store
            .0
            .query_row(
                "SELECT count(*) FROM browser_sync_received_folders",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
        0
    );
}
