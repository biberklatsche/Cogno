//! What a session keeps of its output for a client that attaches later: the
//! tail of the byte stream as the shell wrote it, and the terminal modes that
//! are on. Played back into a fresh terminal, the two bring it to where the
//! session is. There is no terminal emulator here: the stream is only read
//! for the handful of sequences that switch a mode, for the handshake of
//! the shell integration, and for what is noticed on the way for the session
//! (`Noticed`).
//!
//! The stream was written for the sizes the terminal had on the way, so it is
//! kept which size held from where on: a program that draws in place moves the
//! cursor by rows, and those are other rows after another line wrap.
//!
//! The handshake is the one thing a shell says once, when it starts, that a
//! client cannot do without: what the shell is and what it can do. It is kept
//! apart, so a client that attaches after it has left the tail still gets it.
//!
//! The alternate screen (vim, less, a full-screen agent) is left out of the
//! tail on purpose. A terminal keeps no history of it either, and what a
//! program drew there was laid out for the old size: a client that attaches
//! is put into the alternate screen and the program is asked to draw again
//! (`ShellProcess::ask_for_redraw`).

use std::collections::VecDeque;

use crate::protocol::TerminalSize;

/// How far past the bytes that must go the cut looks for a line end.
const LINE_END_REACH: usize = 4096;

/// How much output a session keeps. Enough for a long scroll back, and no
/// more than a client may be behind in any case: playing it back on attach
/// is one burst the client can take.
const KEPT_BYTES: usize = crate::flow_control::HIGH_WATERMARK;
/// A control sequence longer than this is not one this module reads; it is
/// passed on as ordinary output.
const MAX_SEQUENCE_LEN: usize = 64;

/// An operating system command longer than this is passed on unread.
const MAX_OSC_LEN: usize = 4096;

const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;
/// How the shell integration's handshake begins (`ARCHITECTURE.md` 2.1).
const HANDSHAKE_PREFIX: &[u8] = b"\x1b]733;COGNO:CAPS;";

/// The private modes (`ESC [ ? n h` / `l`) a fresh terminal has to be told
/// about, in the order they are replayed. All of them are off in a fresh
/// terminal except the line wrap (7) and the cursor (25), which are on.
const TRACKED_MODES: [u16; 12] = [
    1,    // application cursor keys
    7,    // line wrap
    25,   // cursor visible
    1000, // mouse: clicks
    1002, // mouse: drag
    1003, // mouse: any motion
    1004, // focus events
    1005, // mouse encoding: UTF-8
    1006, // mouse encoding: SGR
    1015, // mouse encoding: urxvt
    1016, // mouse encoding: SGR pixels
    2004, // bracketed paste
];
const APPLICATION_CURSOR_KEYS: u16 = 1;
const LINE_WRAP: u16 = 7;
const CURSOR_VISIBLE: u16 = 25;
/// The modes that switch to the alternate screen.
const ALTERNATE_SCREEN_MODES: [u16; 3] = [47, 1047, 1049];

fn mode_index(mode: u16) -> usize {
    TRACKED_MODES
        .iter()
        .position(|tracked| *tracked == mode)
        .expect("tracked")
}

/// The tracked modes of a fresh terminal.
fn fresh_modes() -> [bool; TRACKED_MODES.len()] {
    TRACKED_MODES.map(|mode| matches!(mode, LINE_WRAP | CURSOR_VISIBLE))
}

enum Parser {
    Ground,
    /// After ESC.
    Escape,
    /// After `ESC [`; the bytes so far are in `pending`.
    Csi,
    /// After `ESC ]`, up to BEL or `ESC \\`.
    Osc,
}

/// The shell's last handshake, and where in the stream it stood.
struct Handshake {
    sequence: Vec<u8>,
    /// How many bytes had gone into the tail before it; `None` when it was
    /// not kept at all (written on the alternate screen).
    kept_before: Option<u64>,
}

/// The scroll region a program set, and where in the stream.
struct ScrollRegion {
    sequence: Vec<u8>,
    kept_before: u64,
}

/// The size the terminal had from a place in the stream on.
struct SizeFrom {
    /// How many bytes had gone into the tail before it.
    kept_before: u64,
    size: TerminalSize,
}

