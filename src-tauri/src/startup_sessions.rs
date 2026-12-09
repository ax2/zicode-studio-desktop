use crate::{
    app_paths, spawn_fresh_runtime, workspace_mode, HostServer, NativePiManagerState,
    WorkspaceLauncher,
};
use serde_json::Value;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

/// Ensure the fixed Agent Inbox workspace exists, has a sidebar-visible saved
/// session, and has a background runtime running. Unlike normal project opens,
/// this command intentionally keeps the current window in place; the frontend
/// decides whether to navigate after the refreshed session list is available.
#[tauri::command]
pub(super) async fn ensure_agent_inbox_session(app: AppHandle) -> Result<(), String> {
    let cwd = app_paths::agent_inbox_workspace()?;
    fs::create_dir_all(&cwd)
        .map_err(|error| format!("Cannot create Agent Inbox folder: {error}"))?;
    ensure_agent_inbox_placeholder_session(&cwd)?;

    let launcher = app
        .try_state::<WorkspaceLauncher>()
        .ok_or_else(|| "Workspace launcher is not ready".to_string())?;
    let host = app
        .try_state::<HostServer>()
        .ok_or_else(|| "Host server is not ready".to_string())?;
    let runtimes = app
        .try_state::<NativePiManagerState>()
        .ok_or_else(|| "Native runtime manager is not ready".to_string())?;
    let workspace_id = launcher
        .metadata
        .lock()
        .map_err(|_| "ZiCode Studio Desktop metadata store is unavailable".to_string())?
        .workspace_id_for_path(&cwd)?;

    host.register_workspace(&workspace_id, cwd.clone())?;
    if runtimes
        .statuses()
        .map(|statuses| {
            statuses
                .iter()
                .any(|status| status.target.workspace_id == workspace_id)
        })
        .unwrap_or(false)
    {
        return Ok(());
    }
    let _ = spawn_fresh_runtime(
        &runtimes,
        &launcher.launch,
        &host,
        &cwd,
        workspace_id,
        Some("programming"),
    )?;
    Ok(())
}

pub(crate) fn session_dir_name(cwd: &Path) -> String {
    // Windows forbids `: * ? " < > |` and control characters in directory
    // names; drive letters (C:) and UNC prefixes must be sanitized too or the
    // Agent Inbox placeholder session folder cannot be created.
    let sanitized: String = cwd
        .to_string_lossy()
        .chars()
        .map(|ch| {
            if ch.is_ascii_control()
                || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '-'
            } else {
                ch
            }
        })
        .collect();
    let truncated: String = sanitized.chars().take(120).collect();
    format!("--{truncated}--")
}

fn now_unix_millis() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn now_iso_timestamp() -> String {
    let millis = now_unix_millis();
    let seconds = millis / 1000;
    let sub_millis = millis % 1000;
    format!("{seconds}.{sub_millis:03}Z")
}

fn ensure_agent_inbox_placeholder_session(cwd: &Path) -> Result<(), String> {
    if find_latest_session_for_cwd(cwd).is_some() {
        return Ok(());
    }
    let sessions_root = app_paths::sessions_root()?.join(session_dir_name(cwd));
    fs::create_dir_all(&sessions_root)
        .map_err(|error| format!("Cannot create Agent Inbox session folder: {error}"))?;
    let id = uuid::Uuid::new_v4().to_string();
    let path = sessions_root.join(format!("{}_{}.jsonl", now_unix_millis(), id));
    let timestamp = now_iso_timestamp();
    let cwd_json = serde_json::to_string(&cwd.to_string_lossy().into_owned())
        .map_err(|error| format!("Cannot encode Agent Inbox path: {error}"))?;
    let mut file = File::create(&path)
        .map_err(|error| format!("Cannot create Agent Inbox session file: {error}"))?;
    writeln!(
        file,
        "{{\"type\":\"session\",\"version\":3,\"id\":\"{id}\",\"timestamp\":\"{timestamp}\",\"cwd\":{cwd_json}}}"
    )
    .map_err(|error| format!("Cannot write Agent Inbox session header: {error}"))?;
    writeln!(
        file,
        "{{\"type\":\"session_info\",\"id\":\"{}\",\"parentId\":null,\"timestamp\":\"{timestamp}\",\"name\":\"Agent Inbox\"}}",
        uuid::Uuid::new_v4().simple()
    )
    .map_err(|error| format!("Cannot write Agent Inbox session name: {error}"))?;
    Ok(())
}

