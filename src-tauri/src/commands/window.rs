use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::window::Color;
use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender};

use super::window_registry::WindowRegistry;

/// The event a window gets a quit request by.
const QUIT_REQUEST_EVENT: &str = "cogno-prepare-quit";
/// How long a window may take to say it got a request. One that stays silent
/// is loading or hung and is not waited for: quitting wins.
const QUIT_RECEIVED_TIMEOUT: Duration = Duration::from_secs(5);
/// Persistence has a 3 s frontend budget; a window that has not answered this
/// long after it was asked is not waited for.
const QUIT_PERSIST_TIMEOUT: Duration = Duration::from_secs(10);

/// What a window sends back for a quit request: that it got it, then its answer.
enum QuitMessage {
    Received,
    Answer(bool),
}

/// A request a window has not answered yet.
struct PendingQuit {
    window: String,
    messages: UnboundedSender<QuitMessage>,
}

/// Quitting wins (ARCHITECTURE.md 2.6): only a user's "no" keeps Cogno open.
/// A window that stays silent, closes, or fails counts as "yes".
#[derive(Default)]
pub struct QuitState {
    /// A quit is being prepared or was committed. Window creation is refused
    /// meanwhile; after the commit it stays refused until the process is gone.
    quitting: Mutex<bool>,
    /// By request id.
    pending: Mutex<HashMap<String, PendingQuit>>,
}

/// A quit every window agreed to and saved for. Dropping it calls the quit
/// off; `commit` right before the process ends keeps window creation refused.
pub struct QuitAttempt<'a> {
    state: &'a QuitState,
    committed: bool,
}

impl QuitAttempt<'_> {
    pub fn commit(mut self) {
        self.committed = true;
    }
}

impl Drop for QuitAttempt<'_> {
    fn drop(&mut self) {
        if !self.committed {
            *self.state.quitting_lock() = false;
        }
    }
}

/// A request sent to one window; dropping it forgets the request.
struct AskedWindow<'a> {
    state: &'a QuitState,
    request_id: String,
    messages: UnboundedReceiver<QuitMessage>,
    /// Both timeouts count from here, so windows asked together are waited
    /// for together, not one timeout after the other.
    asked_at: tokio::time::Instant,
}

impl AskedWindow<'_> {
    /// The window's answer. Without `answer_timeout` the answer is waited for
    /// as long as the window lives: its dialog is open, the user decides.
    async fn answer(mut self, answer_timeout: Option<Duration>) -> bool {
        await_quit_reply(
            &mut self.messages,
            self.asked_at + QUIT_RECEIVED_TIMEOUT,
            answer_timeout.map(|timeout| self.asked_at + timeout),
        )
        .await
    }
}

impl Drop for AskedWindow<'_> {
    fn drop(&mut self) {
        self.state.pending_lock().remove(&self.request_id);
    }
}

impl QuitState {
    // Unlike the other states, a poisoned lock is taken over here: a panic
    // elsewhere must not keep Cogno from quitting.
    fn quitting_lock(&self) -> MutexGuard<'_, bool> {
        self.quitting
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn pending_lock(&self) -> MutexGuard<'_, HashMap<String, PendingQuit>> {
        self.pending
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// No new window while quitting: it would miss the confirmation.
    fn refuse_while_quitting(&self) -> Result<(), String> {
        if *self.quitting_lock() {
            return Err("Cogno is quitting.".to_string());
        }
        Ok(())
    }

    /// The one way Cogno ends on purpose, whatever follows it - an exit or a
    /// restart into an update. One window after the other confirms (each may
    /// ask the user), then all save at once, whatever a window failed to do
    /// on the way. `None` when a user said no, or when a quit already runs.
    /// Rust alone enumerates windows.
    pub async fn prepare(&self, app: &tauri::AppHandle) -> Option<QuitAttempt<'_>> {
        let attempt = self.begin_quit()?;
        let windows: Vec<String> = app.webview_windows().into_keys().collect();

        for window in &windows {
            if let Some(asked) = self.ask(app, window, "confirm") {
                if !asked.answer(None).await {
                    return None;
                }
            }
        }

