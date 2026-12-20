use super::*;
#[test]
fn selected_session_roundtrip_preserves_order_groups_and_existing_target() {
    let source = Store::memory().unwrap();
    let mut target = Store::memory().unwrap();
    let old = "https://existing.example/";
    let tab = |url: &str| -> SavedTab {
        serde_json::from_value(json!({"id":Uuid::new_v4().to_string(),"title":"","url":url}))
            .unwrap()
    };
    let existing = tab(old);
    let current = target
        .save("main", 0, vec![existing.clone()], Some(existing.id.clone()))
        .unwrap();
    let group = Uuid::new_v4().to_string();
    let text=json!({"version":1,"tabs":[{"url":"https://example.test/a?q=hidden#piece","group":"组","group_id":group},{"url":"file:///ignored","group":null,"group_id":null},{"url":"https://example.test/b","group":"组","group_id":group}]}).to_string();
    let (added, skipped) = decode(&text).unwrap();
    assert_eq!(skipped.unsupported, 1);
    assert_eq!(added[0].url, "https://example.test/a");
    assert_eq!(added[1].url, "https://example.test/b");
    assert_ne!(added[0].group.as_ref().unwrap().id, group);
    assert_eq!(added[0].group, added[1].group);
    let mut all = current.tabs;
    all.extend(added);
    let result = target
        .save("main", current.revision, all, Some(existing.id.clone()))
        .unwrap();
    assert_eq!(result.tabs[0], existing);
    assert_eq!(target.state("main").unwrap().session, result);
    assert!(source.state("main").unwrap().session.tabs.is_empty());
}
#[test]
fn save_never_overwrites_and_invalid_file_or_credentials_are_rejected() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("backup.json");
    save_new(&path, b"first").unwrap();
    assert!(save_new(&path, b"second").is_err());
    assert_eq!(std::fs::read(path).unwrap(), b"first");
    assert!(decode(r#"{"version":1,"tabs":[],"cookies":"invalid"}"#).is_err());
    assert!(portable_url("https://user:password@example.test/").is_err());
    assert!(portable_url("https://studio-local-pdf.invalid/path").is_err());
}

fn tab(url: &str) -> SavedTab {
    serde_json::from_value(
        json!({"id":Uuid::new_v4().to_string(),"url":url,"title":"Do not export"}),
    )
    .unwrap()
}

#[test]
fn two_profiles_export_cancel_confirm_and_reopen_without_crossing_windows() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let path = root.join("session.json");
    let source = "source";
    let target = "target";
    let mut store = Store::open(root).unwrap();
    let first = store.add_profile("A").unwrap();
    let second = store.add_profile("B").unwrap();
    store.bind_profile(source, &first).unwrap();
    store.bind_profile(target, &second).unwrap();
    let mut a = tab("https://example.test/a?q=hidden#piece");
    let mut b = tab("https://example.test/b");
    a.group =
        Some(serde_json::from_value(json!({"id":Uuid::new_v4().to_string(),"name":"组"})).unwrap());
    b.group = a.group.clone();
    let original = store
        .save(
            source,
            0,
            vec![a.clone(), b.clone(), tab("https://example.test/omitted")],
            Some(a.id.clone()),
        )
        .unwrap();
    let old = tab("https://example.test/existing");
    let existing = store
        .save(target, 0, vec![old.clone()], Some(old.id.clone()))
        .unwrap();
    drop(store);
    let export = || Request::Export {
        ids: vec![b.id.clone(), a.id.clone()],
        revision: original.revision,
        profile: first.clone(),
    };
    assert!(dispatch(export(), root, source.into(), |_| Ok(None))
        .unwrap()
        .is_null());
    assert!(!path.exists());
    let save = || {
        dispatch(export(), root, source.into(), |mode| {
            assert!(matches!(mode, FileMode::Save));
            Ok(Some(path.clone()))
        })
    };
    assert_eq!(save().unwrap()["saved"], 2);
    let raw = std::fs::read_to_string(&path).unwrap();
    for omitted in [
        "omitted",
        "Do not export",
        "hidden",
        "#piece",
        &first,
        &a.id,
    ] {
        assert!(!raw.contains(omitted));
    }
    assert!(save().is_err());
    assert_eq!(std::fs::read_to_string(&path).unwrap(), raw);
    assert!(
        dispatch(Request::Preview, root, target.into(), |_| Ok(None))
            .unwrap()
            .is_null()
    );
    let preview = || {
        let review = dispatch(Request::Preview, root, target.into(), |mode| {
            assert!(matches!(mode, FileMode::Open));
            Ok(Some(path.clone()))
        })
        .unwrap();
        assert_eq!(review["profile"], "B");
        assert_eq!(review["tabs"][0]["url"], "https://example.test/a");
        assert_eq!(review["tabs"][1]["url"], "https://example.test/b");
        review["reviewId"].as_str().unwrap().to_owned()
    };
    let send = |owner: &str, req| {
        dispatch(req, root, owner.into(), |_| {
            panic!("no picker after preview")
        })
    };
    let apply = |owner: &str, id: &str, confirmed| {
        send(
            owner,
            Request::Apply {
                review_id: id.into(),
                confirmed,
            },
        )
    };
    let id = preview();
    assert!(apply(source, &id, true).is_err());
    assert!(apply(target, &id, false).is_err());
    send(
        target,
        Request::Cancel {
            review_id: id.clone(),
        },
    )
    .unwrap();
    assert!(apply(target, &id, true).is_err());
    assert_eq!(
        Store::open(root).unwrap().state(target).unwrap().session,
        existing
    );
    let stale = preview();
    let existing = Store::open(root)
        .unwrap()
        .save(
            target,
            existing.revision,
            existing.tabs,
            existing.active_tab,
        )
        .unwrap();
    assert_eq!(apply(target, &stale, true).unwrap_err(), STALE);
    assert_eq!(
        Store::open(root).unwrap().state(target).unwrap().session,
        existing
    );
    let id = preview();
    let applied = apply(target, &id, true).unwrap();
    assert!(apply(target, &id, true).is_err());
    let reopened = Store::open(root).unwrap();
    let untouched = reopened.state(source).unwrap();
    assert_eq!(untouched.profile_id, first);
    assert_eq!(untouched.session, original);
    let result = reopened.state(target).unwrap();
    assert_eq!(result.profile_id, second);
    assert_eq!(json!(result.session), applied);
    assert_eq!(result.session.active_tab, existing.active_tab);
    let tabs = result.session.tabs;
    assert_eq!(tabs.len(), 3);
    assert_eq!(tabs[0], old);
    assert_eq!(tabs[1].url, "https://example.test/a");
    assert_eq!(tabs[2].url, "https://example.test/b");
    assert_eq!(tabs[1].group.as_ref().unwrap().name, "组");
    assert_eq!(tabs[1].group, tabs[2].group);
    assert_ne!(tabs[1].group, a.group);
}

