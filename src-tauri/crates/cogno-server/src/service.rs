//! The service: it holds the host and pairs as a server. It runs until it is
//! told to end, and its shells end with it.

use std::collections::HashMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use cogno_host::local_host::{LocalHost, ENDPOINT_FILE_NAME};
use cogno_host::protocol::IntegrationFile;
use cogno_host::sync::lock;
use cogno_pairing::{
    AskedRequest, PairRequest, PairedMachine, Pairing, PairingError, PairingEvents,
};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};
use tokio::net::{UnixListener, UnixStream};
use tokio::signal::unix::{signal, SignalKind};
use tokio::sync::mpsc;

use crate::control::{self, Ask, Machine, Say, Told};
use crate::{home, integration, shell};

/// Runs the service in `home` until the process is told to end.
pub fn run_until_signalled(home: PathBuf, relay: Option<String>) -> Result<(), String> {
    let runtime = tokio::runtime::Runtime::new().map_err(|error| error.to_string())?;
    runtime.block_on(async {
        let failed = |error: std::io::Error| error.to_string();
        // Not the hangup: started with `nohup`, it outlives its terminal.
        let mut interrupted = signal(SignalKind::interrupt()).map_err(failed)?;
        let mut ended = signal(SignalKind::terminate()).map_err(failed)?;
        let service = Service::start(&home, relay.as_deref()).await?;
        let said = "cogno-server is running. Pair a machine with: cogno-server pair";
        let _ = writeln!(std::io::stdout(), "{said}");
        tokio::select! {
            () = service.serve() => {}
            _ = interrupted.recv() => {}
            _ = ended.recv() => {}
        }
        service.stop().await;
        Ok(())
    })
}

/// What pairing tells the `pair` command that runs, if one does.
#[derive(Default)]
struct PairCommand {
    hears: Mutex<Option<mpsc::UnboundedSender<Happened>>>,
}

enum Happened {
    Asked(AskedRequest),
    Shows(PairRequest),
    /// With the name of the machine it was paired with, if it was.
    Ended(u64, Option<String>),
    TooOld(String),
    Changed,
}

impl PairCommand {
    /// A `pair` command begins to hear. Not while another one does, or
    /// still closes the pairing it opened.
    fn begin(&self, hears: mpsc::UnboundedSender<Happened>) -> bool {
        let mut running = lock(&self.hears);
        if running.is_some() {
            return false;
        }
        *running = Some(hears);
        true
    }

    fn end(&self) {
        *lock(&self.hears) = None;
    }

    fn tell(&self, happened: Happened) {
        if let Some(hears) = lock(&self.hears).as_ref() {
            let _ = hears.send(happened);
        }
    }
}

impl PairingEvents for PairCommand {
    fn asked(&self, request: AskedRequest) {
        self.tell(Happened::Asked(request));
    }
    fn request(&self, request: PairRequest) {
        self.tell(Happened::Shows(request));
    }
    fn request_ended(&self, id: u64, paired: Option<&PairedMachine>) {
        let paired = paired.map(|machine| machine.name.clone());
        self.tell(Happened::Ended(id, paired));
    }
    // Pairing has hung up on it and ended its shells already.
    fn unpaired(&self, _id: &str) {}
    fn changed(&self) {
        self.tell(Happened::Changed);
    }
    fn too_old(&self, name: &str) {
        self.tell(Happened::TooOld(name.to_string()));
    }
}

#[derive(Clone)]
pub struct Service {
    home: PathBuf,
    host: Arc<LocalHost>,
    pub(crate) pairing: Pairing,
    pair_command: Arc<PairCommand>,
    commands: Arc<UnixListener>,
}

impl Service {
    /// Starts the service in `home`. With `relay`, machines in other
    /// networks reach it too.
    pub async fn start(home: &Path, relay: Option<&str>) -> Result<Self, String> {
        home::open(home)?;
        let offered = shell::profile()?;
        // Before anything is written: a service that runs keeps its files.
        let commands = control::take(home)?;
        let host = LocalHost::open(&home.join(ENDPOINT_FILE_NAME), None, Default::default())
            .map_err(|error| format!("Could not start in {}: {error}", home.display()))?;
        let files: Vec<_> = integration::FILES
            .iter()
            .map(|(path, content)| IntegrationFile {
                relative_path: path.to_string(),
                content: content.to_string(),
            })
            .collect();
        host.install_shell_integration(integration::VERSION, &files)
            .map_err(|error| error.to_string())?;
        host.offer_profiles(vec![offered]);
        let host = Arc::new(host);
        let pair_command = Arc::new(PairCommand::default());
        let pairing = Pairing::of_server(home, host.clone(), pair_command.clone());
        let service = Self {
            home: home.to_path_buf(),
            host,
            pairing,
            pair_command,
            commands: Arc::new(commands),
        };
        if let Err(error) = service.pairing.enable(relay).await {
            let why = service.why(error);
            service.stop().await;
            return Err(why);
        }
        Ok(service)
    }

