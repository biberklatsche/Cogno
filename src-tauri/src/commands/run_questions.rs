//! What a process the command runner started asks the window that started
//! it. Such a process has no terminal; whatever it would ask there comes
//! through a helper - this binary under another name - that asks the
//! running Cogno through the host of this machine (`relayed.rs`). This is
//! the channel from there to the window and back: a question of some kind
//! with a payload, and its answer.
//!
//! The channel knows no kind. Askpass brings what ssh would print
//! (`askpass.rs`), git's credential helper brings credential requests
//! (`sign_ins/helper.rs`); each names its kind and reads its own answer.
//!
//! One runner session is one running command. The caller names its id and
//! says which kinds it answers, so a question nobody would answer never
//! reaches a window. Each session has a token of its own, and the app answers
//! a helper only with it. Everything the command starts inherits its
//! environment (hooks in a repository, remote helpers): with the token such
//! a process can at most ask its own run's window.

use crate::window_asks::WindowAsks;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, State};

/// Names the runner session to the helpers a command starts.
pub const SESSION_ENV: &str = cogno_host::env_vars::COGNO_RUN_SESSION;
/// The session's token, which a helper presents with what it asks.
pub const TOKEN_ENV: &str = cogno_host::env_vars::COGNO_RUN_TOKEN;
/// Event to the window: a question to answer.
const QUESTION_EVENT: &str = "run-question";
/// Event to the window: the command ended, the question is moot.
const CLOSED_EVENT: &str = "run-question-closed";
/// How long a question may stay open before the helper gets no answer. The
/// person may take a while; the runner's timeout pauses meanwhile.
const WAIT: std::time::Duration = std::time::Duration::from_secs(30 * 60);
/// How long a window gets to say it heard a notice (`tell`).
const NOTICE_WAIT: std::time::Duration = std::time::Duration::from_secs(10);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Question {
    request_id: String,
    /// The runner session the caller named when it started the command.
    session_id: String,
    kind: String,
    payload: Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Closed {
    request_id: String,
}

struct Session {
    /// The window that started the command.
    window: String,
    /// What the run's processes present to the helpers' endpoints.
    token: String,
    /// The kinds of question the run has somebody for.
    answers: Vec<String>,
}

#[derive(Default)]
pub struct RunQuestions {
    sessions: Mutex<HashMap<String, Session>>,
    /// Each open question, noted with the runner session it belongs to.
    pending: WindowAsks<String>,
}

impl RunQuestions {
    pub fn new() -> Self {
        Self::default()
    }

    /// A command with the caller's session id starts in `window` and answers
    /// questions of the kinds in `answers`. Returns the token its processes
    /// present to this app.
    pub fn open_session(&self, session_id: &str, window: &str, answers: Vec<String>) -> String {
        let token = uuid::Uuid::new_v4().simple().to_string();
        self.sessions.lock().unwrap().insert(
            session_id.to_string(),
            Session {
                window: window.to_string(),
                token: token.clone(),
                answers,
            },
        );
        token
    }

    /// Whether `token` is the one this session's processes were given.
    pub fn authorizes(&self, session_id: &str, token: &str) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .get(session_id)
            .is_some_and(|session| session.token == token)
    }

    /// The command ended: questions still open get no answer and the window closes their dialog.
    pub fn close_session(&self, app: &AppHandle, session_id: &str) {
        self.sessions.lock().unwrap().remove(session_id);
        for (request_id, entry) in self.pending.forget_where(|session| session == session_id) {
            let window = entry.window.clone();
            entry.close();
            let _ = app.emit_to(window.as_str(), CLOSED_EVENT, Closed { request_id });
        }
    }

    /// Whether a question of this session waits for the user - the runner's timeout pauses then.
    pub fn has_pending(&self, session_id: &str) -> bool {
        self.pending.any(|session| session == session_id)
    }

    /// Asks the session's window a question of `kind` and waits for the
    /// answer. `Unanswered` when the run has nobody for the kind, its window
    /// is gone (closed while the command still ran) or the run is over:
    /// nobody could answer, so the process learns that now rather than after
    /// the full wait. `Refused` when the window said no or did not answer
    /// within `WAIT` - the question is forgotten then, so the run's timeout
    /// counts again.
    pub async fn ask(
        &self,
        app: &AppHandle,
        session_id: &str,
        kind: &str,
        payload: Value,
    ) -> Asked {
        self.ask_within(WAIT, app, session_id, kind, payload).await
    }

    /// Tells the session's window something of `kind` and waits until it has
    /// heard - no longer than `NOTICE_WAIT`: nobody has to decide anything,
    /// so a window that stays silent must not hold the process up.
    pub async fn tell(&self, app: &AppHandle, session_id: &str, kind: &str, payload: Value) {
        self.ask_within(NOTICE_WAIT, app, session_id, kind, payload)
            .await;
    }

    async fn ask_within(
        &self,
        wait: std::time::Duration,
        app: &AppHandle,
        session_id: &str,
        kind: &str,
        payload: Value,
    ) -> Asked {
        let Some((request_id, receiver)) = self.request(app, session_id, kind, payload) else {
            return Asked::Unanswered;
        };
        let answer = match tokio::time::timeout(wait, receiver).await {
            Ok(received) => received.ok().flatten(),
            Err(_) => {
                self.expire(app, &request_id);
                None
            }
        };
        answer.map_or(Asked::Refused, Asked::Answered)
    }

    fn request(
        &self,
        app: &AppHandle,
        session_id: &str,
        kind: &str,
        payload: Value,
    ) -> Option<(String, tokio::sync::oneshot::Receiver<Option<Value>>)> {
        // The session stays locked until the question is among the pending
        // ones: the session closing in between would leave a question open
        // that no end of a run closes any more.
        let sessions = self.sessions.lock().unwrap();
        let session = sessions.get(session_id)?;
        if !session.answers.iter().any(|answered| answered == kind) {
            return None;
        }
        let window = session.window.clone();
        if app.get_webview_window(&window).is_none() {
            log::warn!(target: "run_questions", "question for a closed window {window}; unanswered");
            return None;
        }
        let (request_id, receiver) = self.pending.open(&window, session_id.to_string());
        drop(sessions);
        let _ = app.emit_to(
            window.as_str(),
            QUESTION_EVENT,
            Question {
                request_id: request_id.clone(),
                session_id: session_id.to_string(),
                kind: kind.to_string(),
                payload,
            },
        );
        Some((request_id, receiver))
    }

    /// Nobody answered in time: the question is forgotten, so the run's
    /// timeout counts again, and the window drops its dialog.
    fn expire(&self, app: &AppHandle, request_id: &str) {
        if let Some(entry) = self.pending.forget(request_id) {
            let _ = app.emit_to(
                entry.window.as_str(),
                CLOSED_EVENT,
                Closed {
                    request_id: request_id.to_string(),
                },
            );
        }
    }
}

