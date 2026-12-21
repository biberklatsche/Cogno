//! What a host is asked and what it reports: the one way in and out, for the
//! app on this machine as for one on another.
//!
//! Every type here is part of the wire format and is defined here, not
//! borrowed from the modules that do the work: changing those must never
//! change what goes over the wire by accident.
//!
//! The tagged enums carry an `Unknown` variant. A host and a client of
//! different versions talk to each other (`wire::check_versions`); whatever
//! one of them adds is `Unknown` to the other, never a broken connection.
//! Where a value of a later version cannot be `Unknown` (a shell type a
//! request must name exactly), the one message fails, not the connection
//! (`wire`).

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fmt;

/// A terminal of the client that started the session: the session's id.
pub type TerminalId = String;

/// A window of the client: the app names its windows by their label.
pub type WindowLabel = String;

/// One attachment's output channel, chosen by the client: a session's output
/// comes back under it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct StreamId(pub u64);

/// One watch of a path, chosen by the client: what changes under the path
/// is told under it (`Event::PathChanged`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct WatchId(pub u64);

/// A question the host passed on to the client that is to answer it: the
/// answer names it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct RelayId(pub u64);

/// What a program says it does (Program Status Protocol, OSC 7501).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProgramState {
    /// At rest, waiting for what the user wants next.
    Idle,
    Working,
    /// Finished a piece of work the user has not looked at yet.
    Done,
    /// Cannot go on until the user acts.
    Blocked,
    /// Failed and stopped.
    Error,
}

/// What a blocked program waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockedOn {
    /// A yes to something it wants to do.
    Permission,
    /// An answer the user has to type.
    Question,
    /// A login, a token, a credential.
    Auth,
}

/// One record of a terminal's program status: what a program last reported
/// under an id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgramRecord {
    /// Segments joined by `/`, a record beneath another; empty for the root.
    pub id: String,
    pub state: ProgramState,
    /// Only while blocked, and only if the program said.
    pub blocked_on: Option<BlockedOn>,
    /// 0 to 100, while working or blocked; none when the program gave none.
    pub progress: Option<u8>,
    /// What the program calls itself, or the nearest record above it does.
    pub app: Option<String>,
    /// A short label, and one line for the user. Text of the program: free
    /// of control characters, and of no meaning to Cogno.
    pub title: Option<String>,
    pub msg: Option<String>,
}

/// What the programs in a terminal report, all of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ProgramStatus {
    pub terminal_id: TerminalId,
    /// By id, the root first. May be empty: nothing is reported any more.
    pub records: Vec<ProgramRecord>,
    /// Whether the program that reported still runs: what it finished or
    /// failed at outlives it.
    pub running: bool,
}

/// Which client a process's question goes to (`Request::Ask`). The host
/// routes by it and nothing else: what is asked and answered is the
/// business of the process and that client.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Addressee {
    /// The client that shows the terminal.
    Terminal { terminal_id: TerminalId },
    /// The client the terminal's session belongs to: the Cogno of the
    /// machine its shell runs on, whoever shows it.
    TerminalOwner { terminal_id: TerminalId },
    /// The client that owns the prompt session (`Request::OwnPrompts`).
    PromptSession { session: String },
    /// The Cogno of this machine, for who does not know a terminal of it.
    ThisMachine,
    /// An addressee of a later version.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct TerminalSize {
    pub cols: u16,
    pub rows: u16,
}

/// The shells Cogno integrates with. The names are the ones the app's
/// profiles use.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum ShellType {
    PowerShell,
    #[serde(rename = "ZSH")]
    Zsh,
    Bash,
}

impl fmt::Display for ShellType {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let name = match self {
            ShellType::PowerShell => "PowerShell",
            ShellType::Zsh => "ZSH",
            ShellType::Bash => "Bash",
        };
        formatter.write_str(name)
    }
}

/// How a shell is started.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShellProfile {
    pub shell_type: ShellType,
    pub path: Option<String>,
    pub args: Option<Vec<String>>,
    pub env: Option<HashMap<String, String>>,
    pub working_dir: Option<String>,
    pub enable_shell_integration: Option<bool>,
    #[serde(alias = "inject_path")]
    pub inject_cogno_cli: Option<bool>,
    pub load_user_rc: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpawnOptions {
    pub terminal_id: TerminalId,
    pub size: TerminalSize,
    pub profile: ShellProfile,
    /// The version of the shell integration the shell sources: the one the
    /// caller installed (`InstallShellIntegration`).
    pub integration_version: String,
}

