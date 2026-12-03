//! Questions a host passes on to this app (`Event::Asked`), and their
//! answers: `cogno action run` typed in a terminal this app shows, what git
//! and ssh ask in a run this app started, and what git asks its credential
//! helper in a run or in a terminal of this app. What they say is this app's
//! own format (`relayed`); the host only told whom they are for.

use cogno_host::protocol::{Addressee, RelayId};
use tauri::{AppHandle, Manager};

use crate::cli::{action_payload, CLI_ACTION_EVENT};
use crate::commands::askpass;
use crate::commands::run_questions::RunQuestions;
use crate::commands::window_registry::route;
use crate::host_connection::Answers;
use crate::relayed::{self, ActionRunStatus, Answer, Question};
use crate::runnable_actions::RunnableActionsState;
use crate::sign_ins::helper::{self, Reply};

/// What another machine is told that asks anything: nothing is done here for
/// it. An action would act on this machine, a sign-in would leave it.
fn refusal(question: Option<Question>) -> Answer {
    match question {
        Some(Question::RunAction { .. }) => Answer::ActionRun {
            status: ActionRunStatus::Refused,
        },
        _ => Answer::Unknown,
    }
}

/// Answers `question` of `host`, now or - for one the user or a provider has to
/// answer - later. Every question gets an answer: the one asking waits for it.
pub fn answer(
    app: &AppHandle,
    host: Option<&str>,
    relay: RelayId,
    to: Addressee,
    question: &str,
    answers: &Answers,
) {
    let answer_with = |answer: Answer| answers.answer(relay, relayed::encode(&answer));
    let later = |answer: std::pin::Pin<Box<dyn std::future::Future<Output = Answer> + Send>>| {
        let answers = answers.clone();
        tauri::async_runtime::spawn(async move {
            answers.answer(relay, relayed::encode(&answer.await));
        });
    };
    if host.is_some() {
        log::warn!(target: "host", "another machine asks something of this one; refused");
        answer_with(refusal(relayed::decode(question)));
        return;
    }
    match (to, relayed::decode(question)) {
        (Addressee::Terminal { terminal_id }, Some(Question::RunAction { name, args })) => {
            let status = app.state::<RunnableActionsState>().classify(&name);
            if status == ActionRunStatus::Dispatched {
                // In the window of the terminal it was typed in.
                let action = action_payload(&name, &args);
                route(app, CLI_ACTION_EVENT, action, Some(&terminal_id));
            }
            answer_with(Answer::ActionRun { status });
        }
        (Addressee::PromptSession { session }, Some(Question::Prompt { token, prompt })) => {
            let app = app.clone();
            later(Box::pin(async move {
                let answer = askpass::answer(&app, &session, &token, prompt).await;
                Answer::Prompt { answer }
            }));
        }
        // Git in a run this app started: only with the run's token.
        (
            Addressee::PromptSession { session },
            Some(Question::Credential {
                token: Some(token),
                request,
            }),
        ) => {
            if !app.state::<RunQuestions>().authorizes(&session, &token) {
                log::warn!(target: "sign_ins", "a credential request with a wrong token; unanswered");
                answer_with(Answer::Credential {
                    reply: Reply::Nothing,
                });
                return;
            }
            let app = app.clone();
            later(Box::pin(async move {
                let reply = helper::answer(&app, Some(&session), request).await;
                Answer::Credential { reply }
            }));
        }
        // Git typed in a terminal of this app.
        (Addressee::TerminalOwner { .. }, Some(Question::Credential { request, .. })) => {
            let app = app.clone();
            later(Box::pin(async move {
                let reply = helper::answer(&app, None, request).await;
                Answer::Credential { reply }
            }));
        }
        // Asked of something this Cogno does not know, or in words it does
        // not know: said at once, so the one asking does not wait in vain.
        _ => answer_with(Answer::Unknown),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn another_machine_is_refused_an_action_and_gets_no_answer_to_anything_else() {
        let action = Question::RunAction {
            name: "send_text".into(),
            args: vec!["x".into()],
        };
        let prompt = Question::Prompt {
            token: "t".into(),
            prompt: "Password?".into(),
        };

        assert_eq!(
            refusal(Some(action)),
            Answer::ActionRun {
                status: ActionRunStatus::Refused
            }
        );
        assert_eq!(refusal(Some(prompt)), Answer::Unknown);
        assert_eq!(refusal(None), Answer::Unknown);
    }
}
