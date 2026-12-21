//! What a session's threads and the requests about it share: what is kept
//! of its output, the window it belongs to, the client that shows it, whom
//! that one took it from, and the windows that follow it. All of it under
//! one lock, so that attaching, detaching and ending decide in one step: two
//! clients that attach at once never leave the session belonging to one and
//! attached to the other.
//!
//! A session belongs to a window of this machine's app and ends with it, or
//! to the paired machine that started it here. Everybody else borrows it:
//! shows the session, and when they let go or are gone, whom it belongs to
//! gets it back.
//!
//! The windows that follow a session hear how it stands, whole, after every
//! change (`SessionView`), under the lock and with a version that grows: the
//! last view a window got is right, whatever it missed or got late.

use std::num::NonZeroU64;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::attachment::{Attachment, Follower, Owner, SessionOwner};
use crate::host::{Client, ClientId, MachineId};
use crate::kept_output::{KeptOutput, Noticed};
use crate::program_status::ProgramRecords;
use crate::protocol::{
    Attached, ExitReason, HostError, HostErrorCode, OpenedBy, OtherCogno, ProgramStatus,
    SessionInfo, SessionPlacement, SessionView, ShellProfile, Shown, StreamId, TerminalId,
    TerminalSize,
};
use crate::sync::lock;

/// The last version given out, for all sessions of this host. It starts at
/// the time the host started, in microseconds: a host that started again
/// gives out higher ones than it did before, for a window that kept its view.
static VERSIONS: LazyLock<AtomicU64> = LazyLock::new(|| {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_micros());
    AtomicU64::new(u64::try_from(now).unwrap_or(u64::MAX / 2))
});

fn next_version() -> u64 {
    VERSIONS.fetch_add(1, Ordering::Relaxed) + 1
}

struct SessionState {
    kept: KeptOutput,
    /// What the programs in the terminal report.
    programs: ProgramRecords,
    /// Who shows it now: its owner, or a Cogno on another machine.
    attached: Option<Attachment>,
    /// Who reads along while another one shows it: they get its output and
    /// its size, and nothing they do reaches the shell.
    watchers: Vec<Attachment>,
    /// The windows that read along, as whoever shows the session is told:
    /// also one that fell behind, which watches again at once. A window is
    /// taken off when it stops, attaches, leaves, or is stopped.
    readers: Vec<Reader>,
    /// The windows whoever shows the session stopped from reading along:
    /// one that fell behind just then may not start again. Forgotten when
    /// that one shows it no more.
    stopped: Vec<Owner>,
    owner: SessionOwner,
    /// The window of the side it belongs to that it was taken from: it may
    /// show it again once it is let go. Forgotten once that side shows it
    /// again, or that window is gone.
    returns_to: Option<Owner>,
    /// The windows that follow the session: they hear every change.
    followers: Vec<Follower>,
    /// The version of the last change (`next_version`).
    version: u64,
    /// Where it sits in the Cogno it belongs to, as that Cogno last said.
    placement: SessionPlacement,
    size: TerminalSize,
}

/// A window that reads along, and what its client is called.
#[derive(Clone, PartialEq, Eq)]
struct Reader {
    window: Owner,
    cogno: OtherCogno,
}

/// Who leaves: a window that closed, or a client that is gone with all its
/// windows.
#[derive(Debug, Clone)]
pub(crate) enum Departure {
    Window(Owner),
    Client(ClientId),
    /// A machine that is not paired any more.
    Machine(MachineId),
}

impl Departure {
    /// Whether `window` is the one that leaves, or one of the client that
    /// does.
    pub fn takes_along(&self, window: &Owner) -> bool {
        match self {
            Departure::Window(leaves) => window == leaves,
            Departure::Client(client) => window.client == *client,
            // Its clients leave with their connections.
            Departure::Machine(_) => false,
        }
    }

    /// Whether a session of `owner` ends. One that another machine started
    /// outlives that machine's windows and connections.
    fn ends(&self, owner: &SessionOwner) -> bool {
        match (owner, self) {
            (SessionOwner::Window(window), _) => self.takes_along(window),
            (SessionOwner::Machine(machine), Departure::Machine(leaves)) => machine == leaves,
            (SessionOwner::Machine(_), _) => false,
        }
    }
}

/// What a departure does to a session.
pub(crate) enum Left {
    /// The departing one neither owns nor shows the session; windows of it
    /// that read along are taken off, their streams ended.
    Untouched,
    /// The session ends with its owner.
    Ends,
    /// Who borrowed the session is gone: it goes on, attached to nobody,
    /// and the window it was taken from may show it again.
    LetGo,
}

/// What attaching did. Whoever follows the session, and the stream the new
/// window read along under, are told already.
pub(crate) struct AttachedNow {
    /// The session as the new client sees it.
    pub info: SessionInfo,
    /// The client that showed it before, if one did.
    #[cfg(test)]
    pub previous: Option<Attachment>,
    /// The window that read along until it attached now.
    #[cfg(test)]
    pub watched: Option<Attachment>,
}

/// What asking to read along did.
pub(crate) enum Watched {
    /// The window reads along now, in place of what it read along under
    /// before.
    Reading {
        info: Box<SessionInfo>,
        before: Option<Attachment>,
    },
    /// The window shows the session itself.
    ShowsItself,
    /// Whoever shows the session stopped the window from reading along.
    Stopped,
}

