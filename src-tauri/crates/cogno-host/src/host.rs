//! The host: answers what its clients ask (`protocol::Request`) and tells
//! them what happens (`protocol::Event`).

use std::num::NonZeroU64;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use crate::attachment::{Attachment, Owner, SessionOwner};
use crate::env_vars;
use crate::files::{self, Watches};
use crate::followers::Followers;
use crate::processes::{get_process_tree_snapshot, terminate_process_tree};
use crate::protocol::{
    Addressee, Event, HostError, HostErrorCode, IntegrationFile, OfferedProfile, ProgramStatus,
    Reply, Request, Response, RunSpec, SpawnOptions, TerminalId, TerminalSize,
};
use crate::relay::{no_addressee, Relay};
use crate::runner::{self, RunEnvironment};
use crate::sessions::{NewSession, Sessions, Spawned};
use crate::shared_session::Departure;
use crate::shell_integration;
use crate::shell_spawner::{ShellSpawner, LOGIN_ENVIRONMENT_PATIENCE};
use crate::shells::detect_shells;
use crate::sync::lock;
use crate::wire::Output;

/// Where what a host tells one client goes.
pub trait EventSink: Send + Sync + 'static {
    fn event(&self, event: Event);
    /// What the programs in a terminal report. Unlike output it is not
    /// paced by the client's acknowledgements, and whatever writes to a
    /// terminal can report: a sink may leave out one that a later one of the
    /// same terminal replaces before it went out.
    fn program_status(&self, status: ProgramStatus, replayed: bool) {
        self.event(Event::ProgramStatus { status, replayed });
    }
    /// The answer to the client's request `id`, when it comes later than the
    /// request: a question another client answered.
    fn reply(&self, id: u64, reply: Reply);
    /// A piece of a session's output. False when nobody takes it any more: a
    /// session's output then stops being sent there.
    fn output(&self, output: Output) -> bool;
}

/// Tells the clients of a host apart; never used again for another one.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ClientId(pub NonZeroU64);

impl ClientId {
    pub fn get(self) -> u64 {
        self.0.get()
    }
}

/// Where a client's connection comes from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Origin {
    /// This machine, over loopback: the app and the processes that have
    /// something to tell it.
    ThisMachine,
    /// A Cogno on a paired machine, handed in by the app with the id that
    /// machine has proven. It borrows sessions, and owns those it started by
    /// a profile offered here.
    OtherMachine(MachineId),
}

/// What a paired machine is known by.
pub type MachineId = Arc<str>;

/// Who talks to the host: one connection, as its hello introduced it.
#[derive(Clone)]
pub struct Client {
    pub id: ClientId,
    pub origin: Origin,
    /// What the client calls itself: the machine its Cogno runs on.
    pub name: Option<String>,
    /// Whether it is a Cogno, not a process that only asks something.
    pub cogno: bool,
    /// Where what this client's sessions report goes.
    pub sink: Arc<dyn EventSink>,
}

impl Client {
    /// The machine the client is on; none for this one.
    pub fn machine(&self) -> Option<&MachineId> {
        match &self.origin {
            Origin::ThisMachine => None,
            Origin::OtherMachine(machine) => Some(machine),
        }
    }
}

/// The size a shell starts with that nobody shows yet.
const START_SIZE: TerminalSize = TerminalSize { cols: 80, rows: 24 };

/// The profiles another machine may start a shell by.
struct Offer {
    profiles: Vec<OfferedProfile>,
    default: Option<String>,
}

/// Who offers profiles. A client of this machine does, and its offer ends
/// with it; on a machine without the app, the process that holds the host
/// does, for as long as it runs. The client's counts while there is one.
#[derive(Default)]
struct Offers {
    by_client: Option<(ClientId, Offer)>,
    by_holder: Option<Offer>,
}

impl Offers {
    /// What is offered now.
    fn now(&self) -> Option<&Offer> {
        let by_client = self.by_client.as_ref().map(|(_, offer)| offer);
        by_client.or(self.by_holder.as_ref())
    }
}

impl Offer {
    fn names(&self) -> impl Iterator<Item = String> + '_ {
        self.profiles.iter().map(|offered| offered.name.clone())
    }
}

/// What a paired machine hears of `offer`.
fn offered(offer: Option<&Offer>) -> Event {
    Event::ProfilesOffered {
        names: offer.into_iter().flat_map(Offer::names).collect(),
        default: offer.and_then(|offer| offer.default.clone()),
    }
}

pub struct Host {
    sessions: Sessions,
    /// What the clients have for each other.
    relay: Relay,
    /// What the app of this machine lets paired ones start.
    offers: Mutex<Offers>,
    /// Who hears what the programs in the sessions report; the sessions
    /// tell them.
    followers: Arc<Followers>,
    /// The Cogno home the host belongs to.
    home: PathBuf,
    /// The host's endpoint file: its shells learn it (`COGNO_HOST`), so a
    /// `cogno` of another build typed in one reaches this host.
    endpoint: PathBuf,
    /// Where shells write their start-up log; none unless the app that
    /// runs the host logs at debug level.
    bootstrap_log_dir: Option<PathBuf>,
    /// The paths the clients watch.
    watches: Watches,
    /// What the app gives every run (`Request::Run`).
    run_environment: RunEnvironment,
}

impl Host {
    pub fn new(
        home: PathBuf,
        endpoint: PathBuf,
        bootstrap_log_dir: Option<PathBuf>,
        run_environment: RunEnvironment,
    ) -> Self {
        let followers = Arc::new(Followers::default());
        Self {
            sessions: Sessions::followed_by(followers.clone()),
            relay: Relay::default(),
            offers: Mutex::default(),
            followers,
            home,
            endpoint,
            bootstrap_log_dir,
            watches: Watches::default(),
            run_environment,
        }
    }

    /// Answers one request of `client`. Some answers take a while (starting
    /// a shell, closing a ConPTY, walking the machine's processes): never
    /// call this on a thread that must not block (`Request::may_block`).
    pub fn handle(&self, client: &Client, request: Request) -> Reply {
        if client.machine().is_some() && request.only_from_this_machine() {
            return Err(not_for_another_machine());
        }
        let done = |_| Response::Done;
        match request {
            Request::PtySpawn {
                options,
                window,
                stream,
            } => {
                let integration =
                    shell_integration::root(&self.home, &options.integration_version)?;
                let spawner = ShellSpawner::new(integration, self.bootstrap_log_dir.clone());
                let window = Owner {
                    client: client.id,
                    window,
                };
                let session = NewSession {
                    attachment: Some(Attachment::new(client, window.window.clone(), stream)),
                    owner: SessionOwner::Window(window),
                    starter: client.id,
                };
                self.sessions
                    .spawn(&spawner, options, session, &self.endpoint)
                    .map(|spawned| match spawned {
                        Spawned::Started { shell_process_id } => {
                            Response::Spawned { shell_process_id }
                        }
                        Spawned::ShellAlreadyRuns => Response::ShellAlreadyRuns,
                    })
            }
            Request::PtyAttach {
                terminal_id,
                window,
                stream,
            } => self
                .sessions
                .attach(client, &terminal_id, window, stream)
                .map(|session| Response::Attached {
                    session: Box::new(session),
                }),
            Request::PtyWatch {
                terminal_id,
                window,
                stream,
            } => self
                .sessions
                .watch(client, &terminal_id, window, stream)
                .map(|session| Response::Attached {
                    session: Box::new(session),
                }),
            Request::PtyUnwatch {
                terminal_id,
                window,
            } => {
                self.sessions.unwatch(
                    &Owner {
                        client: client.id,
                        window,
                    },
                    &terminal_id,
                );
                Ok(Response::Done)
            }
            Request::PtyStopReadAlong {
                terminal_id,
                window,
            } => self
                .sessions
                .stop_read_along(
                    &Owner {
                        client: client.id,
                        window,
                    },
                    &terminal_id,
                )
                .map(done),
            Request::PtyFollow {
                terminal_id,
                window,
            } => self
                .sessions
                .follow(client, &terminal_id, window)
                .map(|view| Response::Following {
                    view: Box::new(view),
                }),
            Request::OfferProfiles { profiles, default } => {
                lock(&self.offers).by_client = Some((client.id, Offer { profiles, default }));
                self.tell_offer();
                Ok(Response::Done)
            }
            Request::StartShell {
                profile,
                working_dir,
            } => self.start_shell(client, profile, working_dir),
            Request::PtyPlace {
                terminal_id,
                window,
                placement,
            } => self
                .sessions
                .place(
                    client,
                    &Owner {
                        client: client.id,
                        window,
                    },
                    &terminal_id,
                    placement,
                )
                .map(done),
            Request::PtyWrite { terminal_id, data } => {
                self.sessions.write(client.id, &terminal_id, data).map(done)
            }
            Request::PtyLineEditorAction {
                terminal_id,
                action,
                payload_json,
            } => self
                .sessions
                .execute_line_editor_action(
                    client.id,
                    &terminal_id,
                    &action,
                    payload_json.as_deref(),
                )
                .map(done),
            Request::PtyResize { terminal_id, size } => self
                .sessions
                .resize(client.id, &terminal_id, size)
                .map(done),
            Request::PtyKill { terminal_id } => {
                self.sessions.kill(client.id, &terminal_id).map(done)
            }
            Request::PtyAck {
                terminal_id,
                stream,
                seq,
            } => {
                self.sessions
                    .acknowledge(client.id, &terminal_id, stream, seq);
                Ok(Response::Done)
            }
            Request::PtyReplayed {
                terminal_id,
                stream,
                size,
            } => {
                self.sessions
                    .replayed(client.id, &terminal_id, stream, size);
                Ok(Response::Done)
            }
            Request::PaneClosed {
                terminal_id,
                window,
            } => {
                self.sessions.pane_closed(
                    client,
                    &Owner {
                        client: client.id,
                        window,
                    },
                    &terminal_id,
                );
                Ok(Response::Done)
            }
            Request::WindowClosed { window } => {
                self.sessions.depart(Departure::Window(Owner {
                    client: client.id,
                    window,
                }));
                Ok(Response::Done)
            }
            Request::ListSessions => Ok(Response::Sessions {
                sessions: self.sessions.list(client),
            }),
            Request::GetSession { terminal_id } => {
                self.sessions
                    .get(client, &terminal_id)
                    .map(|session| Response::Session {
                        session: Box::new(session),
                    })
            }
            Request::ProcessTree { terminal_id } => get_process_tree_snapshot(
                self.sessions.shell_process_id(&terminal_id)?,
            )
            .map(|snapshot| Response::ProcessTree {
                snapshot: Box::new(snapshot),
            }),
            Request::TerminateProcess {
                terminal_id,
                process_id,
            } => terminate_process_tree(self.sessions.shell_process_id(&terminal_id)?, process_id)
                .map(done),
            Request::TerminateForegroundJob { terminal_id } => {
                self.terminate_foreground_job(&terminal_id).map(done)
            }
            Request::ListShells => Ok(Response::Shells {
                shells: detect_shells(),
            }),
            Request::InstallShellIntegration { version, files } => {
                shell_integration::install(&self.home, &version, &files).map(done)
            }
            Request::FollowStatus => {
                self.followers.add(client);
                self.replay_status_to(client);
                Ok(Response::Done)
            }
            Request::Statuses => Ok(Response::Statuses {
                statuses: self.statuses_for(client),
            }),
            Request::ShareStatus { on } => {
                for follower in self.followers.share(client.id, on) {
                    self.replay_status_to(&follower);
                }
                Ok(Response::Done)
            }
            Request::Ask { .. } => Err(HostError::new(
                HostErrorCode::InvalidRequest,
                "A question is a request with an id: its answer comes under it",
            )),
            Request::Answer { relay, answer } => {
                self.relay.answer(client.id, relay, answer);
                Ok(Response::Done)
            }
            Request::OwnPrompts { session } => {
                self.relay.own_prompts(client.id, session);
                Ok(Response::Done)
            }
            Request::DisownPrompts { session } => {
                self.relay.disown_prompts(client.id, &session);
                Ok(Response::Done)
            }
            Request::Run { .. } => Err(HostError::new(
                HostErrorCode::InvalidRequest,
                "A run is a request with an id: its result comes under it",
            )),
            Request::ReadTextFile {
                terminal_id,
                path,
                max_bytes,
            } => {
                self.sessions.runs(&terminal_id)?;
                files::read_text(&path, max_bytes).map(Response::TextFile)
            }
            Request::ListDir {
                terminal_id,
                path,
                query,
                kind,
            } => {
                self.sessions.runs(&terminal_id)?;
                files::list(&path, &query, kind).map(|entries| Response::Dir { entries })
            }
            Request::WatchPath {
                terminal_id,
                path,
                watch,
            } => {
                self.sessions.runs(&terminal_id)?;
                self.watches
                    .watch(client.id, client.sink.clone(), &path, watch)
                    .map(done)
            }
            Request::UnwatchPath { watch } => {
                self.watches.unwatch(client.id, watch);
                Ok(Response::Done)
            }
            Request::Unknown => Err(HostError::new(
                HostErrorCode::UnknownRequest,
                "A request this host does not know",
            )),
        }
    }

    /// Runs the process of `run` for the session `terminal_id`, on a thread
    /// of its own; the result comes later, under `client`'s request `id`. A
    /// run may take minutes (a fetch) and many run at once: none of them
    /// holds up what else the client asks. Never blocks.
    pub fn run(self: &Arc<Self>, client: &Client, id: u64, terminal_id: TerminalId, run: RunSpec) {
        if let Err(error) = self.sessions.runs(&terminal_id) {
            client.sink.reply(id, Err(error));
            return;
        }
        let host = self.clone();
        let client = client.clone();
        std::thread::spawn(move || {
            let command = host.command_of(&client, &terminal_id, &run);
            let asked = || host.relay.asked_in(&run.prompt_session);
            let reply = runner::run(
                command,
                run.timeout_ms,
                run.stdin.clone(),
                run.max_output_bytes,
                &asked,
            )
            .map(Response::Ran)
            .map_err(|error| HostError::io(&run.program, error));
            client.sink.reply(id, reply);
        });
    }