        self.save(app, "persist").await;
        Some(attempt)
    }

    /// Has all windows save at once and waits for them, each within its time.
    /// `phase` is "persist" when Cogno ends for sure, "save" when it may go on.
    pub async fn save(&self, app: &tauri::AppHandle, phase: &'static str) {
        let saving: Vec<_> = app
            .webview_windows()
            .keys()
            .filter_map(|window| self.ask(app, window, phase))
            .collect();
        for asked in saving {
            asked.answer(Some(QUIT_PERSIST_TIMEOUT)).await;
        }
    }

    /// `None` when a quit already runs: its dialogs are open, a second press
    /// adds nothing.
    fn begin_quit(&self) -> Option<QuitAttempt<'_>> {
        let mut quitting = self.quitting_lock();
        if *quitting {
            return None;
        }
        *quitting = true;
        Some(QuitAttempt {
            state: self,
            committed: false,
        })
    }

    /// Sends `phase` to the window. `None` when the window is gone or cannot
    /// be reached: it has nothing to say then.
    fn ask<'a>(
        &'a self,
        app: &tauri::AppHandle,
        window: &str,
        phase: &'static str,
    ) -> Option<AskedWindow<'a>> {
        app.get_webview_window(window)?;
        let request_id = uuid::Uuid::new_v4().to_string();
        let (sender, messages) = unbounded_channel();
        self.pending_lock().insert(
            request_id.clone(),
            PendingQuit {
                window: window.to_string(),
                messages: sender,
            },
        );
        let asked = AskedWindow {
            state: self,
            request_id: request_id.clone(),
            messages,
            asked_at: tokio::time::Instant::now(),
        };
        // To this window only: `emit` reaches every window.
        if let Err(error) = app.emit_to(
            window,
            QUIT_REQUEST_EVENT,
            QuitRequest { request_id, phase },
        ) {
            log::warn!(target: "window", "quit: cannot reach window {window}: {error}");
            return None;
        }
        Some(asked)
    }

    /// Passes a window's message on, if the request is this window's.
    fn deliver(&self, window: &str, request_id: &str, message: QuitMessage) {
        if let Some(pending) = self.pending_lock().get(request_id) {
            if pending.window == window {
                let _ = pending.messages.send(message);
            }
        }
    }

    pub fn cancel_window(&self, label: &str) {
        self.pending_lock()
            .retain(|_, pending| pending.window != label);
    }
}

/// Waits for a window to confirm receipt, then for its answer; an answer
/// without a receipt counts as both. A window that stays silent past
/// `received_by` or `answer_by`, or closes meanwhile, has said yes.
async fn await_quit_reply(
    messages: &mut UnboundedReceiver<QuitMessage>,
    received_by: tokio::time::Instant,
    answer_by: Option<tokio::time::Instant>,
) -> bool {
    let mut deadline = Some(received_by);
    loop {
        let message = match deadline {
            Some(at) => match tokio::time::timeout_at(at, messages.recv()).await {
                Ok(message) => message,
                Err(_) => return true,
            },
            None => messages.recv().await,
        };
        match message {
            Some(QuitMessage::Answer(accepted)) => return accepted,
            Some(QuitMessage::Received) => {
                deadline = answer_by;
            }
            None => return true,
        }
    }
}

#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct QuitRequest {
    request_id: String,
    phase: &'static str,
}

/// Quits once every window agreed and saved. False only when a user said no.
/// The `Result` is Tauri's: an async command with `State` must return one; it
/// never errs.
#[tauri::command]
pub async fn window_prepare_quit(
    app: tauri::AppHandle,
    state: State<'_, QuitState>,
) -> Result<bool, String> {
    Ok(quit(&app, &state).await)
}

/// Quits once every window agreed and saved; false when a user said no.
pub async fn quit(app: &tauri::AppHandle, state: &QuitState) -> bool {
    let Some(quit) = state.prepare(app).await else {
        return false;
    };
    quit.commit();
    app.exit(0);
    true
}

/// A window got a quit request and is working on it.
#[tauri::command]
pub fn window_receive_quit(
    window: tauri::WebviewWindow,
    state: State<'_, QuitState>,
    request_id: String,
) {
    state.deliver(window.label(), &request_id, QuitMessage::Received);
}

#[tauri::command]
pub fn window_answer_quit(
    window: tauri::WebviewWindow,
    state: State<'_, QuitState>,
    request_id: String,
    accepted: bool,
) {
    state.deliver(window.label(), &request_id, QuitMessage::Answer(accepted));
}

#[tauri::command]
pub async fn new_window(app: tauri::AppHandle) -> Result<(), String> {
    spawn_window(&app)
}

/// Opens a new window and shows it. None while quitting: it would miss the
/// confirmation.
pub fn spawn_window(app: &tauri::AppHandle) -> Result<(), String> {
    app.state::<QuitState>().refuse_while_quitting()?;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since| since.as_millis())
        .unwrap_or_default();
    let window = open_window(app, &format!("win-{}", millis)).map_err(|e| e.to_string())?;
    reveal(&window);
    Ok(())
}

