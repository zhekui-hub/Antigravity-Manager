// Author: zhekui
// Purpose: Expose macOS multi-instance profile and read-only account pool Tauri commands.
// Main functions:
//   list_antigravity_profiles(), create_antigravity_profile(), update_antigravity_profile(): Profile CRUD.
//   switch_antigravity_profile(), stop_antigravity_profile(), delete_antigravity_profile(): Lifecycle ops.
//   import_profile_refresh_token(), list_profile_pool_accounts(), assign_pool_account_to_profile(),
//   spawn_profile_from_pool_account(): Quick login via refresh token or read-only account pool.

use crate::modules::profiles::{self, ImportTokenResult, PoolAccountInfo, ProfileInfo};
use std::path::PathBuf;

#[tauri::command]
pub async fn list_antigravity_profiles() -> Result<Vec<ProfileInfo>, String> {
    tokio::task::spawn_blocking(profiles::list)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn create_antigravity_profile(
    name: Option<String>,
    label: Option<String>,
    color: Option<String>,
) -> Result<ProfileInfo, String> {
    tokio::task::spawn_blocking(move || {
        profiles::create(name.as_deref(), label.as_deref(), color.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn update_antigravity_profile(
    name: String,
    label: Option<String>,
    color: Option<String>,
) -> Result<ProfileInfo, String> {
    tokio::task::spawn_blocking(move || profiles::update(&name, label.as_deref(), color.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn switch_antigravity_profile(
    name: String,
    project_path: Option<PathBuf>,
) -> Result<u32, String> {
    profiles::switch(&name, project_path.as_deref()).await
}

#[tauri::command]
pub async fn stop_antigravity_profile(name: String) -> Result<bool, String> {
    profiles::stop(&name).await
}

#[tauri::command]
pub async fn delete_antigravity_profile(name: String) -> Result<(), String> {
    profiles::delete(&name).await
}

#[tauri::command]
pub async fn import_profile_refresh_token(
    name: String,
    refresh_token: String,
    launch_after: Option<bool>,
) -> Result<ImportTokenResult, String> {
    profiles::import_refresh_token(&name, &refresh_token, launch_after.unwrap_or(true)).await
}

#[tauri::command]
pub async fn list_profile_pool_accounts() -> Result<Vec<PoolAccountInfo>, String> {
    tokio::task::spawn_blocking(profiles::list_pool_accounts)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn assign_pool_account_to_profile(
    name: String,
    account_id: String,
    launch_after: Option<bool>,
) -> Result<ImportTokenResult, String> {
    profiles::assign_pool_account(&name, &account_id, launch_after.unwrap_or(true)).await
}

#[tauri::command]
pub async fn spawn_profile_from_pool_account(
    account_id: String,
    label: Option<String>,
    color: Option<String>,
) -> Result<ImportTokenResult, String> {
    profiles::spawn_from_pool_account(&account_id, label.as_deref(), color.as_deref()).await
}
