//! One client of a host behind a byte stream: hellos first, then requests
//! come in and replies and events go out (`wire`). The stream's end is the
//! client's end.

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};

use crate::host::{Client, ClientId, EventSink, Host, Origin};
use crate::protocol::{Event, HostError, HostErrorCode, ProgramStatus, Reply, Request, TerminalId};
use crate::sync::lock;
use crate::wire::{self, ClientFrame, ClientMessage, HostMessage, Output};

/// How much may wait for a client in all. Output is paced by the client's
/// acknowledgements, answers and events by nothing: a client that asks and
/// does not read, or acknowledges what it never took, is this far behind
/// and then served no more. The host's memory is not its clients' to fill.
const MAX_QUEUED_BYTES: usize = 64 * 1024 * 1024;
/// How many requests of one client that may take a while are answered at
/// once, each on a thread of its own. Further ones are answered on the
/// reading thread: the client then waits, it is not refused.
const MAX_REQUESTS_AT_ONCE: usize = 16;

/// What waits to be written to a client.
enum Queued {
    /// A message as its frame.
    Frame(Vec<u8>),
    /// What the programs in this terminal report, as `waiting_status` has
    /// it by then.
    StatusOf(TerminalId),
}

/// What the programs report that has not gone out yet: for each terminal the
/// latest, and whether it is no news (`Event::ProgramStatus`).
type WaitingStatus = Arc<Mutex<HashMap<TerminalId, (ProgramStatus, bool)>>>;

/// What goes to the client, written by a thread of its own: whoever sends
/// only queues, so a client that is slow to read never holds up the host -
/// not its sessions' readers, not another client's requests.
struct ClientWriter {
    sender: mpsc::Sender<Queued>,
    queued_bytes: Arc<AtomicUsize>,
    /// Output waits for acknowledgements, what programs report does not, and
    /// whatever writes to a terminal can report. So of each terminal only
    /// the latest waits: a client that is slow to read misses what was
    /// replaced meanwhile and nothing else, however much is reported.
    waiting_status: WaitingStatus,
    /// Nothing goes to the client any more: it could not be written to, or
    /// it fell too far behind.
    closed: Arc<AtomicBool>,
}

impl ClientWriter {
    /// Starts the thread that writes to `output`. It ends when the client
    /// can no longer be written to, or when nothing can send any more.
    fn start<W: Write + Send + 'static>(mut output: W) -> Self {
        let (sender, queued) = mpsc::channel::<Queued>();
        let queued_bytes = Arc::new(AtomicUsize::new(0));
        let waiting_status = WaitingStatus::default();
        let closed = Arc::new(AtomicBool::new(false));
        {
            let queued_bytes = queued_bytes.clone();
            let waiting_status = waiting_status.clone();
            let closed = closed.clone();
            std::thread::spawn(move || {
                for queued in queued {
                    let (frame, counted) = match queued {
                        Queued::Frame(frame) => {
                            let counted = frame.len();
                            (frame, counted)
                        }
                        Queued::StatusOf(terminal_id) => {
                            let Some((status, replayed)) =
                                lock(&waiting_status).remove(&terminal_id)
                            else {
                                continue;
                            };
                            let event = Event::ProgramStatus { status, replayed };
                            let mut frame = Vec::new();
                            if wire::write_host_message(&mut frame, HostMessage::Event(event))
                                .is_err()
                            {
                                continue;
                            }
                            (frame, 0)
                        }
                    };
                    if closed.load(Ordering::Acquire)
                        || output.write_all(&frame).is_err()
                        || output.flush().is_err()
                    {
                        closed.store(true, Ordering::Release);
                        return;
                    }
                    queued_bytes.fetch_sub(counted, Ordering::AcqRel);
                }
            });
        }
        Self {
            sender,
            queued_bytes,
            waiting_status,
            closed,
        }
    }

    /// False when the client is gone.
    fn send(&self, message: HostMessage) -> bool {
        if self.is_closed() {
            return false;
        }
        let mut frame = Vec::new();
        if let Err(error) = wire::write_host_message(&mut frame, message) {
            log::warn!(target: "host", "a message to a client could not be written: {error}");
            return self.close();
        }
        let bytes = frame.len();
        if self.queued_bytes.fetch_add(bytes, Ordering::AcqRel) + bytes > MAX_QUEUED_BYTES {
            log::warn!(target: "host", "a client is too far behind: it is served no more");
            return self.close();
        }
        self.sender.send(Queued::Frame(frame)).is_ok() || self.close()
    }

    /// Always false: what `send` says from now on.
    fn close(&self) -> bool {
        self.closed.store(true, Ordering::Release);
        false
    }

    fn is_closed(&self) -> bool {
        self.closed.load(Ordering::Acquire)
    }
}

