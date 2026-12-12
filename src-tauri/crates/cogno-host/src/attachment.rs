//! A client that shows a session, and the windows sessions belong to.

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Arc;

use crate::flow_control::FlowControl;
use crate::host::{Client, ClientId, EventSink, MachineId};
use crate::kept_output::ReplayPiece;
use crate::protocol::{
    Event, ExitReason, ProgramStatus, StreamId, TerminalId, TerminalSize, WindowLabel,
};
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
    /// Whether the client is still taking in what was played back to it.
    replaying: Arc<AtomicBool>,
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
            replaying: Arc::new(AtomicBool::new(false)),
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

    /// Whether `other` is this very attachment, not only of the same window.
    #[cfg(test)]
    pub fn is_same(&self, other: &Attachment) -> bool {
        Arc::ptr_eq(&self.flow, &other.flow)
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

    /// Sends what the shell wrote to a client that reads along, without ever
    /// waiting for it: false once it is behind, or the attachment is over.
    /// Then it gets nothing more, and is to be taken off.
    pub fn send_without_waiting(&self, bytes: &[u8]) -> bool {
        let seq = self.next_seq.load(Ordering::Relaxed);
        self.flow.try_acquire(seq, bytes.len()) && self.deliver(seq, bytes.to_vec(), None)
    }

    /// Tells a client that reads along the size the session has now.
    pub fn tell_resized(&self, size: TerminalSize) {
        self.sink.event(Event::PtyWatchedResized {
            stream: self.stream,
            size,
        });
    }

    /// Plays back what was kept, each piece in its size. Not counted: no more
    /// is kept than a client may be behind anyway, and waiting for its
    /// acknowledgement would hold the session the acknowledgement needs.
    pub fn replay(&self, pieces: Vec<ReplayPiece>) {
        let count = pieces.len();
        self.replaying.store(count > 0, Ordering::Release);
        for (index, piece) in pieces.into_iter().enumerate() {
            let replayed = Replayed {
                size: piece.size,
                last: index + 1 == count,
            };
            let seq = self.next_seq.load(Ordering::Relaxed);
            if !self.deliver(seq, piece.bytes, Some(replayed)) {
                // The client never takes it in: nothing is to wait for it.
                self.replaying.store(false, Ordering::Release);
                return;
            }
        }
    }

    /// The client took in what was played back; whether it was still doing
    /// so.
    pub fn end_replay(&self) -> bool {
        self.replaying.swap(false, Ordering::AcqRel)
    }

    /// What the programs in the session report, as it is: to a client that
    /// attached, not as news.
    pub fn replay_status(&self, status: ProgramStatus) {
        self.sink.program_status(status, true);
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

    /// The client has taken in everything up to and including `seq`.
    pub fn acknowledge(&self, seq: u32) {
        self.flow.ack_through(seq);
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

    /// Whoever showed the session ended reading along: nothing more comes,
    /// and the client is not to watch again by itself.
    pub fn end_read_along(&self) {
        self.stop();
        self.sink.event(Event::PtyReadAlongStopped {
            stream: self.stream,
        });
    }

    /// Tells the client that shows the session who reads it along.
    pub fn tell_read_along_by(&self, terminal_id: &str, readers: Vec<Option<String>>) {
        self.sink.event(Event::PtyReadAlongBy {
            terminal_id: terminal_id.to_string(),
            window: self.window.clone(),
            readers,
        });
    }

    /// What the programs in the session report now.
    pub fn send_status(&self, status: &ProgramStatus) {
        self.sink.program_status(status.clone(), false);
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