fn find_latest_session_for_cwd(cwd: &Path) -> Option<PathBuf> {
    let sessions_root = app_paths::sessions_root().ok()?;
    list_session_files(&sessions_root)
        .into_iter()
        .filter(|path| {
            extract_session_cwd(path)
                .map(|session_cwd| same_dir(Path::new(&session_cwd), cwd))
                .unwrap_or(false)
        })
        .filter_map(|path| {
            let mtime = fs::metadata(&path).ok()?.modified().ok()?;
            Some((mtime, path))
        })
        .max_by_key(|(mtime, _)| *mtime)
        .map(|(_, path)| path)
}

fn same_dir(left: &Path, right: &Path) -> bool {
    match (left.canonicalize(), right.canonicalize()) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

fn list_session_files(root: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return files;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Ok(inner_entries) = fs::read_dir(path) else {
            continue;
        };
        for inner in inner_entries.flatten() {
            let session_path = inner.path();
            if session_path.extension().and_then(|ext| ext.to_str()) == Some("jsonl") {
                files.push(session_path);
            }
        }
    }
    files
}

fn extract_session_cwd(session_path: &Path) -> Option<String> {
    let file = File::open(session_path).ok()?;
    let reader = BufReader::new(file);
    for line in reader.lines().take(200).flatten() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Ok(value) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        if value.get("type").and_then(Value::as_str) != Some("session") {
            continue;
        }
        let cwd = value.get("cwd").and_then(Value::as_str)?.trim();
        if cwd.is_empty() {
            return None;
        }
        return Some(cwd.to_string());
    }
    None
}

/// Collect every `.jsonl` session file below a directory (recursive). Works
/// for both the legacy app-data layout (`instances/<key>/sessions/*.jsonl`)
/// and the workspace `.zicode/sessions` layout.
fn collect_jsonl_files(root: &Path, files: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_jsonl_files(&path, files);
        } else if path.extension().and_then(|ext| ext.to_str()) == Some("jsonl") {
            files.push(path);
        }
    }
}

pub(crate) fn find_latest_session_boot_target(extra_roots: &[PathBuf]) -> Option<(String, String)> {
    let sessions_root = app_paths::sessions_root().ok()?;
    let mut candidates: Vec<PathBuf> = Vec::new();
    if sessions_root.exists() {
        collect_jsonl_files(&sessions_root, &mut candidates);
    } else {
        log::info!(
            "[picot-native] startup target skipped: sessions dir not found at {}",
            sessions_root.display()
        );
    }
    if let Ok(instances_root) = app_paths::data_root().map(|root| root.join("instances")) {
        if instances_root.is_dir() {
            collect_jsonl_files(&instances_root, &mut candidates);
        }
    }
    for root in extra_roots {
        collect_jsonl_files(root, &mut candidates);
    }

    let latest = candidates
        .into_iter()
        .filter_map(|path| {
            let mtime = fs::metadata(&path).ok()?.modified().ok()?;
            Some((mtime, path))
        })
        .max_by_key(|(mtime, _)| *mtime)?;
    let session_path = latest.1;
    let cwd = extract_session_cwd(&session_path)?;
    Some((cwd, session_path.to_string_lossy().to_string()))
}

pub(crate) fn select_fresh_startup_target(
    home_cwd: String,
    latest_session: Option<(String, String)>,
) -> (String, Option<String>) {
    workspace_mode::default_startup(home_cwd, latest_session)
}