/// A workspace, told from others by its id; names may be alike.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlacedWorkspace {
    pub id: String,
    pub name: String,
    /// Its place among the workspaces.
    pub position: u32,
    /// What its colour is called, if its Cogno said.
    #[serde(default)]
    pub color: Option<String>,
}

/// A tab, told from others by its id; titles may be alike.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlacedTab {
    pub id: String,
    pub title: String,
    /// Its place among the tabs of its workspace.
    pub position: u32,
}

/// A split a tab's pane lies behind.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PlacedSplit {
    pub direction: SplitDirection,
    /// The share of the first half.
    pub ratio: f64,
    /// Whether the pane lies in the second half.
    pub second: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SplitDirection {
    Horizontal,
    Vertical,
    /// A direction of a later version.
    #[serde(other)]
    Unknown,
}

/// Where a session sits in the Cogno it belongs to, in that Cogno's words.
/// The host only keeps it, for another client to find the session by.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionPlacement {
    pub workspace: Option<PlacedWorkspace>,
    pub tab: Option<PlacedTab>,
    /// The way from the tab to the session's pane, split by split; none for
    /// a tab with one pane.
    #[serde(default)]
    pub splits: Vec<PlacedSplit>,
    /// What the session's pane is called.
    pub title: Option<String>,
    /// Where its shell is.
    pub directory: Option<String>,
}

/// Another Cogno at a session, as a client is told of it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherCogno {
    /// The name it gave itself (`ClientHello::name`). It changes with the
    /// network the machine is in: no two are told apart by it.
    pub name: Option<String>,
    /// The id its machine is paired under; none for the host's own machine.
    pub machine: Option<String>,
}

/// Which client a session is attached to, as the asking client sees it. A
/// client is a whole Cogno, all its windows: which window shows the session
/// is the client's to know.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "to", rename_all = "camelCase")]
pub enum Attached {
    Nowhere,
    /// To the client that asks.
    ThisClient,
    /// To another client.
    OtherClient {
        by: OtherCogno,
        /// Whether it is the one the session belongs to: its own Cogno.
        #[serde(default)]
        owner: bool,
    },
    /// What a later version says and this one does not know.
    #[serde(other)]
    Unknown,
}

/// A running session, as a client needs it to find and attach to: where it
/// sits, the profile it was started with (its environment holds the
/// session's token) and its size.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub terminal_id: TerminalId,
    pub placement: SessionPlacement,
    pub profile: ShellProfile,
    pub size: TerminalSize,
    pub attached: Attached,
    /// Set for a session another machine started here (`StartShell`).
    #[serde(default)]
    pub opened_by: Option<OpenedBy>,
    /// The version of the session's state this was read at
    /// (`SessionView::version`): a window that attached or reads along
    /// takes no view older than this.
    pub version: u64,
}

/// How a session stands for one window that follows it
/// (`Event::PtySessionState`, `Request::PtyFollow`): all of it, each time, so
/// the last one a window got is always right, whatever it missed before.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionView {
    pub terminal_id: TerminalId,
    pub window: WindowLabel,
    /// Grows with every change of any session of this host, and across its
    /// restarts: a window takes no view older than one it has.
    pub version: u64,
    pub shown: Shown,
    /// Who reads along: only for the window that shows the session.
    pub readers: Vec<OtherCogno>,
    /// Whoever shows the session stopped this window from reading along.
    pub stopped: bool,
    /// The session ended: nothing more comes about it.
    pub ended: Option<ExitReason>,
}

/// Who shows a session, as one window sees it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Shown {
    /// This window.
    You,
    /// Another window or Cogno.
    Other {
        by: OtherCogno,
        /// Whether that is the side the session belongs to.
        owner: bool,
    },
    /// Nobody. `yours`: it was taken from this window, which may show it
    /// again.
    Nobody { yours: bool },
}

/// The paired machine a session belongs to.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedBy {
    /// The id it is paired under.
    pub machine: String,
    /// Whether that is the machine of the client that asks.
    pub by_you: bool,
}

/// A profile of this machine that a paired one may start a shell by.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferedProfile {
    pub name: String,
    pub profile: ShellProfile,
    /// As in `SpawnOptions`.
    pub integration_version: String,
}

/// A shell installed on the host, offered as a profile.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShellInfo {
    pub name: String,
    pub path: String,
    pub shell_type: ShellType,
}

/// One file of the shell integration, as the client's version of Cogno has it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationFile {
    /// Below the integration root, with `/` between its parts.
    pub relative_path: String,
    pub content: String,
}

/// The state a process is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum ProcessStatus {
    Running,
    Sleeping,
    Idle,
    Stopped,
    Zombie,
    Dead,
    #[serde(other)]
    Other,
}

