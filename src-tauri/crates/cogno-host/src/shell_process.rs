//! A shell in a PTY of its own: starting it, typing into it, sizing it and
//! ending it. What the shell writes is read by whoever started it.

use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc};

use portable_pty::{native_pty_system, Child, ChildKiller, CommandBuilder, MasterPty, PtySize};

#[cfg(windows)]
use crate::process_job::ProcessJob;
use crate::protocol::{HostError, HostErrorCode, TerminalSize};

/// Where what is typed into a shell goes: its writer thread. PTY writes can
/// block (the shell stops reading while it is blocked writing its output),
/// so nobody else ever writes to the PTY directly.
#[derive(Clone)]
pub(crate) struct ShellInput {
    sender: mpsc::Sender<Vec<u8>>,
    queued_bytes: Arc<AtomicUsize>,
}

/// How much of what was typed may wait for a shell that does not read. More
/// is refused: nobody types or pastes that much, and the host's memory is
/// not to fill with it.
const MAX_QUEUED_INPUT_BYTES: usize = 16 * 1024 * 1024;

impl ShellInput {
    /// Hands `bytes` to the writer thread. Never blocks.
    pub fn queue(&self, bytes: Vec<u8>) -> Result<(), HostError> {
        let count = bytes.len();
        if self.queued_bytes.fetch_add(count, Ordering::AcqRel) + count > MAX_QUEUED_INPUT_BYTES {
            self.queued_bytes.fetch_sub(count, Ordering::AcqRel);
            return Err(HostError::new(
                HostErrorCode::Io,
                "The shell does not read what is typed: too much waits for it",
            ));
        }
        self.sender
            .send(bytes)
            .map_err(|_| HostError::new(HostErrorCode::SessionClosing, "The shell is ending"))
    }
}

/// A shell that runs. Dropping it closes the PTY; `shut_down` ends the
/// shell first.
pub(crate) struct ShellProcess {
    master: Box<dyn MasterPty + Send>,
    input: ShellInput,
    /// Ends the shell: SIGHUP on Unix (what a closing terminal sends; the
    /// shell saves its history and hangs up its jobs) and SIGKILL should that
    /// not end it (`shut_down`), `TerminateProcess` on
    /// Windows (ConPTY does not end its clients when the console closes).
    /// Closing the master alone would not do it: the reader thread holds its
    /// own descriptor while blocked in `read`.
    killer: Box<dyn ChildKiller + Send + Sync>,
    /// Held only for its drop: ends the shell's whole process tree with the
    /// session, and with the process should Cogno abort (see `process_job`).
    #[cfg(windows)]
    _job: Option<ProcessJob>,
    pid: Option<u32>,
    /// The shell's process was waited for: its id may be another process's
    /// from then on.
    gone: Arc<AtomicBool>,
}

/// How long a shell gets to end on SIGHUP - save its history, hang up its
/// jobs - before it is killed.
#[cfg(unix)]
const HANG_UP_GRACE: std::time::Duration = std::time::Duration::from_secs(1);

/// The shell's process, for the one who waits for it.
pub(crate) struct ShellChild {
    child: Box<dyn Child + Send + Sync>,
    gone: Arc<AtomicBool>,
}

impl ShellChild {
    /// Waits for the shell to end.
    pub fn wait(&mut self) -> std::io::Result<portable_pty::ExitStatus> {
        let status = self.child.wait();
        self.gone.store(true, Ordering::SeqCst);
        status
    }

    /// The shell's exit status if it has ended, without waiting.
    #[cfg(all(test, unix))]
    pub fn try_wait(&mut self) -> std::io::Result<Option<portable_pty::ExitStatus>> {
        let status = self.child.try_wait();
        if !matches!(status, Ok(None)) {
            self.gone.store(true, Ordering::SeqCst);
        }
        status
    }
}

/// What starting a shell hands its starter: the shell, its process to wait
/// for, its output to read, and its input for the writer thread.
pub(crate) struct StartedShell {
    pub process: ShellProcess,
    pub child: ShellChild,
    pub output: Box<dyn Read + Send>,
    pub input: InputWriter,
}

/// The end of a shell's input that the writer thread owns.
pub(crate) struct InputWriter {
    writer: Box<dyn Write + Send>,
    queued: mpsc::Receiver<Vec<u8>>,
    queued_bytes: Arc<AtomicUsize>,
}

