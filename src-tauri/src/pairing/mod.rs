//! Pairing with another machine (ARCHITECTURE.md 2.7.3): two machines learn
//! each other once and then connect over iroh - in the local network without
//! any server, across networks through a relay.
//!
//! `Pairing` runs this machine's endpoint while the Remote feature is on and
//! somebody needs it: a machine is paired, or the user has pairing open. A
//! Cogno nobody paired announces nothing and connects to no relay.
//! While the user has pairing open - for five minutes at most - it announces this machine's name, lists
//! the machines nearby that do the same, asks one of them to pair and
//! answers the requests of others - asking the user on both machines
//! through `PairingEvents`. It unpairs on both sides, accepts the
//! connections of paired machines and hands them to this machine's host,
//! and dials them.

mod dial;
mod frame;
mod handshake;
mod name;
mod store;

use std::collections::hash_map::Entry;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use cogno_host::local_host::LocalHost;
use cogno_host::sync::lock;
use iroh::endpoint::presets;
use iroh::{Endpoint, EndpointAddr, EndpointId, RelayMap, RelayMode, RelayUrl};
use iroh_mdns_address_lookup::{DiscoveryEvent, MdnsAddressLookup};
use n0_future::StreamExt;
use tokio::sync::oneshot;

use crate::command_error::{AppErrorCode, CommandError};
use dial::{refusal, HOST_ALPN};
pub use dial::{Dialing, Way};
use handshake::{Incoming, Message, Pending, PAIR_ALPN};
use name::{name_of, UNNAMED_MACHINE};
pub use store::PairedMachine;
use store::Store;

/// How long pairing stays open once the user opened it.
const OPEN_FOR: Duration = Duration::from_secs(5 * 60);
/// How long the other machine may take to tell it removed the pairing too.
const UNPAIR_PATIENCE: Duration = Duration::from_secs(5);
/// The name machines announce themselves under in the local network
/// (`_cogno._udp`; macOS lists it in `NSBonjourServices`).
const LOCAL_SERVICE_NAME: &str = "cogno";
/// How many machines that are not paired are talked to at a time.
const MAX_STRANGERS: usize = 8;
/// How long a machine that is not paired has to say what it wants, and again
/// to hang up once it was declined: it keeps a place others need.
const STRANGER_PATIENCE: Duration = Duration::from_secs(3);
/// How long the user is not asked again about a machine they refused.
const REFUSED_FOR: Duration = Duration::from_secs(10);
/// How long the user is not asked again about a machine whose request ended
/// any other way, such as given up there: short enough for who tries again.
const ENDED_FOR: Duration = Duration::from_secs(2);

/// What the user sees of pairing; told through `PairingEvents::changed`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingView {
    /// What a machine in another network pairs with this one by: this
    /// machine's id. None unless other networks are reached - the endpoint
    /// runs with a relay.
    pub invitation: Option<String>,
    pub machines: Vec<PairedMachine>,
    /// How long pairing stays open, in milliseconds; none while it is
    /// closed. While open, this machine is seen nearby and takes requests to
    /// pair.
    pub closes_in_ms: Option<u64>,
    /// The machines nearby that have pairing open too and are not paired
    /// with this one; none unless pairing is open here.
    pub nearby: Vec<NearbyMachine>,
}

/// A machine in the local network that has pairing open.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NearbyMachine {
    /// What `Pairing::pair` takes.
    pub id: String,
    pub name: String,
}

/// Another machine asks to pair: this machine's user says whether it goes on.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AskedRequest {
    /// The `PairRequest` it goes on as has the same.
    pub id: u64,
    /// What the other machine is called: as it calls itself.
    pub name: String,
}

/// A pairing with another machine waits for this machine's user: both show
/// `check`, and the user says whether they are the same.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub id: u64,
    /// What the other machine is called: as it calls itself.
    pub name: String,
    /// The number the other machine shows too.
    pub check: String,
}

/// Where pairing tells the app what happened.
pub trait PairingEvents: Send + Sync + 'static {
    /// Another machine asks to pair: `Pairing::answer` with whether the user
    /// lets it go on.
    fn asked(&self, request: AskedRequest);
    /// What the user let go on has a check number: `Pairing::answer` with
    /// whether it is the same on both machines.
    fn request(&self, request: PairRequest);
    /// The request is over: answered, given up or timed out.
    fn request_ended(&self, id: u64);
    /// The machine `id` is paired no more, by either side: the app hangs up
    /// on it.
    fn unpaired(&self, id: &str);
    /// What `Pairing::view` shows changed.
    fn changed(&self);
}

/// Why pairing failed, as the user is told.
#[derive(Debug)]
pub enum PairingError {
    /// Pairing is off: the Remote feature is switched off.
    Off,
    /// The other machine was not reached.
    Unreachable(String),
    /// What the user pasted is no machine's invitation.
    NoInvitation,
    /// The machine is not paired with this one (any more).
    NotPaired,
    /// A paired machine was given no name.
    NameMissing,
    /// This machine is in another pairing.
    Busy,
    /// The other machine does not pair now, a user declined or did not
    /// answer in time.
    Declined,
    /// The files in Cogno's home could not be read or written.
    Storage(io::Error),
}

impl From<io::Error> for PairingError {
    fn from(error: io::Error) -> Self {
        PairingError::Storage(error)
    }
}

impl From<PairingError> for CommandError {
    fn from(error: PairingError) -> Self {
        match error {
            PairingError::Off => CommandError::new(
                AppErrorCode::PairingOff,
                "Pairing is off: switch on the Remote feature",
            ),
            PairingError::Unreachable(reason) => CommandError::new(
                AppErrorCode::PairingUnreachable,
                format!("Could not reach the other machine: {reason}"),
            ),
            PairingError::NoInvitation => CommandError::new(
                AppErrorCode::NoInvitation,
                "This is not an invitation. Copy it on the other machine and paste all of it",
            ),
            PairingError::NotPaired => CommandError::new(
                AppErrorCode::NotPaired,
                "This machine is not paired with that machine (any more)",
            ),
            PairingError::NameMissing => {
                CommandError::new(AppErrorCode::NameMissing, "A remote needs a name")
            }
            PairingError::Busy => CommandError::new(
                AppErrorCode::PairingBusy,
                "This machine is in another pairing: finish that one first",
            ),
            PairingError::Declined => CommandError::new(
                AppErrorCode::PairingDeclined,
                "The pairing was not confirmed on both machines",
            ),
            PairingError::Storage(error) => CommandError::internal(error),
        }
    }
}

/// What the Remote feature asks for while it is on.
#[derive(Clone)]
struct Wanted {
    /// The relay machines in other networks are reached through.
    relay: Option<RelayUrl>,
    /// Whether machines are announced and found in the local network: not
    /// in tests of the way through the relay.
    local_network: bool,
}

/// This machine's endpoint while it runs, and what only holds while it does:
/// stopped, all of it is gone at once.
struct Running {
    endpoint: Endpoint,
    /// The relay it runs with.
    relay: Option<RelayUrl>,
    /// Until when the user has pairing open; none while it is closed.
    open: Option<Instant>,
    /// The machines in the local network that announce a name: they have
    /// pairing open.
    nearby: BTreeMap<EndpointId, String>,
    /// What keeps `nearby` as the local network says.
    watching_nearby: Option<tokio::task::JoinHandle<()>>,
    /// What closes pairing once its time is up; only while it is open.
    closing: Option<tokio::task::AbortHandle>,
}

/// A question this machine's user has not answered yet.
struct Waiting {
    /// The number it is about; none when it is whether the pairing goes on.
    check: Option<String>,
    answer: oneshot::Sender<bool>,
}

/// The place of a machine that is not paired and is being talked to.
struct Place<'a> {
    strangers: &'a Mutex<HashSet<EndpointId>>,
    peer: EndpointId,
}