impl EventSink for ClientWriter {
    fn event(&self, event: Event) {
        self.send(HostMessage::Event(event));
    }

    fn program_status(&self, status: ProgramStatus, replayed: bool) {
        if self.is_closed() {
            return;
        }
        let terminal_id = status.terminal_id.clone();
        let waited = {
            let mut waiting = lock(&self.waiting_status);
            // News stays news, whatever replaces it.
            let news = waiting
                .get(&terminal_id)
                .is_some_and(|(_, replayed)| !replayed);
            waiting
                .insert(terminal_id.clone(), (status, replayed && !news))
                .is_some()
        };
        if !waited && self.sender.send(Queued::StatusOf(terminal_id)).is_err() {
            self.close();
        }
    }

    fn reply(&self, id: u64, reply: Reply) {
        self.send(HostMessage::Reply { id, reply });
    }

    fn output(&self, output: Output) -> bool {
        self.send(HostMessage::Output(output))
    }
}

/// Serves one client of `host`, come from `origin`, until `input` ends: its
/// sessions end with it, the ones it borrowed go back (`Host::client_gone`).
pub(crate) fn serve_client<W: Write + Send + 'static>(
    host: &Arc<Host>,
    client_id: ClientId,
    origin: Origin,
    mut input: impl Read,
    mut output: W,
) -> io::Result<()> {
    wire::write_host_hello(&mut output)?;
    let hello = wire::read_client_hello(&mut input)?;
    // The client checks the versions the same way and hangs up itself; a
    // client that does not is not talked to either.
    if wire::check_versions(hello.protocol, hello.oldest).is_err() {
        return Ok(());
    }
    let writer = Arc::new(ClientWriter::start(output));
    let client = Client {
        id: client_id,
        origin,
        name: hello.name,
        cogno: hello.cogno,
        sink: writer.clone(),
    };
    // Also when handling a request panics on this thread: the client's
    // sessions must not stay attached to a client nobody serves.
    let _gone = ClientGone {
        host,
        client: client_id,
    };
    host.client_came(&client);
    let answering = Arc::new(AtomicUsize::new(0));

    loop {
        // Who takes no answers gets none, and is not listened to either.
        if writer.is_closed() {
            return Ok(());
        }
        let message = match wire::read_client_message(&mut input)? {
            Some(ClientFrame::Message(message)) => message,
            Some(ClientFrame::Unreadable { id, reason }) => {
                match id {
                    Some(id) => writer.reply(
                        id,
                        Err(HostError::new(
                            HostErrorCode::InvalidRequest,
                            format!("The request could not be read: {reason}"),
                        )),
                    ),
                    None => log::warn!(target: "host", "a post could not be read: {reason}"),
                }
                continue;
            }
            None => return Ok(()),
        };
        let (id, request) = match message {
            // Answered once another client did; asking only passes it on.
            ClientMessage::Request {
                id,
                request: Request::Ask { to, question },
            } => {
                host.ask(&client, id, to, question);
                continue;
            }
            // Answered once the process ended, on a thread of its own.
            ClientMessage::Request {
                id,
                request: Request::Run { terminal_id, run },
            } => {
                host.run(&client, id, terminal_id, *run);
                continue;
            }
            ClientMessage::Request { id, request } => (Some(id), request),
            ClientMessage::Post { request } => (None, request),
        };
        let may_block = request.may_block();
        let apart = may_block && answering.fetch_add(1, Ordering::AcqRel) < MAX_REQUESTS_AT_ONCE;
        if may_block && !apart {
            answering.fetch_sub(1, Ordering::AcqRel);
        }
        let answer = {
            let host = host.clone();
            let client = client.clone();
            let writer = writer.clone();
            let answering = answering.clone();
            move || {
                // Also when handling it panics.
                let _answered = apart.then(|| Answered(answering));
                let reply = host.handle(&client, request);
                match id {
                    Some(id) => writer.reply(id, reply),
                    None => {
                        if let Err(error) = reply {
                            // Nobody waits for it; a typed key that crossed a
                            // takeover is no news.
                            log::debug!(target: "host", "a posted request failed: {error}");
                        }
                    }
                }
            }
        };
        if apart {
            // Off the reading thread: the other sessions' input and
            // acknowledgements must not wait for it.
            std::thread::spawn(answer);
        } else {
            answer();
        }
    }
}

