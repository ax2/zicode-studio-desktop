//! Trusted Studio chrome only; callers cannot choose a data path or another window.
use crate::browser_store::{SearchEngine, SavedTab, Session, StartupMode, State, Store};
use tauri::WebviewWindow;
fn context(window: &WebviewWindow) -> Result<(std::path::PathBuf, String), String> {
    crate::require_workspace_window(window)?;
    Ok((
        crate::app_paths::data_root()?.join("browser"),
        window.label().to_owned(),
    ))
}
#[tauri::command]
pub(crate) async fn browser_get_state(window: WebviewWindow) -> Result<State, String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || crate::browser_private::store(&root,&owner,|s|s.state(&owner)))
        .await
        .map_err(|_| "Browser metadata worker stopped")?
}
#[tauri::command]
pub(crate) async fn browser_set_startup_mode(
    window: WebviewWindow,
    mode: StartupMode,
) -> Result<(), String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || crate::browser_private::store(&root,&owner,|s|s.set_startup(mode)))
        .await
        .map_err(|_| "Browser metadata worker stopped")?
}
#[tauri::command]
pub(crate) async fn browser_set_vertical_tabs(window: WebviewWindow, vertical: bool) -> Result<(), String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || crate::browser_private::store(&root,&owner,|s|s.set_window_vertical_tabs(&owner,vertical)))
        .await.map_err(|_| "Browser metadata worker stopped")?
}
#[tauri::command]
pub(crate) async fn browser_set_search_engine(window: WebviewWindow, engine: SearchEngine) -> Result<SearchEngine, String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || crate::browser_private::store(&root,&owner,|s|s.set_window_search_engine(&owner,engine)))
        .await.map_err(|_| "Browser metadata worker stopped")?
}
#[tauri::command]
pub(crate) async fn browser_set_custom_search_template(
    window: WebviewWindow,
    template: Option<String>,
) -> Result<Option<String>, String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::browser_private::store(&root, &owner, |store| {
            store.set_window_custom_search_template(&owner, template)
        })
    })
    .await
    .map_err(|_| "Browser metadata worker stopped")?
}

#[tauri::command]
pub(crate) async fn browser_save_session(
    window: WebviewWindow,
    expected_revision: i64,
    tabs: Vec<SavedTab>,
    active_tab: Option<String>,
) -> Result<Session, String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::browser_private::store(&root,&owner,|s|s.save(&owner, expected_revision, tabs, active_tab))
    })
    .await
    .map_err(|_| "Browser metadata worker stopped")?
}

#[tauri::command]
pub(crate) async fn browser_bookmarks(
    window: WebviewWindow,
    request: crate::browser_store::bookmarks::Request,
) -> Result<crate::browser_store::bookmarks::Library, String> {
    let (root, owner) = context(&window)?;
    tauri::async_runtime::spawn_blocking(move || crate::browser_private::store(&root,&owner,|s|s.bookmarks(&owner,request)))
        .await
        .map_err(|_| "Bookmark worker stopped")?
}

#[tauri::command]
pub(crate) async fn browser_history(window: WebviewWindow, request: crate::browser_store::history::Request) -> Result<crate::browser_store::history::Page,String> {
    let (_,owner) = context(&window)?;
    if crate::browser_windows::private(&owner){return Ok(Default::default())}
    crate::browser::history_worker::request(owner,request).await
}

#[tauri::command]
pub(crate) async fn browser_list_profiles(window:WebviewWindow)->Result<Vec<crate::browser_store::profiles::Profile>,String>{
    let (root,owner)=context(&window)?;
    if crate::browser_windows::private(&owner){return Ok(Vec::new())}
    tauri::async_runtime::spawn_blocking(move||Store::open(&root)?.profiles()).await.map_err(|_|"Browser metadata worker stopped")?
}
