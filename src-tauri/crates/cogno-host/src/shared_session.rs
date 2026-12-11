//! What a session's threads and the requests about it share: what is kept
//! of its output, the window it belongs to, the client that shows it and
//! whom that one took it from. All of it under one lock, so that attaching,
//! detaching and ending decide in one step: two clients that attach at once
//! never leave the session belonging to one and attached to the other.
//!
//! A session belongs to a window of this machine's app and ends with it, or
//! to the paired machine that started it here. Everybody else borrows it:
//! shows the session, and when they let go or are gone, whom it belongs to
//! gets it back.

use std::num::NonZeroU64;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::attachment::{Attachment, Owner, SessionOwner, TakenFrom};
use crate::host::{Client, ClientId, MachineId};
use crate::kept_output::{KeptOutput, Noticed};
use crate::program_status::ProgramRecords;
use crate::protocol::{
    Attached, OpenedBy, ProgramStatus, SessionInfo, SessionPlacement, ShellProfile, StreamId,
    TerminalId, TerminalSize,
};
use crate::sync::lock;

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
    /// The windows that asked about reading along, each with the first
    /// stream it may still watch under: a watch under an earlier one was
    /// asked for before its last word, and only overtook that on its way.
    /// Forgotten when the window leaves.
    watches_from: Vec<(Owner, StreamId)>,
    owner: SessionOwner,
    /// Whom whoever shows it took it from, while that still matters.
    taken_from: Option<TakenFrom>,
    /// Where it sits in the Cogno it belongs to, as that Cogno last said.
    placement: SessionPlacement,
    size: TerminalSize,
}

/// A window that reads along, and what its client is called.
#[derive(Clone, PartialEq, Eq)]
struct Reader {
    window: Owner,
    name: Option<String>,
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
    /// The departing one neither owns nor shows the session.
    Untouched,
    /// The session ends with its owner.
    Ends,
    /// Who borrowed the session is gone: it goes on, attached to nobody,
    /// and whoever it was taken from may show it again.
    LetGo {
        attachment: Attachment,
        taken_from: Option<TakenFrom>,
        watchers: Vec<Attachment>,
    },
    /// Only windows that read along leave.
    StopsWatching(Vec<Attachment>),
}

/// What attaching did.
pub(crate) struct AttachedNow {
    /// The session as the new client sees it.
    pub info: SessionInfo,
    /// The client that showed it before, if one did.
    pub previous: Option<Attachment>,
    /// Whether it passed to another window; not when a window attaches again.
    pub passed_on: bool,
    /// The window that read along until it attached now.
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
    /// The window asked later already: to read along under a later stream,
    /// or to read along no more.
    Superseded,
}

/// What became of a piece of output.
pub(crate) struct TakenIn {
    /// Who is to get it now.
    pub attachment: Option<Attachment>,
    /// Who reads along.
    pub watchers: Vec<Attachment>,
    /// What it said to the session.
    pub noticed: Vec<Noticed>,
}