#[test]
fn changing_tabs_while_choosing_a_file_invalidates_both_operations() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let path = root.join("session.json");
    let mut other = Store::open(root).unwrap();
    let owner = "picker";
    let first = tab("https://example.test/first");
    let original = other
        .save(owner, 0, vec![first.clone()], Some(first.id.clone()))
        .unwrap();
    let export = Request::Export {
        ids: vec![first.id],
        revision: original.revision,
        profile: other.state(owner).unwrap().profile_id,
    };
    let mut choose = |_| {
        let revision = other.state(owner)?.session.revision;
        let next = tab("https://example.test/next");
        other.save(owner, revision, vec![next.clone()], Some(next.id))?;
        Ok(Some(path.clone()))
    };
    let saved = dispatch(export, root, owner.into(), &mut choose);
    assert_eq!(saved.unwrap_err(), STALE);
    assert!(!path.exists());

    save_new(
        &path,
        br#"{"version":1,"tabs":[{"url":"https://example.test/import"}]}"#,
    )
    .unwrap();
    let preview = dispatch(Request::Preview, root, owner.into(), choose);
    assert_eq!(preview.unwrap_err(), STALE);
    let current = other.state(owner).unwrap().session;
    assert_eq!(current.revision, original.revision + 2);
    assert_eq!(current.tabs[0].url, "https://example.test/next");
}

#[test]
fn choosing_a_file_for_another_profile_requires_a_fresh_preview() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let path = root.join("session.json");
    save_new(
        &path,
        br#"{"version":1,"tabs":[{"url":"https://example.test/import"}]}"#,
    )
    .unwrap();
    let other = Store::open(root).unwrap();
    let profile = other.add_profile("Target").unwrap();
    let owner = "picker-profile";
    let result = dispatch(Request::Preview, root, owner.into(), |_| {
        other.bind_profile(owner, &profile)?;
        Ok(Some(path.clone()))
    });
    assert_eq!(result.unwrap_err(), STALE);
    let fresh = dispatch(Request::Preview, root, owner.into(), |_| Ok(Some(path))).unwrap();
    assert_eq!(fresh["profile"], "Target");
    assert!(other.state(owner).unwrap().session.tabs.is_empty());
    dispatch(
        Request::Cancel {
            review_id: fresh["reviewId"].as_str().unwrap().into(),
        },
        root,
        owner.into(),
        |_| unreachable!(),
    )
    .unwrap();
}

#[test]
fn preview_omits_web_addresses_too_long_for_the_saved_session() {
    let prefix = "https://example.test/";
    let limit = format!("{prefix}{}", "x".repeat(MAX_SAVED_URL_BYTES - prefix.len()));
    let text = json!({"version":1,"tabs":[
        {"url":format!("{limit}x")},
        {"url":format!("{prefix}{}", "中".repeat(2000))},
        {"url":format!("{limit}?remove#fragment")},
        {"url":"https://example.test/b"}
    ]})
    .to_string();
    let (tabs, skipped) = decode(&text).unwrap();
    assert_eq!(skipped.too_long, 2);
    assert_eq!(tabs.len(), 2);
    assert_eq!(tabs[0].url, limit);
    assert_eq!(tabs[1].url, "https://example.test/b");
    let active = tabs[0].id.clone();
    Store::memory()
        .unwrap()
        .save("main", 0, tabs, Some(active))
        .unwrap();
}

#[test]
fn preview_explains_skips_without_returning_rejected_addresses() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("input.json");
    let archive = json!({"version":1,"tabs":[
        {"url":"https://example.test/good"},
        {"url":"https://private@example.test/hidden"},
        {"url":"file:///hidden"},
        {"url":format!("https://example.test/hidden{}", "x".repeat(MAX_SAVED_URL_BYTES))}
    ]});
    std::fs::write(&file, archive.to_string()).unwrap();
    let owner = Uuid::new_v4().to_string();
    let result = dispatch(Request::Preview, dir.path(), owner.clone(), |_| {
        Ok(Some(file))
    })
    .unwrap();
    assert_eq!(result["skipped"], 3);
    assert_eq!(
        result["skipReasons"],
        json!({"unsupported":1,"credentials":1,"tooLong":1})
    );
    assert_eq!(result["tabs"].as_array().unwrap().len(), 1);
    assert!(!result.to_string().contains("hidden"));
    assert!(!result.to_string().contains("private@"));
    dispatch(
        Request::Cancel {
            review_id: result["reviewId"].as_str().unwrap().into(),
        },
        dir.path(),
        owner,
        |_| panic!(),
    )
    .unwrap();
}
