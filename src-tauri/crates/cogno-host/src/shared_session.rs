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
use crate::kept_hooks::KeptHooks;
use crate::kept_output::KeptOutput;
use crate::protocol::{
    AgentHook, Attached, OpenedBy, SessionInfo, SessionPlacement, ShellProfile, StreamId,
    TerminalId, TerminalSize,
};
use crate::sync::lock;

struct SessionState {
    kept: KeptOutput,
    /// What the agent in the terminal last said through its hooks.
    hooks: KeptHooks,
    /// Whether another program than the shell was in front when a hook came:
    /// an agent that is the shell's own process never leaves it.
    agent_in_front: bool,
    /// Who shows it now: its owner, or a Cogno on another machine.
    attached: Option<Attachment>,
    owner: SessionOwner,
    /// Whom whoever shows it took it from, while that still matters.
    taken_from: Option<TakenFrom>,
    /// Where it sits in the Cogno it belongs to, as that Cogno last said.
    placement: SessionPlacement,
    size: TerminalSize,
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
    },
}

/// What attaching did.
pub(crate) struct AttachedNow {
    /// The session as the new client sees it.
    pub info: SessionInfo,
    /// The client that showed it before, if one did.
    pub previous: Option<Attachment>,
    /// Whether it passed to another window; not when a window attaches again.
    pub passed_on: bool,
}

/// What ending took off the session.
pub(crate) struct Ended {
    pub attachment: Option<Attachment>,
    pub taken_from: Option<TakenFrom>,
}

pub(crate) struct SharedSession {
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
        profile: ShellProfile,
        owner: SessionOwner,
        size: TerminalSize,
        attachment: Option<Attachment>,
    ) -> Arc<Self> {
        let shared = Arc::new(Self {
            profile,
            state: Mutex::new(SessionState {
                kept: KeptOutput::new(size),
                hooks: KeptHooks::default(),
                agent_in_front: false,
                attached: None,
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

    /// Keeps the next piece of output and says who is to get it now.
    pub fn take_in(&self, bytes: &[u8]) -> Option<Attachment> {
        let mut state = self.state();
        state.kept.push(bytes);
        state.attached.clone()
    }

    /// Keeps what an agent's hook said and passes it on to the client that
    /// shows the session, if one does: that client. Nobody for a session that
    /// has ended. `other_in_front`: another program than the
    /// shell is.
    pub fn take_hook(&self, hook: &AgentHook, other_in_front: bool) -> Option<ClientId> {
        let mut state = self.state();
        if self.is_closed() {
            return None;
        }
        state.hooks.keep(hook);
        state.agent_in_front |= other_in_front;
        // Under the lock: the end of a replay sends the kept ones, this among them.
        let attached = state.attached.as_ref()?;
        attached.send_hook(hook);
        Some(attached.client)
    }

    /// What the agent's hooks said, oldest first.
    pub fn kept_hooks(&self) -> Vec<AgentHook> {
        self.state().hooks.iter().cloned().collect()
    }

    /// Whether an agent said something that is kept, and was seen at work:
    /// with another program than the shell in front.
    pub fn had_an_agent_in_front(&self) -> bool {
        let state = self.state();
        state.agent_in_front && !state.hooks.is_empty()
    }

    /// The agent is gone: what its hooks said is kept no longer. Whether
    /// there was anything.
    pub fn forget_hooks(&self) -> bool {
        let mut state = self.state();
        let any = !state.hooks.is_empty();
        state.hooks = KeptHooks::default();
        state.agent_in_front = false;
        any
    }

    /// Attaches `attachment` and plays it what was kept: the output, then
    /// what the agent's hooks said. The replay happens under the lock, so the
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
        // Without anything to take in first, what the hooks said comes at once.
        if !attachment.replay(state.kept.replay()) {
            attachment.send_kept_hooks(state.hooks.iter().cloned());
        }
        let client = attachment.client;
        let machine = attachment.machine.clone();
        self.put_on(&mut state, attachment);
        Some(AttachedNow {
            info: self.info_of(&state, terminal_id, client, machine.as_ref()),
            previous,
            passed_on,
        })
    }

    /// Detaches `window`, if it is the one that shows the session, and takes
    /// off whom the session was taken from: that one may show it again.
    pub fn detach(&self, window: &Owner) -> Option<(Attachment, Option<TakenFrom>)> {
        let mut state = self.state();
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
        let borrowed = state
            .attached
            .as_ref()
            .is_some_and(|attached| departure.takes_along(&attached.owner()));
        if !borrowed {
            return Left::Untouched;
        }
        match self.take_off(&mut state) {
            Some(attachment) => Left::LetGo {
                attachment,
                taken_from: state.taken_from.take(),
            },
            None => Left::Untouched,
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
        Ended {
            attachment,
            taken_from: state.taken_from.take(),
        }
    }

    /// `client` has taken in output `seq` of `stream`. Only the client that
    /// shows the session paces it: a late ack from one that lost it must not
    /// hand its successor credit.
    pub fn acknowledge(&self, client: ClientId, stream: StreamId, seq: u32) {
        // A client that does not show the session does not wait for the lock.
        if self.attached_client() != Some(client) {
            return;
        }
        if let Some(attached) = self.shown_under(&self.state(), client, stream) {
            attached.acknowledge(seq);
        }
    }

    /// `client` has taken in what was played back to it under `stream`: what
    /// the hooks said comes now. The session's size, unless it was over
    /// already, or is no longer that client's.
    pub fn replayed(&self, client: ClientId, stream: StreamId) -> Option<TerminalSize> {
        let state = self.state();
        let attached = self.shown_under(&state, client, stream)?;
        if !attached.end_replay() {
            return None;
        }
        attached.send_kept_hooks(state.hooks.iter().cloned());
        Some(state.size)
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

    /// Notes where the session sits; whether that is elsewhere than before.
    pub fn place(&self, placement: SessionPlacement) -> bool {
        let mut state = self.state();
        let before = std::mem::replace(&mut state.placement, placement);
        before != state.placement
    }

    pub fn resized(&self, size: TerminalSize) {
        let mut state = self.state();
        state.size = size;
        state.kept.resized(size);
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
