use super::*;
use crate::{
    host_server::{enter_isolated_host_test, HostMode, HostServer},
    metadata_store::MetadataStore,
    remote_auth::RemoteAuth,
    NativePiManager,
};
use serde_json::json;
use std::{collections::HashMap, fs, sync::Mutex};

const FIRST: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const SECOND: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

fn payload(workspace: &str, action: Value) -> Value {
    json!({ "sceneId": "programming", "workspaceId": workspace, "action": action })
}

async fn request(
    client: &reqwest::Client,
    host: &HostServer,
    body: Value,
    status: StatusCode,
    authorized: bool,
) -> Value {
    let has_legacy = ["recent", "pinned"].into_iter().any(|list| {
        body["legacy"][list]
            .as_array()
            .is_some_and(|values| !values.is_empty())
    });
    let mut request = client.post(format!("{}{PATH}", host.origin())).json(&body);
    if authorized {
        request = request.header("x-zicode-desktop-token", host.desktop_token());
    }
    let response = request.send().await.unwrap();
    let actual = response.status();
    let reply: Value = response.json().await.unwrap();
    assert_eq!(actual, status, "{reply}");
    if status == StatusCode::OK {
        assert_eq!(reply["legacyAccepted"], json!(has_legacy));
        return reply["shortcuts"].clone();
    }
    reply
}

#[tokio::test]
async fn notes_shortcut_routes_share_atomic_scope_across_two_host_ports() {
    if !enter_isolated_host_test() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let public = temp.path().join("public");
    let first = temp.path().join("one");
    let second = temp.path().join("two");
    for directory in [&public, &first, &second] {
        fs::create_dir(directory).unwrap();
    }
    fs::write(
        public.join("index.html"),
        "<p>Local Notes shortcut fixture</p>",
    )
    .unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(
        MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap(),
    )))));
    let roots = HashMap::from([(FIRST.into(), first), (SECOND.into(), second)]);
    let start = || {
        HostServer::start_with_mode(
            public.clone(),
            NativePiManager::new(4),
            auth.clone(),
            roots.clone(),
            HostMode::IsolatedDesktop,
        )
    };
    let one = start().await.unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let original = json!({ "id": "same-name-fixture", "notebookId": "notebook-a" });
    let copy = json!({ "id": "same-name-fixture", "notebookId": "notebook-b" });
    let moved = json!({ "id": "same-name-fixture", "notebookId": "notebook-c" });
    let empty = json!({ "version": 1, "pinned": [], "recent": [] });
    let read = payload(FIRST, json!({ "kind": "read" }));
    let mut legacy = read.clone();
    legacy["legacy"] = json!({ "version": 1, "recent": [original], "pinned": [original] });
    let blocked = request(&client, &one, legacy.clone(), StatusCode::FORBIDDEN, false).await;
    assert_eq!(blocked["error"]["code"], "desktop_only");
    assert_eq!(
        request(&client, &one, read.clone(), StatusCode::OK, true).await,
        empty
    );

    let mut empty_legacy = read.clone();
    empty_legacy["legacy"] = empty.clone();
    assert_eq!(
        request(&client, &one, empty_legacy, StatusCode::OK, true).await,
        empty
    );
    let initial = request(&client, &one, legacy.clone(), StatusCode::OK, true).await;
    assert_eq!(initial["pinned"], json!([original]));
    assert_eq!(initial["recent"], json!([original]));

    let two = start().await.unwrap();
    assert_ne!(one.origin(), two.origin());
    let snapshot = request(&client, &two, read.clone(), StatusCode::OK, true).await;
    assert_eq!(snapshot, initial);
    let on_one = payload(
        FIRST,
        json!({ "kind": "toggle", "note": copy, "pinned": true }),
    );
    let on_two = payload(
        FIRST,
        json!({ "kind": "move", "note": original, "targetNotebookId": "notebook-c" }),
    );
    tokio::join!(
        request(&client, &one, on_one, StatusCode::OK, true),
        request(&client, &two, on_two, StatusCode::OK, true),
    );
    let combined = request(&client, &two, legacy.clone(), StatusCode::OK, true).await;
    assert_eq!(combined["pinned"], json!([copy, moved]));
    assert_eq!(combined["recent"], json!([moved]));
    assert_eq!(
        request(
            &client,
            &two,
            payload(SECOND, json!({ "kind": "read" })),
            StatusCode::OK,
            true
        )
        .await,
        empty
    );
    // After suppressing A on a new origin, migrate a different notebook's
    // legacy reference to the same note ID without resurrecting A.
    for pinned in [true, false] {
        request(
            &client,
            &two,
            payload(
                SECOND,
                json!({ "kind": "toggle", "note": original, "pinned": pinned }),
            ),
            StatusCode::OK,
            true,
        )
        .await;
    }
    let mut other_legacy = payload(SECOND, json!({ "kind": "read" }));
    other_legacy["legacy"] = json!({ "version": 1, "recent": [], "pinned": [original, copy] });
    let recovered = request(&client, &one, other_legacy.clone(), StatusCode::OK, true).await;
    assert_eq!(recovered["pinned"], json!([copy]));
    assert_eq!(
        request(&client, &two, other_legacy, StatusCode::OK, true).await,
        recovered
    );

    let unknown = request(
        &client,
        &two,
        payload("unknown", json!({ "kind": "read" })),
        StatusCode::NOT_FOUND,
        true,
    )
    .await;
    assert_eq!(unknown["error"]["code"], "workspace_not_found");
    request(
        &client,
        &two,
        payload(FIRST, json!({ "kind": "clear", "list": "pinned" })),
        StatusCode::OK,
        true,
    )
    .await;
    let cleared = request(&client, &one, legacy, StatusCode::OK, true).await;
    assert_eq!(cleared["pinned"], json!([]));
    assert_eq!(cleared["recent"], json!([moved]));
}

#[test]
fn notes_shortcuts_migrate_only_an_accessible_list_and_preserve_a_previous_clear() {
    let temp = tempfile::tempdir().unwrap();
    let database = temp.path().join("shortcuts.sqlite3");
    let reference = json!({ "id": "note", "notebookId": "notebook" });
    let read = payload(FIRST, json!({ "kind": "read" }));
    let mut cleared = payload(FIRST, json!({ "kind": "clear", "list": "pinned" }));
    let run = |value: Value| {
        serde_json::to_value(update(&database, serde_json::from_value(value).unwrap()).unwrap())
            .unwrap()
    };
    run(read.clone());
    run(cleared.clone());
    cleared["action"] = json!({ "kind": "read" });
    cleared["legacy"] = json!({ "version": 1, "recent": [reference], "pinned": [reference] });
    assert_eq!(
        run(cleared),
        json!({ "version": 1, "recent": [reference], "pinned": [] })
    );
    let mut other = read;
    other["sceneId"] = json!("other-scene");
    assert_eq!(
        run(other),
        json!({ "version": 1, "recent": [], "pinned": [] })
    );
}
