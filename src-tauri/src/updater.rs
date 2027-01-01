//! Self-update. An update is process-wide - one installation, one download -
//! so Rust owns its state and every window receives each change as a broadcast
//! (ARCHITECTURE.md 2.6). Windows ask for checks on their own schedule; checks
//! that follow each other closely are answered from the last result. A new
//! version is announced once per app, to the focused window.

use crate::commands::window::QuitState;
use crate::commands::window_registry::route;
use crate::db::Db;
use serde::Serialize;
use std::fmt::Display;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Emitter, Manager, State, Url};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Notify;

const STATE_EVENT: &str = "updater-state";
const ANNOUNCEMENT_EVENT: &str = "updater-announcement";
/// Exists while dpkg has the package of the .deb installed.
const DPKG_FILE_LIST: &str = "/var/lib/dpkg/info/cogno.list";
const MIN_CHECK_INTERVAL: Duration = Duration::from_secs(10 * 60);

/// The newest version for everyone, and the newest version there is. Which of
/// them names a version is all that makes it a prerelease: the files are the
/// same, and the build does not know. The updater fills in the placeholders.
const RELEASE_FEED: &str =
    "https://dl.cogno.rocks/update/release/{{target}}/{{arch}}/{{bundle_type}}/{{current_version}}";
const PRERELEASE_FEED: &str = "https://dl.cogno.rocks/update/prerelease/{{target}}/{{arch}}/{{bundle_type}}/{{current_version}}";

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum UpdaterPhase {
    Idle,
    Checking,
    UpToDate,
    Available,
    Downloading,
    Ready,
    Failed,
}

#[derive(Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterState {
    phase: UpdaterPhase,
    current_version: String,
    version: Option<String>,
    installer: Installer,
}

/// Who puts a new version in place of this one.
#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Installer {
    Cogno,
    /// It owns the files, as pacman does those of the AUR package.
    PackageManager,
    /// This installation cannot replace itself: a debug build, or a package the
    /// bundler did not produce. The app then only points to the download page.
    User,
}

struct Inner {
    state: UpdaterState,
    update: Option<Update>,
    bytes: Option<Arc<Vec<u8>>>,
    last_check: Option<Instant>,
    /// Whether prereleases count, as the user chose.
    prereleases: bool,
    /// Counts the changes of `prereleases`. What a check or download brings
    /// back only counts when nothing changed since it began.
    epoch: u64,
    announced_version: Option<String>,
}

impl Inner {
    /// A changed choice withdraws the offer and disowns what still runs, so the
    /// next check starts from nothing.
    fn choose_prereleases(&mut self, prereleases: bool) {
        if self.prereleases == prereleases {
            return;
        }
        self.prereleases = prereleases;
        self.epoch += 1;
        self.last_check = None;
        self.state.phase = UpdaterPhase::Idle;
        self.drop_offer();
    }

    fn drop_offer(&mut self) {
        self.state.version = None;
        self.update = None;
        self.bytes = None;
    }
}

pub struct Updater {
    inner: Mutex<Inner>,
    /// Woken after every state change, so a command can wait for one.
    changed: Notify,
}

impl Updater {
    pub fn new(current_version: String) -> Self {
        Self {
            inner: Mutex::new(Inner {
                state: UpdaterState {
                    phase: UpdaterPhase::Idle,
                    current_version,
                    version: None,
                    installer: installer(),
                },
                update: None,
                bytes: None,
                last_check: None,
                prereleases: false,
                epoch: 0,
                announced_version: None,
            }),
            changed: Notify::new(),
        }
    }

    fn snapshot(&self) -> UpdaterState {
        self.inner.lock().unwrap().state.clone()
    }

    /// Applies `change` and, when the state differs afterwards, broadcasts it
    /// with the lock released. The lock is held for nothing else.
    fn set<T>(&self, app: &AppHandle, change: impl FnOnce(&mut Inner) -> T) -> T {
        let (result, changed) = {
            let mut inner = self.inner.lock().unwrap();
            let before = inner.state.clone();
            let result = change(&mut inner);
            let changed = (inner.state != before).then(|| inner.state.clone());
            (result, changed)
        };
        if let Some(state) = changed {
            let _ = app.emit(STATE_EVENT, state);
            self.changed.notify_waiters();
        }
        result
    }

    /// `set` for the result of a check or download begun in `epoch`; None when
    /// the choice of versions changed since.
    fn set_current<T>(
        &self,
        app: &AppHandle,
        epoch: u64,
        change: impl FnOnce(&mut Inner) -> T,
    ) -> Option<T> {
        self.set(app, |inner| (inner.epoch == epoch).then(|| change(inner)))
    }

    /// The windows only say that it failed; the log says why.
    fn fail(&self, app: &AppHandle, error: impl Display) {
        log::error!("[updater] Update failed: {error}");
        self.set(app, |inner| inner.state.phase = UpdaterPhase::Failed);
    }

