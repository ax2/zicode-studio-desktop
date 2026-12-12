use super::{save_capture, CaptureNoteRequest, CapturedPage};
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
async fn web_imports_enforce_scene_permissions_and_preserve_saved_captures() {
    if !enter_isolated_host_test() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let public = temp.path().join("public");
    fs::create_dir(&public).unwrap();
    fs::write(public.join("index.html"), "Notes capture fixture").unwrap();
    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start(public, NativePiManager::new(4), auth)
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let base = host.origin();
    let book: Value = client
        .post(format!("{base}/v2/notes/notebooks"))
        .json(&json!({"workspaceId": workspace, "sceneId":"programming", "title":"网页摘录"}))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let book_id = book["notebook"]["id"].as_str().unwrap();
    let request = json!({
        "workspaceId":workspace, "sceneId":"programming", "notebookId":book_id,
        "url":"http://127.0.0.1/", "title":"  剪藏  ", "tags":["example"]
    });
    let grant = |permission, granted| {
        host.state
            .plugins
            .lock()
            .unwrap()
            .set_permission("programming", "com.zicode.notes", permission, granted)
            .unwrap();
    };
    let check_routes = |code: &'static str| {
        let client = &client;
        let request = &request;
        let base = &base;
        async move {
            for path in ["capture", "capture-preview"] {
                let url = format!("{base}/v2/notes/{path}");
                assert_eq!(
                    client.get(&url).send().await.unwrap().status(),
                    reqwest::StatusCode::METHOD_NOT_ALLOWED
                );
                let response = client.post(&url).json(request).send().await.unwrap();
                assert_eq!(response.status(), reqwest::StatusCode::FORBIDDEN);
                assert_eq!(
                    response.json::<Value>().await.unwrap()["error"]["code"],
                    code
                );
            }
        }
    };
    grant("network.fetch", false);
    check_routes("permission_denied").await;
    grant("network.fetch", true);
    check_routes("capture_blocked").await;

    // Supply a page at the post-fetch boundary without contacting a public site.
    let save = || {
        let mut form: CaptureNoteRequest = serde_json::from_value(request.clone()).unwrap();
        form.url = "https://example.org/original".into();
        save_capture(
            &host.state,
            form,
            CapturedPage {
                title: "Original title".into(),
                markdown: "# Captured page".into(),
                final_url: "https://example.org/article".into(),
                author: Some("Author".into()),
                published_at: None,
                site_name: None,
                image: None,
            },
        )
        .unwrap()
        .0
    };
    let saved = save();
    assert_eq!(saved["duplicate"], false);
    let duplicate = save();
    assert_eq!(duplicate["duplicate"], true);
    assert_eq!(duplicate["note"]["id"], saved["note"]["id"]);
    grant("network.fetch", false);
    check_routes("permission_denied").await;
    let snapshot: Value = client
        .get(format!(
            "{base}/v2/notes?workspaceId={workspace}&sceneId=programming"
        ))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let notes = snapshot["snapshot"]["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0]["id"], saved["note"]["id"]);
    assert_eq!(notes[0]["title"], "剪藏");
    assert_eq!(notes[0]["tags"], json!(["example", "web-clip"]));
    assert_eq!(notes[0]["source"]["url"], "https://example.org/article");
    assert_eq!(notes[0]["source"]["author"], "Author");
    grant("storage.plugin", false);
    check_routes("plugin_not_enabled").await;
    host.stop_and_wait().await.unwrap();
}
