//! The files of the machine a session runs on, as a feature reads them in
//! that session's context: each command asks the host of the session
//! (`Request::ReadTextFile`, `PathExists`, `ListDir`, `WatchPath`), on this
//! machine as on another.

use cogno_host::protocol::{DirEntry, Request, Response, WatchId};
use serde::Serialize;
use tauri::ipc::Channel;
use tauri::State;

use crate::command_error::{CommandError, CommandResult};
use crate::hosts::HostState;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    pub content: String,
    /// The file is longer than what was read.
    pub truncated: bool,
}

#[tauri::command]
pub async fn session_read_text_file(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    path: String,
    max_bytes: Option<u64>,
) -> CommandResult<TextFile> {
    let request = Request::ReadTextFile {
        terminal_id,
        path,
        max_bytes,
    };
    match hosts.request(window.label().to_string(), request).await? {
        Response::TextFile { content, truncated } => Ok(TextFile { content, truncated }),
        _ => Err(CommandError::unexpected_reply()),
    }
}

#[tauri::command]
pub async fn session_path_exists(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    path: String,
) -> CommandResult<bool> {
    let request = Request::PathExists { terminal_id, path };
    match hosts.request(window.label().to_string(), request).await? {
        Response::Exists { exists } => Ok(exists),
        _ => Err(CommandError::unexpected_reply()),
    }
}

#[tauri::command]
pub async fn session_list_dir(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    path: String,
) -> CommandResult<Vec<DirEntry>> {
    let request = Request::ListDir { terminal_id, path };
    match hosts.request(window.label().to_string(), request).await? {
        Response::Dir { entries } => Ok(entries),
        _ => Err(CommandError::unexpected_reply()),
    }
}

/// `on_change` hears whenever something under `path` changed, once for a
/// burst of changes, until `session_unwatch_path` names the returned watch
/// or the connection to the session's host ends.
#[tauri::command]
pub async fn session_watch_path(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    path: String,
    on_change: Channel<()>,
) -> CommandResult<WatchId> {
    hosts
        .watch_path(window.label().to_string(), terminal_id, path, on_change)
        .await
}

#[tauri::command]
pub async fn session_unwatch_path(
    hosts: State<'_, HostState>,
    watch: WatchId,
) -> CommandResult<()> {
    hosts.unwatch_path(watch).await;
    Ok(())
}
