//! Sign-ins: Cogno signs in to a host in the browser and serves git the token
//! as its credential helper (ARCHITECTURE.md 2.1, "Anmeldungen"). A name and
//! password typed by hand are kept the same way when the person asks for it.
//!
//! This is the one place that holds, refreshes and hands out tokens. Refresh
//! tokens are single-use, and Cogno has several windows: two of them
//! refreshing at once would lose the sign-in. So everything about one origin
//! happens one after the other here, and the new pair of tokens is stored
//! before anybody gets an answer.
//!
//! No provider is known here. The feature that offers a sign-in names the
//! endpoints, the client and the scopes; they are kept with the sign-in.

pub mod commands;
pub mod git_config;
pub mod helper;
pub mod oauth;
pub mod store;

use oauth::{Grant, GrantError};
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use store::{Made, Provider, SignIn, Store, Tokens};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

/// Event to every window: the list of sign-ins changed.
pub const CHANGED_EVENT: &str = "sign-ins-changed";
/// How long the browser may take before a sign-in gives up.
const BROWSER_WAIT: Duration = Duration::from_secs(10 * 60);
/// A token this close to running out is refreshed before git gets it: a push
/// must not start with a token that expires while it runs.
const REFRESH_MARGIN_SECONDS: u64 = 120;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SignInStatus {
    /// The origin; with a user before the host where the login is for that
    /// user of it alone (`git_config::login_key`).
    pub origin: String,
    /// The name typed by hand; none for a sign-in in the browser.
    pub username: Option<String>,
    /// In the system keychain; `false` when it lasts only until Cogno exits.
    pub persistent: bool,
}

/// What git gets for an origin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Credential {
    pub username: String,
    pub password: String,
}

type ChangeListener = Box<dyn Fn(&[SignInStatus]) + Send + Sync>;

pub struct SignIns {
    cogno_home: PathBuf,
    store: Arc<Store>,
    /// One step at a time per origin: refresh, replace, sign out.
    locks: Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>,
    /// Sign-ins on their way, from the browser opening to the moment before
    /// the tokens are stored; sending ends one.
    waiting: Waiting,
    /// One announcement of a change at a time, each with who is signed in
    /// then: an older list never lands on top of a newer one, in git's config
    /// file or in the windows.
    announcing: Mutex<()>,
    on_change: ChangeListener,
}

type Waiting = Mutex<HashMap<String, (uuid::Uuid, oneshot::Sender<()>)>>;

/// One sign-in's entry among the waiting ones. It is gone when the sign-in
/// ends, whichever way: no exit leaves an entry behind.
struct Wait<'a> {
    waiting: &'a Waiting,
    origin: &'a str,
    ticket: uuid::Uuid,
}

impl<'a> Wait<'a> {
    /// A second sign-in for the origin takes over: the first one's sender is
    /// dropped here, which ends it like a cancel.
    fn start(waiting: &'a Waiting, origin: &'a str, cancel: oneshot::Sender<()>) -> Self {
        let ticket = uuid::Uuid::new_v4();
        waiting
            .lock()
            .unwrap()
            .insert(origin.to_string(), (ticket, cancel));
        Self {
            waiting,
            origin,
            ticket,
        }
    }

    /// Ends the time the sign-in can be cancelled in. `false` when it was
    /// cancelled or replaced first; from `true` on a cancel finds nothing.
    fn close(&self) -> bool {
        let mut waiting = self.waiting.lock().unwrap();
        let ours = waiting
            .get(self.origin)
            .is_some_and(|(ticket, _)| *ticket == self.ticket);
        if ours {
            waiting.remove(self.origin);
        }
        ours
    }
}

impl Drop for Wait<'_> {
    fn drop(&mut self) {
        self.close();
    }
}

const CANCELLED: &str = "The sign-in was cancelled.";

/// What became of a token that had to be renewed.
enum Renewal {
    Renewed(Credential),
    /// The provider takes the sign-in no longer; it is gone here too.
    SignedOut,
    /// The sign-in came without a refresh token: the token it has is all
    /// there is, for as long as it is good.
    NotRenewable,
    /// Nothing was learned about the sign-in: the provider or the keychain
    /// did not answer. It stays as it is.
    Unavailable,
}

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs())
        .unwrap_or(0)
}

/// Whether the token has run out `seconds` from now.
fn expires_within(sign_in: &SignIn, seconds: u64) -> bool {
    sign_in.expires_at.is_some_and(|at| at <= now() + seconds)
}