/// One of the requests that are answered at once is answered.
struct Answered(Arc<AtomicUsize>);

impl Drop for Answered {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Tells the host that its client is gone when serving it ends, however it
/// ends.
struct ClientGone<'a> {
    host: &'a Host,
    client: ClientId,
}

impl Drop for ClientGone<'_> {
    fn drop(&mut self) {
        self.host.client_gone(self.client);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::StreamId;

    /// A client that reads nothing: every write waits until the test ends.
    struct NeverRead(mpsc::Receiver<()>);

    impl Write for NeverRead {
        fn write(&mut self, _: &[u8]) -> io::Result<usize> {
            let _ = self.0.recv();
            Err(io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_client_that_reads_nothing_is_served_no_more_once_too_much_waits_for_it() {
        let (_until_the_end, end) = mpsc::channel();
        let writer = ClientWriter::start(NeverRead(end));
        let piece = || Output {
            stream: StreamId(1),
            seq: 0,
            bytes: vec![0; 1024 * 1024],
            replayed: None,
        };

        let taken = (0..MAX_QUEUED_BYTES / (1024 * 1024) + 1)
            .take_while(|_| writer.output(piece()))
            .count();

        assert!(taken < MAX_QUEUED_BYTES / (1024 * 1024) + 1);
        assert!(writer.is_closed());
        assert!(!writer.output(piece()));
    }

    /// A client that reads nothing until it is let, and then everything.
    struct ReadsLater {
        let_read: mpsc::Receiver<()>,
        reads: bool,
        read: Arc<Mutex<Vec<u8>>>,
    }

    impl Write for ReadsLater {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if !self.reads {
                let _ = self.let_read.recv();
                self.reads = true;
            }
            lock(&self.read).extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    fn status(terminal_id: &str, progress: u8) -> ProgramStatus {
        use crate::protocol::{ProgramRecord, ProgramState};
        ProgramStatus {
            terminal_id: terminal_id.to_string(),
            records: vec![ProgramRecord {
                id: String::new(),
                state: ProgramState::Working,
                blocked_on: None,
                progress: Some(progress),
                app: None,
                title: None,
                msg: None,
            }],
            running: true,
        }
    }

    #[test]
    fn a_client_that_is_slow_to_read_gets_of_each_terminal_only_what_is_reported_last() {
        let (let_read, waits) = mpsc::channel();
        let read = Arc::new(Mutex::new(Vec::new()));
        let writer = ClientWriter::start(ReadsLater {
            let_read: waits,
            reads: false,
            read: read.clone(),
        });
        // The client is busy with this one.
        writer.event(Event::SessionsChanged);

        for progress in 0..100 {
            writer.program_status(status("t1", progress), false);
        }
        // News stays news, whatever replaces it.
        writer.program_status(status("t1", 100), true);
        writer.program_status(status("t2", 7), true);
        let_read.send(()).unwrap();

        let mut events = Vec::new();
        let started = std::time::Instant::now();
        while events.len() < 3 {
            assert!(started.elapsed() < std::time::Duration::from_secs(10));
            std::thread::sleep(std::time::Duration::from_millis(20));
            let read = lock(&read).clone();
            let mut rest = &read[..];
            events.clear();
            while let Ok(Some(HostMessage::Event(event))) = wire::read_host_message(&mut rest) {
                events.push(event);
            }
        }
        let on_the_wire = |event: &Event| serde_json::to_string(event).unwrap();
        let expected = [
            Event::SessionsChanged,
            Event::ProgramStatus {
                status: status("t1", 100),
                replayed: false,
            },
            Event::ProgramStatus {
                status: status("t2", 7),
                replayed: true,
            },
        ];
        assert_eq!(
            events.iter().map(on_the_wire).collect::<Vec<_>>(),
            expected.iter().map(on_the_wire).collect::<Vec<_>>()
        );
    }
}
