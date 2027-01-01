//! The hosts this app talks to (`cogno-host`): this machine's, which the app
//! runs itself and which holds its shells, and those of the paired machines
//! it is connected to. The commands turn what the webview asks into
//! requests; what a host reports goes back to the webview from here.

mod connections;
mod path_watches;
mod questions;
mod routes;
mod webview;

use std::sync::Arc;
use std::time::Duration;

use cogno_host::local_host::LocalHost;
use cogno_host::protocol::{
    HostErrorCode, Request, Response, RunResult, RunSpec, SessionInfo, SessionPlacement,
    SpawnOptions, StreamId, TerminalId, TerminalSize, WatchId, WindowLabel,
};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{AppHandle, Emitter, Manager};

use crate::command_error::{AppErrorCode, CommandError, CommandResult, ErrorCode};
use crate::host_connection::{Ending, HostConnection, OnLost};
use crate::program_status::ProgramStatusMessage;
use connections::Connections;
pub use connections::RemoteState;
use routes::{Route, TerminalRoutes};
pub use webview::SessionState;
use webview::{TerminalExit, WebviewEvents};

/// What a start did.
#[derive(Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spawned {
    pub shell_process_id: Option<u32>,
}

/// How long a host is given to say what its programs report: the ones that
/// answer are shown without waiting for one that does not.
const STATUSES_PATIENCE: Duration = Duration::from_secs(2);

/// Runs `work` on a blocking worker, never on the thread that drives the UI.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> CommandResult<T> + Send + 'static,
) -> CommandResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(CommandError::internal)?
}

struct Hosts {
    /// This machine's host, or why it could not be opened.
    local_host: Result<Arc<LocalHost>, String>,
    connections: Connections,
    routes: Arc<TerminalRoutes>,
    events: Arc<WebviewEvents>,
}

impl Hosts {
    /// What runs when a connection to `host` ends.
    fn on_lost(self: &Arc<Self>, host: Option<String>) -> OnLost {
        let hosts = Arc::downgrade(self);
        Box::new(move |connection, ending| {
            if let Some(hosts) = hosts.upgrade() {
                hosts.lost(host.as_deref(), connection, ending);
            }
        })
    }

    /// The connection to this machine's host.
    fn local(self: &Arc<Self>) -> CommandResult<Arc<HostConnection>> {
        self.connections.local(|| {
            let not_started =
                |reason: String| CommandError::new(AppErrorCode::HostNotStarted, reason);
            self.local_host.clone().map_err(not_started)?;
            let endpoint = crate::host_endpoint::own_host_endpoint().map_err(not_started)?;
            let stream = cogno_host::local_host::connect(&endpoint)
                .map_err(|error| not_started(error.to_string()))?;
            let connection =
                HostConnection::to_this_machine(stream, self.events.of(None), self.on_lost(None))?;
            connection.post(Request::FollowStatus)?;
            Ok(connection)
        })
    }

    /// The prompts of git and ssh that a run of `session` asks go to this
    /// app while the returned guard lives: its host passes them on. Waits
    /// until the host took it on, so the first prompt finds it. Blocks.
    fn own_prompts(self: &Arc<Self>, session: &str) -> CommandResult<OwnedPrompts> {
        let local = self.local()?;
        local.request(Request::OwnPrompts {
            session: session.to_string(),
        })?;
        Ok(OwnedPrompts {
            connection: local,
            session: session.to_string(),
        })
    }

    /// The connection to `host`, this machine's when `None`.
    fn connection(self: &Arc<Self>, host: Option<&str>) -> CommandResult<Arc<HostConnection>> {
        match host {
            None => self.local(),
            Some(id) => self.connections.remote(id),
        }
    }

