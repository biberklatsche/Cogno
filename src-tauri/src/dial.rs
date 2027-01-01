//! Connecting to a paired machine (`cogno/host/1`, ARCHITECTURE.md 2.7.3):
//! the other machine's app accepts, checks that this one is paired, opens
//! the stream and hands it to its host, which speaks first. Here the
//! stream becomes a `HostConnection`.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use cogno_host::sync::lock;
use cogno_pairing::{refusal, PairedAt, HOST_ALPN};
use iroh::endpoint::{ApplicationClose, Connection, ConnectionError, RecvStream, SendStream};
use n0_future::StreamExt;
use tokio::task::JoinHandle;
use tokio_util::io::SyncIoBridge;

use crate::command_error::{AppErrorCode, CommandError, CommandResult};
use crate::host_connection::{HangUp, HostConnection, HostEvents, OnLost};

/// How long reaching a paired machine may take.
const DIAL_PATIENCE: Duration = Duration::from_secs(20);

type Streams = (SendStream, RecvStream);

/// The way what is said to a connected machine takes now. A connection
/// usually begins through the relay and goes on directly once the two
/// machines found a way to each other; in some networks it never does.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Way {
    /// From machine to machine.
    Direct,
    /// Through the relay, which passes it on without reading it.
    Relay,
}

/// Tells `on_way` the way `connection` takes, now and whenever it takes
/// another one, until the connection ends.
fn watch_way(
    runtime: &tokio::runtime::Handle,
    connection: Connection,
    on_way: impl Fn(Way) + Send + 'static,
) {
    runtime.spawn(async move {
        let mut said = None;
        let mut ways = connection.paths_stream();
        while let Some(open) = ways.next().await {
            let way = open
                .iter()
                .find(|path| path.is_selected())
                .and_then(|path| match (path.is_ip(), path.is_relay()) {
                    (true, _) => Some(Way::Direct),
                    (_, true) => Some(Way::Relay),
                    _ => None,
                });
            if way.is_some() && way != said {
                said = way;
                on_way(way.unwrap_or(Way::Relay));
            }
        }
    });
}

/// A dial on its way: the connection, once there, and the task that makes it.
pub struct Dialing {
    /// What the user calls the machine, for what failures say.
    name: String,
    task: JoinHandle<Result<Streams, CommandError>>,
    connection: Arc<Mutex<Option<Connection>>>,
}

impl Dialing {
    /// Dials a paired machine.
    pub fn start(to: PairedAt) -> Self {
        let PairedAt {
            endpoint,
            address,
            name,
        } = to;
        let connection = Arc::new(Mutex::new(None));
        let made = connection.clone();
        let dialed = name.clone();
        let task = tokio::spawn(async move {
            let dialing = async {
                let opened = endpoint
                    .connect(address, HOST_ALPN)
                    .await
                    .map_err(|error| unreachable(&name, &error))?;
                *lock(&made) = Some(opened.clone());
                // The host speaks first: the other side opens the stream.
                opened
                    .accept_bi()
                    .await
                    .map_err(|error| refused(&name, &error))
            };
            tokio::time::timeout(DIAL_PATIENCE, dialing)
                .await
                .map_err(|_| unreachable(&name, &"no answer in time"))?
        });
        Self {
            name: dialed,
            task,
            connection,
        }
    }

    /// Waits for the host there to introduce itself. On a blocking thread.
    /// `on_way` hears the way the connection takes, whenever it changes.
    pub fn introduce(
        self,
        events: Arc<dyn HostEvents>,
        on_lost: OnLost,
        on_way: impl Fn(Way) + Send + 'static,
    ) -> CommandResult<HostConnection> {
        let runtime = tokio::runtime::Handle::current();
        let ender = self.ender();
        let (send, recv) = runtime
            .block_on(self.task)
            .map_err(|_| CommandError::connection_lost())??;
        if let Some(connection) = lock(&self.connection).clone() {
            watch_way(&runtime, connection, on_way);
        }
        let reader = SyncIoBridge::new_with_handle(recv, runtime.clone());
        let writer = SyncIoBridge::new_with_handle(send, runtime);
        HostConnection::over(reader, writer, Some(&self.name), events, on_lost, ender)
    }
}