/// What the process panel shows about one process - nothing more, so a
/// snapshot does not read every process's environment or command line.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessDetails {
    pub process_id: u32,
    pub parent_process_id: Option<u32>,
    pub name: String,
    pub current_working_directory: Option<String>,
    pub status: ProcessStatus,
    pub run_time_seconds: u64,
    pub memory_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProcessTreeSnapshot {
    pub root_process_id: u32,
    pub root_process: ProcessDetails,
    pub descendants: Vec<ProcessDetails>,
}

/// A process to run without a terminal (`Request::Run`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunSpec {
    pub program: String,
    pub args: Vec<String>,
    /// The folder it runs in, as the host's file system names it.
    pub cwd: String,
    /// Written to the process and closed.
    pub stdin: Option<String>,
    /// Idle time: the process is ended once it has shown no output and had
    /// no question open for this long. None: it runs to its end.
    pub timeout_ms: Option<u64>,
    /// How much of what it prints the reply holds at most; the host has a
    /// limit of its own, which is the most there is.
    pub max_output_bytes: Option<u64>,
    /// The prompt session of the run, and the token its processes present
    /// with what they ask: both the caller's. They count for a client of
    /// this machine, which owns the prompts of that session (`OwnPrompts`).
    pub prompt_session: String,
    pub prompt_token: String,
}

/// What a client looks for in a folder (`Request::ListDir`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EntryKind {
    Directory,
    File,
}

/// One entry of a folder (`Request::ListDir`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DirEntry {
    pub name: String,
    pub is_directory: bool,
    pub is_file: bool,
}

