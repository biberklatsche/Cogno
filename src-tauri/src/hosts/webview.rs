//! What the hosts report, delivered to the webview: a session's output over
//! its channel, events to the window they concern, what the programs in a
//! terminal report; what a host passes on to be answered goes to
//! `questions`.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use cogno_host::protocol::{Event, ExitReason, StreamId, TerminalSize, WindowLabel};
use cogno_host::sync::lock;
use cogno_host::wire::{Output, Replayed};
use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager};

use super::questions;
use super::routes::TerminalRoutes;
use crate::commands::window_registry::WindowRegistry;
use crate::host_connection::{Answers, HostEvents};
use crate::program_status::{ProgramStatusMessage, PROGRAM_STATUS_EVENT};

/// Largest framed chunk ever handed to the webview channel in one message.
///
/// Root cause found by direct correlation (per-send logging of size vs. what
/// the frontend reported lost): Tauri delivers small raw channel payloads via
/// a synchronous, reliable `webview.eval()`; payloads whose framed size
/// crosses roughly 1 KiB instead go through an async fetch against a
/// `ChannelDataIpcQueue`, which silently drops messages under conditions this
/// investigation could not further characterize (a known class of issue -
/// see e.g. tauri-apps/tauri#10546 - not something this codebase controls).
/// PTY reads land suspiciously often at exactly the OS's PTY buffering
/// granularity (1024 bytes), which combined with the 4-byte seq header
/// crossed that boundary on nearly every chunk `top` produced - explaining
/// losses that persisted no matter how send concurrency/pacing was tuned.
/// Every chunk is now kept comfortably under the boundary so it always takes
/// the reliable path; this alone eliminated 100% of observed drops.
const MAX_CHUNK_LEN: usize = 900;

/// Every chunk starts with its sequence number (u32, little endian). The
/// webview restores order from it and acknowledges by it, so a chunk lost in
/// transit costs that chunk, not the session.
const CHUNK_HEADER_LEN: usize = 4;
/// Behind it: what the chunk is (one byte). One that is played back goes on
/// with its size (columns and rows, u16, little endian).
const CHUNK_LIVE: u8 = 0;
const CHUNK_REPLAYED: u8 = 1;
/// The last one that is played back.
const CHUNK_REPLAYED_LAST: u8 = 2;
/// No output: the session read along has this size now (columns and rows,
/// u16, little endian).
const CHUNK_RESIZED: u8 = 3;
/// Sequence numbers wrap; one is at or before another within this distance.
const HALF_SEQ_RANGE: u32 = 1 << 31;

/// The events of one terminal, as `<name>:<terminal id>`.
pub const PTY_EXIT_EVENT: &str = "pty-exit";
pub const PTY_HANDED_BACK_EVENT: &str = "pty-handed-back";
pub const PTY_TAKEN_OVER_EVENT: &str = "pty-taken-over";
/// The window reads the terminal along no more: it fell behind, or the
/// connection ended. It may watch again.
pub const PTY_WATCH_ENDED_EVENT: &str = "pty-watch-ended";
/// To the window that shows a terminal: who reads it along.
pub const PTY_READ_ALONG_BY_EVENT: &str = "pty-read-along-by";
/// The window reads the terminal along no more: whoever shows it stopped
/// that. It does not watch again by itself.
pub const PTY_READ_ALONG_STOPPED_EVENT: &str = "pty-read-along-stopped";
/// To every window: how far the connection to a machine is changed.
pub const HOST_CONNECTIONS_CHANGED_EVENT: &str = "host-connections-changed";
/// To every window: the sessions of a host are others than were read; with
/// the host's id, none for this machine's.
const HOST_SESSIONS_CHANGED_EVENT: &str = "host-sessions-changed";

fn terminal_event(name: &str, terminal_id: &str) -> String {
    format!("{name}:{terminal_id}")
}