/// What ending took off the session.
pub(crate) struct Ended {
    pub attachment: Option<Attachment>,
    pub taken_from: Option<TakenFrom>,
    pub watchers: Vec<Attachment>,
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
                watches_from: Vec::new(),
                owner,
                taken_from: None,
                placement: SessionPlacement::default(),
                size,
            }),
            closed: AtomicBool::new(false),
            attached_client: AtomicU64::new(0),
        });
        if let Some(attachment) = attachment {
            let mut state = shared.state();
            shared.put_on(&mut state, attachment);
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

    /// Keeps the next piece of output and says who is to get it now, and
    /// what it said to the session.
    pub fn take_in(&self, bytes: &[u8]) -> TakenIn {
        let mut state = self.state();
        let noticed = state.kept.push(bytes);
        TakenIn {
            attachment: state.attached.clone(),
            watchers: state.watchers.clone(),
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
    pub fn attach(&self, terminal_id: &TerminalId, attachment: Attachment) -> Option<AttachedNow> {
        let mut state = self.state();
        if self.is_closed() {
            return None;
        }
        let previous = self.take_off(&mut state);
        if let Some(previous) = &previous {
            // Wakes the reader if it waits for the old client.
            previous.stop();
        }
        // A window that attaches again (it was reloaded) has not lost the
        // session to anybody. Another window of the same client takes it like
        // any other Cogno.
        let shower = attachment.owner();
        let watched = self
            .leave_reading(&mut state, |window| *window == shower)
            .pop();
        let passed_on = previous
            .as_ref()
            .is_some_and(|previous| previous.owner() != shower);
        if let Some(previous) = previous.as_ref().filter(|_| passed_on) {
            // The owner gets it back once it is let go. One that only
            // borrowed it does not: it goes back to whom that one took it
            // from.
            if previous.is_of(&state.owner) {
                state.taken_from = Some(TakenFrom::of(previous));
            }
        }
        // Whoever shows it waits for nothing.
        if state
            .taken_from
            .as_ref()
            .is_some_and(|taken_from| taken_from.owner == shower)
        {
            state.taken_from = None;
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
        // It comes to a session that others may read along already.
        if !state.readers.is_empty() {
            attachment.tell_read_along_by(&self.terminal_id, names_of(&state.readers));
        }
        self.put_on(&mut state, attachment);
        Some(AttachedNow {
            info: self.info_of(&state, terminal_id, client, machine.as_ref()),
            previous,
            passed_on,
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
        if !may_watch_from(&mut state, &window, watcher.stream()) {
            return Some(Watched::Superseded);
        }
        if state.stopped.contains(&window) {
            return Some(Watched::Stopped);
        }
        let before = take_watcher(&mut state, &window);
        watcher.replay(state.kept.replay());
        let info = self.info_of(
            &state,
            &self.terminal_id,
            watcher.client,
            watcher.machine.as_ref(),
        );
        let reader = Reader {
            window,
            name: watcher.client_name.clone(),
        };
        state.watchers.push(watcher);
        if !state.readers.contains(&reader) {
            self.change_readers(&mut state, |readers| {
                readers.retain(|known| known.window != reader.window);
                readers.push(reader);
            });
        }
        Some(Watched::Reading {
            info: Box::new(info),
            before,
        })
    }

    /// `window` reads along no more, under no stream before `before`: what
    /// it read along under is returned.
    pub fn unwatch(&self, window: &Owner, before: StreamId) -> Option<Attachment> {
        let mut state = self.state();
        may_watch_from(&mut state, window, before);
        self.leave_reading(&mut state, |leaves| leaves == window)
            .pop()
    }

    /// Whoever shows the session in `window` ends reading along: every
    /// window that does is taken off and told. False when `window` does not
    /// show it.
    pub fn stop_read_along(&self, window: &Owner) -> bool {
        let mut state = self.state();
        if state.attached.as_ref().map(Attachment::owner).as_ref() != Some(window) {
            return false;
        }
        for watcher in std::mem::take(&mut state.watchers) {
            watcher.end_read_along();
        }
        // A window that fell behind has no stream to be told through: it
        // hears when it watches again.
        let stopped: Vec<Owner> = state
            .readers
            .iter()
            .map(|reader| reader.window.clone())
            .collect();
        state.stopped.extend(stopped);
        self.change_readers(&mut state, Vec::clear);
        true
    }

    /// Takes off `watcher`, if it still reads along: it fell behind. Its
    /// window still counts as reading along: it watches again at once.
    pub fn stop_watching(&self, watcher: &Attachment) -> bool {
        let mut state = self.state();
        let before = state.watchers.len();
        state.watchers.retain(|watching| !watching.is_same(watcher));
        before != state.watchers.len()
    }

    /// Detaches `window`, if it is the one that shows the session, and takes
    /// off whom the session was taken from: that one may show it again.
    pub fn detach(&self, window: &Owner) -> Option<(Attachment, Option<TakenFrom>)> {
        let mut state = self.state();
        for watcher in self.leave_reading(&mut state, |leaves| leaves == window) {
            watcher.end();
        }
        if state.attached.as_ref()?.owner() != *window {
            return None;
        }
        let attachment = self.take_off(&mut state)?;
        Some((attachment, state.taken_from.take()))
    }

    /// What `departure` does to this session.
    pub fn depart(&self, departure: &Departure) -> Left {
        let mut state = self.state();
        if departure.ends(&state.owner) {
            return Left::Ends;
        }
        // Nothing waits for a session any more on the departing one's behalf.
        if state
            .taken_from
            .as_ref()
            .is_some_and(|taken_from| departure.takes_along(&taken_from.owner))
        {
            state.taken_from = None;
        }
        state
            .watches_from
            .retain(|(window, _)| !departure.takes_along(window));
        let leaving = self.leave_reading(&mut state, |window| departure.takes_along(window));
        let borrowed = state
            .attached
            .as_ref()
            .is_some_and(|attached| departure.takes_along(&attached.owner()));
        if !borrowed {
            return if leaving.is_empty() {
                Left::Untouched
            } else {
                Left::StopsWatching(leaving)
            };
        }
        match self.take_off(&mut state) {
            Some(attachment) => Left::LetGo {
                attachment,
                taken_from: state.taken_from.take(),
                watchers: leaving,
            },
            None => Left::StopsWatching(leaving),
        }
    }

    /// The session ends: nothing is kept or sent any more, nobody can attach,
    /// and what was attached or waiting is taken off for the caller to tell.
    pub fn end(&self) -> Ended {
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
        Ended {
            attachment,
            taken_from: state.taken_from.take(),
            watchers,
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
        self.change_readers(state, |readers| {
            readers.retain(|reader| !leaves(&reader.window))
        });
        leaving
    }

    /// Changes who reads along; whoever shows the session is told, if that
    /// changed anything.
    fn change_readers(&self, state: &mut SessionState, change: impl FnOnce(&mut Vec<Reader>)) {
        let before = state.readers.clone();
        change(&mut state.readers);
        if state.readers == before {
            return;
        }
        if let Some(attached) = &state.attached {
            attached.tell_read_along_by(&self.terminal_id, names_of(&state.readers));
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
                by: attachment.client_name.clone(),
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

fn names_of(readers: &[Reader]) -> Vec<Option<String>> {
    readers.iter().map(|reader| reader.name.clone()).collect()
}

/// Takes off what `window` reads along under, if anything.
/// Whether `window` may still watch under `stream`, which it asked about
/// now: not if it asked later already. If it may, it watches under no
/// earlier one from now on.
fn may_watch_from(state: &mut SessionState, window: &Owner, stream: StreamId) -> bool {
    match state
        .watches_from
        .iter_mut()
        .find(|(known, _)| known == window)
    {
        Some((_, from)) if stream < *from => false,
        Some((_, from)) => {
            *from = stream;
            true
        }
        None => {
            state.watches_from.push((window.clone(), stream));
            true
        }
    }
}

fn take_watcher(state: &mut SessionState, window: &Owner) -> Option<Attachment> {
    let index = state
        .watchers
        .iter()
        .position(|watcher| watcher.owner() == *window)?;
    Some(state.watchers.remove(index))
}
