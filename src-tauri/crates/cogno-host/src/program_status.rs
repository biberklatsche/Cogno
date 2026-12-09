//! What the programs in a terminal say they do, by the Program Status
//! Protocol (OSC 7501, revision 0.4): a set of records, one for each id a
//! program reported under. Read here and nowhere else; the host knows no more
//! of a program than this.
//!
//! Whatever a report says is untrusted: a report that breaks the protocol's
//! limits or carries a control character in its text counts as not sent.

use std::collections::BTreeMap;

use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use base64::Engine;

use crate::protocol::{BlockedOn, ProgramRecord, ProgramState};

/// The operating system command the protocol speaks in, up to its payload.
const COMMAND: &[u8] = b"7501;";
/// What the host answers a program that asks whether it is understood.
pub(crate) const UNDERSTOOD: &[u8] = b"\x1b]7501;?\x1b\\";

const MAX_KEY_LEN: usize = 16;
const MAX_APP_LEN: usize = 32;
const MAX_ID_LEN: usize = 128;
const MAX_ID_SEGMENT_LEN: usize = 32;
const MAX_ID_DEPTH: usize = 8;
const MAX_TITLE_ENCODED: usize = 256;
const MAX_TITLE_LEN: usize = 192;
const MAX_MSG_ENCODED: usize = 2732;
const MAX_MSG_LEN: usize = 2048;
/// The records of one terminal; one more pushes out the one that was
/// reported longest ago.
const MAX_RECORDS: usize = 256;

/// Padding is optional in the protocol.
const BASE64: GeneralPurpose = GeneralPurpose::new(
    &alphabet::STANDARD,
    GeneralPurposeConfig::new().with_decode_padding_mode(DecodePaddingMode::Indifferent),
);

/// What a program said in one sequence.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Said {
    /// It asks whether the terminal understands the protocol.
    Asked,
    /// The record under `id` is this now; the root's without one.
    Reported { id: String, record: Reported },
    /// The record under `id` and all beneath it are gone; all without one.
    Cleared { id: String },
}

/// A record as it was reported: without what it takes from the ones above it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Reported {
    state: ProgramState,
    blocked_on: Option<BlockedOn>,
    progress: Option<u8>,
    app: Option<String>,
    title: Option<String>,
    msg: Option<String>,
}

/// The payload of `osc`, the content of an operating system command, if it
/// speaks the protocol.
pub(crate) fn payload(osc: &[u8]) -> Option<&[u8]> {
    osc.strip_prefix(COMMAND)
}

/// Reads one payload. `None` for one that counts as not sent.
pub(crate) fn read(payload: &[u8]) -> Option<Said> {
    let payload = std::str::from_utf8(payload).ok()?;
    if payload.trim() == "?" {
        return Some(Said::Asked);
    }
    let mut pairs: BTreeMap<&str, &str> = BTreeMap::new();
    for pair in payload.split(':') {
        let Some((key, value)) = pair.split_once('=') else {
            continue;
        };
        let (key, value) = (key.trim(), value.trim());
        if key.len() > MAX_KEY_LEN {
            return None;
        }
        if is_key(key) && is_value(value) {
            // The last one said holds.
            pairs.insert(key, value);
        }
    }
    let id = match pairs.get("id") {
        Some(id) => valid_id(id)?.to_string(),
        None => String::new(),
    };
    let state = match *pairs.get("state")? {
        "clear" => return Some(Said::Cleared { id }),
        "idle" => ProgramState::Idle,
        "working" => ProgramState::Working,
        "done" => ProgramState::Done,
        "blocked" => ProgramState::Blocked,
        "error" => ProgramState::Error,
        _ => return None,
    };
    let blocked = state == ProgramState::Blocked;
    let in_progress = blocked || state == ProgramState::Working;
    let record = Reported {
        state,
        blocked_on: pairs
            .get("kind")
            .filter(|_| blocked)
            .and_then(|kind| match *kind {
                "permission" => Some(BlockedOn::Permission),
                "question" => Some(BlockedOn::Question),
                "auth" => Some(BlockedOn::Auth),
                _ => None,
            }),
        progress: pairs
            .get("progress")
            .filter(|_| in_progress)
            .filter(|progress| progress.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|progress| progress.parse::<u8>().ok())
            .filter(|progress| *progress <= 100),
        app: pairs
            .get("app")
            .filter(|app| app.len() <= MAX_APP_LEN && is_name(app))
            .map(|app| app.to_string()),
        title: text(pairs.get("title"), MAX_TITLE_ENCODED, MAX_TITLE_LEN)?,
        msg: text(pairs.get("msg"), MAX_MSG_ENCODED, MAX_MSG_LEN)?,
    };
    Some(Said::Reported { id, record })
}