/// What the stream said to the session, besides what is kept of it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Noticed {
    /// A program says what it does, or asks whether it is understood
    /// (OSC 7501): the payload.
    ProgramStatus(Vec<u8>),
    /// The terminal was reset (RIS).
    Reset,
}

/// A piece of what is played back, and the size it was written for.
pub(crate) struct ReplayPiece {
    pub size: TerminalSize,
    pub bytes: Vec<u8>,
}

pub(crate) struct KeptOutput {
    tail: VecDeque<u8>,
    capacity: usize,
    parser: Parser,
    /// The bytes of a sequence that is not complete yet.
    pending: Vec<u8>,
    /// Indexed like `TRACKED_MODES`.
    modes: [bool; TRACKED_MODES.len()],
    application_keypad: bool,
    alternate_screen: bool,
    handshake: Option<Handshake>,
    scroll_region: Option<ScrollRegion>,
    /// Oldest first; the first holds at the tail's beginning. Never empty.
    sizes: VecDeque<SizeFrom>,
    /// Bytes that ever went into the tail, and how many of them left it.
    kept: u64,
    dropped: u64,
    /// What the piece being taken said to the session.
    noticed: Vec<Noticed>,
}

impl KeptOutput {
    pub(crate) fn new(size: TerminalSize) -> Self {
        Self::with_capacity(size, KEPT_BYTES)
    }

    fn with_capacity(size: TerminalSize, capacity: usize) -> Self {
        Self {
            tail: VecDeque::new(),
            capacity,
            parser: Parser::Ground,
            pending: Vec::new(),
            modes: fresh_modes(),
            application_keypad: false,
            alternate_screen: false,
            handshake: None,
            scroll_region: None,
            sizes: VecDeque::from([SizeFrom {
                kept_before: 0,
                size,
            }]),
            kept: 0,
            dropped: 0,
            noticed: Vec::new(),
        }
    }

    /// The terminal has `size` from here on.
    pub(crate) fn resized(&mut self, size: TerminalSize) {
        if self.sizes.back().is_some_and(|last| last.size == size) {
            return;
        }
        // A terminal forgets the region with its size.
        self.scroll_region = None;
        // Nothing was written for a size that held only in between.
        if self
            .sizes
            .back()
            .is_some_and(|last| last.kept_before == self.kept)
        {
            self.sizes.pop_back();
        }
        self.sizes.push_back(SizeFrom {
            kept_before: self.kept,
            size,
        });
    }

    /// Takes the next piece of the session's output; what it said to the
    /// session, in its order.
    pub(crate) fn push(&mut self, output: &[u8]) -> Vec<Noticed> {
        self.read(output);
        std::mem::take(&mut self.noticed)
    }

    fn read(&mut self, mut output: &[u8]) {
        while !output.is_empty() {
            match self.parser {
                Parser::Ground => {
                    // Everything up to the next ESC is ordinary output.
                    let plain = output
                        .iter()
                        .position(|byte| *byte == ESC)
                        .unwrap_or(output.len());
                    self.keep(&output[..plain]);
                    output = &output[plain..];
                    if !output.is_empty() {
                        self.pending.push(ESC);
                        self.parser = Parser::Escape;
                        output = &output[1..];
                    }
                }
                Parser::Escape => {
                    let byte = output[0];
                    output = &output[1..];
                    self.pending.push(byte);
                    match byte {
                        b'[' => self.parser = Parser::Csi,
                        b']' => self.parser = Parser::Osc,
                        b'=' | b'>' => {
                            self.application_keypad = byte == b'=';
                            self.pass_pending();
                        }
                        // RIS (`reset`): everything as in a fresh terminal,
                        // the normal screen too. Kept, as the terminal took it.
                        b'c' => {
                            self.reset_modes();
                            self.alternate_screen = false;
                            self.noticed.push(Noticed::Reset);
                            self.pass_pending();
                        }
                        // Another ESC starts over; anything else is a
                        // sequence this module does not read.
                        ESC => {
                            self.pending.pop();
                            self.start_over();
                        }
                        _ => self.pass_pending(),
                    }
                }
                Parser::Csi => {
                    let byte = output[0];
                    output = &output[1..];
                    match byte {
                        // A terminal gives up the sequence it was reading
                        // and begins the next one.
                        ESC => self.start_over(),
                        // CAN and SUB end the sequence without a new one.
                        CAN | SUB => {
                            self.pending.push(byte);
                            self.pass_pending();
                        }
                        // Any other control character is carried out at once
                        // and the sequence goes on behind it.
                        0x00..=0x1f => self.keep(&[byte]),
                        // The first byte from 0x40 on ends the sequence.
                        0x40..=0x7e => {
                            self.pending.push(byte);
                            self.end_csi(byte);
                        }
                        // Parameters and intermediates are 0x20-0x3f;
                        // anything else is no sequence this module reads.
                        _ => {
                            self.pending.push(byte);
                            if !(0x20..=0x3f).contains(&byte)
                                || self.pending.len() > MAX_SEQUENCE_LEN
                            {
                                self.pass_pending();
                            }
                        }
                    }
                }
                Parser::Osc => {
                    let byte = output[0];
                    let after_escape = self.pending.last() == Some(&ESC);
                    if after_escape && byte != b'\\' {
                        // The ESC did not end the command, it began the next
                        // sequence; this byte is read again as part of that.
                        self.pending.pop();
                        self.start_over();
                        continue;
                    }
                    output = &output[1..];
                    self.pending.push(byte);
                    if byte == BEL || (byte == b'\\' && after_escape) {
                        self.end_osc();
                    } else if self.pending.len() > MAX_OSC_LEN {
                        self.pass_pending();
                    }
                }
            }
        }
    }

