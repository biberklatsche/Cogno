//! The sessions of a host: shells that run, by terminal id, and the requests
//! about them.
//!
//! Locks: the table first, then a session's own state (`SharedSession`),
//! never the other way round. Nothing that can block - closing a PTY,
//! writing to a pipe, sending to a client - happens under the table's lock.

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use portable_pty::CommandBuilder;

use crate::attachment::{Attachment, Owner, SessionOwner};
use crate::env_vars;
use crate::followers::Followers;
use crate::host::{Client, ClientId, EventSink, MachineId};
use crate::kept_output::Noticed;
use crate::line_editor::LineEditorTarget;
use crate::program_status::{self, ProgramRecords, Said};
use crate::protocol::{
    Event, ExitReason, HostError, HostErrorCode, ProgramStatus, SessionInfo, SessionPlacement,
    SpawnOptions, StreamId, TerminalId, TerminalSize, WindowLabel,
};
use crate::shared_session::{Departure, Ended, Left, SharedSession, Watched};
use crate::shell_process::{ShellInput, ShellProcess, StartedShell};
use crate::shell_spawner::{PreparedSpawn, ShellSpawner};
use crate::sync::lock;

/// Size of a single PTY read. Under load the pipe hands over whatever is
/// buffered up to this size, so large reads coalesce output into few
/// messages without any extra batching thread.
const READ_BUF_SIZE: usize = 64 * 1024;
/// How long the reader, at the end of the PTY, waits for the shell's exit
/// code. A shell that ends closes its side of the PTY a moment before its
/// exit can be collected; only an end with no exit after it is a failure.
const EXIT_AFTER_PTY_END: Duration = Duration::from_secs(1);
/// The user's home directory in a profile's working directory.
const HOME_PREFIX: &str = "~";

/// A session: its shell and what its threads share.
struct Session {
    shared: Arc<SharedSession>,
    shell: ShellProcess,
    line_editor: Option<LineEditorTarget>,
}

impl Session {
    /// Ends the session and its shell. Can block until the PTY is drained
    /// (closing a ConPTY): never call this while holding the table's lock.
    fn shut_down(self) -> Ended {
        let ended = self.shared.end();
        if let Some(line_editor) = &self.line_editor {
            line_editor.remove();
        }
        self.shell.shut_down();
        ended
    }
}

/// What became of a spawn.
pub(crate) enum Spawned {
    Started {
        shell_process_id: Option<u32>,
    },
    /// A shell already runs under the terminal id: nothing was started, and
    /// that shell runs on.
    ShellAlreadyRuns,
}

/// Whom a session about to start belongs to, and who shows it.
pub(crate) struct NewSession {
    pub owner: SessionOwner,
    /// The client that starts it.
    pub starter: ClientId,
    pub attachment: Option<Attachment>,
}

/// What became of a session handed to the table.
enum Registered {
    Live,
    /// Its window or client left while the shell was starting: it comes back.
    OwnerGone(Session),
    /// Another shell runs under its id: it comes back, the other runs on.
    IdTaken(Session),
}

/// The live sessions and who has left, under one lock: a spawn and the
/// cleanup of its window decide in one order.
#[derive(Default)]
struct SessionTable {
    live: HashMap<TerminalId, Session>,
    /// Windows that closed. The app never names a window again once it
    /// closed, so this grows by one per closed window of a live client.
    gone_windows: HashSet<Owner>,
    /// Clients that are gone. Client ids are never used again, so a late
    /// spawn or attach of one is recognized by it.
    gone_clients: HashSet<ClientId>,
    /// Machines that are not paired any more, until they are again: a start
    /// of one that was on its way must not outlive the pairing.
    gone_machines: HashSet<MachineId>,
}

impl SessionTable {
    /// Registers a spawned session, unless its owner is gone (a late spawn
    /// from a closed window must never replace a reopened workspace's
    /// session) or a shell runs under its id: a running shell is never ended
    /// to make room.
    fn insert(
        &mut self,
        terminal_id: &TerminalId,
        owner: &SessionOwner,
        starter: ClientId,
        session: Session,
    ) -> Registered {
        let gone = match owner {
            SessionOwner::Window(window) => self.is_gone(window),
            // A start whose answer reaches nobody would leave a shell nobody
            // asked for twice.
            SessionOwner::Machine(machine) => {
                self.gone_clients.contains(&starter) || self.gone_machines.contains(machine)
            }
        };
        if gone {
            return Registered::OwnerGone(session);
        }
        if self.live.contains_key(terminal_id) {
            return Registered::IdTaken(session);
        }
        self.live.insert(terminal_id.clone(), session);
        Registered::Live
    }

    fn is_gone(&self, owner: &Owner) -> bool {
        self.gone_clients.contains(&owner.client) || self.gone_windows.contains(owner)
    }

    fn get(&self, terminal_id: &str) -> Result<&Session, HostError> {
        self.live
            .get(terminal_id)
            .ok_or_else(|| HostError::session_not_found(terminal_id))
    }

    /// The session `terminal_id`, if `client` is attached to it: only that
    /// one types into it or sizes it, also when another one's request crossed
    /// a takeover.
    fn attached_to(&self, client: ClientId, terminal_id: &str) -> Result<&Session, HostError> {
        let session = self.get(terminal_id)?;
        if session.shared.attached_client() != Some(client) {
            return Err(HostError::new(
                HostErrorCode::AttachedElsewhere,
                format!("The session {terminal_id} is shown by another client"),
            ));
        }
        Ok(session)
    }
}

type Table = Arc<Mutex<SessionTable>>;

/// The clients that read the sessions and have not heard since that they
/// changed. Told, a client is out until it reads them again: nothing piles
/// up, however fast they change.
#[derive(Clone, Default)]
struct Readers(Arc<Mutex<HashMap<ClientId, Arc<dyn EventSink>>>>);

impl Readers {
    /// `client` reads the sessions: noted before it does, so a change that
    /// crosses the reading is told.
    fn reads(&self, client: &Client) {
        lock(&self.0).insert(client.id, client.sink.clone());
    }

    fn gone(&self, client: ClientId) {
        lock(&self.0).remove(&client);
    }

    /// The sessions changed. Called once they did, outside their locks.
    fn tell(&self) {
        let readers = std::mem::take(&mut *lock(&self.0));
        for reader in readers.into_values() {
            reader.event(Event::SessionsChanged);
        }
    }
}

/// What the threads of one session need to end it.
#[derive(Clone)]
struct SessionHandle {
    terminal_id: TerminalId,
    table: Table,
    shared: Arc<SharedSession>,
    readers: Readers,
    followers: Arc<Followers>,
    /// When the host last answered a program that asked whether it is
    /// understood.
    answered: Arc<Mutex<Option<Instant>>>,
}

/// How long after its answer the host answers no question in the same
/// session: a terminal that echoes its input sends the answer back, and it
/// reads like the question.
const ANSWER_ECHO: Duration = Duration::from_millis(500);