/// Builds a window, hidden: it loads and runs all the same and waits for
/// `reveal`.
pub fn open_window(app: &tauri::AppHandle, label: &str) -> tauri::Result<tauri::WebviewWindow> {
    let builder = WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .title("")
        .inner_size(800.0, 600.0)
        .background_color(Color(0x0e, 0x19, 0x25, 0xff))
        // Its shells run on while it is hidden (`general.background`), and it
        // reads them: macOS would suspend it after a few minutes.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .visible(false);

    #[cfg(target_os = "macos")]
    let win_builder = builder.title_bar_style(tauri::TitleBarStyle::Overlay);

    #[cfg(not(target_os = "macos"))]
    let win_builder = builder.decorations(false);

    win_builder.build()
}

/// Shows the window in front, Cogno in the Dock with it.
pub fn reveal(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    sync_dock(window.app_handle(), None);
}

/// The window shows itself: it has something to ask.
#[tauri::command]
pub fn window_reveal(window: tauri::WebviewWindow) {
    reveal(&window);
}

/// The window the user last worked in, or any; `None` when there is none.
pub fn last_used(app: &tauri::AppHandle) -> Option<tauri::WebviewWindow> {
    app.state::<WindowRegistry>()
        .last_focused()
        .and_then(|label| app.get_webview_window(&label))
        .or_else(|| app.webview_windows().into_values().next())
}

/// Brings Cogno to the front: the window the user last worked in, or any, or
/// a new one when there is none. Every hidden window shows again with it:
/// nothing else would lead back to its shells.
pub fn bring_to_front(app: &tauri::AppHandle) {
    match last_used(app) {
        Some(front) => {
            for window in app.webview_windows().into_values() {
                if window.label() != front.label() && !is_on_screen(&window) {
                    let _ = window.show();
                }
            }
            reveal(&front);
        }
        None => {
            if let Err(error) = spawn_window(app) {
                log::warn!(target: "window", "Window could not be opened: {error}");
            }
        }
    }
}

/// Whether the user can get at the window: it is shown, or minimized, which
/// macOS does not count as visible.
fn is_on_screen(window: &tauri::WebviewWindow) -> bool {
    window.is_visible().unwrap_or(false)
        || (cfg!(target_os = "macos") && window.is_minimized().unwrap_or(false))
}

/// Whether a window other than `except` is on the screen, minimized or not.
pub fn has_visible_window(app: &tauri::AppHandle, except: Option<&str>) -> bool {
    app.webview_windows()
        .into_iter()
        .any(|(label, window)| Some(label.as_str()) != except && is_on_screen(&window))
}

/// Whether there is a window, and none is hidden.
pub fn all_windows_visible(app: &tauri::AppHandle) -> bool {
    let windows = app.webview_windows();
    !windows.is_empty() && windows.values().all(is_on_screen)
}

/// macOS: Cogno is in the Dock while a window other than `except` can be
/// seen. Elsewhere an app without windows has no place to leave.
#[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
pub fn sync_dock(app: &tauri::AppHandle, except: Option<&str>) {
    #[cfg(target_os = "macos")]
    {
        let policy = if has_visible_window(app, except) {
            tauri::ActivationPolicy::Regular
        } else {
            tauri::ActivationPolicy::Accessory
        };
        if let Err(error) = app.set_activation_policy(policy) {
            log::warn!(target: "window", "Dock icon could not be changed: {error}");
        }
    }
}

/// Claim a workspace for this window. If another window already holds it, that
/// window is focused instead and its label comes back, so a workspace is only
/// ever open in one window. `None` means the claim succeeded; a held workspace
/// is an answer, not an error.
#[tauri::command]
pub fn window_claim_workspace(
    window: tauri::WebviewWindow,
    registry: State<'_, WindowRegistry>,
    workspace_id: String,
) -> Option<String> {
    let holder = registry
        .claim_workspace(&workspace_id, window.label())
        .err()?;
    if let Some(other) = window.app_handle().get_webview_window(&holder) {
        reveal(&other);
    }
    Some(holder)
}

