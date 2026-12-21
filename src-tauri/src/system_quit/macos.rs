//! macOS asks an app before it ends it (`applicationShouldTerminate:`). tao
//! leaves the question unanswered, which counts as yes; Cogno answers it here.

use std::sync::OnceLock;

use objc2::ffi::class_addMethod;
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
use objc2::{msg_send, sel, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSApplicationTerminateReply};
use objc2_foundation::{NSAppleEventDescriptor, NSAppleEventManager};
use tauri::{AppHandle, Manager};

use crate::commands::window::{quit, QuitState};

/// Says why the system quits an app (`kAEQuitReason`). Only there when the
/// session ends, not for Quit in the Dock.
const QUIT_REASON: u32 = u32::from_be_bytes(*b"why?");

/// `applicationShouldTerminate:` of an app's delegate.
type ShouldTerminate =
    extern "C-unwind" fn(&AnyObject, Sel, *mut AnyObject) -> NSApplicationTerminateReply;

/// The question comes without anything of ours.
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Answers the system's question from now on. The app's delegate is tao's and
/// has no answer of its own; it gets this one.
pub fn manage(app: &AppHandle) {
    let Some(main_thread) = MainThreadMarker::new() else {
        log::error!(target: "window", "quit: not on the main thread, the system ends Cogno unasked");
        return;
    };
    let application = NSApplication::sharedApplication(main_thread);
    let Some(delegate) = application.delegate() else {
        log::error!(target: "window", "quit: no delegate, the system ends Cogno unasked");
        return;
    };
    let _ = APP.set(app.clone());

    let class: *const AnyClass = AsRef::<AnyObject>::as_ref(&*delegate).class();
    // SAFETY: the function has the signature the types describe: it returns an
    // NSUInteger (Q) and takes the delegate (@), the selector (:) and the
    // application (@). The class lives as long as the process.
    let added = unsafe {
        class_addMethod(
            class.cast_mut(),
            sel!(applicationShouldTerminate:),
            std::mem::transmute::<ShouldTerminate, Imp>(should_terminate),
            c"Q@:@".as_ptr(),
        )
    };
    if !added.as_bool() {
        log::error!(target: "window", "quit: the delegate has an answer already, the system may end Cogno unasked");
    }
}

extern "C-unwind" fn should_terminate(
    _delegate: &AnyObject,
    _selector: Sel,
    _application: *mut AnyObject,
) -> NSApplicationTerminateReply {
    let Some(app) = APP.get().cloned() else {
        return NSApplicationTerminateReply::TerminateNow;
    };

    let session_ends = session_ends();
    log::info!(target: "window", "quit: asked by the system, the session ends: {session_ends}");
    if session_ends {
        // Saves without asking: a no would call off the user's logout.
        tauri::async_runtime::spawn(async move {
            app.state::<QuitState>().save(&app).await;
            if let Err(error) = app.run_on_main_thread(terminate) {
                log::error!(target: "window", "quit: cannot answer the system: {error}");
            }
        });
        return NSApplicationTerminateReply::TerminateLater;
    }

    // Not now: Cogno quits by itself once the user agreed and all is saved.
    tauri::async_runtime::spawn(async move {
        quit(&app, &app.state::<QuitState>()).await;
    });
    NSApplicationTerminateReply::TerminateCancel
}

/// Whether the system quits every app, to log out, restart or shut down.
fn session_ends() -> bool {
    let Some(event) = NSAppleEventManager::sharedAppleEventManager().currentAppleEvent() else {
        return false;
    };
    // objc2 has this method only together with all of Core Services.
    // SAFETY: it takes the four letters of the attribute and returns its
    // descriptor, or nil.
    let reason: Option<Retained<NSAppleEventDescriptor>> =
        unsafe { msg_send![&*event, attributeDescriptorForKeyword: QUIT_REASON] };
    reason.is_some()
}

/// The answer to a question left open with `TerminateLater`.
fn terminate() {
    if let Some(main_thread) = MainThreadMarker::new() {
        NSApplication::sharedApplication(main_thread).replyToApplicationShouldTerminate(true);
    }
}
