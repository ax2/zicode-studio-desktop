//! Profile-scoped model settings and explicitly confirmed app requests.
//! The worker has no conversation, project path, user extensions or ambient keys.
#[cfg(windows)]
mod blog_art;
pub(crate) mod standalone;
use crate::process_command::{new_command, working_directory};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{LazyLock, Mutex},
    time::Duration,
};
use tauri::Manager;
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    sync::Semaphore,
};
use tokio_util::sync::CancellationToken;

const UNAVAILABLE: &str = "studio_models_unavailable";
const MAX_REQUEST: usize = 2 * 1024 * 1024;
const MAX_REPLY: u64 = 8 * 1024 * 1024;
static SLOTS: Semaphore = Semaphore::const_new(3);
static OPERATIONS: LazyLock<Vec<String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../contracts/studio-model-operations.json"))
        .expect("valid Studio model operation list")
});

type Scope = (String, String, String);
type Pending = HashMap<Scope, (String, CancellationToken)>;
static ACTIVE: LazyLock<Mutex<Pending>> = LazyLock::new(Mutex::default);
struct RequestGuard(Scope);
impl Drop for RequestGuard {
    fn drop(&mut self) {
        if let Ok(mut active) = ACTIVE.lock() {
            active.remove(&self.0);
        }
    }
}

fn validate(op: &str, params: &Value) -> Result<(), String> {
    if !OPERATIONS.iter().any(|name| name == op)
        || !params.is_object()
        || serde_json::to_vec(params).map_err(|_| UNAVAILABLE)?.len() > MAX_REQUEST
    {
        return Err("studio_models_invalid_request".into());
    }
    Ok(())
}

fn resources(public: &Path) -> Result<(PathBuf, PathBuf), String> {
    let root = public.parent().ok_or(UNAVAILABLE)?;
    let executable = if cfg!(windows) { "bun.exe" } else { "bun" };
    let mut bun = root.join("bun").join(executable);
    let mut service = root.join("extensions/studio-model-service.mjs");
    if cfg!(debug_assertions)
        && public
            == Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../public")
                .canonicalize()
                .unwrap_or_default()
    {
        bun = Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("resources/bun")
            .join(executable);
        service = root.join("extensions/dist/studio-model-service.mjs");
    }
    if !bun.is_file() || !service.is_file() {
        return Err("studio_models_missing_runtime".into());
    }
    Ok((working_directory(&bun), working_directory(&service)))
}