impl Drop for Place<'_> {
    fn drop(&mut self) {
        lock(self.strangers).remove(&self.peer);
    }
}

#[derive(Clone)]
pub struct Pairing(Arc<Inner>);

struct Inner {
    store: Store,
    /// This machine's host, which paired machines' connections go to.
    host: Arc<LocalHost>,
    events: Arc<dyn PairingEvents>,
    /// Held while the endpoint starts or stops: several windows switch it,
    /// and a stop never comes before a start that is still on its way.
    switching: tokio::sync::Mutex<()>,
    /// What the Remote feature asks for; none while it is off.
    wanted: Mutex<Option<Wanted>>,
    /// Read by every pairing conversation another machine began, for as
    /// long as it lasts: an endpoint nobody needs any more stops after them,
    /// so each still hears its answer.
    conversing: tokio::sync::RwLock<()>,
    running: Mutex<Option<Running>>,
    /// The connections of paired machines handed to the host: cut off when
    /// their machine is unpaired.
    passed: Mutex<Vec<iroh::endpoint::Connection>>,
    /// Held by the one pairing this machine is in, asked or asking: each
    /// check number costs its user an answer (`handshake`).
    in_pairing: tokio::sync::Mutex<()>,
    /// Told when pairing closes: whoever waits for the other machine's user
    /// waits no longer.
    closed: tokio::sync::Notify,
    /// The pairings that wait for this machine's user.
    requests: Mutex<HashMap<u64, Waiting>>,
    /// The machines that are not paired and are being talked to.
    strangers: Mutex<HashSet<EndpointId>>,
    /// Until when the user is not asked about a machine again.
    on_hold: Mutex<HashMap<EndpointId, Instant>>,
    next_request: AtomicU64,
}

impl Pairing {
    pub fn new(home: &Path, host: Arc<LocalHost>, events: Arc<dyn PairingEvents>) -> Self {
        Self(Arc::new(Inner {
            store: Store::new(home),
            host,
            events,
            switching: tokio::sync::Mutex::new(()),
            wanted: Mutex::new(None),
            conversing: tokio::sync::RwLock::new(()),
            running: Mutex::new(None),
            passed: Mutex::new(Vec::new()),
            in_pairing: tokio::sync::Mutex::new(()),
            closed: tokio::sync::Notify::new(),
            requests: Mutex::new(HashMap::new()),
            strangers: Mutex::new(HashSet::new()),
            on_hold: Mutex::new(HashMap::new()),
            next_request: AtomicU64::new(1),
        }))
    }

    /// The Remote feature was switched on. With `relay`, the address of a
    /// relay server, machines in other networks are reached too; without,
    /// only the local network. The endpoint itself runs only while a machine
    /// is paired or pairing is open (`follow`): until the user pairs, this
    /// machine announces nothing and connects nowhere. Every window asks,
    /// one endpoint follows.
    pub async fn enable(&self, relay: Option<&str>) -> Result<(), PairingError> {
        let relay = relay
            .map(|address| {
                address.parse::<RelayUrl>().map_err(|_| {
                    PairingError::Unreachable(format!("{address} is not the address of a relay"))
                })
            })
            .transpose()?;
        self.want(Wanted {
            relay,
            local_network: true,
        })
        .await
    }

    async fn want(&self, wanted: Wanted) -> Result<(), PairingError> {
        let _switching = self.0.switching.lock().await;
        *lock(&self.0.wanted) = Some(wanted);
        self.follow().await
    }

    /// Brings the endpoint to what is asked of it: it runs, with the relay
    /// the feature names, while a machine is paired or pairing is open, and
    /// not otherwise. One that runs with another relay stops first, and
    /// pairing closes with it. Under `switching`.
    async fn follow(&self) -> Result<(), PairingError> {
        let wanted = lock(&self.0.wanted).clone();
        let runs_with = lock(&self.0.running)
            .as_ref()
            .map(|running| (running.relay.clone(), running.open.is_some()));
        let open = match (runs_with, &wanted) {
            (Some((relay, open)), Some(wanted)) if relay == wanted.relay => open,
            (Some(_), _) => {
                self.stop().await;
                false
            }
            (None, _) => false,
        };
        let Some(wanted) = wanted else {
            return Ok(());
        };
        let runs = lock(&self.0.running).is_some();
        match (runs, open || self.is_paired_with_any()) {
            (false, true) => self.start(wanted).await,
            (true, false) => {
                self.stop().await;
                Ok(())
            }
            _ => Ok(()),
        }
    }

    /// Lets the endpoint stop if nobody needs it any more, once the pairing
    /// conversations under way are over. Needs a Tokio runtime.
    fn rest(&self) {
        let pairing = self.clone();
        tokio::spawn(async move {
            let _quiet = pairing.0.conversing.write().await;
            let _switching = pairing.0.switching.lock().await;
            if let Err(error) = pairing.follow().await {
                log::warn!(target: "pairing", "the endpoint did not follow: {error:?}");
            }
        });
    }

    /// Whether any machine is paired; not when that cannot be read.
    fn is_paired_with_any(&self) -> bool {
        self.0.store.paired().is_ok_and(|paired| !paired.is_empty())
    }

    /// Starts the endpoint. Under `switching`, and only while none runs.
    async fn start(&self, wanted: Wanted) -> Result<(), PairingError> {
        let Wanted {
            relay,
            local_network,
        } = wanted;
        let unreachable =
            |error: &dyn std::fmt::Display| PairingError::Unreachable(error.to_string());
        let relay_mode = match &relay {
            Some(relay) => RelayMode::Custom(RelayMap::from(relay.clone())),
            None => RelayMode::Disabled,
        };
        let builder = Endpoint::builder(presets::Minimal)
            .secret_key(self.0.store.key()?)
            .relay_mode(relay_mode)
            .alpns(vec![PAIR_ALPN.to_vec(), HOST_ALPN.to_vec()]);
        #[cfg(test)]
        let builder = if !local_network {
            builder.ca_tls_config(iroh::tls::CaTlsConfig::insecure_skip_verify())
        } else {
            builder
        };
        let endpoint = builder.bind().await.map_err(|error| unreachable(&error))?;
        let lookup = if local_network {
            // Announces this machine in the local network and finds the
            // others there: paired machines by their id, machines to pair
            // with by the name they announce.
            let lookup = MdnsAddressLookup::builder()
                .service_name(LOCAL_SERVICE_NAME)
                .build(endpoint.id())
                .map_err(|error| unreachable(&error))?;
            endpoint
                .address_lookup()
                .map_err(|error| unreachable(&error))?
                .add(lookup.clone());
            Some(lookup)
        } else {
            None
        };
        let accepting = endpoint.clone();
        let pairing = self.clone();
        tokio::spawn(async move {
            while let Some(incoming) = accepting.accept().await {
                let pairing = pairing.clone();
                tokio::spawn(async move {
                    if let Ok(connection) = incoming.await {
                        pairing.answer_connection(connection).await;
                    }
                });
            }
        });
        {
            // Under the lock from before the watching starts: what it sees
            // first finds the endpoint running.
            let mut running = lock(&self.0.running);
            let watching_nearby = lookup.map(|lookup| self.watch_nearby(lookup, endpoint.id()));
            *running = Some(Running {
                endpoint,
                relay,
                open: None,
                nearby: BTreeMap::new(),
                closing: None,
                watching_nearby,
            });
        }
        self.0.events.changed();
        Ok(())
    }