    /// The process of `run` with the environment this host gives it. It has
    /// no terminal: git and ssh ask through this binary instead, and reach
    /// this host by `COGNO_HOST`. In a run of this machine they ask the
    /// run's own window, under its prompt session and token (hooks and
    /// helpers git starts inherit both, and can at most ask that window).
    /// In a run of a paired machine only git's credential helper asks, and
    /// it asks the Cogno of this machine that the session belongs to:
    /// nothing is asked in a window of the other machine. May wait for the
    /// login environment: not on a thread that must not block.
    fn command_of(
        &self,
        client: &Client,
        terminal_id: &str,
        run: &RunSpec,
    ) -> std::process::Command {
        let mut command = std::process::Command::new(&run.program);
        command.current_dir(&run.cwd).args(&run.args);
        crate::console::without_console_window(&mut command);
        // Those of a run or terminal this app itself was started in.
        for name in crate::sessions::inherited_from_a_cogno() {
            command.env_remove(name);
        }
        // Bounded like the shell spawn: the login shell is normally captured
        // long before the first run; if it hangs, run with the process PATH.
        let login_path =
            crate::login_environment::get_login_environment(LOGIN_ENVIRONMENT_PATIENCE).path;
        runner::apply_runner_environment(&mut command, login_path);
        command.env(env_vars::GIT_TERMINAL_PROMPT, "0");
        command.env(env_vars::COGNO_HOST, &self.endpoint);
        // `/p`: a path, translated for WSL.
        let mut shared = vec![
            env_vars::GIT_TERMINAL_PROMPT.to_string(),
            runner::GIT_OPTIONAL_LOCKS_ENV.to_string(),
            // A path, but of the host on this side: WSL's processes reach it
            // through the Windows helper, which reads it as it is.
            env_vars::COGNO_HOST.to_string(),
        ];
        let helper = std::env::current_exe().ok();
        match (client.machine(), &helper) {
            (None, Some(helper)) => {
                command.env(env_vars::GIT_ASKPASS, helper);
                command.env(env_vars::SSH_ASKPASS, helper);
                command.env(env_vars::SSH_ASKPASS_REQUIRE, "force");
                command.env(env_vars::COGNO_RUN_SESSION, &run.prompt_session);
                command.env(env_vars::COGNO_RUN_TOKEN, &run.prompt_token);
                shared.extend([
                    format!("{}/p", env_vars::GIT_ASKPASS),
                    format!("{}/p", env_vars::SSH_ASKPASS),
                    env_vars::SSH_ASKPASS_REQUIRE.to_string(),
                    env_vars::COGNO_RUN_SESSION.to_string(),
                    env_vars::COGNO_RUN_TOKEN.to_string(),
                ]);
            }
            (Some(_), _) => {
                // Nobody sits in front of this machine: neither what the
                // app's own environment names for asking nor the dialog git
                // and ssh fall back to may open. An empty `GIT_ASKPASS` keeps
                // git from looking further.
                command.env(env_vars::GIT_ASKPASS, "");
                command.env_remove(env_vars::SSH_ASKPASS);
                command.env(env_vars::SSH_ASKPASS_REQUIRE, "never");
                command.env(env_vars::GCM_INTERACTIVE, "never");
                command.env(env_vars::COGNO_RUN_TERMINAL, terminal_id);
                shared.extend([
                    env_vars::GIT_ASKPASS.to_string(),
                    env_vars::SSH_ASKPASS_REQUIRE.to_string(),
                    env_vars::GCM_INTERACTIVE.to_string(),
                    env_vars::COGNO_RUN_TERMINAL.to_string(),
                ]);
            }
            (None, None) => {}
        }
        if helper.is_some() {
            for (key, value) in &self.run_environment.variables {
                command.env(key, value);
            }
            shared.extend(self.run_environment.wslenv.iter().cloned());
        }
        let shared = shared.join(":");
        let wslenv = match std::env::var("WSLENV") {
            Ok(existing) if !existing.is_empty() => format!("{existing}:{shared}"),
            _ => shared,
        };
        command.env("WSLENV", wslenv);
        command
    }

    #[cfg(unix)]
    fn terminate_foreground_job(&self, terminal_id: &str) -> Result<(), HostError> {
        let shell = self.sessions.shell_process_id(terminal_id)?;
        let group = self.sessions.foreground_process_group(terminal_id)?;
        crate::processes::terminate_foreground_job(shell, group, terminal_id)
    }

    /// Windows has no foreground job: everything under the shell ends.
    #[cfg(windows)]
    fn terminate_foreground_job(&self, terminal_id: &str) -> Result<(), HostError> {
        let shell = self.sessions.shell_process_id(terminal_id)?;
        crate::processes::terminate_processes_under(shell, terminal_id)
    }

    /// Passes `client`'s question, which waits under request `id`, on to
    /// the client `to` names; the answer comes later, under that id. Nobody
    /// there: `NoAddressee` at once. What is asked the host never reads.
    /// Never blocks.
    pub fn ask(&self, client: &Client, id: u64, to: Addressee, question: String) {
        // A question is asked by a process of this machine.
        if client.machine().is_some() {
            client.sink.reply(id, Err(not_for_another_machine()));
            return;
        }
        let answerer = match &to {
            Addressee::Terminal { terminal_id } => self.sessions.shown_by(terminal_id),
            // One another machine started belongs, as far as this machine is
            // concerned, to the Cogno that let it.
            Addressee::TerminalOwner { terminal_id } => {
                self.sessions.owned_by(terminal_id).and_then(|owner| {
                    owner.or_else(|| lock(&self.offers).by_client.as_ref().map(|(by, _)| *by))
                })
            }
            Addressee::PromptSession { session } => self.relay.prompt_owner(session),
            Addressee::ThisMachine => self.relay.cogno_of_this_machine(),
            Addressee::Unknown => {
                client.sink.reply(
                    id,
                    Err(HostError::new(
                        HostErrorCode::InvalidRequest,
                        "An addressee this host does not know",
                    )),
                );
                return;
            }
        };
        let session = match &to {
            Addressee::PromptSession { session } => Some(session.clone()),
            _ => None,
        };
        let asked = match answerer {
            Some(answerer) => {
                self.relay
                    .ask(client.id, id, answerer, session, |relay| Event::Asked {
                        relay,
                        to,
                        question,
                    })
            }
            None => Err(no_addressee()),
        };
        if let Err(error) = asked {
            client.sink.reply(id, Err(error));
        }
    }

    /// `client` is connected: what others have for it can reach it.
    pub fn client_came(&self, client: &Client) {
        let Some(machine) = client.machine() else {
            self.relay.came(client);
            return;
        };
        self.sessions.machine_came(machine);
        // Under the offer's lock: a change that crosses this is told after.
        let offers = lock(&self.offers);
        self.relay.came(client);
        client.sink.event(offered(offers.now()));
    }

    /// What the process that holds the host lets paired machines start: it has
    /// no client to offer them through, and they stay for as long as it runs.
    pub fn offer_profiles(&self, profiles: Vec<OfferedProfile>) {
        let default = None;
        lock(&self.offers).by_holder = Some(Offer { profiles, default });
        self.tell_offer();
    }

    /// The same for the shell integration, as `Request::InstallShellIntegration`.
    pub fn install_shell_integration(
        &self,
        version: &str,
        files: &[IntegrationFile],
    ) -> Result<(), HostError> {
        shell_integration::install(&self.home, version, files)
    }

    /// Tells every paired machine what is offered now.
    fn tell_offer(&self) {
        let offers = lock(&self.offers);
        for machine in self.relay.on_other_machines() {
            machine.event(offered(offers.now()));
        }
    }

    /// The client is gone, for whatever reason. Its sessions end with it;
    /// the ones it borrowed go back to their windows.
    pub fn client_gone(&self, client: ClientId) {
        self.relay.gone(client);
        self.watches.gone(client);
        let withdrawn = lock(&self.offers)
            .by_client
            .take_if(|(by, _)| *by == client);
        if withdrawn.is_some() {
            self.tell_offer();
        }
        for follower in self.followers.gone(client) {
            follower.sink.event(Event::StatusShared { shared: false });
        }
        self.sessions.depart(Departure::Client(client));
    }

    /// What the programs report in sessions `follower` does not show, and -
    /// to another machine - whether it may have it.
    fn replay_status_to(&self, follower: &Client) {
        let shared = self.followers.may_follow(follower);
        if follower.machine().is_some() {
            follower.sink.event(Event::StatusShared { shared });
        }
        // What it shows itself it heard there.
        if shared {
            for status in self.sessions.statuses_not_shown_by(follower.id) {
                follower.sink.program_status(status, true);
            }
        }
    }

    /// What the programs report in the sessions `client` shows, and in the
    /// others as far as it may follow them.
    fn statuses_for(&self, client: &Client) -> Vec<ProgramStatus> {
        self.sessions
            .statuses(client.id, self.followers.may_follow(client))
    }

    /// Tells of the programs that reported and are gone. Walks processes on
    /// Windows: not on a thread that must not block.
    pub fn look_for_gone_programs(&self) {
        self.sessions.look_for_gone_programs();
    }

    /// `machine` is not paired any more: the shells it started here end.
    pub fn machine_gone(&self, machine: MachineId) {
        self.sessions.depart(Departure::Machine(machine));
    }

    /// Starts a shell for another machine, by a profile this one offers: what
    /// runs, and with which environment, is this machine's to say.
    fn start_shell(
        &self,
        client: &Client,
        profile: Option<String>,
        working_dir: Option<String>,
    ) -> Result<Response, HostError> {
        let Some(machine) = client.machine() else {
            return Err(HostError::new(
                HostErrorCode::InvalidRequest,
                "A shell of this machine is started by PtySpawn",
            ));
        };
        let offered = self.offered(profile)?;
        let integration = shell_integration::root(&self.home, &offered.integration_version)?;
        let spawner = ShellSpawner::new(integration, self.bootstrap_log_dir.clone());
        let mut profile = offered.profile;
        // What the shell's integration vouches for what it says with.
        let token = uuid::Uuid::new_v4().simple().to_string();
        profile
            .env
            .get_or_insert_default()
            .insert(env_vars::COGNO_SESSION_TOKEN.to_string(), token);
        if let Some(folder) = working_dir.filter(|folder| std::path::Path::new(folder).is_dir()) {
            profile.working_dir = Some(folder);
        }
        let options = SpawnOptions {
            terminal_id: uuid::Uuid::new_v4().to_string(),
            size: START_SIZE,
            profile,
            integration_version: offered.integration_version,
        };
        let terminal_id = options.terminal_id.clone();
        let spawned = self.sessions.spawn(
            &spawner,
            options,
            NewSession {
                owner: SessionOwner::Machine(machine.clone()),
                starter: client.id,
                attachment: None,
            },
            &self.endpoint,
        )?;
        match spawned {
            Spawned::Started { .. } => Ok(Response::Started { terminal_id }),
            Spawned::ShellAlreadyRuns => Err(HostError::new(
                HostErrorCode::SpawnFailed,
                "A shell already runs under a new id",
            )),
        }
    }

    /// The offered profile `name`, or the default one.
    fn offered(&self, name: Option<String>) -> Result<OfferedProfile, HostError> {
        let offers = lock(&self.offers);
        let off = || {
            HostError::new(
                HostErrorCode::NewShellsOff,
                "This machine lets others open no new shells",
            )
        };
        let offer = offers
            .now()
            .filter(|offer| !offer.profiles.is_empty())
            .ok_or_else(off)?;
        let name = name.or_else(|| offer.default.clone());
        offer
            .profiles
            .iter()
            .find(|offered| name.as_ref().is_none_or(|name| *name == offered.name))
            .cloned()
            .ok_or_else(|| {
                HostError::new(
                    HostErrorCode::InvalidRequest,
                    "This machine offers no profile of that name",
                )
            })
    }

    /// Ends every shell: what the app does on its way out.
    pub fn shut_down_all(&self) {
        self.sessions.shut_down_all();
    }

    /// The window the terminal belongs to.
    #[cfg(test)]
    pub fn window_of(&self, terminal_id: &str) -> Option<String> {
        self.sessions
            .owner_of(terminal_id)
            .map(|owner| owner.window)
    }
}

fn not_for_another_machine() -> HostError {
    HostError::new(
        HostErrorCode::InvalidRequest,
        "This is not for a Cogno on another machine to ask",
    )
}

#[cfg(test)]
pub(crate) mod test_support {
    use crate::protocol::{Request, ShellProfile, ShellType, SpawnOptions, StreamId, TerminalSize};

    /// The shell prints `ready` and waits for input itself: a child process
    /// of its own could outlive a kill and keep the console, and with it the
    /// stream, open.
    #[cfg(windows)]
    pub(crate) const WAITING: &str = "echo ready & pause";
    #[cfg(unix)]
    pub(crate) const WAITING: &str = "echo ready; read line";

    /// The shell prints `first`, a moment later `second`, and then waits.
    #[cfg(windows)]
    pub(crate) const TWO_LINES: &str =
        "echo first & ping -n 2 127.0.0.1 >nul & echo second & pause";
    #[cfg(unix)]
    pub(crate) const TWO_LINES: &str = "echo first; sleep 1; echo second; read line";

    /// Like `WAITING`, but what is typed comes back as the terminal shows
    /// it: `pause` shows nothing of it.
    #[cfg(windows)]
    pub(crate) const ECHOING: &str = "echo ready & set /p line= & pause >nul";
    #[cfg(unix)]
    pub(crate) const ECHOING: &str = WAITING;

    pub(crate) const WINDOW: &str = "window-1";

