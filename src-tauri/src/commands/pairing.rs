//! Pairing with another machine, as the webview drives it (ARCHITECTURE.md
//! 2.7.3): the Remote feature switches it on and off; the panel opens and
//! closes pairing - which is what makes a machine nobody paired reachable -, lists the machines nearby, asks one to pair, renames and
//! removes. A request of another machine reaches the last focused window;
//! on both machines the user says whether the check number is the same.

use std::collections::HashSet;
use std::sync::Arc;

use cogno_pairing::{
    AskedRequest, PairRequest, PairedMachine, Pairing, PairingEvents, PairingView,
};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::command_error::{AppErrorCode, CommandError, CommandResult};
use crate::commands::window_registry::route;
use crate::host_endpoint::DEVELOPMENT_BUILD;

/// A machine asks to pair; to the last focused window.
const PAIRING_ASKED_EVENT: &str = "pairing-asked";
/// What the user let go on has a check number; to the last focused window.
const PAIRING_REQUEST_EVENT: &str = "pairing-request";
/// A request is over; to every window, wherever its dialog is.
const PAIRING_REQUEST_ENDED_EVENT: &str = "pairing-request-ended";
/// What `pairing_state` returns changed; to every window.
const PAIRING_CHANGED_EVENT: &str = "pairing-changed";

/// Pairing, when this machine's host is open, and the windows that have it
/// open. The pair form of every window opens pairing while it is shown;
/// pairing itself is open for as long as any of them does.
pub struct PairingState(Option<Pairing>, Arc<tokio::sync::Mutex<Openers>>);

/// The windows that have pairing open, by label.
#[derive(Default)]
struct Openers(HashSet<String>);

impl Openers {
    /// Notes what the window did; returns what pairing is to be set to, if
    /// anything: opened, or anew, by any window, closed by the last. A window
    /// that leaves never opens it again after it closed by itself.
    fn set(&mut self, label: &str, open: bool) -> Option<bool> {
        if open {
            self.0.insert(label.to_string());
            return Some(true);
        }
        (self.0.remove(label) && self.0.is_empty()).then_some(false)
    }
}

impl PairingState {
    /// Call after the app manages its `HostState`.
    pub fn new(app: &AppHandle) -> Self {
        let home = cogno_host::identity::cogno_home(DEVELOPMENT_BUILD).ok();
        let host = app.state::<crate::hosts::HostState>().local_host();
        let pairing = home.zip(host).map(|(home, host)| {
            let events = Arc::new(WebviewPairingEvents { app: app.clone() });
            Pairing::new(&home, host, events)
        });
        Self(pairing, Arc::default())
    }

    /// A window is gone, and with it the pair form it may have shown.
    pub fn window_closed(&self, label: &str) {
        let Some(pairing) = self.0.clone() else {
            return;
        };
        let (openers, label) = (self.1.clone(), label.to_string());
        tauri::async_runtime::spawn(async move {
            // Pairing that is off has nothing open to close.
            let _ = set_open(&pairing, &openers, &label, false).await;
        });
    }

    pub(crate) fn pairing(&self) -> CommandResult<&Pairing> {
        self.0.as_ref().ok_or_else(|| {
            CommandError::new(
                AppErrorCode::PairingOff,
                "Pairing does not work: this machine's Cogno host could not be opened",
            )
        })
    }

    /// Stops pairing as the app ends: nothing stays reachable.
    pub fn close(&self) {
        if let Some(pairing) = &self.0 {
            tauri::async_runtime::block_on(pairing.disable());
        }
    }
}

/// The window with `label` opened or closed pairing. One at a time: pairing
/// is as the windows asked, in the order they did.
async fn set_open(
    pairing: &Pairing,
    openers: &tokio::sync::Mutex<Openers>,
    label: &str,
    open: bool,
) -> CommandResult<()> {
    let mut openers = openers.lock().await;
    let Some(set_to) = openers.set(label, open) else {
        return Ok(());
    };
    let result = pairing.set_open(set_to).await;
    if result.is_err() && open {
        // Not open after all: the window must not hold it open later.
        openers.set(label, false);
    }
    result.map_err(CommandError::from)
}

struct WebviewPairingEvents {
    app: AppHandle,
}

impl PairingEvents for WebviewPairingEvents {
    fn asked(&self, request: AskedRequest) {
        route(&self.app, PAIRING_ASKED_EVENT, request);
    }

