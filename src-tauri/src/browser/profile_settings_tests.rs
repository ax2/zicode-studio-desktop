use super::*;
use crate::browser_store::{SearchEngine, StartupMode};
use serde_json::json;

fn call(store: &Store, request: Value) -> Result<Value, String> {
    store.portable_settings(serde_json::from_value(request).map_err(|error| error.to_string())?)
}

fn export(store: &Store, profile: &str) -> Value {
    call(store, json!({ "kind": "export", "profileId": profile })).unwrap()
}

fn legacy_backup(user_agent: Option<&str>) -> Value {
    json!({
        "format": "zicode-browser-profile-settings",
        "schemaVersion": 1,
        "settings": { "userAgent": user_agent }
    })
}

fn preview(store: &Store, profile: &str, backup: &Value) -> Result<Value, String> {
    call(
        store,
        json!({
            "kind": "preview", "profileId": profile, "backup": backup.to_string()
        }),
    )
}

fn apply(store: &Store, profile: &str, preview: &Value, confirmed: bool) -> Result<Value, String> {
    call(
        store,
        json!({
            "kind": "apply", "profileId": profile, "preview": preview, "confirmed": confirmed
        }),
    )
}

#[test]
fn portable_settings_use_only_the_reviewed_profile_and_survive_reopen() {
    let temporary = tempfile::tempdir().unwrap();
    let store = Store::open(temporary.path()).unwrap();
    let source = store.state("primary").unwrap().profile_id;
    let target = store.add_profile("Test profile").unwrap();
    store.bind_profile("target-window", &target).unwrap();
    store.set_startup(StartupMode::Workspace).unwrap();
    store.set_search_engine(SearchEngine::Baidu).unwrap();
    store.set_vertical_tabs(true).unwrap();
    store
        .set_window_search_engine("primary", SearchEngine::Google)
        .unwrap();
    store.set_window_vertical_tabs("primary", false).unwrap();
    store
        .set_user_agent(&source, Some("Fixture/Source"))
        .unwrap();
    store
        .set_user_agent(&target, Some("Fixture/Target"))
        .unwrap();
    let proxy = crate::browser::proxy_endpoint::HttpProxy::parse("http://127.0.0.1:3128").unwrap();
    store.set_http_proxy(&target, Some(&proxy)).unwrap();

    let backup = export(&store, &source);
    assert_eq!(
        backup,
        json!({
            "format": "zicode-browser-profile-settings",
            "schemaVersion": 2,
            "settings": { "userAgent": "Fixture/Source", "searchEngine": "google", "verticalTabs": false }
        })
    );
    let review = preview(&store, &target, &backup).unwrap();
    assert_eq!(
        review,
        json!({
            "profileId": target,
            "current": { "userAgent": "Fixture/Target", "searchEngine": null, "verticalTabs": null },
            "replacement": { "userAgent": "Fixture/Source", "searchEngine": "google", "verticalTabs": false },
            "inherited": { "searchEngine": "baidu", "verticalTabs": true }
        })
    );
    assert_eq!(
        store.user_agent(&target).unwrap().as_deref(),
        Some("Fixture/Target")
    );
    assert!(apply(&store, &target, &review, false).is_err());
    assert!(apply(&store, &source, &review, true).is_err());
    assert_eq!(
        store.user_agent(&target).unwrap().as_deref(),
        Some("Fixture/Target")
    );

    assert_eq!(
        apply(&store, &target, &review, true).unwrap()["changed"],
        true
    );
    assert_eq!(
        apply(&store, &target, &review, true).unwrap()["changed"],
        false
    );
    drop(store);
    let store = Store::open(temporary.path()).unwrap();
    let state = store.state("target-window").unwrap();
    assert_eq!(state.profile_id, target);
    assert_eq!(export(&store, &target), backup);
    assert_eq!(export(&store, &source), backup);
    assert_eq!(state.startup_mode, StartupMode::Workspace);
    assert_eq!(state.search_engine, SearchEngine::Google);
    assert!(!state.vertical_tabs);
    assert_eq!(store.search_engine().unwrap(), SearchEngine::Baidu);
    assert_eq!(
        store.http_proxy(&target).unwrap().unwrap().address(),
        proxy.address()
    );
}

