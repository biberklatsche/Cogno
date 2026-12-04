//! A client that shows a session, and the windows sessions belong to.

use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use crate::flow_control::FlowControl;
use crate::host::{Client, ClientId, EventSink, MachineId};
use crate::kept_output::ReplayPiece;
use crate::protocol::{AgentHook, Event, ExitReason, StreamId, TerminalId, WindowLabel};
use crate::sync::lock;
use crate::wire::{Output, Replayed};

/// Whom a session belongs to, and ends with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum SessionOwner {
    /// A window of this machine's app.
    Window(Owner),
    /// The paired machine that started it here, whichever connection it has.
    Machine(MachineId),
}

/// A window of a client: who shows a session, or whom it belongs to. Two
/// clients may name their windows alike.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct Owner {
    pub client: ClientId,
    pub window: WindowLabel,
}

/// A window of a client that shows a session: where its output goes, under
/// which stream, and how much of it the client has not taken in yet.
#[derive(Clone)]
pub(crate) struct Attachment {
    pub client: ClientId,
    pub window: WindowLabel,
    /// The machine the client is on; none for this one.
    pub machine: Option<MachineId>,
    /// What the client calls itself, for another client it takes the session
    /// from.
    pub client_name: Option<String>,
    stream: StreamId,
    sink: Arc<dyn EventSink>,
    /// One per attachment; its `Arc` is the attachment's identity.
    flow: Arc<FlowControl>,
    next_seq: Arc<AtomicU32>,
    /// What waits until the client has taken in the replay.
    after_replay: Arc<Mutex<Option<AfterReplay>>>,
}

/// What the agent's hooks said before the client attached, held back until
/// the client has taken in the replayed output: parsing that output, the
/// client goes through every command that ended back then, and a hook that
/// came first would end with them.
struct AfterReplay {
    /// The sequence number of the replay's last piece; its acknowledgement
    /// says that the client has taken the replay in.
    through: u32,
    hooks: Vec<AgentHook>,
}

impl Attachment {
    pub fn new(client: &Client, window: WindowLabel, stream: StreamId) -> Self {
        Self::with_flow(client, window, stream, FlowControl::new())
    }

    pub fn with_flow(
        client: &Client,
        window: WindowLabel,
        stream: StreamId,
        flow: FlowControl,
    ) -> Self {
        Self {
            client: client.id,
            window,
            machine: client.machine().cloned(),
            client_name: client.name.clone(),
            stream,
            sink: client.sink.clone(),
            flow: Arc::new(flow),
            next_seq: Arc::new(AtomicU32::new(0)),
            after_replay: Arc::new(Mutex::new(None)),
        }
    }

    pub fn stream(&self) -> StreamId {
        self.stream
    }

    /// The window that shows the session.
    pub fn owner(&self) -> Owner {
        Owner {
            client: self.client,
            window: self.window.clone(),
        }
    }

    /// Whether the session belongs to whom it is shown by.
    pub fn is_of(&self, owner: &SessionOwner) -> bool {
        match owner {
            SessionOwner::Window(window) => *window == self.owner(),
            SessionOwner::Machine(machine) => self.machine.as_ref() == Some(machine),
        }
    }

    /// Sends what the shell wrote, counted against the flow control: waits
    /// for the client while it is behind. Nothing once the attachment is
    /// over: closed, or the client is gone.
    pub fn send(&self, bytes: &[u8]) {
        let seq = self.next_seq.load(Ordering::Relaxed);
        if self.flow.acquire(seq, bytes.len()) {
            self.deliver(seq, bytes.to_vec(), None);
        }
    }

    /// Plays back what was kept, each piece in its size, then what the
    /// agent's hooks said, once the client has taken that in. Not counted:
    /// no more is kept than a client may be behind anyway, and waiting for
    /// its acknowledgement would hold the session the acknowledgement needs.
    pub fn replay(&self, pieces: Vec<ReplayPiece>, hooks: Vec<AgentHook>) {
        let count = pieces.len();
        let first = self.next_seq.load(Ordering::Relaxed);
        // Before the pieces go out: the acknowledgement may come at once.
        *lock(&self.after_replay) = Some(AfterReplay {
            through: first.wrapping_add(count.saturating_sub(1) as u32),
            hooks,
        });
        for (index, piece) in pieces.into_iter().enumerate() {
            let replayed = Replayed {
                size: piece.size,
                last: index + 1 == count,
            };
            let seq = self.next_seq.load(Ordering::Relaxed);
            if !self.deliver(seq, piece.bytes, Some(replayed)) {
                return;
            }
        }
    }