async fn blocking<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Option<T> {
    tokio::task::spawn_blocking(work).await.ok()
}

/// Opens the sign-ins of this build's Cogno home and tells every window when
/// they change.
pub fn manage(app: &tauri::AppHandle) {
    use tauri::{Emitter, Manager};

    let dev_mode = cfg!(debug_assertions);
    let cogno_home =
        crate::commands::environment::cogno_home(dev_mode).unwrap_or_else(|_| home_for_this_run());
    let store = Store::open(
        cogno_home.clone(),
        Box::new(crate::keychain::Keychain::new(dev_mode)),
    );
    let windows = app.clone();
    app.manage(helper::Typed::default());
    app.manage(SignIns::open(
        cogno_home,
        store,
        Box::new(move |statuses| {
            let _ = windows.emit(CHANGED_EVENT, statuses.to_vec());
        }),
    ));
}

/// Where the sign-ins live when the user has no home to find: a directory of
/// this run alone. Git runs the helper its included config file names, so the
/// file must never lie where somebody else could have put one - not under a
/// name anybody knows ahead, and not in a directory that was already there.
fn home_for_this_run() -> PathBuf {
    let home = std::env::temp_dir().join(format!("cogno-{}", uuid::Uuid::new_v4().simple()));
    let create = std::fs::DirBuilder::new();
    #[cfg(unix)]
    let create = {
        use std::os::unix::fs::DirBuilderExt;
        let mut private = create;
        private.mode(0o700);
        private
    };
    if let Err(error) = create.create(&home) {
        log::error!(target: "sign_ins", "no home for the sign-ins of this run: {error}");
    }
    home
}

impl SignIns {
    /// Reads who is signed in and brings git's config file in line with it.
    pub fn open(cogno_home: PathBuf, store: Store, on_change: ChangeListener) -> Self {
        let sign_ins = Self {
            cogno_home,
            store: Arc::new(store),
            locks: Mutex::new(HashMap::new()),
            waiting: Mutex::new(HashMap::new()),
            announcing: Mutex::new(()),
            on_change,
        };
        sign_ins.write_git_config();
        sign_ins
    }

    pub(crate) fn cogno_home(&self) -> &std::path::Path {
        &self.cogno_home
    }

    pub fn statuses(&self) -> Vec<SignInStatus> {
        self.store.statuses()
    }

    /// Only a sign-in in the browser makes Cogno the one helper of its origin:
    /// a copy of its token elsewhere would outlive it. A typed login is as
    /// good in the user's own helpers, and they may have other users' logins.
    fn write_git_config(&self) {
        let origins: Vec<String> = self
            .store
            .statuses()
            .into_iter()
            .filter(|status| status.username.is_none())
            .map(|status| status.origin)
            .collect();
        if let Err(error) = git_config::write(&self.cogno_home, &origins) {
            log::error!(target: "sign_ins", "cannot write git's config file: {error}");
        }
    }

    /// The set of sign-ins changed: git and the windows learn of it.
    fn changed(&self) {
        let _one_at_a_time = self.announcing.lock().unwrap();
        self.write_git_config();
        (self.on_change)(&self.statuses());
    }

    fn lock_of(&self, origin: &str) -> Arc<tokio::sync::Mutex<()>> {
        self.locks
            .lock()
            .unwrap()
            .entry(origin.to_string())
            .or_default()
            .clone()
    }

    async fn keep(
        &self,
        origin: &str,
        provider: Provider,
        grant: Grant,
        previous_refresh: Option<String>,
    ) -> Option<(SignInStatus, Credential)> {
        let sign_in = SignIn {
            expires_at: grant.expires_in.map(|seconds| now() + seconds),
            made: Made::InBrowser { provider },
        };
        let credential = Credential {
            username: sign_in.username().to_string(),
            password: grant.access_token.clone(),
        };
        let tokens = Tokens {
            access: grant.access_token,
            // A provider that does not rotate keeps the refresh token it gave.
            refresh: grant.refresh_token.or(previous_refresh),
        };
        let store = self.store.clone();
        let key = origin.to_string();
        let persistent = blocking(move || store.put(&key, sign_in, &tokens)).await?;
        Some((
            SignInStatus {
                origin: origin.to_string(),
                username: None,
                persistent,
            },
            credential,
        ))
    }