impl InputWriter {
    /// Writes what is queued, in order, on a thread of its own, until the
    /// shell's `ShellInput` is gone. A failed write means the PTY is
    /// unusable (broken pipe once the console is gone, EIO on Unix):
    /// `on_failure` is told, so failed input never vanishes silently.
    pub fn spawn(mut self, on_failure: impl FnOnce(std::io::Error) + Send + 'static) {
        std::thread::spawn(move || {
            while let Ok(bytes) = self.queued.recv() {
                let written = self
                    .writer
                    .write_all(&bytes)
                    .and_then(|_| self.writer.flush());
                if let Err(error) = written {
                    on_failure(error);
                    return;
                }
                self.queued_bytes.fetch_sub(bytes.len(), Ordering::AcqRel);
            }
        });
    }
}

impl ShellProcess {
    /// Starts `command` in a new PTY of `size`.
    pub fn start(command: CommandBuilder, size: TerminalSize) -> Result<StartedShell, HostError> {
        let spawn_failed = |what: &str, error: &dyn std::fmt::Display| {
            HostError::new(HostErrorCode::SpawnFailed, format!("{what}: {error}"))
        };
        let pair = open_pty(size)?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|error| spawn_failed("The shell could not be started", &error))?;
        let pid = child.process_id();
        let output = pair
            .master
            .try_clone_reader()
            .map_err(|error| spawn_failed("The PTY output could not be read", &error))?;
        let writer = master_writer(&*pair.master)?;
        let (sender, queued) = mpsc::channel();
        let queued_bytes = Arc::new(AtomicUsize::new(0));
        let gone = Arc::new(AtomicBool::new(false));
        Ok(StartedShell {
            process: ShellProcess {
                killer: child.clone_killer(),
                master: pair.master,
                input: ShellInput {
                    sender,
                    queued_bytes: queued_bytes.clone(),
                },
                #[cfg(windows)]
                _job: pid.and_then(join_job),
                pid,
                gone: gone.clone(),
            },
            child: ShellChild { child, gone },
            output,
            input: InputWriter {
                writer,
                queued,
                queued_bytes,
            },
        })
    }

    pub fn input(&self) -> &ShellInput {
        &self.input
    }

    pub fn pid(&self) -> Option<u32> {
        self.pid
    }

    pub fn resize(&self, size: TerminalSize) -> Result<(), HostError> {
        self.master
            .resize(pty_size(size))
            .map_err(|error| HostError::io("The PTY could not be resized", error))
    }

    /// The process group that has the terminal: the job in the foreground, or
    /// the shell's own group while it sits at its prompt.
    #[cfg(unix)]
    pub fn foreground_process_group(&self) -> Option<i32> {
        self.master.process_group_leader()
    }

    /// Whether the shell itself is in the terminal's foreground.
    #[cfg(unix)]
    pub fn is_in_front(&self) -> bool {
        let shell = self.pid().and_then(|pid| i32::try_from(pid).ok());
        shell.is_some() && self.foreground_process_group() == shell
    }

    /// Windows knows no foreground.
    #[cfg(windows)]
    pub fn is_in_front(&self) -> bool {
        false
    }

    /// Makes the program in the foreground draw its screen again. Setting a
    /// size that did not change tells it nothing, so a client that attaches
    /// to a full-screen program at the session's size would see an empty
    /// screen until the next key. On Unix the program is told that the size
    /// changed (SIGWINCH).
    #[cfg(unix)]
    pub fn ask_for_redraw(&self, _size: TerminalSize) -> Result<(), HostError> {
        let Some(group) = self.foreground_process_group() else {
            return Ok(());
        };
        // SAFETY: `killpg` takes plain integers and touches no memory.
        if unsafe { libc::killpg(group, libc::SIGWINCH) } != 0 {
            return Err(HostError::io(
                "The program could not be asked to draw again",
                std::io::Error::last_os_error(),
            ));
        }
        Ok(())
    }

    /// Windows has no SIGWINCH: the console is made one row smaller and
    /// sized back, which the program hears as two size changes.
    #[cfg(windows)]
    pub fn ask_for_redraw(&self, size: TerminalSize) -> Result<(), HostError> {
        let nudged = TerminalSize {
            rows: if size.rows > 1 {
                size.rows - 1
            } else {
                size.rows + 1
            },
            ..size
        };
        self.resize(nudged)?;
        self.resize(size)
    }

    /// Ends the shell and closes its PTY. Can block until the PTY's output
    /// is drained (closing a ConPTY): never call this while holding a lock.
    pub fn shut_down(mut self) {
        if self.gone.load(Ordering::SeqCst) {
            return;
        }
        let killed = self.killer.kill();
        if let Err(error) = &killed {
            // Already gone, or not ours to kill any more; nothing to do about
            // either.
            log::debug!(target: "pty", "kill of shell failed: {error}");
        }
        #[cfg(unix)]
        if killed.is_ok() {
            self.kill_unless_gone();
        }
    }

    /// One SIGHUP is not enough to rely on: a shell can catch it and go on
    /// (bash does while it starts), and then nothing else ends it - the
    /// reader thread keeps the PTY open while the shell lives. So a shell
    /// still there after `HANG_UP_GRACE` is killed.
    #[cfg(unix)]
    fn kill_unless_gone(&self) {
        let Some(pid) = self.pid else {
            return;
        };
        let gone = self.gone.clone();
        std::thread::spawn(move || {
            let started = std::time::Instant::now();
            while started.elapsed() < HANG_UP_GRACE {
                if gone.load(Ordering::SeqCst) {
                    return;
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            if !gone.load(Ordering::SeqCst) {
                log::warn!(target: "pty", "shell_pid={pid} did not end on SIGHUP; killing it");
                unsafe { libc::kill(pid as i32, libc::SIGKILL) };
            }
        });
    }
}

/// A shell that fails to join a job (a restricted job around Cogno itself)
/// still runs; it just ends the old way, by `TerminateProcess` alone.
#[cfg(windows)]
fn join_job(pid: u32) -> Option<ProcessJob> {
    ProcessJob::containing(pid)
        .inspect_err(|error| {
            log::warn!(target: "pty", "shell_pid={pid} could not join a job object: {error}");
        })
        .ok()
}

fn pty_size(size: TerminalSize) -> PtySize {
    PtySize {
        rows: size.rows,
        cols: size.cols,
        pixel_width: 0,
        pixel_height: 0,
    }
}

/// Held while a PTY is opened.
///
/// On Windows a pseudo console is a console host process that is handed the
/// PTY's pipes, and for the moment it is started those pipe handles are
/// inheritable. A process started in that moment with handle inheritance
/// on - a second console host, any `std::process::Command` - inherits them
/// too and keeps the PTY's output pipe open for as long as it lives: the
/// PTY's reader then sees no end when its console is closed, only when that
/// other process is gone. Under this lock no second PTY is opened in that
/// moment; a test that starts a long-lived process takes it for the start.
pub(crate) fn handle_inheritance_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    crate::sync::lock(&LOCK)
}