#[test]
fn restore_rejects_unrecognized_fields_and_does_not_reset_a_missing_setting() {
    let store = Store::memory().unwrap();
    let target = store.state("primary").unwrap().profile_id;
    store
        .set_user_agent(&target, Some("Fixture/Saved"))
        .unwrap();
    let backup = export(&store, &target);
    for field in [
        "cookies",
        "passwords",
        "proxy",
        "history",
        "downloads",
        "startupMode",
    ] {
        let mut extra = backup.clone();
        extra["settings"][field] = json!("should not be portable");
        assert!(preview(&store, &target, &extra).is_err(), "{field}");
    }
    let mut envelope = backup.clone();
    envelope["bookmarks"] = json!([]);
    assert!(preview(&store, &target, &envelope).is_err());
    let mut newer = backup.clone();
    newer["schemaVersion"] = json!(3);
    assert!(preview(&store, &target, &newer)
        .unwrap_err()
        .contains("version"));
    let mut missing = backup.clone();
    missing["settings"] = json!({});
    assert!(preview(&store, &target, &missing).is_err());
    let mut invalid = backup.clone();
    invalid["settings"]["userAgent"] = json!("invalid\nheader");
    assert!(preview(&store, &target, &invalid).is_err());
    assert!(preview(&store, "../unknown", &backup).is_err());
    assert!(preview(&store, &uuid::Uuid::new_v4().to_string(), &backup).is_err());

    for text in [
        "{".to_string(),
        " ".repeat(MAX_BACKUP_BYTES + 1),
        backup.to_string().replace(
            "\"userAgent\":\"Fixture/Saved\"",
            "\"userAgent\":null,\"userAgent\":\"Fixture/Tampered\"",
        ),
    ] {
        assert!(call(
            &store,
            json!({
                "kind": "preview", "profileId": target, "backup": text
            })
        )
        .is_err());
    }
    assert_eq!(export(&store, &target), backup);
}

#[test]
fn old_global_values_are_inherited_until_the_windows_own_profile_changes() {
    let temporary = tempfile::tempdir().unwrap();
    let store = Store::open(temporary.path()).unwrap();
    let primary = store.state("primary").unwrap().profile_id;
    let named = store.add_profile("Named").unwrap();
    store.bind_profile("named-first", &named).unwrap();
    store.bind_profile("named-second", &named).unwrap();
    store.set_startup(StartupMode::Workspace).unwrap();
    store.set_search_engine(SearchEngine::Baidu).unwrap();
    store.set_vertical_tabs(true).unwrap();
    store
        .0
        .execute("DROP TABLE browser_profile_preferences", [])
        .unwrap();
    drop(store);

    let store = Store::open(temporary.path()).unwrap();
    let inherited = export(&store, &named);
    assert_eq!(inherited["settings"]["searchEngine"], Value::Null);
    assert_eq!(inherited["settings"]["verticalTabs"], Value::Null);
    for owner in [
        "primary",
        "primary-other-window",
        "named-first",
        "named-second",
    ] {
        let state = store.state(owner).unwrap();
        assert_eq!(state.search_engine, SearchEngine::Baidu);
        assert!(state.vertical_tabs);
    }

    store
        .set_window_search_engine("named-first", SearchEngine::DuckDuckGo)
        .unwrap();
    store
        .set_window_vertical_tabs("named-second", false)
        .unwrap();
    store
        .set_window_search_engine("primary", SearchEngine::Google)
        .unwrap();
    store.set_window_vertical_tabs("primary", false).unwrap();
    let old = legacy_backup(Some("Fixture/Legacy"));
    let review = preview(&store, &named, &old).unwrap();
    assert_eq!(review["current"], json!({ "userAgent": null }));
    apply(&store, &named, &review, true).unwrap();
    drop(store);

    let store = Store::open(temporary.path()).unwrap();
    let primary_state = store.state("primary-other-window").unwrap();
    assert_eq!(primary_state.profile_id, primary);
    assert_eq!(primary_state.search_engine, SearchEngine::Google);
    assert!(!primary_state.vertical_tabs);
    for owner in ["named-first", "named-second"] {
        let state = store.state(owner).unwrap();
        assert_eq!(state.search_engine, SearchEngine::DuckDuckGo);
        assert!(!state.vertical_tabs);
    }
    assert_eq!(
        store.user_agent(&named).unwrap().as_deref(),
        Some("Fixture/Legacy")
    );
    assert_eq!(store.search_engine().unwrap(), SearchEngine::Baidu);
    assert_eq!(store.startup_mode().unwrap(), StartupMode::Workspace);

    let inherit_review = preview(&store, &named, &inherited).unwrap();
    assert!(
        apply(&store, &named, &inherit_review, true).unwrap()["changed"]
            .as_bool()
            .unwrap()
    );
    let state = store.state("named-first").unwrap();
    assert_eq!(state.search_engine, SearchEngine::Baidu);
    assert!(state.vertical_tabs);
    assert_eq!(store.user_agent(&named).unwrap(), None);
    assert_eq!(
        store.state("primary").unwrap().search_engine,
        SearchEngine::Google
    );
}