    /// The route of a terminal of `window`, and the connection it came
    /// through - never another one, and never one set up for the asking: what
    /// is typed into a terminal whose connection is gone goes nowhere.
    fn route(
        &self,
        terminal_id: &str,
        window: &str,
    ) -> CommandResult<(Route, Arc<HostConnection>)> {
        let route = self.routes.of_window(terminal_id, window)?;
        let connection = self
            .connections
            .current(route.host.as_deref(), route.connection)?;
        Ok((route, connection))
    }

    /// Nothing is heard under `watch` any more, and its host is told so if
    /// the connection it was asked over still stands.
    fn end_path_watch(&self, watch: WatchId) -> CommandResult<()> {
        let Some((host, connection)) = self.events.path_watches.close(watch) else {
            return Ok(());
        };
        self.connections
            .current(host.as_deref(), connection)?
            .post(Request::UnwatchPath { watch })
    }

    /// Like `route`, else what `window` reads the terminal along under: only
    /// for acknowledging its output.
    fn route_or_watch(
        &self,
        terminal_id: &str,
        window: &str,
    ) -> CommandResult<(Route, Arc<HostConnection>)> {
        let route = match self.routes.of_window(terminal_id, window) {
            Ok(route) => route,
            Err(error) => self
                .routes
                .watch_of_window(terminal_id, window)
                .ok_or(error)?,
        };
        let connection = self
            .connections
            .current(route.host.as_deref(), route.connection)?;
        Ok((route, connection))
    }

    /// The connection `connection` to a host ended (`None` is this
    /// machine's): the terminals that came through it end with it, those
    /// read along through it as well. A newer connection to the same host -
    /// it was hung up and set up again - and its terminals stay.
    fn lost(&self, host: Option<&str>, connection: u64, ending: Ending) {
        let was_current = self.connections.ended(host, connection);
        let exit = match ending {
            Ending::HungUp => TerminalExit::HungUp,
            Ending::Lost => TerminalExit::ConnectionLost,
        };
        for (terminal_id, route) in self.routes.drain_connection(connection) {
            self.events.streams.close(route.stream);
            self.events.exit(&route.window, &terminal_id, exit);
        }
        for (terminal_id, watch) in self
            .routes
            .drain_watches(|watch| watch.connection == connection)
        {
            self.events.streams.close(watch.stream);
            self.events.exit(&watch.window, &terminal_id, exit);
        }
        self.events.path_watches.drain_connection(connection);
        if host.is_none() && was_current && ending == Ending::Lost {
            log::error!(target: "host", "the connection to this machine's host was lost");
        }
    }

    /// What the programs report on every machine, as far as it is for
    /// `window`; every host asked at once, as for the processes.
    fn program_statuses(&self, window: &str) -> Vec<ProgramStatusMessage> {
        let connections = self.connections.all_by_host();
        let answers: Vec<_> = std::thread::scope(|scope| {
            let asked: Vec<_> = connections
                .iter()
                .map(|(host, connection)| {
                    scope.spawn(move || {
                        (
                            host,
                            connection.request_within(Request::Statuses, STATUSES_PATIENCE),
                        )
                    })
                })
                .collect();
            asked
                .into_iter()
                .filter_map(|answer| answer.join().ok())
                .collect()
        });
        answers
            .into_iter()
            .filter_map(|(host, answer)| match answer {
                Some(Ok(Response::Statuses { statuses })) => Some((host, statuses)),
                _ => None,
            })
            .flat_map(|(host, statuses)| {
                statuses
                    .into_iter()
                    .map(move |status| ProgramStatusMessage::of(status, true, host.clone()))
            })
            .filter(|message| {
                let host = message.host.as_deref();
                match webview::status_window(&self.routes, host, &message.terminal_id) {
                    webview::StatusWindow::One(of) => of == window,
                    webview::StatusWindow::All => true,
                    webview::StatusWindow::None => false,
                }
            })
            .collect()
    }