/// What became of a piece of output.
pub(crate) struct TakenIn {
    /// Who is to get it now.
    pub attachment: Option<Attachment>,
    /// What it said to the session.
    pub noticed: Vec<Noticed>,
}

pub(crate) struct SharedSession {
    terminal_id: TerminalId,
    /// What it was started with, for a client that attaches later.
    profile: ShellProfile,
    state: Mutex<SessionState>,
    /// The session has ended: nothing is kept or sent any more, and nobody
    /// can attach.
    closed: AtomicBool,
    /// The client attached, or 0 (client ids are never 0): readable while
    /// the lock is held for a replay.
    attached_client: AtomicU64,
}

impl SharedSession {
    pub fn new(
        terminal_id: TerminalId,
        profile: ShellProfile,
        owner: SessionOwner,
        size: TerminalSize,
        attachment: Option<Attachment>,
    ) -> Arc<Self> {
        let shared = Arc::new(Self {
            terminal_id,
            profile,
            state: Mutex::new(SessionState {
                kept: KeptOutput::new(size),
                programs: ProgramRecords::default(),
                attached: None,
                watchers: Vec::new(),
                readers: Vec::new(),
                stopped: Vec::new(),
                owner,
                returns_to: None,
                followers: Vec::new(),
                version: next_version(),
                placement: SessionPlacement::default(),
                size,
            }),
            closed: AtomicBool::new(false),
            attached_client: AtomicU64::new(0),
        });
        if let Some(attachment) = attachment {
            let mut state = shared.state();
            follow(&mut state, Follower::of_attachment(&attachment));
            shared.put_on(&mut state, attachment);
            // Its window hears from the start how it stands, as every
            // window that comes to follow a session does.
            shared.changed(&mut state);
        }
        shared
    }

