//! Desktop commands for the existing scene credential broker.

use crate::credential_broker;

#[tauri::command]
pub fn store_scene_credential(
    scene_id: String,
    provider: String,
    secret: String,
) -> Result<(), String> {
    credential_broker::store_scene_credential(&scene_id, &provider, &secret)
}

#[tauri::command]
pub fn delete_scene_credential(scene_id: String, provider: String) -> Result<(), String> {
    credential_broker::delete_scene_credential(&scene_id, &provider)
}

#[tauri::command]
pub fn scene_credential_status(
    scene_id: String,
    provider: String,
) -> Result<credential_broker::CredentialStatus, String> {
    credential_broker::scene_credential_status(&scene_id, &provider)
}
