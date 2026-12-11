//! Runs a coding agent's own command line for the Coding Agents panel: to
//! enter Cogno as the agent's MCP server, take it out again, or ask whether
//! it is there (`claude mcp add|remove|get`, `codex mcp ...`). Which agent
//! gets which arguments is the feature's to know; here only a program is run
//! and its exit code told. Its output is not read: what an agent prints
//! changes between versions, its exit code says enough.
//!
//! Cogno does not edit an agent's config files itself. The agent knows its
//! own format, its own approvals and where it keeps them; writing them from
//! outside is what made the hooks break (ARCHITECTURE.md 3.2).

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::commands::process_group::GroupChild;

/// An agent may check the server it was asked about by starting it: that
/// takes a moment, never this long.
const PATIENCE: Duration = Duration::from_secs(30);
/// How long the login environment found at the start may still take.
const LOGIN_WAIT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Default, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AgentProgramRun {
    /// The program is in the PATH a terminal started now would get.
    pub found: bool,
    /// `None` when it was not found, did not start or took too long.
    pub exit_code: Option<i32>,
}

/// Runs `program` with `args`, found in the PATH a terminal gets and with what
/// the login shell exports, from the home folder, with nothing to read and
/// nothing printed.
#[tauri::command]
pub async fn run_agent_program(program: String, args: Vec<String>) -> AgentProgramRun {
    tauri::async_runtime::spawn_blocking(move || {
        use cogno_host::login_environment::{current_path, get_login_environment};
        // The PATH found at the start serves nearly always; an agent installed
        // since then is only in the one a login shell gives now.
        let remembered = get_login_environment(LOGIN_WAIT).path;
        find(&program, remembered.as_deref())
            .or_else(|| find(&program, current_path().as_deref()))
            .map(|(found, path)| {
                // The one remembered now: `current_path` may just have renewed it.
                let variables = get_login_environment(Duration::ZERO).variables;
                run(&found, &args, &path, &variables)
            })
            .unwrap_or_default()
    })
    .await
    .unwrap_or_default()
}

/// What coding agents run as `cogno mcp`; its path stays the same across
/// updates of Cogno. On Unix the starter in the Cogno home. On Windows the
/// binary itself: the starter there is a `.cmd`, and node (Claude Code)
/// starts no `.cmd` without a shell, while an update of Cogno lands in the
/// folder it was installed to, so the binary's path holds as well.
#[tauri::command]
pub fn cogno_starter_path() -> Result<String, String> {
    #[cfg(windows)]
    {
        std::env::current_exe()
            .map(|binary| binary.display().to_string())
            .map_err(|error| format!("this Cogno's binary is unknown: {error}"))
    }
    #[cfg(not(windows))]
    {
        let endpoint = crate::host_endpoint::own_host_endpoint()?;
        let home = endpoint
            .parent()
            .ok_or_else(|| "the Cogno home is unknown".to_string())?;
        Ok(cogno_host::starter::starter_path(home)
            .display()
            .to_string())
    }
}

/// The program in `path`, with that path.
fn find(program: &str, path: Option<&str>) -> Option<(PathBuf, String)> {
    let path = path?;
    // `which` adds the PATHEXT endings on Windows (`codex` finds `codex.cmd`).
    let found = which::which_in(program, Some(path), home()).ok()?;
    Some((found, path.to_string()))
}

fn run(
    program: &Path,
    args: &[String],
    path: &str,
    variables: &[(String, String)],
) -> AgentProgramRun {
    let mut command = Command::new(program);
    command
        .args(args)
        .current_dir(home())
        // What an rc file exports reaches the agent as in a terminal: where
        // its config is (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`) decides which
        // config gets Cogno, and it must be the one the terminal's agent reads.
        .envs(variables.iter().map(|(name, value)| (name, value)))
        // An agent written in node finds `node` the way a terminal would.
        .env("PATH", path)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cogno_host::console::without_console_window(&mut command);
    AgentProgramRun {
        found: true,
        exit_code: GroupChild::spawn(&mut command)
            .ok()
            .and_then(|group| exit_code_within(group, Instant::now() + PATIENCE)),
    }
}

/// The exit code, if the program ends by `deadline`; past it the program
/// and what it started are ended (an agent may start the server it checks).
fn exit_code_within(mut group: GroupChild, deadline: Instant) -> Option<i32> {
    loop {
        match group.child.try_wait() {
            Ok(Some(status)) => return status.code(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
            _ => {
                group.end();
                return None;
            }
        }
    }
}

fn home() -> PathBuf {
    dirs::home_dir().unwrap_or_else(std::env::temp_dir)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;

    fn folder_with_script(name: &str, body: &str) -> std::path::PathBuf {
        let folder =
            std::env::temp_dir().join(format!("cogno-agent-program-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join(name);
        fs::write(&file, format!("#!/bin/sh\n{body}\n")).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        folder
    }

    #[test]
    fn a_program_in_the_path_runs_and_its_exit_code_is_told() {
        let folder = folder_with_script("cogno-test-agent", r#"[ "$1" = get ] && exit 1; exit 0"#);
        let path = format!("{}:/bin:/usr/bin", folder.display());
        let (found, path) = find("cogno-test-agent", Some(&path)).expect("found");

        assert_eq!(run(&found, &["get".into()], &path, &[]).exit_code, Some(1));
        assert_eq!(run(&found, &["add".into()], &path, &[]).exit_code, Some(0));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn the_program_gets_what_the_login_shell_exports() {
        let folder = folder_with_script(
            "cogno-test-agent",
            r#"[ "$COGNO_TEST_CONFIG_DIR" = /work ] && exit 0; exit 1"#,
        );
        let path = format!("{}:/bin:/usr/bin", folder.display());
        let (found, path) = find("cogno-test-agent", Some(&path)).expect("found");
        let exported = [("COGNO_TEST_CONFIG_DIR".to_string(), "/work".to_string())];

        assert_eq!(run(&found, &[], &path, &exported).exit_code, Some(0));
        assert_eq!(run(&found, &[], &path, &[]).exit_code, Some(1));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_program_past_its_time_is_ended_with_what_it_started() {
        let mut command = Command::new("sh");
        command
            .args(["-c", "sleep 30 & echo $! > \"$0\"; wait"])
            .arg(std::env::temp_dir().join(format!("cogno-agent-{}", uuid::Uuid::new_v4())));
        let pid_file = PathBuf::from(command.get_args().nth(2).unwrap());
        let group = GroupChild::spawn(&mut command).unwrap();

        assert_eq!(
            exit_code_within(group, Instant::now() + Duration::from_millis(300)),
            None
        );
        let pid: i32 = fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        let gone = (0..60).any(|_| {
            if unsafe { libc::kill(pid, 0) } != 0 {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
            false
        });
        assert!(gone, "what the program started outlived it");
        fs::remove_file(pid_file).unwrap();
    }

    #[test]
    fn a_program_not_in_the_path_is_not_found() {
        assert!(find("cogno-no-such-agent", Some("/bin:/usr/bin")).is_none());
        assert!(find("sh", None).is_none());
        assert!(!AgentProgramRun::default().found);
    }
}