    /// Keeps `nearby` as the local network says, until the endpoint stops.
    fn watch_nearby(
        &self,
        local_network: MdnsAddressLookup,
        own: EndpointId,
    ) -> tokio::task::JoinHandle<()> {
        let pairing = self.clone();
        tokio::spawn(async move {
            let mut events = local_network.subscribe().await;
            // The endpoint keeps the lookup alive, and only for as long as
            // it runs.
            drop(local_network);
            while let Some(event) = events.next().await {
                let shown_changed = {
                    let mut running = lock(&pairing.0.running);
                    let Some(running) = running.as_mut() else {
                        return;
                    };
                    let changed = match event {
                        DiscoveryEvent::Discovered { endpoint_info, .. } => {
                            let id = endpoint_info.endpoint_id;
                            let name = endpoint_info
                                .data
                                .user_data()
                                .map(|name| name.to_string())
                                .filter(|name| id != own && !name.is_empty())
                                .map(|name| name_of(Some(&name)));
                            match name {
                                Some(name) => running.nearby.insert(id, name.clone()) != Some(name),
                                None => running.nearby.remove(&id).is_some(),
                            }
                        }
                        DiscoveryEvent::Expired { endpoint_id } => {
                            running.nearby.remove(&endpoint_id).is_some()
                        }
                        _ => false,
                    };
                    // Shown only while pairing is open here.
                    changed && running.open.is_some()
                };
                if shown_changed {
                    pairing.0.events.changed();
                }
            }
        })
    }

    /// Stops the endpoint: the Remote feature was switched off. Nothing is
    /// reachable any more; pairing is closed, a request is declined.
    pub async fn disable(&self) {
        let _switching = self.0.switching.lock().await;
        *lock(&self.0.wanted) = None;
        self.stop().await;
    }

    /// Stops the endpoint, if it runs. Under `switching`.
    async fn stop(&self) {
        let Some(running) = lock(&self.0.running).take() else {
            return;
        };
        if let Some(watching) = running.watching_nearby {
            watching.abort();
        }
        if let Some(closing) = running.closing {
            closing.abort();
        }
        self.give_up_waiting();
        running.endpoint.close().await;
        self.0.events.changed();
    }

    pub fn view(&self) -> Result<PairingView, PairingError> {
        let paired = self.0.store.paired()?;
        let running = lock(&self.0.running);
        let open = running.as_ref().and_then(|running| running.open);
        let nearby = running
            .as_ref()
            .filter(|running| running.open.is_some())
            .into_iter()
            .flat_map(|running| &running.nearby)
            .filter(|(id, _)| !paired.iter().any(|m| m.endpoint_id == **id))
            .map(|(id, name)| NearbyMachine {
                id: id.to_string(),
                name: name.clone(),
            })
            .collect();
        let invitation = running
            .as_ref()
            .filter(|running| running.relay.is_some())
            .map(|running| running.endpoint.id().to_string());
        drop(running);
        Ok(PairingView {
            invitation,
            machines: paired,
            closes_in_ms: open.map(|until| {
                let left = until.saturating_duration_since(Instant::now());
                u64::try_from(left.as_millis()).unwrap_or(u64::MAX)
            }),
            nearby,
        })
    }

    /// The user opened or closed pairing. Opening starts the endpoint if no
    /// paired machine keeps it running. While it is open, this machine
    /// announces its name, so it is seen nearby, and takes requests to pair.
    /// Opened, it closes by itself after `OPEN_FOR`: a pairing page left
    /// standing keeps nothing open. Opened again, it stays open as long anew.
    /// Closed with no machine paired, the endpoint stops again.
    pub async fn set_open(&self, open: bool) -> Result<(), PairingError> {
        if !open {
            self.close(None);
            self.rest();
            return Ok(());
        }
        let _switching = self.0.switching.lock().await;
        let wanted = lock(&self.0.wanted).clone().ok_or(PairingError::Off)?;
        if lock(&self.0.running).is_none() {
            self.start(wanted).await?;
        }
        let until = Instant::now() + OPEN_FOR;
        // The user starts over: nobody has to wait any more.
        lock(&self.0.on_hold).clear();
        {
            // With the endpoint, under one lock: pairing is never open on an
            // endpoint that stopped meanwhile.
            let mut running = lock(&self.0.running);
            let running = running.as_mut().ok_or(PairingError::Off)?;
            if running.open.replace(until).is_none() {
                let name = own_name().parse().ok();
                running.endpoint.set_user_data_for_address_lookup(name);
            }
            if let Some(closing) = running.closing.replace(self.close_at(until)) {
                closing.abort();
            }
        }
        self.0.events.changed();
        Ok(())
    }

    /// Closes pairing, if it is open - with `only_at`, only if it is the
    /// opening that closes then.
    fn close(&self, only_at: Option<Instant>) {
        {
            let mut running = lock(&self.0.running);
            let Some(running) = running.as_mut().filter(|running| {
                running.open.is_some() && only_at.is_none_or(|until| running.open == Some(until))
            }) else {
                return;
            };
            running.open = None;
            running.endpoint.set_user_data_for_address_lookup(None);
            if let Some(closing) = running.closing.take().filter(|_| only_at.is_none()) {
                closing.abort();
            }
        }
        self.give_up_waiting();
        self.0.events.changed();
    }

    /// Closes pairing at `until`, after a pairing under way: the user is
    /// comparing numbers. Holds on to nothing meanwhile.
    fn close_at(&self, until: Instant) -> tokio::task::AbortHandle {
        let inner = Arc::downgrade(&self.0);
        tokio::spawn(async move {
            tokio::time::sleep_until(until.into()).await;
            let Some(pairing) = inner.upgrade().map(Pairing) else {
                return;
            };
            let in_pairing = pairing.0.in_pairing.lock().await;
            pairing.close(Some(until));
            drop(in_pairing);
            pairing.rest();
        })
        .abort_handle()
    }

    /// Pairing closed: whoever waits for a user, here or there, waits no
    /// longer.
    fn give_up_waiting(&self) {
        lock(&self.0.requests).clear();
        self.0.closed.notify_waiters();
    }

    /// Asks the machine with `id` to pair: one nearby, or one in another
    /// network whose invitation the user was given. `on_request` gets the
    /// check number to show; `answer` says whether this machine's user
    /// found it the same as on the other machine. Paired once both did.
    pub async fn pair(
        &self,
        id: &str,
        on_request: impl FnOnce(PairRequest),
    ) -> Result<PairedMachine, PairingError> {
        let id: EndpointId = id.trim().parse().map_err(|_| PairingError::NoInvitation)?;
        self.pair_at(self.address_of(id), on_request).await
    }

    async fn pair_at(
        &self,
        to: EndpointAddr,
        on_request: impl FnOnce(PairRequest),
    ) -> Result<PairedMachine, PairingError> {
        let closed = self.0.closed.notified();
        let endpoint = self.endpoint()?;
        let _in_pairing = self
            .0
            .in_pairing
            .try_lock()
            .map_err(|_| PairingError::Busy)?;
        let pending = tokio::select! {
            // Closing pairing also stops the endpoint, so the ask fails at the
            // same moment: the user closed it, and that is what they hear.
            biased;
            () = closed => return Err(PairingError::Declined),
            asked = handshake::ask_to_pair(&endpoint, to, Some(own_name())) => asked
                .map_err(|error| PairingError::Unreachable(error.to_string()))?
                .ok_or(PairingError::Declined)?,
        };
        self.settle(self.next_request(), pending, on_request).await
    }

    fn next_request(&self) -> u64 {
        self.0.next_request.fetch_add(1, Ordering::Relaxed)
    }