impl Dialing {
    /// What gives up on the dial: `introduce` fails, or the connection it
    /// made ends.
    pub fn ender(&self) -> HangUp {
        let task = self.task.abort_handle();
        let connection = self.connection.clone();
        Box::new(move || {
            task.abort();
            if let Some(connection) = lock(&connection).take() {
                connection.close(0u32.into(), b"hung up");
            }
        })
    }
}

fn unreachable(name: &str, reason: &dyn std::fmt::Display) -> CommandError {
    CommandError::new(
        AppErrorCode::ConnectFailed,
        format!("Could not reach {name}: Cogno must run there and be reachable ({reason})"),
    )
}

/// What the accepting machine's close says.
fn refused(name: &str, error: &ConnectionError) -> CommandError {
    let ConnectionError::ApplicationClosed(ApplicationClose { error_code, .. }) = error else {
        return unreachable(name, error);
    };
    match u32::try_from(u64::from(*error_code)) {
        Ok(refusal::NOT_PAIRED) => CommandError::new(
            AppErrorCode::NotPaired,
            format!("{name} is not paired with this machine any more"),
        ),
        _ => unreachable(name, error),
    }
}

#[cfg(test)]
mod tests {
    use cogno_pairing::test_support::*;
    use cogno_pairing::Pairing;

    use super::*;
    use crate::host_connection::test_support::NoEvents;