    /// Keeps what the person typed for `origin` until git reports it as
    /// rejected or they sign out. It is kept for what git asked for: the user
    /// it named (`asked`), whatever name was typed then, or whoever when it
    /// named none. `false` over http, as for the browser.
    pub async fn keep_typed(
        &self,
        origin: &str,
        asked: Option<&str>,
        credential: &Credential,
    ) -> bool {
        let key = git_config::sign_in_origin(origin).and_then(|origin| match asked {
            Some(name) => git_config::login_key(&origin, name),
            None => Some(origin),
        });
        let Some(key) = key else {
            return false;
        };
        let sign_in = SignIn {
            made: Made::Typed {
                username: credential.username.clone(),
            },
            expires_at: None,
        };
        let tokens = Tokens {
            access: credential.password.clone(),
            refresh: None,
        };
        let lock = self.lock_of(&key);
        let _one_at_a_time = lock.lock().await;
        let store = self.store.clone();
        let stored = blocking(move || store.put(&key, sign_in, &tokens)).await;
        if stored.is_none() {
            return false;
        }
        self.changed();
        true
    }

    async fn drop_sign_in(&self, origin: &str) {
        let store = self.store.clone();
        let key = origin.to_string();
        if blocking(move || store.remove(&key)).await == Some(true) {
            self.changed();
        }
    }

    /// The sign-in of `origin` with its access token, read off the runtime's
    /// threads: the keychain may take its time. The store signs an origin out
    /// whose token is gone from the keychain; git and the windows hear of it.
    async fn stored(&self, origin: &str) -> Option<(SignIn, String)> {
        let was_signed_in = self.store.contains(origin);
        let store = self.store.clone();
        let key = origin.to_string();
        let found = blocking(move || store.get(&key)).await?;
        if found.is_none() && was_signed_in && !self.store.contains(origin) {
            self.changed();
        }
        found
    }

    /// Signs in to `origin` in the browser. `open` shows the page; the wait
    /// ends with the redirect, with `cancel`, or after `BROWSER_WAIT`.
    ///
    /// Over https only: the token goes to the origin with every request git
    /// makes, and over http anybody on the way could read it.
    pub async fn sign_in(
        &self,
        origin: &str,
        provider: Provider,
        open: impl FnOnce(&str) -> Result<(), String>,
    ) -> Result<SignInStatus, String> {
        let origin = git_config::sign_in_origin(origin)
            .ok_or_else(|| format!("{origin} is not an origin Cogno signs in to"))?;
        if !oauth::endpoints_are_protected(&provider) {
            return Err("The provider's sign-in addresses are not https.".to_string());
        }
        let pkce = oauth::pkce()?;
        let state = uuid::Uuid::new_v4().simple().to_string();
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|error| error.to_string())?;
        let port = listener
            .local_addr()
            .map_err(|error| error.to_string())?
            .port();
        // The path is part of what the provider compares; the port is not.
        let redirect_uri = format!("http://127.0.0.1:{port}/");
        let url = oauth::authorize_url(&provider, &redirect_uri, &state, &pkce.challenge)?;