/// Why a terminal of this app ended, as the webview receives it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TerminalExit {
    Exited {
        code: i32,
    },
    KilledByAnotherClient,
    PtyFailed,
    /// The connection to the host broke; the shell may run on there.
    ConnectionLost,
    /// The user hung up on the host; the shell runs on there.
    HungUp,
}

impl From<ExitReason> for TerminalExit {
    fn from(reason: ExitReason) -> Self {
        match reason {
            ExitReason::Exited { code } => TerminalExit::Exited { code },
            ExitReason::KilledByAnotherClient => TerminalExit::KilledByAnotherClient,
            // A reason of a later host: ended, and not by the shell itself.
            ExitReason::PtyFailed | ExitReason::Unknown => TerminalExit::PtyFailed,
        }
    }
}

#[derive(Clone, Serialize)]
struct ExitPayload {
    reason: TerminalExit,
}

#[derive(Clone, Serialize)]
struct TakenOverPayload {
    by: Option<String>,
}

#[derive(Clone, Serialize)]
struct ReadAlongByPayload {
    readers: Vec<Option<String>>,
}

/// A session's output on its way to the webview.
struct Stream {
    /// The host it comes from; `None` for this machine's. Another one's
    /// output under its id is not taken.
    host: Option<String>,
    channel: Channel<InvokeResponseBody>,
    /// The sequence number of the next chunk.
    next_chunk: u32,
    /// The host's pieces not yet acknowledged, oldest first: the last chunk
    /// each was cut into, and its own sequence number.
    pieces: VecDeque<(u32, u32)>,
}

/// The webview channel of every session whose output is still coming.
#[derive(Default)]
pub struct Streams {
    next: AtomicU64,
    open: Mutex<HashMap<StreamId, Stream>>,
}

impl Streams {
    pub fn open(&self, host: Option<String>, channel: Channel<InvokeResponseBody>) -> StreamId {
        let stream = StreamId(self.next.fetch_add(1, Ordering::Relaxed));
        lock(&self.open).insert(
            stream,
            Stream {
                host,
                channel,
                next_chunk: 0,
                pieces: VecDeque::new(),
            },
        );
        stream
    }

    pub fn close(&self, stream: StreamId) {
        lock(&self.open).remove(&stream);
    }

    /// The session read along under `stream` of `host` has `size` now: said
    /// in its order with the output.
    fn resized(&self, host: Option<&str>, stream: StreamId, size: TerminalSize) {
        let (channel, chunk) = {
            let mut open = lock(&self.open);
            let Some(stream) = open
                .get_mut(&stream)
                .filter(|stream| stream.host.as_deref() == host)
            else {
                return;
            };
            let mut chunk = Vec::with_capacity(CHUNK_HEADER_LEN + 5);
            chunk.extend_from_slice(&stream.next_chunk.to_le_bytes());
            chunk.push(CHUNK_RESIZED);
            chunk.extend_from_slice(&size.cols.to_le_bytes());
            chunk.extend_from_slice(&size.rows.to_le_bytes());
            stream.next_chunk = stream.next_chunk.wrapping_add(1);
            (stream.channel.clone(), chunk)
        };
        let _ = channel.send(InvokeResponseBody::Raw(chunk));
    }

    /// `host` says that its stream ended.
    fn ended(&self, host: Option<&str>, stream: StreamId) {
        lock(&self.open).retain(|id, open| *id != stream || open.host.as_deref() != host);
    }