    /// Opens the output stream of the terminal `terminal_id` of `window` on
    /// `host` (this machine when `None`) and asks the host for it: `ask`
    /// makes the request for the stream, `accept` reads the answer. The
    /// route stands from before the request - output may come first - and
    /// stays only when the answer is taken.
    async fn open_terminal<T: Send + 'static>(
        self: &Arc<Self>,
        host: Option<String>,
        terminal_id: TerminalId,
        window: WindowLabel,
        on_data: Channel<InvokeResponseBody>,
        ask: impl FnOnce(StreamId) -> Request + Send + 'static,
        accept: impl FnOnce(&TerminalId, Response) -> CommandResult<T> + Send + 'static,
    ) -> CommandResult<T> {
        let stream = self.events.streams.open(host.clone(), on_data);
        let opened = blocking({
            let hosts = self.clone();
            move || {
                let connection = hosts.connection(host.as_deref())?;
                let route = hosts.routes.register(
                    &terminal_id,
                    Route {
                        host,
                        connection: connection.id(),
                        window,
                        stream,
                    },
                )?;
                let opened = accept(&terminal_id, connection.request(ask(stream))?)?;
                route.commit();
                Ok(opened)
            }
        })
        .await;
        if opened.is_err() {
            // No output will end the stream of a terminal that did not open.
            self.events.streams.close(stream);
        }
        opened
    }
}

pub struct HostState(Arc<Hosts>);

impl HostState {
    /// Opens this machine's host. Call after `shell_bootstrap_logs::manage`:
    /// the host takes that folder for its shells' start-up logs.
    pub fn new(app: AppHandle) -> Self {
        let bootstrap_log_dir = app
            .state::<crate::shell_bootstrap_logs::ShellBootstrapLogDir>()
            .0
            .clone();
        let local_host = open_local_host(bootstrap_log_dir);
        if let Err(reason) = &local_host {
            log::error!(target: "host", "this machine's host could not be opened: {reason}");
        }
        let routes = Arc::new(TerminalRoutes::default());
        let events = Arc::new(WebviewEvents::new(app.clone(), routes.clone()));
        let connections = Connections::telling(move || {
            let _ = app.emit(webview::HOST_CONNECTIONS_CHANGED_EVENT, ());
        });
        Self(Arc::new(Hosts {
            local_host,
            connections,
            routes,
            events,
        }))
    }

    /// How far the connection to each machine is, by its id: the same for
    /// every window.
    pub fn remote_states(&self) -> std::collections::HashMap<String, RemoteState> {
        self.0.connections.states()
    }

    /// Connects to the paired machine `id` (ARCHITECTURE.md 2.7.3), unless
    /// the connection already stands.
    pub fn connect(
        &self,
        id: &str,
        pairing: &cogno_pairing::Pairing,
    ) -> CommandResult<Arc<HostConnection>> {
        let hosts = &self.0;
        hosts.connections.connect_remote(
            id,
            || {
                let dialing = crate::dial::Dialing::start(pairing.paired_at(id)?);
                let ender = dialing.ender();
                Ok((dialing, ender))
            },
            |dialing| {
                let host = Some(id.to_string());
                let on_way = {
                    let (hosts, id) = (hosts.clone(), id.to_string());
                    move |way| hosts.connections.way(&id, way)
                };
                let connection = dialing.introduce(
                    hosts.events.of(host.clone()),
                    hosts.on_lost(host),
                    on_way,
                )?;
                connection.post(Request::FollowStatus)?;
                Ok(connection)
            },
        )
    }

    /// Starts a shell on this machine for `window`.
    pub async fn spawn(
        &self,
        options: SpawnOptions,
        window: WindowLabel,
        on_data: Channel<InvokeResponseBody>,
    ) -> CommandResult<Spawned> {
        let terminal_id = options.terminal_id.clone();
        self.0
            .open_terminal(
                None,
                terminal_id,
                window.clone(),
                on_data,
                move |stream| Request::PtySpawn {
                    options,
                    window,
                    stream,
                },
                |terminal_id, reply| match reply {
                    Response::Spawned { shell_process_id } => Ok(Spawned { shell_process_id }),
                    Response::ShellAlreadyRuns => Err(CommandError::new(
                        AppErrorCode::ShellAlreadyRuns,
                        format!("A shell already runs under {terminal_id}"),
                    )),
                    _ => Err(CommandError::unexpected_reply()),
                },
            )
            .await
    }

