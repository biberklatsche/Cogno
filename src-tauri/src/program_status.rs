//! What the programs in a terminal report, as the webview receives it
//! (`program-status`, `platform/program-status.ts`). It reaches this app
//! through the host of the machine the terminal runs on.

use cogno_host::protocol::{BlockedOn, ProgramRecord, ProgramState, ProgramStatus};
use serde::Serialize;

/// The webview event a status arrives as.
pub const PROGRAM_STATUS_EVENT: &str = "program-status";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProgramStatusMessage {
    pub terminal_id: String,
    /// The host it comes from; none for this machine's.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub host: Option<String>,
    /// All the terminal's programs report now; it replaces what was known.
    pub records: Vec<RecordMessage>,
    /// Whether the program that reported still runs.
    pub running: bool,
    /// Nobody is to be notified of it by the window it goes to: it is no
    /// news - a window or the app began to listen -, or another window
    /// notifies of it.
    pub quiet: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordMessage {
    pub id: String,
    pub state: ProgramState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub blocked_on: Option<BlockedOn>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub progress: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub msg: Option<String>,
}

impl ProgramStatusMessage {
    pub fn of(status: ProgramStatus, replayed: bool, host: Option<String>) -> Self {
        Self {
            terminal_id: status.terminal_id,
            host,
            records: status.records.into_iter().map(RecordMessage::of).collect(),
            running: status.running,
            quiet: replayed,
        }
    }
}

impl RecordMessage {
    fn of(record: ProgramRecord) -> Self {
        Self {
            id: record.id,
            state: record.state,
            blocked_on: record.blocked_on,
            progress: record.progress,
            app: record.app,
            title: record.title,
            msg: record.msg,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_reaches_the_webview_as_it_reads_it() {
        let status = ProgramStatus {
            terminal_id: "t1".into(),
            records: vec![
                ProgramRecord {
                    id: String::new(),
                    state: ProgramState::Blocked,
                    blocked_on: Some(BlockedOn::Permission),
                    progress: Some(40),
                    app: Some("codex".into()),
                    title: Some("Tests".into()),
                    msg: Some("Run them?".into()),
                },
                ProgramRecord {
                    id: "build/test".into(),
                    state: ProgramState::Done,
                    blocked_on: None,
                    progress: None,
                    app: Some("codex".into()),
                    title: None,
                    msg: None,
                },
            ],
            running: true,
        };

        // The webview's side reads the same file (`program-status.spec.ts`).
        let contract: serde_json::Value = serde_json::from_str(include_str!(
            "../../src/platform/program-status.contract.json"
        ))
        .unwrap();
        assert_eq!(
            serde_json::to_value(ProgramStatusMessage::of(
                status,
                true,
                Some("office-id".into())
            ))
            .unwrap(),
            contract
        );
    }
}