    /// What dialing `id` from `from` comes to, through to the host's hello.
    async fn dial(from: &Pairing, id: &str) -> CommandResult<HostConnection> {
        let dialing = Dialing::start(from.paired_at(id)?);
        tokio::task::spawn_blocking(move || {
            dialing.introduce(Arc::new(NoEvents), Box::new(|_, _| {}), |_| {})
        })
        .await
        .unwrap()
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_connection_says_which_way_it_takes() {
        let (office, laptop, office_id) = paired_pair().await;
        let (said, ways) = std::sync::mpsc::channel();

        let dialing = Dialing::start(laptop.paired_at(&office_id).unwrap());
        let connection = tokio::task::spawn_blocking(move || {
            dialing.introduce(Arc::new(NoEvents), Box::new(|_, _| {}), move |way| {
                let _ = said.send(way);
            })
        })
        .await
        .unwrap()
        .unwrap();

        // No relay between the two: they talk directly.
        let way = tokio::task::spawn_blocking(move || {
            let way = ways.recv_timeout(Duration::from_secs(10));
            connection.hang_up();
            way
        })
        .await
        .unwrap();
        assert_eq!(way, Ok(Way::Direct));
        // As the app does on quitting: nothing stays connected.
        laptop.disable().await;
        office.disable().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_paired_machine_reaches_the_host_of_the_other() {
        let (office, laptop, office_id) = paired_pair().await;

        let connection = dial(&laptop, &office_id).await.unwrap();

        let shells = tokio::task::spawn_blocking(move || {
            let shells = connection.request(cogno_host::protocol::Request::ListSessions);
            connection.hang_up();
            shells
        })
        .await
        .unwrap();
        assert!(matches!(
            shells,
            Ok(cogno_host::protocol::Response::Sessions { .. })
        ));
        // As the app does on quitting: nothing stays connected.
        laptop.disable().await;
        office.disable().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_that_is_not_paired_is_refused_by_the_host() {
        let (office, _) = machine().await;
        let (stranger, _) = machine().await;
        takes_for_paired(&stranger, &office).await;

        let office_id = address_of(&office).id.to_string();
        let refused = dial(&stranger, &office_id).await;

        assert!(refused.err().unwrap().is(AppErrorCode::NotPaired));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn local_revocation_disconnects_only_the_removed_machine() {
        let (office, laptop, office_id) = paired_pair().await;
        let (desktop, desktop_told) = machine().await;
        asked_to_pair(&desktop, &desktop_told, &office, true)
            .await
            .unwrap();
        let laptop_connection = dial(&laptop, &office_id).await.unwrap();
        let desktop_connection = dial(&desktop, &office_id).await.unwrap();

        // Local revocation alone, before the laptop knows about it.
        removes_silently(&office, &laptop);
        let refused = dial(&laptop, &office_id).await;
        assert!(refused.err().unwrap().is(AppErrorCode::NotPaired));
        tokio::task::block_in_place(|| {
            use cogno_host::protocol::{Request, Response};
            assert!(laptop_connection.request(Request::ListSessions).is_err());
            assert!(matches!(
                desktop_connection.request(Request::ListSessions),
                Ok(Response::Sessions { .. })
            ));
            desktop_connection.hang_up();
        });
        laptop.disable().await;
        desktop.disable().await;
        office.disable().await;
    }

    /// Two machines end to end: the laptop opens a shell at the office.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_paired_machine_opens_a_shell_that_is_its_own_until_it_is_unpaired() {
        use cogno_host::protocol::{
            OfferedProfile, Request, Response, SessionInfo, ShellProfile, ShellType,
        };
        let (endpoint, host) = crate::host_connection::test_support::test_host();
        let (office, told) = machine_with(host);
        office.enable(None).await.unwrap();
        let (laptop, _) = machine().await;
        let office_id = asked_to_pair(&office, &told, &laptop, true)
            .await
            .unwrap()
            .endpoint_id
            .to_string();
        // The app at the office offers a profile to its host.
        let app = {
            let stream = cogno_host::local_host::connect(&endpoint).unwrap();
            HostConnection::to_this_machine(stream, Arc::new(NoEvents), Box::new(|_, _| {}))
                .unwrap()
        };
        let sessions = |of: &HostConnection| -> Vec<SessionInfo> {
            match of.request(Request::ListSessions) {
                Ok(Response::Sessions { sessions }) => sessions,
                other => panic!("no sessions: {other:?}"),
            }
        };
        let start = || Request::StartShell {
            profile: None,
            working_dir: None,
        };
        let connection = dial(&laptop, &office_id).await.unwrap();
        // Off until it does.
        assert!(tokio::task::block_in_place(|| connection.request(start())).is_err());
        let profile = ShellProfile {
            shell_type: ShellType::Bash,
            path: Some("/bin/sh".into()),
            args: Some(vec!["-c".into(), "read line".into()]),
            env: None,
            working_dir: None,
            enable_shell_integration: Some(false),
            inject_cogno_cli: Some(false),
            load_user_rc: None,
        };
        let offer = Request::OfferProfiles {
            profiles: vec![OfferedProfile {
                name: "sh".into(),
                profile,
                integration_version: "test".into(),
            }],
            default: Some("sh".into()),
        };
        tokio::task::block_in_place(|| {
            app.request(offer).unwrap();
            assert!(matches!(
                connection.request(start()),
                Ok(Response::Started { .. })
            ));
        });

        // It outlives the connection, and is known again as the laptop's.
        connection.hang_up();
        let again = dial(&laptop, &office_id).await.unwrap();
        tokio::task::block_in_place(|| {
            let found = sessions(&again);
            assert!(found[0].opened_by.as_ref().is_some_and(|by| by.by_you));
            let laptop_id = address_of(&laptop).id.to_string();
            let at_the_office = sessions(&app);
            let by = at_the_office[0].opened_by.as_ref().unwrap();
            assert!(!by.by_you && by.machine == laptop_id);
        });

        // Unpaired by the laptop's user: nothing of it runs on.
        laptop.remove(&office_id).await.unwrap();
        until(|| tokio::task::block_in_place(|| sessions(&app).is_empty()).then_some(())).await;
        laptop.disable().await;
        office.disable().await;
    }
}