#[test]
fn stale_and_failed_v2_restore_are_atomic_across_settings_tables() {
    let temporary = tempfile::tempdir().unwrap();
    let store = Store::open(temporary.path()).unwrap();
    let profile = store.state("primary").unwrap().profile_id;
    let backup = json!({
        "format": "zicode-browser-profile-settings",
        "schemaVersion": 2,
        "settings": { "userAgent": "Fixture/New", "searchEngine": "google", "verticalTabs": true }
    });
    let stale = preview(&store, &profile, &backup).unwrap();
    Store::open(temporary.path())
        .unwrap()
        .set_window_search_engine("primary", SearchEngine::DuckDuckGo)
        .unwrap();
    assert!(apply(&store, &profile, &stale, true)
        .unwrap_err()
        .contains("changed"));
    let before = export(&store, &profile);
    let review = preview(&store, &profile, &backup).unwrap();
    store
        .0
        .execute_batch(
            "CREATE TRIGGER test_fail_preferences BEFORE INSERT ON browser_profile_preferences
         BEGIN SELECT RAISE(ABORT, 'test preferences write failed'); END;",
        )
        .unwrap();
    assert!(apply(&store, &profile, &review, true).is_err());
    assert_eq!(export(&store, &profile), before);
    store
        .0
        .execute_batch("DROP TRIGGER test_fail_preferences;")
        .unwrap();
    assert_eq!(
        apply(&store, &profile, &review, true).unwrap()["changed"],
        true
    );
    assert_eq!(export(&store, &profile), backup);

    let mut wrong_shape = legacy_backup(None);
    wrong_shape["schemaVersion"] = json!(2);
    assert!(preview(&store, &profile, &wrong_shape).is_err());
    let mut wrong_engine = backup.clone();
    wrong_engine["settings"]["searchEngine"] = json!("unknown");
    assert!(preview(&store, &profile, &wrong_engine).is_err());
    let mut wrong_layout = backup.clone();
    wrong_layout["settings"]["verticalTabs"] = json!(0);
    assert!(preview(&store, &profile, &wrong_layout).is_err());
    let mut forged_review = review;
    forged_review["current"] = json!({ "userAgent": null });
    assert!(apply(&store, &profile, &forged_review, true).is_err());
}

#[test]
fn stale_or_failed_restore_leaves_previous_settings_and_explicit_null_can_reset() {
    let temporary = tempfile::tempdir().unwrap();
    let store = Store::open(temporary.path()).unwrap();
    let target = store.state("primary").unwrap().profile_id;
    let reset = export(&store, &target);
    assert_eq!(reset["settings"]["userAgent"], Value::Null);
    store
        .set_user_agent(&target, Some("Fixture/Before"))
        .unwrap();
    let stale = preview(&store, &target, &reset).unwrap();
    Store::open(temporary.path())
        .unwrap()
        .set_user_agent(&target, Some("Fixture/ChangedElsewhere"))
        .unwrap();
    assert!(apply(&store, &target, &stale, true)
        .unwrap_err()
        .contains("changed"));
    assert_eq!(
        store.user_agent(&target).unwrap().as_deref(),
        Some("Fixture/ChangedElsewhere")
    );

    let fresh = preview(&store, &target, &reset).unwrap();
    store
        .0
        .execute_batch(
            "CREATE TRIGGER test_fail_restore BEFORE DELETE ON browser_user_agents
         BEGIN SELECT RAISE(ABORT, 'test restore write failed'); END;",
        )
        .unwrap();
    assert!(apply(&store, &target, &fresh, true).is_err());
    assert_eq!(
        store.user_agent(&target).unwrap().as_deref(),
        Some("Fixture/ChangedElsewhere")
    );
    store
        .0
        .execute_batch("DROP TRIGGER test_fail_restore;")
        .unwrap();
    assert_eq!(
        apply(&store, &target, &fresh, true).unwrap()["changed"],
        true
    );
    assert_eq!(export(&store, &target), reset);
}
