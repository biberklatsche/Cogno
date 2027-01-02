//! Machines for tests, here and of who uses this crate: they pair without
//! anybody at them, and reach each other on this machine alone.

use std::path::PathBuf;

use super::*;

/// What a test's pairing told the app.
#[derive(Default)]
pub struct Told {
    pub asked: Mutex<Vec<AskedRequest>>,
    pub requests: Mutex<Vec<PairRequest>>,
    pub ended: Mutex<Vec<u64>>,
    pub unpaired: Mutex<Vec<String>>,
}

impl PairingEvents for Told {
    fn asked(&self, request: AskedRequest) {
        lock(&self.asked).push(request);
    }
    fn request(&self, request: PairRequest) {
        lock(&self.requests).push(request);
    }
    fn request_ended(&self, id: u64, _paired: Option<&PairedMachine>) {
        lock(&self.ended).push(id);
    }
    fn too_old(&self, _name: &str) {}
    fn unpaired(&self, id: &str) {
        lock(&self.unpaired).push(id.to_string());
    }
    fn changed(&self) {}
}

pub(crate) fn home() -> PathBuf {
    // A new key is as good as any name that is not taken.
    let unique = iroh::SecretKey::generate().public();
    std::env::temp_dir().join(format!("cogno-pairing-{unique}"))
}

/// A machine whose Remote feature is not on yet.
pub fn machine_off() -> (Pairing, Arc<Told>) {
    let endpoint = home().join("host.json");
    let host = LocalHost::open(&endpoint, None, Default::default()).unwrap();
    machine_with(Arc::new(host))
}

/// The same, with `host` for the machines it is paired with.
pub fn machine_with(host: Arc<LocalHost>) -> (Pairing, Arc<Told>) {
    let told = Arc::new(Told::default());
    (Pairing::new(&home(), host, told.clone()), told)
}

/// A machine with the Remote feature on and pairing open, so its
/// endpoint runs; no relay.
pub async fn machine() -> (Pairing, Arc<Told>) {
    let (pairing, told) = machine_off();
    pairing.enable(None).await.unwrap();
    pairing.set_open(true).await.unwrap();
    (pairing, told)
}

/// The same as a server.
pub async fn server() -> (Pairing, Arc<Told>) {
    let home = home();
    let host = LocalHost::open(&home.join("host.json"), None, Default::default()).unwrap();
    let told = Arc::new(Told::default());
    let pairing = Pairing::of_server(&home, Arc::new(host), told.clone());
    pairing.enable(None).await.unwrap();
    pairing.set_open(true).await.unwrap();
    (pairing, told)
}

/// Office and laptop, paired; the id the laptop knows the office by.
pub async fn paired_pair() -> (Pairing, Pairing, String) {
    let (office, office_told) = machine().await;
    let (laptop, _) = machine().await;
    let paired = asked_to_pair(&office, &office_told, &laptop, true)
        .await
        .unwrap();
    (office, laptop, paired.endpoint_id.to_string())
}

/// The laptop asks the office to pair and confirms the check number
/// itself; the office's user says `office_confirms`.
pub async fn asked_to_pair(
    office: &Pairing,
    office_told: &Arc<Told>,
    laptop: &Pairing,
    office_confirms: bool,
) -> Result<PairedMachine, PairingError> {
    office.set_open(true).await.unwrap();
    // An earlier pairing is over there too.
    until(|| office.0.in_pairing.try_lock().ok().map(drop)).await;
    answer_when_asked(office, office_told, office_confirms);
    laptop
        .pair_at(address_of(office), answers(laptop, true))
        .await
}

/// `laptop` asks the machine `at` to pair; `on_request` gets the number to
/// answer.
pub async fn asks(
    laptop: &Pairing,
    at: &Pairing,
    on_request: impl FnOnce(PairRequest),
) -> Result<PairedMachine, PairingError> {
    laptop.pair_at(address_of(at), on_request).await
}

/// Lets the next pairing `told` hears of go on, and answers its check
/// number with `confirmed`.
pub fn answer_when_asked(pairing: &Pairing, told: &Arc<Told>, confirmed: bool) {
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

/// What the user of `pairing` says to the number of a machine it asked.
pub fn answers(pairing: &Pairing, confirmed: bool) -> impl FnOnce(PairRequest) {
    let pairing = pairing.clone();
    move |request| pairing.answer(request.id, Some(&request.check), confirmed)
}

/// Where the tests reach `pairing`: its addresses on this machine.
pub fn address_of(pairing: &Pairing) -> EndpointAddr {
    pairing.endpoint().unwrap().addr()
}

/// Waits for what `find` finds.
pub async fn until<T>(find: impl Fn() -> Option<T>) -> T {
    let started = std::time::Instant::now();
    loop {
        if let Some(found) = find() {
            return found;
        }
        assert!(started.elapsed() < Duration::from_secs(20), "never came");
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
}

/// `pairing` takes `other` for paired, which knows nothing of it, and finds
/// it, as from an earlier connection.
pub async fn takes_for_paired(pairing: &Pairing, other: &Pairing) {
    let there = address_of(other);
    let machine = PairedMachine {
        name: "someone".into(),
        endpoint_id: there.id,
    };
    pairing.0.store.paired.keep(machine).unwrap();
    let endpoint = pairing.endpoint().unwrap();
    let _ = handshake::tell_unpaired(&endpoint, there, UNPAIR_PATIENCE).await;
}

/// `pairing` removes `other`, which is not told.
pub fn removes_silently(pairing: &Pairing, other: &Pairing) {
    assert!(pairing.forget(address_of(other).id));
}

/// The host of the paired machine `id`, as `from` reaches it: what it says
/// is read and written like any stream.
pub struct ReachedHost {
    connection: Connection,
    pub reader: tokio_util::io::SyncIoBridge<iroh::endpoint::RecvStream>,
    pub writer: tokio_util::io::SyncIoBridge<iroh::endpoint::SendStream>,
}

impl ReachedHost {
    /// Waits until the machine hung up.
    pub async fn hung_up(&self) {
        self.connection.closed().await;
    }
}

/// Dials the machine at `there`, which has `from` paired, until its host
/// speaks.
pub async fn reaches_host(from: &Pairing, there: &Pairing) -> ReachedHost {
    let endpoint = from.endpoint().unwrap();
    let connecting = endpoint.connect(address_of(there), HOST_ALPN);
    let connection = connecting.await.unwrap();
    let (send, recv) = connection.accept_bi().await.unwrap();
    let runtime = tokio::runtime::Handle::current();
    ReachedHost {
        connection,
        reader: tokio_util::io::SyncIoBridge::new_with_handle(recv, runtime.clone()),
        writer: tokio_util::io::SyncIoBridge::new_with_handle(send, runtime),
    }
}