fn prepare(
    public: &Path,
    scene: &str,
    op: &str,
    params: Value,
) -> Result<(std::process::Command, Vec<u8>), String> {
    let (bun, service) = resources(public)?;
    if !crate::scene_profiles::list_scene_profiles()?
        .iter()
        .any(|p| p.id == scene)
    {
        return Err("studio_models_unknown_scene".into());
    }
    let system = crate::app_paths::system_root()?;
    let agent = working_directory(&crate::runtime_isolation::scene_agent_dir(&system, scene));
    std::fs::create_dir_all(&agent).map_err(|_| UNAVAILABLE)?;
    let credentials = match op {
        "read_agent_config" | "read_models_config" | "write_agent_config" => Vec::new(),
        _ => crate::credential_broker::scene_provider_credentials(&system, scene)
            .map_err(|_| "studio_models_vault_unavailable")?,
    };
    let payload =
        serde_json::to_vec(&json!({"op": op, "params": params, "credentials": credentials}))
            .map_err(|_| UNAVAILABLE)?;
    let mut cmd = new_command(bun);
    cmd.env_clear();
    for name in ["SystemRoot", "WINDIR", "TEMP", "TMP", "LANG", "LC_ALL"] {
        if let Some(value) = std::env::var_os(name) {
            cmd.env(name, value);
        }
    }
    cmd.current_dir(service.parent().ok_or(UNAVAILABLE)?)
        .args(["--no-install", "--no-env-file"])
        .arg(&service)
        .env("HOME", &agent)
        .env("USERPROFILE", &agent)
        .env("PI_CODING_AGENT_DIR", &agent)
        .env("PI_DESKTOP_MODEL_SERVICE", "1")
        .env("PI_DESKTOP_SCENE_ID", scene)
        .env("PI_OFFLINE", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    crate::native_pi_manager::apply_model_proxy(
        &mut cmd,
        crate::model_proxy::configured()?.as_deref(),
        agent.to_str(),
    );
    Ok((cmd, payload))
}

async fn run((cmd, payload): (std::process::Command, Vec<u8>)) -> Result<Value, String> {
    let mut child = tokio::process::Command::from(cmd)
        .kill_on_drop(true)
        .spawn()
        .map_err(|_| UNAVAILABLE)?;
    let mut input = child.stdin.take().ok_or(UNAVAILABLE)?;
    input.write_all(&payload).await.map_err(|_| UNAVAILABLE)?;
    drop(input);
    let mut reply = Vec::new();
    child
        .stdout
        .take()
        .ok_or(UNAVAILABLE)?
        .take(MAX_REPLY + 1)
        .read_to_end(&mut reply)
        .await
        .map_err(|_| UNAVAILABLE)?;
    if reply.len() as u64 > MAX_REPLY || !child.wait().await.map_err(|_| UNAVAILABLE)?.success() {
        return Err(UNAVAILABLE.into());
    }
    serde_json::from_slice(&reply).map_err(|_| UNAVAILABLE.into())
}

pub(crate) fn reload_id(event: &Value, marker: Option<&str>) -> Option<String> {
    let marker = marker?;
    if event["type"] != "extension_ui_request"
        || event["method"] != "input"
        || event["title"] != marker
    {
        return None;
    }
    event["id"]
        .as_str()
        .filter(|id| !id.is_empty())
        .map(str::to_owned)
}

pub(crate) async fn reload_reply(id: String, scene: String) -> Value {
    // Only the native manager's target supplies the scene. The webview and
    // extension cannot request credentials from another profile or scene.
    let loaded = tauri::async_runtime::spawn_blocking(move || {
        let root = crate::app_paths::system_root()?;
        crate::credential_broker::scene_provider_credentials(&root, &scene)
    })
    .await;
    match loaded {
        Ok(Ok(credentials)) => json!({
            "type": "extension_ui_response", "id": id, "value": json!(credentials).to_string()
        }),
        _ => json!({"type": "extension_ui_response", "id": id, "cancelled": true}),
    }
}

#[tauri::command]
pub(crate) async fn desktop_model_config(
    window: tauri::WebviewWindow,
    scene_id: String,
    op: String,
    params: Value,
) -> Result<Value, String> {
    crate::require_workspace_window(&window).map_err(|_| UNAVAILABLE)?;
    validate(&op, &params)?;
    let cancel = CancellationToken::new();
    let mut _guard = None;
    if matches!(
        op.as_str(),
        "browser_model_request"
            | "studio_model_request"
            | "cancel_browser_model_request"
            | "cancel_studio_model_request"
    ) {
        if crate::explorer_entry::desktop_entry_mode(window.clone())? != "regular" {
            return Err("module_model_unavailable".into());
        }
        let module = if op.contains("browser") {
            "browser"
        } else {
            params["module"]
                .as_str()
                .ok_or("module_model_request_invalid")?
        };
        let id = params["requestId"]
            .as_str()
            .filter(|s| !s.is_empty() && s.len() <= 80)
            .ok_or("module_model_request_invalid")?;
        let key = (
            window.label().to_owned(),
            scene_id.clone(),
            module.to_owned(),
        );
        let mut active = ACTIVE.lock().map_err(|_| UNAVAILABLE)?;
        if op.starts_with("cancel_") {
            let pending = active.get(&key).filter(|(owner, _)| owner == id);
            if let Some((_, token)) = pending {
                token.cancel();
            }
            return Ok(json!({"ok": true, "data": { "cancelled": pending.is_some() }}));
        }
        if params["confirmed"] != true {
            return Err("module_model_confirmation_required".into());
        }
        if active.contains_key(&key) {
            return Err("module_model_request_busy".into());
        }
        active.insert(key.clone(), (id.to_owned(), cancel.clone()));
        _guard = Some(RequestGuard(key));
    }
    let public = crate::static_dir_for_resource(window.path().resource_dir().ok());
    let seconds = if op == "studio_model_request" && params["purpose"] == "image" {
        125
    } else {
        60
    };
    let work = async move {
        let _slot = SLOTS.acquire().await.map_err(|_| UNAVAILABLE)?;
        let prepared =
            tauri::async_runtime::spawn_blocking(move || prepare(&public, &scene_id, &op, params))
                .await
                .map_err(|_| UNAVAILABLE)??;
        run(prepared).await
    };
    tokio::select! {
        biased;
        _ = cancel.cancelled() => Err("module_model_request_cancelled".into()),
        result = tokio::time::timeout(Duration::from_secs(seconds), work) => result.map_err(|_| "module_model_request_timeout")?,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_private_runtime_input_matches_a_reload() {
        let mut event = json!({"type":"extension_ui_request", "method":"input", "title":"studio-models/a", "id":"one"});
        assert_eq!(
            reload_id(&event, Some("studio-models/a")).as_deref(),
            Some("one")
        );
        assert!(reload_id(&event, Some("studio-models/b")).is_none());
        assert!(reload_id(&event, None).is_none());
        event["method"] = json!("notify");
        assert!(reload_id(&event, Some("studio-models/a")).is_none());
    }

    #[test]
    fn settings_do_not_accept_arbitrary_pi_or_project_commands() {
        for op in [
            "list_studio_models",
            "read_studio_settings",
            "configure_provider_preset",
            "save_module_model",
        ] {
            assert!(validate(op, &json!({})).is_ok());
        }
        for op in [
            "prompt",
            "open_external",
            "write_project_profile",
            "read_memory",
            "new_session",
            "",
        ] {
            assert!(validate(op, &json!({})).is_err());
        }
        assert!(validate("set_api_key", &Value::Null).is_err());
        assert!(validate(
            "write_models_config",
            &json!({"content": "x".repeat(MAX_REQUEST)})
        )
        .is_err());
    }
}