fn is_key(key: &str) -> bool {
    !key.is_empty() && key.bytes().all(|byte| byte.is_ascii_lowercase())
}

fn is_value(value: &str) -> bool {
    value
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || b"_.,+/=-".contains(&byte))
}

/// What an `app` and a segment of an id are written in.
fn is_name(name: &str) -> bool {
    !name.is_empty()
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_.+-".contains(&byte))
}

fn valid_id(id: &str) -> Option<&str> {
    let segments = || id.split('/');
    let valid = id.len() <= MAX_ID_LEN
        && segments().count() <= MAX_ID_DEPTH
        && segments().all(|segment| segment.len() <= MAX_ID_SEGMENT_LEN && is_name(segment));
    valid.then_some(id)
}

/// The text `encoded` stands for: none where nothing was said. `None` for
/// one that makes its whole report count as not sent.
fn text(encoded: Option<&&str>, max_encoded: usize, max_len: usize) -> Option<Option<String>> {
    let Some(encoded) = encoded.filter(|encoded| !encoded.is_empty()) else {
        return Some(None);
    };
    if encoded.len() > max_encoded {
        return None;
    }
    let text = String::from_utf8(BASE64.decode(encoded).ok()?).ok()?;
    if text.len() > max_len || text.chars().any(char::is_control) {
        return None;
    }
    // Shown outside the terminal's grid, where nothing must turn the line
    // around or hide in it.
    let text: String = text.chars().filter(|char| !turns_text(*char)).collect();
    Some(Some(text).filter(|text| !text.is_empty()))
}

