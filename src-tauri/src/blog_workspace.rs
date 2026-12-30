//! Blog sites are selected through a native directory picker and remain local to the profile.
mod artwork;
mod assets;
#[cfg(windows)]
mod astro_build;
mod catalog;
mod git;
mod homepage;
mod image_usage;
#[cfg(windows)]
mod hugo_build;
#[cfg(windows)]
mod local_publish;
#[cfg(windows)]
mod publish_history;
mod site;
#[cfg(windows)]
mod site_preview;

use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

static OPERATIONS: Mutex<()> = Mutex::new(());

pub(crate) fn selected_publishing_site(requested: &str) -> Result<PathBuf, String> {
    publishing_site(
        &crate::app_paths::data_root()?.join("blog-workspace.json"),
        requested,
    )
}

fn publishing_site(file: &Path, requested: &str) -> Result<PathBuf, String> {
    let root = selection(file)?.ok_or("blog_site_changed")?;
    if crate::process_command::working_directory(&root) != Path::new(requested)
        || site::detect(&root)? != root
    {
        return Err("blog_site_changed".into());
    }
    Ok(root)
}

fn selection(file: &Path) -> Result<Option<PathBuf>, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice::<PathBuf>(&bytes)
            .map(Some)
            .map_err(|_| "blog_selection_invalid".into()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(_) => Err("blog_selection_unavailable".into()),
    }
}

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct Schedule {
    mode: String,
    minutes: u32,
}

type BlogSchedules = std::collections::BTreeMap<PathBuf, Schedule>;
fn schedules(file: &Path) -> Result<BlogSchedules, String> {
    match fs::read(file) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|_| "blog_selection_invalid".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(BlogSchedules::new()),
        Err(_) => Err("blog_selection_unavailable".into()),
    }
}

