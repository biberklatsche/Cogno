//! Askpass: what the ssh a command starts would ask on a terminal - a
//! passphrase, a host key, a password. The command has none, so the host
//! that runs it points `GIT_ASKPASS`/`SSH_ASKPASS` at this binary
//! (`Host::run`). Started that way it asks
//! through the host of this machine (`Question::Prompt`) and prints the
//! answer. The app owns the prompts of a session while its command runs
//! (`Request::OwnPrompts`), so the host passes them on to this app and no
//! other; it hands the prompt text to the window of the run as a question of
//! the kind `prompt` (`run_questions.rs`).

use super::run_questions::{Asked, RunQuestions, TOKEN_ENV};
use tauri::{AppHandle, Manager};

/// The kind of question a prompt text is.
const KIND: &str = "prompt";

/// The app side, for a prompt the host passed on: asks the window of the
/// run. `None` when the token is not the session's or no answer came.
pub async fn answer(app: &AppHandle, session: &str, token: &str, prompt: String) -> Option<String> {
    let questions = app.state::<RunQuestions>();
    if !questions.authorizes(session, token) {
        log::warn!(target: "askpass", "a prompt with a wrong token; refused");
        return None;
    }
    let payload = serde_json::json!({ "text": prompt });
    match questions.ask(app, session, KIND, payload).await {
        Asked::Answered(answer) => answer.as_str().map(str::to_string),
        Asked::Refused | Asked::Unanswered => None,
    }
}

/// The helper side: runs in the process git or ssh started, asks through the
/// host of this machine and prints the answer. Exit 1 means "no answer",
/// which the caller treats as a refused prompt.
pub fn run_helper(session_id: &str, prompt_args: &[String]) -> i32 {
    use crate::relayed::{self, Answer, Question};
    use cogno_host::protocol::Addressee;

    let Ok(endpoint) = crate::host_endpoint::host_endpoint() else {
        return 1;
    };
    let to = Addressee::PromptSession {
        session: session_id.to_string(),
    };
    let question = relayed::encode(&Question::Prompt {
        token: std::env::var(TOKEN_ENV).unwrap_or_default(),
        prompt: prompt_args.join(" "),
    });
    // As long as the user takes: the app gives up on its own (`run_questions`).
    let answered = cogno_host::once::ask(&endpoint, to, question, None);
    match answered.ok().and_then(|answer| relayed::decode(&answer)) {
        Some(Answer::Prompt {
            answer: Some(answer),
        }) => {
            println!("{answer}");
            0
        }
        _ => 1,
    }
}
