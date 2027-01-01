use super::{prepare, run, SLOTS, UNAVAILABLE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, path::Path, time::Duration};
use tauri::Manager;

// Project only public model fields, even if the settings panel learns new ones.
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelRef {
    provider: String,
    model_id: String,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Model {
    #[serde(flatten)]
    id: ModelRef,
    name: String,
    supports_images: bool,
    fingerprint: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alias: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    kind: Option<String>,
    #[serde(default)]
    primary: bool,
}

#[derive(Deserialize, Serialize)]
struct Binding {
    selection: Option<ModelRef>,
}

#[derive(Deserialize, Serialize)]
struct ImageBinding {
    #[serde(default)]
    models: Vec<Model>,
    selection: Option<ModelRef>,
    effective: Option<Model>,
}

#[derive(Deserialize, Serialize)]
struct Catalog {
    #[serde(rename = "blogImage", skip_serializing_if = "Option::is_none")]
    blog_image: Option<ImageBinding>,
    models: Vec<Model>,
    effective: Option<ModelRef>,
    bindings: BTreeMap<String, Binding>,
}

fn write_snapshot(
    dir: &Path,
    scene: &str,
    theme: &str,
    locale: &str,
    response: Option<Value>,
) -> Result<(), String> {
    let catalog = response
        .filter(|reply| reply["ok"] == true)
        .and_then(|mut reply| serde_json::from_value::<Catalog>(reply["data"].take()).ok());
    let snapshot =
        json!({"version":1,"scene":scene,"theme":theme,"locale":locale,"catalog":catalog});
    let bytes = serde_json::to_vec(&snapshot).map_err(|_| UNAVAILABLE)?;
    let path = dir.join("standalone-settings.json");
    std::fs::create_dir_all(dir).map_err(|_| UNAVAILABLE)?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| UNAVAILABLE)?;
    std::io::Write::write_all(&mut tmp, &bytes).map_err(|_| UNAVAILABLE)?;
    tmp.persist(path).map_err(|_| UNAVAILABLE)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn publish_studio_settings(
    window: tauri::WebviewWindow,
    scene_id: String,
    theme: String,
    locale: String,
) -> Result<(), String> {
    crate::require_workspace_window(&window).map_err(|_| UNAVAILABLE)?;
    if !matches!(
        theme.as_str(),
        "night" | "dawn" | "midnight" | "clean" | "terracotta" | "sage"
    ) || !matches!(locale.as_str(), "zh-CN" | "en")
        || !crate::scene_profiles::list_scene_profiles()?
            .iter()
            .any(|p| p.id == scene_id)
    {
        return Err(UNAVAILABLE.into());
    }
    // Serialize reads so a slow older result cannot replace a newer choice.
    static WRITER: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    let _writer = WRITER.lock().await;
    let agent =
        crate::runtime_isolation::scene_agent_dir(&crate::app_paths::system_root()?, &scene_id);
    let public = crate::static_dir_for_resource(window.path().resource_dir().ok());
    let scene = scene_id.clone();
    let read = async move {
        let _slot = SLOTS.acquire().await.map_err(|_| UNAVAILABLE)?;
        let args = tauri::async_runtime::spawn_blocking(move || {
            prepare(
                &public,
                &scene,
                "list_studio_models",
                json!({"module":"studio"}),
            )
        })
        .await
        .map_err(|_| UNAVAILABLE)??;
        run(args).await
    };
    let response = tokio::time::timeout(Duration::from_secs(20), read)
        .await
        .ok()
        .and_then(Result::ok);
    // A failed refresh invalidates previous availability.
    write_snapshot(
        agent.parent().ok_or(UNAVAILABLE)?,
        &scene_id,
        &theme,
        &locale,
        response,
    )?;
    #[cfg(windows)]
    let _ = super::blog_art::publish(window, agent.parent().ok_or(UNAVAILABLE)?, scene_id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn allowlist_and_invalidate_public_settings() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("standalone-settings.json");
        let model = json!({"provider":"test","modelId":"tiny","name":"Tiny","supportsImages":true,
            "fingerprint":"a".repeat(64),"baseUrl":"PRIVATE","apiKey":"PRIVATE"});
        let reply = json!({"ok":true,"data":{"effective":model,"models":[model],
            "blogImage":{"selection":model,"effective":model,"key":"PRIVATE"},
            "bindings":{"mail":{"selection":model,"credentials":"PRIVATE"}},"headers":"PRIVATE"}});
        let save = |reply| write_snapshot(root.path(), "programming", "sage", "en", reply).unwrap();
        save(Some(reply));
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(!text.contains("PRIVATE"));
        let data: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(
            data["catalog"]["bindings"]["mail"]["selection"]["modelId"],
            "tiny"
        );
        assert_eq!(data["catalog"]["blogImage"]["effective"]["modelId"], "tiny");
        save(None);
        let data: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert!(data["catalog"].is_null());
        assert_eq!(data["theme"], "sage");
    }
}
