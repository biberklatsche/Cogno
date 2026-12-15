//! The system keychain: the one place for secrets that outlive the app (macOS
//! Keychain, Windows Credential Manager, Secret Service on Linux). Whoever
//! keeps one names it by a key of its own, such as an origin with a suffix.
//! Windows holds 2560 bytes per entry, and a Linux without a Secret Service
//! takes none: `set` says so, and the caller decides what then.
//!
//! For the backend only: a window never gets to read a secret.

/// A place for secrets, named by key. The keychain in the app, a map in tests.
pub trait Secrets: Send + Sync {
    fn get(&self, key: &str) -> Result<Option<String>, String>;
    fn set(&self, key: &str, value: &str) -> Result<(), String>;
    fn delete(&self, key: &str);
}

/// The system keychain, under one service name per build: a dev instance
/// never touches the secrets of the release instance.
pub struct Keychain {
    service: String,
}

impl Keychain {
    pub fn new(dev_mode: bool) -> Self {
        Self {
            service: if dev_mode { "cogno-dev" } else { "cogno" }.to_string(),
        }
    }

    fn entry(&self, key: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, key).map_err(|error| error.to_string())
    }
}

impl Secrets for Keychain {
    fn get(&self, key: &str) -> Result<Option<String>, String> {
        match self.entry(key)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(error.to_string()),
        }
    }

    fn set(&self, key: &str, value: &str) -> Result<(), String> {
        self.entry(key)?
            .set_password(value)
            .map_err(|error| error.to_string())
    }

    fn delete(&self, key: &str) {
        if let Ok(entry) = self.entry(key) {
            let _ = entry.delete_credential();
        }
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::sync::{Arc, Mutex};

    /// A keychain that can be told to refuse, and that outlives a store.
    #[derive(Default, Clone)]
    pub struct FakeKeychain {
        pub entries: Arc<Mutex<HashMap<String, String>>>,
        pub refuses: Arc<Mutex<bool>>,
        /// The key whose read fails, as when access to one entry is denied.
        pub denied: Arc<Mutex<Option<String>>>,
    }

    impl Secrets for FakeKeychain {
        fn get(&self, key: &str) -> Result<Option<String>, String> {
            if self.denied.lock().unwrap().as_deref() == Some(key) {
                return Err("access denied".into());
            }
            Ok(self.entries.lock().unwrap().get(key).cloned())
        }

        fn set(&self, key: &str, value: &str) -> Result<(), String> {
            if *self.refuses.lock().unwrap() {
                return Err("no secret service".into());
            }
            self.entries
                .lock()
                .unwrap()
                .insert(key.to_string(), value.to_string());
            Ok(())
        }

        fn delete(&self, key: &str) {
            self.entries.lock().unwrap().remove(key);
        }
    }
}
