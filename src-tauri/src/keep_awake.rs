//! Keeps this machine from sleeping when idle, while the Remote feature asks
//! for it (`feature.remote.keep_awake`), so paired machines can still reach
//! it. The display may turn off and the session may lock.
//!
//! One guard per process at most, held by a thread of its own: on Windows
//! the request belongs to the thread that made it and must be ended there.
//! Quitting the app ends the request too: the system drops it with the
//! process.

use std::sync::mpsc::{channel, Sender};

use tauri::{AppHandle, Manager};

pub struct KeepAwakeState(Sender<bool>);

impl KeepAwakeState {
    fn new() -> Self {
        let (wanted, changes) = channel::<bool>();
        std::thread::spawn(move || {
            let mut guard: Option<keepawake::KeepAwake> = None;
            // Ends when the sender is gone, and the guard with it.
            for on in changes {
                if !on {
                    guard = None;
                } else if guard.is_none() {
                    guard = keepawake::Builder::default()
                        .display(false)
                        .idle(true)
                        .sleep(false)
                        .reason("Paired machines can reach this one")
                        .app_name("Cogno")
                        .app_reverse_domain("rocks.cogno")
                        .create()
                        .inspect(|_| log::info!(target: "keep_awake", "Sleep prevention active"))
                        .inspect_err(|error| {
                            log::warn!(target: "keep_awake", "Sleep prevention failed: {error}")
                        })
                        .ok();
                }
            }
        });
        Self(wanted)
    }
}

pub fn manage(app: &AppHandle) {
    app.manage(KeepAwakeState::new());
}

/// Whether this machine is kept from sleeping when idle. Asked again with the
/// same value, nothing changes.
#[tauri::command]
pub fn keep_awake_set(state: tauri::State<'_, KeepAwakeState>, on: bool) {
    let _ = state.0.send(on);
}