    /// What this machine's user says to request `id` (`answer`): about the
    /// number `check`, or without one whether the pairing goes on. False when
    /// nothing comes in time, or pairing closes. Takes the answer from now on,
    /// also before the returned future is awaited. A user who says no, or
    /// nothing, is not asked about `peer` again right away.
    fn answer_to(
        &self,
        id: u64,
        peer: EndpointId,
        check: Option<String>,
    ) -> impl std::future::Future<Output = bool> + '_ {
        let (answer, answered) = oneshot::channel();
        lock(&self.0.requests).insert(id, Waiting { check, answer });
        async move {
            let answered = tokio::time::timeout(handshake::CONFIRM_PATIENCE, answered).await;
            // Without an answer because pairing closed: the user refused nobody.
            if matches!(answered, Ok(Ok(false)) | Err(_)) {
                self.hold(peer, REFUSED_FOR);
            }
            matches!(answered, Ok(Ok(true)))
        }
    }

    /// Request `id` is over, answered or not.
    fn end_request(&self, id: u64) {
        lock(&self.0.requests).remove(&id);
        self.0.events.request_ended(id);
    }

    /// Asks this machine's user and tells the other machine; saves the
    /// machine once both users confirmed.
    async fn settle(
        &self,
        id: u64,
        pending: Pending,
        tell: impl FnOnce(PairRequest),
    ) -> Result<PairedMachine, PairingError> {
        let peer = pending.peer;
        let confirmed = self.answer_to(id, peer, Some(pending.check.clone()));
        let name = name_of(pending.peer_name.as_deref());
        tell(PairRequest {
            id,
            name: name.clone(),
            check: pending.check.clone(),
        });
        let both = pending.settle(confirmed).await;
        self.end_request(id);
        if !both {
            return Err(PairingError::Declined);
        }
        let machine = self.0.store.change(|paired| {
            // Paired before: it keeps the name the user knows it by.
            if let Some(known) = paired.iter().find(|known| known.endpoint_id == peer) {
                return known.clone();
            }
            let machine = PairedMachine {
                name,
                endpoint_id: peer,
            };
            paired.push(machine.clone());
            machine
        })?;
        self.0.events.changed();
        Ok(machine)
    }

    /// What this machine's user says to request `id`: without `check`
    /// whether the pairing goes on, then whether the number `check` is the
    /// same on both machines. An answer to another question than the one that
    /// waits is none: nobody confirms a number they were not shown.
    pub fn answer(&self, id: u64, check: Option<&str>, confirmed: bool) {
        let waiting = {
            let mut requests = lock(&self.0.requests);
            match requests.entry(id) {
                Entry::Occupied(waiting) if waiting.get().check.as_deref() == check => {
                    waiting.remove()
                }
                _ => return,
            }
        };
        let _ = waiting.answer.send(confirmed);
    }

    /// Calls the paired machine `id` `name` from now on.
    pub fn rename(&self, id: &str, name: &str) -> Result<(), PairingError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(PairingError::NameMissing);
        }
        let id = id.parse::<EndpointId>().ok();
        let renamed = self.0.store.change(|paired| {
            let machine = paired.iter_mut().find(|m| Some(m.endpoint_id) == id)?;
            machine.name = name.to_string();
            Some(())
        })?;
        renamed.ok_or(PairingError::NotPaired)?;
        self.0.events.changed();
        Ok(())
    }

    /// Removes the pairing with the machine `id` here, and tells that
    /// machine. Whether it heard: when not, it refuses this one the next time.
    pub async fn remove(&self, id: &str) -> Result<bool, PairingError> {
        let id = id.parse::<EndpointId>().ok();
        let removed = self.0.store.change(|paired| {
            let index = paired.iter().position(|m| Some(m.endpoint_id) == id)?;
            Some(paired.remove(index))
        })?;
        let Some(machine) = removed else {
            return Ok(true);
        };
        self.cut_off(machine.endpoint_id);
        self.0.events.changed();
        let Ok(endpoint) = self.endpoint() else {
            return Ok(false);
        };
        let there = self.address_of(machine.endpoint_id);
        let heard = handshake::tell_unpaired(&endpoint, there, UNPAIR_PATIENCE).await;
        // The last one: nobody is to reach this machine any more.
        self.rest();
        Ok(heard)
    }

    /// Starts connecting to the paired machine `id`.
    pub fn dial(&self, id: &str) -> Result<Dialing, PairingError> {
        let endpoint = self.endpoint()?;
        let id = id.parse::<EndpointId>().ok();
        let paired = self.0.store.paired()?;
        let machine = paired
            .iter()
            .find(|machine| Some(machine.endpoint_id) == id)
            .ok_or(PairingError::NotPaired)?;
        Ok(Dialing::start(
            endpoint,
            self.address_of(machine.endpoint_id),
            &machine.name,
        ))
    }

    /// Where the machine `id` is found: in the local network by its id
    /// alone, in another one through the relay.
    fn address_of(&self, id: EndpointId) -> EndpointAddr {
        let address = EndpointAddr::new(id);
        let relay = lock(&self.0.running)
            .as_ref()
            .and_then(|running| running.relay.clone());
        match relay {
            Some(relay) => address.with_relay_url(relay),
            None => address,
        }
    }

    fn endpoint(&self) -> Result<Endpoint, PairingError> {
        lock(&self.0.running)
            .as_ref()
            .map(|running| running.endpoint.clone())
            .ok_or(PairingError::Off)
    }

    /// The endpoint, while the user has pairing open.
    fn open_endpoint(&self) -> Option<Endpoint> {
        lock(&self.0.running)
            .as_ref()
            .filter(|running| running.open.is_some())
            .map(|running| running.endpoint.clone())
    }

    /// Answers a connection another machine made.
    async fn answer_connection(&self, connection: iroh::endpoint::Connection) {
        if connection.alpn() == HOST_ALPN {
            return self.hand_to_host(connection).await;
        }
        let _conversing = self.0.conversing.read().await;
        let peer = connection.remote_id();
        // A paired machine is always heard; the others share a few places.
        let (_place, patience) = if self.is_paired(peer) {
            (None, handshake::STEP_PATIENCE)
        } else {
            let Some(place) = self.place_for(peer) else {
                connection.close(0u32.into(), b"busy");
                return;
            };
            (Some(place), STRANGER_PATIENCE)
        };
        match handshake::receive(connection, patience).await {
            Ok(Some(Incoming::Pair(asking))) => self.asked_to_pair(asking).await,
            Ok(Some(Incoming::Unpair(answering))) => {
                let forgotten = self.forget(answering.peer);
                let _ = answering.reply(&Message::Done).await;
                // The last one: nobody is to reach this machine any more.
                // Only a machine that was paired brings that about: anyone
                // may say so, and `rest` holds up the conversations after it.
                if forgotten {
                    self.rest();
                }
            }
            Ok(None) | Err(_) => {}
        }
    }

    /// A place for `peer`, which is not paired, until it is dropped. None
    /// when all are taken, or `peer` has one: it does not take them all.
    fn place_for(&self, peer: EndpointId) -> Option<Place<'_>> {
        let mut strangers = lock(&self.0.strangers);
        let free = strangers.len() < MAX_STRANGERS && strangers.insert(peer);
        // Made only if it is free: dropping a place takes the lock held here.
        free.then(|| Place {
            strangers: &self.0.strangers,
            peer,
        })
    }

    /// Another machine asks to pair: goes on once this machine's user lets
    /// it, and declines while pairing is closed, this machine is in another
    /// pairing or the user was just asked about the other one.
    async fn asked_to_pair(&self, asking: handshake::AskedToPair) {
        let in_pairing = match self.open_endpoint() {
            Some(_) if !self.is_on_hold(asking.peer) => self.0.in_pairing.try_lock().ok(),
            _ => None,
        };
        let Some(in_pairing) = in_pairing else {
            let _ = asking.decline().await;
            return;
        };
        let peer = asking.peer;
        let id = self.next_request();
        let goes_on = self.answer_to(id, peer, None);
        self.0.events.asked(AskedRequest {
            id,
            name: name_of(asking.name.as_deref()),
        });
        let goes_on = tokio::select! {
            goes_on = goes_on => goes_on,
            () = asking.given_up() => false,
        };
        // Open still: it may have closed while the user was asked.
        let Some(endpoint) = self.open_endpoint().filter(|_| goes_on) else {
            self.end_request(id);
            self.hold(peer, ENDED_FOR);
            // Declining waits for the asker: not as the one pairing.
            drop(in_pairing);
            let _ = asking.decline().await;
            return;
        };
        let Ok(pending) = asking.offer(&endpoint, Some(own_name())).await else {
            self.end_request(id);
            self.hold(peer, ENDED_FOR);
            return;
        };
        let settled = self
            .settle(id, pending, |request| self.0.events.request(request))
            .await;
        match settled {
            Ok(_) => {}
            Err(PairingError::Storage(error)) => {
                log::error!(target: "pairing", "a pairing could not be saved: {error}");
            }
            Err(_) => self.hold(peer, ENDED_FOR),
        }
    }

    /// The user is not asked about `peer` for `time`, or longer if that was
    /// said before.
    fn hold(&self, peer: EndpointId, time: Duration) {
        let now = Instant::now();
        let mut on_hold = lock(&self.0.on_hold);
        on_hold.retain(|_, until| *until > now);
        let until = on_hold.entry(peer).or_insert(now);
        *until = (*until).max(now + time);
    }

    fn is_on_hold(&self, peer: EndpointId) -> bool {
        lock(&self.0.on_hold)
            .get(&peer)
            .is_some_and(|until| *until > Instant::now())
    }

    /// A paired machine connects to this machine's host: its stream goes to
    /// the host, which serves it as a Cogno on another machine. Anyone else
    /// is refused before anything reaches the host.
    async fn hand_to_host(&self, connection: iroh::endpoint::Connection) {
        // Known before the check: unpairing meanwhile cuts it off as well.
        lock(&self.0.passed).push(connection.clone());
        self.serve(&connection).await;
        let id = connection.stable_id();
        lock(&self.0.passed).retain(|passed| passed.stable_id() != id);
    }

    async fn serve(&self, connection: &iroh::endpoint::Connection) {
        let peer = connection.remote_id();
        if !self.is_paired(peer) {
            connection.close(refusal::NOT_PAIRED.into(), b"refused");
            return;
        }
        // The host speaks first: this side opens the stream.
        let Ok((send, recv)) = connection.open_bi().await else {
            return;
        };
        let runtime = tokio::runtime::Handle::current();
        let host = self.0.host.clone();
        let _ = tokio::task::spawn_blocking(move || {
            host.serve_other_machine(
                &peer.to_string(),
                tokio_util::io::SyncIoBridge::new_with_handle(recv, runtime.clone()),
                tokio_util::io::SyncIoBridge::new_with_handle(send, runtime),
            )
        })
        .await;
        connection.close(0u32.into(), b"done");
        // Unpaired while it was served: whatever it still started ends too.
        if !self.is_paired(peer) {
            self.0.host.machine_gone(&peer.to_string());
        }
    }

    /// Whether the machine is paired; not when that cannot be read.
    fn is_paired(&self, peer: EndpointId) -> bool {
        let paired = self.0.store.paired();
        paired.is_ok_and(|paired| paired.iter().any(|m| m.endpoint_id == peer))
    }

    /// The machine `peer` removed the pairing: so does this one. Whether it
    /// was paired.
    fn forget(&self, peer: EndpointId) -> bool {
        let forgotten = self.0.store.change(|paired| {
            let before = paired.len();
            paired.retain(|machine| machine.endpoint_id != peer);
            paired.len() != before
        });
        // Anyone may say so: one that was not paired has nothing to cut off.
        let forgotten = matches!(forgotten, Ok(true));
        if forgotten {
            self.cut_off(peer);
            self.0.events.changed();
        }
        forgotten
    }

    /// The machine `peer` is paired no more: closes its connections that the
    /// host serves, ends the shells it started here, and has the app hang up
    /// on it. From then on nothing of it is heard, whoever removed the
    /// pairing.
    fn cut_off(&self, peer: EndpointId) {
        self.0.events.unpaired(&peer.to_string());
        for connection in lock(&self.0.passed).iter() {
            if connection.remote_id() == peer {
                connection.close(refusal::NOT_PAIRED.into(), b"cut off");
            }
        }
        self.0.host.machine_gone(&peer.to_string());
    }
}