    fn state(&self) -> MutexGuard<'_, SessionState> {
        lock(&self.state)
    }

    fn put_on(&self, state: &mut SessionState, attachment: Attachment) {
        self.attached_client
            .store(attachment.client.get(), Ordering::Release);
        state.attached = Some(attachment);
    }

    fn take_off(&self, state: &mut SessionState) -> Option<Attachment> {
        self.attached_client.store(0, Ordering::Release);
        state.stopped.clear();
        state.attached.take()
    }

    /// Whether the session belongs to `window` of `client`.
    pub fn is_owned_by(&self, client: &Client, window: &Owner) -> bool {
        match &self.state().owner {
            SessionOwner::Window(owner) => owner == window,
            SessionOwner::Machine(machine) => client.machine() == Some(machine),
        }
    }

    /// Whether the session ends when `window` of `client` closes its pane:
    /// it belongs to it - and, where it belongs to another machine, nobody
    /// else shows it.
    pub fn ends_with_pane(&self, client: &Client, window: &Owner) -> bool {
        let state = self.state();
        match &state.owner {
            SessionOwner::Window(owner) => owner == window,
            SessionOwner::Machine(machine) => {
                client.machine() == Some(machine)
                    && state
                        .attached
                        .as_ref()
                        .is_none_or(|attached| attached.owner() == *window)
            }
        }
    }

    /// The window that shows the session now, if any.
    pub fn shower(&self) -> Option<Owner> {
        self.state().attached.as_ref().map(Attachment::owner)
    }

    /// The client attached now, if any.
    pub fn attached_client(&self) -> Option<ClientId> {
        NonZeroU64::new(self.attached_client.load(Ordering::Acquire)).map(ClientId)
    }

    pub fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }

    /// The client of this machine it belongs to; none for one another machine
    /// started.
    pub fn owner_client(&self) -> Option<ClientId> {
        match &self.state().owner {
            SessionOwner::Window(owner) => Some(owner.client),
            SessionOwner::Machine(_) => None,
        }
    }

    #[cfg(test)]
    pub fn owner(&self) -> Option<Owner> {
        match &self.state().owner {
            SessionOwner::Window(owner) => Some(owner.clone()),
            SessionOwner::Machine(_) => None,
        }
    }

    /// What the attached client has not acknowledged yet.
    #[cfg(all(test, windows))]
    pub fn in_flight(&self) -> usize {
        self.state()
            .attached
            .as_ref()
            .map_or(0, Attachment::in_flight)
    }

    /// Keeps the next piece of output, gives it to who reads along, and says
    /// who else is to get it now, and what it said to the session.
    pub fn take_in(&self, bytes: &[u8]) -> TakenIn {
        let mut state = self.state();
        let noticed = state.kept.push(bytes);
        // Who reads along gets it at once, under the lock as a new size is:
        // both reach it in the order they came. One that falls behind gets
        // nothing more: it watches again, from what is kept.
        let (keeping, behind): (Vec<_>, Vec<_>) = std::mem::take(&mut state.watchers)
            .into_iter()
            .partition(|watcher| watcher.send_without_waiting(bytes));
        state.watchers = keeping;
        for watcher in behind {
            watcher.end();
        }
        TakenIn {
            attachment: state.attached.clone(),
            noticed,
        }
    }

    /// Lets `change` at what the programs in the terminal report. If that
    /// is another status now, the client that shows the session is told, if
    /// one does: the status and that client. Nothing for a session that has
    /// ended.
    pub fn change_status(
        &self,
        terminal_id: &TerminalId,
        change: impl FnOnce(&mut ProgramRecords) -> bool,
    ) -> Option<(ProgramStatus, Option<ClientId>)> {
        let mut state = self.state();
        if self.is_closed() || !change(&mut state.programs) {
            return None;
        }
        let status = status_of(&state, terminal_id);
        // Under the lock: the end of a replay sends the status as it is then.
        let shown_by = state.attached.as_ref().map(|attached| {
            attached.send_status(&status);
            attached.client
        });
        Some((status, shown_by))
    }

    /// What the programs in the terminal report, if anything.
    pub fn status(&self, terminal_id: &TerminalId) -> Option<ProgramStatus> {
        said_status(&self.state(), terminal_id)
    }

    /// Whether a program reported that may have left since.
    pub fn may_have_lost_its_program(&self) -> bool {
        self.state().programs.may_be_gone()
    }

    /// Attaches `attachment` and plays it what was kept: the output, then
    /// what the programs report. The replay happens under the lock, so the
    /// reader's next piece comes after it; sending only queues (`server`), so
    /// that is quick.
    ///
    /// Among the windows of this machine's app, the one that attaches owns the
    /// session from then on; everybody else borrows it. `None` for a session
    /// that has ended.
    ///
    /// Only between the side it belongs to and one that borrows it: while
    /// another borrows it, it is refused to everybody but that side. So whom
    /// a session was taken from is always the side it belongs to.
    ///
    /// The window follows the session from now on, and every window that
    /// follows it hears how it stands, under the lock.
    pub fn attach(
        &self,
        terminal_id: &TerminalId,
        attachment: Attachment,
    ) -> Result<AttachedNow, HostError> {
        let mut state = self.state();
        if self.is_closed() {
            return Err(HostError::session_not_found(terminal_id));
        }
        // A window that attaches again (it was reloaded) has not lost the
        // session to anybody. Another window of the same client takes it like
        // any other Cogno.
        let shower = attachment.owner();
        if let Some(borrower) = state.attached.as_ref().filter(|attached| {
            !attached.is_on_side_of(&state.owner)
                && attached.owner() != shower
                && !attachment.is_on_side_of(&state.owner)
        }) {
            return Err(HostError::new(
                HostErrorCode::Borrowed,
                match &borrower.client_name {
                    Some(name) => format!("{name} shows this shell now. Only the machine it belongs to can take it back."),
                    None => "Another Cogno shows this shell now. Only the machine it belongs to can take it back.".to_string(),
                },
            ));
        }
        let previous = self.take_off(&mut state);
        let watched = self
            .leave_reading(&mut state, |window| *window == shower)
            .pop();
        if let Some(watched) = &watched {
            watched.end();
        }
        if let Some(previous) = &previous {
            previous.end();
            // The side it belongs to gets it back once it is let go.
            if previous.owner() != shower && previous.is_on_side_of(&state.owner) {
                state.returns_to = Some(previous.owner());
            }
        }
        // Back on the side it belongs to, it waits for nobody.
        if attachment.is_on_side_of(&state.owner) {
            state.returns_to = None;
        }
        if attachment.machine.is_none() && matches!(state.owner, SessionOwner::Window(_)) {
            state.owner = SessionOwner::Window(shower);
        }
        attachment.replay(state.kept.replay());
        if let Some(status) = said_status(&state, terminal_id) {
            attachment.replay_status(status);
        }
        let client = attachment.client;
        let machine = attachment.machine.clone();
        follow(&mut state, Follower::of_attachment(&attachment));
        self.put_on(&mut state, attachment);
        self.changed(&mut state);
        Ok(AttachedNow {
            info: self.info_of(&state, terminal_id, client, machine.as_ref()),
            #[cfg(test)]
            previous,
            #[cfg(test)]
            watched,
        })
    }

    /// Lets `watcher` read along: plays it what was kept of the output, in
    /// the sizes it had, and from then on gives it what comes. Not what the
    /// programs report: whoever shows the session follows that. In place of
    /// what its window watched under before. `None` for a session that has
    /// ended.
    pub fn watch(&self, watcher: Attachment) -> Option<Watched> {
        let mut state = self.state();
        if self.is_closed() {
            return None;
        }
        let window = watcher.owner();
        if state
            .attached
            .as_ref()
            .is_some_and(|attached| attached.owner() == window)
        {
            return Some(Watched::ShowsItself);
        }
        if state.stopped.contains(&window) {
            return Some(Watched::Stopped);
        }
        let before = take_watcher(&mut state, &window);
        watcher.replay(state.kept.replay());
        let reader = Reader {
            window,
            cogno: watcher.cogno(),
        };
        follow(&mut state, Follower::of_attachment(&watcher));
        let (client, machine) = (watcher.client, watcher.machine.clone());
        state.watchers.push(watcher);
        if !state.readers.contains(&reader) {
            state.readers.retain(|known| known.window != reader.window);
            state.readers.push(reader);
            self.changed(&mut state);
        }
        let info = self.info_of(&state, &self.terminal_id, client, machine.as_ref());
        Some(Watched::Reading {
            info: Box::new(info),
            before,
        })
    }

    /// `window` reads along no more: what it read along under is returned.
    pub fn unwatch(&self, window: &Owner) -> Option<Attachment> {
        let mut state = self.state();
        let watcher = self
            .leave_reading(&mut state, |leaves| leaves == window)
            .pop();
        self.changed(&mut state);
        watcher
    }

    /// `follower`'s window follows the session from now on: how it stands
    /// now, for that window. `None` for a session that has ended.
    pub fn follow(&self, follower: Follower) -> Option<SessionView> {
        let mut state = self.state();
        if self.is_closed() {
            return None;
        }
        let view = self.view_of(&state, &follower.owner);
        follow(&mut state, follower);
        Some(view)
    }

    /// Whoever shows the session in `window` ends reading along: every
    /// window that does is taken off and told. False when `window` does not
    /// show it.
    pub fn stop_read_along(&self, window: &Owner) -> bool {
        let mut state = self.state();
        if state.attached.as_ref().map(Attachment::owner).as_ref() != Some(window) {
            return false;
        }
        // Every reader hears it in its view, also one that fell behind; the
        // streams end behind that.
        let stopped: Vec<Owner> = std::mem::take(&mut state.readers)
            .into_iter()
            .map(|reader| reader.window)
            .collect();
        state.stopped.extend(stopped);
        self.changed(&mut state);
        for watcher in std::mem::take(&mut state.watchers) {
            watcher.end();
        }
        true
    }

    /// `client`'s windows fall behind, as `take_in` lets them.
    #[cfg(test)]
    pub fn fall_behind(&self, client: ClientId) {
        let mut state = self.state();
        let (behind, keeping) = std::mem::take(&mut state.watchers)
            .into_iter()
            .partition(|watcher: &Attachment| watcher.client == client);
        state.watchers = keeping;
        for watcher in behind {
            watcher.end();
        }
    }

    /// How many read along under a stream now.
    #[cfg(test)]
    pub fn watching(&self) -> usize {
        self.state().watchers.len()
    }

    /// The pane of `window` is gone: it follows and reads along no more, and
    /// lets the session go if it showed it. Whether it showed it.
    pub fn pane_closed(&self, window: &Owner) -> bool {
        let mut state = self.state();
        state.followers.retain(|follower| follower.owner != *window);
        if state.returns_to.as_ref() == Some(window) {
            state.returns_to = None;
        }
        for watcher in self.leave_reading(&mut state, |leaves| leaves == window) {
            watcher.end();
        }
        let showed = state
            .attached
            .as_ref()
            .is_some_and(|attached| attached.owner() == *window);
        if showed {
            self.let_go(&mut state);
        }
        self.changed(&mut state);
        showed
    }

    /// Whoever shows the session lets it go: its stream ends. Who follows it
    /// hears that nobody shows it.
    fn let_go(&self, state: &mut SessionState) {
        if let Some(attachment) = self.take_off(state) {
            attachment.end();
        }
    }

    /// What `departure` does to this session.
    pub fn depart(&self, departure: &Departure) -> Left {
        let mut state = self.state();
        if departure.ends(&state.owner) {
            return Left::Ends;
        }
        // Nothing waits or follows any more on the departing one's behalf.
        if state
            .returns_to
            .as_ref()
            .is_some_and(|window| departure.takes_along(window))
        {
            state.returns_to = None;
        }
        state
            .followers
            .retain(|follower| !departure.takes_along(&follower.owner));
        let leaving = self.leave_reading(&mut state, |window| departure.takes_along(window));
        for watcher in &leaving {
            watcher.end();
        }
        let borrowed = state
            .attached
            .as_ref()
            .is_some_and(|attached| departure.takes_along(&attached.owner()));
        if borrowed {
            self.let_go(&mut state);
        }
        self.changed(&mut state);
        if borrowed {
            Left::LetGo
        } else {
            Left::Untouched
        }
    }

    /// The session ends: nothing is kept or sent any more, nobody can attach.
    /// Every window that follows it hears why, but those `knows` names; the
    /// streams end behind that.
    pub fn end(&self, reason: ExitReason, knows: impl Fn(&Owner) -> bool) {
        let mut state = self.state();
        self.closed.store(true, Ordering::Release);
        let attachment = self.take_off(&mut state);
        if let Some(attachment) = &attachment {
            attachment.stop();
        }
        let watchers = std::mem::take(&mut state.watchers);
        for watcher in &watchers {
            watcher.stop();
        }
        state.readers.clear();
        state.returns_to = None;
        state.followers.retain(|follower| !knows(&follower.owner));
        state.version = next_version();
        for follower in std::mem::take(&mut state.followers) {
            let mut view = self.view_of(&state, &follower.owner);
            view.ended = Some(reason);
            follower.tell(view);
        }
        for stream in attachment.iter().chain(&watchers) {
            stream.end();
        }
    }

    /// `client` has taken in output `seq` of `stream`. Only the client that
    /// shows the session paces it: a late ack from one that lost it must not
    /// hand its successor credit.
    pub fn acknowledge(&self, client: ClientId, stream: StreamId, seq: u32) {
        let state = self.state();
        let acknowledged = self.shown_under(&state, client, stream).or_else(|| {
            state
                .watchers
                .iter()
                .find(|watcher| watcher.client == client && watcher.stream() == stream)
        });
        if let Some(acknowledged) = acknowledged {
            acknowledged.acknowledge(seq);
        }
    }

    /// `client` has taken in what was played back to it under `stream`. The
    /// session's size, unless it was over already, or is no longer that
    /// client's.
    pub fn replayed(&self, client: ClientId, stream: StreamId) -> Option<TerminalSize> {
        let state = self.state();
        let attached = self.shown_under(&state, client, stream)?;
        attached.end_replay().then_some(state.size)
    }

    /// Whether `client` shows the session under `stream`.
    pub fn is_shown_under(&self, client: ClientId, stream: StreamId) -> bool {
        self.shown_under(&self.state(), client, stream).is_some()
    }

    fn shown_under<'a>(
        &self,
        state: &'a SessionState,
        client: ClientId,
        stream: StreamId,
    ) -> Option<&'a Attachment> {
        state
            .attached
            .as_ref()
            .filter(|attached| attached.client == client && attached.stream() == stream)
    }

    /// The windows `leaves` names read along no more: they count as readers
    /// no more, and what they read along under is returned.
    fn leave_reading(
        &self,
        state: &mut SessionState,
        leaves: impl Fn(&Owner) -> bool,
    ) -> Vec<Attachment> {
        let (leaving, staying) = std::mem::take(&mut state.watchers)
            .into_iter()
            .partition(|watcher| leaves(&watcher.owner()));
        state.watchers = staying;
        state.readers.retain(|reader| !leaves(&reader.window));
        leaving
    }

    /// The session changed: a new version, and every window that follows it
    /// hears how it stands now. Under the lock, so the versions reach each
    /// client in the order they were given out.
    fn changed(&self, state: &mut SessionState) {
        state.version = next_version();
        for follower in &state.followers {
            follower.tell(self.view_of(state, &follower.owner));
        }
    }

    /// How the session stands for `window`.
    fn view_of(&self, state: &SessionState, window: &Owner) -> SessionView {
        let shown = match &state.attached {
            Some(attached) if attached.owner() == *window => Shown::You,
            Some(attached) => Shown::Other {
                by: attached.cogno(),
                owner: attached.is_on_side_of(&state.owner),
            },
            None => Shown::Nobody {
                yours: state.returns_to.as_ref() == Some(window),
            },
        };
        SessionView {
            terminal_id: self.terminal_id.clone(),
            window: window.window.clone(),
            version: state.version,
            readers: if shown == Shown::You {
                state
                    .readers
                    .iter()
                    .map(|reader| reader.cogno.clone())
                    .collect()
            } else {
                Vec::new()
            },
            shown,
            stopped: state.stopped.contains(window),
            ended: None,
        }
    }

    /// Notes where the session sits; whether that is elsewhere than before.
    pub fn place(&self, placement: SessionPlacement) -> bool {
        let mut state = self.state();
        let before = std::mem::replace(&mut state.placement, placement);
        before != state.placement
    }

    /// The session has `size` now; who reads along hears it.
    pub fn resized(&self, size: TerminalSize) {
        let mut state = self.state();
        state.size = size;
        state.kept.resized(size);
        for watcher in &state.watchers {
            watcher.tell_resized(size);
        }
    }

    /// The session as `client` sees it.
    pub fn info(&self, terminal_id: &TerminalId, client: &Client) -> SessionInfo {
        self.info_of(&self.state(), terminal_id, client.id, client.machine())
    }

    fn info_of(
        &self,
        state: &SessionState,
        terminal_id: &TerminalId,
        client: ClientId,
        machine: Option<&MachineId>,
    ) -> SessionInfo {
        let attached = match &state.attached {
            None => Attached::Nowhere,
            Some(attachment) if attachment.client == client => Attached::ThisClient,
            Some(attachment) => Attached::OtherClient {
                by: attachment.cogno(),
                owner: match &state.owner {
                    SessionOwner::Window(owner) => attachment.client == owner.client,
                    SessionOwner::Machine(_) => attachment.is_of(&state.owner),
                },
            },
        };
        SessionInfo {
            terminal_id: terminal_id.clone(),
            placement: state.placement.clone(),
            profile: self.profile.clone(),
            size: state.size,
            attached,
            opened_by: match &state.owner {
                SessionOwner::Window(_) => None,
                SessionOwner::Machine(owner) => Some(OpenedBy {
                    machine: owner.to_string(),
                    by_you: machine == Some(owner),
                }),
            },
            version: state.version,
        }
    }
}