impl SessionHandle {
    /// What the output said to the session: a program that asks whether it
    /// is understood gets its answer, and what the programs report is kept
    /// and told. All of one piece at once, so that output which reports
    /// over and over tells no more often than it is read.
    fn take_noticed(&self, noticed: Vec<Noticed>) {
        let mut asked = false;
        // What changes the records, in its order; `None` is a reset.
        let mut changes: Vec<Option<Said>> = Vec::new();
        for noticed in noticed {
            match noticed {
                Noticed::Reset => changes.push(None),
                Noticed::ProgramStatus(payload) => match program_status::read(&payload) {
                    Some(Said::Asked) => asked = true,
                    Some(said) => changes.push(Some(said)),
                    None => {}
                },
            }
        }
        let other_in_front = {
            let table = lock(&self.table);
            let Some(session) = table
                .live
                .get(&self.terminal_id)
                .filter(|session| Arc::ptr_eq(&session.shared, &self.shared))
            else {
                return;
            };
            let other_in_front = !session.shell.is_in_front();
            // The host answers, not a client: once, whoever shows the
            // session, and if nobody does. Only a program asks: the answer
            // is input, and a shell at its prompt would take it for typed -
            // a file that holds the question is printed by a program that is
            // gone when the question is read, or reads no input.
            if asked && other_in_front && self.may_answer() {
                let _ = session
                    .shell
                    .input()
                    .queue(program_status::UNDERSTOOD.to_vec());
            }
            other_in_front
        };
        if changes.is_empty() {
            return;
        }
        let change = |records: &mut ProgramRecords| {
            let mut changed = false;
            for change in changes {
                changed |= match change {
                    Some(said) => records.take(said, other_in_front),
                    None => records.reset(),
                };
            }
            changed
        };
        if let Some((status, shown_by)) = self.shared.change_status(&self.terminal_id, change) {
            tell_followers(&self.followers, &status, shown_by);
        }
    }

    /// Whether a question is answered now; if so, it counts as answered.
    fn may_answer(&self) -> bool {
        let mut answered = lock(&self.answered);
        if answered.is_some_and(|at| at.elapsed() < ANSWER_ECHO) {
            return false;
        }
        *answered = Some(Instant::now());
        true
    }

    /// Ends the session from whichever thread notices first: takes it out of
    /// the table (only if the id still belongs to this session), shuts it
    /// down and tells whoever shows it or waits for it. A session that is no
    /// longer in the table was ended on purpose, by whoever took it out.
    fn end(&self, reason: ExitReason) {
        let removed = {
            let mut table = lock(&self.table);
            match table.live.get(&self.terminal_id) {
                Some(session) if Arc::ptr_eq(&session.shared, &self.shared) => {
                    table.live.remove(&self.terminal_id)
                }
                _ => None,
            }
        };
        let Some(session) = removed else {
            return;
        };
        let ended = session.shut_down();
        tell_ended(&self.terminal_id, ended, reason, |_| false);
        self.readers.tell();
    }
}

/// Tells those that follow what the programs in a terminal report now -
/// except the client that shows its session, which heard it there.
fn tell_followers(followers: &Followers, status: &ProgramStatus, shown_by: Option<ClientId>) {
    followers.tell(|follower| {
        if Some(follower.id) != shown_by {
            follower.sink.program_status(status.clone(), false);
        }
    });
}

/// Tells whoever showed an ended session, and whom it was taken from, that
/// it ended - except the windows that `knows` it already.
fn tell_ended(
    terminal_id: &TerminalId,
    ended: Ended,
    reason: ExitReason,
    knows: impl Fn(&Owner) -> bool,
) {
    if let Some(attachment) = ended.attachment {
        if !knows(&attachment.owner()) {
            attachment.tell_exit(terminal_id, reason);
        }
        attachment.end();
    }
    let waiting = ended
        .taken_from
        .as_ref()
        .map(|waiting| waiting.owner.clone());
    for watcher in ended.watchers {
        // The window it was taken from hears it as that.
        if !knows(&watcher.owner()) && waiting.as_ref() != Some(&watcher.owner()) {
            watcher.tell_exit(terminal_id, reason);
        }
        watcher.end();
    }
    if let Some(taken_from) = ended.taken_from.filter(|waiting| !knows(&waiting.owner)) {
        taken_from.tell_exit(terminal_id, reason);
    }
}

#[derive(Default)]
pub(crate) struct Sessions {
    table: Table,
    readers: Readers,
    /// Who hears what the programs in the sessions report.
    followers: Arc<Followers>,
    /// Shut-downs of departed owners' sessions, on threads of their own;
    /// `shut_down_all` joins them before the process ends.
    shut_downs: Mutex<Vec<std::thread::JoinHandle<()>>>,
}

impl Sessions {
    /// Sessions whose programs' reports go to `followers`.
    pub fn followed_by(followers: Arc<Followers>) -> Self {
        Self {
            followers,
            ..Self::default()
        }
    }

