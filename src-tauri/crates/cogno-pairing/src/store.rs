//! What pairing keeps on disk (ARCHITECTURE.md 2.7.3): this machine's secret
//! key and the machines it is paired with. Both lie in Cogno's home, only
//! their owner can read them, and only the app writes them.

use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use cogno_host::private_file;
use cogno_host::sync::lock;
use iroh::{EndpointId, SecretKey};
use serde::{Deserialize, Serialize};

/// This machine's secret key, hex: its identity towards paired machines.
const KEY_FILE_NAME: &str = "pairing-key";
/// The machines this one is paired with, both ways.
const PAIRED_FILE_NAME: &str = "paired.json";
/// The servers among them: this one reaches them, they never reach it.
const SERVERS_FILE_NAME: &str = "paired-servers.json";
/// The format of both files this build writes.
const PAIRED_VERSION: u32 = 1;

/// A machine this one is paired with, under the name the user knows it by.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedMachine {
    pub name: String,
    pub endpoint_id: EndpointId,
}

#[derive(Serialize, Deserialize)]
struct PairedFile {
    version: u32,
    machines: Vec<PairedMachine>,
}

/// The pairing files of one Cogno home.
pub struct Store {
    key_path: PathBuf,
    /// The machines that reach this one and are reached.
    pub paired: MachineList,
    /// The machines that are only reached. In a file of their own: a Cogno
    /// that does not know of servers finds none of them in `paired`, and so
    /// lets none in.
    pub servers: MachineList,
}

impl Store {
    pub fn new(home: &Path) -> Self {
        Self {
            key_path: home.join(KEY_FILE_NAME),
            paired: MachineList::new(home.join(PAIRED_FILE_NAME)),
            servers: MachineList::new(home.join(SERVERS_FILE_NAME)),
        }
    }

    /// This machine's secret key, made on first use and kept from then on.
    /// Without the file there is a new identity, and every pairing is gone.
    pub fn key(&self) -> io::Result<SecretKey> {
        match std::fs::read_to_string(&self.key_path) {
            Ok(text) => parse_key(text.trim()),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let key = SecretKey::generate();
                private_file::write_atomically(
                    &self.key_path,
                    hex::encode(key.to_bytes()).as_bytes(),
                )?;
                Ok(key)
            }
            Err(error) => Err(error),
        }
    }
}

/// Machines this one is paired with, in a file.
pub struct MachineList {
    path: PathBuf,
    /// The machines as the file has them, once read: only this app writes
    /// it. Held from reading to writing back, so a change never writes over
    /// another one made meanwhile.
    known: Mutex<Option<Vec<PairedMachine>>>,
}

impl MachineList {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            known: Mutex::new(None),
        }
    }

    /// The machines; none before the first one is paired.
    /// A file of a later Cogno is read as far as it is understood - and
    /// `save` refuses to overwrite it.
    pub fn all(&self) -> io::Result<Vec<PairedMachine>> {
        let mut known = lock(&self.known);
        self.read_once(&mut known).cloned()
    }

    /// The machine `id`, if it is one of them.
    pub fn find(&self, id: EndpointId) -> io::Result<Option<PairedMachine>> {
        let mut known = lock(&self.known);
        let machines = self.read_once(&mut known)?;
        Ok(machines.iter().find(|m| m.endpoint_id == id).cloned())
    }

    /// What `known` holds, read from the file the first time.
    fn read_once<'a>(
        &self,
        known: &'a mut Option<Vec<PairedMachine>>,
    ) -> io::Result<&'a mut Vec<PairedMachine>> {
        if known.is_none() {
            *known = Some(self.read()?);
        }
        Ok(known.as_mut().expect("read above"))
    }

    fn read(&self) -> io::Result<Vec<PairedMachine>> {
        match std::fs::read(&self.path) {
            Ok(bytes) => {
                let file: PairedFile = serde_json::from_slice(&bytes).map_err(invalid)?;
                Ok(file.machines)
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
            Err(error) => Err(error),
        }
    }

    /// Changes the machines as `change` says, and saves them when that
    /// changed any.
    pub fn change<T>(&self, change: impl FnOnce(&mut Vec<PairedMachine>) -> T) -> io::Result<T> {
        let mut known = lock(&self.known);
        let before = self.read_once(&mut known)?;
        let mut machines = before.clone();
        let result = change(&mut machines);
        if machines != *before {
            self.save(&machines)?;
            *known = Some(machines);
        }
        Ok(result)
    }

    /// Keeps `machine`. One that was kept before stays as it is, under the
    /// name the user knows it by; what is kept is returned.
    pub fn keep(&self, machine: PairedMachine) -> io::Result<PairedMachine> {
        self.keep_named(machine, false)
    }

    /// Keeps `machine` like `keep`, under a name no other one has: the next
    /// free number is added to one that is taken.
    pub fn keep_apart(&self, machine: PairedMachine) -> io::Result<PairedMachine> {
        self.keep_named(machine, true)
    }

    fn keep_named(&self, mut machine: PairedMachine, apart: bool) -> io::Result<PairedMachine> {
        self.change(|machines| {
            let id = machine.endpoint_id;
            if let Some(known) = machines.iter().find(|known| known.endpoint_id == id) {
                return known.clone();
            }
            let taken = |name: &str| machines.iter().any(|other| other.name == name);
            let mut number = 1;
            let wanted = machine.name.clone();
            while apart && taken(&machine.name) {
                number += 1;
                machine.name = format!("{wanted} {number}");
            }
            machines.push(machine.clone());
            machine
        })
    }

    /// Calls the machine `id` `name`. Whether it is one of them.
    pub fn rename(&self, id: EndpointId, name: &str) -> io::Result<bool> {
        self.change(|machines| {
            let machine = machines.iter_mut().find(|m| m.endpoint_id == id);
            machine
                .map(|machine| machine.name = name.to_string())
                .is_some()
        })
    }

    /// Removes the machine `id`. Whether it was one of them.
    pub fn remove(&self, id: EndpointId) -> io::Result<bool> {
        self.change(|machines| {
            let before = machines.len();
            machines.retain(|machine| machine.endpoint_id != id);
            machines.len() != before
        })
    }

    fn save(&self, machines: &[PairedMachine]) -> io::Result<()> {
        if self.written_by_a_later_cogno()? {
            return Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "The paired machines were saved by a later Cogno: update this one",
            ));
        }
        let file = PairedFile {
            version: PAIRED_VERSION,
            machines: machines.to_vec(),
        };
        let content = serde_json::to_vec_pretty(&file).map_err(invalid)?;
        private_file::write_atomically(&self.path, &content)
    }

    fn written_by_a_later_cogno(&self) -> io::Result<bool> {
        #[derive(Deserialize)]
        struct Version {
            version: u32,
        }
        match std::fs::read(&self.path) {
            Ok(bytes) => Ok(serde_json::from_slice::<Version>(&bytes)
                .map_err(invalid)?
                .version
                > PAIRED_VERSION),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
            Err(error) => Err(error),
        }
    }
}