    /// What the agent's hooks said and still waits is kept no longer.
    pub fn forget_hooks(&self) {
        if let Some(waiting) = lock(&self.after_replay).as_mut() {
            waiting.hooks.clear();
        }
    }

    fn send_replayed(&self, hooks: Vec<AgentHook>) {
        for hook in hooks {
            self.sink.event(Event::AgentHook {
                hook,
                replayed: true,
            });
        }
    }

    /// Sends the held hooks, if any. Called under their lock (the sink only
    /// queues): what they say comes before anything newer, also when an ack
    /// releases them on another thread.
    fn send_held(&self, waiting: &mut AfterReplay) {
        self.send_replayed(std::mem::take(&mut waiting.hooks));
    }

    fn deliver(&self, seq: u32, bytes: Vec<u8>, replayed: Option<Replayed>) -> bool {
        let delivered = self.sink.output(Output {
            stream: self.stream,
            seq,
            bytes,
            replayed,
        });
        if delivered {
            self.next_seq.store(seq.wrapping_add(1), Ordering::Relaxed);
        }
        delivered
    }

    /// The client has taken in everything up to and including `seq`; the
    /// replay among it releases the hooks held back for it. Whether that is
    /// now the whole replay, for the first time.
    pub fn acknowledge(&self, seq: u32) -> bool {
        self.flow.ack_through(seq);
        let mut waiting = lock(&self.after_replay);
        match waiting.take_if(|waiting| seq >= waiting.through) {
            Some(mut done) => {
                self.send_held(&mut done);
                true
            }
            None => false,
        }
    }

    /// Wakes the reader if it waits for this client, and lets it send no more.
    pub fn stop(&self) {
        self.flow.close();
    }

    /// Nothing more comes under this stream: the client is told.
    pub fn end(&self) {
        self.stop();
        self.sink.event(Event::PtyStreamEnded {
            stream: self.stream,
        });
    }

    /// Passes on what the agent in the session's terminal just said through
    /// its hook.
    pub fn send_hook(&self, hook: AgentHook) {
        // Held ones are older: they come first.
        let mut waiting = lock(&self.after_replay);
        if let Some(waiting) = waiting.as_mut() {
            self.send_held(waiting);
        }
        self.sink.agent_hook(&hook);
    }

    /// Tells the client that the session ended.
    pub fn tell_exit(&self, terminal_id: &str, reason: ExitReason) {
        self.sink.event(Event::PtyExit {
            terminal_id: terminal_id.to_string(),
            window: self.window.clone(),
            reason,
        });
    }

    /// Tells the client that `taker` took the session of its window.
    pub fn tell_taken_over(&self, terminal_id: &str, taker: Option<String>) {
        self.sink.event(Event::PtyTakenOver {
            terminal_id: terminal_id.to_string(),
            window: self.window.clone(),
            by: taker,
        });
    }

    #[cfg(test)]
    pub fn sent_pieces(&self) -> u32 {
        self.next_seq.load(Ordering::Relaxed)
    }

    #[cfg(all(test, windows))]
    pub fn in_flight(&self) -> usize {
        self.flow.in_flight()
    }
}

/// Who showed a session until another client took it over: told when that
/// one lets it go, so it can show the session again.
pub(crate) struct TakenFrom {
    pub owner: Owner,
    sink: Arc<dyn EventSink>,
}

impl TakenFrom {
    pub fn of(showed: &Attachment) -> Self {
        Self {
            owner: showed.owner(),
            sink: showed.sink.clone(),
        }
    }

    /// The pane that waits for the session learns that it will not come back.
    pub fn tell_exit(self, terminal_id: &TerminalId, reason: ExitReason) {
        self.sink.event(Event::PtyExit {
            terminal_id: terminal_id.clone(),
            window: self.owner.window,
            reason,
        });
    }

    pub fn tell_handed_back(self, terminal_id: &TerminalId) {
        self.sink.event(Event::PtyHandedBack {
            terminal_id: terminal_id.clone(),
            window: self.owner.window,
        });
    }
}