    /// Cuts a piece of output of `host` into chunks the webview takes reliably and
    /// sends them; nothing once the stream is closed. A webview that is gone
    /// takes nothing: its window's end closes the stream.
    fn deliver(&self, host: Option<&str>, output: Output) {
        let (channel, chunks) = {
            let mut open = lock(&self.open);
            let Some(stream) = open
                .get_mut(&output.stream)
                .filter(|stream| stream.host.as_deref() == host)
            else {
                return;
            };
            let mut parts: Vec<&[u8]> = output.bytes.chunks(MAX_CHUNK_LEN).collect();
            if parts.is_empty() {
                // A replayed piece says its size, also without output.
                parts.push(&[]);
            }
            let last = parts.len() - 1;
            let chunks: Vec<Vec<u8>> = parts
                .into_iter()
                .enumerate()
                .map(|(index, chunk)| {
                    let replayed = output.replayed.map(|replayed| Replayed {
                        last: replayed.last && index == last,
                        ..replayed
                    });
                    let framed = frame_chunk(stream.next_chunk, replayed, chunk);
                    stream.next_chunk = stream.next_chunk.wrapping_add(1);
                    framed
                })
                .collect();
            stream
                .pieces
                .push_back((stream.next_chunk.wrapping_sub(1), output.seq));
            (stream.channel.clone(), chunks)
        };
        // Sent outside the lock: one slow webview must not hold up the
        // output of the other sessions.
        for chunk in chunks {
            if channel.send(InvokeResponseBody::Raw(chunk)).is_err() {
                return;
            }
        }
    }

    /// The webview took in every chunk up to and including `chunk`: the
    /// host's sequence number this acknowledges, if it completes a piece.
    /// `channel` is the one the webview took the chunks through: an ack of
    /// an earlier open of the terminal, late, counts for nothing.
    pub fn acknowledged(&self, stream: StreamId, channel: u32, chunk: u32) -> Option<u32> {
        let mut open = lock(&self.open);
        let stream = open
            .get_mut(&stream)
            .filter(|open| open.channel.id() == channel)?;
        let pieces = &mut stream.pieces;
        let mut through = None;
        while let Some(&(last_chunk, seq)) = pieces.front() {
            // Wrapping: the piece's last chunk is at or before `chunk`.
            if chunk.wrapping_sub(last_chunk) >= HALF_SEQ_RANGE {
                break;
            }
            pieces.pop_front();
            through = Some(seq);
        }
        through
    }
}

fn frame_chunk(seq: u32, replayed: Option<Replayed>, data: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(CHUNK_HEADER_LEN + 5 + data.len());
    frame.extend_from_slice(&seq.to_le_bytes());
    match replayed {
        None => frame.push(CHUNK_LIVE),
        Some(Replayed { size, last }) => {
            frame.push(if last {
                CHUNK_REPLAYED_LAST
            } else {
                CHUNK_REPLAYED
            });
            frame.extend_from_slice(&size.cols.to_le_bytes());
            frame.extend_from_slice(&size.rows.to_le_bytes());
        }
    }
    frame.extend_from_slice(data);
    frame
}

/// Where what the hosts report goes: each through its `EventsOf`.
pub struct WebviewEvents {
    app: AppHandle,
    pub streams: Streams,
    routes: Arc<TerminalRoutes>,
}

/// Which window hears what the programs in a terminal report.
pub(super) enum StatusWindow {
    /// Of this machine: the one with the terminal's pane.
    One(WindowLabel),
    /// Of another machine: every window, they all follow it.
    All,
    /// A terminal of this machine no window has a pane of.
    None,
}

/// The window for what `host` (this machine's when `None`) says the programs
/// in `terminal_id` report.
pub(super) fn status_window(
    routes: &TerminalRoutes,
    host: Option<&str>,
    terminal_id: &str,
) -> StatusWindow {
    match (host, routes.pane_window(terminal_id)) {
        // It shows in every window, with a pane or without.
        (Some(_), _) => StatusWindow::All,
        (None, Some(window)) => StatusWindow::One(window),
        (None, None) => StatusWindow::None,
    }
}

impl WebviewEvents {
    pub fn new(app: AppHandle, routes: Arc<TerminalRoutes>) -> Self {
        Self {
            app,
            streams: Streams::default(),
            routes,
        }
    }

    /// Where what `host` (this machine's when `None`) reports goes.
    pub fn of(self: &Arc<Self>, host: Option<String>) -> Arc<EventsOf> {
        Arc::new(EventsOf {
            host,
            webview: self.clone(),
        })
    }

