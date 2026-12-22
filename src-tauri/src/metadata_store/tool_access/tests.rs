use super::*;
use std::path::PathBuf;

pub(super) fn fixture() -> PathBuf {
    let root = std::env::temp_dir().join(format!("zicode-tool-access-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    root
}

#[test]
fn persists_ids_across_connections_and_keeps_scopes_distinct() {
    let root = fixture();
    let path = root.join("metadata.sqlite3");
    {
        let mut first = MetadataStore::open(&path).unwrap();
        let mut second = MetadataStore::open(&path).unwrap();
        first
            .mutate_tool_access(
                "programming",
                "workspace",
                Mutation::FavoriteSet {
                    id: "plugin:open".into(),
                    enabled: true,
                },
            )
            .unwrap();
        second
            .mutate_tool_access(
                "programming",
                "workspace",
                Mutation::FavoriteSet {
                    id: "other:open".into(),
                    enabled: true,
                },
            )
            .unwrap();
        first
            .mutate_tool_access(
                "programming",
                "workspace",
                Mutation::RecentRecord {
                    id: "plugin:open".into(),
                },
            )
            .unwrap();
        first
            .mutate_tool_access(
                "programming",
                "workspace",
                Mutation::RecentRecord {
                    id: "plugin:open".into(),
                },
            )
            .unwrap();
    }
    let reopened = MetadataStore::open(&path).unwrap();
    let state = reopened
        .read_tool_access("programming", "workspace")
        .unwrap();
    assert_eq!(state.favorites, ["plugin:open", "other:open"]);
    assert_eq!(state.recent.len(), 1);
    assert!(state.recent[0].used_at > 0);
    assert_eq!(state.revision, 4);
    assert_eq!(
        reopened.read_tool_access("finance", "workspace").unwrap(),
        ToolAccess::default()
    );
    assert_eq!(
        reopened
            .read_tool_access("programming", "workspace-b")
            .unwrap(),
        ToolAccess::default()
    );
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn favorite_swap_preserves_hidden_entries_persists_and_rejects_a_stale_snapshot() {
    let root = fixture();
    let path = root.join("metadata.sqlite3");
    let mut main = MetadataStore::open(&path).unwrap();
    let mut peer = MetadataStore::open(&path).unwrap();
    let favorite = |id: &str, enabled| Mutation::FavoriteSet {
        id: id.into(),
        enabled,
    };
    for id in ["first", "hidden", "last", "extra"] {
        main.mutate_tool_access("scene", "workspace", favorite(id, true))
            .unwrap();
    }
    peer.mutate_tool_access("scene", "other", favorite("first", true))
        .unwrap();
    let reorder = || Mutation::FavoriteSwap {
        id: "last".into(),
        neighbor_id: "first".into(),
        revision: 4,
    };
    let reordered = main
        .mutate_tool_access("scene", "workspace", reorder())
        .unwrap();
    assert_eq!(reordered.favorites, ["last", "hidden", "first", "extra"]);
    assert_eq!(reordered.revision, 5);
    assert_eq!(
        peer.mutate_tool_access("scene", "workspace", reorder()),
        Err("tool_access_changed".into())
    );
    assert_eq!(
        peer.mutate_tool_access("scene", "workspace", favorite("hidden", false))
            .unwrap()
            .favorites,
        ["last", "first", "extra"]
    );
    drop(main);
    drop(peer);
    let reopened = MetadataStore::open(&path).unwrap();
    assert_eq!(
        reopened
            .read_tool_access("scene", "workspace")
            .unwrap()
            .favorites,
        ["last", "first", "extra"]
    );
    assert_eq!(
        reopened
            .read_tool_access("scene", "other")
            .unwrap()
            .favorites,
        ["first"]
    );
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn bounds_recent_history_and_clear_preserves_favorites() {
    let root = fixture();
    let mut store = MetadataStore::open(&root.join("metadata.sqlite3")).unwrap();
    store
        .mutate_tool_access(
            "s",
            "w",
            Mutation::FavoriteSet {
                id: "removed-plugin:open".into(),
                enabled: true,
            },
        )
        .unwrap();
    for index in 0..50 {
        store
            .mutate_tool_access(
                "s",
                "w",
                Mutation::RecentRecord {
                    id: format!("tool-{index}"),
                },
            )
            .unwrap();
    }
    let state = store.read_tool_access("s", "w").unwrap();
    assert_eq!(state.recent.len(), MAX_RECENT);
    assert_eq!(state.recent[0].id, "tool-49");
    let cleared = store
        .mutate_tool_access("s", "w", Mutation::RecentClear { revision: None })
        .unwrap();
    assert!(cleared.recent.is_empty());
    assert_eq!(cleared.favorites, ["removed-plugin:open"]);
    assert!(store
        .mutate_tool_access(
            "s",
            "w",
            Mutation::FavoriteSet {
                id: "x\n".into(),
                enabled: true
            }
        )
        .is_err());
    assert_eq!(store.read_tool_access("s", "w").unwrap(), cleared);
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn recent_cleanup_is_scoped_and_persists_without_touching_favorites() {
    let root = fixture();
    let path = root.join("metadata.sqlite3");
    let mut store = MetadataStore::open(&path).unwrap();
    store
        .mutate_tool_access(
            "s",
            "w",
            Mutation::FavoriteSet {
                id: "tool-1".into(),
                enabled: true,
            },
        )
        .unwrap();
    for (scene, workspace, id) in [
        ("s", "w", "tool-1"),
        ("s", "w", "tool-2"),
        ("s", "peer", "tool-1"),
        ("peer", "w", "tool-1"),
    ] {
        store
            .mutate_tool_access(scene, workspace, Mutation::RecentRecord { id: id.into() })
            .unwrap();
    }
    let removed = store
        .mutate_tool_access(
            "s",
            "w",
            Mutation::RecentRemove {
                id: "tool-1".into(),
            },
        )
        .unwrap();
    assert_eq!(removed.recent[0].id, "tool-2");
    assert_eq!(removed.recent.len(), 1);
    assert_eq!(removed.favorites, ["tool-1"]);
    drop(store);

    let mut reopened = MetadataStore::open(&path).unwrap();
    assert_eq!(reopened.read_tool_access("s", "w").unwrap(), removed);
    assert_eq!(
        reopened.mutate_tool_access(
            "s",
            "w",
            Mutation::RecentClear {
                revision: Some(removed.revision - 1)
            }
        ),
        Err("tool_access_changed".into()),
    );
    reopened
        .mutate_tool_access(
            "s",
            "w",
            Mutation::RecentClear {
                revision: Some(removed.revision),
            },
        )
        .unwrap();
    drop(reopened);

    let reopened = MetadataStore::open(&path).unwrap();
    let current = reopened.read_tool_access("s", "w").unwrap();
    assert!(current.recent.is_empty());
    assert_eq!(current.favorites, ["tool-1"]);
    assert_eq!(
        reopened.read_tool_access("s", "peer").unwrap().recent[0].id,
        "tool-1"
    );
    assert_eq!(
        reopened.read_tool_access("peer", "w").unwrap().recent[0].id,
        "tool-1"
    );
    drop(reopened);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]

fn rejects_corruption_without_overwriting_it_or_accepting_payload_fields() {
    let root = fixture();
    let mut store = MetadataStore::open(&root.join("metadata.sqlite3")).unwrap();
    let key = scope_key("s", "w").unwrap();
    store
        .connection
        .execute(
            "INSERT INTO preferences(key,value_json) VALUES (?1,?2)",
            params![key, "invalid"],
        )
        .unwrap();
    assert!(store
        .mutate_tool_access("s", "w", Mutation::RecentClear { revision: None })
        .is_err());
    let raw: String = store
        .connection
        .query_row(
            "SELECT value_json FROM preferences WHERE key=?1",
            [&key],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(raw, "invalid");
    assert!(serde_json::from_str::<Mutation>(
        r#"{"kind":"recentRecord","id":"tool","input":"private"}"#
    )
    .is_err());
    assert_ne!(
        scope_key("a:b", "c").unwrap(),
        scope_key("a", "b:c").unwrap()
    );
    drop(store);
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn removing_an_unavailable_favorite_requires_current_access_revision() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("metadata.sqlite3");
    let [first, removed, last] = ["first", "removed", "last"];
    let remove = |revision| Mutation::FavoriteRemoveUnavailable {
        id: removed.into(), revision, catalog_revision: "checked by Host".into(),
    };
    let mut store = MetadataStore::open(&file).unwrap();
    for id in [first, removed, last] {
        store.mutate_tool_access("scene", "a", Mutation::FavoriteSet { id: id.into(), enabled: true }).unwrap();
    }
    store.mutate_tool_access("scene", "b", Mutation::FavoriteSet { id: removed.into(), enabled: true }).unwrap();
    let original = store.read_tool_access("scene", "a").unwrap();
    assert_eq!(store.mutate_tool_access("scene", "a", remove(original.revision - 1)).unwrap_err(), "tool_access_changed");
    assert_eq!(store.read_tool_access("scene", "a").unwrap(), original);
    let current = store.mutate_tool_access("scene", "a", remove(original.revision)).unwrap();
    assert_eq!(current.favorites, [first, last]);
    assert_eq!(store.mutate_tool_access("scene", "a", remove(current.revision)).unwrap_err(), "tool_access_changed");
    drop(store);
    let reopened = MetadataStore::open(&file).unwrap();
    assert_eq!(reopened.read_tool_access("scene", "a").unwrap(), current);
    assert_eq!(reopened.read_tool_access("scene", "b").unwrap().favorites, [removed]);
}