    /// A spawn of the platform's plain shell running `script`, without
    /// integration.
    pub(crate) fn spawn_request(terminal_id: &str, stream: u64, script: &str) -> Request {
        #[cfg(windows)]
        let (shell_type, path, flag) = (ShellType::PowerShell, "cmd.exe", "/C");
        #[cfg(unix)]
        let (shell_type, path, flag) = (ShellType::Bash, "/bin/sh", "-c");
        Request::PtySpawn {
            options: SpawnOptions {
                terminal_id: terminal_id.to_string(),
                size: TerminalSize { cols: 80, rows: 24 },
                profile: ShellProfile {
                    shell_type,
                    path: Some(path.to_string()),
                    args: Some(vec![flag.to_string(), script.to_string()]),
                    env: None,
                    working_dir: Some(std::env::temp_dir().to_string_lossy().to_string()),
                    enable_shell_integration: Some(false),
                    inject_cogno_cli: Some(false),
                    load_user_rc: None,
                },
                integration_version: "test".to_string(),
            },
            window: WINDOW.to_string(),
            stream: StreamId(stream),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::{spawn_request, ECHOING, TWO_LINES, WAITING, WINDOW};
    use super::*;
    use crate::protocol::{
        Attached, ExitReason, OtherCogno, PlacedSplit, PlacedTab, PlacedWorkspace, RelayId,
        SessionPlacement, SessionView, Shown, SplitDirection, StreamId, TerminalSize,
    };
    use crate::sessions::test_support::client_id;
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    #[derive(Default)]
    struct Recorded {
        output: Vec<(StreamId, Vec<u8>)>,
        ended_streams: Vec<StreamId>,
        /// Terminal id and window of every reported exit.
        exits: Vec<(String, String)>,
        exit_reasons: Vec<ExitReason>,
        /// Terminal id, window and taker's name of every session taken over.
        taken_over: Vec<(String, String, Option<String>)>,
        /// Terminal id and window of every session that came free again.
        handed_back: Vec<(String, String)>,
        /// Every size told to a stream that reads along.
        resized: Vec<(StreamId, TerminalSize)>,
        /// Window and readers, each time this client heard who reads along.
        read_along_by: Vec<(String, Vec<Option<String>>)>,
        /// Every window whose reading along was stopped.
        read_along_stopped: Vec<String>,
        /// Every view heard, in the order it came.
        views: Vec<SessionView>,
        /// Request id, output and exit code of every run that ended.
        ran: Vec<(u64, String, i32)>,
        /// Every watch something changed under.
        changed: Vec<crate::protocol::WatchId>,
        sessions_changed: usize,
        /// Takes no more output: its connection broke.
        deaf: bool,
        /// What the programs were said to report, each time, in short
        /// (`brief`), and whether it was no news.
        statuses: Vec<(String, bool)>,
        status_shared: Vec<bool>,
        /// Names and default of every offer this client heard of.
        profiles_offered: Vec<(Vec<String>, Option<String>)>,
        /// Every question passed on to this client, with whom it named.
        asked: Vec<(RelayId, Addressee, String)>,
        /// Every reply that came later than its request: what was answered,
        /// or the error's code.
        replies: Vec<(u64, Result<String, HostErrorCode>)>,
    }

    impl Recorded {
        /// Takes a view in, and notes what changed for its window as a
        /// client would: what it heard before it is compared with.
        fn take_view(&mut self, view: SessionView) {
            let before = self
                .views
                .iter()
                .rev()
                .find(|known| known.terminal_id == view.terminal_id && known.window == view.window)
                .cloned();
            assert!(
                before
                    .as_ref()
                    .is_none_or(|before| before.version < view.version),
                "views of a window come in the order of their versions"
            );
            let (terminal_id, window) = (view.terminal_id.clone(), view.window.clone());
            let was = |shown: &Shown| before.as_ref().is_some_and(|before| before.shown == *shown);
            if let Some(reason) = view.ended {
                self.exits.push((terminal_id.clone(), window.clone()));
                self.exit_reasons.push(reason);
            }
            if let Shown::Other { by, .. } = &view.shown {
                if was(&Shown::You) {
                    self.taken_over
                        .push((terminal_id.clone(), window.clone(), by.name.clone()));
                }
            }
            if view.shown == (Shown::Nobody { yours: true }) && !was(&Shown::Nobody { yours: true })
            {
                self.handed_back.push((terminal_id.clone(), window.clone()));
            }
            if view.shown == Shown::You && view.ended.is_none() {
                let readers_before = before
                    .as_ref()
                    .filter(|before| before.shown == Shown::You)
                    .map_or(&[][..], |before| &before.readers[..]);
                if view.readers != readers_before {
                    let names = view.readers.iter().map(|reader| reader.name.clone());
                    self.read_along_by.push((window.clone(), names.collect()));
                }
            }
            if view.stopped && !before.as_ref().is_some_and(|before| before.stopped) {
                self.read_along_stopped.push(window);
            }
            self.views.push(view);
        }
    }

    #[derive(Default)]
    struct RecordingSink(Mutex<Recorded>);

    impl EventSink for RecordingSink {
        fn event(&self, event: Event) {
            let mut recorded = self.0.lock().unwrap();
            match event {
                Event::PtyStreamEnded { stream } => recorded.ended_streams.push(stream),
                Event::PtySessionState { view } => recorded.take_view(*view),
                Event::ProgramStatus { status, replayed } => {
                    recorded.statuses.push((brief(&status), replayed));
                }
                Event::StatusShared { shared } => recorded.status_shared.push(shared),
                Event::ProfilesOffered { names, default } => {
                    recorded.profiles_offered.push((names, default));
                }
                Event::Asked {
                    relay,
                    to,
                    question,
                } => recorded.asked.push((relay, to, question)),
                Event::PtyWatchedResized { stream, size } => recorded.resized.push((stream, size)),
                Event::SessionsChanged => recorded.sessions_changed += 1,
                Event::PathChanged { watch } => recorded.changed.push(watch),
                Event::Unknown => {}
            }
        }

        fn reply(&self, id: u64, reply: Reply) {
            let reply = match reply {
                Ok(Response::Ran(ran)) => {
                    let mut recorded = self.0.lock().unwrap();
                    recorded.ran.push((id, ran.stdout, ran.exit_code));
                    return;
                }
                Ok(Response::Answered { answer }) => Ok(answer),
                Ok(other) => panic!("a later reply that answers nothing: {other:?}"),
                Err(error) => Err(error.code),
            };
            self.0.lock().unwrap().replies.push((id, reply));
        }

        fn output(&self, output: Output) -> bool {
            let mut recorded = self.0.lock().unwrap();
            if recorded.deaf {
                return false;
            }
            recorded.output.push((output.stream, output.bytes));
            true
        }
    }

    impl RecordingSink {
        fn output_of(&self, stream: u64) -> String {
            let recorded = self.0.lock().unwrap();
            let bytes: Vec<u8> = recorded
                .output
                .iter()
                .filter(|(of, _)| *of == StreamId(stream))
                .flat_map(|(_, bytes)| bytes.clone())
                .collect();
            String::from_utf8_lossy(&bytes).to_string()
        }

        fn ended_streams(&self) -> Vec<u64> {
            let recorded = self.0.lock().unwrap();
            recorded
                .ended_streams
                .iter()
                .map(|stream| stream.0)
                .collect()
        }
    }

    /// A client of this machine, and what the host sent it.
    fn client(id: u64) -> (Client, Arc<RecordingSink>) {
        client_of(id, Origin::ThisMachine, None)
    }

    /// A Cogno on another machine that calls itself `name`.
    fn other_machine(id: u64, name: Option<&str>) -> (Client, Arc<RecordingSink>) {
        client_of(
            id,
            Origin::OtherMachine(format!("machine-{id}").into()),
            name,
        )
    }

    fn client_of(id: u64, origin: Origin, name: Option<&str>) -> (Client, Arc<RecordingSink>) {
        let sink = Arc::new(RecordingSink::default());
        (
            Client {
                id: client_id(id),
                origin,
                name: name.map(str::to_string),
                cogno: true,
                sink: sink.clone(),
            },
            sink,
        )
    }

    fn host() -> Host {
        let home = std::env::temp_dir().join("cogno-host-test-home");
        Host::new(
            home.clone(),
            home.join("host.json"),
            None,
            Default::default(),
        )
    }

    /// The shell lives in another process: waits up to ten seconds.
    fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
        let started = Instant::now();
        while !condition() {
            assert!(
                started.elapsed() < Duration::from_secs(10),
                "timed out waiting until {what}"
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// The client took in what was played back under `stream`; its pane is not shown.
    fn replayed_request(stream: u64) -> Request {
        Request::PtyReplayed {
            terminal_id: "t1".to_string(),
            stream: StreamId(stream),
            size: None,
        }
    }

    fn attach_request(terminal_id: &str, stream: u64) -> Request {
        attach_request_of(terminal_id, WINDOW, stream)
    }

    fn attach_request_of(terminal_id: &str, window: &str, stream: u64) -> Request {
        Request::PtyAttach {
            terminal_id: terminal_id.to_string(),
            window: window.to_string(),
            stream: StreamId(stream),
        }
    }

    /// `client` shows t1 no more, which goes on.
    fn let_go(host: &Host, client: &Client) {
        let window = Owner {
            client: client.id,
            window: WINDOW.to_string(),
        };
        host.sessions.let_go_for_test(&window, &"t1".to_string());
    }

    fn kill_request(terminal_id: &str) -> Request {
        Request::PtyKill {
            terminal_id: terminal_id.to_string(),
        }
    }

    fn window_closed(window: &str) -> Request {
        Request::WindowClosed {
            window: window.to_string(),
        }
    }

    /// Each session's terminal id and whether a client shows it.
    fn sessions_of(host: &Host, client: &Client) -> Vec<(String, bool)> {
        match host.handle(client, Request::ListSessions) {
            Ok(Response::Sessions { sessions }) => sessions
                .into_iter()
                .map(|session| (session.terminal_id, session.attached != Attached::Nowhere))
                .collect(),
            other => panic!("no session list: {other:?}"),
        }
    }

    fn handed_back(sink: &RecordingSink) -> Vec<(String, String)> {
        sink.0.lock().unwrap().handed_back.clone()
    }

    fn exits(sink: &RecordingSink) -> Vec<(String, String)> {
        sink.0.lock().unwrap().exits.clone()
    }

    fn t1_of_window_1() -> Vec<(String, String)> {
        vec![("t1".to_string(), WINDOW.to_string())]
    }

    #[test]
    fn a_session_sends_its_output_under_its_stream_and_a_kill_ends_it_without_an_exit() {
        let (me, sink) = client(1);
        let host = host();

        let spawned = host.handle(&me, spawn_request("t1", 7, WAITING));
        assert!(matches!(spawned, Ok(Response::Spawned { .. })));
        assert_eq!(host.window_of("t1").as_deref(), Some(WINDOW));
        wait_until("the shell printed", || sink.output_of(7).contains("ready"));

        assert!(host.handle(&me, kill_request("t1")).is_ok());
        wait_until("the stream ended", || sink.ended_streams() == [7]);
        assert_eq!(host.window_of("t1"), None);
        assert!(exits(&sink).is_empty());
    }

    #[test]
    fn a_shell_that_ends_on_its_own_reports_its_exit_and_code_to_its_window() {
        let (me, sink) = client(1);
        let host = host();

        let spawned = host.handle(&me, spawn_request("t2", 1, "exit 3"));
        assert!(matches!(spawned, Ok(Response::Spawned { .. })));
        wait_until("the exit was reported", || !exits(&sink).is_empty());

        assert_eq!(exits(&sink), [("t2".to_string(), WINDOW.to_string())]);
        assert_eq!(
            sink.0.lock().unwrap().exit_reasons,
            [ExitReason::Exited { code: 3 }]
        );
        host.shut_down_all();
    }

    #[test]
    fn a_cogno_that_attaches_later_gets_what_it_missed() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, None);
        let host = host();
        host.handle(&office, spawn_request("t1", 1, TWO_LINES))
            .unwrap();
        wait_until("the first line was printed", || {
            at_the_office.output_of(1).contains("first")
        });

        // The laptop takes it before the shell prints its second line.
        host.handle(&laptop, attach_request("t1", 9)).unwrap();

        wait_until("the laptop has both lines", || {
            let output = on_the_laptop.output_of(9);
            output.contains("first") && output.contains("second")
        });
        assert_eq!(sessions_of(&host, &laptop), [("t1".to_string(), true)]);
        assert!(!at_the_office.output_of(1).contains("second"));
        host.shut_down_all();
    }

    #[test]
    fn a_session_ends_with_its_client() {
        let (me, _sink) = client(1);
        let (other, _) = client(2);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        host.handle(&other, spawn_request("t2", 1, WAITING))
            .unwrap();

        host.client_gone(me.id);

        // Only the client that is gone loses its session.
        assert_eq!(sessions_of(&host, &other), [("t2".to_string(), true)]);
        host.shut_down_all();
    }

    #[test]
    fn a_client_that_is_gone_attaches_nothing_and_starts_nothing() {
        let (gone, _) = client(1);
        let (other, _) = client(2);
        let host = host();
        host.handle(&other, spawn_request("t1", 1, WAITING))
            .unwrap();
        host.client_gone(gone.id);

        // Requests of the gone client that were still on their way.
        let attached = host.handle(&gone, attach_request("t1", 3));
        let spawned = host.handle(&gone, spawn_request("t2", 4, WAITING));

        assert_eq!(attached.unwrap_err().code, HostErrorCode::WindowClosed);
        assert_eq!(spawned.unwrap_err().code, HostErrorCode::WindowClosed);
        assert_eq!(sessions_of(&host, &other), [("t1".to_string(), true)]);
        host.shut_down_all();
    }

    #[test]
    fn a_second_client_takes_a_session_over_and_the_first_is_told() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = client(2);
        let host = host();
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        wait_until("the shell printed the port", || {
            at_the_office.output_of(1).contains("ready")
        });

        let attached = host.handle(&laptop, attach_request("t1", 5));

        assert!(matches!(
            attached,
            Ok(Response::Attached { session }) if session.attached == Attached::ThisClient
        ));
        wait_until("the laptop has the output so far", || {
            on_the_laptop.output_of(5).contains("ready")
        });
        assert_eq!(at_the_office.ended_streams(), [1]);
        assert_eq!(
            at_the_office.0.lock().unwrap().taken_over,
            [("t1".to_string(), WINDOW.to_string(), None)]
        );
        // It is the laptop's now: the office going away changes nothing.
        host.client_gone(office.id);
        assert_eq!(sessions_of(&host, &laptop), [("t1".to_string(), true)]);
        host.shut_down_all();
    }

    #[test]
    fn a_client_can_let_go_of_a_session_and_come_back_to_it() {
        let (me, sink) = client(1);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        wait_until("the shell printed the port", || {
            sink.output_of(1).contains("ready")
        });

        let_go(&host, &me);
        assert_eq!(sink.ended_streams(), [1]);
        assert_eq!(sessions_of(&host, &me), [("t1".to_string(), false)]);

        host.handle(&me, attach_request("t1", 2)).unwrap();
        wait_until("the output came again", || {
            sink.output_of(2).contains("ready")
        });
        // Nobody was taken over: the session had no client.
        assert!(sink.0.lock().unwrap().taken_over.is_empty());
        host.shut_down_all();
    }

    #[test]
    fn a_session_says_where_it_sits_and_who_shows_it() {
        let (office, _) = client_of(1, Origin::ThisMachine, Some("office-pc"));
        let (laptop, on_the_laptop) = other_machine(2, Some("lars-laptop"));
        let host = host();
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        let placement = SessionPlacement {
            workspace: Some(PlacedWorkspace {
                id: "ws-1".to_string(),
                name: "Backend".to_string(),
                position: 0,
                color: Some("blue".to_string()),
            }),
            tab: Some(PlacedTab {
                id: "tab-1".to_string(),
                title: "api".to_string(),
                position: 2,
            }),
            splits: vec![PlacedSplit {
                direction: SplitDirection::Vertical,
                ratio: 0.5,
                second: true,
            }],
            title: Some("npm run dev".to_string()),
            directory: Some("C:\\dev\\api".to_string()),
        };
        host.handle(
            &office,
            Request::PtyPlace {
                terminal_id: "t1".to_string(),
                window: WINDOW.to_string(),
                placement: placement.clone(),
            },
        )
        .unwrap();
        let listed = |asker: &Client| match host.handle(asker, Request::ListSessions) {
            Ok(Response::Sessions { mut sessions }) => sessions.remove(0),
            other => panic!("no session list: {other:?}"),
        };

        // The laptop finds it by its place, shown at the office.
        let seen = listed(&laptop);
        assert_eq!(seen.placement, placement);
        assert_eq!(
            seen.attached,
            Attached::OtherClient {
                by: OtherCogno {
                    name: Some("office-pc".to_string()),
                    machine: None,
                },
                owner: true
            }
        );

        // It takes it over: the office is told by whom.
        host.handle(&laptop, attach_request("t1", 9)).unwrap();
        wait_until("the laptop has the output", || {
            on_the_laptop.output_of(9).contains("ready")
        });
        assert_eq!(
            listed(&office).attached,
            Attached::OtherClient {
                by: OtherCogno {
                    name: Some("lars-laptop".to_string()),
                    machine: Some("machine-2".to_string()),
                },
                owner: false
            }
        );
        assert_eq!(listed(&laptop).attached, Attached::ThisClient);

        // It belongs to the office's window, which places it on: the laptop
        // does not, nor another window of the office.
        let place = |client: &Client, window: &str, title: &str| {
            host.handle(
                client,
                Request::PtyPlace {
                    terminal_id: "t1".to_string(),
                    window: window.to_string(),
                    placement: SessionPlacement {
                        title: Some(title.to_string()),
                        ..placement.clone()
                    },
                },
            )
        };
        assert!(place(&laptop, WINDOW, "forged").is_err());
        assert!(place(&office, "another", "not mine").is_err());
        assert_eq!(listed(&laptop).placement, placement);
        place(&office, WINDOW, "renamed").unwrap();
        assert_eq!(listed(&laptop).placement.title.as_deref(), Some("renamed"));
        host.shut_down_all();
    }

    /// Profiles that wait, under `names`.
    fn waiting_profiles(names: &[&str]) -> Vec<OfferedProfile> {
        let Request::PtySpawn { options, .. } = spawn_request("any", 0, WAITING) else {
            unreachable!()
        };
        names
            .iter()
            .map(|name| OfferedProfile {
                name: name.to_string(),
                profile: options.profile.clone(),
                integration_version: "test".to_string(),
            })
            .collect()
    }

    /// A profile that waits, as this machine's app offers it.
    fn offer(host: &Host, app: &Client, names: &[&str]) {
        let profiles = waiting_profiles(names);
        let default = names.first().map(|name| name.to_string());
        host.handle(app, Request::OfferProfiles { profiles, default })
            .unwrap();
    }

    #[test]
    fn what_the_process_that_holds_the_host_offers_stays_when_a_client_goes() {
        let (app, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let host = host();
        let code = |request| host.handle(&laptop, request).unwrap_err().code;

        host.offer_profiles(waiting_profiles(&["bash"]));
        // A client's offer counts while it is there.
        offer(&host, &app, &[]);
        assert_eq!(code(start(None)), HostErrorCode::NewShellsOff);
        host.client_gone(app.id);

        started(&host, &laptop);
        host.shut_down_all();
    }

    fn start(profile: Option<&str>) -> Request {
        Request::StartShell {
            profile: profile.map(str::to_string),
            working_dir: None,
        }
    }

    /// The shell `client` starts by the default profile.
    fn started(host: &Host, client: &Client) -> String {
        match host.handle(client, start(None)) {
            Ok(Response::Started { terminal_id }) => terminal_id,
            other => panic!("not started: {other:?}"),
        }
    }

    fn runs(host: &Host, terminal_id: &str) -> bool {
        host.sessions
            .list(&client(99).0)
            .iter()
            .any(|session| session.terminal_id == terminal_id)
    }

    /// The same machine, connected anew.
    fn again(machine: &Client, id: u64) -> Client {
        Client {
            origin: machine.origin.clone(),
            ..client(id).0
        }
    }

    #[test]
    fn another_machine_starts_shells_only_by_the_profiles_offered_here() {
        let (office, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let host = host();
        let code = |request| host.handle(&laptop, request).unwrap_err().code;

        // Nothing is offered: no new shells.
        assert_eq!(code(start(None)), HostErrorCode::NewShellsOff);
        offer(&host, &office, &["zsh", "bash"]);
        assert_eq!(code(start(Some("fish"))), HostErrorCode::InvalidRequest);
        // Nothing of its own: neither profiles nor a program.
        let own = Request::OfferProfiles {
            profiles: vec![],
            default: None,
        };
        assert!(host.handle(&laptop, own).is_err());
        assert!(host
            .handle(&laptop, spawn_request("t1", 1, WAITING))
            .is_err());

        let terminal_id = started(&host, &laptop);
        let sessions = host.sessions.list(&laptop);
        let session = &sessions[0];
        assert_eq!(session.terminal_id, terminal_id);
        assert_eq!(session.attached, Attached::Nowhere);
        assert!(session.opened_by.as_ref().is_some_and(|by| by.by_you));
        let env = session.profile.env.as_ref().unwrap();
        assert!(!env[env_vars::COGNO_SESSION_TOKEN].is_empty());

        // Switched off again, or the app that offered them gone.
        offer(&host, &office, &[]);
        assert_eq!(code(start(None)), HostErrorCode::NewShellsOff);
        offer(&host, &office, &["zsh"]);
        host.client_gone(office.id);
        assert_eq!(code(start(None)), HostErrorCode::NewShellsOff);
        host.shut_down_all();
    }

    #[test]
    fn a_paired_machine_hears_what_is_offered_when_it_comes_and_when_that_changes() {
        let (office, office_sink) = client(1);
        let (laptop, laptop_sink) = other_machine(2, Some("laptop"));
        let host = host();
        let heard =
            |sink: &RecordingSink| std::mem::take(&mut sink.0.lock().unwrap().profiles_offered);
        let names = |names: &[&str]| {
            names
                .iter()
                .map(|name| name.to_string())
                .collect::<Vec<_>>()
        };

        // Nothing is offered yet: it hears that too.
        host.client_came(&office);
        host.client_came(&laptop);
        assert_eq!(heard(&laptop_sink), [(vec![], None)]);

        offer(&host, &office, &["zsh", "bash"]);
        assert_eq!(
            heard(&laptop_sink),
            [(names(&["zsh", "bash"]), Some("zsh".to_string()))]
        );
        // One that comes later hears what stands.
        let (desktop, desktop_sink) = other_machine(3, Some("desktop"));
        host.client_came(&desktop);
        assert_eq!(heard(&desktop_sink).len(), 1);

        // A machine that is gone hears no more; the app gone withdraws the offer.
        host.client_gone(desktop.id);
        host.client_gone(office.id);
        assert_eq!(heard(&laptop_sink), [(vec![], None)]);
        assert!(heard(&desktop_sink).is_empty());
        // This machine's own clients are not told.
        assert!(heard(&office_sink).is_empty());
        host.shut_down_all();
    }

    #[test]
    fn this_machine_starts_no_shell_by_the_profiles_for_others() {
        let (office, _) = client(1);
        let host = host();
        offer(&host, &office, &["zsh"]);

        assert!(host.handle(&office, start(None)).is_err());
    }

    #[test]
    fn a_shell_another_machine_started_ends_with_the_pane_there() {
        let (office, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let (tablet, _) = other_machine(3, Some("tablet"));
        let host = host();
        offer(&host, &office, &["zsh"]);
        let id = started(&host, &laptop);
        host.handle(&laptop, attach_request(&id, 5)).unwrap();

        // Not with a pane of anybody who does not own it, shown or not.
        for other in [&office, &tablet] {
            host.handle(other, pane_closed(&id, WINDOW)).unwrap();
            assert!(runs(&host, &id));
        }
        host.handle(&laptop, pane_closed(&id, WINDOW)).unwrap();
        assert!(!runs(&host, &id));
    }

    #[test]
    fn a_shell_another_machine_started_outlives_its_windows_and_connections() {
        let (office, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let host = host();
        offer(&host, &office, &["zsh"]);
        let id = started(&host, &laptop);
        host.handle(&laptop, attach_request(&id, 5)).unwrap();

        host.handle(
            &laptop,
            Request::WindowClosed {
                window: WINDOW.to_string(),
            },
        )
        .unwrap();
        host.client_gone(laptop.id);
        assert!(runs(&host, &id));

        // It finds it again, on another connection, and ends it.
        let back = again(&laptop, 7);
        let found = host.sessions.get(&back, &id).unwrap();
        assert!(found.opened_by.is_some_and(|by| by.by_you));
        host.handle(&back, attach_request(&id, 5)).unwrap();
        host.handle(&back, pane_closed(&id, WINDOW)).unwrap();
        assert!(!runs(&host, &id));
    }

    #[test]
    fn a_shell_another_machine_started_is_lent_to_this_one_and_goes_back() {
        let (office, _) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let host = host();
        offer(&host, &office, &["zsh"]);
        let id = started(&host, &laptop);
        host.handle(&laptop, attach_request(&id, 5)).unwrap();

        host.handle(&office, attach_request(&id, 6)).unwrap();
        let seen = host.sessions.get(&office, &id).unwrap();
        assert!(seen.opened_by.is_some_and(|by| !by.by_you));
        host.handle(&office, pane_closed(&id, WINDOW)).unwrap();
        assert!(runs(&host, &id));
        assert_eq!(
            on_the_laptop.0.lock().unwrap().handed_back,
            [(id.clone(), WINDOW.to_string())]
        );

        // Shown elsewhere: closing the pane on the laptop ends nothing, and
        // the laptop waits for it no more.
        host.handle(&office, attach_request(&id, 6)).unwrap();
        host.handle(&laptop, pane_closed(&id, WINDOW)).unwrap();
        assert!(runs(&host, &id));
        host.handle(&office, pane_closed(&id, WINDOW)).unwrap();
        assert_eq!(on_the_laptop.0.lock().unwrap().handed_back.len(), 1);
        // Nor does it end with a window of this machine that showed it.
        host.handle(&office, attach_request(&id, 6)).unwrap();
        host.client_gone(office.id);
        assert!(runs(&host, &id));
        host.shut_down_all();
    }

    #[test]
    fn the_shells_a_machine_started_end_when_it_is_unpaired() {
        let (office, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let (tablet, _) = other_machine(3, Some("tablet"));
        let host = host();
        offer(&host, &office, &["zsh"]);
        for machine in [&laptop, &tablet] {
            host.client_came(machine);
        }
        let of_the_laptop = started(&host, &laptop);
        let of_the_tablet = started(&host, &tablet);

        host.machine_gone(laptop.machine().unwrap().clone());
        assert!(!runs(&host, &of_the_laptop));
        assert!(runs(&host, &of_the_tablet));
        // A start that was on its way comes too late.
        assert!(host.handle(&laptop, start(None)).is_err());

        // Paired again, it may.
        let back = again(&laptop, 7);
        host.client_came(&back);
        started(&host, &back);
        host.shut_down_all();
    }

    #[test]
    fn a_shell_another_machine_started_is_placed_by_that_machine_alone() {
        let (office, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let (tablet, _) = other_machine(3, Some("tablet"));
        let host = host();
        offer(&host, &office, &["zsh"]);
        let id = started(&host, &laptop);
        let place = |client: &Client| {
            host.handle(
                client,
                Request::PtyPlace {
                    terminal_id: id.clone(),
                    window: WINDOW.to_string(),
                    placement: SessionPlacement::default(),
                },
            )
        };

        assert!(place(&laptop).is_ok());
        assert!(place(&tablet).is_err());
        assert!(place(&office).is_err());
        host.shut_down_all();
    }

    #[test]
    fn what_git_asks_in_a_shell_another_machine_started_goes_to_this_machines_app() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let (git, _) = client(3);
        let host = host();
        for client in [&office, &laptop, &git] {
            host.client_came(client);
        }
        offer(&host, &office, &["zsh"]);
        let id = started(&host, &laptop);
        host.handle(&laptop, attach_request(&id, 5)).unwrap();

        host.ask(
            &git,
            1,
            Addressee::TerminalOwner {
                terminal_id: id.clone(),
            },
            QUESTION.to_string(),
        );

        assert_eq!(asked_of(&at_the_office).len(), 1);
        assert!(asked_of(&on_the_laptop).is_empty());
        host.shut_down_all();
    }

    #[test]
    fn who_read_the_sessions_hears_once_that_they_changed() {
        let (office, _) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("lars-laptop"));
        let host = host();
        let heard = || on_the_laptop.0.lock().unwrap().sessions_changed;
        let read = || {
            host.handle(&laptop, Request::ListSessions).unwrap();
        };
        let place = |title: &str| {
            host.handle(
                &office,
                Request::PtyPlace {
                    terminal_id: "t1".to_string(),
                    window: WINDOW.to_string(),
                    placement: SessionPlacement {
                        title: Some(title.to_string()),
                        ..SessionPlacement::default()
                    },
                },
            )
            .unwrap();
        };

        // Who never read hears nothing.
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        assert_eq!(heard(), 0);

        // However often they change, once - until they are read again.
        read();
        place("one");
        place("two");
        assert_eq!(heard(), 1);
        read();
        // The same place is no change.
        place("two");
        assert_eq!(heard(), 1);
        place("three");
        assert_eq!(heard(), 2);

        // Shown elsewhere, let go, begun and ended.
        read();
        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        assert_eq!(heard(), 3);
        read();
        let_go(&host, &laptop);
        assert_eq!(heard(), 4);
        read();
        host.handle(&office, spawn_request("t2", 2, WAITING))
            .unwrap();
        assert_eq!(heard(), 5);
        read();
        host.handle(
            &office,
            Request::PtyKill {
                terminal_id: "t2".to_string(),
            },
        )
        .unwrap();
        assert_eq!(heard(), 6);

        // Gone: nothing is kept for it.
        read();
        host.client_gone(laptop.id);
        place("four");
        assert_eq!(heard(), 6);
        host.shut_down_all();
    }

    #[test]
    fn a_session_that_was_taken_over_does_not_end_with_the_client_that_took_it() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("lars-laptop"));
        let host = host();
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        wait_until("the laptop has the output", || {
            on_the_laptop.output_of(5).contains("ready")
        });
        assert_eq!(
            at_the_office.0.lock().unwrap().taken_over,
            [(
                "t1".to_string(),
                WINDOW.to_string(),
                Some("lars-laptop".to_string())
            )]
        );

        // The laptop is closed without a word.
        host.client_gone(laptop.id);

        // The shell is still there for the office to take back.
        assert_eq!(sessions_of(&host, &office), [("t1".to_string(), false)]);
        host.handle(&office, attach_request("t1", 2)).unwrap();
        wait_until("the office has it back", || {
            at_the_office.output_of(2).contains("ready")
        });
        host.shut_down_all();
    }

    #[test]
    fn attaching_to_a_session_that_is_not_there_fails_with_its_code() {
        let (me, _sink) = client(1);
        let host = host();

        let attached = host.handle(&me, attach_request("nobody", 1));
        assert_eq!(attached.unwrap_err().code, HostErrorCode::SessionNotFound);
    }

    #[test]
    fn a_session_is_found_by_its_id_before_anyone_attaches() {
        let (office, _) = client(1);
        let (laptop, _) = client(2);
        let host = host();
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();

        let found = host.handle(
            &laptop,
            Request::GetSession {
                terminal_id: "t1".to_string(),
            },
        );
        let missing = host.handle(
            &laptop,
            Request::GetSession {
                terminal_id: "t2".to_string(),
            },
        );

        assert!(matches!(
            found,
            Ok(Response::Session { session }) if session.terminal_id == "t1"
        ));
        assert_eq!(missing.unwrap_err().code, HostErrorCode::SessionNotFound);
        host.shut_down_all();
    }

    #[test]
    fn a_request_this_host_does_not_know_is_refused_with_its_code() {
        let (me, _sink) = client(1);
        let refused = host().handle(&me, Request::Unknown);
        assert_eq!(refused.unwrap_err().code, HostErrorCode::UnknownRequest);
    }

    #[test]
    fn a_client_that_attaches_again_has_not_been_taken_over() {
        let (me, sink) = client(1);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();

        host.handle(&me, attach_request("t1", 2)).unwrap();

        wait_until("the output came again", || {
            sink.output_of(2).contains("ready")
        });
        assert_eq!(sink.ended_streams(), [1]);
        assert!(sink.0.lock().unwrap().taken_over.is_empty());
        host.shut_down_all();
    }

    /// The office started `t1`; the laptop has taken it over.
    struct TakenOver {
        host: Host,
        office: Client,
        at_the_office: Arc<RecordingSink>,
        laptop: Client,
        on_the_laptop: Arc<RecordingSink>,
    }

    /// The office's shell, borrowed by the laptop. It shows what is typed.
    fn taken_over_by_the_laptop() -> TakenOver {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, None);
        let host = host();
        host.handle(&office, spawn_request("t1", 1, ECHOING))
            .unwrap();
        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        wait_until("the laptop has the output", || {
            on_the_laptop.output_of(5).contains("ready")
        });
        TakenOver {
            host,
            office,
            at_the_office,
            laptop,
            on_the_laptop,
        }
    }

    #[test]
    fn whoever_lost_a_session_hears_when_it_is_let_go() {
        let taken = taken_over_by_the_laptop();
        assert!(handed_back(&taken.at_the_office).is_empty());

        let_go(&taken.host, &taken.laptop);

        assert_eq!(handed_back(&taken.at_the_office), t1_of_window_1());
        // The one that let it go knows that already.
        assert!(handed_back(&taken.on_the_laptop).is_empty());
        taken.host.shut_down_all();
    }

    #[test]
    fn whoever_lost_a_session_hears_when_its_taker_is_gone() {
        let taken = taken_over_by_the_laptop();

        // The laptop is closed without a word.
        taken.host.client_gone(taken.laptop.id);

        assert_eq!(handed_back(&taken.at_the_office), t1_of_window_1());
        taken.host.shut_down_all();
    }

    #[test]
    fn whoever_lost_a_session_hears_when_the_takers_window_closes() {
        let taken = taken_over_by_the_laptop();

        taken
            .host
            .handle(&taken.laptop, window_closed(WINDOW))
            .unwrap();

        assert_eq!(handed_back(&taken.at_the_office), t1_of_window_1());
        taken.host.shut_down_all();
    }

    #[test]
    fn an_owner_that_took_its_session_back_waits_for_nobody() {
        let taken = taken_over_by_the_laptop();

        // The office takes it back, then lets it go itself - twice over.
        taken
            .host
            .handle(&taken.office, attach_request("t1", 2))
            .unwrap();
        for _ in 0..2 {
            let_go(&taken.host, &taken.office);
        }

        // The laptop only borrowed it: it does not go back there.
        assert!(handed_back(&taken.on_the_laptop).is_empty());
        assert!(handed_back(&taken.at_the_office).is_empty());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_borrowed_session_is_not_passed_on_to_a_third() {
        let taken = taken_over_by_the_laptop();
        let (tablet, on_the_tablet) = other_machine(3, None);

        let refused = taken.host.handle(&tablet, attach_request("t1", 6));
        assert_eq!(refused.unwrap_err().code, HostErrorCode::Borrowed);

        // The laptop still shows it, and lets it go to its owner.
        let_go(&taken.host, &taken.laptop);
        assert_eq!(handed_back(&taken.at_the_office), t1_of_window_1());
        assert!(handed_back(&on_the_tablet).is_empty());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_third_may_take_a_session_once_its_borrower_let_it_go() {
        let taken = taken_over_by_the_laptop();
        let (tablet, _on_the_tablet) = other_machine(3, None);
        let_go(&taken.host, &taken.laptop);

        taken.host.handle(&tablet, attach_request("t1", 6)).unwrap();
        taken.host.shut_down_all();
    }

    #[test]
    fn a_reader_that_fell_behind_hears_that_the_session_ended() {
        let taken = taken_over_by_the_laptop();
        let (tablet, on_the_tablet) = other_machine(3, Some("tablet"));
        taken
            .host
            .handle(&tablet, watch_request_of("t1", WINDOW, 7))
            .unwrap();
        // It falls behind: its stream ends, and it still counts as reading.
        taken.host.sessions.fall_behind_for_test("t1", tablet.id);

        taken
            .host
            .handle(&taken.laptop, kill_request("t1"))
            .unwrap();

        wait_until("the tablet heard of the end", || {
            exits(&on_the_tablet) == t1_of_window_1()
        });
        taken.host.shut_down_all();
    }

    #[test]
    fn a_session_ends_with_its_owner_also_while_another_machine_shows_it() {
        let taken = taken_over_by_the_laptop();

        // The office closes while the laptop shows its shell.
        taken.host.client_gone(taken.office.id);

        wait_until("the laptop heard of the end", || {
            exits(&taken.on_the_laptop) == t1_of_window_1()
        });
        assert_eq!(
            taken.on_the_laptop.0.lock().unwrap().exit_reasons,
            [ExitReason::KilledByAnotherClient]
        );
        assert!(sessions_of(&taken.host, &taken.laptop).is_empty());
        taken.host.shut_down_all();
    }

    fn watch_request_of(terminal_id: &str, window: &str, stream: u64) -> Request {
        Request::PtyWatch {
            terminal_id: terminal_id.to_string(),
            window: window.to_string(),
            stream: StreamId(stream),
        }
    }

    fn write_request(data: &str) -> Request {
        Request::PtyWrite {
            terminal_id: "t1".to_string(),
            data: data.to_string(),
        }
    }

    fn size_of_t1(host: &Host, client: &Client) -> TerminalSize {
        match host.handle(
            client,
            Request::GetSession {
                terminal_id: "t1".to_string(),
            },
        ) {
            Ok(Response::Session { session }) => session.size,
            _ => panic!("t1 runs"),
        }
    }

    #[test]
    fn whoever_lost_a_session_reads_along_without_typing_into_it() {
        let taken = taken_over_by_the_laptop();

        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();
        taken
            .host
            .handle(&taken.laptop, write_request("typed on the laptop"))
            .unwrap();

        // What was kept, then what the laptop typed, as the terminal echoes it.
        wait_until("the office reads along", || {
            let read = taken.at_the_office.output_of(3);
            read.contains("ready") && read.contains("typed on the laptop")
        });
        let typed = taken
            .host
            .handle(&taken.office, write_request("typed in the office"));
        assert_eq!(typed.unwrap_err().code, HostErrorCode::AttachedElsewhere);
        taken.host.shut_down_all();
    }

    #[test]
    fn whoever_reads_along_hears_the_size_and_sets_none() {
        let taken = taken_over_by_the_laptop();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();
        let laptop_size = TerminalSize {
            cols: 140,
            rows: 40,
        };

        taken
            .host
            .handle(
                &taken.laptop,
                Request::PtyResize {
                    terminal_id: "t1".to_string(),
                    size: laptop_size,
                },
            )
            .unwrap();

        assert_eq!(
            taken.at_the_office.0.lock().unwrap().resized,
            [(StreamId(3), laptop_size)]
        );
        // Neither does the office's replay size it.
        taken
            .host
            .handle(
                &taken.office,
                Request::PtyReplayed {
                    terminal_id: "t1".to_string(),
                    stream: StreamId(3),
                    size: Some(TerminalSize { cols: 20, rows: 5 }),
                },
            )
            .unwrap();
        assert_eq!(size_of_t1(&taken.host, &taken.laptop), laptop_size);
        taken.host.shut_down_all();
    }

    #[test]
    fn another_window_of_the_same_app_that_reads_along_sizes_nothing() {
        let (me, sink) = client(1);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        host.handle(&me, attach_request_of("t1", "second", 2))
            .unwrap();
        let shown_size = size_of_t1(&host, &me);

        host.handle(&me, watch_request_of("t1", WINDOW, 3)).unwrap();
        wait_until("the first window reads along", || {
            sink.output_of(3).contains("ready")
        });
        host.handle(
            &me,
            Request::PtyReplayed {
                terminal_id: "t1".to_string(),
                stream: StreamId(3),
                size: Some(TerminalSize { cols: 20, rows: 5 }),
            },
        )
        .unwrap();

        assert_eq!(size_of_t1(&host, &me), shown_size);
        host.shut_down_all();
    }

    #[test]
    fn whoever_reads_along_hears_that_the_session_ended_once() {
        let taken = taken_over_by_the_laptop();
        let (tablet, on_the_tablet) = other_machine(3, None);
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();
        taken
            .host
            .handle(&tablet, watch_request_of("t1", WINDOW, 7))
            .unwrap();

        taken
            .host
            .handle(&taken.laptop, kill_request("t1"))
            .unwrap();

        // The office, which it was taken from, hears it once.
        assert_eq!(exits(&taken.at_the_office), t1_of_window_1());
        assert_eq!(exits(&on_the_tablet), t1_of_window_1());
        assert!(taken.at_the_office.ended_streams().contains(&3));
        assert!(on_the_tablet.ended_streams().contains(&7));
        taken.host.shut_down_all();
    }

    #[test]
    fn a_window_that_takes_the_session_back_reads_along_no_more() {
        let taken = taken_over_by_the_laptop();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();

        taken
            .host
            .handle(&taken.office, attach_request("t1", 4))
            .unwrap();

        assert!(taken.at_the_office.ended_streams().contains(&3));
        taken
            .host
            .handle(&taken.laptop, write_request("typed on the laptop"))
            .unwrap_err();
        taken.host.shut_down_all();
    }

    fn read_along_by(sink: &RecordingSink) -> Vec<(String, Vec<Option<String>>)> {
        sink.0.lock().unwrap().read_along_by.clone()
    }

    fn stop_read_along_request() -> Request {
        Request::PtyStopReadAlong {
            terminal_id: "t1".to_string(),
            window: WINDOW.to_string(),
        }
    }

    #[test]
    fn whoever_shows_a_session_hears_who_reads_it_along() {
        let taken = taken_over_by_the_laptop();
        let (tablet, _) = other_machine(3, Some("tablet"));

        taken
            .host
            .handle(&tablet, watch_request_of("t1", WINDOW, 7))
            .unwrap();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();
        // Watching again, as after falling behind, changes nobody.
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 4))
            .unwrap();

        assert_eq!(
            read_along_by(&taken.on_the_laptop),
            [
                (WINDOW.to_string(), vec![Some("tablet".to_string())]),
                (WINDOW.to_string(), vec![Some("tablet".to_string()), None]),
            ]
        );
        taken.host.shut_down_all();
    }

    #[test]
    fn whoever_comes_to_show_a_session_hears_who_reads_it_along() {
        let taken = taken_over_by_the_laptop();
        let (tablet, on_the_tablet) = other_machine(3, Some("tablet"));
        let _ = on_the_tablet;
        taken
            .host
            .handle(&tablet, watch_request_of("t1", WINDOW, 7))
            .unwrap();

        // The office takes it back, and hears that the tablet reads along.
        taken
            .host
            .handle(&taken.office, attach_request("t1", 3))
            .unwrap();

        assert!(read_along_by(&taken.at_the_office)
            .contains(&(WINDOW.to_string(), vec![Some("tablet".to_string())])));
        taken.host.shut_down_all();
    }

    #[test]
    fn whoever_shows_a_session_ends_reading_along() {
        let taken = taken_over_by_the_laptop();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();
        wait_until("the office reads along", || {
            taken.at_the_office.output_of(3).contains("ready")
        });

        taken
            .host
            .handle(&taken.laptop, stop_read_along_request())
            .unwrap();
        taken
            .host
            .handle(&taken.laptop, write_request("typed on the laptop"))
            .unwrap();
        wait_until("the laptop sees what it typed", || {
            taken
                .on_the_laptop
                .output_of(5)
                .contains("typed on the laptop")
        });

        assert_eq!(
            taken.at_the_office.0.lock().unwrap().read_along_stopped,
            [WINDOW.to_string()]
        );
        assert!(!taken
            .at_the_office
            .output_of(3)
            .contains("typed on the laptop"));
        assert_eq!(
            read_along_by(&taken.on_the_laptop).last(),
            Some(&(WINDOW.to_string(), vec![]))
        );
        taken.host.shut_down_all();
    }

    #[test]
    fn only_whoever_shows_a_session_ends_reading_along() {
        let taken = taken_over_by_the_laptop();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();

        let stopped = taken.host.handle(&taken.office, stop_read_along_request());

        assert_eq!(stopped.unwrap_err().code, HostErrorCode::AttachedElsewhere);
        assert!(taken
            .at_the_office
            .0
            .lock()
            .unwrap()
            .read_along_stopped
            .is_empty());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_window_that_stops_reading_along_says_so() {
        let taken = taken_over_by_the_laptop();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 3))
            .unwrap();

        taken.host.handle(&taken.office, unwatch_request()).unwrap();

        assert_eq!(
            read_along_by(&taken.on_the_laptop).last(),
            Some(&(WINDOW.to_string(), vec![]))
        );
        taken.host.shut_down_all();
    }

    fn unwatch_request() -> Request {
        Request::PtyUnwatch {
            terminal_id: "t1".to_string(),
            window: WINDOW.to_string(),
        }
    }

    #[test]
    fn a_window_that_reads_along_again_after_it_stopped_does_so() {
        let taken = taken_over_by_the_laptop();
        taken.host.handle(&taken.office, unwatch_request()).unwrap();

        taken
            .host
            .handle(&taken.office, watch_request_of("t1", WINDOW, 4))
            .unwrap();

        assert_eq!(
            read_along_by(&taken.on_the_laptop).last(),
            Some(&(WINDOW.to_string(), vec![None]))
        );
        taken.host.shut_down_all();
    }

    #[test]
    fn a_window_that_closes_reads_along_no_more() {
        let taken = taken_over_by_the_laptop();
        taken
            .host
            .handle(&taken.office, watch_request_of("t1", "second", 3))
            .unwrap();

        taken
            .host
            .handle(
                &taken.office,
                Request::WindowClosed {
                    window: "second".to_string(),
                },
            )
            .unwrap();

        assert_eq!(
            read_along_by(&taken.on_the_laptop).last(),
            Some(&(WINDOW.to_string(), vec![]))
        );
        taken.host.shut_down_all();
    }

    fn pane_closed(terminal_id: &str, window: &str) -> Request {
        Request::PaneClosed {
            terminal_id: terminal_id.to_string(),
            window: window.to_string(),
        }
    }

    #[test]
    fn closing_its_pane_ends_a_session_also_while_another_machine_shows_it() {
        let taken = taken_over_by_the_laptop();

        taken
            .host
            .handle(&taken.office, pane_closed("t1", WINDOW))
            .unwrap();

        assert_eq!(exits(&taken.on_the_laptop), t1_of_window_1());
        // The window that closed the pane knows that already.
        assert!(exits(&taken.at_the_office).is_empty());
        assert!(sessions_of(&taken.host, &taken.laptop).is_empty());
        taken.host.shut_down_all();
    }

    #[test]
    fn only_the_window_a_session_belongs_to_ends_it_by_closing_a_pane() {
        let taken = taken_over_by_the_laptop();

        // Another window of the office; and the laptop that borrowed it, which
        // lets it go.
        taken
            .host
            .handle(&taken.office, pane_closed("t1", "window-2"))
            .unwrap();
        taken
            .host
            .handle(&taken.laptop, pane_closed("t1", WINDOW))
            .unwrap();

        assert_eq!(
            sessions_of(&taken.host, &taken.office),
            [("t1".to_string(), false)]
        );
        taken.host.shut_down_all();
    }

    #[test]
    fn a_cogno_on_another_machine_starts_nothing_and_writes_nothing_here() {
        let (laptop, on_the_laptop) = other_machine(2, None);
        let host = host();
        let not_its_business = [
            spawn_request("t1", 1, WAITING),
            Request::InstallShellIntegration {
                version: "test".to_string(),
                files: Vec::new(),
            },
            Request::ListShells,
            Request::OwnPrompts {
                session: "s".to_string(),
            },
        ];

        for request in not_its_business {
            let refused = host.handle(&laptop, request);
            assert_eq!(refused.unwrap_err().code, HostErrorCode::InvalidRequest);
        }
        host.ask(&laptop, 9, terminal("t1"), "{}".to_string());

        assert_eq!(
            replies_of(&on_the_laptop),
            [(9, Err(HostErrorCode::InvalidRequest))]
        );
        assert!(sessions_of(&host, &laptop).is_empty());
    }

    #[test]
    fn whoever_shows_or_waits_for_a_session_hears_when_another_ends_it() {
        let taken = taken_over_by_the_laptop();
        let (panel, _) = client(3);

        // A third Cogno ends it from its Remote panel.
        taken.host.handle(&panel, kill_request("t1")).unwrap();

        assert_eq!(exits(&taken.on_the_laptop), t1_of_window_1());
        assert_eq!(
            taken.on_the_laptop.0.lock().unwrap().exit_reasons,
            [ExitReason::KilledByAnotherClient]
        );
        // The office waited for it to come back; it will not.
        assert_eq!(exits(&taken.at_the_office), t1_of_window_1());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_client_that_ends_its_own_session_hears_nothing_back() {
        let taken = taken_over_by_the_laptop();

        taken
            .host
            .handle(&taken.laptop, kill_request("t1"))
            .unwrap();

        assert!(exits(&taken.on_the_laptop).is_empty());
        assert_eq!(exits(&taken.at_the_office), t1_of_window_1());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_client_that_no_longer_shows_a_session_cannot_let_it_go() {
        let taken = taken_over_by_the_laptop();

        // The office's request crossed the takeover.
        let_go(&taken.host, &taken.office);

        assert_eq!(
            sessions_of(&taken.host, &taken.office),
            [("t1".to_string(), true)]
        );
        assert!(handed_back(&taken.at_the_office).is_empty());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_session_taken_by_another_window_of_this_app_ends_with_that_window() {
        let (me, sink) = client(1);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        host.handle(&me, attach_request_of("t1", "window-2", 2))
            .unwrap();

        host.handle(&me, window_closed("window-2")).unwrap();

        // The window it was taken from waited for it; it will not come back.
        wait_until("the first window heard of the end", || {
            exits(&sink) == t1_of_window_1()
        });
        assert!(sessions_of(&host, &me).is_empty());
        host.shut_down_all();
    }

    #[test]
    fn only_the_client_that_shows_a_session_types_into_it_or_sizes_it() {
        let taken = taken_over_by_the_laptop();

        // The office's typing crossed the takeover.
        let typed = taken.host.handle(
            &taken.office,
            Request::PtyWrite {
                terminal_id: "t1".to_string(),
                data: "echo typed by the office".to_string(),
            },
        );
        let sized = taken.host.handle(
            &taken.office,
            Request::PtyResize {
                terminal_id: "t1".to_string(),
                size: TerminalSize { cols: 20, rows: 5 },
            },
        );

        assert_eq!(typed.unwrap_err().code, HostErrorCode::AttachedElsewhere);
        assert_eq!(sized.unwrap_err().code, HostErrorCode::AttachedElsewhere);
        let by_the_laptop = taken.host.handle(
            &taken.laptop,
            Request::PtyWrite {
                terminal_id: "t1".to_string(),
                data: "echo typed by the laptop".to_string(),
            },
        );
        assert!(by_the_laptop.is_ok());
        taken.host.shut_down_all();
    }

    #[test]
    fn a_shell_that_runs_is_never_ended_to_start_another_under_its_id() {
        let (me, sink) = client(1);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        wait_until("the shell runs", || sink.output_of(1).contains("ready"));

        let refused = host.handle(&me, spawn_request("t1", 2, WAITING));

        assert!(matches!(refused, Ok(Response::ShellAlreadyRuns)));
        assert_eq!(sessions_of(&host, &me), [("t1".to_string(), true)]);
        // The first one still writes to its client.
        assert!(sink.ended_streams().is_empty());
        host.shut_down_all();
    }

    #[test]
    fn nobody_hears_of_a_session_that_was_taken_from_nobody() {
        let (me, sink) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, None);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        // Its window lets it go; the session runs on with nobody showing it.
        let_go(&host, &me);

        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        let_go(&host, &laptop);

        assert!(handed_back(&sink).is_empty());
        assert!(handed_back(&on_the_laptop).is_empty());
        host.shut_down_all();
    }

    #[test]
    fn another_window_of_the_same_client_takes_a_session_over_too() {
        let (me, sink) = client_of(1, Origin::ThisMachine, Some("office-pc"));
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();

        host.handle(&me, attach_request_of("t1", "window-2", 2))
            .unwrap();

        wait_until("the other window has the output", || {
            sink.output_of(2).contains("ready")
        });
        // The window that showed it must hear that it no longer does.
        assert_eq!(
            sink.0.lock().unwrap().taken_over,
            [(
                "t1".to_string(),
                WINDOW.to_string(),
                Some("office-pc".to_string())
            )]
        );
        host.shut_down_all();
    }

    #[test]
    fn closing_a_window_ends_its_sessions() {
        let (me, sink) = client(1);
        let host = host();
        host.handle(&me, spawn_request("t1", 1, WAITING)).unwrap();
        host.handle(&me, spawn_request("t2", 2, WAITING)).unwrap();
        let mut in_another_window = spawn_request("other", 3, WAITING);
        if let Request::PtySpawn { window, .. } = &mut in_another_window {
            *window = "window-2".to_string();
        }
        host.handle(&me, in_another_window).unwrap();

        host.handle(&me, window_closed(WINDOW)).unwrap();

        // The other window's session is left alone.
        assert_eq!(sessions_of(&host, &me), [("other".to_string(), true)]);
        wait_until("both streams ended", || {
            let mut ended = sink.ended_streams();
            ended.sort();
            ended == [1, 2]
        });
        host.shut_down_all();
    }

    #[test]
    fn two_clients_can_name_their_windows_alike() {
        let (first, _) = client(1);
        let (second, _) = client(2);
        let host = host();

        // The first client's window "window-1" is closed for good ...
        host.handle(&first, window_closed(WINDOW)).unwrap();
        // ... which is not the second client's window of that name.
        let spawned = host.handle(&second, spawn_request("t1", 1, WAITING));
        assert!(matches!(spawned, Ok(Response::Spawned { .. })));
        // The first client's own late spawn is still refused.
        let late = host.handle(&first, spawn_request("t2", 1, WAITING));
        assert_eq!(late.unwrap_err().code, HostErrorCode::WindowClosed);
        host.shut_down_all();
    }

    fn terminal(terminal_id: &str) -> Addressee {
        Addressee::Terminal {
            terminal_id: terminal_id.to_string(),
        }
    }

    fn prompt_session(session: &str) -> Addressee {
        Addressee::PromptSession {
            session: session.to_string(),
        }
    }

    /// What the host passes on unread.
    const QUESTION: &str = r#"{"anything":"at all"}"#;

    fn asked_of(sink: &RecordingSink) -> Vec<(RelayId, Addressee, String)> {
        sink.0.lock().unwrap().asked.clone()
    }

    fn replies_of(sink: &RecordingSink) -> Vec<(u64, Result<String, HostErrorCode>)> {
        sink.0.lock().unwrap().replies.clone()
    }

    #[test]
    fn what_a_program_reports_goes_to_whoever_shows_its_terminal_and_to_whoever_shows_it_next() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = client(2);
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        spawn_reporting(&host, &office, &at_the_office, "t1");
        assert!(told(&on_the_laptop).is_empty());

        // There is output to play back first.
        wait_until("the shell printed", || {
            at_the_office.output_of(1).contains("ready")
        });
        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        // Not news: it comes because the laptop attached.
        assert_eq!(told(&on_the_laptop), [no_news("t1:working")]);
        // Taking in the replayed output brings it no second time.
        host.handle(&laptop, replayed_request(5)).unwrap();
        assert_eq!(told(&on_the_laptop).len(), 1);

        press_a_key(&host, &laptop, "t1");
        wait_until("the program is done", || told(&on_the_laptop).len() == 2);
        assert_eq!(told(&on_the_laptop)[1], news("t1:done"));
        assert_eq!(told(&at_the_office).len(), 1);
        host.shut_down_all();
    }

    #[cfg(unix)]
    #[test]
    fn a_program_draws_again_once_the_client_has_taken_in_the_replay() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = client(2);
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        // Not full-screen: an agent that draws in place.
        let draws = "trap 'echo drawn' WINCH; echo ready; while :; do sleep 0.1; done";
        host.handle(&office, spawn_request("t1", 1, draws)).unwrap();
        wait_until("the program runs", || {
            at_the_office.output_of(1).contains("ready")
        });
        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert!(!on_the_laptop.output_of(5).contains("drawn"));

        host.handle(
            &laptop,
            Request::PtyReplayed {
                terminal_id: "t1".to_string(),
                stream: StreamId(5),
                size: Some(TerminalSize {
                    cols: 100,
                    rows: 30,
                }),
            },
        )
        .unwrap();

        wait_until("it drew again", || {
            on_the_laptop.output_of(5).contains("drawn")
        });
        // Asked once: not again for an ack, nor for a second word of the replay.
        let ack = Request::PtyAck {
            terminal_id: "t1".to_string(),
            stream: StreamId(5),
            seq: 1,
        };
        host.handle(&laptop, ack).unwrap();
        host.handle(&laptop, replayed_request(5)).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(300));
        assert_eq!(on_the_laptop.output_of(5).matches("drawn").count(), 1);
        host.shut_down_all();
    }