    /// Attaches `window` to the shell `terminal_id` that runs on `host` (this
    /// machine when `None`).
    pub async fn attach(
        &self,
        host: Option<String>,
        terminal_id: TerminalId,
        window: WindowLabel,
        on_data: Channel<InvokeResponseBody>,
    ) -> CommandResult<SessionInfo> {
        let asked_for = terminal_id.clone();
        self.0
            .open_terminal(
                host,
                terminal_id,
                window.clone(),
                on_data,
                move |stream| Request::PtyAttach {
                    terminal_id: asked_for,
                    window,
                    stream,
                },
                |_, reply| match reply {
                    Response::Attached { session } => Ok(*session),
                    _ => Err(CommandError::unexpected_reply()),
                },
            )
            .await
    }

    /// Lets `window` read along the shell `terminal_id` that another Cogno
    /// shows on `host` (this machine when `None`). Nothing is typed or sized
    /// through it.
    pub async fn watch(
        &self,
        host: Option<String>,
        terminal_id: TerminalId,
        window: WindowLabel,
        on_data: Channel<InvokeResponseBody>,
    ) -> CommandResult<SessionInfo> {
        let hosts = self.0.clone();
        let stream = hosts.events.streams.open(host.clone(), on_data);
        let watched = blocking({
            let hosts = hosts.clone();
            move || {
                let connection = hosts.connection(host.as_deref())?;
                // Before the request: the replay can overtake the reply.
                let route = Route {
                    host,
                    connection: connection.id(),
                    window: window.clone(),
                    stream,
                };
                if let Some(before) = hosts.routes.watch(&terminal_id, route) {
                    hosts.events.streams.close(before.stream);
                }
                match connection.request(Request::PtyWatch {
                    terminal_id,
                    window,
                    stream,
                })? {
                    Response::Attached { session } => Ok(*session),
                    _ => Err(CommandError::unexpected_reply()),
                }
            }
        })
        .await;
        if watched.is_err() {
            hosts.routes.end_watch(stream);
            hosts.events.streams.close(stream);
        }
        watched
    }

    /// Asks `host` (this machine when `None`) about itself, not about one
    /// terminal.
    pub async fn request_on(
        &self,
        host: Option<String>,
        request: Request,
    ) -> CommandResult<Response> {
        let hosts = self.0.clone();
        blocking(move || hosts.connection(host.as_deref())?.request(request)).await
    }

    /// Ends the shell `terminal_id` on `host` (this machine when `None`),
    /// whether this app shows it or not. A window of this app that shows it learns that it
    /// ended - the host tells only other clients - once it did.
    pub async fn kill_session(
        &self,
        host: Option<String>,
        terminal_id: TerminalId,
    ) -> CommandResult<()> {
        let killed = self
            .request_on(
                host.clone(),
                Request::PtyKill {
                    terminal_id: terminal_id.clone(),
                },
            )
            .await;
        let ended = match &killed {
            Ok(_) => true,
            Err(error) => error.code == ErrorCode::Host(HostErrorCode::SessionNotFound),
        };
        if ended {
            // Only its own: a host ends no terminal of another by its id.
            let routed = self.0.routes.remove_of_host(&terminal_id, host.as_deref());
            if let Some(route) = routed {
                self.0.events.streams.close(route.stream);
                self.0.events.exit(
                    &route.window,
                    &terminal_id,
                    TerminalExit::KilledByAnotherClient,
                );
            }
        }
        killed.map(|_| ())
    }

