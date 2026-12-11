//! What `cogno mcp` in a terminal asks the window that shows it
//! (`Question::AskWindow`): what is open there, the settings. Only the
//! window knows; this is the channel from the host's question to that window
//! and back. The request and the reply are the window's own format, read by
//! nobody on the way.

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::hosts::HostState;
use crate::window_asks::WindowAsks;

/// Event to the window: a question to answer.
const QUESTION_EVENT: &str = "agent-question";
/// Nobody decides anything: a window that stays silent this long is not
/// answering.
const WAIT: std::time::Duration = std::time::Duration::from_secs(10);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Asked {
    request_id: String,
    /// The terminal the agent runs in.
    terminal_id: String,
    request: Value,
}

#[derive(Default)]
pub struct AgentQuestions {
    pending: WindowAsks<()>,
}

impl AgentQuestions {
    pub fn new() -> Self {
        Self::default()
    }

    /// Asks the window that shows `terminal_id`. `None` when no window shows
    /// it or none answered within `WAIT`.
    pub async fn ask(&self, app: &AppHandle, terminal_id: &str, request: Value) -> Option<Value> {
        let window = app.state::<HostState>().window_of(terminal_id)?;
        let (request_id, receiver) = self.pending.open(&window, ());
        let asked = Asked {
            request_id: request_id.clone(),
            terminal_id: terminal_id.to_string(),
            request,
        };
        let answer = match app.emit_to(window.as_str(), QUESTION_EVENT, asked) {
            Ok(()) => tokio::time::timeout(WAIT, receiver).await.ok(),
            Err(_) => None,
        };
        self.pending.forget(&request_id);
        answer.and_then(Result::ok).flatten()
    }
}

/// The window answers what `cogno mcp` asked it.
#[tauri::command]
pub fn agent_question_answer(
    window: tauri::WebviewWindow,
    state: State<'_, AgentQuestions>,
    request_id: String,
    answer: Value,
) -> bool {
    state
        .pending
        .answer(&request_id, window.label(), Some(answer))
}
