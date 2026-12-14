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
async fn previews_and_confirms_notes_imports_through_the_host_api() {
    if !enter_isolated_host_test() {
        return;
    }
    let temp = tempfile::tempdir().unwrap();
    let public = temp.path().join("public");
    fs::create_dir_all(&public).unwrap();
    fs::write(public.join("index.html"), "ZiCode Studio Desktop").unwrap();
    let metadata = MetadataStore::open(&temp.path().join("picot.sqlite3")).unwrap();
    let auth = Arc::new(Mutex::new(RemoteAuth::new(Arc::new(Mutex::new(metadata)))));
    let host = HostServer::start(public, NativePiManager::new(32), auth)
        .await
        .unwrap();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let workspace = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    let base = host.origin();
    let notes_url = format!("{base}/v2/notes?workspaceId={workspace}&sceneId=programming");
    let upload_url =
        format!("{base}/v2/notes/import-folder?workspaceId={workspace}&sceneId=programming");
    let request = |files: &[(&str, &str)], digest: Option<&str>| {
        let mut body = String::new();
        for (path, content) in files {
            body.push_str(&format!("--notes-fixture\r\nContent-Disposition: form-data; name=\"{path}\"; filename=\"note.md\"\r\nContent-Type: application/octet-stream\r\n\r\n{content}\r\n"));
        }
        body.push_str("--notes-fixture--\r\n");
        let mut upload = client
            .post(&upload_url)
            .header(
                "content-type",
                "multipart/form-data; boundary=notes-fixture",
            )
            .body(body);
        if let Some(digest) = digest {
            upload = upload.query(&[("confirmedDigest", digest)]);
        }
        upload
    };
    let existing: Value = client
        .post(format!("{base}/v2/notes/notebooks"))
        .json(&json!({ "workspaceId": workspace, "sceneId": "programming", "title": "迁移" }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let original = [
        ("迁移/首页.md", "[[章节/第二篇]]"),
        ("迁移/章节/第二篇.md", "内容"),
    ];
    let preview: Value = request(&original, None)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(preview["preview"].as_array().unwrap().len(), 2);
    assert_eq!(preview["duplicateStrategy"], "newCopy");
    assert_eq!(preview["preview"][0]["title"], "迁移 (Imported)");
    assert_eq!(preview["preview"][0]["titleExists"], true);
    assert_eq!(preview["preview"][1]["titleExists"], false);
    let digest = preview["digest"].as_str().unwrap();
    let changed = [
        ("迁移/首页.md", "内容已被更改"),
        ("迁移/章节/第二篇.md", "内容"),
    ];
    let response = request(&changed, Some(digest)).send().await.unwrap();
    assert_eq!(response.status(), reqwest::StatusCode::BAD_REQUEST);

    let before: Value = client
        .get(&notes_url)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let before_notebooks = before["snapshot"]["notebooks"].as_array().unwrap();
    assert_eq!(before_notebooks.len(), 1);
    assert_eq!(before_notebooks[0]["id"], existing["notebook"]["id"]);

    let reordered = [original[1], original[0]];
    let imported: Value = request(&reordered, Some(digest))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let books = imported["notebooks"].as_array().unwrap();
    assert_eq!(books.len(), 2);
    assert_eq!(books[1]["parentId"], books[0]["id"]);
    let after: Value = client
        .get(&notes_url)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(after["snapshot"]["notes"].as_array().unwrap().len(), 2);

    let repeat: Value = request(&original, None)
        .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    for book in repeat["preview"].as_array().unwrap() {
        let conflict = &book["conflicts"][0];
        assert_eq!(conflict["sameTitle"], true);
        assert_eq!(conflict["sameContent"], true);
    }
    let skipped: Value = request(&original, repeat["digest"].as_str())
        .query(&[("duplicateStrategy", "skip")])
        .send().await.unwrap().error_for_status().unwrap().json().await.unwrap();
    assert_eq!(skipped["skippedNotes"], 2);
    assert_eq!(skipped["notebooks"], json!([]));


    let external_request = |name: &str| {
        client
            .post(format!("{base}/v2/notes/import-external"))
            .query(&[
                ("workspaceId", workspace),
                ("sceneId", "programming"),
                ("fileName", name),
            ])
            .body("External import body")
    };
    let external_preview: Value = external_request("portable.txt")
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        external_preview["preview"][0]["title"],
        "portable (Imported)"
    );
    assert_eq!(external_preview["preview"][0]["noteCount"], 1);
    let external_digest = external_preview["digest"].as_str().unwrap();
    let invalid = external_request("changed.txt")
        .query(&[("confirmedDigest", external_digest)])
        .send()
        .await
        .unwrap();
    assert_eq!(invalid.status(), reqwest::StatusCode::BAD_REQUEST);
    let before_confirmation: Value = client
        .get(&notes_url)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        before_confirmation["snapshot"]["notes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    host.state
        .plugins
        .lock()
        .unwrap()
        .set_permission("programming", "com.zicode.notes", "storage.plugin", false)
        .unwrap();
    let denied = external_request("portable.txt")
        .query(&[("confirmedDigest", external_digest)])
        .send()
        .await
        .unwrap();
    assert_eq!(denied.status(), reqwest::StatusCode::FORBIDDEN);
    assert_eq!(
        denied.json::<Value>().await.unwrap()["error"]["code"],
        "plugin_not_enabled"
    );
    {
        let mut plugins = host.state.plugins.lock().unwrap();
        plugins
            .set_permission("programming", "com.zicode.notes", "storage.plugin", true)
            .unwrap();
        plugins
            .set_enabled("programming", "com.zicode.notes", true)
            .unwrap();
    }

    let limit_probe = |bytes: usize| {
        client
            .post(format!("{base}/v2/notes/import-external"))
            .query(&[
                ("workspaceId", workspace),
                ("sceneId", "programming"),
                ("fileName", "limited.txt"),
            ])
            .header(reqwest::header::CONTENT_LENGTH, bytes.to_string())
            .body(vec![b'x'; bytes])
    };
    let note_too_large = limit_probe(2 * 1024 * 1024 + 1).send().await.unwrap();
    assert_eq!(
        note_too_large.status(),
        reqwest::StatusCode::PAYLOAD_TOO_LARGE
    );
    assert_eq!(
        note_too_large.json::<Value>().await.unwrap()["error"]["code"],
        "payload_too_large"
    );
    let http_too_large = limit_probe(70 * 1024 * 1024 + 1).send().await.unwrap();
    assert_eq!(
        http_too_large.status(),
        reqwest::StatusCode::PAYLOAD_TOO_LARGE
    );
    let unchanged: Value = client
        .get(&notes_url)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(unchanged["snapshot"]["notes"].as_array().unwrap().len(), 2);

    let external_import: Value = external_request("portable.txt")
        .query(&[("confirmedDigest", external_digest)])
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(external_import["notebooks"].as_array().unwrap().len(), 1);
    assert_eq!(
        external_import["notebooks"][0]["title"],
        "portable (Imported)"
    );

    let markdown: Value = client
        .post(format!("{base}/v2/notes/import-markdown"))
        .json(&json!({
            "workspaceId": workspace,
            "sceneId": "programming",
            "notebookId": existing["notebook"]["id"],
            "fileName": "direct.md",
            "markdown": "Direct Markdown body."
        }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(markdown["note"]["title"], "direct");
    assert_eq!(markdown["note"]["notebookId"], existing["notebook"]["id"]);
    assert_eq!(markdown["note"]["content"], "Direct Markdown body.");

    let target_id = existing["notebook"]["id"].as_str().unwrap();
    let foreign: Value = client
        .post(format!("{base}/v2/notes/notebooks"))
        .json(&json!({
            "workspaceId": "22222222-2222-4222-8222-222222222222",
            "sceneId": "programming",
            "title": "Another workspace"
        }))
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let foreign_id = foreign["notebook"]["id"].as_str().unwrap();
    let targets = external_preview["targetNotebooks"].as_array().unwrap();
    assert!(targets.iter().any(|book| book["id"] == target_id));
    assert!(targets.iter().all(|book| book["id"] != foreign_id));
    let not_confirmed = external_request("portable.txt")
        .query(&[("targetNotebookId", target_id)])
        .send()
        .await
        .unwrap();
    assert_eq!(not_confirmed.status(), reqwest::StatusCode::BAD_REQUEST);
    let changed_targeted = external_request("portable.txt")
        .body("Changed after review")
        .query(&[
            ("confirmedDigest", external_digest),
            ("targetNotebookId", target_id),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(changed_targeted.status(), reqwest::StatusCode::BAD_REQUEST);
    for invalid_target in [foreign_id, "cccccccc-cccc-4ccc-8ccc-cccccccccccc"] {
        let rejected = external_request("portable.txt")
            .query(&[
                ("confirmedDigest", external_digest),
                ("targetNotebookId", invalid_target),
            ])
            .send()
            .await
            .unwrap();
        assert_eq!(rejected.status(), reqwest::StatusCode::NOT_FOUND);
    }

    let backup: Value = client
        .get(format!("{base}/v2/notes/export"))
        .query(&[
            ("workspaceId", workspace),
            ("sceneId", "programming"),
            ("notebookId", target_id),
        ])
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let backup_file =
        || external_request("library.zicode-notes").body(backup["backup"].to_string());
    let backup_preview: Value = backup_file()
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(backup_preview.get("targetNotebooks").is_none());
    let wrong_backup_destination = backup_file()
        .query(&[
            (
                "confirmedDigest",
                backup_preview["digest"].as_str().unwrap(),
            ),
            ("targetNotebookId", target_id),
        ])
        .send()
        .await
        .unwrap();
    assert_eq!(
        wrong_backup_destination.status(),
        reqwest::StatusCode::BAD_REQUEST
    );

    for file_name in ["portable.txt", "direct.md", "long.Markdown"] {
        let preview: Value = external_request(file_name)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        let added: Value = external_request(file_name)
            .query(&[
                ("confirmedDigest", preview["digest"].as_str().unwrap()),
                ("targetNotebookId", target_id),
            ])
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json()
            .await
            .unwrap();
        assert_eq!(added["note"]["notebookId"], target_id);
        assert_eq!(added["note"]["content"], "External import body");
        assert_ne!(added["note"]["id"], markdown["note"]["id"]);
    }

    let final_snapshot: Value = client
        .get(&notes_url)
        .send()
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json()
        .await
        .unwrap();
    let books = final_snapshot["snapshot"]["notebooks"].as_array().unwrap();
    assert_eq!(books.len(), 4);
    let notes = final_snapshot["snapshot"]["notes"].as_array().unwrap();
    assert_eq!(notes.len(), 7);
    assert!(notes
        .iter()
        .any(|note| note["id"] == markdown["note"]["id"]));

    host.stop_and_wait().await.unwrap();
}