/// Opens a PTY, one at a time across the process (`handle_inheritance_lock`).
pub(crate) fn open_pty(size: TerminalSize) -> Result<portable_pty::PtyPair, HostError> {
    let _one_at_a_time = handle_inheritance_lock();
    #[cfg(windows)]
    crate::shipped_conpty::use_it();
    native_pty_system()
        .openpty(pty_size(size))
        .map_err(|error| HostError::new(HostErrorCode::SpawnFailed, format!("No PTY: {error}")))
}

/// The handle PTY input is written through. On Unix this is a plain duplicate
/// of the master descriptor: portable-pty's own writer sends a newline and EOF
/// to the shell when it is dropped, which would run whatever line the user had
/// typed but not yet entered when the pane closes.
#[cfg(unix)]
fn master_writer(master: &dyn MasterPty) -> Result<Box<dyn Write + Send>, HostError> {
    use std::os::unix::io::FromRawFd;

    let no_writer = |what: String| HostError::new(HostErrorCode::SpawnFailed, what);
    let fd = master
        .as_raw_fd()
        .ok_or_else(|| no_writer("The PTY has no descriptor".to_string()))?;
    // SAFETY: `fd` is the open master descriptor owned by `master`; `dup`
    // returns a new descriptor that the returned `File` then owns.
    let duplicate = unsafe { libc::dup(fd) };
    if duplicate < 0 {
        return Err(no_writer(format!(
            "The PTY could not be duplicated: {}",
            std::io::Error::last_os_error()
        )));
    }
    // SAFETY: `duplicate` is a descriptor this function owns.
    unsafe { libc::fcntl(duplicate, libc::F_SETFD, libc::FD_CLOEXEC) };
    // SAFETY: as above; the `File` takes it over.
    Ok(Box::new(unsafe { std::fs::File::from_raw_fd(duplicate) }))
}