    /// Hangs up on the paired machine `id`, or gives up connecting to it. Its shells
    /// that this app shows end here, as hung up on; they run on there.
    pub async fn disconnect(&self, id: String) {
        let hosts = self.0.clone();
        // Hanging up may wait: not on the thread of the UI.
        let _ = blocking(move || {
            hosts.connections.disconnect(&id);
            Ok(())
        })
        .await;
    }

    /// For requests about one terminal that need no answer (what is typed,
    /// resized, acknowledged): queued, so the calling thread is never held up.
    pub fn post(&self, window: &str, request: Request) -> CommandResult<()> {
        let terminal_id = terminal_of(&request)?;
        let (_, connection) = self.0.route(terminal_id, window)?;
        connection.post(request)
    }

    /// The webview took in every chunk of the terminal's output up to and
    /// including `chunk`: the host hears of it once that completes a piece
    /// it sent.
    pub fn acknowledge(
        &self,
        window: &str,
        terminal_id: TerminalId,
        channel: u32,
        chunk: u32,
    ) -> CommandResult<()> {
        let (route, connection) = self.0.route_or_watch(&terminal_id, window)?;
        match self
            .0
            .events
            .streams
            .acknowledged(route.stream, channel, chunk)
        {
            Some(seq) => connection.post(Request::PtyAck {
                terminal_id,
                stream: route.stream,
                seq,
            }),
            None => Ok(()),
        }
    }

    /// `window` has taken in what was played back of the terminal under its
    /// stream now, with its pane at `size`.
    pub fn replayed(
        &self,
        window: &str,
        terminal_id: TerminalId,
        size: Option<TerminalSize>,
    ) -> CommandResult<()> {
        let (route, connection) = self.0.route(&terminal_id, window)?;
        connection.post(Request::PtyReplayed {
            terminal_id,
            stream: route.stream,
            size,
        })
    }

    /// Asks about a terminal of `window` and waits for the answer on a
    /// blocking worker.
    pub async fn request(&self, window: WindowLabel, request: Request) -> CommandResult<Response> {
        let hosts = self.0.clone();
        blocking(move || {
            let terminal_id = terminal_of(&request)?.to_string();
            let (_, connection) = hosts.route(&terminal_id, &window)?;
            connection.request(request)
        })
        .await
    }

    /// `window` reads `terminal_id` on `host` (this machine when `None`)
    /// along no more: its stream closes, if it is still open, and the host is
    /// told in any case, so whoever shows the shell sees that it does not. A
    /// window that fell behind has no stream, and still counts as reading
    /// along there.
    pub async fn unwatch(
        &self,
        host: Option<String>,
        window: WindowLabel,
        terminal_id: TerminalId,
    ) -> CommandResult<()> {
        let hosts = self.0.clone();
        blocking(move || {
            if let Some(watch) = hosts.routes.watch_of_window(&terminal_id, &window) {
                hosts.routes.end_watch(watch.stream);
                hosts.events.streams.close(watch.stream);
            }
            hosts
                .connection(host.as_deref())?
                .post(Request::PtyUnwatch {
                    terminal_id,
                    window,
                })
        })
        .await
    }

    /// `window` follows `terminal_id` on `host` (this machine when `None`):
    /// it hears from now on how the terminal stands, and gets that now. Not
    /// through the terminal's route: a pane that waits for a shell another
    /// Cogno shows has none.
    pub async fn follow(
        &self,
        host: Option<String>,
        window: WindowLabel,
        terminal_id: TerminalId,
    ) -> CommandResult<SessionState> {
        let hosts = self.0.clone();
        blocking(move || {
            match hosts
                .connection(host.as_deref())?
                .request(Request::PtyFollow {
                    terminal_id,
                    window,
                })? {
                Response::Following { view } => Ok(SessionState::from(*view)),
                _ => Err(CommandError::unexpected_reply()),
            }
        })
        .await
    }

