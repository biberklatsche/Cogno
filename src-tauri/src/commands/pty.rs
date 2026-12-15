use cogno_host::protocol::{
    Request, SessionInfo, SessionPlacement, ShellProfile, SpawnOptions, TerminalSize,
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Manager, State};

use crate::command_error::CommandResult;
use crate::hosts::{HostState, SessionState, Spawned};

/// A `git push` typed in the shell uses a sign-in made in Cogno: git includes
/// Cogno's config file and asks this binary (sign_ins/git_config.rs). Behind
/// config the profile or the app's own environment already brings.
pub(crate) fn add_sign_ins(app: &AppHandle, profile: &mut ShellProfile) {
    let env = profile.env.get_or_insert_default();
    let existing = env
        .get("GIT_CONFIG_COUNT")
        .cloned()
        .or_else(|| std::env::var("GIT_CONFIG_COUNT").ok());
    let sign_ins = app.state::<crate::sign_ins::SignIns>();
    env.extend(
        crate::sign_ins::git_config::environment_for(sign_ins.cogno_home(), existing.as_deref())
            .variables,
    );
}

/// Starts a shell on this machine (`host_start_shell` does on another).
#[tauri::command]
pub async fn pty_spawn(
    app: AppHandle,
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    mut options: SpawnOptions,
    on_data: Channel<InvokeResponseBody>,
) -> CommandResult<Spawned> {
    add_sign_ins(&app, &mut options.profile);
    hosts
        .spawn(options, window.label().to_string(), on_data)
        .await
}

/// Shows a shell that already runs on `host` in the calling window: what the
/// host kept of its output comes first, then what the shell writes. Whoever
/// showed it before is told that it was taken over.
#[tauri::command]
pub async fn pty_attach(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    host: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> CommandResult<SessionInfo> {
    hosts
        .attach(host, terminal_id, window.label().to_string(), on_data)
        .await
}

/// Lets the calling window read along a shell that another Cogno shows on
/// `host`: what the host kept of its output comes first, then what the shell
/// writes, and its size whenever that changes. Nothing is typed or sized
/// through it.
#[tauri::command]
pub async fn pty_watch(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    host: Option<String>,
    on_data: Channel<InvokeResponseBody>,
) -> CommandResult<SessionInfo> {
    hosts
        .watch(host, terminal_id, window.label().to_string(), on_data)
        .await
}

/// The calling window reads the shell along no more.
#[tauri::command]
pub async fn pty_unwatch(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    host: Option<String>,
) -> CommandResult<()> {
    hosts
        .unwatch(host, window.label().to_string(), terminal_id)
        .await
}

/// The calling window follows the shell: how it stands now, and from now on
/// on `pty-session-state:<terminal id>`.
#[tauri::command]
pub async fn pty_follow(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    host: Option<String>,
) -> CommandResult<SessionState> {
    hosts
        .follow(host, window.label().to_string(), terminal_id)
        .await
}

/// The calling window, which shows the shell, ends everybody reading it
/// along.
#[tauri::command]
pub async fn pty_stop_read_along(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
) -> CommandResult<()> {
    let label = window.label().to_string();
    hosts
        .request(
            label.clone(),
            Request::PtyStopReadAlong {
                terminal_id,
                window: label,
            },
        )
        .await
        .map(|_| ())
}

/// Says where the shell sits in this Cogno (workspace, tab, title,
/// directory), for another Cogno to find it by.
#[tauri::command]
pub async fn pty_place(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    host: Option<String>,
    terminal_id: String,
    placement: SessionPlacement,
) -> CommandResult<()> {
    hosts
        .place(host, window.label().to_string(), terminal_id, placement)
        .await
}

#[tauri::command]
pub fn pty_write(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    data: String,
) -> CommandResult<()> {
    hosts.post(window.label(), Request::PtyWrite { terminal_id, data })
}

/// Waited for: the caller wants to know that the shell has no line editor
/// to act on, and what it types next must come after. On a blocking worker:
/// the shell takes the action when it gets to it.
#[tauri::command]
pub async fn pty_execute_line_editor_action(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    action: String,
    payload_json: Option<String>,
) -> CommandResult<()> {
    hosts
        .request(
            window.label().to_string(),
            Request::PtyLineEditorAction {
                terminal_id,
                action,
                payload_json,
            },
        )
        .await
        .map(|_| ())
}

#[tauri::command]
pub fn pty_resize(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    size: TerminalSize,
) -> CommandResult<()> {
    hosts.post(window.label(), Request::PtyResize { terminal_id, size })
}

/// The pane of a shell on `host` (this machine when none is named) is gone for
/// good: the shell ends if it belongs to this window or machine, and is let
/// go if it was borrowed.
#[tauri::command]
pub async fn pty_pane_closed(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    host: Option<String>,
    terminal_id: String,
) -> CommandResult<()> {
    hosts
        .pane_closed(host, window.label().to_string(), terminal_id)
        .await
}

/// The webview's acknowledgement that it has taken in every chunk up to and
/// including `seq`.
#[tauri::command]
pub fn pty_ack(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    channel: u32,
    seq: u32,
) -> CommandResult<()> {
    hosts.acknowledge(window.label(), terminal_id, channel, seq)
}

/// The webview has taken in what was played back to it, and its pane has
/// `size` - none while the pane is not shown.
#[tauri::command]
pub fn pty_replayed(
    window: tauri::WebviewWindow,
    hosts: State<'_, HostState>,
    terminal_id: String,
    size: Option<TerminalSize>,
) -> CommandResult<()> {
    hosts.replayed(window.label(), terminal_id, size)
}