    fn table(&self) -> MutexGuard<'_, SessionTable> {
        lock(&self.table)
    }

    /// Starts the shell of `options` in a PTY of its own, as `session` says:
    /// whom it belongs to and who shows it, if anybody does yet. The shell learns `host_endpoint`, the endpoint
    /// file of the host it runs in (`COGNO_HOST`), so a `cogno` of another
    /// build typed in it reaches this host.
    pub fn spawn(
        &self,
        spawner: &ShellSpawner,
        options: SpawnOptions,
        new: NewSession,
        host_endpoint: &Path,
    ) -> Result<Spawned, HostError> {
        let terminal_id = options.terminal_id.clone();
        // Checked again when the session is registered: two spawns of one id
        // may start at once.
        if self.table().live.contains_key(&terminal_id) {
            return Ok(Spawned::ShellAlreadyRuns);
        }

        let prepared = spawner.prepare_spawn(&options.profile)?;
        let line_editor = LineEditorTarget::for_shell(options.profile.shell_type, &prepared.env);
        let command = shell_command(prepared, line_editor.as_ref(), host_endpoint, &terminal_id);
        let StartedShell {
            process,
            mut child,
            output,
            input,
        } = ShellProcess::start(command, options.size)?;
        let shell_process_id = process.pid();

        let NewSession {
            owner,
            starter,
            attachment,
        } = new;
        let shared = SharedSession::new(
            terminal_id.clone(),
            options.profile,
            owner.clone(),
            options.size,
            attachment,
        );
        let session = Session {
            shared: shared.clone(),
            shell: process,
            line_editor,
        };
        let abandoned = match self.table().insert(&terminal_id, &owner, starter, session) {
            Registered::Live => None,
            Registered::OwnerGone(session) => Some(session),
            Registered::IdTaken(session) => {
                // Nobody shows this shell, but its output must still be read
                // before it is shut down: closing a ConPTY waits for its pipe.
                std::thread::spawn(move || drain(output));
                session.shut_down();
                // Waited for like any shell: on Unix one that ended stays
                // in the process table until then.
                std::thread::spawn(move || {
                    let _ = child.wait();
                });
                return Ok(Spawned::ShellAlreadyRuns);
            }
        };

        let handle = SessionHandle {
            terminal_id: terminal_id.clone(),
            table: self.table.clone(),
            shared,
            readers: self.readers.clone(),
            followers: self.followers.clone(),
            answered: Arc::default(),
        };
        {
            let handle = handle.clone();
            input.spawn(move |error| {
                log::warn!(target: "pty", "write to PTY failed terminal_id={} error={error}", handle.terminal_id);
                handle.end(ExitReason::PtyFailed);
            });
        }
        let (exited, exit_collected) = mpsc::channel::<()>();
        {
            let handle = handle.clone();
            std::thread::spawn(move || {
                let reason = match child.wait() {
                    Ok(status) => ExitReason::Exited {
                        code: status.exit_code() as i32,
                    },
                    Err(_) => ExitReason::PtyFailed,
                };
                log::info!(
                    target: "pty",
                    "child process exited terminal_id={} shell_pid={shell_process_id:?} reason={reason:?}",
                    handle.terminal_id
                );
                // This also stops the reader, even if a grandchild still holds
                // the PTY and keeps producing output.
                handle.end(reason);
                let _ = exited.send(());
            });
        }
        std::thread::spawn(move || {
            pump_output(output, &handle.shared, |noticed| {
                handle.take_noticed(noticed)
            });
            // EOF or a read error (EIO on Linux): usually the shell ending,
            // whose exit is reported with its code. Only when none follows is
            // the PTY itself at fault. If the session was ended otherwise, it
            // is no longer in the table and this is a no-op.
            let _ = exit_collected.recv_timeout(EXIT_AFTER_PTY_END);
            handle.end(ExitReason::PtyFailed);
        });

        // The window or client left while the shell was being prepared. A
        // spawn that registered first is shut down by the departure instead.
        if let Some(session) = abandoned {
            // After the reader started: closing a ConPTY waits for its pipe.
            session.shut_down();
            return Err(HostError::new(
                HostErrorCode::WindowClosed,
                "The window closed while the shell was starting",
            ));
        }
        self.readers.tell();
        Ok(Spawned::Started { shell_process_id })
    }

    /// Attaches `client`'s `window` to a running session: it gets what was
    /// kept of the output under `stream`, then what comes. A client that
    /// showed the session before is told that it was taken over.
    pub fn attach(
        &self,
        client: &Client,
        terminal_id: &TerminalId,
        window: WindowLabel,
        stream: StreamId,
    ) -> Result<SessionInfo, HostError> {
        // Under the table's lock from the check to the attach: a departure of
        // the client comes before it, and the check sees it, or after it, and
        // finds the session the client now owns. Attaching only queues.
        let attached = {
            let table = self.table();
            let owner = Owner {
                client: client.id,
                window,
            };
            // A client that left while this was on its way attaches nothing.
            if table.is_gone(&owner) {
                return Err(HostError::new(
                    HostErrorCode::WindowClosed,
                    "The window closed meanwhile",
                ));
            }
            let session = table.get(terminal_id)?;
            session
                .shared
                .attach(terminal_id, Attachment::new(client, owner.window, stream))
                .ok_or_else(|| HostError::session_not_found(terminal_id))?
        };
        if let Some(watched) = attached.watched {
            watched.end();
        }
        if let Some(previous) = attached.previous {
            previous.end();
            if attached.passed_on {
                previous.tell_taken_over(terminal_id, client.name.clone());
            }
        }
        self.readers.tell();
        Ok(attached.info)
    }

    /// Lets `client`'s `window` read along while another one shows the
    /// session (`SharedSession::watch`). Refused while that window shows it
    /// itself: it has the output already.
    pub fn watch(
        &self,
        client: &Client,
        terminal_id: &TerminalId,
        window: WindowLabel,
        stream: StreamId,
    ) -> Result<SessionInfo, HostError> {
        let watched = {
            let table = self.table();
            let owner = Owner {
                client: client.id,
                window,
            };
            if table.is_gone(&owner) {
                return Err(HostError::new(
                    HostErrorCode::WindowClosed,
                    "The window closed meanwhile",
                ));
            }
            table
                .get(terminal_id)?
                .shared
                .watch(Attachment::new(client, owner.window, stream))
                .ok_or_else(|| HostError::session_not_found(terminal_id))?
        };
        match watched {
            Watched::Reading { info, before } => {
                if let Some(before) = before {
                    before.end();
                }
                Ok(*info)
            }
            Watched::ShowsItself => Err(HostError::new(
                HostErrorCode::AttachedElsewhere,
                format!("The window shows {terminal_id} itself"),
            )),
            Watched::Stopped => Err(HostError::new(
                HostErrorCode::ReadAlongStopped,
                format!("Reading {terminal_id} along was stopped"),
            )),
        }
    }

    /// Notes where the session sits in the Cogno it belongs to. Whom it
    /// belongs to says so, whoever shows it.
    pub fn place(
        &self,
        client: &Client,
        window: &Owner,
        terminal_id: &str,
        placement: SessionPlacement,
    ) -> Result<(), HostError> {
        let shared = self.table().get(terminal_id)?.shared.clone();
        if !shared.is_owned_by(client, window) {
            return Err(HostError::new(
                HostErrorCode::AttachedElsewhere,
                format!("The session {terminal_id} belongs to somebody else"),
            ));
        }
        if shared.place(placement) {
            self.readers.tell();
        }
        Ok(())
    }

    /// The sessions that run, as `client` sees them. It hears the next time
    /// they change.
    pub fn list(&self, client: &Client) -> Vec<SessionInfo> {
        self.readers.reads(client);
        let table = self.table();
        let mut list: Vec<SessionInfo> = table
            .live
            .iter()
            .map(|(terminal_id, session)| session.shared.info(terminal_id, client))
            .collect();
        list.sort_by(|a, b| a.terminal_id.cmp(&b.terminal_id));
        list
    }

    /// The session `terminal_id`, as `client` sees it.
    pub fn get(&self, client: &Client, terminal_id: &TerminalId) -> Result<SessionInfo, HostError> {
        Ok(self
            .table()
            .get(terminal_id)?
            .shared
            .info(terminal_id, client))
    }

    pub fn write(
        &self,
        client: ClientId,
        terminal_id: &str,
        data: String,
    ) -> Result<(), HostError> {
        self.table()
            .attached_to(client, terminal_id)?
            .shell
            .input()
            .queue(data.into_bytes())
    }

    /// Writing to the shell's line editor can block until the shell gets to
    /// it: never call this on a thread that must not block.
    pub fn execute_line_editor_action(
        &self,
        client: ClientId,
        terminal_id: &str,
        action: &str,
        payload_json: Option<&str>,
    ) -> Result<(), HostError> {
        // Copied out first: nothing may block while the table is locked.
        let (line_editor, input): (Option<LineEditorTarget>, ShellInput) = {
            let table = self.table();
            let session = table.attached_to(client, terminal_id)?;
            (session.line_editor.clone(), session.shell.input().clone())
        };
        let line_editor = line_editor.ok_or_else(|| {
            HostError::new(
                HostErrorCode::LineEditorUnavailable,
                format!("The shell of {terminal_id} takes no line editor actions"),
            )
        })?;
        line_editor.execute(action, payload_json, &input)
    }

    pub fn resize(
        &self,
        client: ClientId,
        terminal_id: &str,
        size: TerminalSize,
    ) -> Result<(), HostError> {
        let table = self.table();
        let session = table.attached_to(client, terminal_id)?;
        session.shell.resize(size)?;
        session.shared.resized(size);
        Ok(())
    }

    /// Ends the session at `client`'s request. The client that asked hears
    /// nothing; another one that shows the session, or waits for it to be
    /// let go, hears that it ended.
    ///
    /// Shutting a session down can block (closing a ConPTY waits for its
    /// output pipe): never call this on a thread that must not block.
    pub fn kill(&self, client: ClientId, terminal_id: &TerminalId) -> Result<(), HostError> {
        let session = self
            .table()
            .live
            .remove(terminal_id)
            .ok_or_else(|| HostError::session_not_found(terminal_id))?;
        let ended = session.shut_down();
        // The client that asked knows, where it shows the session itself.
        let asked = ended
            .attachment
            .as_ref()
            .map(Attachment::owner)
            .filter(|shows| shows.client == client);
        tell_ended(
            terminal_id,
            ended,
            ExitReason::KilledByAnotherClient,
            |owner| asked.as_ref() == Some(owner),
        );
        self.readers.tell();
        Ok(())
    }

    /// The pane of `owner`, a window of `client`, for the session is gone for
    /// good: the session ends if it ends with that pane
    /// (`SharedSession::ends_with_pane`), and is only let go if it was
    /// borrowed. Whoever else shows it hears that it ended; the window that
    /// asked does not. Can block like `kill`.
    pub fn pane_closed(&self, client: &Client, owner: &Owner, terminal_id: &TerminalId) {
        let session = {
            let mut table = self.table();
            let owned = table
                .live
                .get(terminal_id)
                .is_some_and(|session| session.shared.ends_with_pane(client, owner));
            owned.then(|| table.live.remove(terminal_id)).flatten()
        };
        let Some(session) = session else {
            self.let_go(owner, terminal_id);
            return;
        };
        // The window that asked may show it, or be the one it was taken from.
        tell_ended(
            terminal_id,
            session.shut_down(),
            ExitReason::KilledByAnotherClient,
            |window| window == owner,
        );
        self.readers.tell();
    }

    /// `owner` reads the session along no more (`SharedSession::unwatch`).
    pub fn unwatch(&self, owner: &Owner, terminal_id: &TerminalId) {
        if let Some(watcher) = self
            .shared(terminal_id)
            .and_then(|shared| shared.unwatch(owner))
        {
            watcher.stop();
        }
    }

    /// Whoever shows the session in `owner` ends reading along
    /// (`SharedSession::stop_read_along`). Refused from a window that does
    /// not show it.
    pub fn stop_read_along(
        &self,
        owner: &Owner,
        terminal_id: &TerminalId,
    ) -> Result<(), HostError> {
        let shared = self
            .shared(terminal_id)
            .ok_or_else(|| HostError::session_not_found(terminal_id))?;
        if shared.stop_read_along(owner) {
            Ok(())
        } else {
            Err(HostError::new(
                HostErrorCode::AttachedElsewhere,
                format!("The window does not show {terminal_id}"),
            ))
        }
    }

    /// `owner` shows the session no more, if it did: it goes on, and whoever it
    /// was taken from is told that it is free again.
    pub fn let_go(&self, owner: &Owner, terminal_id: &TerminalId) {
        let shared = self
            .table()
            .live
            .get(terminal_id)
            .map(|session| session.shared.clone());
        let Some((attachment, taken_from)) = shared.and_then(|shared| shared.detach(owner)) else {
            return;
        };
        attachment.end();
        if let Some(taken_from) = taken_from {
            taken_from.tell_handed_back(terminal_id);
        }
        self.readers.tell();
    }

    /// The client has taken in every piece of output of `stream` up to and
    /// including `seq`. Acks for sessions that already ended are expected
    /// (output was still on its way) and accepted.
    pub fn acknowledge(&self, client: ClientId, terminal_id: &str, stream: StreamId, seq: u32) {
        if let Some(shared) = self.shared(terminal_id) {
            shared.acknowledge(client, stream, seq);
        }
    }

    /// The client has taken in what was played back under `stream`, and its
    /// pane has `size`, if it is shown. The session takes that size, and the
    /// program in the foreground is asked to draw again for it, behind the
    /// replay.
    pub fn replayed(
        &self,
        client: ClientId,
        terminal_id: &str,
        stream: StreamId,
        size: Option<TerminalSize>,
    ) {
        let Some(shared) = self.shared(terminal_id) else {
            return;
        };
        // Only under the stream it is shown by: a window of the same client
        // that reads along sizes nothing.
        if !shared.is_shown_under(client, stream) {
            return;
        }
        if let Some(size) = size {
            // Not the client's to size: it learns nothing from it either.
            let _ = self.resize(client, terminal_id, size);
        }
        let Some(size) = shared.replayed(client, stream) else {
            return;
        };
        if let Some(session) = self.table().live.get(terminal_id) {
            if let Err(error) = session.shell.ask_for_redraw(size) {
                log::debug!(target: "pty", "terminal_id={terminal_id}: {error}");
            }
        }
    }

    fn shared(&self, terminal_id: &str) -> Option<Arc<SharedSession>> {
        self.table()
            .live
            .get(terminal_id)
            .map(|session| session.shared.clone())
    }

    /// A window or a client leaves. The sessions it owns end with it, shut
    /// down on a thread of their own: closing a ConPTY can block until its
    /// output is drained, and the others must not wait for that. The
    /// shut-down never looks ids up again, so a reopened workspace cannot
    /// lose its new shells. The sessions it only borrowed go on, and whoever
    /// they were taken from is told that they are free again.
    pub fn depart(&self, departure: Departure) {
        if let Departure::Client(client) = &departure {
            self.readers.gone(*client);
        }
        let (ended, left, stopped) = {
            let mut table = self.table();
            // Gone for good: a spawn or attach of it that has not registered
            // yet never will.
            match &departure {
                Departure::Window(owner) => {
                    table.gone_windows.insert(owner.clone());
                }
                Departure::Client(client) => {
                    table.gone_clients.insert(*client);
                    table.gone_windows.retain(|owner| owner.client != *client);
                }
                Departure::Machine(machine) => {
                    table.gone_machines.insert(machine.clone());
                }
            }
            let mut ended = Vec::new();
            let mut left = Vec::new();
            let mut stopped = Vec::new();
            let decisions: Vec<(TerminalId, Left)> = table
                .live
                .iter()
                .map(|(terminal_id, session)| {
                    (terminal_id.clone(), session.shared.depart(&departure))
                })
                .collect();
            for (terminal_id, decision) in decisions {
                match decision {
                    Left::Untouched => {}
                    Left::Ends => {
                        if let Some(session) = table.live.remove(&terminal_id) {
                            ended.push((terminal_id, session));
                        }
                    }
                    Left::LetGo {
                        attachment,
                        taken_from,
                        watchers,
                    } => {
                        stopped.extend(watchers);
                        left.push((terminal_id, attachment, taken_from));
                    }
                    Left::StopsWatching(watchers) => stopped.extend(watchers),
                }
            }
            (ended, left, stopped)
        };
        for watcher in stopped {
            watcher.end();
        }
        let changed = !(ended.is_empty() && left.is_empty());
        for (terminal_id, attachment, taken_from) in left {
            attachment.end();
            if let Some(taken_from) = taken_from {
                taken_from.tell_handed_back(&terminal_id);
            }
        }
        self.shut_down_apart(ended, departure);
        if changed {
            self.readers.tell();
        }
    }

    fn shut_down_apart(&self, sessions: Vec<(TerminalId, Session)>, departure: Departure) {
        if sessions.is_empty() {
            return;
        }
        let shut_down = std::thread::spawn(move || {
            for (terminal_id, session) in sessions {
                // Who is gone hears nothing but the stream's end; a Cogno
                // that borrowed the session, or waits for it, hears that it
                // ended.
                tell_ended(
                    &terminal_id,
                    session.shut_down(),
                    ExitReason::KilledByAnotherClient,
                    |owner| departure.takes_along(owner),
                );
            }
        });
        let mut shut_downs = lock(&self.shut_downs);
        shut_downs.retain(|shut_down| !shut_down.is_finished());
        shut_downs.push(shut_down);
    }

    /// `machine` is paired: it may start shells (again).
    pub fn machine_came(&self, machine: &MachineId) {
        self.table().gone_machines.remove(machine);
    }

    /// Ends every shell, so no shell (or, on Windows, grandchild) is left
    /// running after the app is gone.
    pub fn shut_down_all(&self) {
        // A departure just before the exit may still be shutting down.
        let shut_downs = std::mem::take(&mut *lock(&self.shut_downs));
        for shut_down in shut_downs {
            let _ = shut_down.join();
        }
        let sessions: Vec<Session> = self
            .table()
            .live
            .drain()
            .map(|(_, session)| session)
            .collect();
        for session in sessions {
            session.shut_down();
        }
    }

    /// What the programs report in the sessions `client` shows, and, if it
    /// `follows`, in all the others.
    pub fn statuses(&self, client: ClientId, follows: bool) -> Vec<ProgramStatus> {
        self.statuses_where(|shown_by| follows || shown_by == Some(client))
    }

    /// What the programs report in the sessions `client` does not show.
    pub fn statuses_not_shown_by(&self, client: ClientId) -> Vec<ProgramStatus> {
        self.statuses_where(|shown_by| shown_by != Some(client))
    }

    fn statuses_where(&self, counts: impl Fn(Option<ClientId>) -> bool) -> Vec<ProgramStatus> {
        let sessions: Vec<(TerminalId, Arc<SharedSession>)> = self
            .table()
            .live
            .iter()
            .map(|(terminal_id, session)| (terminal_id.clone(), session.shared.clone()))
            .filter(|(_, shared)| counts(shared.attached_client()))
            .collect();
        sessions
            .iter()
            .filter_map(|(terminal_id, shared)| shared.status(terminal_id))
            .collect()
    }

    /// Tells of the programs that reported and are gone: their shells are
    /// back at the prompt. Walks processes on Windows: not on a thread that
    /// must not block.
    pub fn look_for_gone_programs(&self) {
        for (terminal_id, shared) in self.shells_back_in_front() {
            let gone = |records: &mut ProgramRecords| records.program_gone();
            if let Some((status, shown_by)) = shared.change_status(&terminal_id, gone) {
                tell_followers(&self.followers, &status, shown_by);
            }
        }
    }

    /// The shell is in front again, after another program was.
    #[cfg(unix)]
    fn shells_back_in_front(&self) -> Vec<(TerminalId, Arc<SharedSession>)> {
        self.table()
            .live
            .iter()
            .filter(|(_, session)| {
                session.shared.may_have_lost_its_program() && session.shell.is_in_front()
            })
            .map(|(terminal_id, session)| (terminal_id.clone(), session.shared.clone()))
            .collect()
    }

    /// Windows knows no foreground: nothing runs under the shell.
    #[cfg(windows)]
    fn shells_back_in_front(&self) -> Vec<(TerminalId, Arc<SharedSession>)> {
        let with_programs: Vec<(TerminalId, u32, Arc<SharedSession>)> = self
            .table()
            .live
            .iter()
            .filter(|(_, session)| session.shared.may_have_lost_its_program())
            .filter_map(|(terminal_id, session)| {
                let pid = session.shell.pid()?;
                Some((terminal_id.clone(), pid, session.shared.clone()))
            })
            .collect();
        if with_programs.is_empty() {
            return Vec::new();
        }
        let shells: Vec<(TerminalId, u32)> = with_programs
            .iter()
            .map(|(terminal_id, pid, _)| (terminal_id.clone(), *pid))
            .collect();
        let busy = crate::processes::terminals_with_processes(&shells);
        with_programs
            .into_iter()
            .filter(|(terminal_id, _, _)| !busy.contains(terminal_id))
            .map(|(terminal_id, _, shared)| (terminal_id, shared))
            .collect()
    }

    /// The client that shows the session of `terminal_id`, if one does.
    pub fn shown_by(&self, terminal_id: &str) -> Option<ClientId> {
        self.table()
            .get(terminal_id)
            .ok()
            .and_then(|session| session.shared.attached_client())
    }

    pub fn shell_process_id(&self, terminal_id: &str) -> Result<u32, HostError> {
        self.table().get(terminal_id)?.shell.pid().ok_or_else(|| {
            HostError::new(
                HostErrorCode::ProcessNotFound,
                format!("The shell of {terminal_id} has no process id"),
            )
        })
    }

    /// The process group in the foreground of the terminal.
    #[cfg(unix)]
    pub fn foreground_process_group(&self, terminal_id: &str) -> Result<i32, HostError> {
        self.table()
            .get(terminal_id)?
            .shell
            .foreground_process_group()
            .ok_or_else(|| {
                HostError::new(
                    HostErrorCode::NoForegroundJob,
                    format!("No foreground job known for {terminal_id}"),
                )
            })
    }

    /// The client the session of `terminal_id` belongs to, `Some(None)` for
    /// one another machine started.
    pub fn owned_by(&self, terminal_id: &str) -> Option<Option<ClientId>> {
        self.table()
            .live
            .get(terminal_id)
            .map(|session| session.shared.owner_client())
    }

    /// The window the terminal belongs to.
    #[cfg(test)]
    pub fn owner_of(&self, terminal_id: &str) -> Option<Owner> {
        self.table()
            .live
            .get(terminal_id)
            .and_then(|session| session.shared.owner())
    }
}