    /// Tells `window` that it reads the terminal along no more.
    pub fn watch_ended(&self, window: &str, terminal_id: &str) {
        let _ = self.app.emit_to(
            window,
            &terminal_event(PTY_WATCH_ENDED_EVENT, terminal_id),
            (),
        );
    }

    /// Tells `window` that its terminal ended.
    pub fn exit(&self, window: &str, terminal_id: &str, reason: TerminalExit) {
        let _ = self.app.emit_to(
            window,
            &terminal_event(PTY_EXIT_EVENT, terminal_id),
            ExitPayload { reason },
        );
    }
}

/// What one host reports. Another machine's is taken about that machine's
/// own terminals alone, and asks for nothing of this machine.
pub struct EventsOf {
    /// The host on another machine; `None` for this machine's.
    host: Option<String>,
    webview: Arc<WebviewEvents>,
}

/// The terminal an event is about, if it is about one.
fn terminal_of(event: &Event) -> Option<&str> {
    match event {
        Event::PtyExit { terminal_id, .. }
        | Event::PtyHandedBack { terminal_id, .. }
        | Event::PtyTakenOver { terminal_id, .. }
        | Event::PtyReadAlongBy { terminal_id, .. } => Some(terminal_id),
        Event::ProgramStatus { status, .. } => Some(&status.terminal_id),
        // Streams and questions are judged where they are taken.
        Event::PtyStreamEnded { .. }
        | Event::PtyReadAlongStopped { .. }
        | Event::PtyWatchedResized { .. }
        | Event::SessionsChanged
        | Event::StatusShared { .. }
        | Event::ProfilesOffered { .. }
        | Event::Asked { .. }
        | Event::Unknown => None,
    }
}

impl HostEvents for EventsOf {
    fn event(&self, event: Event, answers: &Answers) {
        let host = self.host.as_deref();
        if terminal_of(&event).is_some_and(|id| !self.webview.routes.may_report(host, id)) {
            log::warn!(target: "host", "a host reports about a terminal of another one; ignored");
            return;
        }
        self.webview.take(host, event, answers);
    }

    fn output(&self, output: Output) {
        self.webview.streams.deliver(self.host.as_deref(), output);
    }
}

impl WebviewEvents {
    /// Every window hears `message`; the last focused one notifies of it.
    fn tell_all_windows(&self, message: ProgramStatusMessage) {
        let focused = self.app.state::<WindowRegistry>().last_focused();
        for label in self.app.webview_windows().into_keys() {
            let notifies = focused.as_ref().is_none_or(|focused| *focused == label);
            let message = ProgramStatusMessage {
                quiet: message.quiet || !notifies,
                ..message.clone()
            };
            let _ = self.app.emit_to(label, PROGRAM_STATUS_EVENT, message);
        }
    }

