//! Askpass: what the ssh a command starts would ask on a terminal - a
//! passphrase, a host key, a password. The command has none, so
//! `GIT_ASKPASS`/`SSH_ASKPASS` point at this binary. Started that way it asks
//! through the host of this machine (`Question::Prompt`) and prints the
//! answer. The app owns the prompts of a session while its command runs
//! (`Request::OwnPrompts`), so the host passes them on to this app and no
//! other; it hands the prompt text to the window of the run as a question of
//! the kind `prompt` (`run_questions.rs`).

use super::run_questions::{Asked, RunQuestions, SESSION_ENV, TOKEN_ENV};
use tauri::{AppHandle, Manager};

/// Where ssh asks when it has no terminal, and whether it does so even when
/// it has one.
pub const SSH_ASKPASS_ENV: &str = "SSH_ASKPASS";
pub const SSH_ASKPASS_REQUIRE_ENV: &str = "SSH_ASKPASS_REQUIRE";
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

/// Makes ssh ask through this binary instead of a terminal it does not have:
/// `session_id` and `token` are what `open_session` took and gave. The helper
/// is told this app's host (`COGNO_HOST`), whatever environment the app
/// itself was started in. Returns the helper, or `None` when there is none to
/// point at and the process is left as it is.
pub fn point_ssh_at_helper(
    command: &mut std::process::Command,
    session_id: &str,
    token: &str,
) -> Option<std::path::PathBuf> {
    let helper = std::env::current_exe().ok()?;
    let host = crate::host_endpoint::own_host_endpoint().ok()?;
    command.env(SSH_ASKPASS_ENV, &helper);
    command.env(SSH_ASKPASS_REQUIRE_ENV, "force");
    command.env(SESSION_ENV, session_id);
    command.env(TOKEN_ENV, token);
    command.env(cogno_host::env_vars::COGNO_HOST, host);
    Some(helper)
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