/// How long this machine's secret key is.
const KEY_BYTES: usize = 32;

fn parse_key(text: &str) -> io::Result<SecretKey> {
    let bytes: [u8; KEY_BYTES] = hex::decode(text)
        .map_err(invalid)?
        .try_into()
        .map_err(|_| invalid("the pairing key has the wrong length"))?;
    Ok(SecretKey::from_bytes(&bytes))
}

fn invalid(error: impl std::fmt::Display) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home() -> PathBuf {
        std::env::temp_dir().join(format!("cogno-pairing-{}", uuid::Uuid::new_v4().simple()))
    }

    fn store() -> Store {
        Store::new(&home())
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_can_read_the_pairing_files_even_after_an_update() {
        use std::os::unix::fs::PermissionsExt;

        let store = store();
        store.key().unwrap();
        store
            .paired
            .change(|paired| {
                paired.push(PairedMachine {
                    name: "office".into(),
                    endpoint_id: SecretKey::generate().public(),
                })
            })
            .unwrap();
        store.paired.change(|paired| paired.clear()).unwrap();

        for path in [&store.key_path, &store.paired.path] {
            let mode = path.metadata().unwrap().permissions().mode();
            assert_eq!(mode & 0o077, 0);
        }
    }

    #[test]
    fn damaged_pairing_files_are_never_silently_replaced() {
        let store = store();
        let key = store.key_path.clone();
        for path in [&key, &store.paired.path] {
            private_file::write_atomically(path, b"incomplete").unwrap();
        }

        assert!(matches!(store.key(), Err(e) if e.kind() == io::ErrorKind::InvalidData));
        assert!(store.paired.change(|paired| paired.clear()).is_err());
        assert_eq!(std::fs::read(key).unwrap(), b"incomplete");
        assert_eq!(std::fs::read(store.paired.path).unwrap(), b"incomplete");
    }

    #[test]
    fn the_key_is_made_once_and_kept() {
        let store = store();

        let first = store.key().unwrap();
        let again = store.key().unwrap();

        assert_eq!(first.public(), again.public());
    }

    #[test]
    fn paired_machines_come_back_as_they_were_saved() {
        let home = home();
        let store = Store::new(&home);
        assert!(store.paired.all().unwrap().is_empty());
        let paired = vec![PairedMachine {
            name: "laptop".into(),
            endpoint_id: SecretKey::generate().public(),
        }];

        store
            .paired
            .change(|machines| *machines = paired.clone())
            .unwrap();

        assert_eq!(store.paired.all().unwrap(), paired);
        // Also for the app started the next time.
        assert_eq!(Store::new(&home).paired.all().unwrap(), paired);
    }

    #[test]
    fn changes_made_at_once_all_land() {
        let store = std::sync::Arc::new(store());

        let changes: Vec<_> = (0..8)
            .map(|n| {
                let store = store.clone();
                std::thread::spawn(move || {
                    store
                        .paired
                        .change(|paired| {
                            paired.push(PairedMachine {
                                name: format!("machine {n}"),
                                endpoint_id: SecretKey::generate().public(),
                            })
                        })
                        .unwrap()
                })
            })
            .collect();
        for change in changes {
            change.join().unwrap();
        }

        assert_eq!(store.paired.all().unwrap().len(), 8);
    }

    #[test]
    fn a_file_of_a_later_cogno_is_never_overwritten() {
        let store = store();
        let later = r#"{"version":2,"machines":[],"groups":[]}"#;
        private_file::write_atomically(&store.paired.path, later.as_bytes()).unwrap();

        assert!(store.paired.all().unwrap().is_empty());
        assert!(store.paired.save(&[]).is_err());
        assert_eq!(std::fs::read_to_string(store.paired.path).unwrap(), later);
    }
}