/// The command a prepared spawn starts, with what the session adds to its
/// environment after the profile's own: a profile overrides neither the
/// host's endpoint nor the terminal id.
fn shell_command(
    prepared: PreparedSpawn,
    line_editor: Option<&LineEditorTarget>,
    host_endpoint: &Path,
    terminal_id: &TerminalId,
) -> CommandBuilder {
    let mut command = CommandBuilder::new(&prepared.program);
    command.args(&prepared.args);
    // A shell starts from the host's own environment. What a Cogno told the
    // process that started the host - its terminal, its port - is not this
    // shell's: Cogno's variables come only from here.
    for (name, _) in std::env::vars_os() {
        if is_cognos_own(&name) {
            command.env_remove(name);
        }
    }
    for (key, value) in prepared.env {
        command.env(key, value);
    }
    if let Some((name, path)) = line_editor.and_then(LineEditorTarget::env) {
        command.env(name, path.as_os_str());
    }
    command.env(env_vars::COGNO_HOST, host_endpoint.as_os_str());
    command.env(env_vars::COGNO_TERMINAL_ID, terminal_id);
    command.cwd(expand_home(&prepared.working_dir));
    command
}

/// Whether an environment variable is one of those Cogno sets for a shell
/// (`env_vars`): `COGNO` and every `COGNO_*`, in any case (Windows does not
/// tell them apart).
fn is_cognos_own(name: &std::ffi::OsStr) -> bool {
    let name = name.to_string_lossy().to_ascii_uppercase();
    name == env_vars::COGNO || name.starts_with("COGNO_")
}

