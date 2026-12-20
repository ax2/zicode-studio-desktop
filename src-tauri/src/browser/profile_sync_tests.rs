use super::*;

struct Device {
    root: tempfile::TempDir,
    store: Store,
    profile: Uuid,
    reviews: Reviews,
}

impl Device {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let store = Store::open(root.path()).unwrap();
        let profile = Uuid::parse_str(&store.default_profile().unwrap()).unwrap();
        Self {
            root,
            store,
            profile,
            reviews: Reviews::default(),
        }
    }

    fn open(&mut self) {
        self.store = Store::open(self.root.path()).unwrap();
        self.reviews = Reviews::default();
    }

    fn request(&mut self, mut request: Value) -> Result<Value, String> {
        if request.get("profileId").is_none() && request["kind"] != "cancel" {
            request["profileId"] = json!(self.profile);
        }
        self.store.handle_profile_sync(
            "normal-workspace",
            serde_json::from_value(request).map_err(|error| error.to_string())?,
            &mut self.reviews,
        )
    }

    fn state(&mut self) -> Value {
        self.request(json!({ "kind": "state" })).unwrap()
    }

    fn approve(&mut self, review: &Value, confirmed: bool) -> Result<Value, String> {
        self.request(json!({
            "kind": "approve", "reviewId": review["reviewId"], "fingerprint": review["peerFingerprint"], "confirmed": confirmed,
        }))
    }

    fn settings(&self) -> Value {
        self.store
            .export_portable_settings(&self.profile.to_string())
            .unwrap()["settings"]
            .clone()
    }
}

fn pair(a: &mut Device, b: &mut Device) {
    let (a_state, b_state) = (a.state(), b.state());
    assert_ne!(a_state["deviceFingerprint"], b_state["deviceFingerprint"]);
    assert_eq!(a_state["deviceFingerprint"].as_str().unwrap().len(), 64);
    let a_review = a
        .request(json!({ "kind": "previewPeer", "card": b_state["card"] }))
        .unwrap();
    let b_review = b
        .request(json!({ "kind": "previewPeer", "card": a_state["card"] }))
        .unwrap();
    assert_eq!(a_review["peerFingerprint"], b_state["deviceFingerprint"]);
    assert_eq!(b_review["peerFingerprint"], a_state["deviceFingerprint"]);
    assert!(a.approve(&a_review, false).is_err());
    assert!(a.request(json!({
        "kind": "approve", "reviewId": a_review["reviewId"], "fingerprint": a_state["deviceFingerprint"],
        "confirmed": true,
    })).is_err());
    a.approve(&a_review, true).unwrap();
    b.approve(&b_review, true).unwrap();
}

#[test]
fn profile_sync_two_windows_stores_pair_and_apply_only_approved_fields() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let identity = a.state()["deviceFingerprint"].clone();
    a.store
        .set_user_agent(&a.profile.to_string(), Some("Studio/Synthetic profile A"))
        .unwrap();
    a.store
        .set_profile_overrides(
            &a.profile.to_string(),
            &super::super::profile_preferences::Overrides {
                search_engine: Some(super::super::SearchEngine::Google),
                vertical_tabs: Some(true),
            },
        )
        .unwrap();
    b.store
        .set_user_agent(
            &b.profile.to_string(),
            Some("Studio/Synthetic profile B kept"),
        )
        .unwrap();
    pair(&mut a, &mut b);
    let c = Uuid::parse_str(&b.store.add_profile("Synthetic other profile").unwrap()).unwrap();
    let c_original = b.store.export_portable_settings(&c.to_string()).unwrap();
    let original = b.settings();
    a.open();
    b.open();
    assert_eq!(a.state()["deviceFingerprint"], identity);
    let send = a
        .request(json!({ "kind": "previewSend", "fields": ["searchEngine", "verticalTabs"] }))
        .unwrap();
    assert_eq!(send["peerProfileId"], json!(b.profile));
    assert_eq!(
        send["preview"]["changes"],
        json!([
            { "field": "searchEngine", "value": "google" }, { "field": "verticalTabs", "value": true }
        ])
    );
    assert!(a.approve(&send, false).is_err());
    let transfer = a.approve(&send, true).unwrap()["transfer"].clone();
    assert!(!transfer.as_str().unwrap().contains("google"));
    assert!(!transfer.as_str().unwrap().contains("Studio/Synthetic"));
    assert!(b
        .request(json!({ "kind": "previewReceive", "profileId": c, "transfer": transfer }))
        .is_err());
    assert_eq!(
        b.store.export_portable_settings(&c.to_string()).unwrap(),
        c_original
    );
    let receive = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    assert_eq!(
        receive["preview"]["changes"][0],
        json!({
            "field": "searchEngine", "current": null, "value": "google",
        })
    );
    assert_eq!(receive["profileId"], json!(b.profile));
    assert!(b.approve(&receive, false).is_err());
    assert_eq!(b.settings(), original);
    assert!(b
        .request(json!({
            "kind": "approve", "reviewId": receive["reviewId"], "profileId": c,
            "fingerprint": receive["peerFingerprint"], "confirmed": true,
        }))
        .is_err());
    b.approve(&receive, true).unwrap();
    let updated = b.settings();
    assert_eq!(updated["userAgent"], original["userAgent"]);
    assert_eq!(updated["searchEngine"], "google");
    assert_eq!(updated["verticalTabs"], true);
    b.open();
    assert!(b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
    assert_eq!(b.settings(), updated);
}

