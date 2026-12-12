//! Cogno in the background, while the config asks for it
//! (`general.background`): it starts at login without a window, has an icon
//! in the tray, and keeps running when the last window closes, so paired
//! machines can still reach this machine.
//!
//! Off, Cogno is an ordinary app again: no tray, no start at login, and it
//! ends with its last window.

use std::sync::Mutex;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Manager};
use tauri_plugin_autostart::ManagerExt;

use crate::commands::window::{bring_to_front, has_visible_window, quit, QuitState};

/// The argument a start at login comes with: no window is shown.
pub const BACKGROUND_ARG: &str = "--background";

const OPEN_ITEM: &str = "background-open";
const QUIT_ITEM: &str = "background-quit";
/// Tauri holds the tray icon by this id until it is removed by it: dropping
/// the icon does not take it out of the tray.
const TRAY_ID: &str = "background";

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
    // Neither tray nor window: Cogno could not be reached, it shows one.
    if unreachable && !has_visible_window(&app, None) {
        bring_to_front(&app);
    }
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