#[cfg(test)]
mod inherited_environment_tests {
    use super::is_cognos_own;
    use std::ffi::OsStr;

    #[test]
    fn what_a_cogno_set_is_not_inherited_by_a_shell() {
        for name in ["COGNO", "COGNO_PORT", "cogno_terminal_id", "COGNO_HOST"] {
            assert!(is_cognos_own(OsStr::new(name)), "{name}");
        }
        for name in ["PATH", "COGNOS", "MY_COGNO_X"] {
            assert!(!is_cognos_own(OsStr::new(name)), "{name}");
        }
    }
}

/// `~` and `~/...` (or `~\...`) below the user's home directory. Another
/// user's home (`~bob`) is not expanded.
fn expand_home(directory: &str) -> String {
    let Some(rest) = directory.strip_prefix(HOME_PREFIX) else {
        return directory.to_string();
    };
    let below_home = rest.is_empty() || rest.starts_with('/') || rest.starts_with('\\');
    match dirs::home_dir() {
        Some(home) if below_home => format!("{}{rest}", home.to_string_lossy()),
        _ => directory.to_string(),
    }
}

/// Reads PTY output until the PTY ends: keeps it, and sends it to the client
/// that shows the session, waiting for that client when it is behind. Without
/// a client nothing waits; the shell runs on and the output is only kept.
///
/// Once the session has ended nothing is kept or sent any more, but reading
/// goes on until the PTY ends: a reader that stops while the pipe is full
/// leaves the shell blocked on its write, and before Windows 11 24H2
/// `ClosePseudoConsole` then waits for that pipe forever.
fn pump_output(
    mut reader: Box<dyn Read + Send>,
    shared: &SharedSession,
    take_noticed: impl Fn(Vec<Noticed>),
) {
    // Raw bytes go straight to the client's terminal, whose UTF-8 decoder is
    // stateful across writes; splitting a multi-byte sequence is fine.
    let mut buffer = vec![0u8; READ_BUF_SIZE];
    loop {
        let read = match reader.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(read) => read,
        };
        if shared.is_closed() {
            continue;
        }
        let taken = shared.take_in(&buffer[..read]);
        if !taken.noticed.is_empty() {
            // Before the piece goes out: a client that is behind must not
            // hold up the answer a program waits for.
            take_noticed(taken.noticed);
        }
        let Some(attachment) = taken.attachment else {
            continue;
        };
        // Not sent once detached, taken over, or its client is gone - which
        // its departure takes care of. The piece is kept, so whoever attaches
        // next gets it.
        attachment.send(&buffer[..read]);
    }
}

