use super::*;
use crate::gmail::{consume_confirmed, fetch_test_attachment, read_test_message};
use crate::mail_attachment::{selection, Destination, ReadTarget};
use axum::{extract::Path as Param, http::StatusCode, routing::get, Json, Router};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde_json::{json, Value};
use std::sync::Arc;

const IDS: [&str; 3] = ["11", "22", "33"];
const DATA: [&[u8]; 3] = [b"\0A\xff\n", b"\0B\xfe\n", b"skip"];
const NAME: &str = "report.bin";
const WINDOW: &str = "loopback-batch";
const SCOPE: &str = "isolated-workspace";

#[tokio::test]
async fn saves_same_named_gmail_parts_from_loopback_without_refetching_successes() {
    let requests = Arc::new(Mutex::new(Vec::new()));
    let log = requests.clone();
    let app = Router::new()
        .route(
            "/me/messages/{id}",
            get(|Param(id): Param<String>| async move {
                Json(
                    json!({"id":id,"payload":{"mimeType":"application/octet-stream",
                "filename":NAME,"partId":"0","body":{"attachmentId":"part","size":4}}}),
                )
            }),
        )
        .route(
            "/me/messages/{id}/attachments/part",
            get(move |Param(id): Param<String>| {
                let log = log.clone();
                async move {
                    let index = IDS.iter().position(|v| *v == id).unwrap();
                    let mut seen = log.lock().unwrap();
                    let fail = index == 1 && !seen.contains(&index);
                    seen.push(index);
                    if fail {
                        return Err(StatusCode::SERVICE_UNAVAILABLE);
                    }
                    Ok(Json(
                        json!({"size":4,"data":URL_SAFE_NO_PAD.encode(DATA[index])}),
                    ))
                }
            }),
        );
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", 0))
        .await
        .unwrap();
    let base = format!("http://{}/me", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .unwrap();

    let mut parts = Vec::new();
    for id in IDS {
        let scope = json!(["gmail", SCOPE, "fixture", id, 0]);
        let body = read_test_message(&client, &base, "loopback-only", id)
            .await
            .unwrap();
        let item = body["attachments"][0].clone();
        let visible = selection::expose(body, &scope);
        let token = visible["attachments"][0]["selection"]
            .as_str()
            .unwrap()
            .to_owned();
        parts.push((scope, item, token));
    }
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path();
    fs::write(path.join(NAME), b"original").unwrap();
    let preview = || {
        let sources: Vec<_> = parts
            .iter()
            .map(|(_, item, token)| Source {
                name: item["name"].as_str().unwrap().to_owned(),
                selection: token.clone(),
            })
            .collect();
        validate_sources(&sources).unwrap();
        prepare(path, WINDOW, SCOPE, sources).unwrap()
    };
    let canceled = preview();
    cancel(canceled.batch_id, WINDOW, SCOPE).unwrap();
    assert_eq!(
        approve(canceled.batch_id, WINDOW, SCOPE, vec![0]),
        Err(INVALID)
    );
    assert_eq!(fs::read_dir(path).unwrap().count(), 1);

    let plan = preview();
    assert_eq!(
        plan.rows
            .iter()
            .map(|r| (r.file_name.as_str(), r.conflict))
            .collect::<Vec<_>>(),
        [
            ("report (2).bin", true),
            ("report (3).bin", true),
            ("report (4).bin", true)
        ]
    );
    approve(plan.batch_id, WINDOW, SCOPE, vec![0, 1]).unwrap();
    let acquire = |index: usize| {
        Claim::acquire(
            BatchTarget {
                batch_id: plan.batch_id,
                index,
            },
            WINDOW,
            SCOPE,
            NAME,
            &parts[index].2,
        )
    };
    assert!(acquire(2).is_err());
    assert!(requests.lock().unwrap().is_empty());
    let download = async |index: usize| -> Result<Value, String> {
        let (scope, item, token) = &parts[index];
        let target = ReadTarget::Save(Destination::Batch(acquire(index)?));
        let result = consume_confirmed(
            || {
                selection::check(scope, item, token)?;
                target.verify()?;
                Ok(())
            },
            fetch_test_attachment(&client, &base, "loopback-only", IDS[index], 0, item),
            |bytes| target.present(bytes),
        )
        .await?;
        target.complete();
        Ok(result)
    };
    assert_eq!(download(0).await.unwrap(), json!({"saved":true}));
    assert_eq!(download(1).await.unwrap_err(), "gmail_api_failed");
    assert!(!path.join("report (3).bin").exists());
    assert_eq!(fs::read(path.join("report (2).bin")).unwrap(), DATA[0]);
    assert!(acquire(0).is_err());
    assert_eq!(download(1).await.unwrap(), json!({"saved":true}));
    assert!(acquire(1).is_err());
    assert_eq!(*requests.lock().unwrap(), [0, 1, 1]);
    assert_eq!(fs::read(path.join(NAME)).unwrap(), b"original");
    assert_eq!(fs::read(path.join("report (2).bin")).unwrap(), DATA[0]);
    assert_eq!(fs::read(path.join("report (3).bin")).unwrap(), DATA[1]);
    assert_eq!(fs::read_dir(path).unwrap().count(), 3);
    cancel(plan.batch_id, WINDOW, SCOPE).unwrap();
    server.abort();
}