    /// Waits while a download runs; the state that follows it is settled.
    async fn wait_for_download(&self) {
        loop {
            let changed = self.changed.notified();
            if self.snapshot().phase != UpdaterPhase::Downloading {
                return;
            }
            changed.await;
        }
    }

    /// Tells the user about the version on offer once per app, as soon as
    /// nothing more happens on its own: it is ready to install, or it waits for
    /// the user. The announcement goes to the focused window only, like every
    /// global action without a target (ARCHITECTURE.md 2.6).
    fn announce(&self, app: &AppHandle) {
        let state = {
            let mut inner = self.inner.lock().unwrap();
            let settled = matches!(
                inner.state.phase,
                UpdaterPhase::Ready | UpdaterPhase::Available
            );
            let Some(version) = inner.state.version.clone().filter(|_| settled) else {
                return;
            };
            if inner.announced_version.as_ref() == Some(&version) {
                return;
            }
            inner.announced_version = Some(version);
            inner.state.clone()
        };
        route(app, ANNOUNCEMENT_EVENT, state);
    }
}

/// Cogno replaces itself only as a release build the bundler produced. On macOS
/// `bundle_type` is `App` for any binary, so the executable's place inside a
/// `.app` bundle tells a bundled build apart. The AUR package holds the files of
/// the .deb, but there pacman owns them: a .deb counts only where dpkg installed it.
fn installer() -> Installer {
    if cfg!(debug_assertions) {
        return Installer::User;
    }
    if cfg!(target_os = "macos") {
        let in_app_bundle = std::env::current_exe().is_ok_and(|exe| {
            exe.components()
                .any(|part| part.as_os_str().to_string_lossy().ends_with(".app"))
        });
        return if in_app_bundle {
            Installer::Cogno
        } else {
            Installer::User
        };
    }
    match tauri::utils::platform::bundle_type() {
        Some(BundleType::Deb) if !Path::new(DPKG_FILE_LIST).exists() => Installer::PackageManager,
        Some(_) => Installer::Cogno,
        None => Installer::User,
    }
}

#[tauri::command]
pub fn updater_state(updater: State<'_, Updater>) -> UpdaterState {
    updater.snapshot()
}

/// Whether prereleases count from now on. Never goes online by itself.
#[tauri::command]
pub fn updater_set_prereleases(app: AppHandle, updater: State<'_, Updater>, prereleases: bool) {
    updater.set(&app, |inner| inner.choose_prereleases(prereleases));
}

/// Checks for an update and, with `download`, fetches an installable one right
/// away. Without `force`, a check within `MIN_CHECK_INTERVAL` of the last one
/// is skipped; a check or download already running is never doubled.
#[tauri::command]
pub async fn updater_check(
    app: AppHandle,
    updater: State<'_, Updater>,
    force: bool,
    download: bool,
) -> Result<(), String> {
    // `Err(fetch)`: skip the check, and fetch the known update when asked to.
    let claimed = updater.set(&app, |inner| {
        let busy = matches!(
            inner.state.phase,
            UpdaterPhase::Checking | UpdaterPhase::Downloading
        );
        let recent = inner
            .last_check
            .is_some_and(|last| last.elapsed() < MIN_CHECK_INTERVAL);
        if busy || (recent && !force) {
            Err(download
                && !busy
                && inner.state.phase == UpdaterPhase::Available
                && inner.state.installer == Installer::Cogno)
        } else {
            inner.state.phase = UpdaterPhase::Checking;
            inner.last_check = Some(Instant::now());
            Ok((inner.prereleases, inner.epoch))
        }
    });
    match claimed {
        Ok((prereleases, epoch)) => {
            run_check(&app, &updater, download, prereleases, epoch).await;
        }
        Err(true) => fetch_update(&app, &updater).await,
        Err(false) => {}
    }
    updater.announce(&app);
    Ok(())
}

async fn run_check(
    app: &AppHandle,
    updater: &Updater,
    download: bool,
    prereleases: bool,
    epoch: u64,
) {
    let feed = if prereleases {
        PRERELEASE_FEED
    } else {
        RELEASE_FEED
    };
    // On Windows the installer ends the process with `exit(0)`, which skips
    // `RunEvent::Exit`, so the database is closed beforehand.
    let handle = app.clone();
    let checked = match app
        .updater_builder()
        .on_before_exit(move || handle.state::<Db>().close())
        .endpoints(vec![Url::parse(feed).expect("a valid feed address")])
        .and_then(|builder| builder.build())
    {
        Ok(plugin_updater) => plugin_updater.check().await,
        Err(error) => Err(error),
    };
    match checked {
        Ok(Some(update)) => {
            let version = update.version.clone();
            let already_ready = updater.set_current(app, epoch, |inner| {
                let already_ready = inner.bytes.is_some()
                    && inner.state.version.as_deref() == Some(version.as_str());
                inner.state.phase = if already_ready {
                    UpdaterPhase::Ready
                } else {
                    UpdaterPhase::Available
                };
                inner.state.version = Some(version);
                if !already_ready {
                    inner.bytes = None;
                }
                inner.update = Some(update);
                already_ready
            });
            if download
                && already_ready == Some(false)
                && updater.snapshot().installer == Installer::Cogno
            {
                fetch_update(app, updater).await;
            }
        }
        Ok(None) => {
            updater.set_current(app, epoch, |inner| {
                inner.state.phase = UpdaterPhase::UpToDate;
                inner.drop_offer();
            });
        }
        // A version already on offer stays on offer; only the check failed.
        Err(error) => {
            updater.set_current(app, epoch, |inner| {
                if inner.update.is_none() {
                    log::error!("[updater] Check failed: {error}");
                    inner.state.phase = UpdaterPhase::Failed;
                    return;
                }
                log::warn!("[updater] Check failed, keeping the known update: {error}");
                inner.state.phase = if inner.bytes.is_some() {
                    UpdaterPhase::Ready
                } else {
                    UpdaterPhase::Available
                };
            });
        }
    }
}

