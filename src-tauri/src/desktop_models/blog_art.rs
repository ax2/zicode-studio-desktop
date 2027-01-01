//! Windows-only peer for the standalone blog. Discovery is scoped to the
//! current public settings snapshot. No HTTP listener, provider keys or
//! caller-selected operation. A local connection never grants consent.
use super::desktop_model_config;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{io::Write, path::Path, sync::Mutex, time::Duration};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::windows::named_pipe::{NamedPipeServer, ServerOptions};
use tokio::time::timeout;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

const INVALID: &str = "blog_image_changed";
const UNAVAILABLE: &str = "blog_image_unavailable";
const DENIED: &str = "blog_image_denied";
const FORMAT: &str = "blog_image_invalid_drawing";
const FAILED: &str = "module_model_request_failed";

// Never forward messages, credentials or provider bodies to the local client.
fn public_error(code: &str) -> &'static str {
    match code {
        INVALID => INVALID,
        DENIED => DENIED,
        FORMAT | "module_model_response_invalid" => FORMAT,
        "studio_models_vault_unavailable" => "studio_models_vault_unavailable",
        "module_model_access_denied" => "module_model_access_denied",
        "module_model_provider_rejected" => "module_model_provider_rejected",
        "module_model_proxy_unreachable" => "module_model_proxy_unreachable",
        "module_model_request_timeout" => "module_model_request_timeout",
        "module_model_output_truncated" => "module_model_output_truncated",
        "module_model_config_changed" | "module_model_selection_unavailable" => INVALID,
        FAILED => FAILED,
        _ => UNAVAILABLE,
    }
}

const MAX: u64 = 24 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    client: String,
    fingerprint: String,
    prompt: String,
    #[serde(default)]
    raster: bool,
    #[serde(default)]
    writing: bool,
    #[serde(default)]
    app: Option<String>,
}

fn request(line: &[u8], client: &str) -> Result<Request, String> {
    let req: Request = serde_json::from_slice(line).map_err(|_| INVALID)?;
    if line.len() as u64 > MAX
        || req.client != client
        || req.fingerprint.len() != 64
        || !req.fingerprint.bytes().all(|b| b.is_ascii_hexdigit())
        || req.prompt.trim().is_empty()
        || (req.app.is_some()
            && ((req.raster && req.app.as_deref() != Some("visual-assets"))
                || req.writing
                || !matches!(
                    req.app.as_deref(),
                    Some("browser" | "mail" | "notes" | "visual-assets" | "tools")
                )))
        || (req.writing
            && (req.raster || !req.prompt.starts_with("Write a blog draft in Markdown.")))
        || (req.app.is_none()
            && !req.raster
            && !req.writing
            && !req.prompt.starts_with(
                "Return only JSON for an original 1600x900 editorial vector illustration.",
            ))
        || req.prompt.chars().count() > 4000
        || req.prompt.contains('\0')
    {
        return Err(INVALID.into());
    }
    Ok(req)
}

#[derive(Serialize, Deserialize)]
struct Drawing {
    background: String,
    layers: Vec<(String, String)>,
}

fn project(text: &str) -> Result<String, String> {
    let text = text.trim();
    let text = text
        .strip_prefix("```json")
        .or_else(|| text.strip_prefix("```"))
        .unwrap_or(text);
    let data: Drawing = serde_json::from_str(text.trim_end_matches("```")).map_err(|_| INVALID)?;
    if data.layers.is_empty() || data.layers.len() > 100 || text.len() > 64000 {
        return Err(INVALID.into());
    }
    serde_json::to_string(&data).map_err(|_| INVALID.into())
}

