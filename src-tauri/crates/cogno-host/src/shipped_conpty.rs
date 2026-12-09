//! The ConPTY Cogno ships on Windows (ARCHITECTURE.md 2.7.1): `conpty.dll`
//! and the console host it starts, `OpenConsole.exe`, in the folder `conpty`
//! beside the executable.
//!
//! The ConPTY of the system answers a program's question for the terminal's
//! device attributes itself and swallows what the terminal answers to others,
//! so a program that asks the terminal what it can do never hears. The one
//! shipped passes both through.
//!
//! `portable-pty` uses a `conpty.dll` it can load by that name, and the
//! system's otherwise. It is loaded here first, by its full path: a library
//! that is loaded is found by its name, and nothing on the search path can
//! take its place. Without `OpenConsole.exe` beside it the library falls back
//! to the console host of the system and says nothing, so that is looked for
//! too.

use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::Once;

use winapi::um::libloaderapi::{LoadLibraryExW, LOAD_WITH_ALTERED_SEARCH_PATH};

const FOLDER: &str = "conpty";
const LIBRARY: &str = "conpty.dll";
const CONSOLE_HOST: &str = "OpenConsole.exe";

/// Loads the shipped ConPTY, once, before the first PTY is opened. An
/// installation without it still has terminals - in the ConPTY of the system
/// - and says so in the log.
pub(crate) fn use_it() {
    static ONCE: Once = Once::new();
    ONCE.call_once(|| {
        let loaded = folder()
            .ok_or_else(|| "the executable's folder is not known".to_string())
            .and_then(|folder| library_in(&folder))
            .and_then(|library| load(&library));
        if let Err(why) = loaded {
            log::warn!(
                target: "pty",
                "The ConPTY shipped with Cogno is not used ({why}): shells run in the one of Windows, where a program that asks the terminal what it can do gets no answer."
            );
        }
    });
}

/// Where the shipped ConPTY lies: beside the executable.
#[cfg(not(test))]
fn folder() -> Option<PathBuf> {
    let executable = std::env::current_exe().ok()?;
    Some(executable.parent()?.join(FOLDER))
}

/// The tests of this crate run beside no installation: theirs is the one
/// `scripts/conpty.mjs` fetched, so that they run in what is shipped.
#[cfg(test)]
pub(crate) fn folder() -> Option<PathBuf> {
    let workspace = Path::new(env!("CARGO_MANIFEST_DIR")).parent()?.parent()?;
    Some(workspace.join(FOLDER))
}

/// The library in `folder`, when the console host it starts is there too.
fn library_in(folder: &Path) -> Result<PathBuf, String> {
    for file in [LIBRARY, CONSOLE_HOST] {
        if !folder.join(file).is_file() {
            return Err(format!("{} is missing", folder.join(file).display()));
        }
    }
    Ok(folder.join(LIBRARY))
}

fn load(library: &Path) -> Result<(), String> {
    let path: Vec<u16> = library.as_os_str().encode_wide().chain(Some(0)).collect();
    // SAFETY: `path` is a NUL-terminated wide string that lives across the
    // call. The module is never freed: it serves every PTY of the process.
    let module = unsafe {
        LoadLibraryExW(
            path.as_ptr(),
            std::ptr::null_mut(),
            LOAD_WITH_ALTERED_SEARCH_PATH,
        )
    };
    if module.is_null() {
        return Err(format!(
            "{} could not be loaded: {}",
            library.display(),
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder_with(files: &[&str]) -> PathBuf {
        let folder =
            std::env::temp_dir().join(format!("cogno-conpty-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        for file in files {
            std::fs::write(folder.join(file), b"").unwrap();
        }
        folder
    }

    /// A new pin, or a new `portable-pty`, that no longer work together
    /// would leave every shell in the ConPTY of Windows and say so only in
    /// the log of an installation.
    #[test]
    fn a_shell_runs_in_the_console_host_that_is_shipped() {
        use crate::protocol::TerminalSize;
        use std::time::{Duration, Instant};

        let shipped = folder().unwrap().join(CONSOLE_HOST);
        assert!(
            shipped.is_file(),
            "{} is missing: `pnpm conpty` fetches it",
            shipped.display()
        );

        let pty = crate::shell_process::open_pty(TerminalSize { cols: 80, rows: 24 }).unwrap();
        let mut shell = pty
            .slave
            .spawn_command(portable_pty::CommandBuilder::new("cmd.exe"))
            .unwrap();

        let me = sysinfo::Pid::from_u32(std::process::id());
        let mut processes = sysinfo::System::new();
        let started = Instant::now();
        let mut runs_in_it = false;
        while !runs_in_it && started.elapsed() < Duration::from_secs(10) {
            std::thread::sleep(Duration::from_millis(50));
            processes.refresh_processes(sysinfo::ProcessesToUpdate::All, true);
            runs_in_it = processes.processes().values().any(|process| {
                process.parent() == Some(me) && process.exe() == Some(shipped.as_path())
            });
        }
        let _ = shell.kill();

        assert!(runs_in_it, "no {} under this process", shipped.display());
    }

    #[test]
    fn the_library_counts_only_with_the_console_host_beside_it() {
        let whole = folder_with(&[LIBRARY, CONSOLE_HOST]);
        assert_eq!(library_in(&whole), Ok(whole.join(LIBRARY)));

        // Alone it would start the console host of the system and say nothing.
        let alone = folder_with(&[LIBRARY]);
        assert!(library_in(&alone).unwrap_err().contains(CONSOLE_HOST));

        let empty = folder_with(&[]);
        assert!(library_in(&empty).unwrap_err().contains(LIBRARY));

        for folder in [whole, alone, empty] {
            std::fs::remove_dir_all(folder).unwrap();
        }
    }

    #[test]
    fn a_file_that_is_no_library_is_not_loaded_and_says_why() {
        let folder = folder_with(&[LIBRARY, CONSOLE_HOST]);
        let why = load(&folder.join(LIBRARY)).unwrap_err();
        assert!(why.contains("could not be loaded"), "{why}");
        std::fs::remove_dir_all(folder).unwrap();
    }
}