    /// A complete `ESC ] ... terminator`: remembered if it is the handshake,
    /// noticed if a program says what it does, and ordinary output either
    /// way.
    fn end_osc(&mut self) {
        let terminator = if self.pending.ends_with(&[BEL]) { 1 } else { 2 };
        let content = &self.pending[2..self.pending.len() - terminator];
        if let Some(payload) = crate::program_status::payload(content) {
            self.noticed.push(Noticed::ProgramStatus(payload.to_vec()));
        }
        if self.pending.starts_with(HANDSHAKE_PREFIX) {
            self.handshake = Some(Handshake {
                sequence: self.pending.clone(),
                kept_before: (!self.alternate_screen).then_some(self.kept),
            });
        }
        self.pass_pending();
    }

    /// A complete `ESC [ ... final`: read it if it sets private modes or
    /// resets them.
    fn end_csi(&mut self, last: u8) {
        let parameters = &self.pending[2..self.pending.len() - 1];
        if last == b'p' && parameters == b"!" {
            // DECSTR, the soft reset: cursor keys, keypad and cursor as in a
            // fresh terminal. Mouse, paste and the screen stay as they are.
            self.reset_soft_modes();
            self.pass_pending();
            return;
        }
        if last == b'r' && !parameters.starts_with(b"?") {
            // The alternate screen has a region of its own.
            if !self.alternate_screen {
                let sequence = self.pending.clone();
                self.scroll_region = (!parameters.is_empty()).then_some(ScrollRegion {
                    sequence,
                    kept_before: self.kept,
                });
            }
            self.pass_pending();
            return;
        }
        let sets = match last {
            b'h' => Some(true),
            b'l' => Some(false),
            _ => None,
        };
        let (Some(on), Some(b'?')) = (sets, parameters.first().copied()) else {
            self.pass_pending();
            return;
        };
        let was_alternate = self.alternate_screen;
        let mut switches_screen = false;
        for mode in parameters[1..]
            .split(|byte| *byte == b';')
            .filter_map(|digits| std::str::from_utf8(digits).ok()?.parse::<u16>().ok())
        {
            if ALTERNATE_SCREEN_MODES.contains(&mode) {
                self.alternate_screen = on;
                switches_screen = true;
            } else if let Some(index) = TRACKED_MODES.iter().position(|tracked| *tracked == mode) {
                self.modes[index] = on;
            }
        }
        if switches_screen {
            // The switch itself is not kept: the tail is the normal screen's,
            // as if the program in between had never drawn.
            self.pending.clear();
            self.parser = Parser::Ground;
        } else if was_alternate {
            self.pending.clear();
            self.parser = Parser::Ground;
        } else {
            self.pass_pending();
        }
    }

    /// Every tracked mode and the keypad as a fresh terminal has them.
    fn reset_modes(&mut self) {
        self.modes = fresh_modes();
        self.application_keypad = false;
        self.scroll_region = None;
    }

