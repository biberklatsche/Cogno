//! A process without a terminal, run for a session (`Request::Run`): what a
//! feature starts in the session's folder, such as git. It gets no terminal;
//! what it would ask on one goes through a helper (`Host::run`).

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use crate::process_group::GroupChild;
use crate::protocol::RunResult;
use crate::sync::lock;

/// How long output may still arrive after the process ended. A grandchild that
/// inherited the pipes (ssh or a credential helper started by git) keeps them
/// open; the result must not wait for it.
const PIPE_GRACE: Duration = Duration::from_millis(500);

/// The most a run keeps of what its process prints, and of its errors: the
/// reply is one frame, and a frame holds 16 MiB after escaping. Of the errors
/// the end is kept: the reason stands there.
const MAX_STDOUT_BYTES: u64 = 2 * 1024 * 1024;
const MAX_STDERR_BYTES: u64 = 256 * 1024;
/// Stands where the start of the errors is missing.
const LEFT_OUT: &str = "[...]\n";

/// What the app of this machine gives every run besides what the host sets
/// itself: where git finds the sign-ins made in Cogno.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunEnvironment {
    pub variables: Vec<(String, String)>,
    /// The names for a `WSLENV` list, paths marked for translation. The git
    /// config entries the process already had are among them, as they are:
    /// git in the distro reads `GIT_CONFIG_COUNT` entries and fails on a
    /// missing one.
    pub wslenv: Vec<String>,
}

/// What every run gets. The login PATH: a GUI process started by launchd or
/// systemd has a minimal one, so git, gh or a credential helper configured by
/// name would not be found, or Apple's /usr/bin/git shim would be taken over
/// the git the user's terminal uses. `GIT_OPTIONAL_LOCKS=0`: a read such as
/// `git status` otherwise rewrites the index under index.lock and collides
/// with a git command the user types in the pane at that moment.
pub(crate) fn apply_runner_environment(command: &mut Command, login_path: Option<String>) {
    if let Some(path) = login_path {
        command.env("PATH", path);
    }
    command.env(GIT_OPTIONAL_LOCKS_ENV, "0");
}

pub(crate) const GIT_OPTIONAL_LOCKS_ENV: &str = "GIT_OPTIONAL_LOCKS";