#[cfg(windows)]
fn master_writer(master: &dyn MasterPty) -> Result<Box<dyn Write + Send>, HostError> {
    master.take_writer().map_err(|error| {
        HostError::new(
            HostErrorCode::SpawnFailed,
            format!("The PTY takes no input: {error}"),
        )
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    /// Waits up to `limit` for `condition`; the shell lives in another process.
    fn wait_until(limit: Duration, mut condition: impl FnMut() -> bool) -> bool {
        let started = Instant::now();
        while started.elapsed() < limit {
            if condition() {
                return true;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        condition()
    }

    #[test]
    fn shutting_down_hangs_up_the_shell_without_entering_the_pending_line() {
        let marker = std::env::temp_dir().join(format!(
            "cogno-pty-release-{}-{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        let _ = std::fs::remove_file(&marker);

        let mut command = CommandBuilder::new("sh");
        command.arg("-i");
        command.env("PS1", "$ ");
        let started = ShellProcess::start(command, TerminalSize { cols: 80, rows: 24 }).unwrap();
        let StartedShell {
            process,
            mut child,
            output: mut reader,
            input,
        } = started;

        // Drain output like the reader thread does, so the shell never blocks.
        let output = std::sync::Arc::new(std::sync::Mutex::new(Vec::<u8>::new()));
        let drain = {
            let output = output.clone();
            std::thread::spawn(move || {
                let mut buf = [0u8; 1024];
                while let Ok(n) = reader.read(&mut buf) {
                    if n == 0 {
                        break;
                    }
                    output.lock().unwrap().extend_from_slice(&buf[..n]);
                }
            })
        };
        input.spawn(|_| {});

        // A line typed but not entered; the tty echoes it back once received.
        let pending = format!("touch {}", marker.display());
        process.input().queue(pending.clone().into_bytes()).unwrap();
        assert!(
            wait_until(Duration::from_secs(5), || {
                String::from_utf8_lossy(&output.lock().unwrap()).contains(&pending)
            }),
            "shell never echoed the pending input"
        );

        process.shut_down();

        assert!(
            wait_until(Duration::from_secs(5), || child
                .try_wait()
                .map(|status| status.is_some())
                .unwrap_or(true)),
            "shell is still running after it was shut down"
        );
        drain.join().unwrap();
        assert!(
            !marker.exists(),
            "the pending line was entered when the shell was shut down"
        );
    }

    /// A shell that ignores SIGHUP and waits for input stands for the moment
    /// bash catches it and goes on.
    #[test]
    fn a_shell_that_ignores_the_hang_up_is_killed() {
        let mut command = CommandBuilder::new("sh");
        command.arg("-c");
        command.arg("trap '' HUP; echo ready; read line");
        let StartedShell {
            process,
            mut child,
            output: mut reader,
            input: _input,
        } = ShellProcess::start(command, TerminalSize { cols: 80, rows: 24 }).unwrap();

        // Only once the shell says so the trap is set.
        let mut seen = Vec::new();
        let mut buf = [0u8; 64];
        while !String::from_utf8_lossy(&seen).contains("ready") {
            let n = reader.read(&mut buf).unwrap();
            assert!(n > 0, "the shell ended before it was ready");
            seen.extend_from_slice(&buf[..n]);
        }

        let started = Instant::now();
        process.shut_down();

        while child.try_wait().unwrap().is_none() {
            assert!(
                started.elapsed() < HANG_UP_GRACE + Duration::from_secs(5),
                "the shell is still running after the hang-up and the grace period"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            started.elapsed() >= HANG_UP_GRACE,
            "the shell ended before the grace period was over: the hang-up was not ignored"
        );
    }
}