    /// What a soft reset (DECSTR) puts back: the cursor keys, the cursor, the
    /// keypad and the scroll region.
    fn reset_soft_modes(&mut self) {
        let fresh = fresh_modes();
        for mode in [APPLICATION_CURSOR_KEYS, CURSOR_VISIBLE] {
            let index = mode_index(mode);
            self.modes[index] = fresh[index];
        }
        self.application_keypad = false;
        self.scroll_region = None;
    }

    /// An ESC inside a sequence: what was read so far is ordinary output, and
    /// the next sequence begins. A terminal does the same, so a mode switched
    /// right behind a sequence that was cut short is not missed.
    fn start_over(&mut self) {
        self.pass_pending();
        self.pending.push(ESC);
        self.parser = Parser::Escape;
    }

    /// The pending bytes turned out to be ordinary output.
    fn pass_pending(&mut self) {
        let pending = std::mem::take(&mut self.pending);
        self.keep(&pending);
        self.parser = Parser::Ground;
    }

    fn keep(&mut self, output: &[u8]) {
        if self.alternate_screen || output.is_empty() {
            return;
        }
        self.tail.extend(output);
        self.kept += output.len() as u64;
        let Some(excess) = self.tail.len().checked_sub(self.capacity + 1) else {
            return;
        };
        // Cut behind a line end, so the tail does not begin inside a line or
        // a sequence. Without one in reach, the bytes go as they are: output
        // without line ends must not be searched in full on every read.
        let cut = self
            .tail
            .iter()
            .skip(excess)
            .take(LINE_END_REACH)
            .position(|byte| *byte == b'\n')
            .map_or(excess + 1, |line_end| excess + line_end + 1);
        let cut = cut.min(self.tail.len());
        self.tail.drain(..cut);
        self.dropped += cut as u64;
        // The size that holds at the beginning stays, the ones before it go.
        while self
            .sizes
            .get(1)
            .is_some_and(|next| next.kept_before <= self.dropped)
        {
            self.sizes.pop_front();
        }
    }

    /// What brings a fresh terminal to where the session is, piece by piece,
    /// each with the size it was written for; the last one has the size of
    /// now, and there always is one.
    pub(crate) fn replay(&self) -> Vec<ReplayPiece> {
        let (front, back) = self.tail.as_slices();
        let tail = [front, back].concat();
        let place = |from: &SizeFrom| from.kept_before.saturating_sub(self.dropped) as usize;
        let mut pieces: Vec<ReplayPiece> = Vec::with_capacity(self.sizes.len());
        for (index, from) in self.sizes.iter().enumerate() {
            let end = self.sizes.get(index + 1).map_or(tail.len(), place);
            pieces.push(ReplayPiece {
                size: from.size,
                bytes: tail[place(from)..end].to_vec(),
            });
        }
        if let Some(first) = pieces.first_mut() {
            first.bytes.splice(0..0, self.before_the_tail());
        }
        if let Some(last) = pieces.last_mut() {
            last.bytes.extend(self.after_the_tail());
        }
        pieces
    }

    /// What the tail no longer says: the handshake, and the scroll region,
    /// which moves the cursor and so can only come first.
    fn before_the_tail(&self) -> Vec<u8> {
        let mut replay = Vec::new();
        if let Some(handshake) = &self.handshake {
            let still_in_tail = handshake
                .kept_before
                .is_some_and(|kept_before| kept_before >= self.dropped);
            if !still_in_tail {
                replay.extend_from_slice(&handshake.sequence);
            }
        }
        if let Some(region) = &self.scroll_region {
            if region.kept_before < self.dropped {
                replay.extend_from_slice(&region.sequence);
            }
        }
        replay
    }