    /// Takes in what `host` reports.
    fn take(&self, host: Option<&str>, event: Event, answers: &Answers) {
        match event {
            Event::PtyStreamEnded { stream } => {
                self.streams.ended(host, stream);
                let watched = self.routes.end_watch(stream);
                match watched {
                    Some((terminal_id, watch)) if watch.host.as_deref() == host => {
                        self.watch_ended(&watch.window, &terminal_id);
                    }
                    // Of another host: not this one's to end.
                    Some((terminal_id, watch)) => {
                        self.routes.watch(&terminal_id, watch);
                    }
                    None => {}
                }
            }
            Event::PtyWatchedResized { stream, size } => self.streams.resized(host, stream, size),
            Event::PtyReadAlongStopped { stream } => {
                self.streams.ended(host, stream);
                let watched = self.routes.end_watch(stream);
                match watched {
                    Some((terminal_id, watch)) if watch.host.as_deref() == host => {
                        let _ = self.app.emit_to(
                            watch.window.as_str(),
                            &terminal_event(PTY_READ_ALONG_STOPPED_EVENT, &terminal_id),
                            (),
                        );
                    }
                    // Of another host: not this one's to end.
                    Some((terminal_id, watch)) => {
                        self.routes.watch(&terminal_id, watch);
                    }
                    None => {}
                }
            }
            Event::PtyReadAlongBy {
                terminal_id,
                window,
                readers,
            } => {
                let _ = self.app.emit_to(
                    window.as_str(),
                    &terminal_event(PTY_READ_ALONG_BY_EVENT, &terminal_id),
                    ReadAlongByPayload { readers },
                );
            }
            Event::PtyExit {
                terminal_id,
                window,
                reason,
            } => {
                self.routes.remove(&terminal_id);
                self.exit(&window, &terminal_id, reason.into());
            }
            // The Cogno that took the session let it go: the window that
            // showed it before may show it again.
            Event::PtyHandedBack {
                terminal_id,
                window,
            } => {
                let _ = self.app.emit_to(
                    window.as_str(),
                    &terminal_event(PTY_HANDED_BACK_EVENT, &terminal_id),
                    (),
                );
            }
            // Another Cogno shows the session now: it is not this window's
            // any more, and the window is told.
            Event::PtyTakenOver {
                terminal_id,
                window,
                by,
            } => {
                self.routes.lost_to_another(&terminal_id, &window);
                let _ = self.app.emit_to(
                    window.as_str(),
                    &terminal_event(PTY_TAKEN_OVER_EVENT, &terminal_id),
                    TakenOverPayload { by },
                );
            }
            Event::SessionsChanged => {
                let _ = self.app.emit(HOST_SESSIONS_CHANGED_EVENT, host);
            }
            Event::ProgramStatus { status, replayed } => {
                match status_window(&self.routes, host, &status.terminal_id) {
                    StatusWindow::One(window) => {
                        let message = ProgramStatusMessage::of(status, replayed, None);
                        let _ = self.app.emit_to(window, PROGRAM_STATUS_EVENT, message);
                    }
                    StatusWindow::All => self.tell_all_windows(ProgramStatusMessage::of(
                        status,
                        replayed,
                        host.map(str::to_string),
                    )),
                    StatusWindow::None => {}
                }
            }
            Event::StatusShared { shared } => {
                if let Some(host) = host {
                    self.app
                        .state::<super::HostState>()
                        .status_shared(host, shared);
                }
            }
            Event::ProfilesOffered { mut names, default } => {
                if let Some(host) = host {
                    names.sort_by_key(|name| Some(name) != default.as_ref());
                    self.app
                        .state::<super::HostState>()
                        .profiles_offered(host, names);
                }
            }
            Event::Asked {
                relay,
                to,
                question,
            } => {
                questions::answer(&self.app, host, relay, to, &question, answers);
            }
            // Something a later host reports: nothing here to do with it.
            Event::Unknown => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_status_goes_to_the_pane_of_this_machine_s_terminal_and_of_another_machine_to_every_window()
    {
        let routes = TerminalRoutes::default();
        for (id, host) in [("local", None), ("remote", Some("office".to_string()))] {
            let route = super::super::routes::Route {
                host,
                connection: 1,
                window: "second".into(),
                stream: StreamId(1),
            };
            routes.register(&id.to_string(), route).unwrap().commit();
        }
        let window = |host, id| match status_window(&routes, host, id) {
            StatusWindow::One(window) => window,
            StatusWindow::All => "all".into(),
            StatusWindow::None => "none".into(),
        };

        assert_eq!(window(None, "local"), "second");
        // It shows in every window, also where no pane has it.
        assert_eq!(window(Some("office"), "remote"), "all");
        assert_eq!(window(Some("office"), "other"), "all");
        assert_eq!(window(None, "nowhere"), "none");
    }

    /// A stream whose pieces were cut into these many chunks each.
    fn delivered(pieces: &[usize]) -> (Streams, StreamId, u32) {
        let streams = Streams::default();
        let stream = StreamId(7);
        let mut entry = Stream {
            host: None,
            channel: Channel::new(|_| Ok(())),
            next_chunk: 0,
            pieces: VecDeque::new(),
        };
        for (seq, chunks) in pieces.iter().enumerate() {
            entry.next_chunk += *chunks as u32;
            entry.pieces.push_back((entry.next_chunk - 1, seq as u32));
        }
        let channel = entry.channel.id();
        lock(&streams.open).insert(stream, entry);
        (streams, stream, channel)
    }

    #[test]
    fn a_piece_is_acknowledged_to_the_host_once_its_last_chunk_is() {
        // Pieces 0, 1, 2 of 3, 1 and 2 chunks: chunks 0-2, 3, 4-5.
        let (streams, stream, channel) = delivered(&[3, 1, 2]);

        assert_eq!(streams.acknowledged(stream, channel, 1), None);
        assert_eq!(streams.acknowledged(stream, channel, 3), Some(1));
        // Chunks the webview skipped (lost in transit) are covered too.
        assert_eq!(streams.acknowledged(stream, channel, 9), Some(2));
        assert_eq!(streams.acknowledged(stream, channel, 9), None);
    }

    #[test]
    fn an_ack_through_another_channel_counts_for_nothing() {
        let (streams, stream, channel) = delivered(&[3, 1, 2]);

        // Late, from an earlier open of the same terminal.
        assert_eq!(
            streams.acknowledged(stream, channel.wrapping_add(1), 9),
            None
        );
        assert_eq!(streams.acknowledged(stream, channel, 9), Some(2));
    }

    #[test]
    fn a_stream_takes_the_output_and_the_end_of_its_own_host_alone() {
        let streams = Streams::default();
        let sent = Arc::new(AtomicU64::new(0));
        let counting = sent.clone();
        let channel = Channel::new(move |_| {
            counting.fetch_add(1, Ordering::Relaxed);
            Ok(())
        });
        let stream = streams.open(Some("office".to_string()), channel);
        let piece = || Output {
            stream,
            seq: 0,
            bytes: b"hi".to_vec(),
            replayed: None,
        };

        streams.deliver(None, piece());
        streams.deliver(Some("other"), piece());
        streams.ended(Some("other"), stream);
        assert_eq!(sent.load(Ordering::Relaxed), 0);

        streams.deliver(Some("office"), piece());
        assert_eq!(sent.load(Ordering::Relaxed), 1);
        streams.ended(Some("office"), stream);
        streams.deliver(Some("office"), piece());
        assert_eq!(sent.load(Ordering::Relaxed), 1);
    }

    fn replayed(cols: u16, rows: u16, last: bool) -> Replayed {
        let size = cogno_host::protocol::TerminalSize { cols, rows };
        Replayed { size, last }
    }

    #[test]
    fn chunks_are_cut_to_the_size_the_webview_takes_reliably() {
        let framed = frame_chunk(
            0x0102_0304,
            Some(replayed(300, 24, true)),
            &[b'x'; MAX_CHUNK_LEN],
        );
        assert_eq!(&framed[..CHUNK_HEADER_LEN], &[0x04, 0x03, 0x02, 0x01]);
        // As `platform/pty.ts` reads it: 300 columns, 24 rows, the last.
        assert_eq!(
            &framed[CHUNK_HEADER_LEN..CHUNK_HEADER_LEN + 5],
            &[2, 44, 1, 24, 0]
        );
        assert!(framed.len() < 1024);
    }

    #[test]
    fn the_webview_learns_why_a_terminal_ended() {
        let exit = ExitPayload {
            reason: ExitReason::Exited { code: 3 }.into(),
        };
        assert_eq!(
            serde_json::to_value(exit).unwrap(),
            serde_json::json!({ "reason": { "kind": "exited", "code": 3 } })
        );
    }
}