    /// Answers the commands, for as long as it is polled.
    pub async fn serve(&self) {
        loop {
            match self.commands.accept().await {
                Ok((command, _)) if control::is_this_user(&command) => {
                    let service = self.clone();
                    tokio::spawn(async move { service.answer(command).await });
                }
                Ok(_) => {}
                Err(error) => {
                    log::warn!(target: "server", "no command was taken: {error}");
                    tokio::time::sleep(std::time::Duration::from_secs(1)).await;
                }
            }
        }
    }

    /// Ends the shells and leaves nothing behind that says it runs.
    pub async fn stop(&self) {
        self.pairing.disable().await;
        self.host.close();
        let _ = std::fs::remove_file(control::socket_path(&self.home));
    }

    async fn answer(&self, command: UnixStream) {
        let (asked, mut told) = command.into_split();
        let mut asked = BufReader::new(asked).lines();
        let Ok(Some(line)) = asked.next_line().await else {
            return;
        };
        let answer = match control::read_line(&line) {
            Some(Ask::Machines) => self.machines(),
            Some(Ask::Remove { id }) => match self.pairing.remove(&id).await {
                Ok(_) => Told::Removed,
                Err(error) => self.failed(error),
            },
            Some(Ask::Pair) => return self.pair(asked, told).await,
            None => Told::Failed {
                why: "This cogno-server does not know that command. Restart it.".to_string(),
            },
        };
        tell(&mut told, &answer).await;
    }

    fn machines(&self) -> Told {
        let connected = self.pairing.connected();
        match self.pairing.view() {
            Ok(view) => Told::Machines {
                machines: view
                    .machines
                    .into_iter()
                    .map(|machine| Machine {
                        id: machine.endpoint_id.to_string(),
                        connected: connected.contains(&machine.endpoint_id),
                        name: machine.name,
                    })
                    .collect(),
            },
            Err(error) => self.failed(error),
        }
    }

    /// Pairing is open while the command stays, and closes with it.
    async fn pair(&self, says: Lines<BufReader<OwnedReadHalf>>, mut told: OwnedWriteHalf) {
        let (hears, happens) = mpsc::unbounded_channel();
        if !self.pair_command.begin(hears) {
            return tell(&mut told, &Told::Busy).await;
        }
        let opened = match self.pairing.set_open(true).await {
            Ok(()) => self.pairing.view(),
            Err(error) => Err(error),
        };
        match opened {
            Ok(view) => {
                let open = Told::Open {
                    name: cogno_pairing::own_name(),
                    invitation: view.invitation,
                    minutes: view.closes_in_ms.unwrap_or_default().div_ceil(60_000),
                };
                tell(&mut told, &open).await;
                self.converse(says, &mut told, happens).await;
            }
            Err(error) => tell(&mut told, &self.failed(error)).await,
        }
        let _ = self.pairing.set_open(false).await;
        self.pair_command.end();
    }

    /// Passes on what happens and what the user answers, until a machine is
    /// paired, pairing closes or the command is gone.
    async fn converse(
        &self,
        mut says: Lines<BufReader<OwnedReadHalf>>,
        told: &mut OwnedWriteHalf,
        mut happens: mpsc::UnboundedReceiver<Happened>,
    ) {
        // The machines whose number is asked for, by their pairing.
        let mut asked: HashMap<u64, String> = HashMap::new();
        loop {
            let next = tokio::select! {
                said = says.next_line() => match said {
                    Ok(Some(line)) => self.said(control::read_line(&line), &asked),
                    _ => return,
                },
                happened = happens.recv() => match happened {
                    Some(happened) => self.happened(happened, &mut asked),
                    None => return,
                },
            };
            let Some(next) = next else { continue };
            tell(told, &next).await;
            if matches!(next, Told::Paired { .. } | Told::Closed) {
                return;
            }
        }
    }

    /// What the user answered; what to tell the command about it.
    fn said(&self, said: Option<Say>, asked: &HashMap<u64, String>) -> Option<Told> {
        match said? {
            Say::Continue { id, go } => {
                self.pairing.answer(id, None, go);
                None
            }
            Say::Typed { id, number } => {
                let name = asked.get(&id)?.clone();
                Some(match self.pairing.answer_typed(id, &number)? {
                    true => Told::Accepted { name },
                    false => Told::WrongNumber,
                })
            }
        }
    }