/// What a client asks of a host.
///
/// A client waits for the reply to `PtySpawn` and `PtyAttach` before it sends
/// anything else about that terminal: requests that may block are answered
/// on threads of their own, so a later request can overtake them.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Request {
    /// Starts a shell, attached to the caller.
    PtySpawn {
        options: SpawnOptions,
        /// The caller's window the session belongs to and ends with.
        window: WindowLabel,
        stream: StreamId,
    },
    /// Attaches the caller to a running session: what was kept of its output
    /// comes under `stream`, then what the shell writes from now on. A window
    /// that showed it before hears in its view that another one does.
    /// Answered with `Attached`.
    PtyAttach {
        terminal_id: TerminalId,
        /// As in `PtySpawn`: the session is this window's from now on.
        window: WindowLabel,
        stream: StreamId,
    },
    /// Lets the caller's `window` read along while another client shows the
    /// session: what was kept of its output comes under `stream`, then what
    /// the shell writes, and the size whenever it changes
    /// (`PtyWatchedResized`). It types nothing and sizes nothing, and it never
    /// holds the shell up: one that falls behind hears `PtyStreamEnded` and
    /// may watch again. Attaching ends it. Answered with `Attached`.
    PtyWatch {
        terminal_id: TerminalId,
        window: WindowLabel,
        stream: StreamId,
    },
    /// The caller's `window` reads the session along no more (`PtyWatch`).
    /// A window asks to watch and to unwatch one after the other: each once
    /// the one before was answered.
    PtyUnwatch {
        terminal_id: TerminalId,
        window: WindowLabel,
    },
    /// Whoever shows the session in `window` ends reading along: each window
    /// that does is told so in its view (`stopped`), its stream ends, and it
    /// does not start again by itself.
    PtyStopReadAlong {
        terminal_id: TerminalId,
        window: WindowLabel,
    },
    /// The caller's `window` follows the session without showing it or
    /// reading it along: it hears every change (`PtySessionState`) from now
    /// on, until its pane or the window closes. Spawning, attaching and
    /// watching follow by themselves. Answered with `Following`, the view as
    /// it is now.
    PtyFollow {
        terminal_id: TerminalId,
        window: WindowLabel,
    },
    /// The profiles a paired machine may start a shell by (`StartShell`); none
    /// switches that off. In place of those offered before, and for as long
    /// as the caller is connected.
    OfferProfiles {
        profiles: Vec<OfferedProfile>,
        /// The one that is started when none is named.
        default: Option<String>,
    },
    /// Starts a shell by a profile offered here, shown by nobody: the caller
    /// attaches to it. It belongs to the caller's machine.
    StartShell {
        /// The default one when `None`.
        profile: Option<String>,
        /// Where it starts, if that is a folder here; else where the profile
        /// says.
        working_dir: Option<String>,
    },
    /// Says where a session sits in the caller's Cogno, for others to see.
    PtyPlace {
        terminal_id: TerminalId,
        /// The caller's window. Only the window or the machine the session
        /// belongs to places it.
        window: WindowLabel,
        placement: SessionPlacement,
    },
    PtyWrite {
        terminal_id: TerminalId,
        data: String,
    },
    PtyLineEditorAction {
        terminal_id: TerminalId,
        action: String,
        payload_json: Option<String>,
    },
    PtyResize {
        terminal_id: TerminalId,
        size: TerminalSize,
    },
    /// Ends a session on purpose. The caller's window that shows it hears
    /// nothing; every other window that follows it hears that it ended.
    PtyKill {
        terminal_id: TerminalId,
    },
    /// Everything up to and including output `seq` of `stream` has been
    /// taken in: credit for more. An ack of a stream that is no longer the
    /// session's (it was taken over, or attached again) changes nothing.
    PtyAck {
        terminal_id: TerminalId,
        stream: StreamId,
        seq: u32,
    },
    /// The client has taken in what was played back under `stream`, and its
    /// pane has `size` (none: the pane is not shown). The host sizes the
    /// session, asks the program in front to draw again and sends what the
    /// programs in it report.
    PtyReplayed {
        terminal_id: TerminalId,
        stream: StreamId,
        size: Option<TerminalSize>,
    },
    /// A window of the caller closed: the sessions it owns end, the ones it
    /// borrowed are let go.
    WindowClosed {
        window: WindowLabel,
    },
    /// The pane of the caller's `window` for a session is gone for good: the
    /// session ends if it belongs to that window, also while another machine
    /// shows it. The caller's window follows it no more; every other window
    /// that follows it hears what became of it.
    PaneClosed {
        terminal_id: TerminalId,
        window: WindowLabel,
    },
    /// The sessions that run on the host.
    ListSessions,
    /// The session `terminal_id`, as a client needs it before it attaches:
    /// its profile and token. Answered with `Session`, or `SessionNotFound`.
    GetSession {
        terminal_id: TerminalId,
    },
    ProcessTree {
        terminal_id: TerminalId,
    },
    TerminateProcess {
        terminal_id: TerminalId,
        process_id: u32,
    },
    /// Ends what runs in the foreground of the terminal; the shell and its
    /// background jobs stay. On Windows everything under the shell ends.
    TerminateForegroundJob {
        terminal_id: TerminalId,
    },
    ListShells,
    /// Lays the shell integration scripts of `version` down, unless they are
    /// there already. Each version has its own place: a host serves Cognos
    /// of several versions, and the shells of one must not source the
    /// scripts of another.
    InstallShellIntegration {
        version: String,
        files: Vec<IntegrationFile>,
    },
    /// The caller gets what the programs in every session report from now
    /// on (`Event::ProgramStatus`), and first what they report now - a paired
    /// machine only while this one shares it, which it hears as
    /// `StatusShared`. The client that shows a session gets that one's
    /// without following.
    FollowStatus,
    /// What the programs report in the sessions the caller does not show, as
    /// `FollowStatus` begins with: for a window of the caller that has just
    /// begun. Answered with `Statuses`.
    Statuses,
    /// Whether paired machines may follow what the programs of this machine
    /// report. For as long as the caller is connected.
    ShareStatus {
        on: bool,
    },
    /// A question for another client (a request): the host passes it on to
    /// `to` and answers with `Answered` once that client did. `NoAddressee`
    /// when nobody is there to answer, `NoAnswer` when the client went away
    /// first. `question` is JSON text the host never reads.
    Ask {
        to: Addressee,
        question: String,
    },
    /// The caller answers a question the host passed on to it (a post):
    /// JSON text the host never reads.
    Answer {
        relay: RelayId,
        answer: String,
    },
    /// The caller answers the prompts of `session` from now on (a post).
    OwnPrompts {
        session: String,
    },
    /// The caller answers the prompts of `session` no more (a post).
    DisownPrompts {
        session: String,
    },
    /// Runs a process without a terminal on the host, for the session
    /// `terminal_id`: what a feature starts in that session's folder. The
    /// host gives it its environment; the client brings none. Answered with
    /// `Ran` once the process ended, on a thread of its own: it is never one
    /// of the requests a client waits behind.
    Run {
        terminal_id: TerminalId,
        run: Box<RunSpec>,
    },
    /// The file `path` on the host as text, for the session `terminal_id`;
    /// at most `max_bytes` of it. Answered with `TextFile`.
    ReadTextFile {
        terminal_id: TerminalId,
        path: String,
        max_bytes: Option<u64>,
    },
    /// What the folder `path` on the host holds whose name contains `query`,
    /// upper or lower case, only of one `kind` when named; nothing when it
    /// does not exist. Answered with `Dir`, which holds a limited number of
    /// entries.
    ListDir {
        terminal_id: TerminalId,
        path: String,
        query: String,
        kind: Option<EntryKind>,
    },
    /// The caller hears under `watch` whenever something under `path`
    /// changed on the host (`Event::PathChanged`), until it says
    /// `UnwatchPath` or goes.
    WatchPath {
        terminal_id: TerminalId,
        path: String,
        watch: WatchId,
    },
    /// The caller watches under `watch` no more.
    UnwatchPath {
        watch: WatchId,
    },
    /// What a later version asks and this one does not know.
    #[serde(other)]
    Unknown,
}

