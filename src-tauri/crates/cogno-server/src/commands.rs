//! The commands beside `run`. They ask the service and talk to the user;
//! nothing here reads or writes the service's files.

use std::io::{BufRead, Write};
use std::path::Path;

use crate::control::{Ask, Machine, Running, Say, Told};

/// Where a command asks and says things.
pub struct Terminal<'a> {
    input: Box<dyn BufRead + 'a>,
    output: Box<dyn Write + 'a>,
    /// Drops what was typed and not read yet.
    forget_typed: fn(),
}

impl<'a> Terminal<'a> {
    pub fn of_this_process() -> Self {
        Self {
            input: Box::new(std::io::stdin().lock()),
            output: Box::new(std::io::stdout()),
            forget_typed: || {
                // SAFETY: on anything but a terminal it fails and changes nothing.
                unsafe { libc::tcflush(libc::STDIN_FILENO, libc::TCIFLUSH) };
            },
        }
    }

    #[cfg(test)]
    pub fn of(input: impl BufRead + 'a, output: impl Write + 'a) -> Self {
        Self {
            input: Box::new(input),
            output: Box::new(output),
            forget_typed: || {},
        }
    }

    fn say(&mut self, text: &str) {
        let _ = writeln!(self.output, "{text}");
    }

    /// The line typed after `question`; none when nothing more can be typed.
    /// An answer is to a question: what was typed before it does not count.
    fn ask(&mut self, question: &str) -> Option<String> {
        (self.forget_typed)();
        let _ = write!(self.output, "{question} ");
        let _ = self.output.flush();
        let mut line = String::new();
        match self.input.read_line(&mut line) {
            Ok(read) if read > 0 => Some(line.trim().to_string()),
            _ => None,
        }
    }
}

pub fn pair(home: &Path, terminal: &mut Terminal) -> Result<(), String> {
    let mut service = Running::reach(home)?;
    service.send(&Ask::Pair)?;
    loop {
        match service.told()? {
            Told::Open {
                name,
                invitation,
                minutes,
            } => {
                terminal.say(&format!("Pairing is open for {minutes} minutes."));
                terminal.say("");
                terminal.say("On your other machine, open Remote Machines in Cogno.");
                terminal.say(&format!(
                    "In the same network it finds \"{name}\" by itself."
                ));
                if let Some(invitation) = invitation {
                    terminal.say("From another network, pair with this invitation:");
                    terminal.say("");
                    terminal.say(&format!("  {invitation}"));
                }
                terminal.say("");
                terminal.say("Waiting for a machine. Ctrl-C closes pairing.");
            }
            Told::Busy => return Err("Pairing is open in another terminal already.".to_string()),
            Told::Asked { id, name } => {
                let question = format!("\"{name}\" wants to pair. Continue? [y/N]");
                let answer = terminal.ask(&question).unwrap_or_default();
                let go = matches!(answer.to_ascii_lowercase().as_str(), "y" | "yes");
                service.send(&Say::Continue { id, go })?;
            }
            Told::Number { id, name } => {
                let question = format!("Type the number that \"{name}\" shows:");
                let number = terminal.ask(&question).unwrap_or_default();
                service.send(&Say::Typed { id, number })?;
            }
            Told::Accepted { name } => {
                terminal.say(&format!("Accepted. Confirm it on \"{name}\" now."));
            }
            Told::WrongNumber => {
                terminal.say("That is not the number. Nothing was paired.");
                terminal.say("Wait ten seconds before you try again from the other machine.");
            }
            Told::Ended => terminal.say("Waiting for a machine."),
            Told::TooOld { name } => terminal.say(&format!(
                "\"{name}\" asked to pair. Its Cogno is too old for that. Update Cogno there."
            )),
            Told::Paired { name } => {
                terminal.say(&format!("Paired with \"{name}\"."));
                return Ok(());
            }
            Told::Closed => {
                terminal.say("Pairing is closed. Nothing was paired.");
                return Ok(());
            }
            Told::Machines { .. } | Told::Removed | Told::Failed { .. } => return Err(unexpected()),
        }
    }
}

pub fn machines(home: &Path, terminal: &mut Terminal) -> Result<(), String> {
    let machines = paired(home)?;
    if machines.is_empty() {
        terminal.say("No machine is paired. Pair one with: cogno-server pair");
    }
    for line in listed(&machines) {
        terminal.say(&line);
    }
    Ok(())
}

pub fn remove(home: &Path, terminal: &mut Terminal) -> Result<(), String> {
    let machines = paired(home)?;
    if machines.is_empty() {
        terminal.say("No machine is paired.");
        return Ok(());
    }
    for (number, line) in listed(&machines).iter().enumerate() {
        terminal.say(&format!("{:>2}  {line}", number + 1));
    }
    terminal.say("");
    let question = format!("Which one do you want to remove? [1-{}]", machines.len());
    let chosen = terminal.ask(&question).unwrap_or_default();
    let chosen = chosen
        .parse::<usize>()
        .ok()
        .and_then(|number| number.checked_sub(1));
    let Some(machine) = chosen.and_then(|index| machines.get(index)) else {
        terminal.say("Nothing was removed.");
        return Ok(());
    };
    let id = machine.id.clone();
    let Told::Removed = Running::ask(home, &Ask::Remove { id })? else {
        return Err(unexpected());
    };
    let name = &machine.name;
    terminal.say(&format!(
        "Removed \"{name}\". The shells it started here are closed."
    ));
    Ok(())
}

