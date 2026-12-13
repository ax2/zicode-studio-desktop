use super::MAX_ATTACHMENT_HTTP_BODY_BYTES;
use crate::{
    host_server::{enter_isolated_host_test, HostServer},
    metadata_store::MetadataStore,
    native_pi_manager::NativePiManager,
    remote_auth::RemoteAuth,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::StatusCode;
use serde_json::{json, Value};
use std::{
    fs,
    sync::{Arc, Mutex},
};

#[tokio::test]
async fn attachment_routes_enforce_storage_limits_and_recheck_grants() {
    if !enter_isolated_host_test() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let public = temp.path().join("public");
    fs::create_dir(&public).unwrap();
    fs::write(public.join("index.html"), "Notes attachment fixture").unwrap();
    let metadata = MetadataStore::open(&temp.path().join("metadata.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start(public, NativePiManager::new(4), auth)
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let (book, note) = {
        let vault = host.notes_vault().unwrap().scoped(workspace).unwrap();
        let book = vault.create_notebook("本地笔记", None, None).unwrap();
        let note = vault
            .create_note(&book.id, "附件", "正文", vec![], None, None)
            .unwrap();
        (book.id, note.summary.id)
    };
    let upload_url = format!("{}/v2/notes/attachments", host.origin());
    let upload = |mime: &str, data: &str| {
        client.post(&upload_url).json(&json!({
            "workspaceId":workspace, "sceneId":"programming",
            "notebookId":book,"noteId":note,
            "fileName":"附件.md","mimeType":mime,"dataBase64":data,
        }))
    };
    let content = "# 标题\n原始内容\n".as_bytes();
    let encoded = STANDARD.encode(content);
    let saved: Value = upload("text/plain", &encoded)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let id = saved["attachment"]["id"].as_str().unwrap();
    let read = |scope: &str, attachment: &str| {
        client
            .get(format!("{}/v2/notes/attachment", host.origin()))
            .query(&[
                ("workspaceId", scope),
                ("sceneId", "programming"),
                ("notebookId", book.as_str()),
                ("noteId", note.as_str()),
                ("attachmentId", attachment),
            ])
    };
    let response = read(workspace, id)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap();
    assert_eq!(response.headers()["content-type"], "text/markdown");
    assert_eq!(response.headers()["x-content-type-options"], "nosniff");
    assert_eq!(
        response.headers()["content-security-policy"],
        "default-src 'none'; sandbox"
    );
    assert_eq!(response.bytes().await.unwrap().as_ref(), content);
    let wrong_scope = read("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", id)
        .send()
        .await
        .unwrap();
    assert_eq!(wrong_scope.status(), StatusCode::NOT_FOUND);
    let missing = read(workspace, &format!("{}.md", uuid::Uuid::new_v4()))
        .send()
        .await
        .unwrap();
    assert_eq!(missing.status(), StatusCode::NOT_FOUND);
    assert_eq!(
        missing.json::<Value>().await.unwrap()["error"]["code"],
        "attachment_not_found"
    );
    for invalid in [
        upload("image/png", &encoded),
        upload("text/plain", "!"),
        read(workspace, "bad-id"),
    ] {
        let response = invalid.send().await.unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "invalid_parameters"
        );
    }
    let over_limit = STANDARD.encode(vec![0; 5 * 1024 * 1024 + 1]);
    let too_large = upload("text/plain", &over_limit).send().await.unwrap();
    assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(
        too_large.json::<Value>().await.unwrap()["error"]["code"],
        "payload_too_large"
    );
    let too_large = client
        .post(&upload_url)
        .header("content-type", "application/json")
        .body(vec![b' '; MAX_ATTACHMENT_HTTP_BODY_BYTES + 1])
        .send()
        .await
        .unwrap();
    assert_eq!(too_large.status(), StatusCode::PAYLOAD_TOO_LARGE);
    host.state
        .plugins
        .lock()
        .unwrap()
        .set_permission("programming", "com.zicode.notes", "storage.plugin", false)
        .unwrap();
    for request in [read(workspace, id), upload("text/plain", &encoded)] {
        let response = request.send().await.unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        assert_eq!(
            response.json::<Value>().await.unwrap()["error"]["code"],
            "plugin_not_enabled"
        );
    }
    {
        let vault = host.notes_vault().unwrap().scoped(workspace).unwrap();
        let backup = vault.export_notebook(&book).unwrap();
        assert_eq!(backup.attachments.len(), 1);
        assert_eq!(backup.attachments[0].data_base64, encoded);
    }
    host.stop_and_wait().await.unwrap();
}
