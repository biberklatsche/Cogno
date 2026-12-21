//! The system wants to end Cogno: the user logs out, restarts or shuts down,
//! or picks Quit in the Dock. Left alone, Cogno would be gone without saving;
//! each system announces it in its own way (ARCHITECTURE.md 2.6).

use tauri::{AppHandle, Manager};

use crate::commands::window::QuitState;

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
pub use linux::manage;
#[cfg(target_os = "macos")]
pub use macos::manage;
#[cfg(windows)]
pub use windows::manage;

/// Has all windows save and waits for them. The end can still be called off,
/// so nothing is taken for ended yet. Not for the main thread: the
/// windows need it to answer.
fn save(app: &AppHandle) {
    log::info!(target: "window", "quit: the session ends, saving");
    tauri::async_runtime::block_on(app.state::<QuitState>().save(app, "save"));
}