    fn request(&self, request: PairRequest) {
        route(&self.app, PAIRING_REQUEST_EVENT, request);
    }

    fn request_ended(&self, id: u64, _paired: Option<&PairedMachine>) {
        let _ = self.app.emit(PAIRING_REQUEST_ENDED_EVENT, id);
    }

    // Only a server declines for that, and the app is none.
    fn too_old(&self, _name: &str) {}

    fn unpaired(&self, id: &str) {
        let (app, id) = (self.app.clone(), id.to_string());
        tauri::async_runtime::spawn(async move {
            if let Some(hosts) = app.try_state::<crate::hosts::HostState>() {
                hosts.disconnect(id).await;
            }
        });
    }

    fn changed(&self) {
        let _ = self.app.emit(PAIRING_CHANGED_EVENT, ());
    }
}

#[tauri::command]
pub fn pairing_state(state: State<'_, PairingState>) -> CommandResult<PairingView> {
    state.pairing()?.view().map_err(CommandError::from)
}

/// The Remote feature was switched on: this machine is reachable for the
/// machines it is paired with - with `relay`, the address of a relay server,
/// also for those in other networks. Paired with none, it is reachable for
/// nobody until the user opens pairing.
#[tauri::command]
pub async fn pairing_enable(
    state: State<'_, PairingState>,
    relay: Option<String>,
) -> CommandResult<()> {
    state
        .pairing()?
        .enable(relay.as_deref())
        .await
        .map_err(CommandError::from)
}

/// The Remote feature was switched off: nothing is reachable any more.
#[tauri::command]
pub async fn pairing_disable(state: State<'_, PairingState>) -> CommandResult<()> {
    if let Some(pairing) = &state.0 {
        pairing.disable().await;
    }
    Ok(())
}

/// The user opened or closed pairing in the calling window. While any window
/// has it open - five minutes at most -, this machine is seen by the
/// machines nearby and takes their requests to pair. Paired with none, it is
/// reachable only for as long.
#[tauri::command]
pub async fn pairing_set_open(
    window: tauri::Window,
    state: State<'_, PairingState>,
    open: bool,
) -> CommandResult<()> {
    set_open(state.pairing()?, &state.1, window.label(), open).await
}

/// Asks the machine with `id` to pair: one nearby, or one whose invitation
/// the user pasted. `on_request` gets the check
/// number to show; `pairing_answer` says whether the user found it the same
/// on the other machine. Resolves once both users confirmed.
#[tauri::command]
pub async fn pairing_pair(
    state: State<'_, PairingState>,
    id: String,
    on_request: Channel<PairRequest>,
) -> CommandResult<PairedMachine> {
    state
        .pairing()?
        .pair(&id, |request| {
            let _ = on_request.send(request);
        })
        .await
        .map_err(CommandError::from)
}

/// What the user says to a request: without `check` whether the pairing goes
/// on, then whether the number `check` is the same on both machines.
#[tauri::command]
pub fn pairing_answer(
    state: State<'_, PairingState>,
    id: u64,
    check: Option<String>,
    confirmed: bool,
) -> CommandResult<()> {
    state.pairing()?.answer(id, check.as_deref(), confirmed);
    Ok(())
}

/// Calls the paired machine `id` `name` from now on.
#[tauri::command]
pub fn pairing_rename(
    state: State<'_, PairingState>,
    id: String,
    name: String,
) -> CommandResult<()> {
    state
        .pairing()?
        .rename(&id, &name)
        .map_err(CommandError::from)
}

/// Removes the pairing here and on the other machine; whether that one
/// heard of it.
#[tauri::command]
pub async fn pairing_remove(state: State<'_, PairingState>, id: String) -> CommandResult<bool> {
    state
        .pairing()?
        .remove(&id)
        .await
        .map_err(CommandError::from)
}

#[cfg(test)]
mod tests {
    use super::Openers;

    #[test]
    fn pairing_stays_open_until_the_last_window_closes_it() {
        let mut openers = Openers::default();

        assert_eq!(openers.set("main", true), Some(true));
        assert_eq!(openers.set("second", true), Some(true));
        assert_eq!(openers.set("main", false), None);
        assert_eq!(openers.set("second", false), Some(false));
    }

    #[test]
    fn a_window_that_never_opened_it_closes_nothing() {
        let mut openers = Openers::default();
        openers.set("main", true);

        assert_eq!(openers.set("second", false), None);
        assert_eq!(openers.set("second", false), None);
    }
}