impl Request {
    /// The terminal the request is about, if it is about one.
    pub fn terminal_id(&self) -> Option<&str> {
        match self {
            Request::PtySpawn { options, .. } => Some(&options.terminal_id),
            Request::PtyAttach { terminal_id, .. }
            | Request::PtyWatch { terminal_id, .. }
            | Request::PtyUnwatch { terminal_id, .. }
            | Request::PtyStopReadAlong { terminal_id, .. }
            | Request::PtyFollow { terminal_id, .. }
            | Request::PtyPlace { terminal_id, .. }
            | Request::PtyWrite { terminal_id, .. }
            | Request::PtyLineEditorAction { terminal_id, .. }
            | Request::PtyResize { terminal_id, .. }
            | Request::PtyKill { terminal_id }
            | Request::PaneClosed { terminal_id, .. }
            | Request::PtyAck { terminal_id, .. }
            | Request::PtyReplayed { terminal_id, .. }
            | Request::ProcessTree { terminal_id }
            | Request::TerminateProcess { terminal_id, .. }
            | Request::TerminateForegroundJob { terminal_id }
            | Request::GetSession { terminal_id }
            | Request::Run { terminal_id, .. }
            | Request::ReadTextFile { terminal_id, .. }
            | Request::ListDir { terminal_id, .. }
            | Request::WatchPath { terminal_id, .. } => Some(terminal_id),
            Request::WindowClosed { .. }
            | Request::ListSessions
            | Request::OfferProfiles { .. }
            | Request::StartShell { .. }
            | Request::FollowStatus
            | Request::Statuses
            | Request::ShareStatus { .. }
            | Request::ListShells
            | Request::InstallShellIntegration { .. }
            | Request::Ask { .. }
            | Request::Answer { .. }
            | Request::OwnPrompts { .. }
            | Request::DisownPrompts { .. }
            | Request::UnwatchPath { .. }
            | Request::Unknown => None,
        }
    }

    /// Whether only a client of this machine may ask it. A Cogno on another
    /// machine borrows the sessions that run here: it shows them, types into
    /// them and ends them, and answers what is asked in them. It starts
    /// none but by a profile offered here, writes nothing into this
    /// machine's Cogno home and speaks for no process here. For a session
    /// that runs here it runs processes and reads files, as it could by
    /// typing in it.
    ///
    /// Every request is named here: one that is added has to be decided.
    pub fn only_from_this_machine(&self) -> bool {
        match self {
            Request::PtySpawn { .. }
            | Request::OfferProfiles { .. }
            | Request::ShareStatus { .. }
            | Request::InstallShellIntegration { .. }
            | Request::ListShells
            | Request::Ask { .. }
            | Request::OwnPrompts { .. }
            | Request::DisownPrompts { .. } => true,
            Request::PtyAttach { .. }
            | Request::PtyWatch { .. }
            | Request::PtyUnwatch { .. }
            | Request::PtyStopReadAlong { .. }
            | Request::PtyFollow { .. }
            | Request::PtyPlace { .. }
            | Request::FollowStatus
            | Request::Statuses
            | Request::StartShell { .. }
            | Request::PtyWrite { .. }
            | Request::PtyLineEditorAction { .. }
            | Request::PtyResize { .. }
            | Request::PtyKill { .. }
            | Request::PaneClosed { .. }
            | Request::PtyAck { .. }
            | Request::PtyReplayed { .. }
            | Request::WindowClosed { .. }
            | Request::ListSessions
            | Request::GetSession { .. }
            | Request::ProcessTree { .. }
            | Request::TerminateProcess { .. }
            | Request::TerminateForegroundJob { .. }
            | Request::Answer { .. }
            | Request::Run { .. }
            | Request::ReadTextFile { .. }
            | Request::ListDir { .. }
            | Request::WatchPath { .. }
            | Request::UnwatchPath { .. }
            | Request::Unknown => false,
        }
    }