        let (cancel, cancelled) = oneshot::channel();
        let wait = Wait::start(&self.waiting, &origin, cancel);
        open(&url)?;
        let granted = async {
            let code = tokio::time::timeout(BROWSER_WAIT, oauth::wait_for_code(listener, &state))
                .await
                .map_err(|_| "The sign-in was not finished in the browser.".to_string())??;
            oauth::exchange(&provider, &code, &redirect_uri, &pkce.verifier)
                .await
                .map_err(|error| error.to_string())
        };
        let grant = tokio::select! {
            grant = granted => grant?,
            // Cancelled, or replaced by a second sign-in.
            _ = cancelled => return Err(CANCELLED.to_string()),
        };
        let lock = self.lock_of(&origin);
        let _one_at_a_time = lock.lock().await;
        // The last moment to back out: what is stored from here on is not
        // taken back, so a cancel either came before it or finds nothing.
        if !wait.close() {
            return Err(CANCELLED.to_string());
        }
        let (status, _) = self
            .keep(&origin, provider, grant, None)
            .await
            .ok_or("The sign-in could not be stored.")?;
        self.changed();
        Ok(status)
    }

    /// Ends a sign-in that is not stored yet: in the browser, or exchanging
    /// its code.
    pub fn cancel(&self, origin: &str) {
        if let Some(origin) = git_config::normalize_origin(origin) {
            if let Some((_, cancel)) = self.waiting.lock().unwrap().remove(&origin) {
                let _ = cancel.send(());
            }
        }
    }

    pub async fn sign_out(&self, origin: &str) {
        // A typed login is named by its key, which is no origin to normalize.
        let key = git_config::origin_of_key(origin).map(|_| origin.to_string());
        let Some(origin) = key.or_else(|| git_config::normalize_origin(origin)) else {
            return;
        };
        let lock = self.lock_of(&origin);
        let _one_at_a_time = lock.lock().await;
        self.drop_sign_in(&origin).await;
    }

    /// What git gets for `origin`: the token, refreshed first when it is about
    /// to run out. A token that could not be refreshed for now is handed out
    /// for as long as it is valid. `None` when nobody is signed in there, or
    /// not any more, or with a token that has run out. When git names a user, the
    /// login kept for that user comes first, then one that serves them too.
    pub async fn credential(&self, origin: &str, username: Option<&str>) -> Option<Credential> {
        // Git asks for every host no other helper knows: most are not ours,
        // and those need neither the lock nor the keychain.
        let of_user = username
            .and_then(|name| git_config::login_key(origin, name))
            .filter(|key| self.store.contains(key));
        let origin = match &of_user {
            Some(key) => key.as_str(),
            None if self.store.serves(origin, username) => origin,
            None => return None,
        };
        let lock = self.lock_of(origin);
        let _one_at_a_time = lock.lock().await;
        let (sign_in, access) = self.stored(origin).await?;
        let current = Credential {
            username: sign_in.username().to_string(),
            password: access,
        };
        if !expires_within(&sign_in, REFRESH_MARGIN_SECONDS) {
            return Some(current);
        }
        let still_valid = !expires_within(&sign_in, 0);
        match self.renew(origin, sign_in).await {
            Renewal::Renewed(credential) => Some(credential),
            Renewal::SignedOut => None,
            Renewal::Unavailable => still_valid.then_some(current),
            Renewal::NotRenewable if still_valid => Some(current),
            Renewal::NotRenewable => {
                log::info!(target: "sign_ins", "{origin}: the token ran out and cannot be renewed; signed out");
                self.drop_sign_in(origin).await;
                None
            }
        }
    }

    /// Git reports the credential it used for `origin` as rejected. If that is
    /// the token handed out here, it is renewed once; an origin that cannot be
    /// renewed is signed out. Git names the user that was typed, not the one a
    /// login is kept for, so every login of the origin is looked at.
    pub async fn rejected(&self, origin: &str, password: &str) {
        for status in self.store.statuses() {
            if git_config::origin_of_key(&status.origin).as_deref() == Some(origin) {
                self.rejected_one(&status.origin, password).await;
            }
        }
    }

    async fn rejected_one(&self, origin: &str, password: &str) {
        let lock = self.lock_of(origin);
        let _one_at_a_time = lock.lock().await;
        let Some((sign_in, access)) = self.stored(origin).await else {
            return;
        };
        // A token replaced in the meantime: the rejection is about the old one.
        if access != password {
            return;
        }
        if let Renewal::NotRenewable = self.renew(origin, sign_in).await {
            log::info!(target: "sign_ins", "{origin}: the token was rejected and cannot be renewed; signed out");
            self.drop_sign_in(origin).await;
        }
    }

    async fn renew(&self, origin: &str, sign_in: SignIn) -> Renewal {
        let Made::InBrowser { provider } = sign_in.made else {
            return Renewal::NotRenewable;
        };
        let store = self.store.clone();
        let key = origin.to_string();
        let refresh = match blocking(move || store.refresh_token(&key)).await {
            Some(Ok(Some(refresh))) => refresh,
            Some(Ok(None)) => return Renewal::NotRenewable,
            // A keychain that does not answer says nothing about the sign-in.
            Some(Err(error)) => {
                log::warn!(target: "sign_ins", "{origin}: keychain read for the renewal failed: {error}");
                return Renewal::Unavailable;
            }
            None => return Renewal::Unavailable,
        };
        match oauth::refresh(&provider, &refresh).await {
            Ok(grant) => match self.keep(origin, provider, grant, Some(refresh)).await {
                Some((_, credential)) => Renewal::Renewed(credential),
                None => Renewal::Unavailable,
            },
            Err(GrantError::Rejected(reason)) => {
                log::info!(target: "sign_ins", "{origin}: the refresh was rejected ({reason}); signed out");
                self.drop_sign_in(origin).await;
                Renewal::SignedOut
            }
            // Offline says nothing about the sign-in; it stays.
            Err(GrantError::Unreachable(reason)) => {
                log::warn!(target: "sign_ins", "{origin}: the token could not be renewed: {reason}");
                Renewal::Unavailable
            }
        }
    }
}

#[cfg(test)]
mod tests;