fn listing(root: Option<&Path>) -> Result<Value, String> {
    let Some(root) = root else {
        return Ok(
            json!({"root":null,"paths":[],"changedPaths":[],"pendingPush":false,"homepagePicks":false}),
        );
    };
    if site::detect(root)? != root {
        return Err("blog_site_changed".into());
    }
    let layout = site::Layout::at(root)?;
    let paths = site::list(root)?;
    let state = git::status(root);
    let catalog = catalog::summaries(root, layout, &paths);
    let tracking = state
        .as_ref()
        .ok()
        .and_then(|_| git::tracking_changes(root, layout));
    Ok(json!({
        "root": crate::process_command::working_directory(root),
        "paths": paths,
        "framework": layout.framework(),
        "collection": layout.collection(),
        "catalog": catalog,
        "defaultHomepage": homepage::inspect(root, layout),
        "imageImport": true,
        "generatedImages": true,
        "localPublishing": cfg!(windows),
        "homepagePicks": site::resolve(root, "@homepagePicks", false).is_ok(),
        "changedPaths": state.as_ref().map(|s| &s.changed).cloned().unwrap_or_default(),
        "pendingReview": state.as_ref().ok().and_then(|s| s.pending_review.as_ref()),
        "pendingPush": state.as_ref().is_ok_and(|s| s.pending),
        "localCommitPaths": tracking.as_ref().map(|(local, _)| local),
        "upstreamChangedPaths": tracking.as_ref().map(|(_, upstream)| upstream),
        "gitAvailable": state.is_ok()
    }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Keep each user approval distinct in the IPC payload.
pub(crate) async fn blog_workspace(
    window: WebviewWindow,
    action: String,
    site: Option<String>,
    collection: Option<String>,
    path: Option<String>,
    text: Option<String>,
    expected: Option<String>,
    confirmation_id: Option<String>,
    build_id: Option<String>,
    preview_draft: Option<bool>,
    publication_id: Option<i64>,
    paths: Option<Vec<String>>,
    owners: Option<Vec<String>>,
    deletions: Option<Vec<String>>,
) -> Result<Value, String> {
    #[cfg(not(windows))]
    let _ = (build_id, preview_draft, publication_id);
    crate::require_workspace_window(&window)?;
    let config = crate::app_paths::data_root()?.join("blog-workspace.json");
    tauri::async_runtime::spawn_blocking(move || {
        let picked = if action == "choose"
            || (cfg!(windows)
                && matches!(
                    action.as_str(),
                    "prepareLocalPublish"
                        | "prepareHistoricalPublish"
                        | "prepareAstroBuild"
                        | "locateLocalPublication"
                )) {
            window
                .app_handle()
                .dialog()
                .file()
                .set_parent(&window)
                .blocking_pick_folder()
        } else if cfg!(windows) && action == "prepareHugoBuild" {
            window
                .app_handle()
                .dialog()
                .file()
                .set_parent(&window)
                .add_filter("Hugo executable", &["exe"])
                .blocking_pick_file()
        } else {
            None
        };
        #[cfg(windows)]
        if matches!(
            action.as_str(),
            "hugoBuildStatus" | "cancelHugoBuild" | "astroBuildStatus" | "cancelAstroBuild"
        ) {
            crate::require_workspace_window(&window)?;
            let original_site = Path::new(site.as_deref().ok_or("blog_build_review_changed")?);
            let status = if matches!(action.as_str(), "cancelHugoBuild" | "cancelAstroBuild") {
                hugo_build::cancel(
                    window.label(),
                    original_site,
                    confirmation_id
                        .as_deref()
                        .ok_or("blog_build_review_changed")?,
                )?
            } else {
                hugo_build::status(window.label(), original_site)?
            };
            return Ok(json!(status));
        }
        let _guard = OPERATIONS.lock().map_err(|_| "blog_busy")?;
        crate::require_workspace_window(&window)?;
        #[cfg(windows)]
        if action == "closeBlogSitePreview" {
            site_preview::close(window.label(), text.as_deref());
            return Ok(Value::Null);
        }
        if action == "choose" {
            let Some(directory) = picked else {
                return listing(selection(&config)?.as_deref());
            };
            let selected = site::detect(&directory.into_path().map_err(|_| "blog_invalid_site")?)?;
            let result = listing(Some(&selected))?;
            fs::create_dir_all(config.parent().ok_or("blog_selection_invalid")?)
                .map_err(|_| "blog_selection_unavailable")?;
            let bytes = serde_json::to_vec(&selected).map_err(|_| "blog_selection_invalid")?;
            site::replace(&config, &bytes, false)?;
            #[cfg(windows)]
            site_preview::detach(window.label());
            return Ok(result);
        }
        let schedule_file = config.with_file_name("blog-schedules.json");
        if action == "listSchedules" {
            let entries = schedules(&schedule_file)?
                .into_iter()
                .map(|(root, settings)| {
                    json!({
                        "root": crate::process_command::working_directory(&root),
                        "mode": settings.mode,
                        "minutes": settings.minutes,
                    })
                })
                .collect::<Vec<_>>();
            return Ok(json!(entries));
        }
        if matches!(action.as_str(), "scheduledCheck" | "scheduledPull") {
            let requested = Path::new(site.as_deref().ok_or("blog_site_changed")?);
            let configured = schedules(&schedule_file)?;
            let (root, settings) = configured
                .iter()
                .find(|(root, _)| crate::process_command::working_directory(root) == requested)
                .ok_or("blog_site_changed")?;
            if site::detect(root)?.as_path() != root.as_path() {
                return Err("blog_site_changed".into());
            }
            if action == "scheduledCheck" {
                return git::check_remote(root);
            }
            if !matches!(settings.mode.as_str(), "pull" | "both") {
                return Err("blog_site_changed".into());
            }
            git::sync(root, "pull", vec![], vec![], vec![], None)?;
            return listing(Some(root));
        }
        let root = selection(&config)?;
        if action == "list" {
            return listing(root.as_deref());
        }
        let root = root.ok_or("blog_select_site")?;
        let presented = crate::process_command::working_directory(&root);
        if site.as_deref().map(Path::new) != Some(presented.as_path())
            || site::detect(&root)? != root
        {
            return Err("blog_site_changed".into());
        }
        match action.as_str() {
            "importImage" | "readGeneratedImage" => {
                let layout = site::Layout::at(&root)?;
                if collection.as_deref() != Some(layout.collection()) {
                    return Err("blog_site_changed".into());
                }
                let result = if action == "importImage" {
                    artwork::import(&root, layout, text.as_deref().ok_or("blog_image_invalid")?)
                } else {
                    artwork::read(&root, layout, path.as_deref().ok_or("blog_image_invalid")?)
                };
                result.map(Value::String)
            }
            "imageUsage" => image_usage::scan(&root),
            #[cfg(windows)]
            "prepareHugoBuild" => {
                let engine = picked
                    .map(|file| file.into_path().map_err(|_| "blog_build_engine_unverified"))
                    .transpose()?;
                let draft = if preview_draft == Some(true) && engine.is_some() {
                    Some(site_preview::Draft::inspect(
                        &root,
                        path.as_deref(),
                        text,
                        expected.as_deref(),
                    )?)
                } else {
                    None
                };
                Ok(json!(hugo_build::prepare(
                    window.label(),
                    &root,
                    engine,
                    draft
                )?))
            }
            #[cfg(windows)]
            "prepareAstroBuild" => {
                let tools = picked
                    .map(|entry| {
                        entry
                            .into_path()
                            .map_err(|_| "blog_build_engine_unverified")
                    })
                    .transpose()?;
                let draft = if preview_draft == Some(true) && tools.is_some() {
                    Some(site_preview::Draft::inspect(
                        &root,
                        path.as_deref(),
                        text,
                        expected.as_deref(),
                    )?)
                } else {
                    None
                };
                Ok(json!(hugo_build::prepare_astro(
                    window.label(),
                    &root,
                    tools,
                    draft
                )?))
            }
            #[cfg(windows)]
            "discardHugoBuild" | "discardAstroBuild" => {
                hugo_build::discard(
                    window.label(),
                    &root,
                    confirmation_id
                        .as_deref()
                        .ok_or("blog_build_review_changed")?,
                )?;
                Ok(Value::Null)
            }
            #[cfg(windows)]
            "startHugoBuild" | "startAstroBuild" => Ok(json!(hugo_build::start(
                window.label(),
                &root,
                confirmation_id
                    .as_deref()
                    .ok_or("blog_build_review_changed")?,
                config.parent().ok_or("blog_build_staging_failed")?
            )?)),
            #[cfg(windows)]
            "prepareLocalPublish" => {
                let parent = picked
                    .map(|directory| directory.into_path().map_err(|_| "blog_publish_target"))
                    .transpose()?;
                if let Some(id) = build_id {
                    let generated = hugo_build::output(window.label(), &root, &id)?;
                    Ok(json!(local_publish::prepare_generated(
                        window.label(),
                        &root,
                        parent.as_deref(),
                        generated
                    )?))
                } else {
                    Ok(json!(local_publish::prepare(
                        window.label(),
                        &root,
                        parent.as_deref()
                    )?))
                }
            }
            #[cfg(windows)]
            "openBlogSitePreview" => {
                let generated = if let Some(id) = build_id.as_deref() {
                    hugo_build::preview_output(window.label(), &root, id)?
                } else {
                    site_preview::snapshot(
                        &root,
                        config.parent().ok_or("blog_site_preview_unavailable")?,
                    )?
                };
                let parent = window.url().map_err(|_| "blog_site_preview_unavailable")?;
                Ok(json!(site_preview::open(
                    window.label(),
                    &parent.origin().ascii_serialization(),
                    generated
                )?))
            }
            #[cfg(windows)]
            "prepareHistoricalPublish" => {
                let parent = picked
                    .map(|directory| directory.into_path().map_err(|_| "blog_publish_target"))
                    .transpose()?;
                Ok(json!(local_publish::republish::prepare(
                    window.label(),
                    &root,
                    parent.as_deref(),
                    config.parent().ok_or(publish_history::UNAVAILABLE)?,
                    publication_id.ok_or("blog_publish_record_unavailable")?
                )?))
            }
            #[cfg(windows)]
            "confirmLocalPublish" => Ok(json!(local_publish::confirm(
                window.label(),
                &root,
                confirmation_id.as_deref().ok_or("blog_publish_changed")?,
                config.parent().ok_or(publish_history::UNAVAILABLE)?
            )?)),
            #[cfg(windows)]
            "listLocalPublications" => Ok(json!(publish_history::recent(
                config.parent().ok_or(publish_history::UNAVAILABLE)?,
                &root
            )?)),
            #[cfg(windows)]
            "reviewLocalPublication" | "locateLocalPublication" => {
                if action == "locateLocalPublication" && picked.is_none() {
                    return Ok(Value::Null);
                }
                let target = picked
                    .map(|folder| {
                        folder
                            .into_path()
                            .map_err(|_| "blog_publish_record_unavailable")
                    })
                    .transpose()?;
                Ok(json!(
                    local_publish::recheck::review(
                        config.parent().ok_or(publish_history::UNAVAILABLE)?,
                        &root,
                        publication_id.ok_or("blog_publish_record_unavailable")?,
                        target.as_deref(),
                    )
                    .map_err(|error| match error {
                        publish_history::UNAVAILABLE => "blog_publish_review_unavailable",
                        _ => error,
                    })?
                ))
            }
            #[cfg(windows)]
            "cancelLocalPublish" => {
                local_publish::cancel(
                    window.label(),
                    &root,
                    confirmation_id.as_deref().ok_or("blog_publish_changed")?,
                )?;
                Ok(Value::Null)
            }
            "read" => Ok(json!(site::read(&site::resolve(
                &root,
                path.as_deref().ok_or("blog_invalid_path")?,
                false
            )?)?)),
            "save" => {
                let key = path.as_deref().ok_or("blog_invalid_path")?;
                let new = text.ok_or("blog_missing_text")?;
                site::save(&root, key, &new, expected.as_deref())?;
                Ok(json!(new))
            }
            "configureSchedule" => {
                let settings: Schedule = serde_json::from_str(
                    text.as_deref().ok_or("blog_selection_invalid")?,
                )
                .map_err(|_| "blog_selection_invalid")?;
                if !matches!(settings.mode.as_str(), "off" | "check" | "pull" | "both")
                    || ![5, 15, 30, 60, 240].contains(&settings.minutes)
                {
                    return Err("blog_selection_invalid".into());
                }
                let mut entries = schedules(&schedule_file)?;
                if settings.mode == "off" {
                    entries.remove(&root);
                } else {
                    entries.insert(root, settings);
                }
                let bytes = serde_json::to_vec(&entries).map_err(|_| "blog_selection_invalid")?;
                site::replace(&schedule_file, &bytes, false)?;
                Ok(Value::Null)
            }
            "checkRemote" => git::check_remote(&root),
            "pull" | "push" => {
                git::sync(
                    &root,
                    &action,
                    paths.unwrap_or_default(),
                    owners.unwrap_or_default(),
                    deletions.unwrap_or_default(),
                    confirmation_id.as_deref(),
                )?;
                listing(Some(&root))
            }
            "releaseReview" => git::release_review(&root),
            "preview" => Ok(json!(git::reviewed_preview(&root, &paths.unwrap_or_default())?)),
            _ => Err("blog_unknown_action".into()),
        }
    })
    .await
    .map_err(|_| "blog_unavailable".to_owned())?
}

#[cfg(windows)]
pub(crate) fn shutdown() {
    site_preview::shutdown();
    hugo_build::shutdown();
    local_publish::shutdown();
}

#[cfg(windows)]
pub(crate) fn detach(window: &str) {
    site_preview::detach(window);
    hugo_build::detach(window);
    local_publish::detach(window);
}

#[cfg(test)]
mod publishing_tests {
    use super::*;

    #[test]
    fn rejects_stale_replaced_or_missing_sites_before_loading_credentials() {
        let sandbox =
            std::env::temp_dir().join(format!("publishing-site-{}", uuid::Uuid::new_v4()));
        let file = sandbox.join("blog-workspace.json");
        let first = sandbox.join("first");
        let second = sandbox.join("second");
        for root in [&first, &second] {
            fs::create_dir_all(root.join("content/posts")).unwrap();
            fs::write(root.join("hugo.toml"), "").unwrap();
        }
        let first = first.canonicalize().unwrap();
        let second = second.canonicalize().unwrap();
        let display = crate::process_command::working_directory(&first);
        let requested = display.to_str().unwrap();
        assert!(publishing_site(&file, requested).is_err());
        fs::write(&file, serde_json::to_vec(&first).unwrap()).unwrap();
        assert_eq!(publishing_site(&file, requested).unwrap(), first);
        fs::write(&file, serde_json::to_vec(&second).unwrap()).unwrap();
        assert!(publishing_site(&file, requested).is_err());
        fs::write(&file, serde_json::to_vec(&first).unwrap()).unwrap();
        fs::remove_file(first.join("hugo.toml")).unwrap();
        assert!(publishing_site(&file, requested).is_err());
        let nested = first.join("astro-site");
        fs::create_dir_all(nested.join("src/content/blog")).unwrap();
        fs::write(nested.join("astro.config.mjs"), "").unwrap();
        assert!(publishing_site(&file, requested).is_err());
        fs::remove_dir_all(sandbox).unwrap();
    }
}