/// The characters that embed, override or isolate a direction of writing.
fn turns_text(char: char) -> bool {
    matches!(char, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')
}

struct Kept {
    record: Reported,
    /// The count of reports when this one came.
    reported: u64,
}

/// The records of one terminal, and whether the program that reported them
/// still runs.
#[derive(Default)]
pub(crate) struct ProgramRecords {
    /// By id; the root's is the empty one.
    records: BTreeMap<String, Kept>,
    reports: u64,
    running: bool,
    /// Whether another program than the shell was in front when a report
    /// came: a program that is the shell's own process never leaves it.
    other_in_front: bool,
}

impl ProgramRecords {
    /// Takes what a program said; whether the records are others now.
    /// `other_in_front`: another program than the shell is.
    pub fn take(&mut self, said: Said, other_in_front: bool) -> bool {
        match said {
            Said::Asked => false,
            Said::Reported { id, record } => {
                self.other_in_front |= other_in_front;
                self.reports += 1;
                let same = self.running
                    && self
                        .records
                        .get(&id)
                        .is_some_and(|kept| kept.record == record);
                self.running = true;
                let kept = Kept {
                    record,
                    reported: self.reports,
                };
                self.records.insert(id, kept);
                self.push_out_the_oldest();
                !same
            }
            Said::Cleared { id } => {
                let before = self.records.len();
                self.records
                    .retain(|kept, _| !(id.is_empty() || is_at_or_beneath(kept, &id)));
                self.records.len() != before
            }
        }
    }

    fn push_out_the_oldest(&mut self) {
        if self.records.len() <= MAX_RECORDS {
            return;
        }
        let oldest = self
            .records
            .iter()
            .min_by_key(|(_, kept)| kept.reported)
            .map(|(id, _)| id.clone());
        if let Some(id) = oldest {
            self.records.remove(&id);
        }
    }

    /// The terminal was reset: nothing of what was reported holds. Whether
    /// there was anything.
    pub fn reset(&mut self) -> bool {
        let any = !self.records.is_empty();
        self.records.clear();
        any
    }

    /// Whether a program reported that may have left since: one that was seen
    /// in front of the shell.
    pub fn may_be_gone(&self) -> bool {
        self.running && self.other_in_front
    }

    /// The program is gone: what it was doing it does no more, what it
    /// finished or failed at stays. Whether that changes anything.
    pub fn program_gone(&mut self) -> bool {
        let was_running = std::mem::take(&mut self.running);
        self.other_in_front = false;
        let before = self.records.len();
        self.records.retain(|_, kept| {
            matches!(kept.record.state, ProgramState::Done | ProgramState::Error)
        });
        was_running || self.records.len() != before
    }

    pub fn is_running(&self) -> bool {
        self.running
    }

    /// The records by id, the root first, each with the `app` of the nearest
    /// one above it that names one.
    pub fn records(&self) -> Vec<ProgramRecord> {
        self.records
            .iter()
            .map(|(id, kept)| {
                let record = &kept.record;
                ProgramRecord {
                    id: id.clone(),
                    state: record.state,
                    blocked_on: record.blocked_on,
                    progress: record.progress,
                    app: record.app.clone().or_else(|| self.app_above(id)),
                    title: record.title.clone(),
                    msg: record.msg.clone(),
                }
            })
            .collect()
    }

    fn app_above(&self, id: &str) -> Option<String> {
        let mut above = id;
        while !above.is_empty() {
            above = above.rsplit_once('/').map_or("", |(parent, _)| parent);
            if let Some(app) = self
                .records
                .get(above)
                .and_then(|kept| kept.record.app.clone())
            {
                return Some(app);
            }
        }
        None
    }
}

fn is_at_or_beneath(id: &str, above: &str) -> bool {
    id.strip_prefix(above)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn said(payload: &str) -> Option<Said> {
        read(payload.as_bytes())
    }

    fn records_after(payloads: &[&str]) -> Vec<ProgramRecord> {
        let mut records = ProgramRecords::default();
        for payload in payloads {
            if let Some(said) = said(payload) {
                records.take(said, true);
            }
        }
        records.records()
    }

    fn states(records: &[ProgramRecord]) -> Vec<(&str, ProgramState)> {
        records
            .iter()
            .map(|record| (record.id.as_str(), record.state))
            .collect()
    }

    #[test]
    fn only_an_operating_system_command_of_the_protocol_has_a_payload() {
        assert_eq!(payload(b"7501;state=idle"), Some(&b"state=idle"[..]));
        assert_eq!(payload(b"7501;?"), Some(&b"?"[..]));
        assert_eq!(payload(b"750;state=idle"), None);
        assert_eq!(payload(b"0;a title"), None);
    }

    #[test]
    fn a_program_that_asks_is_heard_as_asking() {
        assert_eq!(said("?"), Some(Said::Asked));
        assert_eq!(said(" ? "), Some(Said::Asked));
    }

    #[test]
    fn a_report_says_everything_about_its_record() {
        // "Running tests" and "3 of 7"
        let records = records_after(&[
            "state=working:app=claude-code:progress=40:title=UnVubmluZyB0ZXN0cw==:msg=MyBvZiA3",
        ]);

        assert_eq!(
            records,
            vec![ProgramRecord {
                id: String::new(),
                state: ProgramState::Working,
                blocked_on: None,
                progress: Some(40),
                app: Some("claude-code".into()),
                title: Some("Running tests".into()),
                msg: Some("3 of 7".into()),
            }]
        );
    }

    #[test]
    fn a_report_replaces_its_record_whole() {
        let records = records_after(&["state=working:app=codex:progress=10", "state=idle"]);

        assert_eq!(records.len(), 1);
        assert_eq!(records[0].state, ProgramState::Idle);
        assert_eq!(records[0].app, None);
        assert_eq!(records[0].progress, None);
    }

    #[test]
    fn what_it_is_blocked_on_counts_only_while_blocked() {
        let blocked = records_after(&["state=blocked:kind=permission"]);
        let working = records_after(&["state=working:kind=permission"]);
        let unknown = records_after(&["state=blocked:kind=coffee"]);

        assert_eq!(blocked[0].blocked_on, Some(BlockedOn::Permission));
        assert_eq!(working[0].blocked_on, None);
        assert_eq!(unknown[0].blocked_on, None);
        assert_eq!(unknown[0].state, ProgramState::Blocked);
    }

    #[test]
    fn progress_counts_only_from_0_to_100_and_while_at_work() {
        let progress = |payload: &str| records_after(&[payload])[0].progress;

        assert_eq!(progress("state=working:progress=0"), Some(0));
        assert_eq!(progress("state=blocked:progress=100"), Some(100));
        assert_eq!(progress("state=working:progress=101"), None);
        assert_eq!(progress("state=working:progress=+50"), None);
        assert_eq!(progress("state=working:progress=half"), None);
        assert_eq!(progress("state=done:progress=50"), None);
    }

    #[test]
    fn a_report_without_a_state_it_knows_counts_as_not_sent() {
        assert_eq!(said("app=codex"), None);
        assert_eq!(said("state=thinking"), None);
        assert_eq!(said("state"), None);
        assert_eq!(said(""), None);
    }

    #[test]
    fn what_it_does_not_understand_of_a_report_is_left_out() {
        let records = records_after(&[
            "state=working:colour=red:no-pair:=empty:msg=!!:app=co dex:state=done : app = codex ",
        ]);

        // Unknown key, no pair, no key and a value outside the alphabet are
        // skipped; the last of two holds; blanks around are not part of it.
        assert_eq!(records[0].state, ProgramState::Done);
        assert_eq!(records[0].app, Some("codex".into()));
        assert_eq!(records[0].msg, None);
    }

    #[test]
    fn text_with_a_control_character_makes_the_report_count_as_not_sent() {
        // "a\nb", "a\x1b[31m" and "a\u{9b}"
        assert_eq!(said("state=working:msg=YQpi"), None);
        assert_eq!(said("state=working:title=YRtbMzFt"), None);
        assert_eq!(said("state=working:msg=YcKb"), None);
    }

    #[test]
    fn text_that_is_no_text_makes_the_report_count_as_not_sent() {
        // Not base64, and bytes that are no UTF-8.
        assert_eq!(said("state=working:msg=a"), None);
        assert_eq!(said("state=working:msg=//8="), None);
    }

    #[test]
    fn text_is_read_with_and_without_padding() {
        let msg = |payload: &str| records_after(&[payload])[0].msg.clone();

        assert_eq!(msg("state=working:msg=aGk="), Some("hi".into()));
        assert_eq!(msg("state=working:msg=aGk"), Some("hi".into()));
        assert_eq!(msg("state=working:msg="), None);
    }

    #[test]
    fn text_cannot_turn_the_line_it_is_shown_in() {
        // "a\u{202e}b\u{2066}c"
        let records = records_after(&["state=working:msg=YeKArmLigaZj"]);

        assert_eq!(records[0].msg, Some("abc".into()));
    }

    #[test]
    fn a_report_over_a_limit_counts_as_not_sent() {
        let long = |len: usize| BASE64.encode("a".repeat(len));

        assert!(said(&format!("state=working:title={}", long(MAX_TITLE_LEN))).is_some());
        assert_eq!(
            said(&format!("state=working:title={}", long(MAX_TITLE_LEN + 1))),
            None
        );
        assert!(said(&format!("state=working:msg={}", long(MAX_MSG_LEN))).is_some());
        assert_eq!(
            said(&format!("state=working:msg={}", long(MAX_MSG_LEN + 1))),
            None
        );
        assert_eq!(said("state=working:averyveryverylongkey=1"), None);
    }

    #[test]
    fn an_app_that_is_no_name_is_left_out() {
        let app = |payload: &str| records_after(&[payload])[0].app.clone();

        assert_eq!(
            app("state=idle:app=cargo-1.80_x+y.z"),
            Some("cargo-1.80_x+y.z".into())
        );
        assert_eq!(app("state=idle:app=a/b"), None);
        assert_eq!(app(&format!("state=idle:app={}", "a".repeat(33))), None);
    }

    #[test]
    fn records_under_ids_stand_beside_the_root() {
        let records = records_after(&[
            "state=idle:app=terraform",
            "state=working:id=us-east",
            "state=blocked:id=us-east/db:kind=auth",
        ]);

        assert_eq!(
            states(&records),
            vec![
                ("", ProgramState::Idle),
                ("us-east", ProgramState::Working),
                ("us-east/db", ProgramState::Blocked),
            ]
        );
    }

    #[test]
    fn a_record_takes_the_app_of_the_nearest_one_above_that_names_one() {
        let records = records_after(&[
            "state=idle:app=terraform",
            "state=working:id=a/b",
            "state=working:id=c:app=cargo",
            "state=working:id=c/d/e",
        ]);
        let app = |id: &str| {
            records
                .iter()
                .find(|record| record.id == id)
                .and_then(|record| record.app.as_deref())
        };

        // `a` itself was never reported.
        assert_eq!(app("a/b"), Some("terraform"));
        assert_eq!(app("c/d/e"), Some("cargo"));
    }

    #[test]
    fn an_id_that_is_none_makes_the_report_count_as_not_sent() {
        assert_eq!(said("state=working:id="), None);
        assert_eq!(said("state=working:id=a//b"), None);
        assert_eq!(said("state=working:id=/a"), None);
        assert_eq!(said(&format!("state=working:id={}", "a".repeat(33))), None);
        assert_eq!(said("state=working:id=1/2/3/4/5/6/7/8/9"), None);
        assert!(said("state=working:id=1/2/3/4/5/6/7/8").is_some());
        assert_eq!(said("state=clear:id=a//b"), None);
    }

    #[test]
    fn clearing_takes_a_record_and_all_beneath_it() {
        let records = records_after(&[
            "state=idle",
            "state=working:id=build",
            "state=working:id=build/test",
            "state=working:id=builder",
            "state=clear:id=build",
        ]);

        assert_eq!(
            states(&records),
            vec![("", ProgramState::Idle), ("builder", ProgramState::Working)]
        );
    }

    #[test]
    fn clearing_without_an_id_takes_all() {
        let records = records_after(&["state=idle", "state=working:id=build", "state=clear"]);

        assert!(records.is_empty());
    }

    #[test]
    fn only_a_change_counts_as_one() {
        let mut records = ProgramRecords::default();
        let mut take = |payload: &str| records.take(said(payload).unwrap(), true);

        assert!(take("state=working"));
        assert!(!take("state=working"));
        assert!(take("state=working:progress=10"));
        assert!(!take("state=clear:id=nothing"));
        assert!(take("state=clear"));
        assert!(!take("state=clear"));
        assert!(!take("?"));
    }

    #[test]
    fn a_program_that_is_gone_leaves_what_it_finished_and_what_it_failed_at() {
        let mut records = ProgramRecords::default();
        for payload in [
            "state=idle",
            "state=working:id=a",
            "state=blocked:id=b",
            "state=done:id=c",
            "state=error:id=d",
        ] {
            records.take(said(payload).unwrap(), true);
        }
        assert!(records.is_running());

        assert!(records.program_gone());

        assert!(!records.is_running());
        assert_eq!(
            states(&records.records()),
            vec![("c", ProgramState::Done), ("d", ProgramState::Error)]
        );
        assert!(!records.program_gone());
    }

    #[test]
    fn a_program_reports_again_after_one_is_gone() {
        let mut records = ProgramRecords::default();
        records.take(said("state=done").unwrap(), true);
        records.program_gone();

        // The same record, but of a program that runs.
        assert!(records.take(said("state=done").unwrap(), true));
        assert!(records.is_running());
    }

    #[test]
    fn only_a_program_seen_in_front_of_the_shell_may_be_gone() {
        let mut in_place_of_the_shell = ProgramRecords::default();
        in_place_of_the_shell.take(said("state=working").unwrap(), false);
        let mut in_front = ProgramRecords::default();
        in_front.take(said("state=working").unwrap(), true);

        assert!(!ProgramRecords::default().may_be_gone());
        assert!(!in_place_of_the_shell.may_be_gone());
        assert!(in_front.may_be_gone());
        in_front.program_gone();
        assert!(!in_front.may_be_gone());
    }

    #[test]
    fn a_reset_takes_all_records() {
        let mut records = ProgramRecords::default();
        assert!(!records.reset());
        records.take(said("state=done").unwrap(), true);

        assert!(records.reset());
        assert!(records.records().is_empty());
    }

    #[test]
    fn one_record_too_many_pushes_out_the_one_reported_longest_ago() {
        let mut records = ProgramRecords::default();
        for index in 0..MAX_RECORDS {
            records.take(said(&format!("state=working:id=r{index}")).unwrap(), true);
        }
        // The first is reported again: the second is the oldest now.
        records.take(said("state=done:id=r0").unwrap(), true);
        records.take(said("state=working:id=new").unwrap(), true);

        let kept = records.records();
        assert_eq!(kept.len(), MAX_RECORDS);
        assert!(kept.iter().any(|record| record.id == "r0"));
        assert!(kept.iter().all(|record| record.id != "r1"));
        assert!(kept.iter().any(|record| record.id == "new"));
    }
}