/// Runs `command` to its end. `stdin`, when given, is written to the process
/// and closed. `timeout_ms` is idle time: the process is ended once it has
/// neither produced output nor had a prompt open (`prompt_pending`) for that
/// long, so a transfer that reports progress may take as long as it takes.
/// Of what it prints, the first `max_stdout` bytes are kept, and never more
/// than a reply holds.
pub(crate) fn run(
    mut command: Command,
    timeout_ms: Option<u64>,
    stdin: Option<String>,
    max_stdout: Option<u64>,
    prompt_pending: &dyn Fn() -> bool,
) -> std::io::Result<RunResult> {
    // A timeout ends everything the command started and not just the
    // command: git's ssh, a credential helper waiting on a browser, a hook.
    let mut group = GroupChild::spawn(
        command
            .stdin(if stdin.is_some() {
                Stdio::piped()
            } else {
                Stdio::null()
            })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped()),
    )?;

    // Drain both pipes while waiting: a child that writes more than the pipe
    // buffer holds would otherwise block on its write and never exit.
    let max_stdout = max_stdout.unwrap_or(MAX_STDOUT_BYTES).min(MAX_STDOUT_BYTES);
    let stdout = drain(group.child.stdout.take(), max_stdout, Keep::Start);
    let stderr = drain(group.child.stderr.take(), MAX_STDERR_BYTES, Keep::End);
    // Written on its own thread for the same reason: a child that answers
    // before it has read everything must not deadlock against the writer.
    if let (Some(input), Some(mut pipe)) = (stdin, group.child.stdin.take()) {
        thread::spawn(move || {
            let _ = pipe.write_all(input.as_bytes());
        });
    }

    let status = match timeout_ms.filter(|value| *value > 0) {
        None => Some(group.child.wait()?),
        Some(timeout_ms) => {
            let mut idle =
                IdleDeadline::starting(Instant::now(), Duration::from_millis(timeout_ms));
            loop {
                if let Some(status) = group.child.try_wait()? {
                    break Some(status);
                }
                let received = stdout.received() + stderr.received();
                if idle.expired(Instant::now(), received, prompt_pending()) {
                    group.end();
                    break None;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    };

    let (stdout, truncated) = stdout.collect(PIPE_GRACE);
    let (mut stderr, cut) = stderr.collect(PIPE_GRACE);
    if cut {
        stderr.insert_str(0, LEFT_OUT);
    }

    Ok(match status {
        Some(status) => RunResult {
            stdout,
            stderr,
            exit_code: status.code().unwrap_or(1),
            truncated,
        },
        None => RunResult {
            stdout,
            stderr: if stderr.is_empty() {
                format!(
                    "Command showed no output for {}ms and was ended",
                    timeout_ms.unwrap_or_default()
                )
            } else {
                stderr
            },
            exit_code: 124,
            truncated,
        },
    })
}

/// When a silent command is ended. Neither time the user spends on a prompt
/// nor time the command spends talking counts: only silence does. The caller
/// says what time it is, so the rule holds without a clock.
struct IdleDeadline {
    timeout: Duration,
    deadline: Instant,
    /// Bytes the command had produced when it was last heard from.
    seen: u64,
}

impl IdleDeadline {
    fn starting(now: Instant, timeout: Duration) -> Self {
        Self {
            timeout,
            deadline: now + timeout,
            seen: 0,
        }
    }

    /// Whether the command has been silent for the whole timeout at `now`.
    /// `received` is every byte it has produced so far.
    fn expired(&mut self, now: Instant, received: u64, prompt_pending: bool) -> bool {
        if prompt_pending || received != self.seen {
            self.seen = received;
            self.deadline = now + self.timeout;
        }
        now >= self.deadline
    }
}

/// A pipe being read on its own thread, so a chatty child never blocks on a
/// full pipe buffer. It is read to its end; only `limit` bytes are kept.
struct Drain {
    buffer: Arc<Mutex<Vec<u8>>>,
    /// Bytes read so far; the idle timeout watches it move.
    received: Arc<AtomicU64>,
    limit: u64,
    keep: Keep,
    finished: mpsc::Receiver<()>,
}

/// Which part of a longer output is kept.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Keep {
    Start,
    End,
}

impl Drain {
    fn received(&self) -> u64 {
        self.received.load(Ordering::Relaxed)
    }

    /// What was kept as text, and whether more came, once the pipe closed or
    /// `grace` passed - whichever comes first. The reading thread ends by
    /// itself when the pipe finally closes.
    fn collect(self, grace: Duration) -> (String, bool) {
        let _ = self.finished.recv_timeout(grace);
        let bytes = std::mem::take(&mut *lock(&self.buffer));
        let cut = self.received() > self.limit;
        let text = match self.keep {
            Keep::Start => text_of(&bytes, cut),
            Keep::End => end_of(&bytes, self.limit as usize),
        };
        (text, cut)
    }
}

/// `bytes` as text. Where they were cut, a character the cut went through is
/// left out rather than shown as a broken one.
pub(crate) fn text_of(bytes: &[u8], cut: bool) -> String {
    let whole = match std::str::from_utf8(bytes) {
        Err(error) if cut && error.error_len().is_none() => &bytes[..error.valid_up_to()],
        _ => bytes,
    };
    String::from_utf8_lossy(whole).to_string()
}

/// The last `limit` of `bytes` as text, from the first whole character on.
fn end_of(bytes: &[u8], limit: usize) -> String {
    let mut end = &bytes[bytes.len().saturating_sub(limit)..];
    if end.len() < bytes.len() {
        while let [0x80..=0xBF, rest @ ..] = end {
            end = rest;
        }
    }
    String::from_utf8_lossy(end).to_string()
}

fn drain<R: Read + Send + 'static>(pipe: Option<R>, limit: u64, keep: Keep) -> Drain {
    let buffer = Arc::new(Mutex::new(Vec::new()));
    let received = Arc::new(AtomicU64::new(0));
    let (finished_sender, finished) = mpsc::channel();
    let shared = Arc::clone(&buffer);
    let counted = Arc::clone(&received);
    thread::spawn(move || {
        if let Some(mut pipe) = pipe {
            let mut chunk = [0u8; 8192];
            loop {
                match pipe.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => {
                        let before = counted.fetch_add(read as u64, Ordering::Relaxed);
                        let mut kept = lock(&shared);
                        match keep {
                            Keep::Start => {
                                let room = limit.saturating_sub(before).min(read as u64);
                                kept.extend_from_slice(&chunk[..room as usize]);
                            }
                            Keep::End => {
                                kept.extend_from_slice(&chunk[..read]);
                                // Twice the limit, so it is not moved for every chunk.
                                let limit = limit as usize;
                                if kept.len() > 2 * limit {
                                    let surplus = kept.len() - limit;
                                    kept.drain(..surplus);
                                }
                            }
                        }
                    }
                }
            }
        }
        let _ = finished_sender.send(());
    });
    Drain {
        buffer,
        received,
        limit,
        keep,
        finished,
    }
}