    /// Whether answering can take a while (starting a shell, closing a
    /// ConPTY, writing to a pipe a shell reads when it gets to it, walking
    /// the machine's processes).
    pub fn may_block(&self) -> bool {
        match self {
            Request::PtySpawn { .. }
            | Request::StartShell { .. }
            | Request::PtyAttach { .. }
            | Request::PtyWatch { .. }
            | Request::PtyKill { .. }
            | Request::PaneClosed { .. }
            | Request::PtyLineEditorAction { .. }
            | Request::ProcessTree { .. }
            | Request::TerminateProcess { .. }
            | Request::TerminateForegroundJob { .. }
            | Request::ListShells
            | Request::InstallShellIntegration { .. }
            | Request::ReadTextFile { .. }
            | Request::ListDir { .. }
            | Request::WatchPath { .. }
            // Ending a watch waits for the thread that watched.
            | Request::UnwatchPath { .. } => true,
            // A run is answered apart from all of these (`Host::run`).
            Request::Run { .. }
            | Request::PtyWrite { .. }
            | Request::PtyUnwatch { .. }
            | Request::PtyStopReadAlong { .. }
            | Request::PtyFollow { .. }
            | Request::PtyResize { .. }
            | Request::PtyAck { .. }
            | Request::PtyReplayed { .. }
            | Request::PtyPlace { .. }
            | Request::OfferProfiles { .. }
            | Request::FollowStatus
            | Request::Statuses
            | Request::ShareStatus { .. }
            | Request::WindowClosed { .. }
            | Request::ListSessions
            | Request::GetSession { .. }
            | Request::Ask { .. }
            | Request::Answer { .. }
            | Request::OwnPrompts { .. }
            | Request::DisownPrompts { .. }
            | Request::Unknown => false,
        }
    }
}

/// What became of a process that ran (`Request::Run`).
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunResult {
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    /// The process printed more than `stdout` holds.
    pub truncated: bool,
}

/// A file's text as it was read (`Request::ReadTextFile`).
#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextFile {
    pub content: String,
    /// The file is longer than what was read.
    pub truncated: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Response {
    Done,
    Spawned {
        shell_process_id: Option<u32>,
    },
    /// A `PtySpawn` was not carried out: a shell already runs under its
    /// terminal id, and is left running. The client attaches to it instead.
    ShellAlreadyRuns,
    /// A shell was started (`StartShell`): it runs under this id.
    Started {
        terminal_id: TerminalId,
    },
    /// The caller is attached; this is the session it is attached to.
    Attached {
        session: Box<SessionInfo>,
    },
    Sessions {
        sessions: Vec<SessionInfo>,
    },
    Session {
        session: Box<SessionInfo>,
    },
    ProcessTree {
        snapshot: Box<ProcessTreeSnapshot>,
    },
    Shells {
        shells: Vec<ShellInfo>,
    },
    /// What the client a question went to answered (`Request::Ask`).
    Answered {
        answer: String,
    },
    /// What the programs report, terminal by terminal.
    Statuses {
        statuses: Vec<ProgramStatus>,
    },
    /// How the session stands for the window that follows it now
    /// (`PtyFollow`).
    Following {
        view: Box<SessionView>,
    },
    /// A process ran to its end (`Run`).
    Ran(RunResult),
    /// A file's text (`ReadTextFile`).
    TextFile(TextFile),
    Dir {
        entries: Vec<DirEntry>,
    },
    /// What a later version answers and this one does not know.
    #[serde(other)]
    Unknown,
}

/// Why a request failed. The message is for people to read; what a client
/// does about the failure depends on the code alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HostErrorCode {
    /// No session runs under the terminal id.
    SessionNotFound,
    /// The session is attached to another client: only that one types into
    /// it or sizes it.
    AttachedElsewhere,
    /// The session is ending.
    SessionClosing,
    /// The window the session was started for closed meanwhile.
    WindowClosed,
    /// The shell could not be started.
    SpawnFailed,
    /// Paired machines start no shells here: no profiles are offered.
    NewShellsOff,
    /// The request names something that does not exist (a line editor
    /// action, a path outside the shell integration), or holds a value this
    /// host does not know (a later client's).
    InvalidRequest,
    /// The request is one this host does not know (a later client's).
    UnknownRequest,
    /// The session's shell takes no line editor actions.
    LineEditorUnavailable,
    /// No process runs under that id.
    ProcessNotFound,
    /// The process does not run under the terminal's shell.
    NotInTerminalTree,
    /// Unix only: the terminal has no foreground job to end.
    NoForegroundJob,
    /// Some processes did not end.
    ProcessesSurvived,
    /// Reading or writing failed on the host.
    Io,
    /// Nobody takes what was asked: no client shows the terminal, or owns
    /// the prompt session.
    NoAddressee,
    /// The client a question went to went away before it answered.
    NoAnswer,
    /// Whoever shows the session stopped the window from reading it along.
    ReadAlongStopped,
    /// Another Cogno borrows the session: only the side it belongs to takes
    /// it back. Passing it on to a third is refused.
    Borrowed,
    /// A code of a later version.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostError {
    pub code: HostErrorCode,
    pub message: String,
}