async fn render(window: WebviewWindow, scene: String, req: Request) -> Result<String, String> {
    if crate::explorer_entry::desktop_entry_mode(window.clone())? != "regular" {
        return Err(UNAVAILABLE.into());
    }
    let module = req.app.as_deref().unwrap_or("blog");
    let mut params = json!({"module":module});
    if req.raster {
        params["purpose"] = json!("image");
    }
    let list = desktop_model_config(
        window.clone(),
        scene.clone(),
        "list_studio_models".into(),
        params.clone(),
    )
    .await?;
    let model = &list["data"]["effective"];
    if list["ok"] != true || model["fingerprint"] != req.fingerprint {
        return Err(INVALID.into());
    }
    let provider = model["provider"].as_str().ok_or(INVALID)?;
    let name = model["modelId"].as_str().ok_or(INVALID)?;
    let revision = list["data"]["revision"].as_str().ok_or(INVALID)?;
    let (tx, rx) = tokio::sync::oneshot::channel();
    let prompt = req.prompt;
    let (title, purpose) = if req.app.is_some() && req.raster {
        ("视觉中心", "生成一张图片")
    } else if req.app.is_some() {
        ("独立应用", "生成文本")
    } else if req.writing {
        ("博客写作", "撰写一篇文章草稿")
    } else {
        ("博客配图", "绘制一张插画")
    };
    window.dialog().message(format!(
        "独立应用 {module} 请求{purpose}，可能产生费用。仅在你刚才发起此请求时允许。\nSend this prompt once? Model fees may apply.\n\n{scene} · {provider} / {name}\n\n{prompt}"
    )).title(format!("ZiCode Studio · {title}")).parent(&window)
        .buttons(MessageDialogButtons::OkCancel)
        .show(move |ok| { let _ = tx.send(ok); });
    if !rx.await.unwrap_or(false) {
        return Err(DENIED.into());
    }
    params["prompt"] = json!(prompt);
    params["confirmed"] = json!(true);
    params["requestId"] = json!(Uuid::new_v4().to_string());
    params["expectedRevision"] = json!(revision);
    params["expectedModelFingerprint"] = json!(req.fingerprint);
    let result = desktop_model_config(window, scene, "studio_model_request".into(), params).await?;
    if result["ok"] != true {
        return Err(public_error(result["error"].as_str().unwrap_or(FAILED)).into());
    }
    if result["data"]["model"]["fingerprint"] != req.fingerprint {
        return Err(INVALID.into());
    }
    let text = result["data"]["text"].as_str().ok_or(FORMAT)?;
    if req.raster {
        let png = text.strip_prefix("data:image/png;base64,").ok_or(FORMAT)?;
        if !png.starts_with("iVBORw0KGgo")
            || !png
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+/=".contains(&b))
        {
            return Err(FORMAT.into());
        }
        return Ok(text.to_owned());
    }
    if req.writing || req.app.is_some() {
        if text.trim().is_empty() || text.len() > 64000 {
            return Err("module_model_response_invalid".into());
        }
        return Ok(text.to_owned());
    }
    project(text).map_err(|_| FORMAT.into())
}

async fn exchange<F, Fut>(
    pipe: &mut NamedPipeServer,
    proof: &str,
    client: &str,
    render: F,
) -> Result<(), ()>
where
    F: FnOnce(Request) -> Fut,
    Fut: std::future::Future<Output = Result<String, String>>,
{
    pipe.write_all(format!("{proof}\n").as_bytes())
        .await
        .map_err(|_| ())?;
    let mut line = Vec::new();
    let mut input = BufReader::new(&mut *pipe).take(MAX + 1);
    timeout(Duration::from_secs(5), input.read_until(b'\n', &mut line))
        .await
        .map_err(|_| ())?
        .map_err(|_| ())?;
    if !line.ends_with(b"\n") {
        return Err(());
    }
    let req = request(&line, client).map_err(|_| ())?;
    let mut disconnected = [0u8; 1];
    let result = tokio::select! {
        biased;
        _ = pipe.read(&mut disconnected) => return Err(()),
        res = timeout(Duration::from_secs(150), render(req)) => res.map_err(|_| ())?,
    };
    let reply = match result {
        Ok(text) => json!({"text":text}),
        Err(code) => json!({"error":public_error(&code)}),
    };
    pipe.write_all(format!("{reply}\n").as_bytes())
        .await
        .map_err(|_| ())?;
    // Wait for the client to consume the response before disconnecting.
    let _ = timeout(Duration::from_secs(2), pipe.read(&mut disconnected)).await;
    Ok(())
}