    #[cfg(unix)]
    #[test]
    fn a_session_goes_back_also_when_the_borrowers_connection_broke_in_its_output() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let host = host();
        let script = "echo ready; while :; do echo more; sleep 0.05; done";
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        wait_until("it shows", || on_the_laptop.output_of(5).contains("more"));

        on_the_laptop.0.lock().unwrap().deaf = true;
        std::thread::sleep(std::time::Duration::from_millis(300));
        host.client_gone(laptop.id);

        assert_eq!(handed_back(&at_the_office), t1_of_window_1());
        host.shut_down_all();
    }

    #[test]
    fn closing_a_pane_ends_no_shell_that_another_window_of_the_machine_shows() {
        let (office, _) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let host = host();
        offer(&host, &office, &["zsh"]);
        let id = started(&host, &laptop);
        host.handle(&laptop, attach_request_of(&id, "window-2", 5))
            .unwrap();

        host.handle(&laptop, pane_closed(&id, WINDOW)).unwrap();
        assert!(runs(&host, &id));

        host.handle(&laptop, pane_closed(&id, "window-2")).unwrap();
        assert!(!runs(&host, &id));
    }

    /// A program reports that it works and the shell prints `ready`; after a
    /// key it reports that it is done, and the shell prints `again`. The
    /// key is read as a line: `pause` drops what was typed before it began.
    #[cfg(windows)]
    const REPORTING: &str = "echo \x1b]7501;state=working:app=codex\x1b\\ & echo ready & set /p line= & echo \x1b]7501;state=done:app=codex\x1b\\ & echo again & pause >nul";
    #[cfg(unix)]
    const REPORTING: &str = r"printf '\033]7501;state=working:app=codex\033\\'; echo ready; read line; printf '\033]7501;state=done:app=codex\033\\'; echo again; read line";

    /// A status in short: its terminal, the states of its records, and
    /// whether the program is gone.
    fn brief(status: &ProgramStatus) -> String {
        let states: Vec<String> = status
            .records
            .iter()
            .map(|record| format!("{:?}", record.state).to_lowercase())
            .collect();
        let gone = if status.running { "" } else { " gone" };
        format!("{}:{}{gone}", status.terminal_id, states.join(","))
    }

    /// What `sink` was told the programs report, each with whether it was no
    /// news.
    fn told(sink: &RecordingSink) -> Vec<(String, bool)> {
        sink.0.lock().unwrap().statuses.clone()
    }

    fn news(status: &str) -> (String, bool) {
        (status.to_string(), false)
    }

    fn no_news(status: &str) -> (String, bool) {
        (status.to_string(), true)
    }

    fn shared_with(sink: &RecordingSink) -> Vec<bool> {
        sink.0.lock().unwrap().status_shared.clone()
    }

    fn press_a_key(host: &Host, client: &Client, terminal_id: &str) {
        let key = Request::PtyWrite {
            terminal_id: terminal_id.to_string(),
            data: "\r".to_string(),
        };
        host.handle(client, key).unwrap();
    }

    /// Spawns `terminal_id` for `client` with a program that reports, and
    /// waits until that client heard that it works.
    fn spawn_reporting(host: &Host, client: &Client, sink: &RecordingSink, terminal_id: &str) {
        let stream = told(sink).len() as u64 + 1;
        host.handle(client, spawn_request(terminal_id, stream, REPORTING))
            .unwrap();
        let works = news(&format!("{terminal_id}:working"));
        wait_until("the program reports", || told(sink).contains(&works));
    }

    #[test]
    fn who_follows_hears_what_the_programs_report_once_and_first_what_they_report_now() {
        let (office, at_the_office) = client(1);
        let (second, at_the_second) = client(2);
        let host = host();
        for client in [&office, &second] {
            host.client_came(client);
        }
        spawn_reporting(&host, &office, &at_the_office, "t1");
        assert!(told(&at_the_second).is_empty());

        for client in [&office, &second] {
            host.handle(client, Request::FollowStatus).unwrap();
        }
        press_a_key(&host, &office, "t1");
        wait_until("the program is done", || told(&at_the_second).len() == 2);

        assert_eq!(
            told(&at_the_second),
            [no_news("t1:working"), news("t1:done")]
        );
        // It shows the session and follows: it hears everything once.
        assert_eq!(told(&at_the_office), [news("t1:working"), news("t1:done")]);
        host.shut_down_all();
    }

    #[test]
    fn who_is_gone_hears_no_more() {
        let (office, at_the_office) = client(1);
        let (second, at_the_second) = client(2);
        let host = host();
        for client in [&office, &second] {
            host.client_came(client);
        }
        host.handle(&second, Request::FollowStatus).unwrap();
        spawn_reporting(&host, &office, &at_the_office, "t1");
        wait_until("who follows heard", || told(&at_the_second).len() == 1);

        host.client_gone(second.id);
        press_a_key(&host, &office, "t1");
        wait_until("the program is done", || told(&at_the_office).len() == 2);

        assert_eq!(told(&at_the_second), [news("t1:working")]);
        host.shut_down_all();
    }

    #[test]
    fn another_machine_follows_only_while_this_one_shares_what_its_programs_report() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        spawn_reporting(&host, &office, &at_the_office, "t1");
        let share = |on| host.handle(&office, Request::ShareStatus { on }).unwrap();

        host.handle(&laptop, Request::FollowStatus).unwrap();
        assert_eq!(shared_with(&on_the_laptop), [false]);
        assert!(told(&on_the_laptop).is_empty());
        // It does not share it itself.
        assert!(host
            .handle(&laptop, Request::ShareStatus { on: true })
            .is_err());

        share(true);
        share(true);
        assert_eq!(shared_with(&on_the_laptop), [false, true]);
        assert_eq!(told(&on_the_laptop), [no_news("t1:working")]);

        share(false);
        press_a_key(&host, &office, "t1");
        wait_until("the program is done", || told(&at_the_office).len() == 2);
        assert_eq!(shared_with(&on_the_laptop), [false, true, false]);
        assert_eq!(told(&on_the_laptop).len(), 1);

        // Shared again, it hears what is reported by now - and nothing once
        // the app that shared it is gone.
        share(true);
        assert_eq!(told(&on_the_laptop).last(), Some(&no_news("t1:done")));
        host.client_gone(office.id);
        assert_eq!(shared_with(&on_the_laptop).last(), Some(&false));
        host.shut_down_all();
    }

    #[test]
    fn what_programs_report_is_told_when_asked_also_of_what_the_asker_shows_but_not_to_a_machine_not_shared_with(
    ) {
        let (office, at_the_office) = client(1);
        let (laptop, _) = other_machine(2, Some("laptop"));
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        for id in ["t1", "t2"] {
            spawn_reporting(&host, &office, &at_the_office, id);
        }
        // The office shows t2, and t1 no more.
        let_go(&host, &office);
        let reported = |client: &Client| match host.handle(client, Request::Statuses) {
            Ok(Response::Statuses { statuses }) => {
                statuses.iter().map(brief).collect::<Vec<String>>()
            }
            other => panic!("{other:?}"),
        };

        // Also of t2: who asks may have begun to listen after it was told.
        let mut all = reported(&office);
        all.sort();
        assert_eq!(all, ["t1:working", "t2:working"]);
        assert!(reported(&laptop).is_empty());
        host.shut_down_all();
    }

    #[test]
    fn a_borrowed_session_brings_what_its_own_programs_report_and_no_others() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        for id in ["t1", "t2"] {
            spawn_reporting(&host, &office, &at_the_office, id);
        }

        host.handle(&laptop, attach_request("t1", 5)).unwrap();
        host.handle(&laptop, replayed_request(5)).unwrap();
        host.handle(&laptop, Request::FollowStatus).unwrap();
        assert_eq!(told(&on_the_laptop), [no_news("t1:working")]);

        press_a_key(&host, &laptop, "t1");
        wait_until("the program is done", || told(&on_the_laptop).len() == 2);
        assert_eq!(told(&on_the_laptop)[1], news("t1:done"));
        host.shut_down_all();
    }

    #[test]
    fn what_programs_report_waits_for_no_replay_that_never_reached_the_client() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = client(2);
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        spawn_reporting(&host, &office, &at_the_office, "t1");
        wait_until("the shell printed", || {
            at_the_office.output_of(1).contains("ready")
        });

        on_the_laptop.0.lock().unwrap().deaf = true;
        host.handle(&laptop, attach_request("t1", 5)).unwrap();

        assert_eq!(told(&on_the_laptop), [no_news("t1:working")]);
        host.shut_down_all();
    }

    #[test]
    fn what_is_reported_during_a_replay_is_news_at_once() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = client(2);
        let host = host();
        for client in [&office, &laptop] {
            host.client_came(client);
        }
        spawn_reporting(&host, &office, &at_the_office, "t1");
        wait_until("the shell printed", || {
            at_the_office.output_of(1).contains("ready")
        });
        host.handle(&laptop, attach_request("t1", 5)).unwrap();

        // The replay is not taken in yet, and the program reports anew.
        press_a_key(&host, &laptop, "t1");
        wait_until("the program is done", || {
            on_the_laptop.output_of(5).contains("again")
        });
        wait_until("the laptop heard of it", || told(&on_the_laptop).len() == 2);
        assert_eq!(
            told(&on_the_laptop),
            [no_news("t1:working"), news("t1:done")]
        );

        host.handle(&laptop, replayed_request(5)).unwrap();
        assert_eq!(told(&on_the_laptop).len(), 2);
        host.shut_down_all();
    }

    #[test]
    fn a_reset_of_the_terminal_takes_what_was_reported() {
        #[cfg(windows)]
        let script = "echo \x1b]7501;state=working\x1b\\ & echo ready & set /p line= & echo \x1bc & echo again & pause >nul";
        #[cfg(unix)]
        let script = r"printf '\033]7501;state=working\033\\'; echo ready; read line; printf '\033c'; echo again; read line";
        let (office, at_the_office) = client(1);
        let host = host();
        host.client_came(&office);
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        wait_until("the program reports", || told(&at_the_office).len() == 1);

        press_a_key(&host, &office, "t1");
        wait_until("the terminal is reset", || told(&at_the_office).len() == 2);

        assert_eq!(told(&at_the_office), [news("t1:working"), news("t1:")]);
        host.shut_down_all();
    }

    /// The host answers, also when nobody shows the session.
    #[cfg(unix)]
    #[test]
    fn a_program_that_asks_whether_it_is_understood_is_answered() {
        // A program in front of the shell asks, as an agent does: only such
        // a one is answered. It reads the ten bytes of the answer as they
        // are and prints them in hex.
        let script = r"set -m; (stty -icanon -echo; printf '\033]7501;?\033\\'; dd bs=1 count=10 2>/dev/null | od -An -tx1); echo end; read line";
        let (office, at_the_office) = client(1);
        let host = host();
        host.client_came(&office);
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        wait_until("the program has its answer", || {
            at_the_office.output_of(1).contains("end")
        });

        let hex: String = at_the_office
            .output_of(1)
            .split_whitespace()
            .collect::<Vec<_>>()
            .concat();
        // ESC ] 7501 ; ? ESC \
        assert!(hex.contains("1b5d373530313b3f1b5c"), "{hex}");
        host.shut_down_all();
    }

    /// The host answers, also when nobody shows the session.
    #[cfg(windows)]
    #[test]
    fn a_program_that_asks_whether_it_is_understood_is_answered() {
        // The shell reads a line, which is empty unless something was typed
        // before the key: the answer. The console's line editor does not
        // keep it as it came, so only that it came is told.
        let script =
            "echo \x1b]7501;?\x1b\\ & echo ready & set /p answer= & set answer & pause >nul";
        let (office, at_the_office) = client(1);
        let host = host();
        host.client_came(&office);
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        wait_until("the program asked", || {
            at_the_office.output_of(1).contains("ready")
        });

        press_a_key(&host, &office, "t1");

        wait_until("the program has its answer", || {
            at_the_office.output_of(1).contains("answer=")
        });
        host.shut_down_all();
    }

    #[cfg(unix)]
    #[test]
    fn a_program_in_the_place_of_the_shell_is_not_taken_for_gone() {
        // As `exec claude`: what runs and reports is the shell's own process.
        let script = r"printf '\033]7501;state=working\033\\'; echo ready; exec sleep 30";
        let (office, at_the_office) = client(1);
        let host = host();
        host.client_came(&office);
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        wait_until("the program reports", || told(&at_the_office).len() == 1);

        host.look_for_gone_programs();

        assert_eq!(told(&at_the_office), [news("t1:working")]);
        host.shut_down_all();
    }

    #[cfg(unix)]
    #[test]
    fn a_program_is_gone_once_its_shell_is_in_the_foreground_again() {
        // The shell has job control: the program is in the foreground for a
        // while, then the shell is.
        let script = r"set -m; echo ready; (printf '\033]7501;state=working\033\\\033]7501;state=done:id=x\033\\'; sleep 1); echo back; read line";
        let (office, at_the_office) = client(1);
        let (second, at_the_second) = client(2);
        let host = host();
        for client in [&office, &second] {
            host.client_came(client);
        }
        host.handle(&second, Request::FollowStatus).unwrap();
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        let reported = news("t1:working,done");
        wait_until("the program reports", || {
            told(&at_the_second).last() == Some(&reported)
        });
        host.look_for_gone_programs();
        assert_eq!(told(&at_the_second).last(), Some(&reported));

        wait_until("the shell is back", || {
            at_the_office.output_of(1).contains("back")
        });
        host.look_for_gone_programs();
        let heard = told(&at_the_second).len();
        host.look_for_gone_programs();

        // Once, to who shows it and who follows: what it was doing it does no
        // more, what it finished stays.
        for sink in [&at_the_office, &at_the_second] {
            assert_eq!(told(sink).last(), Some(&news("t1:done gone")));
        }
        assert_eq!(told(&at_the_second).len(), heard);
        host.shut_down_all();
    }

    /// Windows knows no foreground: the program is gone when nothing runs
    /// under the shell any more.
    #[cfg(windows)]
    #[test]
    fn a_program_is_gone_once_nothing_runs_under_its_shell() {
        let script = "echo \x1b]7501;state=working\x1b\\ & echo ready & ping -n 4 127.0.0.1 >nul & echo back & pause >nul";
        let (office, at_the_office) = client(1);
        let (second, at_the_second) = client(2);
        let host = host();
        for client in [&office, &second] {
            host.client_came(client);
        }
        host.handle(&second, Request::FollowStatus).unwrap();
        host.handle(&office, spawn_request("t1", 1, script))
            .unwrap();
        wait_until("the program reports", || told(&at_the_second).len() == 1);
        // Until the shell has started what runs under it.
        std::thread::sleep(Duration::from_millis(500));
        host.look_for_gone_programs();
        assert_eq!(told(&at_the_second), [news("t1:working")]);

        wait_until("the shell is back", || {
            at_the_office.output_of(1).contains("back")
        });
        host.look_for_gone_programs();
        host.look_for_gone_programs();

        // Once, to who shows it and who follows.
        for sink in [&at_the_office, &at_the_second] {
            assert_eq!(told(sink), [news("t1:working"), news("t1: gone")]);
        }
        host.shut_down_all();
    }

    #[test]
    fn a_question_about_a_terminal_goes_to_whoever_shows_it_and_the_answer_comes_back() {
        let (office, at_the_office) = client(1);
        let (cli, from_the_cli) = client(2);
        let host = host();
        host.client_came(&office);
        host.client_came(&cli);
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();

        host.ask(&cli, 42, terminal("t1"), QUESTION.to_string());
        let asked = asked_of(&at_the_office);
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0].1, terminal("t1"));
        assert_eq!(asked[0].2, QUESTION);
        assert!(replies_of(&from_the_cli).is_empty());

        let answer = r#"{"status":"dispatched"}"#.to_string();
        // Only the client the question went to answers it.
        host.handle(
            &cli,
            Request::Answer {
                relay: asked[0].0,
                answer: answer.clone(),
            },
        )
        .unwrap();
        assert!(replies_of(&from_the_cli).is_empty());
        host.handle(
            &office,
            Request::Answer {
                relay: asked[0].0,
                answer: answer.clone(),
            },
        )
        .unwrap();

        assert_eq!(replies_of(&from_the_cli), [(42, Ok(answer))]);
        host.shut_down_all();
    }

    #[test]
    fn a_question_for_a_terminals_owner_goes_to_who_started_it_not_to_who_shows_it() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, None);
        let (cli, _) = client(3);
        let host = host();
        for client in [&office, &laptop, &cli] {
            host.client_came(client);
        }
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        host.handle(&laptop, attach_request("t1", 2)).unwrap();

        host.ask(
            &cli,
            1,
            Addressee::TerminalOwner {
                terminal_id: "t1".to_string(),
            },
            QUESTION.to_string(),
        );

        assert_eq!(asked_of(&at_the_office).len(), 1);
        assert!(asked_of(&on_the_laptop).is_empty());
        host.shut_down_all();
    }

    #[test]
    fn a_question_for_this_machine_goes_to_its_cogno_and_to_no_other_client() {
        let (office, at_the_office) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let (mut other_cli, at_the_other_cli) = client(3);
        let (mut cli, from_the_cli) = client(4);
        other_cli.cogno = false;
        cli.cogno = false;
        let host = host();
        for client in [&laptop, &other_cli, &cli] {
            host.client_came(client);
        }

        host.ask(&cli, 1, Addressee::ThisMachine, QUESTION.to_string());
        assert_eq!(
            replies_of(&from_the_cli),
            [(1, Err(HostErrorCode::NoAddressee))]
        );

        host.client_came(&office);
        host.ask(&cli, 2, Addressee::ThisMachine, QUESTION.to_string());
        assert_eq!(asked_of(&at_the_office)[0].1, Addressee::ThisMachine);
        assert!(asked_of(&on_the_laptop).is_empty());
        assert!(asked_of(&at_the_other_cli).is_empty());
    }

    #[test]
    fn a_question_nobody_is_there_to_answer_fails_at_once() {
        let (office, _) = client(1);
        let (cli, from_the_cli) = client(2);
        let host = host();
        host.client_came(&office);
        host.client_came(&cli);
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        let_go(&host, &office);

        host.ask(&cli, 1, terminal("t1"), QUESTION.to_string());
        host.ask(&cli, 2, terminal("unknown"), QUESTION.to_string());
        host.ask(&cli, 3, prompt_session("s"), QUESTION.to_string());
        host.ask(&cli, 4, Addressee::Unknown, QUESTION.to_string());

        assert_eq!(
            replies_of(&from_the_cli),
            [
                (1, Err(HostErrorCode::NoAddressee)),
                (2, Err(HostErrorCode::NoAddressee)),
                (3, Err(HostErrorCode::NoAddressee)),
                (4, Err(HostErrorCode::InvalidRequest)),
            ]
        );
        host.shut_down_all();
    }

    #[test]
    fn a_question_whose_answerer_goes_away_fails_and_one_whose_asker_did_is_forgotten() {
        let (office, at_the_office) = client(1);
        let (cli, from_the_cli) = client(2);
        let (gone_cli, _) = client(3);
        let host = host();
        for client in [&office, &cli, &gone_cli] {
            host.client_came(client);
        }
        host.handle(&office, spawn_request("t1", 1, WAITING))
            .unwrap();
        host.ask(&gone_cli, 9, terminal("t1"), QUESTION.to_string());
        host.client_gone(gone_cli.id);
        host.ask(&cli, 7, terminal("t1"), QUESTION.to_string());

        host.client_gone(office.id);

        assert_eq!(asked_of(&at_the_office).len(), 2);
        assert_eq!(
            replies_of(&from_the_cli),
            [(7, Err(HostErrorCode::NoAnswer))]
        );
        host.shut_down_all();
    }

    #[test]
    fn a_prompt_goes_to_the_client_that_owns_its_session() {
        let (first, to_the_first) = client(1);
        let (second, to_the_second) = client(2);
        let (helper, from_the_helper) = client(3);
        let host = host();
        for client in [&first, &second, &helper] {
            host.client_came(client);
        }
        let own = |session: &str| Request::OwnPrompts {
            session: session.to_string(),
        };
        host.handle(&first, own("ssh-1")).unwrap();
        host.handle(&second, own("git-1")).unwrap();
        host.ask(&helper, 1, prompt_session("git-1"), QUESTION.to_string());

        assert!(asked_of(&to_the_first).is_empty());
        assert_eq!(asked_of(&to_the_second)[0].1, prompt_session("git-1"));
        host.handle(
            &second,
            Request::DisownPrompts {
                session: "git-1".to_string(),
            },
        )
        .unwrap();
        host.ask(&helper, 2, prompt_session("git-1"), QUESTION.to_string());
        assert_eq!(
            replies_of(&from_the_helper),
            [(2, Err(HostErrorCode::NoAddressee))]
        );
    }

    #[test]
    fn a_shell_learns_the_endpoint_of_the_host_that_runs_it() {
        #[cfg(windows)]
        const SAYS_HOST: &str = "echo host=[%COGNO_HOST%] & pause";
        #[cfg(unix)]
        const SAYS_HOST: &str = "echo host=[$COGNO_HOST]; read line";
        let (me, sink) = client(1);
        let host = host();
        let mut request = spawn_request("t1", 1, SAYS_HOST);
        if let Request::PtySpawn { options, .. } = &mut request {
            // Wide enough that the path is never wrapped.
            options.size.cols = 400;
        }

        host.handle(&me, request).unwrap();

        let endpoint = std::env::temp_dir()
            .join("cogno-host-test-home")
            .join("host.json");
        let expected = format!("host=[{}]", endpoint.to_string_lossy());
        wait_until("the shell printed its host", || {
            sink.output_of(1).contains(&expected)
        });
        host.shut_down_all();
    }

    /// What a run prints of the environment the host gave it.
    #[cfg(unix)]
    const ENVIRONMENT: &str = "pwd -P; echo \"session=$COGNO_RUN_SESSION token=$COGNO_RUN_TOKEN \
terminal=$COGNO_RUN_TERMINAL askpass=${GIT_ASKPASS:+set} ssh=$SSH_ASKPASS_REQUIRE gcm=$GCM_INTERACTIVE prompt=$GIT_TERMINAL_PROMPT \
locks=$GIT_OPTIONAL_LOCKS host=${COGNO_HOST:+set}\"";

    #[cfg(unix)]
    fn run_request(folder: &std::path::Path, script: &str) -> RunSpec {
        RunSpec {
            program: "/bin/sh".into(),
            args: vec!["-c".into(), script.into()],
            cwd: folder.to_string_lossy().to_string(),
            stdin: None,
            timeout_ms: Some(5_000),
            max_output_bytes: None,
            prompt_session: "run-1".into(),
            prompt_token: "secret".into(),
        }
    }

    #[cfg(unix)]
    fn ran_of(sink: &RecordingSink) -> Vec<(u64, String, i32)> {
        sink.0.lock().unwrap().ran.clone()
    }

    fn scratch_folder() -> PathBuf {
        let folder = std::env::temp_dir().join(format!("cogno-run-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        folder.canonicalize().unwrap()
    }

    #[cfg(unix)]
    #[test]
    fn a_run_of_this_machine_runs_in_its_folder_and_asks_under_its_own_prompt_session() {
        let (app, in_the_app) = client(1);
        let host = Arc::new(host());
        host.client_came(&app);
        host.handle(&app, spawn_request("t1", 1, WAITING)).unwrap();
        let folder = scratch_folder();

        host.run(&app, 7, "t1".into(), run_request(&folder, ENVIRONMENT));

        wait_until("the run ended", || !ran_of(&in_the_app).is_empty());
        let expected = format!(
            "{}\nsession=run-1 token=secret terminal= askpass=set ssh=force gcm= prompt=0 locks=0 host=set\n",
            folder.display()
        );
        assert_eq!(ran_of(&in_the_app), vec![(7, expected, 0)]);
        host.client_gone(app.id);
    }

    #[cfg(unix)]
    #[test]
    fn a_run_of_a_paired_machine_asks_no_window_and_names_its_sessions_terminal() {
        let (app, _in_the_app) = client(1);
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let host = Arc::new(host());
        host.client_came(&app);
        host.client_came(&laptop);
        host.handle(&app, spawn_request("t1", 1, WAITING)).unwrap();
        let folder = scratch_folder();

        host.run(&laptop, 7, "t1".into(), run_request(&folder, ENVIRONMENT));

        wait_until("the run ended", || !ran_of(&on_the_laptop).is_empty());
        let expected = format!(
            "{}\nsession= token= terminal=t1 askpass= ssh=never gcm=never prompt=0 locks=0 host=set\n",
            folder.display()
        );
        assert_eq!(ran_of(&on_the_laptop), vec![(7, expected, 0)]);
        host.client_gone(app.id);
    }

    #[cfg(unix)]
    #[test]
    fn nothing_runs_and_nothing_is_read_for_a_session_that_does_not_run_here() {
        let (laptop, on_the_laptop) = other_machine(2, Some("laptop"));
        let host = Arc::new(host());
        host.client_came(&laptop);
        let folder = scratch_folder();
        let path = folder.to_string_lossy().to_string();
        let code = |reply: Reply| reply.map(|_| ()).map_err(|error| error.code);

        host.run(&laptop, 7, "none".into(), run_request(&folder, "echo ran"));
        let read = host.handle(
            &laptop,
            Request::ReadTextFile {
                terminal_id: "none".into(),
                path: path.clone(),
                max_bytes: None,
            },
        );
        let listed = host.handle(
            &laptop,
            Request::ListDir {
                terminal_id: "none".into(),
                path: path.clone(),
                query: String::new(),
                kind: None,
            },
        );
        let watched = host.handle(
            &laptop,
            Request::WatchPath {
                terminal_id: "none".into(),
                path,
                watch: crate::protocol::WatchId(1),
            },
        );

        assert_eq!(
            replies_of(&on_the_laptop),
            vec![(7, Err(HostErrorCode::SessionNotFound))]
        );
        assert!(ran_of(&on_the_laptop).is_empty());
        for refused in [read, listed, watched] {
            assert_eq!(code(refused), Err(HostErrorCode::SessionNotFound));
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_silent_run_lives_on_while_a_question_of_its_prompt_session_waits() {
        let (app, in_the_app) = client(1);
        let (helper, _) = client(3);
        let host = Arc::new(host());
        host.client_came(&app);
        host.client_came(&helper);
        host.handle(&app, spawn_request("t1", 1, WAITING)).unwrap();
        host.handle(
            &app,
            Request::OwnPrompts {
                session: "run-1".into(),
            },
        )
        .unwrap();
        // The run's helper asks, and nobody answers yet.
        host.ask(&helper, 1, prompt_session("run-1"), QUESTION.to_string());
        let mut run = run_request(&scratch_folder(), "sleep 0.5; echo done");
        run.timeout_ms = Some(100);

        host.run(&app, 7, "t1".into(), run);

        wait_until("the run ended", || !ran_of(&in_the_app).is_empty());
        assert_eq!(ran_of(&in_the_app), vec![(7, "done\n".to_string(), 0)]);
        host.client_gone(app.id);
    }

    #[test]
    fn what_changes_under_a_watched_path_is_told_until_the_client_watches_no_more() {
        use crate::protocol::WatchId;
        let (app, in_the_app) = client(1);
        let host = host();
        host.client_came(&app);
        host.handle(&app, spawn_request("t1", 1, WAITING)).unwrap();
        let folder = scratch_folder();
        let changed = || in_the_app.0.lock().unwrap().changed.clone();
        let watch = Request::WatchPath {
            terminal_id: "t1".into(),
            path: folder.to_string_lossy().to_string(),
            watch: WatchId(4),
        };

        host.handle(&app, watch).unwrap();
        // A watch takes a moment to see anything on some systems.
        wait_until("a change was told", || {
            std::fs::write(folder.join("file"), "changed").unwrap();
            std::thread::sleep(Duration::from_millis(100));
            !changed().is_empty()
        });
        assert!(changed().iter().all(|watch| *watch == WatchId(4)));

        host.handle(&app, Request::UnwatchPath { watch: WatchId(4) })
            .unwrap();
        // What was under way when the watch ended may still be told.
        std::thread::sleep(Duration::from_millis(600));
        let told = changed().len();
        std::fs::write(folder.join("file"), "changed again").unwrap();
        std::thread::sleep(Duration::from_millis(800));

        assert_eq!(changed().len(), told);
        host.client_gone(app.id);
    }
}