/// How a question to a run's window ended.
#[derive(Debug, Clone, PartialEq)]
pub enum Asked {
    Answered(Value),
    /// The window said no, or let the question run out.
    Refused,
    /// Nobody could be asked.
    Unanswered,
}

/// The window answers a question; `None` refuses it.
#[tauri::command]
pub fn run_question_answer(
    window: tauri::WebviewWindow,
    state: State<'_, RunQuestions>,
    request_id: String,
    answer: Option<Value>,
) -> bool {
    state.pending.answer(&request_id, window.label(), answer)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_token_opens_only_its_own_session() {
        let state = RunQuestions::new();
        let first = state.open_session("s1", "main", vec![]);
        let second = state.open_session("s2", "main", vec![]);

        assert!(state.authorizes("s1", &first));
        assert!(state.authorizes("s2", &second));
        assert!(!state.authorizes("s1", &second));
        assert!(!state.authorizes("s3", &first));
        assert!(!state.authorizes("s1", ""));
    }

    #[test]
    fn a_session_is_pending_only_while_a_question_is_open() {
        let state = RunQuestions::new();
        state.open_session("s1", "main", vec![]);
        assert!(!state.has_pending("s1"));
        // The receiver must live for the answer to arrive.
        let (request_id, _receiver) = state.pending.open("main", "s1".into());

        assert!(state.has_pending("s1"));
        assert!(state
            .pending
            .answer(&request_id, "main", Some(Value::from("secret"))));
        assert!(!state.has_pending("s1"));
    }

    #[test]
    fn an_expired_question_no_longer_counts_as_pending() {
        let state = RunQuestions::new();
        state.open_session("s1", "main", vec![]);
        let (request_id, _receiver) = state.pending.open("main", "s1".into());

        assert!(state.pending.forget(&request_id).is_some());

        assert!(!state.has_pending("s1"));
    }
}
