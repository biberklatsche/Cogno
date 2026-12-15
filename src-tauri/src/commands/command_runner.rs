use crate::command_error::{CommandError, CommandResult};
use crate::commands::run_questions::RunQuestions;
use crate::hosts::HostState;
use cogno_host::protocol::{Request, Response, RunSpec};
use serde::Serialize;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandRunnerResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    /// The process printed more than the result holds.
    pub truncated: bool,
}

/// Runs a process without a terminal for the session `terminal_id` of the
/// calling window, on the machine that session runs on: the host there
/// starts it and gives it its environment (`Request::Run`). `stdin`, when
/// given, is written to the process and closed. Whatever the process would
/// ask on a terminal (git credentials, an ssh passphrase, a host key)
/// reaches the window that started it through a helper instead, tagged with
/// the caller's `prompt_session` so the window knows which run is asking.
/// `answers` names the kinds of question that run has somebody for
/// (`run_questions.rs`); any other gets no answer. `timeout_ms` is idle
/// time: the process is ended once it has neither produced output nor had a
/// prompt open for that long. Of what it prints, `max_output_bytes` are
/// kept at most.
// One parameter per invoke key: that is how a Tauri command takes its arguments.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn command_runner_execute(
    app: AppHandle,
    window: tauri::Window,
    terminal_id: String,
    program: String,
    args: Vec<String>,
    cwd: String,
    timeout_ms: Option<u64>,
    stdin: Option<String>,
    max_output_bytes: Option<u64>,
    prompt_session: String,
    answers: Vec<String>,
) -> CommandResult<CommandRunnerResult> {
    let prompt_token =
        app.state::<RunQuestions>()
            .open_session(&prompt_session, window.label(), answers);
    let request = Request::Run {
        terminal_id,
        run: Box::new(RunSpec {
            program,
            args,
            cwd,
            stdin,
            timeout_ms,
            max_output_bytes,
            prompt_session: prompt_session.clone(),
            prompt_token,
        }),
    };
    let reply = app
        .state::<HostState>()
        .run(window.label().to_string(), prompt_session.clone(), request)
        .await;
    app.state::<RunQuestions>()
        .close_session(&app, &prompt_session);

    match reply? {
        Response::Ran {
            stdout,
            stderr,
            exit_code,
            truncated,
        } => Ok(CommandRunnerResult {
            stdout,
            stderr,
            exit_code,
            truncated,
        }),
        _ => Err(CommandError::unexpected_reply()),
    }
}
