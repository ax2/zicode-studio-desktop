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