/// Release a workspace this window holds.
#[tauri::command]
pub fn window_release_workspace(
    window: tauri::WebviewWindow,
    registry: State<'_, WindowRegistry>,
    workspace_id: String,
) {
    registry.release_workspace(&workspace_id, window.label());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn runtime() -> tokio::runtime::Runtime {
        tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .unwrap()
    }

    const SHORT: Duration = Duration::from_millis(20);
    const LONG: Duration = Duration::from_secs(1);

    fn within(timeout: Duration) -> tokio::time::Instant {
        tokio::time::Instant::now() + timeout
    }

    /// A pending request as `ask` leaves it, without a Tauri app.
    fn pending<'a>(state: &'a QuitState, window: &str, request_id: &str) -> AskedWindow<'a> {
        let (sender, messages) = unbounded_channel();
        state.pending_lock().insert(
            request_id.to_string(),
            PendingQuit {
                window: window.to_string(),
                messages: sender,
            },
        );
        AskedWindow {
            state,
            request_id: request_id.to_string(),
            messages,
            asked_at: tokio::time::Instant::now(),
        }
    }

    #[test]
    fn destroying_a_window_cancels_only_its_pending_requests() {
        let state = QuitState::default();
        let mut a = pending(&state, "win-a", "r1");
        let mut b = pending(&state, "win-b", "r2");
        state.cancel_window("win-a");
        assert!(matches!(
            a.messages.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Disconnected)
        ));
        assert!(matches!(
            b.messages.try_recv(),
            Err(tokio::sync::mpsc::error::TryRecvError::Empty)
        ));
    }

    #[test]
    fn a_window_cannot_answer_another_windows_request() {
        let state = QuitState::default();
        let mut asked = pending(&state, "win-a", "r1");
        state.deliver("win-b", "r1", QuitMessage::Answer(true));
        assert!(asked.messages.try_recv().is_err());
        state.deliver("win-a", "r1", QuitMessage::Answer(true));
        assert!(asked.messages.try_recv().is_ok());
    }

    #[test]
    fn a_finished_request_is_forgotten() {
        let state = QuitState::default();
        drop(pending(&state, "win-a", "r1"));
        assert!(state.pending_lock().is_empty());
    }

    #[test]
    fn only_one_quit_can_run_at_a_time_and_a_cancelled_one_frees_the_way() {
        let state = QuitState::default();
        let first = state.begin_quit();
        assert!(first.is_some());
        assert!(state.begin_quit().is_none());
        drop(first);
        assert!(state.begin_quit().is_some());
    }

    #[test]
    fn window_creation_is_refused_during_quit_and_after_commit() {
        let state = QuitState::default();
        assert!(state.refuse_while_quitting().is_ok());
        let attempt = state.begin_quit().unwrap();
        assert!(state.refuse_while_quitting().is_err());
        attempt.commit();
        assert!(state.refuse_while_quitting().is_err());
    }

    #[test]
    fn a_window_that_never_confirms_receipt_counts_as_yes_quickly() {
        runtime().block_on(async {
            let (_sender, mut messages) = unbounded_channel();
            assert!(await_quit_reply(&mut messages, within(SHORT), None).await);
        });
    }

    #[test]
    fn a_confirmed_window_is_waited_for_until_it_answers_or_closes() {
        runtime().block_on(async {
            let (sender, mut messages) = unbounded_channel();
            sender.send(QuitMessage::Received).unwrap();
            let waiting =
                tokio::time::timeout(SHORT, await_quit_reply(&mut messages, within(LONG), None));
            assert!(
                waiting.await.is_err(),
                "no deadline while the dialog is open"
            );

            sender.send(QuitMessage::Answer(false)).unwrap();
            assert!(!await_quit_reply(&mut messages, within(LONG), None).await);

            let (sender, mut messages) = unbounded_channel();
            sender.send(QuitMessage::Received).unwrap();
            drop(sender);
            assert!(await_quit_reply(&mut messages, within(LONG), None).await);
        });
    }

    #[test]
    fn a_save_is_waited_for_only_so_long() {
        runtime().block_on(async {
            let (sender, mut messages) = unbounded_channel();
            sender.send(QuitMessage::Received).unwrap();
            assert!(await_quit_reply(&mut messages, within(LONG), Some(within(SHORT))).await);
        });
    }

    #[test]
    fn windows_asked_together_are_waited_for_together() {
        runtime().block_on(async {
            let state = QuitState::default();
            let first = pending(&state, "win-a", "r1");
            let second = pending(&state, "win-b", "r2");
            state.deliver("win-a", "r1", QuitMessage::Received);
            state.deliver("win-b", "r2", QuitMessage::Received);
            let started = tokio::time::Instant::now();
            assert!(first.answer(Some(LONG)).await);
            assert!(second.answer(Some(LONG)).await);
            assert!(
                started.elapsed() < LONG + LONG / 2,
                "the second window's timeout started only after the first one's"
            );
        });
    }

    #[test]
    fn an_answer_without_a_receipt_counts_as_both() {
        runtime().block_on(async {
            let (sender, mut messages) = unbounded_channel();
            sender.send(QuitMessage::Answer(false)).unwrap();
            assert!(!await_quit_reply(&mut messages, within(LONG), None).await);
        });
    }
}