fn status_of(state: &SessionState, terminal_id: &TerminalId) -> ProgramStatus {
    ProgramStatus {
        terminal_id: terminal_id.clone(),
        records: state.programs.records(),
        running: state.programs.is_running(),
    }
}

/// The status, unless no program reports anything: then there is nothing to
/// tell a client that comes.
fn said_status(state: &SessionState, terminal_id: &TerminalId) -> Option<ProgramStatus> {
    Some(status_of(state, terminal_id)).filter(|status| !status.records.is_empty())
}

/// `follower`'s window follows the session, once.
fn follow(state: &mut SessionState, follower: Follower) {
    state
        .followers
        .retain(|known| known.owner != follower.owner);
    state.followers.push(follower);
}

/// Takes off what `window` reads along under, if anything.
fn take_watcher(state: &mut SessionState, window: &Owner) -> Option<Attachment> {
    let index = state
        .watchers
        .iter()
        .position(|watcher| watcher.owner() == *window)?;
    Some(state.watchers.remove(index))
}

#[cfg(test)]
mod sequences {
    //! Every sequence of what can happen to a session, up to a length, and
    //! long random ones, against a model of how it stands: after each step,
    //! the last view each window got - heard or answered, by version - is
    //! how the session stands for it, and a window that follows nothing
    //! hears nothing.

