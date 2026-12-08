//! Where the programs a user runs in a terminal live, on this machine.

use std::collections::HashMap;

/// For each name that is found, the full path of its program
/// (`cogno_host::executables`).
#[tauri::command]
pub async fn find_executables(names: Vec<String>) -> HashMap<String, String> {
    tauri::async_runtime::spawn_blocking(move || cogno_host::executables::find(&names))
        .await
        .unwrap_or_default()
}