/// Reads the output of a shell nobody shows until its PTY ends, for the
/// same reason `pump_output` reads on after the end.
fn drain(mut reader: Box<dyn Read + Send>) {
    let _ = std::io::copy(&mut reader, &mut std::io::sink());
}

/// Spare parts for the tests of the sessions and the host.
#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use crate::host::EventSink;
    use crate::protocol::{Event, ShellProfile, ShellType};
    use crate::wire::Output;
    use std::num::NonZeroU64;
    use std::time::{Duration, Instant};

    pub struct TakesEverything;
    impl EventSink for TakesEverything {
        fn reply(&self, _id: u64, _reply: crate::protocol::Reply) {}

        fn event(&self, _event: Event) {}
        fn output(&self, _output: Output) -> bool {
            true
        }
    }

    pub fn client_id(id: u64) -> ClientId {
        ClientId(NonZeroU64::new(id).expect("client ids start at 1"))
    }

    /// Client `id`, which takes everything and acknowledges nothing.
    pub fn client(id: u64) -> Client {
        Client {
            id: client_id(id),
            origin: crate::host::Origin::ThisMachine,
            name: None,
            sink: Arc::new(TakesEverything),
        }
    }

    pub fn owner(window: &str) -> Owner {
        Owner {
            client: client_id(1),
            window: window.to_string(),
        }
    }

    pub fn profile(shell_type: ShellType) -> ShellProfile {
        ShellProfile {
            shell_type,
            path: None,
            args: None,
            env: None,
            working_dir: None,
            enable_shell_integration: None,
            inject_cogno_cli: None,
            load_user_rc: None,
        }
    }

    pub const SIZE: TerminalSize = TerminalSize { cols: 80, rows: 24 };

    /// A session shared with client 1 attached.
    pub fn attached_session(flow: crate::flow_control::FlowControl) -> Arc<SharedSession> {
        SharedSession::new(
            "t1".to_string(),
            profile(ShellType::Bash),
            SessionOwner::Window(owner("test")),
            SIZE,
            Some(Attachment::with_flow(
                &client(1),
                "test".to_string(),
                StreamId(0),
                flow,
            )),
        )
    }

    pub fn wait_until(limit: Duration, mut condition: impl FnMut() -> bool) -> bool {
        let started = Instant::now();
        while started.elapsed() < limit {
            if condition() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        condition()
    }

    pub fn assert_finishes(handle: std::thread::JoinHandle<()>, what: &str) {
        assert!(
            wait_until(Duration::from_secs(15), || handle.is_finished()),
            "{what} is still running after 15 s"
        );
        handle.join().unwrap();
    }

    /// A shell that runs, of window `window`, put into `sessions` under
    /// `terminal_id` as a spawn leaves it, with the thread reading its output.
    /// On Windows it is the hard case: output nobody takes in, the pipe full.
    pub fn live_session(
        sessions: &Sessions,
        terminal_id: &str,
        window: &str,
    ) -> (Arc<SharedSession>, std::thread::JoinHandle<()>) {
        #[cfg(unix)]
        let (command, flow) = {
            let mut command = CommandBuilder::new("sh");
            command.arg("-i");
            command.env("PS1", "$ ");
            (command, crate::flow_control::FlowControl::new())
        };
        #[cfg(windows)]
        let (command, flow) = stalling_command(200_000);
        let (shared, reader, session) = started_session(command, flow, window);
        let owner = owner(window);
        assert!(matches!(
            sessions.table().insert(
                &terminal_id.to_string(),
                &SessionOwner::Window(owner),
                client_id(1),
                session
            ),
            Registered::Live
        ));
        (shared, reader)
    }

    /// Windows: `cmd` printing `lines` lines with a reader that stalls on tiny
    /// watermarks, nothing acknowledged.
    #[cfg(windows)]
    pub fn stalling_command(lines: u32) -> (CommandBuilder, crate::flow_control::FlowControl) {
        let mut command = CommandBuilder::new("cmd");
        command.args([
            "/C",
            &format!("for /L %i in (1,1,{lines}) do @echo line %i"),
        ]);
        (
            command,
            crate::flow_control::FlowControl::with_watermarks(4 * STALL_UNIT, STALL_UNIT),
        )
    }

    /// What the stalling reader's watermarks are made of.
    #[cfg(windows)]
    pub const STALL_UNIT: usize = 900;

    /// A session of `window` running `command`, its reader started.
    pub(super) fn started_session(
        command: CommandBuilder,
        flow: crate::flow_control::FlowControl,
        window: &str,
    ) -> (Arc<SharedSession>, std::thread::JoinHandle<()>, Session) {
        let StartedShell {
            process,
            output,
            input,
            ..
        } = ShellProcess::start(command, SIZE).unwrap();
        // As in a spawn: a PTY whose input is closed stops talking (ConPTY).
        input.spawn(|_| {});
        let shared = SharedSession::new(
            "t1".to_string(),
            profile(ShellType::Bash),
            SessionOwner::Window(owner(window)),
            SIZE,
            Some(Attachment::with_flow(
                &client(1),
                window.to_string(),
                StreamId(0),
                flow,
            )),
        );
        let reader = {
            let shared = shared.clone();
            std::thread::spawn(move || pump_output(output, &shared, |_| {}))
        };
        let session = Session {
            shared: shared.clone(),
            shell: process,
            line_editor: None,
        };
        (shared, reader, session)
    }
}

