//! `cogno-server` (ARCHITECTURE.md 2.7.4): holds Cogno's host on a machine
//! without the app. `run` is the service: the host, and pairing as a server,
//! which is reached and reaches nobody. The other commands talk to it over a
//! socket in its home (`control`) and never touch its files themselves.

#![cfg(unix)]

mod commands;
mod control;
mod home;
mod service;
mod shell;

use std::io::Write;

use clap::{Parser, Subcommand};

/// The scripts of the shell integration, as `build.rs` found them.
mod integration {
    include!(concat!(env!("OUT_DIR"), "/integration.rs"));
}

/// The relay machines in other networks reach this one through.
const DEFAULT_RELAY: &str = "https://relay.cogno.rocks";

#[derive(Parser)]
#[command(
    name = "cogno-server",
    version,
    about = "Cogno's shells on a machine without the app"
)]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Starts cogno-server and keeps it running
    Run {
        /// The relay for machines in other networks, or "off" for the local network only
        #[arg(long, value_name = "URL|off", default_value = DEFAULT_RELAY)]
        relay: String,
    },
    /// Pairs a machine with this one
    Pair,
    /// Shows the paired machines
    Machines,
    /// Removes a paired machine
    Remove,
}

/// What the host and pairing warn of goes to where the service was started.
struct Warnings;

impl log::Log for Warnings {
    fn enabled(&self, metadata: &log::Metadata) -> bool {
        metadata.level() <= log::Level::Warn
    }
    fn log(&self, record: &log::Record) {
        if self.enabled(record.metadata()) {
            // Where it was started may be gone: then nobody reads it.
            let _ = writeln!(std::io::stderr(), "{}: {}", record.target(), record.args());
        }
    }
    fn flush(&self) {}
}

/// Runs what the command line says; the exit code.
pub fn main() -> i32 {
    match run(Cli::parse().command) {
        Ok(()) => 0,
        Err(why) => {
            eprintln!("{why}");
            1
        }
    }
}

fn run(command: Command) -> Result<(), String> {
    home::refuse_root()?;
    let home = home::path()?;
    let at_terminal = match command {
        Command::Run { relay } => {
            if log::set_logger(&Warnings).is_ok() {
                log::set_max_level(log::LevelFilter::Warn);
            }
            return service::run_until_signalled(home, relay_of(&relay));
        }
        Command::Pair => commands::pair,
        Command::Machines => commands::machines,
        Command::Remove => commands::remove,
    };
    at_terminal(&home, &mut commands::Terminal::of_this_process())
}

fn relay_of(said: &str) -> Option<String> {
    (!said.eq_ignore_ascii_case("off")).then(|| said.to_string())
}