#[cfg(test)]
mod idle_deadline_tests {
    use super::*;

    const TIMEOUT: Duration = Duration::from_millis(300);

    fn after(start: Instant, millis: u64) -> Instant {
        start + Duration::from_millis(millis)
    }

    #[test]
    fn a_silent_command_expires_once_the_timeout_has_passed() {
        let start = Instant::now();
        let mut idle = IdleDeadline::starting(start, TIMEOUT);

        assert!(!idle.expired(after(start, 299), 0, false));
        assert!(idle.expired(after(start, 300), 0, false));
    }

    #[test]
    fn output_starts_the_wait_anew() {
        let start = Instant::now();
        let mut idle = IdleDeadline::starting(start, TIMEOUT);

        assert!(!idle.expired(after(start, 250), 10, false));
        // Past the first deadline, but not yet silent for the whole timeout.
        assert!(!idle.expired(after(start, 549), 10, false));
        assert!(idle.expired(after(start, 550), 10, false));
    }

    #[test]
    fn steady_output_keeps_a_command_alive_far_past_the_timeout() {
        let start = Instant::now();
        let mut idle = IdleDeadline::starting(start, TIMEOUT);

        for step in 1..=100 {
            assert!(!idle.expired(after(start, step * 200), step, false));
        }
    }

    #[test]
    fn an_open_prompt_starts_the_wait_anew_without_output() {
        let start = Instant::now();
        let mut idle = IdleDeadline::starting(start, TIMEOUT);

        assert!(!idle.expired(after(start, 10_000), 0, true));
        // The answer is in: from here on silence counts again.
        assert!(!idle.expired(after(start, 10_299), 0, false));
        assert!(idle.expired(after(start, 10_300), 0, false));
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    fn run(command: Command, timeout_ms: Option<u64>) -> std::io::Result<RunResult> {
        super::run(command, timeout_ms, None, None, &|| false)
    }

    fn shell(script: &str) -> Command {
        let mut command = Command::new("sh");
        command.args(["-c", script]);
        command
    }

    #[test]
    fn output_larger_than_the_pipe_buffer_does_not_run_into_the_timeout() {
        let started = Instant::now();
        let result = run(
            shell("head -c 300000 /dev/zero | tr '\\0' 'x'"),
            Some(5_000),
        )
        .unwrap();

        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout.len(), 300_000);
        assert!(started.elapsed() < Duration::from_secs(4));
    }

    #[test]
    fn a_command_that_outlives_the_timeout_is_killed_and_reports_124() {
        let result = run(shell("exec sleep 5"), Some(100)).unwrap();

        assert_eq!(result.exit_code, 124);
        assert_eq!(
            result.stderr,
            "Command showed no output for 100ms and was ended"
        );
    }

    #[test]
    fn an_open_prompt_keeps_a_silent_command_alive_past_the_timeout() {
        let result = super::run(shell("sleep 0.3"), Some(50), None, None, &|| true).unwrap();

        assert_eq!(result.exit_code, 0);
    }

    #[test]
    fn a_timed_out_command_takes_what_it_started_with_it() {
        let result = run(shell("sleep 30 & echo $!; wait"), Some(200)).unwrap();

        assert_eq!(result.exit_code, 124);
        let pid: i32 = result.stdout.trim().parse().unwrap();
        let gone = (0..60).any(|_| {
            if unsafe { libc::kill(pid, 0) } != 0 {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
            false
        });
        assert!(gone, "the background sleep outlived the timeout");
    }

    #[test]
    fn a_command_leads_a_session_of_its_own_and_so_has_no_terminal() {
        let mut group = GroupChild::spawn(&mut shell("sleep 5")).unwrap();
        let pid = group.child.id() as i32;

        assert_eq!(unsafe { libc::getsid(pid) }, pid);
        group.end();
    }

    #[test]
    fn a_grandchild_holding_the_pipes_does_not_hold_up_the_result() {
        let started = Instant::now();
        let result = run(shell("sleep 5 & echo done"), Some(5_000)).unwrap();

        assert_eq!(result.exit_code, 0);
        assert_eq!(
            result.stdout,
            "done
"
        );
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn stdin_is_written_and_closed() {
        let result = super::run(
            shell("cat"),
            Some(5_000),
            Some("from stdin\n".into()),
            None,
            &|| false,
        )
        .unwrap();
        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "from stdin\n");
    }

    #[test]
    fn what_is_printed_beyond_the_limit_is_left_out_and_said() {
        let result = super::run(
            shell("head -c 300000 /dev/zero | tr '\\0' 'x'"),
            Some(5_000),
            None,
            Some(1_000),
            &|| false,
        )
        .unwrap();

        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout.len(), 1_000);
        assert!(result.truncated);
    }