    use super::*;
    use crate::host::{EventSink, Origin};
    use crate::protocol::{Event, Reply, ShellType};
    use crate::sessions::test_support::{client_id, profile, SIZE};
    use crate::wire::Output;
    use std::collections::HashMap;

    #[derive(Default)]
    struct Heard(Mutex<Vec<SessionView>>);

    impl EventSink for Heard {
        fn event(&self, event: Event) {
            if let Event::PtySessionState { view } = event {
                self.0.lock().unwrap().push(*view);
            }
        }
        fn reply(&self, _id: u64, _reply: Reply) {}
        fn output(&self, _output: Output) -> bool {
            true
        }
    }

    #[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
    enum Win {
        Office,
        Office2,
        Laptop,
        Tablet,
    }

    const WINDOWS: [Win; 4] = [Win::Office, Win::Office2, Win::Laptop, Win::Tablet];
    const CLIENTS: [u64; 3] = [1, 2, 3];

    impl Win {
        fn client(self) -> u64 {
            match self {
                Win::Office | Win::Office2 => 1,
                Win::Laptop => 2,
                Win::Tablet => 3,
            }
        }
        fn label(self) -> &'static str {
            match self {
                Win::Office => "office",
                Win::Office2 => "office-2",
                Win::Laptop => "laptop",
                Win::Tablet => "tablet",
            }
        }
        fn name(self) -> Option<String> {
            match self {
                Win::Office | Win::Office2 => None,
                Win::Laptop => Some("laptop".to_string()),
                Win::Tablet => Some("tablet".to_string()),
            }
        }
        fn cogno(self) -> OtherCogno {
            OtherCogno {
                name: self.name(),
                machine: match self.client() {
                    1 => None,
                    id => Some(format!("machine-{id}")),
                },
            }
        }
        fn owner(self) -> Owner {
            Owner {
                client: client_id(self.client()),
                window: self.label().to_string(),
            }
        }
    }

    #[derive(Clone, Copy, Debug)]
    enum Step {
        Attach(Win),
        Watch(Win),
        Unwatch(Win),
        Stop(Win),
        Follow(Win),
        PaneClosed(Win),
        FallBehind(u64),
        Depart(u64),
        End,
    }

    fn steps() -> Vec<Step> {
        let mut steps = Vec::new();
        for window in WINDOWS {
            steps.extend([
                Step::Attach(window),
                Step::Watch(window),
                Step::Unwatch(window),
                Step::Stop(window),
                Step::Follow(window),
                Step::PaneClosed(window),
            ]);
        }
        for client in CLIENTS {
            steps.extend([Step::FallBehind(client), Step::Depart(client)]);
        }
        steps.push(Step::End);
        steps
    }

    /// How the session stands, kept apart from how it does it.
    struct Model {
        /// Whether the laptop's machine started it; else a window here did.
        of_the_laptop: bool,
        owner: Win,
        shower: Option<Win>,
        returns_to: Option<Win>,
        readers: Vec<Win>,
        stopped: Vec<Win>,
        followers: Vec<Win>,
        gone: Vec<u64>,
        ended: bool,
    }

    impl Model {
        fn on_owner_side(&self, window: Win) -> bool {
            if self.of_the_laptop {
                window == Win::Laptop
            } else {
                window.client() == 1
            }
        }

        fn follow(&mut self, window: Win) {
            if !self.followers.contains(&window) {
                self.followers.push(window);
            }
        }

        fn let_go(&mut self) {
            self.shower = None;
            self.stopped.clear();
        }

        fn view(&self, window: Win) -> (Shown, Vec<OtherCogno>, bool) {
            let shown = match self.shower {
                Some(shower) if shower == window => Shown::You,
                Some(shower) => Shown::Other {
                    by: shower.cogno(),
                    owner: self.on_owner_side(shower),
                },
                None => Shown::Nobody {
                    yours: self.returns_to == Some(window),
                },
            };
            let readers = if shown == Shown::You {
                self.readers.iter().map(|reader| reader.cogno()).collect()
            } else {
                Vec::new()
            };
            (shown, readers, self.stopped.contains(&window))
        }
    }

    struct World {
        clients: HashMap<u64, Client>,
        heard: HashMap<u64, Arc<Heard>>,
        shared: Arc<SharedSession>,
        model: Model,
        /// The last view each window got: heard, or answered when it asked.
        latest: HashMap<Win, SessionView>,
        /// How many views of each window were heard so far.
        seen: HashMap<Win, usize>,
        next_stream: u64,
        trace: Vec<Step>,
    }

    impl World {
        fn new(of_the_laptop: bool) -> Self {
            let mut clients = HashMap::new();
            let mut heard = HashMap::new();
            for id in CLIENTS {
                let sink = Arc::new(Heard::default());
                let origin = match id {
                    1 => Origin::ThisMachine,
                    _ => Origin::OtherMachine(format!("machine-{id}").into()),
                };
                clients.insert(
                    id,
                    Client {
                        id: client_id(id),
                        origin,
                        name: match id {
                            2 => Some("laptop".to_string()),
                            3 => Some("tablet".to_string()),
                            _ => None,
                        },
                        cogno: true,
                        sink: sink.clone(),
                    },
                );
                heard.insert(id, sink);
            }
            let starter = if of_the_laptop {
                Win::Laptop
            } else {
                Win::Office
            };
            let owner = if of_the_laptop {
                SessionOwner::Machine("machine-2".into())
            } else {
                SessionOwner::Window(starter.owner())
            };
            let shared = SharedSession::new(
                "t1".to_string(),
                profile(ShellType::Bash),
                owner,
                SIZE,
                Some(Attachment::new(
                    &clients[&starter.client()],
                    starter.label().to_string(),
                    StreamId(0),
                )),
            );
            let mut world = Self {
                clients,
                heard,
                shared,
                model: Model {
                    of_the_laptop,
                    owner: starter,
                    shower: Some(starter),
                    returns_to: None,
                    readers: Vec::new(),
                    stopped: Vec::new(),
                    followers: vec![starter],
                    gone: Vec::new(),
                    ended: false,
                },
                latest: HashMap::new(),
                seen: HashMap::new(),
                next_stream: 1,
                trace: Vec::new(),
            };
            world.check(&[]);
            world
        }

        fn attachment(&mut self, window: Win) -> Attachment {
            self.next_stream += 1;
            Attachment::new(
                &self.clients[&window.client()],
                window.label().to_string(),
                StreamId(self.next_stream),
            )
        }

        fn take(&mut self, step: Step) {
            let acting = match step {
                Step::Attach(window)
                | Step::Watch(window)
                | Step::Unwatch(window)
                | Step::Stop(window)
                | Step::Follow(window)
                | Step::PaneClosed(window) => Some(window.client()),
                Step::FallBehind(client) | Step::Depart(client) => Some(client),
                Step::End => None,
            };
            // A client that is gone asks nothing any more.
            if acting.is_some_and(|client| self.model.gone.contains(&client)) {
                return;
            }
            self.trace.push(step);
            let mut told_the_end: Vec<Win> = Vec::new();
            let model = &mut self.model;
            match step {
                Step::Attach(window) => {
                    let refused = model.ended
                        || model.shower.is_some_and(|shower| {
                            !model.on_owner_side(shower)
                                && shower != window
                                && !model.on_owner_side(window)
                        });
                    let attachment = self.attachment(window);
                    let attached = self.shared.attach(&"t1".to_string(), attachment);
                    let model = &mut self.model;
                    assert_eq!(attached.is_err(), refused, "{:?}", self.trace);
                    if !refused {
                        model.readers.retain(|reader| *reader != window);
                        if let Some(previous) = model.shower {
                            if previous != window && model.on_owner_side(previous) {
                                model.returns_to = Some(previous);
                            }
                        }
                        if model.on_owner_side(window) {
                            model.returns_to = None;
                        }
                        if !model.of_the_laptop && window.client() == 1 {
                            model.owner = window;
                        }
                        model.stopped.clear();
                        model.shower = Some(window);
                        model.follow(window);
                    }
                }
                Step::Watch(window) => {
                    let attachment = self.attachment(window);
                    let watched = self.shared.watch(attachment);
                    let model = &mut self.model;
                    let expected = if model.ended {
                        "none"
                    } else if model.shower == Some(window) {
                        "shows itself"
                    } else if model.stopped.contains(&window) {
                        "stopped"
                    } else {
                        "reading"
                    };
                    let got = match watched {
                        None => "none",
                        Some(Watched::ShowsItself) => "shows itself",
                        Some(Watched::Stopped) => "stopped",
                        Some(Watched::Reading { .. }) => "reading",
                    };
                    assert_eq!(got, expected, "{:?}", self.trace);
                    if expected == "reading" {
                        model.follow(window);
                        if !model.readers.contains(&window) {
                            model.readers.push(window);
                        }
                    }
                }
                Step::Unwatch(window) => {
                    self.shared.unwatch(&window.owner());
                    model.readers.retain(|reader| *reader != window);
                }
                Step::Stop(window) => {
                    let shows = model.shower == Some(window);
                    assert_eq!(
                        self.shared.stop_read_along(&window.owner()),
                        shows,
                        "{:?}",
                        self.trace
                    );
                    if shows {
                        for reader in std::mem::take(&mut model.readers) {
                            if !model.stopped.contains(&reader) {
                                model.stopped.push(reader);
                            }
                        }
                    }
                }
                Step::Follow(window) => {
                    let view = self.shared.follow(Follower::of(
                        &self.clients[&window.client()],
                        window.label().to_string(),
                    ));
                    let model = &mut self.model;
                    assert_eq!(view.is_none(), model.ended, "{:?}", self.trace);
                    if let Some(view) = view {
                        model.follow(window);
                        self.answered(window, view);
                    }
                }
                Step::PaneClosed(window) => {
                    let showed = self.shared.pane_closed(&window.owner());
                    assert_eq!(showed, model.shower == Some(window), "{:?}", self.trace);
                    model.followers.retain(|follower| *follower != window);
                    model.readers.retain(|reader| *reader != window);
                    if model.returns_to == Some(window) {
                        model.returns_to = None;
                    }
                    if showed {
                        model.let_go();
                    }
                }
                Step::FallBehind(client) => self.shared.fall_behind(client_id(client)),
                Step::Depart(client) => {
                    let departure = Departure::Client(client_id(client));
                    model.gone.push(client);
                    let left = self.shared.depart(&departure);
                    let model = &mut self.model;
                    let ends = !model.of_the_laptop && model.owner.client() == client;
                    if model.ended {
                        // Nothing to say about a session that ended.
                    } else if ends {
                        assert!(matches!(left, Left::Ends), "{:?}", self.trace);
                        self.shared
                            .end(ExitReason::KilledByAnotherClient, |window| {
                                departure.takes_along(window)
                            });
                        let model = &mut self.model;
                        told_the_end = model
                            .followers
                            .iter()
                            .copied()
                            .filter(|window| window.client() != client)
                            .collect();
                        end(model);
                    } else {
                        let shows = model.shower.is_some_and(|shower| shower.client() == client);
                        assert_eq!(matches!(left, Left::LetGo), shows, "{:?}", self.trace);
                        if model
                            .returns_to
                            .is_some_and(|window| window.client() == client)
                        {
                            model.returns_to = None;
                        }
                        model.followers.retain(|window| window.client() != client);
                        model.readers.retain(|window| window.client() != client);
                        if shows {
                            model.let_go();
                        }
                    }
                }
                Step::End => {
                    if !model.ended {
                        told_the_end = model.followers.clone();
                    }
                    self.shared
                        .end(ExitReason::KilledByAnotherClient, |_| false);
                    end(&mut self.model);
                }
            }
            self.check(&told_the_end);
        }

        /// A view the window got as an answer.
        fn answered(&mut self, window: Win, view: SessionView) {
            let newer = self
                .latest
                .get(&window)
                .is_none_or(|known| known.version < view.version);
            if newer {
                self.latest.insert(window, view);
            }
        }

        fn check(&mut self, told_the_end: &[Win]) {
            for window in WINDOWS {
                let heard: Vec<SessionView> = self.heard[&window.client()]
                    .0
                    .lock()
                    .unwrap()
                    .iter()
                    .filter(|view| view.window == window.label())
                    .cloned()
                    .collect();
                let seen = self.seen.get(&window).copied().unwrap_or(0);
                let new = &heard[seen..];
                for view in new {
                    assert!(
                        self.latest
                            .get(&window)
                            .is_none_or(|known| known.version < view.version),
                        "{window:?} heard an older view after a newer one: {:?}",
                        self.trace
                    );
                    self.latest.insert(window, view.clone());
                }
                self.seen.insert(window, heard.len());
                let follows = self.model.followers.contains(&window);
                let told = told_the_end.contains(&window);
                if !follows && !told {
                    assert!(
                        new.is_empty(),
                        "{window:?} follows nothing and heard {new:?}: {:?}",
                        self.trace
                    );
                    continue;
                }
                let latest = self.latest.get(&window).unwrap_or_else(|| {
                    panic!("{window:?} follows and heard nothing: {:?}", self.trace)
                });
                let (shown, readers, stopped) = self.model.view(window);
                assert_eq!(
                    (&latest.shown, &latest.readers, latest.stopped, latest.ended),
                    (
                        &shown,
                        &readers,
                        stopped,
                        told.then_some(ExitReason::KilledByAnotherClient)
                    ),
                    "{window:?} after {:?}",
                    self.trace
                );
                if told {
                    assert_eq!(new.len(), 1, "{window:?} after {:?}", self.trace);
                }
            }
        }
    }

    fn end(model: &mut Model) {
        model.ended = true;
        model.followers.clear();
        model.readers.clear();
        model.returns_to = None;
        model.let_go();
    }

    fn run(of_the_laptop: bool, sequence: &[Step]) {
        let mut world = World::new(of_the_laptop);
        for step in sequence {
            world.take(*step);
        }
    }

    #[test]
    fn every_short_sequence_leaves_each_window_with_how_the_session_stands() {
        let steps = steps();
        for of_the_laptop in [false, true] {
            for first in &steps {
                for second in &steps {
                    for third in &steps {
                        run(of_the_laptop, &[*first, *second, *third]);
                    }
                }
            }
        }
    }

    #[test]
    fn long_random_sequences_leave_each_window_with_how_the_session_stands() {
        let steps = steps();
        // A fixed seed: a failure names its sequence and comes again.
        let mut seed: u64 = 0x5eed_c06e;
        let mut next = move || {
            seed = seed
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (seed >> 33) as usize
        };
        for round in 0..4000 {
            let sequence: Vec<Step> = (0..40)
                .map(|_| {
                    let pick = next() % steps.len();
                    // The end only now and then, or nothing would last.
                    match steps[pick] {
                        Step::End | Step::Depart(_) if next() % 8 != 0 => Step::Follow(Win::Tablet),
                        step => step,
                    }
                })
                .collect();
            run(round % 2 == 1, &sequence);
        }
    }
}
