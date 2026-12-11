//! What a process inherited, read from the processes above it. A coding agent
//! starts its MCP servers with a few variables only (Codex: HOME, PATH and the
//! like); `cogno mcp` then no longer has `COGNO_TERMINAL_ID` and `COGNO_HOST`.
//! The agent itself still has them: the shell of the terminal started it with
//! everything. So they are read from the nearest process above that has them.

use std::ffi::OsString;
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};

/// Further up there is no shell of a terminal, only the system.
const MOST_PROCESSES_UP: usize = 32;

/// The environment of the nearest process above this one in which `name` is
/// set and not empty; `None` when none is, or the system tells no parents.
pub fn nearest_with(name: &str) -> Option<Vec<(String, String)>> {
    let mut system = System::new();
    let mut current = Pid::from_u32(std::process::id());
    for _ in 0..MOST_PROCESSES_UP {
        current = refreshed(&mut system, current)?.parent()?;
        let variables = variables_of(refreshed(&mut system, current)?.environ());
        if variables
            .iter()
            .any(|(variable, value)| variable == name && !value.is_empty())
        {
            return Some(variables);
        }
    }
    None
}

/// The process as it is now, with its parent and its environment.
fn refreshed(system: &mut System, pid: Pid) -> Option<&sysinfo::Process> {
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing().with_environ(UpdateKind::Always),
    );
    system.process(pid)
}

/// `NAME=value` entries as pairs; one that is not text or has no `=` is left out.
fn variables_of(environ: &[OsString]) -> Vec<(String, String)> {
    environ
        .iter()
        .filter_map(|entry| entry.to_str())
        .filter_map(|entry| entry.split_once('='))
        .map(|(name, value)| (name.to_string(), value.to_string()))
        .collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn splits_entries_into_names_and_values() {
        let environ = [
            OsString::from("COGNO_TERMINAL_ID=abc"),
            OsString::from("NOTE=a=b"),
            OsString::from("broken"),
        ];
        assert_eq!(
            variables_of(&environ),
            vec![
                ("COGNO_TERMINAL_ID".to_string(), "abc".to_string()),
                ("NOTE".to_string(), "a=b".to_string()),
            ]
        );
    }

    #[test]
    fn finds_nothing_for_a_name_no_process_above_has() {
        assert_eq!(nearest_with("COGNO_NO_PROCESS_HAS_THIS"), None);
    }
}