impl HostError {
    pub fn new(code: HostErrorCode, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn session_not_found(terminal_id: &str) -> Self {
        Self::new(
            HostErrorCode::SessionNotFound,
            format!("No session runs under {terminal_id}"),
        )
    }

    pub fn io(context: &str, error: impl fmt::Display) -> Self {
        Self::new(HostErrorCode::Io, format!("{context}: {error}"))
    }
}

impl fmt::Display for HostError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.message)
    }
}

impl std::error::Error for HostError {}

pub type Reply = Result<Response, HostError>;

/// Why a session ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ExitReason {
    /// The shell ended with this code.
    Exited { code: i32 },
    /// Another client ended it (`PtyKill`).
    KilledByAnotherClient,
    /// Reading or writing the PTY failed; the shell is ended with it.
    PtyFailed,
    /// A reason of a later version: the session ended all the same.
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    /// Nothing more comes under this stream.
    PtyStreamEnded { stream: StreamId },
    /// The session a client watches under `stream` has `size` now. Output
    /// read just before may still come after it: the program draws again
    /// for the new size anyway.
    PtyWatchedResized {
        stream: StreamId,
        size: TerminalSize,
    },
    /// How a session stands now, for a window that follows it: told on
    /// every change, under the session's lock, so the versions come in the
    /// order of the changes. Replaces what the window knew.
    PtySessionState { view: Box<SessionView> },
    /// The sessions are others than the client read: one began or ended, is
    /// shown elsewhere or sits elsewhere. Said once after every
    /// `ListSessions`, and again only when the client has read them again.
    SessionsChanged,
    /// What the programs in a terminal report now, all of it: it replaces
    /// what the client knew. `replayed`: nothing changed, it comes because
    /// the client attached or began to follow - it is not news.
    ProgramStatus {
        status: ProgramStatus,
        replayed: bool,
    },
    /// To a paired machine that follows: whether this one shares what its
    /// programs report.
    StatusShared { shared: bool },
    /// To a paired machine: what the profiles are called it may start a
    /// shell by here (`StartShell`), in their order; none when it starts no
    /// shells here. Said when it connects, and whenever they change.
    ProfilesOffered {
        names: Vec<String>,
        default: Option<String>,
    },
    /// A question for this client, as `to` named it; it answers with
    /// `Request::Answer` under `relay`.
    Asked {
        relay: RelayId,
        to: Addressee,
        question: String,
    },
    /// Something under the path the client watches under `watch` changed:
    /// once for a burst of changes.
    PathChanged { watch: WatchId },
    /// What a later version reports and this one does not know.
    #[serde(other)]
    Unknown,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The wire format of version 1, pinned: a change here breaks every
    /// Cogno already out there.
    #[test]
    fn the_wire_format_stays_as_released() {
        let request = Request::PtyResize {
            terminal_id: "t1".into(),
            size: TerminalSize { cols: 80, rows: 24 },
        };
        assert_eq!(
            serde_json::to_string(&request).unwrap(),
            r#"{"type":"ptyResize","terminal_id":"t1","size":{"cols":80,"rows":24}}"#
        );
        let reply: Reply = Err(HostError::session_not_found("t1"));
        assert_eq!(
            serde_json::to_string(&reply).unwrap(),
            r#"{"Err":{"code":"sessionNotFound","message":"No session runs under t1"}}"#
        );
        let event = Event::PtySessionState {
            view: Box::new(SessionView {
                terminal_id: "t1".into(),
                window: "main".into(),
                version: 7,
                shown: Shown::Other {
                    by: OtherCogno {
                        name: Some("laptop".into()),
                        machine: Some("laptop-id".into()),
                    },
                    owner: false,
                },
                readers: vec![],
                stopped: false,
                ended: Some(ExitReason::Exited { code: 0 }),
            }),
        };
        assert_eq!(
            serde_json::to_string(&event).unwrap(),
            r#"{"type":"ptySessionState","view":{"terminalId":"t1","window":"main","version":7,"shown":{"kind":"other","by":{"name":"laptop","machine":"laptop-id"},"owner":false},"readers":[],"stopped":false,"ended":{"kind":"exited","code":0}}}"#
        );
    }

    #[test]
    fn what_a_later_version_adds_is_unknown_not_an_error() {
        let request: Request =
            serde_json::from_str(r#"{"type":"ptyTeleport","terminal_id":"t1","to":"mars"}"#)
                .unwrap();
        assert!(matches!(request, Request::Unknown));
        let event: Event = serde_json::from_str(r#"{"type":"ptyRecolored","hue":3}"#).unwrap();
        assert!(matches!(event, Event::Unknown));
        let response: Response = serde_json::from_str(r#"{"type":"teleported"}"#).unwrap();
        assert!(matches!(response, Response::Unknown));
        let error: HostError =
            serde_json::from_str(r#"{"code":"outOfCoffee","message":"later"}"#).unwrap();
        assert_eq!(error.code, HostErrorCode::Unknown);
        let status: ProcessStatus = serde_json::from_str(r#""Hibernating""#).unwrap();
        assert_eq!(status, ProcessStatus::Other);
        let attached: Attached = serde_json::from_str(r#"{"to":"twoClients"}"#).unwrap();
        assert_eq!(attached, Attached::Unknown);
        let reason: ExitReason = serde_json::from_str(r#"{"kind":"evicted"}"#).unwrap();
        assert_eq!(reason, ExitReason::Unknown);
    }

    #[test]
    fn what_goes_from_process_to_cogno_has_these_names_on_the_wire() {
        let status = ProgramStatus {
            terminal_id: "t1".into(),
            records: vec![ProgramRecord {
                id: String::new(),
                state: ProgramState::Blocked,
                blocked_on: Some(BlockedOn::Permission),
                progress: Some(40),
                app: Some("codex".into()),
                title: None,
                msg: Some("Run it?".into()),
            }],
            running: true,
        };
        assert_eq!(
            serde_json::to_string(&Event::ProgramStatus {
                status,
                replayed: true
            })
            .unwrap(),
            r#"{"type":"programStatus","status":{"terminal_id":"t1","records":[{"id":"","state":"blocked","blocked_on":"permission","progress":40,"app":"codex","title":null,"msg":"Run it?"}],"running":true},"replayed":true}"#
        );
        assert_eq!(
            serde_json::to_string(&Request::Ask {
                to: Addressee::Terminal {
                    terminal_id: "t1".into(),
                },
                question: "{}".into(),
            })
            .unwrap(),
            r#"{"type":"ask","to":{"type":"terminal","terminal_id":"t1"},"question":"{}"}"#
        );
        assert_eq!(
            serde_json::to_string(&Event::Asked {
                relay: RelayId(3),
                to: Addressee::PromptSession {
                    session: "s".into()
                },
                question: "{}".into(),
            })
            .unwrap(),
            r#"{"type":"asked","relay":3,"to":{"type":"promptSession","session":"s"},"question":"{}"}"#
        );
        assert_eq!(
            serde_json::to_string(&Request::Answer {
                relay: RelayId(3),
                answer: "null".into(),
            })
            .unwrap(),
            r#"{"type":"answer","relay":3,"answer":"null"}"#
        );
        assert_eq!(
            serde_json::to_string(&Response::Answered {
                answer: "null".into()
            })
            .unwrap(),
            r#"{"type":"answered","answer":"null"}"#
        );
        assert_eq!(
            serde_json::to_string(&Request::OwnPrompts {
                session: "s".into()
            })
            .unwrap(),
            r#"{"type":"ownPrompts","session":"s"}"#
        );
        assert_eq!(
            serde_json::to_string(&HostErrorCode::NoAddressee).unwrap(),
            r#""noAddressee""#
        );
        assert_eq!(
            serde_json::to_string(&HostErrorCode::NoAnswer).unwrap(),
            r#""noAnswer""#
        );
        assert_eq!(
            serde_json::to_string(&Addressee::ThisMachine).unwrap(),
            r#"{"type":"thisMachine"}"#
        );
        let later: Addressee = serde_json::from_str(r#"{"type":"teleport"}"#).unwrap();
        assert_eq!(later, Addressee::Unknown);
    }

    #[test]
    fn whom_a_session_is_attached_to_is_said_from_the_asking_client() {
        assert_eq!(
            serde_json::to_string(&Attached::ThisClient).unwrap(),
            r#"{"to":"thisClient"}"#
        );
        assert_eq!(
            serde_json::to_string(&Attached::OtherClient {
                by: OtherCogno {
                    name: Some("laptop".into()),
                    machine: None,
                },
                owner: false
            })
            .unwrap(),
            r#"{"to":"otherClient","by":{"name":"laptop","machine":null},"owner":false}"#
        );
    }
}
