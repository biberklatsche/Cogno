//! Windows asks every top-level window before the session ends
//! (`WM_QUERYENDSESSION`) and ends it once all have answered. tao then ends
//! the process at once, so Cogno saves while it is asked. An invisible window
//! on a thread of its own is asked for it: the main thread stays free for the
//! windows that save.

use std::ptr::{null, null_mut};
use std::sync::OnceLock;

use tauri::AppHandle;
use winapi::shared::minwindef::{LPARAM, LRESULT, TRUE, UINT, WPARAM};
use winapi::shared::windef::HWND;
use winapi::um::libloaderapi::GetModuleHandleW;
use winapi::um::winuser::{
    CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, RegisterClassW, MSG, WM_CLOSE,
    WM_QUERYENDSESSION, WNDCLASSW, WS_POPUP,
};

/// What the window does when it is asked.
static SAVE: OnceLock<Box<dyn Fn() + Send + Sync>> = OnceLock::new();

pub fn manage(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if open_window(move || super::save(&app)).is_none() {
            log::error!(
                target: "window",
                "quit: the end of the session goes unnoticed: {}",
                std::io::Error::last_os_error()
            );
            return;
        }
        answer_messages();
    });
}

/// Opens the window that is asked. It belongs to the calling thread, which
/// has to answer its messages.
fn open_window(save: impl Fn() + Send + Sync + 'static) -> Option<HWND> {
    let _ = SAVE.set(Box::new(save));
    let class_name: Vec<u16> = "Cogno Session End\0".encode_utf16().collect();
    // SAFETY: the name is null-terminated and outlives both calls, and
    // `answer` lives as long as the process.
    let window = unsafe {
        let instance = GetModuleHandleW(null());
        let class = WNDCLASSW {
            lpfnWndProc: Some(answer),
            hInstance: instance,
            lpszClassName: class_name.as_ptr(),
            ..std::mem::zeroed()
        };
        RegisterClassW(&class);
        // Without a parent: a message-only window would not be asked.
        CreateWindowExW(
            0,
            class_name.as_ptr(),
            null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            null_mut(),
            null_mut(),
            instance,
            null_mut(),
        )
    };
    (!window.is_null()).then_some(window)
}

fn answer_messages() {
    // SAFETY: `message` is a plain struct that GetMessageW fills.
    unsafe {
        let mut message: MSG = std::mem::zeroed();
        while GetMessageW(&mut message, null_mut(), 0, 0) > 0 {
            DispatchMessageW(&message);
        }
    }
}

unsafe extern "system" fn answer(
    window: HWND,
    message: UINT,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if message == WM_QUERYENDSESSION {
        if let Some(save) = SAVE.get() {
            save();
        }
        // Never a no: it would call off the user's logout.
        return TRUE as LRESULT;
    }
    if message == WM_CLOSE {
        // Sent to every window when Cogno is asked to close. This one stays:
        // Cogno may go on.
        return 0;
    }
    // SAFETY: passes on what Windows gave.
    unsafe { DefWindowProcW(window, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::channel;
    use winapi::um::winuser::{GetAncestor, GetDesktopWindow, SendMessageW, GA_PARENT};

    #[test]
    fn saves_before_it_agrees_to_the_end_of_the_session() {
        let (opened, window) = channel();
        let (saved, saves) = channel();
        std::thread::spawn(move || {
            let window = open_window(move || saved.send(()).unwrap()).unwrap();
            opened.send(window as usize).unwrap();
            answer_messages();
        });
        let window = window.recv().unwrap() as HWND;

        // SAFETY: the window lives as long as its thread.
        unsafe {
            assert_eq!(GetAncestor(window, GA_PARENT), GetDesktopWindow());
            SendMessageW(window, WM_CLOSE, 0, 0);
            assert_eq!(SendMessageW(window, WM_QUERYENDSESSION, 0, 0), 1);
        }
        assert!(saves.try_recv().is_ok());
    }
}
