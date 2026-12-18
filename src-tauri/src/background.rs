//! Cogno in the background, while the config asks for it
//! (`general.background`): it starts at login without a window, has an icon
//! in the tray, and keeps running when the last window closes, so paired
//! machines can still reach this machine. That window is only hidden: its
//! shells run on, and opening Cogno shows it as it was.
//!
//! Off, Cogno is an ordinary app again: no tray, no start at login, and it
//! ends with its last window.

use std::sync::Mutex;
#[cfg(target_os = "macos")]
use std::time::Duration;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;

use crate::commands::window::{
    all_windows_visible, bring_to_front, has_visible_window, quit, sync_dock, QuitState,
};

/// The argument a start at login comes with: no window is shown.
pub const BACKGROUND_ARG: &str = "--background";

const OPEN_ITEM: &str = "background-open";
const QUIT_ITEM: &str = "background-quit";
/// Tauri holds the tray icon by this id until it is removed by it: dropping
/// the icon does not take it out of the tray.
const TRAY_ID: &str = "background";

/// How long macOS takes to leave full screen. A window hidden before that
/// leaves a black screen behind, and Tauri does not say when it is over.
#[cfg(target_os = "macos")]
const LEAVE_FULLSCREEN: Duration = Duration::from_secs(1);

/// Whether Cogno runs in the background: `None` until a window said what
/// the config wants, the first word, off too, is always carried out.
#[derive(Default)]
pub struct BackgroundState(Mutex<Option<bool>>);

impl BackgroundState {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<bool>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

pub fn manage(app: &AppHandle) {
    app.manage(BackgroundState::default());
}

/// Whether Cogno outlives its last window.
pub fn keeps_running(app: &AppHandle) -> bool {
    app.try_state::<BackgroundState>()
        .is_some_and(|state| *state.lock() == Some(true))
}

/// Whether Cogno runs in the background. Asked again with the same value,
/// nothing changes.
#[tauri::command]
pub fn background_set(app: AppHandle, state: tauri::State<'_, BackgroundState>, on: bool) {
    let unreachable = {
        let mut current = state.lock();
        if *current == Some(on) {
            return;
        }
        *current = Some(on);
        app.remove_tray_by_id(TRAY_ID);
        let tray_shown = on
            && build_tray(&app)
                .inspect_err(|error| log::warn!(target: "background", "Tray icon failed: {error}"))
                .is_ok();
        !tray_shown
    };
    start_at_login(&app, on);
    // Without the tray nothing leads back to a hidden window, also beside a
    // visible one, and without any window Cogno could not be reached.
    if unreachable && !all_windows_visible(&app) {
        bring_to_front(&app);
    }
}

/// Hides `window` instead of closing it, when it is the last one on the screen
/// and the tray leads back to it. False when it is to close for real.
#[tauri::command]
pub async fn background_hide_window(window: tauri::WebviewWindow) -> Result<bool, String> {
    let app = window.app_handle();
    let in_tray = || app.tray_by_id(TRAY_ID).is_some();
    if !in_tray() || has_visible_window(app, Some(window.label())) {
        return Ok(false);
    }
    #[cfg(target_os = "macos")]
    if window.is_fullscreen().unwrap_or(false) {
        window
            .set_fullscreen(false)
            .map_err(|error| error.to_string())?;
        tokio::time::sleep(LEAVE_FULLSCREEN).await;
        // Switched off meanwhile: nothing would lead back to the window.
        if !in_tray() {
            return Ok(false);
        }
    }
    window.hide().map_err(|error| error.to_string())?;
    sync_dock(app, Some(window.label()));
    Ok(true)
}

fn build_tray(app: &AppHandle) -> tauri::Result<TrayIcon> {
    let open_item = MenuItem::with_id(app, OPEN_ITEM, "Open Cogno", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, QUIT_ITEM, "Quit Cogno", true, None::<&str>)?;
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Cogno")
        .menu(&Menu::with_items(app, &[&open_item, &quit_item])?)
        .on_menu_event(|app, event| match event.id().as_ref() {
            OPEN_ITEM => bring_to_front(app),
            QUIT_ITEM => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    quit(&app, &app.state::<QuitState>()).await;
                });
            }
            _ => {}
        });
    // macOS: one colour like the other menu bar icons, painted to fit the
    // menu bar (template image). Elsewhere there is no such paint, the app
    // icon stays.
    if cfg!(target_os = "macos") {
        builder = builder
            .icon(tauri::include_image!("icons/tray.png"))
            .icon_as_template(true);
    } else if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    builder.build(app)
}

fn start_at_login(app: &AppHandle, on: bool) {
    let autolaunch = app.autolaunch();
    // Written again each time: it points at the app where it is now.
    let result = if on {
        autolaunch.enable()
    } else {
        autolaunch.disable()
    };
    if let Err(error) = result {
        log::warn!(target: "background", "Start at login could not be changed: {error}");
    }
}