/// A window's sessions: who they belong to, and what its closing takes along.
#[cfg(test)]
mod window_tests {
    use super::test_support::{assert_finishes, client_id, live_session, owner, started_session};
    use super::*;

    #[test]
    fn a_terminal_names_the_window_that_spawned_it_until_it_is_gone() {
        let sessions = Sessions::default();
        let (_shared, reader) = live_session(&sessions, "t1", "test");

        assert_eq!(sessions.owner_of("t1"), Some(owner("test")));
        assert_eq!(sessions.owner_of("unknown"), None);

        sessions.shut_down_all();
        assert_finishes(reader, "reader");
        assert_eq!(sessions.owner_of("t1"), None);
    }

    #[test]
    fn closing_a_window_ends_its_sessions_and_leaves_the_others() {
        let sessions = Sessions::default();
        let (first, first_reader) = live_session(&sessions, "first", "test");
        let (second, second_reader) = live_session(&sessions, "second", "other");

        sessions.depart(Departure::Window(owner("test")));
        assert_finishes(first_reader, "first reader");
        let remaining = sessions.table().live.contains_key("second");
        let first_closed = first.is_closed();
        let second_closed = second.is_closed();
        sessions.shut_down_all();
        assert_finishes(second_reader, "second reader");
        assert!(remaining);
        assert!(first_closed);
        assert!(!second_closed);
    }

    #[test]
    fn a_closed_windows_cleanup_does_not_remove_a_reopened_terminal() {
        let sessions = Sessions::default();
        let (_old, old_reader) = live_session(&sessions, "same-id", "test");

        sessions.depart(Departure::Window(owner("test")));
        let emptied = sessions.table().live.is_empty();
        let (reopened, new_reader) = live_session(&sessions, "same-id", "new-window");
        assert_finishes(old_reader, "old reader");
        let survived = sessions
            .table()
            .live
            .get("same-id")
            .is_some_and(|session| Arc::ptr_eq(&session.shared, &reopened));
        let still_open = !reopened.is_closed();
        sessions.shut_down_all();
        assert_finishes(new_reader, "reopened reader");
        assert!(emptied);
        assert!(survived);
        assert!(still_open);
    }

    #[test]
    fn a_spawn_that_finishes_after_its_owner_left_is_handed_back() {
        let sessions = Sessions::default();
        sessions.depart(Departure::Window(owner("test")));
        sessions.depart(Departure::Client(client_id(7)));

        let (_late, late_reader, late) = started_session(shell_command(), flow(), "test");
        let registered = sessions.table().insert(
            &"t1".to_string(),
            &SessionOwner::Window(owner("test")),
            client_id(1),
            late,
        );
        let handed_back = matches!(registered, Registered::OwnerGone(_));
        if let Registered::OwnerGone(session) = registered {
            session.shut_down();
        }
        let of_gone_client = Owner {
            client: client_id(7),
            window: "any".to_string(),
        };
        let (_other, other_reader) = live_session(&sessions, "t2", "other");

        assert!(sessions.table().is_gone(&of_gone_client));
        sessions.shut_down_all();
        assert_finishes(late_reader, "late reader");
        assert_finishes(other_reader, "other reader");
        assert!(handed_back);
        assert_eq!(
            sessions.table().live.keys().cloned().collect::<Vec<_>>(),
            Vec::<String>::new()
        );
    }

    #[cfg(unix)]
    fn shell_command() -> CommandBuilder {
        let mut command = CommandBuilder::new("sh");
        command.arg("-i");
        command
    }

    #[cfg(windows)]
    fn shell_command() -> CommandBuilder {
        super::test_support::stalling_command(10).0
    }

    fn flow() -> crate::flow_control::FlowControl {
        crate::flow_control::FlowControl::new()
    }