/// Installs the update, downloading it first when needed, and restarts the app.
/// A download already running - from a check - is waited for, not doubled.
///
/// The restart is a quit like any other (ARCHITECTURE.md 2.6): every window
/// agrees and saves first, and a user's no leaves the update ready and Cogno
/// running. That comes before the install, not before the restart: on Windows
/// the installer ends the process itself.
#[tauri::command]
pub async fn updater_install(
    app: AppHandle,
    updater: State<'_, Updater>,
    quit: State<'_, QuitState>,
) -> Result<(), String> {
    if updater.snapshot().installer != Installer::Cogno {
        return Err("This installation cannot update itself.".into());
    }
    updater.wait_for_download().await;
    if updater.inner.lock().unwrap().bytes.is_none() {
        fetch_update(&app, &updater).await;
    }
    // What the user agrees to below is installed, whatever happens to the offer
    // meanwhile.
    let downloaded = {
        let inner = updater.inner.lock().unwrap();
        if inner.update.is_none() {
            // Withdrawn: the user no longer wants prereleases.
            return Ok(());
        }
        inner.update.clone().zip(inner.bytes.clone())
    };
    let Some((update, bytes)) = downloaded else {
        return Err(nothing_to_install(&app, &updater));
    };
    let Some(quit) = quit.prepare(&app).await else {
        return Ok(());
    };
    let installed =
        tauri::async_runtime::spawn_blocking(move || update.install(bytes.as_slice())).await;
    let error = match installed {
        Ok(Ok(())) => None,
        Ok(Err(error)) => Some(error.to_string()),
        Err(error) => Some(error.to_string()),
    };
    if let Some(error) = error {
        // A failed install downloads again next time instead of retrying stale bytes.
        updater.set(&app, |inner| inner.bytes = None);
        updater.fail(&app, &error);
        return Err(error);
    }
    quit.commit();
    app.request_restart();
    Ok(())
}

fn nothing_to_install(app: &AppHandle, updater: &Updater) -> String {
    let error = "No downloaded update to install.";
    if updater.snapshot().phase != UpdaterPhase::Failed {
        updater.fail(app, error);
    }
    error.into()
}

async fn fetch_update(app: &AppHandle, updater: &Updater) {
    let claimed = updater.set(app, |inner| {
        if inner.state.phase == UpdaterPhase::Downloading {
            return None;
        }
        let update = inner.update.clone()?;
        inner.state.phase = UpdaterPhase::Downloading;
        Some((update, inner.epoch))
    });
    let Some((update, epoch)) = claimed else {
        return;
    };
    match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => {
            updater.set_current(app, epoch, |inner| {
                inner.state.phase = UpdaterPhase::Ready;
                inner.bytes = Some(Arc::new(bytes));
            });
        }
        Err(error) => {
            log::error!("[updater] Download failed: {error}");
            updater.set_current(app, epoch, |inner| {
                inner.state.phase = UpdaterPhase::Failed;
            });
        }
    }
}

/// Registers the state; call from `setup`, where the app handle exists.
pub fn manage(app: &AppHandle) {
    app.manage(Updater::new(app.package_info().version.to_string()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_changed_choice_withdraws_the_offer_and_disowns_what_runs() {
        let updater = Updater::new("0.5.0".into());
        let mut inner = updater.inner.lock().unwrap();
        inner.state.phase = UpdaterPhase::Downloading;
        inner.state.version = Some("0.6.0".into());
        inner.last_check = Some(Instant::now());
        let epoch = inner.epoch;

        inner.choose_prereleases(false);
        assert!(inner.epoch == epoch && inner.state.phase == UpdaterPhase::Downloading);

        inner.choose_prereleases(true);
        assert!(inner.epoch != epoch && inner.state.phase == UpdaterPhase::Idle);
        assert!(inner.state.version.is_none() && inner.last_check.is_none());

        // Back and forth does not make the old download count again.
        inner.choose_prereleases(false);
        assert!(inner.epoch != epoch);
    }
}
