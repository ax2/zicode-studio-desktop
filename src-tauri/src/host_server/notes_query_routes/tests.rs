use crate::{
    host_server::{enter_isolated_host_test, HostServer},
    metadata_store::MetadataStore,
    native_pi_manager::NativePiManager,
    remote_auth::RemoteAuth,
};
use serde_json::{json, Value};
use std::{
    fs,
    sync::{Arc, Mutex},
};

#[tokio::test]
async fn link_targets_require_an_indexed_authorized_workspace_query() {
    if !enter_isolated_host_test() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let public = temp.path().join("public");
    fs::create_dir(&public).unwrap();
    fs::write(public.join("index.html"), "Notes query fixture").unwrap();
    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start(public, NativePiManager::new(4), auth)
        .await
        .unwrap();
    let workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    let seed = |id: &str, title: &str| {
        let scoped = host.state.notes.lock().unwrap().scoped(id).unwrap();
        let book = scoped.create_notebook("Book", None, None).unwrap();
        scoped
            .create_note(&book.id, title, "hidden body", vec![], None, None)
            .unwrap()
            .summary
    };
    let current = seed(workspace, "My title");
    seed(other, "Other workspace");

    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let url = format!(
        "{}/v2/notes?workspaceId={workspace}&sceneId=programming&query=absent",
        host.origin()
    );
    for suffix in ["", "&includeTagIndex=false", "&includeTagIndex=true"] {
        let data: Value = client
            .get(format!("{url}{suffix}"))
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let snapshot = &data["snapshot"];
        assert_eq!(snapshot["notes"], json!([]));
        if suffix == "&includeTagIndex=true" {
            assert_eq!(
                snapshot["linkTargets"],
                json!([{"id": current.id, "notebookId": current.notebook_id, "title": "My title"}])
            );
        } else {
            assert!(snapshot.get("linkTargets").is_none());
        }
        assert!(!data.to_string().contains("hidden body"));
        assert!(!data.to_string().contains("Other workspace"));
    }
    host.state
        .plugins
        .lock()
        .unwrap()
        .set_permission("programming", "com.zicode.notes", "storage.plugin", false)
        .unwrap();
    let denied = client
        .get(format!("{url}&includeTagIndex=true"))
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), reqwest::StatusCode::FORBIDDEN);
    let data = denied.json::<Value>().await.unwrap();
    // Revoking required storage disables Notes before the permission check.
    assert_eq!(data["error"]["code"], "plugin_not_enabled");
    assert!(data.get("snapshot").is_none());
    let response = data.to_string();
    for private in ["linkTargets", "My title", "Other workspace", "hidden body"] {
        assert!(!response.contains(private));
    }
    host.stop_and_wait().await.unwrap();
}