    #[test]
    fn only_the_users_own_home_is_expanded() {
        let home = dirs::home_dir().unwrap().to_string_lossy().to_string();
        assert_eq!(expand_home("~"), home);
        assert_eq!(expand_home("~/work"), format!("{home}/work"));
        assert_eq!(expand_home("~bob/work"), "~bob/work");
        assert_eq!(expand_home("/srv"), "/srv");
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::test_support::{assert_finishes, stalling_command, started_session, STALL_UNIT};
    use std::time::{Duration, Instant};

    /// Pane closed while the shell is still printing: the output pipe is
    /// full, the reader is blocked on flow control, nothing acknowledged.
    #[test]
    fn shutting_down_a_session_with_unread_output_returns() {
        let (command, flow) = stalling_command(200_000);
        let (shared, reader, session) = started_session(command, flow, "test");
        wait_for_the_stall(&shared);
        let shut_down = std::thread::spawn(move || {
            session.shut_down();
        });
        assert_finishes(shut_down, "shut_down");
        assert_finishes(reader, "reader thread");
    }

    /// Shell exited on its own with output nobody has read yet (the path
    /// the wait thread takes). Little enough output that the pipe behind the
    /// stalled reader can hold the rest of it.
    #[test]
    fn shutting_down_a_session_whose_shell_already_exited_returns() {
        let (command, flow) = stalling_command(500);
        let (shared, reader, session) = started_session(command, flow, "test");
        wait_for_the_stall(&shared);
        // The shell's 500 lines fit; give it time to exit.
        std::thread::sleep(Duration::from_millis(500));
        let shut_down = std::thread::spawn(move || {
            session.shut_down();
        });
        assert_finishes(shut_down, "shut_down");
        assert_finishes(reader, "reader thread");
    }

    /// Waits until the reader stalled on its watermark, and the pipe behind
    /// it had time to fill.
    fn wait_for_the_stall(shared: &super::SharedSession) {
        let started = Instant::now();
        while shared.in_flight() <= 4 * STALL_UNIT {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "reader never reached the high watermark"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

/// Output and who gets it, without a shell.
#[cfg(test)]
mod output_tests {
    use super::test_support::{attached_session, client, client_id, owner, profile, SIZE};
    use super::*;
    use crate::flow_control::FlowControl;
    use crate::protocol::ShellType;

    #[test]
    fn output_nobody_shows_is_kept_without_waiting_for_anyone() {
        let shared = SharedSession::new(
            "t1".to_string(),
            profile(ShellType::Bash),
            SessionOwner::Window(owner("test")),
            SIZE,
            None,
        );
        // Far more than any client may be behind, ending in a line to find.
        let mut written = vec![b'x'; 5 * 1024 * 1024];
        written.extend_from_slice(b"\nthe end\n");

        pump_output(Box::new(std::io::Cursor::new(written)), &shared, |_| {});

        let late = Attachment::new(&client(2), "late".to_string(), StreamId(1));
        shared.attach(&"t1".to_string(), late.clone());
        // One replay, of what was kept.
        assert_eq!(late.sent_pieces(), 1);
    }

    #[test]
    fn a_client_that_attaches_gets_what_was_kept_before_what_comes() {
        let shared = attached_session(FlowControl::new());
        pump_output(
            Box::new(std::io::Cursor::new(b"before\n".to_vec())),
            &shared,
            |_| {},
        );

        let second = Attachment::new(&client(2), "other".to_string(), StreamId(1));
        let attached = shared.attach(&"t1".to_string(), second.clone()).unwrap();
        // The first client got it live, as piece 0.
        assert_eq!(attached.previous.unwrap().sent_pieces(), 1);
        // The replay took the new client's first sequence number; what the
        // shell writes now follows it.
        assert_eq!(second.sent_pieces(), 1);
        pump_output(
            Box::new(std::io::Cursor::new(b"after\n".to_vec())),
            &shared,
            |_| {},
        );
        assert_eq!(second.sent_pieces(), 2);
    }

    fn piece(bytes: &[u8]) -> Box<dyn Read + Send> {
        Box::new(std::io::Cursor::new(bytes.to_vec()))
    }

    fn watchers(shared: &SharedSession) -> usize {
        shared.watching()
    }

    /// What a client was sent, in its order: output, and new sizes.
    #[derive(Default)]
    struct Records(std::sync::Mutex<Vec<String>>);
    impl crate::host::EventSink for Records {
        fn reply(&self, _id: u64, _reply: crate::protocol::Reply) {}

        fn event(&self, event: crate::protocol::Event) {
            if let crate::protocol::Event::PtyWatchedResized { size, .. } = event {
                self.0
                    .lock()
                    .unwrap()
                    .push(format!("{}x{}", size.cols, size.rows));
            }
        }
        fn output(&self, output: crate::wire::Output) -> bool {
            if output.replayed.is_none() {
                let text = String::from_utf8_lossy(&output.bytes).to_string();
                self.0.lock().unwrap().push(text);
            }
            true
        }
    }

    #[test]
    fn a_watcher_hears_output_and_sizes_in_the_order_they_came() {
        let shared = attached_session(FlowControl::new());
        let records = Arc::new(Records::default());
        let reader = Client {
            id: client_id(2),
            origin: crate::host::Origin::ThisMachine,
            name: None,
            sink: records.clone(),
        };
        shared.watch(Attachment::new(&reader, "office".to_string(), StreamId(1)));

        // Sent while the session takes it in, before a new size can come.
        shared.take_in(b"narrow");
        assert_eq!(*records.0.lock().unwrap(), ["narrow"]);
        shared.resized(TerminalSize {
            cols: 120,
            rows: 40,
        });
        shared.take_in(b"wide");

        assert_eq!(*records.0.lock().unwrap(), ["narrow", "120x40", "wide"]);
    }

    #[test]
    fn a_watcher_gets_what_was_kept_then_what_comes() {
        let shared = attached_session(FlowControl::new());
        pump_output(piece(b"before\n"), &shared, |_| {});

        let watcher = Attachment::new(&client(2), "office".to_string(), StreamId(1));
        assert!(matches!(
            shared.watch(watcher.clone()),
            Some(Watched::Reading { .. })
        ));
        assert_eq!(watcher.sent_pieces(), 1);
        pump_output(piece(b"after\n"), &shared, |_| {});

        assert_eq!(watcher.sent_pieces(), 2);
    }

    #[test]
    fn a_watcher_that_falls_behind_is_taken_off_and_holds_nothing_up() {
        let shared = attached_session(FlowControl::new());
        let watcher = Attachment::with_flow(
            &client(2),
            "office".to_string(),
            StreamId(1),
            FlowControl::with_watermarks(10, 5),
        );
        shared.watch(watcher.clone()).unwrap();

        let replayed = watcher.sent_pieces();
        // It acknowledges nothing: the second piece finds it behind.
        pump_output(piece(&[b'x'; 20]), &shared, |_| {});
        assert_eq!(watchers(&shared), 1);
        pump_output(piece(&[b'y'; 20]), &shared, |_| {});

        assert_eq!(watchers(&shared), 0);
        assert_eq!(watcher.sent_pieces(), replayed + 1);
    }

    #[test]
    fn a_window_reads_along_only_while_it_does_not_show_the_session_itself() {
        let shared = attached_session(FlowControl::new());
        let same_window = Attachment::new(&client(1), "test".to_string(), StreamId(1));

        assert!(matches!(
            shared.watch(same_window),
            Some(Watched::ShowsItself)
        ));
        assert_eq!(watchers(&shared), 0);
    }

    #[test]
    fn a_window_that_watches_again_does_so_under_its_new_stream_only() {
        let shared = attached_session(FlowControl::new());
        let first = Attachment::new(&client(2), "office".to_string(), StreamId(1));
        let second = Attachment::new(&client(2), "office".to_string(), StreamId(2));
        shared.watch(first.clone()).unwrap();

        let Some(Watched::Reading { before, .. }) = shared.watch(second) else {
            panic!("the window reads along");
        };

        assert!(before.unwrap().is_same(&first));
        assert_eq!(watchers(&shared), 1);
    }

    #[test]
    fn a_window_stopped_while_it_fell_behind_reads_along_no_more() {
        let shared = attached_session(FlowControl::new());
        let shower = owner("test");
        let watcher = Attachment::new(&client(2), "office".to_string(), StreamId(1));
        shared.watch(watcher.clone()).unwrap();
        // It falls behind: the next piece takes it off.
        watcher.stop();
        shared.take_in(b"x");
        assert_eq!(watchers(&shared), 0);

        assert!(shared.stop_read_along(&shower));

        let again = Attachment::new(&client(2), "office".to_string(), StreamId(2));
        assert!(matches!(shared.watch(again), Some(Watched::Stopped)));
        assert_eq!(watchers(&shared), 0);
    }

    #[test]
    fn whom_another_shows_the_session_to_may_read_along_again() {
        let shared = attached_session(FlowControl::new());
        let shower = owner("test");
        let watcher = Attachment::new(&client(2), "office".to_string(), StreamId(1));
        shared.watch(watcher).unwrap();
        assert!(shared.stop_read_along(&shower));

        let laptop = Attachment::new(&client(3), "laptop".to_string(), StreamId(1));
        shared.attach(&"t1".to_string(), laptop).unwrap();

        let again = Attachment::new(&client(2), "office".to_string(), StreamId(2));
        assert!(matches!(shared.watch(again), Some(Watched::Reading { .. })));
    }

    #[test]
    fn a_window_that_attaches_reads_along_no_more() {
        let shared = attached_session(FlowControl::new());
        let watcher = Attachment::new(&client(2), "office".to_string(), StreamId(1));
        shared.watch(watcher.clone()).unwrap();

        let shown = Attachment::new(&client(2), "office".to_string(), StreamId(2));
        let attached = shared.attach(&"t1".to_string(), shown).unwrap();

        assert!(attached.watched.unwrap().is_same(&watcher));
        assert_eq!(watchers(&shared), 0);
    }

    #[test]
    fn an_ended_session_lets_its_watchers_go_and_takes_no_new_ones() {
        let shared = attached_session(FlowControl::new());
        let watcher = Attachment::new(&client(2), "office".to_string(), StreamId(1));
        shared.watch(watcher).unwrap();

        assert_eq!(shared.end().watchers.len(), 1);
        let late = Attachment::new(&client(3), "late".to_string(), StreamId(1));
        assert!(shared.watch(late).is_none());
    }

    #[test]
    fn a_session_that_has_ended_takes_no_client() {
        let shared = attached_session(FlowControl::new());
        shared.end();
        let late = Attachment::new(&client(2), "late".to_string(), StreamId(1));
        assert!(shared.attach(&"t1".to_string(), late).is_none());
    }
}
