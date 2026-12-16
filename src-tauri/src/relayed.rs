//! What a process asks a Cogno through the host of its machine, and what the
//! Cogno answers (ARCHITECTURE.md 2.7.1, "Weitergabe"). The host routes it
//! by its addressee and reads none of it: it is this app's format, on both
//! ends - the `cogno` command line that asks and the app that answers.

use serde::{de::DeserializeOwned, Deserialize, Serialize};

/// A question for the Cogno that shows a terminal (`Addressee::Terminal`),
/// owns its session (`Addressee::TerminalOwner`) or owns a prompt session
/// (`Addressee::PromptSession`), or for the Cogno of this machine
/// (`Addressee::ThisMachine`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Question {
    /// `cogno action run`, typed in the terminal, or `run_action` of
    /// `cogno mcp`.
    RunAction { name: String, args: Vec<String> },
    /// `cogno mcp`: which actions there are.
    ListActions,
    /// `cogno mcp`: something only a window knows - what is open there, the
    /// settings. The request is the window's own format
    /// (`agent_questions.rs`), passed on unread.
    AskWindow { request: serde_json::Value },
    /// What git or ssh asks; `token` is the one the session's processes got.
    Prompt { token: String, prompt: String },
    /// What git asks its credential helper (`sign_ins/helper.rs`). From a
    /// run of the command runner it comes with the run's `token`; typed in a
    /// terminal, without one.
    Credential {
        token: Option<String>,
        request: crate::sign_ins::helper::Request,
    },
    /// A question of a later Cogno.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Answer {
    ActionRun {
        status: ActionRunStatus,
    },
    /// `None`: nobody answered, the prompt counts as refused.
    Prompt {
        answer: Option<String>,
    },
    Credential {
        reply: crate::sign_ins::helper::Reply,
    },
    Actions {
        actions: Vec<ListedAction>,
    },
    /// `None`: the window did not answer.
    Window {
        reply: Option<serde_json::Value>,
    },
    /// Cogno runs, but has no window open to act in.
    NoWindow,
    /// Asked from a terminal another machine shows: nothing is done for it.
    Refused,
    /// The question was not one this Cogno knows.
    #[serde(other)]
    Unknown,
}

/// What became of `cogno action run`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ActionRunStatus {
    Dispatched,
    /// Its feature is off.
    Inactive,
    NotFound,
    #[serde(other)]
    Unknown,
}

/// An action as `cogno mcp` lists it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedAction {
    pub name: String,
    pub description: String,
    /// `dispatched` runs; `inactive` belongs to a feature that is off.
    pub status: ActionRunStatus,
}

/// What a terminal another machine shows is told when it asks for anything.
pub const SHOWN_ELSEWHERE: &str =
    "Refused: this terminal is shown on another machine, and it does not act for this one.";

/// What is said when Cogno runs without a window to act in.
pub const NO_WINDOW: &str = "Cogno has no window open. Nothing was done.";

/// The terminal this process runs in, as the host that started its shell
/// named it; none outside a Cogno terminal.
pub fn own_terminal_id() -> Option<String> {
    std::env::var(cogno_host::env_vars::COGNO_TERMINAL_ID)
        .ok()
        .filter(|id| !id.is_empty())
}

/// Asks the Cogno that shows `terminal_id` - the one of this machine when
/// `None` -, through the host of this machine at `endpoint`. `Ok(None)`: it
/// answered in words this one cannot read.
pub fn ask_cogno(
    endpoint: &std::path::Path,
    terminal_id: Option<String>,
    question: &Question,
    patience: std::time::Duration,
) -> Result<Option<Answer>, cogno_host::once::AskError> {
    use cogno_host::protocol::Addressee;
    let to = match terminal_id {
        Some(terminal_id) => Addressee::Terminal { terminal_id },
        None => Addressee::ThisMachine,
    };
    let answer = cogno_host::once::ask(
        endpoint,
        to,
        encode(question),
        Some(std::time::Instant::now() + patience),
    )?;
    Ok(decode(&answer))
}

/// As the host carries it: JSON text.
pub fn encode<T: Serialize>(message: &T) -> String {
    serde_json::to_string(message).expect("relayed messages serialize")
}

/// From the host's text; what this Cogno cannot read is `None`.
pub fn decode<T: DeserializeOwned>(text: &str) -> Option<T> {
    serde_json::from_str(text).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_question_and_its_answer_cross_the_host_as_json() {
        let asked = Question::RunAction {
            name: "new_tab".into(),
            args: vec![],
        };
        assert_eq!(
            encode(&asked),
            r#"{"type":"runAction","name":"new_tab","args":[]}"#
        );
        assert_eq!(decode::<Question>(&encode(&asked)), Some(asked));

        let answered = Answer::ActionRun {
            status: ActionRunStatus::Inactive,
        };
        assert_eq!(decode::<Answer>(&encode(&answered)), Some(answered));
    }

    #[test]
    fn what_cogno_mcp_asks_crosses_the_host_as_json() {
        let asked = Question::AskWindow {
            request: serde_json::json!({ "tool": "get_state", "arguments": {} }),
        };
        assert_eq!(
            encode(&asked),
            r#"{"type":"askWindow","request":{"arguments":{},"tool":"get_state"}}"#
        );
        assert_eq!(decode::<Question>(&encode(&asked)), Some(asked));
        assert_eq!(
            decode::<Question>(r#"{"type":"listActions"}"#),
            Some(Question::ListActions)
        );

        let answered = Answer::Window {
            reply: Some(serde_json::json!({ "changed": "font.size", "value": "16" })),
        };
        assert_eq!(decode::<Answer>(&encode(&answered)), Some(answered));
        assert_eq!(
            decode::<Answer>(r#"{"type":"refused"}"#),
            Some(Answer::Refused)
        );
    }

    #[test]
    fn what_a_later_cogno_asks_or_answers_is_unknown_not_unreadable() {
        assert_eq!(
            decode::<Question>(r#"{"type":"somethingNew","x":1}"#),
            Some(Question::Unknown)
        );
        assert_eq!(
            decode::<Answer>(r#"{"type":"actionRun","status":"queued"}"#),
            Some(Answer::ActionRun {
                status: ActionRunStatus::Unknown
            })
        );
    }
}
