//! How a command talks to the running service: over a socket in its home,
//! one message a line, as JSON. The service owns the endpoint and the paired
//! machines; a command that wrote those files itself would leave the service
//! taking a machine that was removed.

use std::io::{BufRead, BufReader, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

const SOCKET_NAME: &str = "control.sock";

pub fn socket_path(home: &Path) -> PathBuf {
    home.join(SOCKET_NAME)
}

/// What a command asks the service for, as the first line it sends.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "do", rename_all = "camelCase")]
pub enum Ask {
    /// Answered with `Told::Machines`.
    Machines,
    /// Answered with `Told::Removed`.
    Remove { id: String },
    /// Opens pairing for as long as the connection stays. What happens
    /// comes as it happens, and the command answers with `Say`.
    Pair,
}

/// What the user answered while pairing.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "say", rename_all = "camelCase")]
pub enum Say {
    /// Whether the pairing `id` goes on.
    Continue { id: u64, go: bool },
    /// The number the other machine shows, as it was typed here.
    Typed { id: u64, number: String },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Machine {
    pub id: String,
    pub name: String,
    pub connected: bool,
}

/// What the service tells a command.
#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "camelCase")]
pub enum Told {
    Machines {
        machines: Vec<Machine>,
    },
    Removed,
    Failed {
        why: String,
    },
    /// Pairing is open. `invitation` is none without a relay.
    Open {
        name: String,
        invitation: Option<String>,
        minutes: u64,
    },
    /// Another `pair` runs.
    Busy,
    /// The machine that calls itself `name` asks to pair.
    Asked {
        id: u64,
        name: String,
    },
    /// It shows its number now.
    Number {
        id: u64,
        name: String,
    },
    /// The number typed is the one it shows. It has to confirm too.
    Accepted {
        name: String,
    },
    WrongNumber,
    /// A pairing is over and nothing was paired.
    Ended,
    /// Its Cogno is too old to pair with a server.
    TooOld {
        name: String,
    },
    Paired {
        name: String,
    },
    /// The time pairing stays open is over.
    Closed,
}

/// The running service, as a command reaches it.
pub struct Running {
    reader: BufReader<UnixStream>,
    writer: UnixStream,
}

impl Running {
    pub fn reach(home: &Path) -> Result<Self, String> {
        let stream = UnixStream::connect(socket_path(home))
            .map_err(|_| "cogno-server is not running. Start it with: cogno-server run")?;
        let writer = stream.try_clone().map_err(|error| error.to_string())?;
        Ok(Self {
            reader: BufReader::new(stream),
            writer,
        })
    }

    pub fn send(&mut self, message: &impl Serialize) -> Result<(), String> {
        let line = line_of(message);
        self.writer
            .write_all(line.as_bytes())
            .map_err(|_| stopped())
    }

    /// What the service says next. That it failed is how the command ends.
    pub fn told(&mut self) -> Result<Told, String> {
        let mut line = String::new();
        match self.reader.read_line(&mut line) {
            Ok(read) if read > 0 => match read_line(&line).ok_or_else(stopped)? {
                Told::Failed { why } => Err(why),
                told => Ok(told),
            },
            _ => Err(stopped()),
        }
    }

    /// Asks once and takes the answer.
    pub fn ask(home: &Path, ask: &Ask) -> Result<Told, String> {
        let mut service = Self::reach(home)?;
        service.send(ask)?;
        service.told()
    }
}

fn stopped() -> String {
    "cogno-server stopped.".to_string()
}

pub fn line_of(message: &impl Serialize) -> String {
    let mut line = serde_json::to_string(message).expect("a message is JSON");
    line.push('\n');
    line
}

pub fn read_line<T: DeserializeOwned>(line: &str) -> Option<T> {
    serde_json::from_str(line).ok()
}

/// Takes the socket for a service that starts. It is the lock against a
/// second one too: a socket that answers belongs to a service that runs. One
/// nobody answers at was left behind and is replaced.
pub fn take(home: &Path) -> Result<tokio::net::UnixListener, String> {
    let path = socket_path(home);
    let failed = |error: std::io::Error| format!("Could not open {}: {error}", path.display());
    // Two that start at once look and bind one after the other.
    let _starting = lock_folder(home).map_err(failed)?;
    if UnixStream::connect(&path).is_ok() {
        return Err("cogno-server is already running.".to_string());
    }
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(failed(error)),
        _ => {}
    }
    let listener = tokio::net::UnixListener::bind(&path).map_err(failed)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).map_err(failed)?;
    Ok(listener)
}

/// Holds `folder` for this process alone until what comes back is dropped.
fn lock_folder(folder: &Path) -> std::io::Result<std::fs::File> {
    let held = std::fs::File::open(folder)?;
    // SAFETY: the descriptor is open for as long as `held` lives.
    if unsafe { libc::flock(held.as_raw_fd(), libc::LOCK_EX) } != 0 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(held)
}

/// Whether the user of this service is at the other end. The home keeps
/// others from the socket already, and this does not depend on it.
pub fn is_this_user(stream: &tokio::net::UnixStream) -> bool {
    // SAFETY: takes nothing and cannot fail.
    let this_user = unsafe { libc::geteuid() };
    stream
        .peer_cred()
        .is_ok_and(|other| other.uid() == this_user)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::home;

    #[tokio::test]
    async fn the_socket_keeps_a_second_service_out_and_one_left_behind_is_replaced() {
        let folder = home::tests::temp();
        home::open(&folder).unwrap();

        let running = take(&folder).unwrap();
        let second = take(&folder).unwrap_err();
        assert_eq!(second, "cogno-server is already running.");
        let mode = std::fs::metadata(socket_path(&folder)).unwrap();
        assert_eq!(mode.permissions().mode() & 0o777, 0o600);

        // It ended without taking its socket along.
        drop(running);
        assert!(socket_path(&folder).exists());
        let again = take(&folder).unwrap();
        let connected = again.accept();
        let command = tokio::net::UnixStream::connect(socket_path(&folder));
        let (service_end, _command) = tokio::join!(connected, command);
        assert!(is_this_user(&service_end.unwrap().0));
    }

    #[test]
    fn a_command_without_a_service_says_how_to_start_it() {
        let refused = Running::ask(&home::tests::temp(), &Ask::Machines).unwrap_err();

        assert!(refused.contains("cogno-server run"), "{refused}");
    }
}