fn paired(home: &Path) -> Result<Vec<Machine>, String> {
    match Running::ask(home, &Ask::Machines)? {
        Told::Machines { machines } => Ok(machines),
        _ => Err(unexpected()),
    }
}

/// How many characters of an id are shown: names tell machines apart, this
/// tells which one a name belongs to.
const ID_START: usize = 8;

/// A line for each machine: its name, the start of its id, whether it is
/// connected.
fn listed(machines: &[Machine]) -> Vec<String> {
    let widest = machines.iter().map(|machine| machine.name.chars().count());
    let widest = widest.max().unwrap_or_default();
    machines
        .iter()
        .map(|machine| {
            let id: String = machine.id.chars().take(ID_START).collect();
            let connected = if machine.connected { "  connected" } else { "" };
            format!("{:widest$}  {id}{connected}", machine.name)
        })
        .collect()
}

fn unexpected() -> String {
    "cogno-server answered something else. Restart it.".to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::control::{line_of, socket_path};
    use crate::home;
    use std::os::unix::net::UnixListener;

    /// What a command shows when the service tells it `told`, one after the
    /// other, and the user types `typed`.
    fn shown_when(
        told: &[Told],
        typed: &str,
        command: fn(&Path, &mut Terminal) -> Result<(), String>,
    ) -> String {
        let folder = home::tests::temp();
        std::fs::create_dir_all(&folder).unwrap();
        let service = UnixListener::bind(socket_path(&folder)).unwrap();
        let told: String = told.iter().map(line_of).collect();
        let answering = std::thread::spawn(move || {
            let (mut command, _) = service.accept().unwrap();
            let mut asked = std::io::BufReader::new(command.try_clone().unwrap());
            asked.read_line(&mut String::new()).unwrap();
            command.write_all(told.as_bytes()).unwrap();
            // It stays for as long as the command does.
            let _ = std::io::copy(&mut asked, &mut std::io::sink());
        });
        let mut shown = Vec::new();
        command(&folder, &mut Terminal::of(typed.as_bytes(), &mut shown)).unwrap();
        answering.join().unwrap();
        String::from_utf8(shown).unwrap()
    }

    fn open(invitation: Option<&str>) -> Told {
        Told::Open {
            name: "pi".to_string(),
            invitation: invitation.map(str::to_string),
            minutes: 5,
        }
    }

    #[test]
    fn pairing_shows_the_invitation_and_says_which_machine_is_too_old() {
        let too_old = Told::TooOld {
            name: "MacBook".to_string(),
        };

        let shown = shown_when(&[open(Some("abc123")), too_old, Told::Closed], "", pair);

        assert!(shown.contains("Pairing is open for 5 minutes."), "{shown}");
        assert!(shown.contains("\n  abc123\n"), "{shown}");
        assert!(
            shown.contains("\"MacBook\" asked to pair. Its Cogno is too old"),
            "{shown}"
        );
        assert!(
            shown.ends_with("Pairing is closed. Nothing was paired.\n"),
            "{shown}"
        );
    }

    #[test]
    fn without_a_relay_no_invitation_is_shown_and_no_answer_declines() {
        let asked = Told::Asked {
            id: 1,
            name: "MacBook".to_string(),
        };

        let shown = shown_when(&[open(None), asked, Told::Closed], "", pair);

        assert!(!shown.contains("invitation"), "{shown}");
        assert!(
            shown.contains("\"MacBook\" wants to pair. Continue? [y/N]"),
            "{shown}"
        );
    }

    #[test]
    fn machines_are_listed_in_columns_with_the_start_of_their_id() {
        let machine = |name: &str, id: &str, connected| Machine {
            id: id.to_string(),
            name: name.to_string(),
            connected,
        };
        let machines = vec![
            machine("MacBook", "3f9a2c1b77aa", true),
            machine("MacBook 2", "81ffe01200bb", false),
        ];

        assert_eq!(
            listed(&machines),
            ["MacBook    3f9a2c1b  connected", "MacBook 2  81ffe012"]
        );
    }

    #[test]
    fn removing_takes_a_number_from_the_list_and_nothing_else() {
        let machines = Told::Machines {
            machines: vec![Machine {
                id: "3f9a2c1b77aa".to_string(),
                name: "MacBook".to_string(),
                connected: false,
            }],
        };

        for typed in ["2\n", "0\n", "MacBook\n", ""] {
            let shown = shown_when(std::slice::from_ref(&machines), typed, remove);
            assert!(shown.contains(" 1  MacBook  3f9a2c1b"), "{shown}");
            assert!(shown.ends_with("Nothing was removed.\n"), "{shown}");
        }
    }
}