    #[test]
    fn of_long_errors_the_end_is_kept_where_the_reason_stands() {
        let result = run(
            shell("head -c 900000 /dev/zero | tr '\\0' 'x' >&2; echo 'error: no' >&2; exit 1"),
            Some(5_000),
        )
        .unwrap();

        assert!(result.stderr.starts_with(LEFT_OUT));
        assert!(result.stderr.ends_with("xerror: no\n"));
        assert_eq!(
            result.stderr.len(),
            LEFT_OUT.len() + MAX_STDERR_BYTES as usize
        );
        assert!(!result.truncated);
    }

    #[test]
    fn a_character_the_cut_goes_through_is_left_out() {
        assert_eq!(end_of("äb".as_bytes(), 2), "b");
        assert_eq!(text_of(&"aä".as_bytes()[..2], true), "a");
        assert_eq!(text_of(&"aä".as_bytes()[..2], false), "a\u{fffd}");
    }

    #[test]
    fn exit_code_and_stderr_are_reported() {
        let result = run(shell("echo oops >&2; exit 3"), None).unwrap();

        assert_eq!(result.exit_code, 3);
        assert_eq!(result.stderr, "oops\n");
    }

    #[test]
    fn the_login_path_and_optional_locks_reach_the_command() {
        let mut command = shell("echo \"$PATH\"; echo \"$GIT_OPTIONAL_LOCKS\"");
        apply_runner_environment(&mut command, Some("/cogno/login/bin:/usr/bin:/bin".into()));

        let result = run(command, Some(5_000)).unwrap();

        assert_eq!(result.exit_code, 0);
        assert_eq!(result.stdout, "/cogno/login/bin:/usr/bin:/bin\n0\n");
    }

    #[test]
    fn without_a_login_path_the_process_path_stays() {
        let mut command = shell("echo \"$PATH\"");
        apply_runner_environment(&mut command, None);

        let result = run(command, Some(5_000)).unwrap();

        assert_eq!(result.stdout.trim_end(), std::env::var("PATH").unwrap());
    }
}

#[cfg(all(test, windows))]
mod windows_tests {
    use super::*;
    use sysinfo::{ProcessesToUpdate, System};

    fn ping_with(marker: &str) -> bool {
        let mut system = System::new();
        system.refresh_processes(ProcessesToUpdate::All, true);
        system.processes().values().any(|process| {
            process
                .cmd()
                .iter()
                .any(|argument| argument.to_string_lossy().contains(marker))
        })
    }

    #[test]
    fn a_timed_out_command_takes_what_it_started_with_it() {
        // The pings start after the command joined the job; `start /B`
        // leaves the first one running on its own.
        let marker = "54321";
        let mut command = Command::new("cmd");
        command.args([
            "/C",
            "ping -n 2 127.0.0.1 >nul & start /B ping -n 30 -w 54321 127.0.0.1 >nul & ping -n 30 -w 54321 127.0.0.1 >nul",
        ]);
        let result = run(command, Some(1_500), None, None, &|| false).unwrap();

        assert_eq!(result.exit_code, 124);
        let gone = (0..100).any(|_| {
            if !ping_with(marker) {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
            false
        });
        assert!(gone, "what the command started outlived the timeout");
    }

    #[test]
    fn optional_locks_reach_the_command() {
        let mut command = Command::new("cmd");
        command.args(["/C", "echo %GIT_OPTIONAL_LOCKS%"]);
        apply_runner_environment(&mut command, None);

        let result = run(command, Some(5_000), None, None, &|| false).unwrap();

        assert_eq!(result.stdout.trim_end(), "0");
    }

    #[test]
    fn a_grandchild_holding_the_pipes_does_not_hold_up_the_result() {
        // `start /B` leaves ping running in the background with the inherited
        // pipes after cmd exits.
        let mut command = Command::new("cmd");
        command.args(["/C", "start /B ping -n 6 127.0.0.1 & echo done"]);
        let started = Instant::now();
        let result = run(command, Some(10_000), None, None, &|| false).unwrap();

        assert_eq!(result.exit_code, 0);
        assert!(result.stdout.contains("done"));
        assert!(started.elapsed() < Duration::from_secs(4));
    }
}