    /// The pane of `window` for a shell on `host` (this machine when `None`)
    /// is gone for good: what becomes of the shell, that host decides. Not
    /// through the terminal's route: a window whose shell another machine
    /// shows has none.
    pub async fn pane_closed(
        &self,
        host: Option<String>,
        window: WindowLabel,
        terminal_id: TerminalId,
    ) -> CommandResult<()> {
        let hosts = self.0.clone();
        // Off the thread of the UI: the connection may have to be set up.
        blocking(move || {
            if let Some(watch) = hosts.routes.pane_closed(&terminal_id, &window) {
                hosts.events.streams.close(watch.stream);
            }
            hosts
                .connection(host.as_deref())?
                .post(Request::PaneClosed {
                    terminal_id,
                    window,
                })
        })
        .await
    }

    /// Says where a shell on `host` (this machine when `None`) sits that
    /// belongs to `window`, or there to this machine. Not through the terminal's route: it belongs to the window also while
    /// another machine shows it.
    pub async fn place(
        &self,
        host: Option<String>,
        window: WindowLabel,
        terminal_id: TerminalId,
        placement: SessionPlacement,
    ) -> CommandResult<()> {
        self.request_on(
            host,
            Request::PtyPlace {
                terminal_id,
                window,
                placement,
            },
        )
        .await
        .map(|_| ())
    }

    /// What the programs report on every machine: for `window`, which has
    /// just begun. What is of a terminal of this machine only where its pane
    /// is that window's.
    pub async fn program_statuses(
        &self,
        window: WindowLabel,
    ) -> CommandResult<Vec<ProgramStatusMessage>> {
        let hosts = self.0.clone();
        blocking(move || Ok(hosts.program_statuses(&window))).await
    }

    /// The machine `id` says whether it shares what its programs report.
    fn status_shared(&self, id: &str, shared: bool) {
        self.0.connections.status_shared(id, shared);
    }

    /// The machine `id` says what profiles it offers, the default one first.
    fn profiles_offered(&self, id: &str, profiles: Vec<String>) {
        self.0.connections.profiles_offered(id, profiles);
    }

    /// Whether `window` is the one that shows the terminal.
    pub fn shows(&self, window: &str, terminal_id: &str) -> bool {
        self.0.routes.is_of_window(terminal_id, window)
    }

    /// The window that spawned or attached the terminal: where its messages go.
    pub fn window_of(&self, terminal_id: &str) -> Option<WindowLabel> {
        self.0.routes.window_of(terminal_id)
    }

    /// The window is gone: its shells end, and those it borrowed from other
    /// machines are let go. Returns at once.
    pub fn window_closed(&self, window: &str) {
        for route in self.0.routes.drain_window(window) {
            self.0.events.streams.close(route.stream);
        }
        for (_, watch) in self.0.routes.drain_watches(|watch| watch.window == window) {
            self.0.events.streams.close(watch.stream);
        }
        for watch in self.0.events.path_watches.of_window(window) {
            // A connection that is gone took its watches with it.
            let _ = self.0.end_path_watch(watch);
        }
        for connection in self.0.connections.all() {
            // Every host is told, also one without a terminal of this
            // window: a start may still be on its way there.
            let _ = connection.post(Request::WindowClosed {
                window: window.to_string(),
            });
        }
    }

    /// Asks the host of a terminal of `window` to run a process
    /// (`Request::Run`) and waits for its end on a blocking worker. What the
    /// process asks under the run's prompt session comes to this app
    /// meanwhile - of every run: git asks for a sign-in also where nobody
    /// answers a prompt. A run on another machine asks nothing of this one.
    pub async fn run(
        &self,
        window: WindowLabel,
        terminal_id: TerminalId,
        run: RunSpec,
    ) -> CommandResult<RunResult> {
        let hosts = self.0.clone();
        blocking(move || {
            let _owned = hosts.own_prompts(&run.prompt_session)?;
            let (_, connection) = hosts.route(&terminal_id, &window)?;
            let run = Box::new(run);
            match connection.request(Request::Run { terminal_id, run })? {
                Response::Ran(result) => Ok(result),
                _ => Err(CommandError::unexpected_reply()),
            }
        })
        .await
    }