#[test]
fn profile_sync_revocation_and_wrong_device_keep_originals() {
    let (mut a, mut b, mut c) = (Device::new(), Device::new(), Device::new());
    pair(&mut a, &mut b);
    let send = a
        .request(json!({ "kind": "previewSend", "fields": ["userAgent"] }))
        .unwrap();
    let transfer = a.approve(&send, true).unwrap()["transfer"].clone();
    let c_original = c.settings();
    let b_original = b.settings();
    let revoke = b.request(json!({ "kind": "previewRevoke" })).unwrap();
    assert!(b.approve(&revoke, false).is_err());
    b.approve(&revoke, true).unwrap();
    let revoke = a.request(json!({ "kind": "previewRevoke" })).unwrap();
    a.approve(&revoke, true).unwrap();
    a.open();
    b.open();
    assert!(b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
    pair(&mut a, &mut c);
    assert!(c
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
    let revoke = a.request(json!({ "kind": "previewRevoke" })).unwrap();
    a.approve(&revoke, true).unwrap();
    pair(&mut a, &mut b);
    assert!(b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
    assert_eq!(b.settings(), b_original);
    assert_eq!(c.settings(), c_original);
}

#[test]
fn profile_sync_cancel_and_stale_preview_preserve_changes() {
    let (mut a, mut b) = (Device::new(), Device::new());
    pair(&mut a, &mut b);
    let profile = a.profile.to_string();
    a.store
        .set_user_agent(&profile, Some("Studio/Scope once"))
        .unwrap();
    for fields in [
        json!([]),
        json!(["userAgent", "userAgent"]),
        json!(["proxy"]),
    ] {
        assert!(a
            .request(json!({ "kind": "previewSend", "fields": fields }))
            .is_err());
    }
    let stale = a
        .request(json!({ "kind": "previewSend", "fields": ["userAgent"] }))
        .unwrap();
    a.store
        .set_user_agent(&profile, Some("Studio/Changed after preview"))
        .unwrap();
    assert!(a.approve(&stale, true).is_err());
    let send = a
        .request(json!({ "kind": "previewSend", "fields": ["userAgent"] }))
        .unwrap();
    let transfer = a.approve(&send, true).unwrap()["transfer"].clone();
    let receive = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    b.request(json!({ "kind": "cancel", "reviewId": receive["reviewId"] }))
        .unwrap();
    let original = b.settings();
    assert!(b.approve(&receive, true).is_err());
    assert_eq!(b.settings(), original);
    let receive = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    b.store
        .set_user_agent(
            &b.profile.to_string(),
            Some("Studio/Locally changed after preview"),
        )
        .unwrap();
    let newer = b.settings();
    assert!(b.approve(&receive, true).is_err());
    assert_eq!(b.settings(), newer);
}

#[test]
fn profile_sync_approval_preserves_an_independent_edit_and_rejects_a_selected_edit() {
    use super::super::profile_preferences::Overrides;

    let (mut source, mut target) = (Device::new(), Device::new());
    let source_id = source.profile.to_string();
    let target_id = target.profile.to_string();
    source
        .store
        .set_user_agent(&source_id, Some("Studio/Incoming"))
        .unwrap();
    target
        .store
        .set_user_agent(&target_id, Some("Studio/Original"))
        .unwrap();
    pair(&mut source, &mut target);
    let send = source
        .request(json!({ "kind": "previewSend", "fields": ["userAgent"] }))
        .unwrap();
    let transfer = source.approve(&send, true).unwrap()["transfer"].clone();
    let receive = |device: &mut Device| {
        device
            .request(json!({ "kind": "previewReceive", "transfer": transfer }))
            .unwrap()
    };

    let stale = receive(&mut target);
    target
        .store
        .set_user_agent(&target_id, Some("Studio/Local newer"))
        .unwrap();
    assert_eq!(target.approve(&stale, true), Err(STALE.into()));
    assert_eq!(target.settings()["userAgent"], "Studio/Local newer");

    let fresh = receive(&mut target);
    target
        .store
        .set_profile_overrides(
            &target_id,
            &Overrides {
                search_engine: Some(super::super::SearchEngine::Baidu),
                vertical_tabs: Some(true),
            },
        )
        .unwrap();
    assert_eq!(target.approve(&fresh, true).unwrap()["changed"], true);
    target.open();
    assert_eq!(target.settings()["userAgent"], "Studio/Incoming");
    assert_eq!(target.settings()["searchEngine"], "baidu");
    assert_eq!(target.settings()["verticalTabs"], true);
    assert!(target
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
}

const OWNER: &str = "normal-workspace";

fn folder(id: Uuid, title: &str, parent: Option<Uuid>, position: u32) -> bookmarks::Folder {
    bookmarks::Folder {
        id: id.to_string(),
        title: title.into(),
        parent_id: parent.map(|id| id.to_string()),
        position: Some(position),
    }
}

fn link(
    id: Uuid,
    title: &str,
    url: &str,
    parent: Option<Uuid>,
    position: u32,
) -> bookmarks::Bookmark {
    bookmarks::Bookmark {
        id: id.to_string(),
        title: title.into(),
        url: url.into(),
        folder_id: parent.map(|id| id.to_string()),
        position: Some(position),
        shortcut: false,
    }
}

fn library(device: &mut Device) -> bookmarks::Library {
    device
        .store
        .bookmarks(OWNER, bookmarks::Request::List)
        .unwrap()
}

fn save(
    device: &mut Device,
    folders: Vec<bookmarks::Folder>,
    bookmarks: Vec<bookmarks::Bookmark>,
) -> bookmarks::Library {
    let expected_revision = library(device).revision;
    device
        .store
        .bookmarks(
            OWNER,
            bookmarks::Request::Save {
                expected_revision,
                folders,
                bookmarks,
            },
        )
        .unwrap()
}

fn send_bookmarks(device: &mut Device, ids: &[Uuid]) -> Value {
    let expected_revision = library(device).revision;
    let review = device.request(json!({
        "kind": "previewBookmarkSend", "expectedRevision": expected_revision, "bookmarkIds": ids,
    })).unwrap();
    device.approve(&review, true).unwrap()["transfer"].clone()
}

fn approve_bookmarks(
    device: &mut Device,
    review: &Value,
    ids: &[Uuid],
    confirmed: bool,
) -> Result<Value, String> {
    device.request(json!({
        "kind": "approve", "reviewId": review["reviewId"], "fingerprint": review["peerFingerprint"],
        "confirmed": confirmed, "bookmarkIds": ids,
    }))
}

#[test]
fn profile_sync_bookmarks_preserves_window_scope_and_partial_tree_through_restart() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let [parent, empty, nested, first, second, skipped, original] =
        std::array::from_fn(|_| Uuid::new_v4());
    let mut first_row = link(
        first,
        "合成书签一",
        "https://example.invalid/path?removed=value#fragment",
        Some(nested),
        3,
    );
    first_row.shortcut = true;
    let source = save(
        &mut a,
        vec![
            folder(parent, "父目录", None, 0),
            folder(empty, "空目录", Some(parent), 2),
            folder(nested, "子目录", Some(parent), 1),
        ],
        vec![
            first_row,
            link(
                second,
                "同址书签二",
                "https://example.invalid/path",
                Some(nested),
                4,
            ),
            link(
                skipped,
                "发送端排除",
                "https://excluded.invalid/",
                Some(parent),
                5,
            ),
        ],
    );
    let destination = save(
        &mut b,
        vec![],
        vec![link(original, "目标原件", "https://keep.invalid/", None, 0)],
    );
    pair(&mut a, &mut b);
    let send = a.request(json!({
        "kind": "previewBookmarkSend", "expectedRevision": source.revision, "bookmarkIds": [second, empty, first],
    })).unwrap();
    let rows = send["preview"]["tree"]["bookmarks"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["url"], "https://example.invalid/path");
    assert!(rows[0].get("shortcut").is_none());
    assert!(a.approve(&send, false).is_err());
    let transfer = a.approve(&send, true).unwrap()["transfer"].clone();
    assert!(!transfer.as_str().unwrap().contains("example.invalid"));
    let same_device_wrong_window = serde_json::from_value(json!({
        "kind": "previewReceive", "profileId": b.profile, "transfer": transfer,
    }))
    .unwrap();
    assert_eq!(
        b.store
            .handle_profile_sync(
                "another-workspace",
                same_device_wrong_window,
                &mut b.reviews
            )
            .unwrap_err(),
        WRONG_LIBRARY
    );
    let mut wrong_version: Value = serde_json::from_str(transfer.as_str().unwrap()).unwrap();
    wrong_version["header"]["version"] = json!(8);
    assert!(b
        .request(json!({ "kind": "previewReceive", "transfer": wrong_version.to_string() }))
        .is_err());
    let review = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    assert_eq!(review["preview"]["kind"], "receiveBookmarks");
    assert!(approve_bookmarks(&mut b, &review, &[first, empty], false).is_err());
    assert_eq!(library(&mut b), destination);
    b.request(json!({ "kind": "cancel", "reviewId": review["reviewId"] }))
        .unwrap();
    assert!(approve_bookmarks(&mut b, &review, &[first, empty], true).is_err());
    let review = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    approve_bookmarks(&mut b, &review, &[first, empty], true).unwrap();
    b.open();
    let updated = library(&mut b);
    assert_eq!(updated.revision, destination.revision + 1);
    assert_eq!(updated.bookmarks.len(), 2);
    assert_eq!(updated.bookmarks[0], destination.bookmarks[0]);
    assert_eq!(updated.bookmarks[1].id, first.to_string());
    assert_eq!(updated.bookmarks[1].folder_id, Some(nested.to_string()));
    assert_eq!(updated.bookmarks[1].url, "https://example.invalid/path");
    assert_eq!(
        updated
            .folders
            .iter()
            .map(|entry| (entry.id.as_str(), entry.position))
            .collect::<Vec<_>>(),
        [
            (&*parent.to_string(), Some(1)),
            (&*empty.to_string(), Some(3)),
            (&*nested.to_string(), Some(2))
        ]
    );
    assert!(b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .is_err());
    assert_eq!(library(&mut a), source);
}

#[test]
fn profile_sync_bookmarks_rejects_stale_and_existing_ids_and_keeps_the_transfer_retriable() {
    let (mut a, mut b) = (Device::new(), Device::new());
    let id = Uuid::new_v4();
    let original = link(id, "原作品", "https://original.invalid/", None, 0);
    let source = save(&mut a, vec![], vec![original.clone()]);
    pair(&mut a, &mut b);
    let stale_send = a
        .request(json!({
            "kind": "previewBookmarkSend", "expectedRevision": source.revision, "bookmarkIds": [id],
        }))
        .unwrap();
    let mut updated = original.clone();
    updated.title = "新版本".into();
    save(&mut a, vec![], vec![updated]);
    assert!(a.approve(&stale_send, true).is_err());
    let transfer = send_bookmarks(&mut a, &[id]);
    let pending = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    let existing = save(&mut b, vec![], vec![original]);
    assert!(approve_bookmarks(&mut b, &pending, &[id], true).is_err());
    assert_eq!(library(&mut b), existing);
    let pending = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    assert!(approve_bookmarks(&mut b, &pending, &[id], true).is_err());
    assert_eq!(library(&mut b), existing);
    save(&mut b, vec![], vec![]);
    let pending = b
        .request(json!({ "kind": "previewReceive", "transfer": transfer }))
        .unwrap();
    approve_bookmarks(&mut b, &pending, &[id], true).unwrap();
    assert_eq!(library(&mut b).bookmarks[0].title, "新版本");
}

#[path = "profile_sync_parent_reuse_tests.rs"]
mod parent_reuse;

#[path = "profile_sync_receive_selection_tests.rs"]
mod receive_selection;

#[path = "profile_sync_identity_tests.rs"]
mod identity_recovery;

#[path = "profile_sync_link_changes_tests.rs"]
mod link_changes;

#[test]
fn settings_versions_are_scoped_and_restore_only_reviewed_fields() {
    let (mut a, mut b) = (Device::new(), Device::new());
    pair(&mut a, &mut b);
    for (name, keep) in [("Synthetic/One", false), ("Synthetic/Two", true)] {
        a.store
            .set_user_agent(&a.profile.to_string(), Some(name))
            .unwrap();
        let send = a
            .request(json!({"kind":"previewSend","fields":["userAgent"]}))
            .unwrap();
        let transfer = a.approve(&send, true).unwrap();
        let pending = b
            .request(json!({"kind":"previewReceive","transfer":transfer["transfer"]}))
            .unwrap();
        b.request(json!({"kind":"approve","reviewId":pending["reviewId"],"fingerprint":pending["peerFingerprint"],
            "confirmed":true,"keepVersion":keep})).unwrap();
        assert_eq!(
            b.state()["settingHistory"].as_array().unwrap().len(),
            usize::from(keep)
        );
    }
    b.open();
    let state = b.state();
    let id = &state["settingHistory"][0]["id"];
    assert!(b
        .request(json!({"kind":"previewBookmarkHistory","snapshot":id}))
        .is_err());
    let restore = json!({"kind":"previewSettingHistory","snapshot":id});
    assert!(a.request(restore.clone()).is_err());
    let stale = b.request(restore.clone()).unwrap();
    b.store
        .set_user_agent(&b.profile.to_string(), Some("Synthetic/Three"))
        .unwrap();
    assert!(b.approve(&stale, true).is_err());
    let pending = b.request(restore.clone()).unwrap();
    assert_eq!(
        pending["preview"]["changes"],
        json!([{"field":"userAgent","current":"Synthetic/Three","value":"Synthetic/Two"}])
    );
    b.store
        .set_profile_overrides(
            &b.profile.to_string(),
            &super::super::profile_preferences::Overrides {
                search_engine: Some(super::super::SearchEngine::Google),
                vertical_tabs: Some(true),
            },
        )
        .unwrap();
    b.approve(&pending, true).unwrap();
    b.open();
    assert_eq!(b.settings()["userAgent"], "Synthetic/Two");
    assert_eq!(b.settings()["verticalTabs"], true);
    assert_eq!(b.state()["settingHistory"].as_array().unwrap().len(), 2);
    assert_eq!(b.state()["peerFingerprint"], state["peerFingerprint"]);
    let pending = b.request(restore.clone()).unwrap();
    b.store
        .0
        .execute("UPDATE browser_sync_setting_history SET payload=x'00'", [])
        .unwrap();
    assert!(b.approve(&pending, true).is_err());
    assert!(b.request(restore).is_err());
    let revoke = b.request(json!({"kind":"previewRevoke"})).unwrap();
    b.approve(&revoke, true).unwrap();
    assert!(b.store.setting_history(b.profile).unwrap().is_empty());
}