    /// The modes as they are now: they come last because the output before
    /// them switches them back and forth on its way.
    fn after_the_tail(&self) -> Vec<u8> {
        let mut replay = Vec::new();
        if self.alternate_screen {
            replay.extend_from_slice(b"\x1b[?1049h");
        }
        for ((mode, on), fresh) in TRACKED_MODES.iter().zip(self.modes).zip(fresh_modes()) {
            // What a fresh terminal has anyway needs no saying.
            if on != fresh {
                replay.extend_from_slice(
                    format!("\x1b[?{mode}{}", if on { 'h' } else { 'l' }).as_bytes(),
                );
            }
        }
        if self.application_keypad {
            replay.extend_from_slice(b"\x1b=");
        }
        replay
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SIZE: TerminalSize = TerminalSize { cols: 80, rows: 24 };
    const NARROW: TerminalSize = TerminalSize { cols: 60, rows: 24 };

    fn bytes_of(kept: &KeptOutput) -> Vec<u8> {
        kept.replay()
            .into_iter()
            .flat_map(|piece| piece.bytes)
            .collect()
    }

    fn pieces_of(kept: &KeptOutput) -> Vec<(u16, String)> {
        kept.replay()
            .into_iter()
            .map(|piece| (piece.size.cols, String::from_utf8(piece.bytes).unwrap()))
            .collect()
    }

    #[test]
    fn output_comes_back_in_the_sizes_it_was_written_for() {
        let mut kept = KeptOutput::new(SIZE);
        kept.push(b"wide\r\n");
        kept.resized(NARROW);
        kept.push(b"narrow\r\n\x1b[?2004h");

        assert_eq!(
            pieces_of(&kept),
            [
                (80, "wide\r\n".to_string()),
                (60, "narrow\r\n\x1b[?2004h\x1b[?2004h".to_string())
            ]
        );
    }

    #[test]
    fn a_size_nothing_was_written_for_is_left_out_unless_it_is_the_one_of_now() {
        let mut kept = KeptOutput::new(SIZE);
        kept.push(b"wide");
        kept.resized(TerminalSize { cols: 70, rows: 24 });
        kept.resized(NARROW);
        kept.resized(NARROW);

        let expected = [(80, "wide".to_string()), (60, String::new())];
        assert_eq!(pieces_of(&kept), expected);
        // A session that wrote nothing yet still says its size.
        assert_eq!(pieces_of(&KeptOutput::new(SIZE)), [(80, String::new())]);
    }

    #[test]
    fn sizes_go_with_the_output_written_for_them() {
        let mut kept = KeptOutput::with_capacity(SIZE, 16);
        kept.push(b"wide line\n");
        kept.resized(NARROW);
        kept.push(b"a long line of output\nlast\n");

        assert_eq!(pieces_of(&kept), [(60, "last\n".to_string())]);
    }

    #[test]
    fn a_scroll_region_is_told_first_once_it_has_left_the_tail() {
        let mut kept = KeptOutput::with_capacity(SIZE, 16);
        kept.push(b"\x1b[2;10r");
        assert_eq!(bytes_of(&kept), b"\x1b[2;10r");

        kept.push(b"a long line of output\nlast\n");
        assert_eq!(bytes_of(&kept), b"\x1b[2;10rlast\n");

        // Gone with the size, as in the terminal.
        kept.resized(NARROW);
        assert_eq!(bytes_of(&kept), b"last\n");
    }

    #[test]
    fn a_line_wrap_that_is_off_is_told() {
        assert_eq!(replay_of(&[b"\x1b[?7l$ "]), "\x1b[?7l$ \x1b[?7l");
    }

    fn replay_of(pieces: &[&[u8]]) -> String {
        let mut kept = KeptOutput::new(SIZE);
        for piece in pieces {
            kept.push(piece);
        }
        String::from_utf8(bytes_of(&kept)).unwrap()
    }

    #[test]
    fn output_comes_back_as_it_was_written() {
        let colored = b"\x1b[32mok\x1b[0m line one\r\nline two\r\n\x1b]0;title\x07$ ";
        assert_eq!(replay_of(&[colored]).as_bytes(), colored);
    }

    #[test]
    fn modes_that_are_on_are_told_after_the_output() {
        let replay = replay_of(&[b"\x1b[?2004h\x1b[?1000;1006h$ vim\r\n\x1b[?25l"]);
        assert_eq!(
            replay,
            "\x1b[?2004h\x1b[?1000;1006h$ vim\r\n\x1b[?25l\x1b[?25l\x1b[?1000h\x1b[?1006h\x1b[?2004h"
        );
    }

    #[test]
    fn a_mode_switched_off_again_is_not_told() {
        let replay = replay_of(&[b"\x1b[?2004h$ ls\r\n\x1b[?2004l"]);
        assert_eq!(replay, "\x1b[?2004h$ ls\r\n\x1b[?2004l");
    }

    #[test]
    fn a_mode_whose_switch_fell_out_of_the_tail_is_still_told() {
        let mut kept = KeptOutput::with_capacity(SIZE, 16);
        kept.push(b"\x1b[?2004h");
        kept.push(b"a long line of output\nand another one\nlast\n");

        let replay = String::from_utf8(bytes_of(&kept)).unwrap();
        assert!(!replay.starts_with("\x1b[?2004h"));
        assert!(replay.ends_with("last\n\x1b[?2004h"));
    }

    #[test]
    fn what_a_full_screen_program_drew_is_left_out_and_the_screen_is_entered() {
        let replay = replay_of(&[
            b"$ vim notes\r\n",
            b"\x1b[?1049h\x1b[2J\x1b[1;1Hfile content\x1b[5;1H~",
        ]);
        assert_eq!(replay, "$ vim notes\r\n\x1b[?1049h");
    }

    #[test]
    fn after_a_full_screen_program_ended_the_tail_goes_on_as_if_it_never_ran() {
        let replay = replay_of(&[
            b"$ vim notes\r\n\x1b[?1049h\x1b[2Jfile content",
            b"\x1b[?1049l$ ",
        ]);
        assert_eq!(replay, "$ vim notes\r\n$ ");
    }

    #[test]
    fn modes_a_full_screen_program_switched_are_kept_while_it_runs() {
        let replay = replay_of(&[b"$ \x1b[?1049h\x1b[?1h\x1b=\x1b[?25l"]);
        assert_eq!(replay, "$ \x1b[?1049h\x1b[?1h\x1b[?25l\x1b=");
    }

    #[test]
    fn a_reset_puts_every_mode_back_and_leaves_the_full_screen_program() {
        let replay = replay_of(&[b"\x1b[?1000;1006h\x1b[?1049h\x1b[?1h\x1b=", b"\x1bc$ "]);
        // Played back as it came, and nothing switched on after it.
        assert_eq!(replay, "\x1b[?1000;1006h\x1bc$ ");
    }

    #[test]
    fn a_soft_reset_puts_back_cursor_keys_cursor_and_keypad_only() {
        let replay = replay_of(&[b"\x1b[?2004h\x1b[?1h\x1b[?25l\x1b=$ ", b"\x1b[!p"]);
        assert_eq!(
            replay,
            "\x1b[?2004h\x1b[?1h\x1b[?25l\x1b=$ \x1b[!p\x1b[?2004h"
        );
    }

    #[test]
    fn a_sequence_cut_short_does_not_hide_the_switch_behind_it() {
        // An interrupted program left `ESC [ 3` behind; vim starts right after.
        let replay = replay_of(&[b"$ \x1b[3\x1b[?1049h\x1b[2Jfile content"]);
        assert_eq!(replay, "$ \x1b[3\x1b[?1049h");
    }

    #[test]
    fn a_command_cut_short_does_not_hide_the_switch_behind_it() {
        let replay = replay_of(&[b"$ \x1b]0;title\x1b[?2004h"]);
        assert_eq!(replay, "$ \x1b]0;title\x1b[?2004h\x1b[?2004h");
    }

    #[test]
    fn a_control_character_inside_a_sequence_does_not_end_it() {
        let replay = replay_of(&[b"\x1b[?20\r04h$ "]);
        assert_eq!(replay, "\r\x1b[?2004h$ \x1b[?2004h");
    }

    #[test]
    fn a_sequence_split_between_two_reads_is_read_whole() {
        let replay = replay_of(&[b"$ \x1b", b"[?10", b"49", b"h drawn", b"\x1b[?1049", b"l$ "]);
        assert_eq!(replay, "$ $ ");
    }

    #[test]
    fn sequences_this_module_does_not_read_pass_unchanged() {
        // A cursor move, a charset selection, an OSC, a lone ESC before ESC.
        let other = b"\x1b[10;20H\x1b(B\x1b]133;A\x07\x1b\x1b[1mbold";
        assert_eq!(replay_of(&[other]).as_bytes(), other);
        // A CSI far longer than any real one is not held back for ever.
        let endless = [b"\x1b[".as_slice(), &[b'1'; 200], b"m"].concat();
        assert_eq!(replay_of(&[&endless]).as_bytes(), endless);
    }

    const HANDSHAKE: &[u8] = b"\x1b]733;COGNO:CAPS;token=abc;shell=bash;os=linux;\x1b\\";

    #[test]
    fn the_handshake_comes_once_while_it_is_still_in_the_tail() {
        let mut kept = KeptOutput::new(SIZE);
        kept.push(HANDSHAKE);
        kept.push(b"$ ls\r\n");

        assert_eq!(bytes_of(&kept), [HANDSHAKE, b"$ ls\r\n"].concat());
    }

    #[test]
    fn the_handshake_is_kept_when_it_has_left_the_tail() {
        let mut kept = KeptOutput::with_capacity(SIZE, 16);
        // Split between two reads, like any other sequence may be.
        kept.push(&HANDSHAKE[..10]);
        kept.push(&HANDSHAKE[10..]);
        kept.push(b"a long line of output\nand another one\nlast\n");

        assert_eq!(bytes_of(&kept), [HANDSHAKE, b"last\n"].concat());
    }

    #[test]
    fn the_last_handshake_is_the_one_that_counts() {
        let inner = b"\x1b]733;COGNO:CAPS;token=abc;shell=zsh;os=linux;\x07";
        let mut kept = KeptOutput::with_capacity(SIZE, 16);
        kept.push(HANDSHAKE);
        kept.push(b"$ zsh\n");
        kept.push(inner);
        kept.push(b"a long line of output\nlast\n");

        assert_eq!(bytes_of(&kept), [inner.as_slice(), b"last\n"].concat());
    }

    #[test]
    fn other_operating_system_commands_pass_and_an_endless_one_is_not_held_back() {
        let title = b"\x1b]0;my title\x07after";
        assert_eq!(replay_of(&[title]).as_bytes(), title);
        let endless = [b"\x1b]52;c;".as_slice(), &[b'A'; 6000]].concat();
        assert_eq!(replay_of(&[&endless]).as_bytes(), endless);
    }

    #[test]
    fn the_tail_is_cut_at_a_line_end() {
        let mut kept = KeptOutput::with_capacity(SIZE, 20);
        kept.push(b"first line\nsecond line\nthird line\n");

        // More than fits: the oldest lines go, whole.
        assert_eq!(bytes_of(&kept), b"third line\n");
    }

    #[test]
    fn a_tail_without_a_line_end_still_stays_within_its_size() {
        let mut kept = KeptOutput::with_capacity(SIZE, 10);
        kept.push(&[b'x'; 50]);
        assert!(bytes_of(&kept).len() <= 10);
    }

    #[test]
    fn what_a_program_says_it_does_is_noticed_and_stays_in_the_stream() {
        let mut kept = KeptOutput::new(SIZE);

        let noticed = kept.push(b"a\x1b]7501;state=working\x1b\\b\x1b]7501;?\x07c\x1b]0;title\x07");

        assert_eq!(
            noticed,
            [
                Noticed::ProgramStatus(b"state=working".to_vec()),
                Noticed::ProgramStatus(b"?".to_vec()),
            ]
        );
        assert_eq!(
            bytes_of(&kept),
            b"a\x1b]7501;state=working\x1b\\b\x1b]7501;?\x07c\x1b]0;title\x07"
        );
    }

    #[test]
    fn what_a_program_says_is_noticed_across_pieces_and_on_the_alternate_screen() {
        let mut kept = KeptOutput::new(SIZE);
        assert!(kept.push(b"\x1b[?1049h\x1b]7501;state=").is_empty());

        let noticed = kept.push(b"idle:app=codex\x1b\\");

        assert_eq!(
            noticed,
            [Noticed::ProgramStatus(b"state=idle:app=codex".to_vec())]
        );
        assert!(kept.push(b"more").is_empty());
    }

    #[test]
    fn a_reset_of_the_terminal_is_noticed() {
        let mut kept = KeptOutput::new(SIZE);

        assert_eq!(kept.push(b"\x1bc"), [Noticed::Reset]);
    }

    #[test]
    fn a_sequence_longer_than_a_program_may_say_is_not_noticed() {
        let mut kept = KeptOutput::new(SIZE);
        let mut long = b"\x1b]7501;state=working:msg=".to_vec();
        long.extend(std::iter::repeat_n(b'a', MAX_OSC_LEN));
        long.extend(b"\x1b\\");

        assert!(kept.push(&long).is_empty());
    }
}