    /// `on_change` hears whenever something under `path` changed on the
    /// host of a terminal of `window`, until `unwatch_path` or until the
    /// connection to that host ends.
    pub async fn watch_path(
        &self,
        window: WindowLabel,
        terminal_id: TerminalId,
        path: String,
        on_change: tauri::ipc::Channel<()>,
    ) -> CommandResult<WatchId> {
        let hosts = self.0.clone();
        blocking(move || {
            let (route, connection) = hosts.route(&terminal_id, &window)?;
            let watches = &hosts.events.path_watches;
            // Registered before the host is asked: a change may come first.
            let watch = watches.open(window, route.host, connection.id(), on_change);
            let watched = connection.request(Request::WatchPath {
                terminal_id,
                path,
                watch,
            });
            if watched.is_err() {
                watches.close(watch);
            } else if !watches.is_open(watch) {
                // The window closed while the host set the watch up.
                let _ = connection.post(Request::UnwatchPath { watch });
            }
            watched.map(|_| watch)
        })
        .await
    }

    /// Nothing is heard under `watch` any more, and its host is told so if
    /// the connection it was asked over still stands.
    pub async fn unwatch_path(&self, watch: WatchId) {
        let hosts = self.0.clone();
        let _ = blocking(move || hosts.end_path_watch(watch)).await;
    }

    /// This machine's host, which serves the paired machines too.
    pub fn local_host(&self) -> Option<Arc<LocalHost>> {
        self.0.local_host.clone().ok()
    }

    /// What the app does on its way out: hangs up on every host, so the
    /// other machines get back what was borrowed from them, and ends the
    /// shells of this one.
    pub fn close(&self) {
        self.0.connections.clear();
        if let Ok(local_host) = &self.0.local_host {
            local_host.close();
        }
    }
}

/// Opens this machine's host and puts down the starter coding agents reach Cogno by.
fn open_local_host(
    bootstrap_log_dir: Option<std::path::PathBuf>,
) -> Result<Arc<LocalHost>, String> {
    let endpoint = crate::host_endpoint::own_host_endpoint()?;
    let home = endpoint.parent();
    // Every run finds the sign-ins made in Cogno, as every shell does.
    let count = std::env::var("GIT_CONFIG_COUNT").ok();
    let run_environment = home
        .map(|home| crate::sign_ins::git_config::environment_for(home, count.as_deref()))
        .unwrap_or_default();
    let host = LocalHost::open(&endpoint, bootstrap_log_dir, run_environment)
        .map_err(|error| error.to_string())?;
    if let Some(home) = home {
        cogno_host::starter::put_down(home);
    }
    Ok(Arc::new(host))
}

/// The terminal a request is about. Every request this app sends through a
/// terminal's route names one.
fn terminal_of(request: &Request) -> CommandResult<&str> {
    request.terminal_id().ok_or_else(|| {
        CommandError::internal("A request about no terminal took a terminal's route")
    })
}

/// The prompts of a run's session that come to this app (`own_prompts`).
/// Dropped - also when the run panics - they are nobody's any more: said on
/// the connection that took them on, never on a new one set up for it.
struct OwnedPrompts {
    connection: Arc<HostConnection>,
    session: String,
}

impl Drop for OwnedPrompts {
    fn drop(&mut self) {
        let _ = self.connection.post(Request::DisownPrompts {
            session: std::mem::take(&mut self.session),
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_request_about_no_terminal_has_no_route() {
        assert!(terminal_of(&Request::ListShells).is_err());
        assert_eq!(
            terminal_of(&Request::PtyKill {
                terminal_id: "t1".to_string()
            })
            .unwrap(),
            "t1"
        );
    }
}