fn listener(name: &str, first: bool) -> std::io::Result<NamedPipeServer> {
    ServerOptions::new()
        .first_pipe_instance(first)
        .reject_remote_clients(true)
        .max_instances(2)
        .create(name)
}

// Only the latest regular window publishing a scene owns its pipe.
pub(super) fn publish(window: WebviewWindow, dir: &Path, scene: String) -> Result<(), String> {
    struct Owner {
        scene: String,
        label: String,
        stop: CancellationToken,
    }
    static ACTIVE: Mutex<Option<Owner>> = Mutex::new(None);
    if crate::explorer_entry::desktop_entry_mode(window.clone())? != "regular" {
        return Ok(());
    }
    let label = window.label().to_owned();
    let mut active = ACTIVE.lock().map_err(|_| UNAVAILABLE)?;
    // Locale and theme changes also publish a snapshot. They must not
    // interrupt a pending confirmation or an in-flight generation.
    if active.as_ref().is_some_and(|owner| {
        owner.scene == scene && owner.label == label && !owner.stop.is_cancelled()
    }) {
        return Ok(());
    }
    if let Some(old) = active.take() {
        old.stop.cancel();
    }
    let id = Uuid::new_v4().to_string();
    let proof = Uuid::new_v4().to_string();
    let client = Uuid::new_v4().to_string();
    let name = format!(r"\\.\pipe\zicode-blog-art-{id}");
    let mut pipe = listener(&name, true).map_err(|_| UNAVAILABLE)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| UNAVAILABLE)?;
    let data = json!({"scene":scene,"id":id,"proof":proof,"client":client,"writing":true,"appTextV1":true,"visualImageV1":true});
    tmp.write_all(data.to_string().as_bytes())
        .map_err(|_| UNAVAILABLE)?;
    tmp.persist(dir.join("blog-art-v1.json"))
        .map_err(|_| UNAVAILABLE)?;
    let stop = CancellationToken::new();
    *active = Some(Owner {
        scene: scene.clone(),
        label: label.clone(),
        stop: stop.clone(),
    });
    let app = window.app_handle().clone();
    tauri::async_runtime::spawn(async move {
        let serve = async {
            loop {
                if pipe.connect().await.is_err() {
                    break;
                }
                let Some(owner) = app.get_webview_window(&label) else {
                    break;
                };
                let _ = exchange(&mut pipe, &proof, &client, |req| {
                    render(owner, scene.clone(), req)
                })
                .await;
                // A disconnected Tokio handle can retain EOF from a probe.
                // Keep ownership of the name while swapping to a fresh instance.
                let Ok(next) = listener(&name, false) else {
                    break;
                };
                pipe = next;
            }
        };
        let closed = async {
            while app.get_webview_window(&label).is_some() {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
        };
        tokio::select! { _ = stop.cancelled() => {}, _ = serve => {}, _ = closed => {} }
        stop.cancel();
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;
    use tokio::net::windows::named_pipe::ClientOptions;
    #[test]
    fn standalone_text_requires_a_known_app_and_excludes_art_flags() {
        let mut data = json!({"client":"peer","prompt":"Summarize","fingerprint":"a".repeat(64),"app":"notes"});
        assert!(request(data.to_string().as_bytes(), "peer").is_ok());
        data["app"] = json!("other");
        assert!(request(data.to_string().as_bytes(), "peer").is_err());
        data["app"] = json!("tools");
        data["raster"] = json!(true);
        assert!(request(data.to_string().as_bytes(), "peer").is_err());
        data["app"] = json!("visual-assets");
        assert!(request(data.to_string().as_bytes(), "peer").is_ok());
        data["writing"] = json!(true);
        assert!(request(data.to_string().as_bytes(), "peer").is_err());
    }

    #[test]
    fn blog_art_rejects_unscoped_messages_and_filters_reply() {
        assert!(request(b"{}", "test").is_err());
        let mut value = json!({"client":"test", "fingerprint":"a".repeat(64),
            "prompt":"Return only JSON for an original 1600x900 editorial vector illustration.\nSky"});
        assert!(request(value.to_string().as_bytes(), "other").is_err());
        assert!(request(value.to_string().as_bytes(), "test").is_ok());
        value["prompt"] = json!("Lake");
        assert!(request(value.to_string().as_bytes(), "test").is_err());
        value["raster"] = json!(true);
        assert!(
            request(value.to_string().as_bytes(), "test")
                .unwrap()
                .raster
        );
        value["writing"] = json!(true);
        value["prompt"] = json!("Write a blog draft in Markdown.\nNotes");
        assert!(request(value.to_string().as_bytes(), "test").is_err());
        value["raster"] = json!(false);
        assert!(
            request(value.to_string().as_bytes(), "test")
                .unwrap()
                .writing
        );
        value["prompt"] = json!("not scoped");
        assert!(request(value.to_string().as_bytes(), "test").is_err());
        value["prompt"] = json!("Write a blog draft in Markdown.\nNotes");
        value["module"] = json!("other");
        assert!(request(value.to_string().as_bytes(), "test").is_err());
        assert!(project("arbitrary prose").is_err());
        let text = project(
            r##"{"background":"#123456","layers":[["#fedcba","M1 1L2 2Z"]],"private":"filtered"}"##,
        )
        .unwrap();
        assert!(!text.contains("filtered"));
    }

    #[test]
    fn blog_art_preserves_safe_failure_categories_only() {
        for code in [
            FORMAT,
            "module_model_request_timeout",
            "module_model_access_denied",
            "module_model_provider_rejected",
            "module_model_output_truncated",
            "module_model_proxy_unreachable",
        ] {
            assert_eq!(public_error(code), code);
        }
        assert_eq!(public_error("module_model_response_invalid"), FORMAT);
        assert_eq!(public_error("module_model_config_changed"), INVALID);
        assert_eq!(
            public_error("HTTP 403: private provider details"),
            UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn blog_art_pipe_accepts_one_request_and_reports_denial() {
        let name = format!(r"\\.\pipe\blog-test-{}", Uuid::new_v4());
        let mut pipe = listener(&name, true).unwrap();
        let probe = ClientOptions::new().open(&name).unwrap();
        pipe.connect().await.unwrap();
        let (result, ()) = tokio::join!(
            exchange(&mut pipe, "hello", "local", |_| async {
                panic!("probe submitted a request")
            }),
            async {
                let mut greeting = [0u8; 6];
                let mut probe = probe;
                probe.read_exact(&mut greeting).await.unwrap();
                assert_eq!(&greeting, b"hello\n");
            }
        );
        assert!(result.is_err());
        pipe = listener(&name, false).unwrap();
        let client = ClientOptions::new().open(name).unwrap();
        pipe.connect().await.unwrap();
        let server = exchange(&mut pipe, "hello", "local", |_| async {
            Err(DENIED.to_string())
        });
        let peer = async {
            let mut client = BufReader::new(client);
            let mut hello = String::new();
            client.read_line(&mut hello).await.unwrap();
            assert_eq!(hello, "hello\n");
            let msg = json!({"client":"local","fingerprint":"b".repeat(64),
                "prompt":"Return only JSON for an original 1600x900 editorial vector illustration.\nLake"});
            client
                .get_mut()
                .write_all(format!("{msg}\n").as_bytes())
                .await
                .unwrap();
            let mut reply = String::new();
            client.read_line(&mut reply).await.unwrap();
            assert_eq!(
                serde_json::from_str::<Value>(&reply).unwrap(),
                json!({"error":DENIED})
            );
        };
        let (result, ()) = tokio::join!(server, peer);
        result.unwrap();
    }
}