    /// What to tell the command of what happened.
    fn happened(&self, happened: Happened, asked: &mut HashMap<u64, String>) -> Option<Told> {
        Some(match happened {
            Happened::Asked(AskedRequest { id, name }) => Told::Asked { id, name },
            Happened::Shows(PairRequest { id, name, .. }) => {
                asked.insert(id, name.clone());
                Told::Number { id, name }
            }
            Happened::Ended(id, paired) => {
                asked.remove(&id);
                match paired {
                    Some(name) => Told::Paired { name },
                    None => Told::Ended,
                }
            }
            Happened::TooOld(name) => Told::TooOld { name },
            Happened::Changed => {
                let view = self.pairing.view();
                let open = view.is_ok_and(|view| view.closes_in_ms.is_some());
                return (!open).then_some(Told::Closed);
            }
        })
    }

    fn failed(&self, error: PairingError) -> Told {
        Told::Failed {
            why: self.why(error),
        }
    }

    fn why(&self, error: PairingError) -> String {
        match error {
            PairingError::Unreachable(why) => why,
            PairingError::Storage(error) => {
                format!(
                    "Could not read or write in {}: {error}",
                    self.home.display()
                )
            }
            _ => "That is not possible right now.".to_string(),
        }
    }
}

async fn tell(told: &mut OwnedWriteHalf, message: &Told) {
    // A command that left hears nothing, and that is noticed where it is read.
    let _ = told.write_all(control::line_of(message).as_bytes()).await;
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::{self, Terminal};
    use cogno_host::protocol::{Request, Response};
    use cogno_host::wire::{self, ClientHello, ClientMessage, HostMessage};
    use cogno_pairing::test_support::{answers, asks, machine, reaches_host, ReachedHost};
    use std::io::{BufReader as Typed, Read};
    use std::sync::mpsc::{channel, Receiver, Sender};

    /// What is typed at a command's terminal, as the test gets to it.
    struct Keys(Receiver<String>, Vec<u8>);

    impl Read for Keys {
        fn read(&mut self, into: &mut [u8]) -> std::io::Result<usize> {
            if self.1.is_empty() {
                // Nobody types any more: the terminal closed.
                self.1 = self.0.recv().unwrap_or_default().into_bytes();
            }
            let read = self.1.len().min(into.len());
            into[..read].copy_from_slice(&self.1[..read]);
            self.1.drain(..read);
            Ok(read)
        }
    }

    type Command = fn(&Path, &mut Terminal) -> Result<(), String>;
    /// What a command showed and how it ended, once it is over.
    type Over = tokio::task::JoinHandle<(String, Result<(), String>)>;

    /// A service in a home of its own, and the commands of its user.
    struct Server {
        home: PathBuf,
        service: Service,
        serving: tokio::task::JoinHandle<()>,
    }

    impl Server {
        async fn start() -> Self {
            let home = home::tests::temp();
            let service = Service::start(&home, None).await.unwrap();
            let serving = tokio::spawn({
                let service = service.clone();
                async move { service.serve().await }
            });
            Self {
                home,
                service,
                serving,
            }
        }

        /// Runs `command` at a terminal; what it showed and how it ended
        /// come once it is over.
        fn runs(&self, command: Command) -> (Sender<String>, Over) {
            let (types, keys) = channel();
            let home = self.home.clone();
            let over = tokio::task::spawn_blocking(move || {
                let mut shown = Vec::new();
                let ended = {
                    let mut terminal = Terminal::of(Typed::new(Keys(keys, Vec::new())), &mut shown);
                    command(&home, &mut terminal)
                };
                (String::from_utf8(shown).unwrap(), ended)
            });
            (types, over)
        }

        /// The same for a command nobody has to type at.
        async fn shows(&self, command: Command) -> String {
            let (_, over) = self.runs(command);
            let (shown, ended) = over.await.unwrap();
            ended.unwrap();
            shown
        }

        /// Waits until a `pair` command opened pairing.
        async fn until_open(&self) {
            let view = || self.service.pairing.view().unwrap();
            cogno_pairing::test_support::until(|| view().closes_in_ms.map(|_| ())).await;
        }

        async fn stop(self) {
            self.serving.abort();
            self.service.stop().await;
        }
    }

    /// Starts a shell on the host `reached`, as a laptop does; the session's
    /// id.
    fn starts_shell(reached: &mut ReachedHost) -> String {
        let hello = ClientHello::of_this_build(Some("laptop".to_string()));
        wire::introduce(&mut reached.reader, &mut reached.writer, &hello).unwrap();
        let request = Request::StartShell {
            profile: None,
            working_dir: None,
        };
        let message = ClientMessage::Request { id: 1, request };
        wire::write_client_message(&mut reached.writer, message).unwrap();
        loop {
            match wire::read_host_message(&mut reached.reader).unwrap() {
                Some(HostMessage::Reply { id: 1, reply }) => match reply {
                    Ok(Response::Started { terminal_id }) => return terminal_id,
                    other => panic!("no shell: {other:?}"),
                },
                Some(_) => {}
                None => panic!("the host hung up"),
            }
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_laptop_pairs_at_the_terminal_opens_a_shell_and_is_removed() {
        let pi = Server::start().await;
        let (laptop, _) = machine().await;
        assert!(pi.shows(commands::machines).await.contains("No machine"));

        let (types, paired) = pi.runs(commands::pair);
        pi.until_open().await;
        types.send("y\n".to_string()).unwrap();
        let confirm = answers(&laptop, true);
        let kept = asks(&laptop, &pi.service.pairing, move |request| {
            // What the laptop shows is typed at the server.
            types.send(format!("{}\n", request.check)).unwrap();
            assert!(request.is_server);
            confirm(request);
        });
        kept.await.unwrap();
        let (shown, ended) = paired.await.unwrap();
        ended.unwrap();
        assert!(shown.contains("wants to pair. Continue? [y/N]"), "{shown}");
        assert!(shown.contains("Accepted."), "{shown}");
        assert!(shown.contains("Paired with \""), "{shown}");
        // The command is over, and pairing closed with it.
        let closed = || pi.service.pairing.view().unwrap().closes_in_ms.is_none();
        cogno_pairing::test_support::until(|| closed().then_some(())).await;

        // The server offers its shell without anybody there.
        let mut reached = reaches_host(&laptop, &pi.service.pairing).await;
        let (reached, session) = tokio::task::spawn_blocking(move || {
            let session = starts_shell(&mut reached);
            (reached, session)
        })
        .await
        .unwrap();
        assert!(!session.is_empty());
        let listed = pi.shows(commands::machines).await;
        assert!(listed.contains("connected"), "{listed}");

        let (types, removed) = pi.runs(commands::remove);
        types.send("1\n".to_string()).unwrap();
        let (shown, ended) = removed.await.unwrap();
        ended.unwrap();
        assert!(shown.contains("Removed \""), "{shown}");
        reached.hung_up().await;
        assert!(pi.shows(commands::machines).await.contains("No machine"));
        laptop.disable().await;
        pi.stop().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_wrong_number_pairs_nothing_and_pairing_is_open_to_one_terminal() {
        let pi = Server::start().await;
        let (laptop, _) = machine().await;
        let (types, pairing) = pi.runs(commands::pair);
        pi.until_open().await;

        let (_, second) = pi.runs(commands::pair);
        let (_, refused) = second.await.unwrap();
        assert_eq!(
            refused.unwrap_err(),
            "Pairing is open in another terminal already."
        );

        types.send("y\n".to_string()).unwrap();
        let confirm = answers(&laptop, true);
        let kept = asks(&laptop, &pi.service.pairing, move |request| {
            let other = if request.check.starts_with('1') {
                "2"
            } else {
                "1"
            };
            types
                .send(format!("{other}{}\n", &request.check[1..]))
                .unwrap();
            confirm(request);
        });
        assert!(kept.await.is_err());
        assert!(pi.service.pairing.view().unwrap().machines.is_empty());

        // The service ends under the command.
        let home = pi.home.clone();
        pi.stop().await;
        let (shown, ended) = pairing.await.unwrap();
        ended.unwrap();
        assert!(shown.contains("That is not the number."), "{shown}");
        assert!(
            shown.ends_with("Pairing is closed. Nothing was paired.\n"),
            "{shown}"
        );
        assert!(!control::socket_path(&home).exists());
        assert!(!home.join(ENDPOINT_FILE_NAME).exists());
        laptop.disable().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pairing_closes_when_the_command_is_interrupted() {
        let pi = Server::start().await;
        let open = || pi.service.pairing.view().unwrap().closes_in_ms.is_some();

        let mut command = control::Running::reach(&pi.home).unwrap();
        command.send(&Ask::Pair).unwrap();
        assert!(matches!(
            command.told().unwrap(),
            Told::Open { minutes: 5, .. }
        ));
        assert!(open());
        drop(command);

        cogno_pairing::test_support::until(|| (!open()).then_some(())).await;
        pi.stop().await;
    }
}