/// How this machine calls itself towards others.
fn own_name() -> String {
    cogno_host::identity::machine_name().unwrap_or_else(|| UNNAMED_MACHINE.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// What a test's pairing told the app.
    #[derive(Default)]
    struct Told {
        asked: Mutex<Vec<AskedRequest>>,
        requests: Mutex<Vec<PairRequest>>,
        ended: Mutex<Vec<u64>>,
        unpaired: Mutex<Vec<String>>,
    }

    impl PairingEvents for Told {
        fn asked(&self, request: AskedRequest) {
            lock(&self.asked).push(request);
        }
        fn request(&self, request: PairRequest) {
            lock(&self.requests).push(request);
        }
        fn request_ended(&self, id: u64) {
            lock(&self.ended).push(id);
        }
        fn unpaired(&self, id: &str) {
            lock(&self.unpaired).push(id.to_string());
        }
        fn changed(&self) {}
    }

    fn home() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("cogno-pairing-{}", uuid::Uuid::new_v4().simple()))
    }

    /// A machine with the Remote feature on and pairing open, so its
    /// endpoint runs; no relay.
    async fn machine() -> (Pairing, Arc<Told>) {
        let (pairing, told) = machine_off();
        pairing.enable(None).await.unwrap();
        pairing.set_open(true).await.unwrap();
        (pairing, told)
    }

    /// A machine with the Remote feature on that is paired with some
    /// machine: its endpoint runs with pairing closed. No relay.
    async fn machine_that_is_paired() -> (Pairing, Arc<Told>) {
        let (pairing, told) = machine_off();
        pairing
            .0
            .store
            .change(|paired| {
                paired.push(PairedMachine {
                    name: "someone".into(),
                    endpoint_id: iroh::SecretKey::generate().public(),
                })
            })
            .unwrap();
        pairing.enable(None).await.unwrap();
        (pairing, told)
    }

    /// Waits until the endpoint of `pairing` stopped.
    async fn until_unreachable(pairing: &Pairing) {
        until(|| pairing.endpoint().is_err().then_some(())).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_nobody_paired_is_reachable_only_while_pairing_is_open() {
        let (office, _) = machine_off();
        office.enable(None).await.unwrap();
        // The feature is on, and nothing is announced or connected to.
        assert!(office.endpoint().is_err());

        office.set_open(true).await.unwrap();
        assert!(office.endpoint().is_ok());

        office.set_open(false).await.unwrap();
        until_unreachable(&office).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pairing_does_not_open_while_the_feature_is_off() {
        let (office, _) = machine_off();

        let refused = office.set_open(true).await;

        assert!(matches!(refused, Err(PairingError::Off)));
        assert!(office.endpoint().is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_paired_machine_is_reachable_until_its_last_pairing_is_removed() {
        let (office, laptop, office_id) = paired_pair().await;
        // Pairing closed: each stays reachable for the other.
        office.set_open(false).await.unwrap();
        laptop.set_open(false).await.unwrap();
        dial(&laptop, &office_id).await.unwrap().hang_up();

        assert!(laptop.remove(&office_id).await.unwrap());

        until_unreachable(&laptop).await;
        until_unreachable(&office).await;
    }

    /// A machine whose Remote feature is not on yet.
    fn machine_off() -> (Pairing, Arc<Told>) {
        let told = Arc::new(Told::default());
        let (_, host) = crate::host_connection::test_support::test_host();
        (Pairing::new(&home(), host, told.clone()), told)
    }

    /// A machine that reaches others through `relay` alone: it neither
    /// announces itself in the local network nor finds anyone there.
    async fn machine_behind(relay: &RelayUrl) -> (Pairing, Arc<Told>) {
        let (pairing, told) = machine_off();
        let wanted = Wanted {
            relay: Some(relay.clone()),
            local_network: false,
        };
        pairing.want(wanted).await.unwrap();
        pairing.set_open(true).await.unwrap();
        pairing.endpoint().unwrap().online().await;
        (pairing, told)
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn machines_of_different_networks_pair_by_an_invitation_and_connect_through_the_relay() {
        let (_, relay, _server) = iroh::test_utils::run_relay_server().await.unwrap();
        let (office, office_told) = machine_behind(&relay).await;
        let (laptop, _) = machine_behind(&relay).await;
        // What the office shows to copy, and the laptop's user pastes.
        let invitation = office.view().unwrap().invitation.unwrap();
        office.set_open(true).await.unwrap();
        answer_when_asked(&office, &office_told, true);

        let asking = laptop.clone();
        let paired = laptop
            .pair(&invitation, move |request| {
                asking.answer(request.id, Some(&request.check), true)
            })
            .await
            .unwrap();

        let connection = dial(&laptop, &paired.endpoint_id.to_string())
            .await
            .unwrap();
        connection.hang_up();
        laptop.disable().await;
        office.disable().await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn machines_of_one_network_pair_also_when_the_relay_is_not_reached() {
        // Nothing listens there.
        let nowhere = Some("https://127.0.0.1:9");
        let (office, office_told) = machine_off();
        let (laptop, _) = machine_off();
        office.enable(nowhere).await.unwrap();
        laptop.enable(nowhere).await.unwrap();
        office.set_open(true).await.unwrap();
        laptop.set_open(true).await.unwrap();
        let office_id = office.view().unwrap().invitation.unwrap();
        // Finding each other takes longer the more machines there are, and the
        // other tests bring many.
        until(|| {
            let nearby = laptop.view().unwrap().nearby;
            nearby.iter().any(|m| m.id == office_id).then_some(())
        })
        .await;
        answer_when_asked(&office, &office_told, true);

        let asking = laptop.clone();
        let paired = laptop
            .pair(&office_id, move |request| {
                asking.answer(request.id, Some(&request.check), true)
            })
            .await;

        assert!(paired.is_ok(), "{paired:?}");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_address_that_is_no_relay_is_refused() {
        let (office, _) = machine_off();

        let refused = office.enable(Some("not a url")).await;

        assert!(matches!(refused, Err(PairingError::Unreachable(_))));
        assert!(office.endpoint().is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_endpoint_starts_again_only_when_another_relay_is_asked_for() {
        let (office, _) = machine_that_is_paired().await;
        let first = office.endpoint().unwrap();
        // No invitation where only the local network is reached.
        assert!(office.view().unwrap().invitation.is_none());

        // Another window asks for the same: nothing happens.
        office.enable(None).await.unwrap();
        assert!(!first.is_closed());

        office.enable(Some("https://127.0.0.1:9")).await.unwrap();
        assert!(first.is_closed());
        assert!(office.view().unwrap().invitation.is_some());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn what_was_pasted_and_is_no_invitation_is_said_to_be_none() {
        let (laptop, _) = machine().await;

        let refused = laptop.pair("K7Q-4MX", |_| {}).await;

        assert!(matches!(refused, Err(PairingError::NoInvitation)));
    }

    /// Where the tests reach `pairing`: its addresses on this machine.
    fn address_of(pairing: &Pairing) -> EndpointAddr {
        pairing.endpoint().unwrap().addr()
    }

    /// Waits for what `find` finds.
    async fn until<T>(find: impl Fn() -> Option<T>) -> T {
        let started = std::time::Instant::now();
        loop {
            if let Some(found) = find() {
                return found;
            }
            assert!(started.elapsed() < Duration::from_secs(20), "never came");
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    /// Lets the next pairing `told` hears of go on, and answers its check
    /// number with `confirmed`.
    fn answer_when_asked(pairing: &Pairing, told: &Arc<Told>, confirmed: bool) {
        let pairing = pairing.clone();
        let told = told.clone();
        let heard_before = lock(&told.asked).len();
        tokio::spawn(async move {
            let asked = until(|| lock(&told.asked).get(heard_before).cloned()).await;
            pairing.answer(asked.id, None, true);
            let request = until(|| {
                lock(&told.requests)
                    .iter()
                    .find(|r| r.id == asked.id)
                    .cloned()
            })
            .await;
            pairing.answer(request.id, Some(&request.check), confirmed);
        });
    }

    /// The laptop asks the office to pair and confirms the check number
    /// itself; the office's user says `office_confirms`.
    async fn asked_to_pair(
        office: &Pairing,
        office_told: &Arc<Told>,
        laptop: &Pairing,
        office_confirms: bool,
    ) -> Result<PairedMachine, PairingError> {
        office.set_open(true).await.unwrap();
        // An earlier pairing is over there too.
        until(|| office.0.in_pairing.try_lock().ok().map(drop)).await;
        answer_when_asked(office, office_told, office_confirms);
        let asking = laptop.clone();
        laptop
            .pair_at(address_of(office), move |request| {
                asking.answer(request.id, Some(&request.check), true)
            })
            .await
    }

    /// Office and laptop, paired; the id the laptop knows the office by.
    async fn paired_pair() -> (Pairing, Pairing, String) {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        let paired = asked_to_pair(&office, &office_told, &laptop, true)
            .await
            .unwrap();
        (office, laptop, paired.endpoint_id.to_string())
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn two_machines_pair_when_both_users_confirm_the_same_number() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        office.set_open(true).await.unwrap();
        answer_when_asked(&office, &office_told, true);
        let shown = Arc::new(Mutex::new(None));

        let asking = laptop.clone();
        let seen = shown.clone();
        let paired = laptop
            .pair_at(address_of(&office), move |request| {
                *lock(&seen) = Some(request.check.clone());
                asking.answer(request.id, Some(&request.check), true);
            })
            .await
            .unwrap();

        let office_request = lock(&office_told.requests)[0].clone();
        assert_eq!(lock(&shown).as_deref(), Some(office_request.check.as_str()));
        assert_eq!(paired.endpoint_id, office.endpoint().unwrap().id());
        // Each knows the other from now on.
        let known_at_the_office = office.view().unwrap().machines;
        assert_eq!(known_at_the_office.len(), 1);
        assert_eq!(
            known_at_the_office[0].endpoint_id,
            laptop.endpoint().unwrap().id()
        );
        assert_eq!(laptop.view().unwrap().machines, [paired]);
        assert_eq!(*lock(&office_told.ended), [office_request.id]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_that_has_pairing_closed_takes_no_request() {
        let (office, office_told) = machine_that_is_paired().await;
        let (laptop, _) = machine().await;

        let refused = laptop.pair_at(address_of(&office), |_| {}).await;

        assert!(matches!(refused, Err(PairingError::Declined)));
        assert!(lock(&office_told.asked).is_empty());
        assert!(laptop.view().unwrap().machines.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn nothing_is_paired_when_a_user_declines() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;

        let declined = asked_to_pair(&office, &office_told, &laptop, false).await;

        assert!(matches!(declined, Err(PairingError::Declined)));
        assert!(office.view().unwrap().machines.is_empty());
        assert!(laptop.view().unwrap().machines.is_empty());
    }

    /// What `from` has in hand that asks the office to pair: it is answered
    /// when the task ends.
    fn asking(
        from: &Pairing,
        office: &Pairing,
    ) -> tokio::task::JoinHandle<Result<PairedMachine, PairingError>> {
        let (from, to) = (from.clone(), address_of(office));
        tokio::spawn(async move { from.pair_at(to, |_| panic!("no number yet")).await })
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_asker_gets_no_number_before_the_user_lets_the_pairing_go_on() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        office.set_open(true).await.unwrap();

        let refused = asking(&laptop, &office);
        let asked = until(|| lock(&office_told.asked).first().cloned()).await;
        office.answer(asked.id, None, false);

        // `asking` fails the test on a number.
        assert!(matches!(
            refused.await.unwrap(),
            Err(PairingError::Declined)
        ));
        assert!(lock(&office_told.requests).is_empty());
        assert_eq!(*lock(&office_told.ended), [asked.id]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn an_answer_counts_only_for_the_question_it_is_to() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        let asking = laptop.clone();
        let to = address_of(&office);
        let pairing = tokio::spawn(async move {
            let answering = asking.clone();
            asking
                .pair_at(to, move |request| {
                    answering.answer(request.id, Some(&request.check), true)
                })
                .await
        });
        let asked = until(|| lock(&office_told.asked).first().cloned()).await;
        office.answer(asked.id, Some("123456"), true);
        office.answer(asked.id, None, true);
        // The user's second press, before the number was there to see.
        let request = until(|| {
            office.answer(asked.id, None, true);
            lock(&office_told.requests).first().cloned()
        })
        .await;
        office.answer(asked.id, None, true);
        office.answer(asked.id, Some("no number"), true);
        assert!(office.view().unwrap().machines.is_empty());

        office.answer(asked.id, Some(&request.check), true);
        pairing.await.unwrap().unwrap();
        until(|| (office.view().unwrap().machines.len() == 1).then_some(())).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_refused_machine_is_not_asked_about_again_until_pairing_is_opened_anew() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        let refused = asking(&laptop, &office);
        let asked = until(|| lock(&office_told.asked).first().cloned()).await;
        office.answer(asked.id, None, false);
        assert!(refused.await.unwrap().is_err());

        let again = asking(&laptop, &office).await.unwrap();
        assert!(matches!(again, Err(PairingError::Declined)));
        assert_eq!(lock(&office_told.asked).len(), 1);

        office.set_open(true).await.unwrap();
        let anew = asking(&laptop, &office);
        let asked = until(|| lock(&office_told.asked).get(1).cloned()).await;
        office.answer(asked.id, None, false);
        assert!(anew.await.unwrap().is_err());
    }

    /// A connection to `pairing` of a machine it does not know, which says
    /// nothing on it.
    async fn silent_stranger(pairing: &Pairing) -> (Endpoint, iroh::endpoint::Connection) {
        let stranger = handshake::test_support::endpoint(&[PAIR_ALPN]).await;
        let connecting = stranger.connect(address_of(pairing), PAIR_ALPN);
        let connection = connecting.await.unwrap();
        (stranger, connection)
    }

    /// Fails the test unless `connection` is closed there within `patience`.
    async fn is_cut_off(connection: &iroh::endpoint::Connection, patience: Duration) {
        let closed = tokio::time::timeout(patience, connection.closed()).await;
        closed.expect("it is cut off");
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_stranger_that_says_nothing_is_cut_off_whether_pairing_is_open_or_not() {
        let (closed, _) = machine_that_is_paired().await;
        let (open, _) = machine().await;
        let (_one, at_closed) = silent_stranger(&closed).await;
        let (_other, at_open) = silent_stranger(&open).await;

        is_cut_off(&at_closed, STRANGER_PATIENCE * 2).await;
        is_cut_off(&at_open, STRANGER_PATIENCE * 2).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_stranger_has_one_place_and_leaves_the_others_free() {
        let (office, _) = machine().await;
        let (stranger, first) = silent_stranger(&office).await;
        until(|| (lock(&office.0.strangers).len() == 1).then_some(())).await;

        let connecting = stranger.connect(address_of(&office), PAIR_ALPN);
        let second = connecting.await.unwrap();

        is_cut_off(&second, STRANGER_PATIENCE / 2).await;
        assert!(first.close_reason().is_none());
        // Gone, it leaves its place.
        is_cut_off(&first, STRANGER_PATIENCE * 2).await;
        until(|| lock(&office.0.strangers).is_empty().then_some(())).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn only_so_many_strangers_are_talked_to_but_a_paired_machine_always() {
        let (office, laptop, laptop_id) = paired_pair().await;
        until(|| lock(&office.0.strangers).is_empty().then_some(())).await;
        // As if they were being talked to.
        lock(&office.0.strangers)
            .extend((0..MAX_STRANGERS).map(|_| iroh::SecretKey::generate().public()));

        let (_stranger, one_more) = silent_stranger(&office).await;
        is_cut_off(&one_more, STRANGER_PATIENCE / 2).await;

        // What a paired machine has to say is heard all the same.
        let endpoint = laptop.endpoint().unwrap();
        assert!(handshake::tell_unpaired(&endpoint, address_of(&office), UNPAIR_PATIENCE).await);
        assert!(!office.is_paired(laptop_id.parse().unwrap()));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn who_gives_up_may_soon_ask_again_but_not_over_and_over() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        let given_up = asking(&laptop, &office);
        until(|| lock(&office_told.asked).first().cloned()).await;
        laptop.set_open(false).await.unwrap();
        assert!(given_up.await.unwrap().is_err());
        until(|| (lock(&office_told.ended).len() == 1).then_some(())).await;
        laptop.set_open(true).await.unwrap();

        let at_once = asking(&laptop, &office).await.unwrap();
        assert!(at_once.is_err());
        assert_eq!(lock(&office_told.asked).len(), 1);

        tokio::time::sleep(ENDED_FOR).await;
        let later = asking(&laptop, &office);
        let asked = until(|| lock(&office_told.asked).get(1).cloned()).await;
        office.answer(asked.id, None, false);
        assert!(later.await.unwrap().is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn only_who_this_user_refused_waits_long() {
        for (office_confirms, waits_long) in [(true, false), (false, true)] {
            let (office, office_told) = machine().await;
            let (laptop, _) = machine().await;
            answer_when_asked(&office, &office_told, office_confirms);
            let answering = laptop.clone();
            let declined = laptop
                .pair_at(address_of(&office), move |request| {
                    answering.answer(request.id, Some(&request.check), !office_confirms)
                })
                .await;
            assert!(declined.is_err());

            let laptop_id = address_of(&laptop).id;
            until(|| office.is_on_hold(laptop_id).then_some(())).await;
            tokio::time::sleep(ENDED_FOR + Duration::from_millis(500)).await;
            assert_eq!(office.is_on_hold(laptop_id), waits_long);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_is_in_one_pairing_at_a_time() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        let (stranger, _) = machine().await;
        office.set_open(true).await.unwrap();
        laptop.set_open(true).await.unwrap();
        let first = asking(&laptop, &office);
        let asked = until(|| lock(&office_told.asked).first().cloned()).await;

        // Nobody else is taken while the user is asked, ...
        let second = asking(&stranger, &office).await.unwrap();
        assert!(matches!(second, Err(PairingError::Declined)));
        assert_eq!(lock(&office_told.asked).len(), 1);
        // ... nor by the machine that asks, ...
        let of_the_asker = asking(&stranger, &laptop).await.unwrap();
        assert!(matches!(of_the_asker, Err(PairingError::Declined)));
        // ... and neither asks anyone itself.
        let own = asking(&office, &stranger).await.unwrap();
        assert!(matches!(own, Err(PairingError::Busy)));

        office.answer(asked.id, None, false);
        assert!(first.await.unwrap().is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn closing_pairing_gives_up_on_a_machine_that_was_asked() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        office.set_open(true).await.unwrap();
        laptop.set_open(true).await.unwrap();
        let given_up = asking(&laptop, &office);
        let asked = until(|| lock(&office_told.asked).first().cloned()).await;

        laptop.set_open(false).await.unwrap();

        assert!(matches!(
            given_up.await.unwrap(),
            Err(PairingError::Declined)
        ));
        // The user there is asked no longer.
        until(|| lock(&office_told.ended).first().copied()).await;
        assert_eq!(*lock(&office_told.ended), [asked.id]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn closing_pairing_gives_up_on_a_request_that_waits_for_the_user() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        office.set_open(true).await.unwrap();
        let closing = office.clone();
        let told = office_told.clone();
        tokio::spawn(async move {
            let asked = until(|| lock(&told.asked).first().cloned()).await;
            closing.answer(asked.id, None, true);
            until(|| lock(&told.requests).first().cloned()).await;
            closing.set_open(false).await.unwrap();
        });

        let asking = laptop.clone();
        let given_up = laptop
            .pair_at(address_of(&office), move |request| {
                asking.answer(request.id, Some(&request.check), true)
            })
            .await;

        assert!(matches!(given_up, Err(PairingError::Declined)));
        assert!(office.view().unwrap().machines.is_empty());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_connection_says_which_way_it_takes() {
        use crate::host_connection::test_support::NoEvents;
        let (office, laptop, office_id) = paired_pair().await;
        let (said, ways) = std::sync::mpsc::channel();

        let dialing = laptop.dial(&office_id).unwrap();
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

    /// What dialing `id` from `from` comes to, through to the host's hello.
    async fn dial(
        from: &Pairing,
        id: &str,
    ) -> crate::command_error::CommandResult<crate::host_connection::HostConnection> {
        use crate::host_connection::test_support::NoEvents;
        let dialing = from.dial(id)?;
        tokio::task::spawn_blocking(move || {
            dialing.introduce(Arc::new(NoEvents), Box::new(|_, _| {}), |_| {})
        })
        .await
        .unwrap()
    }

    /// Two machines end to end: the laptop opens a shell at the office.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread")]
    async fn a_paired_machine_opens_a_shell_that_is_its_own_until_it_is_unpaired() {
        use crate::host_connection::test_support::NoEvents;
        use crate::host_connection::HostConnection;
        use cogno_host::protocol::{
            OfferedProfile, Request, Response, SessionInfo, ShellProfile, ShellType,
        };
        let told = Arc::new(Told::default());
        let (endpoint, host) = crate::host_connection::test_support::test_host();
        let office = Pairing::new(&home(), host, told.clone());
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
            let laptop_id = laptop.endpoint().unwrap().id().to_string();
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

    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_that_is_not_paired_is_refused_by_the_host() {
        let (office, _) = machine().await;
        let (stranger, _) = machine().await;
        // The stranger believes it is paired with the office.
        stranger
            .0
            .store
            .change(|paired| {
                paired.push(PairedMachine {
                    name: "office".into(),
                    endpoint_id: office.endpoint().unwrap().id(),
                })
            })
            .unwrap();
        // It knows where the office is, as from an earlier connection.
        let known = address_of(&office);
        let _ =
            handshake::tell_unpaired(&stranger.endpoint().unwrap(), known, UNPAIR_PATIENCE).await;

        let office_id = office.endpoint().unwrap().id().to_string();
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
        assert!(office.forget(laptop.endpoint().unwrap().id()));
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

    #[tokio::test(flavor = "multi_thread")]
    async fn unpairing_removes_the_pairing_on_both_machines() {
        let (office, office_told) = machine().await;
        let (laptop, laptop_told) = machine().await;
        let office_id = asked_to_pair(&office, &office_told, &laptop, true)
            .await
            .unwrap()
            .endpoint_id
            .to_string();
        let laptop_id = laptop.endpoint().unwrap().id().to_string();

        let heard = laptop.remove(&office_id).await.unwrap();

        // Each hangs up on the other, whoever removed the pairing.
        assert_eq!(
            lock(&laptop_told.unpaired).as_slice(),
            std::slice::from_ref(&office_id)
        );
        assert_eq!(*lock(&office_told.unpaired), [laptop_id]);

        assert!(heard);
        assert!(laptop.view().unwrap().machines.is_empty());
        assert!(office.view().unwrap().machines.is_empty());
        let refused = dial(&laptop, &office_id).await;
        assert!(refused.err().unwrap().is(AppErrorCode::NotPaired));
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_paired_machine_is_called_what_the_user_says_also_after_pairing_again() {
        let (office, office_told) = machine().await;
        let (laptop, _) = machine().await;
        let office_id = asked_to_pair(&office, &office_told, &laptop, true)
            .await
            .unwrap()
            .endpoint_id
            .to_string();
        let names = || -> Vec<String> {
            let machines = laptop.view().unwrap().machines;
            machines.into_iter().map(|machine| machine.name).collect()
        };

        laptop.rename(&office_id, " work ").unwrap();
        assert_eq!(names(), ["work"]);
        // No name is none, and nobody else is renamed for it.
        let unnamed = laptop.rename(&office_id, "  ");
        assert!(matches!(unnamed, Err(PairingError::NameMissing)));
        let unknown = laptop.rename(&laptop.endpoint().unwrap().id().to_string(), "me");
        assert!(matches!(unknown, Err(PairingError::NotPaired)));
        assert_eq!(names(), ["work"]);

        // Paired again, as after the office removed the pairing on its side.
        let again = asked_to_pair(&office, &office_told, &laptop, true)
            .await
            .unwrap();
        assert_eq!(again.name, "work");
        assert_eq!(names(), ["work"]);
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn a_machine_is_seen_nearby_only_while_both_have_pairing_open() {
        let (office, _) = machine_that_is_paired().await;
        let (laptop, _) = machine().await;
        let office_id = office.endpoint().unwrap().id().to_string();
        let sees_the_office = || {
            laptop
                .view()
                .unwrap()
                .nearby
                .iter()
                .any(|nearby| nearby.id == office_id)
        };
        laptop.set_open(true).await.unwrap();
        // The office is there, but has pairing closed.
        tokio::time::sleep(Duration::from_secs(2)).await;
        assert!(!sees_the_office());

        office.set_open(true).await.unwrap();
        let started = std::time::Instant::now();
        while !sees_the_office() {
            assert!(
                started.elapsed() < Duration::from_secs(20),
                "the office was never seen nearby"
            );
            tokio::time::sleep(Duration::from_millis(100)).await;
        }

        // Closed here, nothing is listed.
        laptop.set_open(false).await.unwrap();
        assert!(laptop.view().unwrap().nearby.is_empty());
    }

    /// Lets pairing that is open close at `until`, as if it was opened so.
    fn closing_at(pairing: &Pairing, until: Instant) {
        let closing = pairing.close_at(until);
        let mut running = lock(&pairing.0.running);
        let running = running.as_mut().unwrap();
        running.open = Some(until);
        if let Some(old) = running.closing.replace(closing) {
            old.abort();
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pairing_closes_by_itself_unless_it_was_opened_anew() {
        let (office, _) = machine().await;
        office.set_open(true).await.unwrap();
        let left = office.view().unwrap().closes_in_ms.unwrap();
        assert!(left > OPEN_FOR.as_millis() as u64 - 5_000);

        let soon = Instant::now() + Duration::from_millis(200);
        closing_at(&office, soon);
        // Opened anew meanwhile: what was to close it closes nothing.
        office.set_open(true).await.unwrap();
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert!(office.view().unwrap().closes_in_ms.is_some());

        closing_at(&office, Instant::now() + Duration::from_millis(200));
        until(|| office.view().unwrap().closes_in_ms.is_none().then_some(())).await;
        assert!(office.open_endpoint().is_none());
        // Nothing is paired: nobody reaches the office any more.
        until_unreachable(&office).await;
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn pairing_under_way_is_not_closed_under_it() {
        let (office, _) = machine().await;
        office.set_open(true).await.unwrap();
        let in_pairing = office.0.in_pairing.lock().await;

        closing_at(&office, Instant::now() + Duration::from_millis(100));
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert!(office.view().unwrap().closes_in_ms.is_some());

        drop(in_pairing);
        until(|| office.view().unwrap().closes_in_ms.is_none().then_some(())).await;
    }
}
