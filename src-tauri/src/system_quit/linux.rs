//! Linux announces the end of a session over D-Bus: the desktop portal a
//! logout, logind a restart or a shutdown. Both wait a moment for Cogno to
//! save. A desktop that offers neither ends Cogno unasked.

use std::collections::HashMap;

use tauri::AppHandle;
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{OwnedFd, OwnedObjectPath, OwnedValue, Value};

/// The portal's `session-state` when a logout waits for the apps.
const QUERY_END: u32 = 2;

pub fn manage(app: &AppHandle) {
    let logout = app.clone();
    watch("logout", move || {
        save_at_logout(&Connection::session()?, || super::save(&logout))
    });
    let shutdown = app.clone();
    watch("shutdown", move || {
        save_at_shutdown(&Connection::system()?, || super::save(&shutdown))
    });
}

fn watch(what: &'static str, run: impl FnOnce() -> zbus::Result<()> + Send + 'static) {
    std::thread::spawn(move || {
        if let Err(error) = run() {
            log::warn!(target: "window", "quit: a {what} goes unnoticed: {error}");
        }
    });
}

/// Saves whenever the desktop asks whether the session may end. Returns only
/// when the connection is gone.
fn save_at_logout(bus: &Connection, save: impl Fn()) -> zbus::Result<()> {
    let portal = Proxy::new(
        bus,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.Inhibit",
    )?;
    let changes = portal.receive_signal("StateChanged")?;
    monitor(&portal)?;
    // A portal that starts again knows nothing of the monitor.
    let restarted = portal.clone();
    let owners = portal.receive_owner_changed()?;
    std::thread::spawn(move || {
        for owner in owners {
            if owner.is_some() {
                if let Err(error) = monitor(&restarted) {
                    log::warn!(target: "window", "quit: a logout goes unnoticed: {error}");
                }
            }
        }
    });

    for change in changes {
        let body = change.body();
        let (session, state): (OwnedObjectPath, HashMap<String, OwnedValue>) =
            body.deserialize()?;
        let session_state = state
            .get("session-state")
            .and_then(|state| u32::try_from(state).ok());
        if session_state == Some(QUERY_END) {
            save();
            // Unanswered, the portal goes on by itself after a second.
            if let Err(error) = portal.call::<_, _, ()>("QueryEndResponse", &(session,)) {
                log::warn!(target: "window", "quit: cannot answer the portal: {error}");
            }
        }
    }
    Ok(())
}

/// Asks the portal to announce changes of the session.
fn monitor(portal: &Proxy) -> zbus::Result<()> {
    let options = HashMap::from([("session_handle_token", Value::from("cogno"))]);
    let _: OwnedObjectPath = portal.call("CreateMonitor", &("", options))?;
    Ok(())
}

/// Holds a shutdown up until everything is saved. Returns only when the
/// connection is gone.
fn save_at_shutdown(bus: &Connection, save: impl Fn()) -> zbus::Result<()> {
    let logind = Proxy::new(
        bus,
        "org.freedesktop.login1",
        "/org/freedesktop/login1",
        "org.freedesktop.login1.Manager",
    )?;
    let announcements = logind.receive_signal("PrepareForShutdown")?;
    // The shutdown waits while this file is open.
    let hold = || -> zbus::Result<OwnedFd> {
        logind.call(
            "Inhibit",
            &("shutdown", "Cogno", "Saves the open sessions", "delay"),
        )
    };
    let mut held = Some(hold()?);

    for announcement in announcements {
        let starts: bool = announcement.body().deserialize()?;
        if starts {
            save();
            held = None;
        } else if held.is_none() {
            // Called off; the next one waits again.
            held = Some(hold()?);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::os::unix::net::UnixStream;
    use std::sync::mpsc::{channel, Sender};
    use std::time::Duration;
    use zbus::blocking::connection::Builder;
    use zbus::object_server::Interface;
    use zbus::zvariant::ObjectPath;

    const TIMEOUT: Duration = Duration::from_secs(5);

    /// Cogno's connection and the one of a service that answers it.
    fn connect(path: &'static str, service: impl Interface) -> (Connection, Connection) {
        let (ours, theirs) = UnixStream::pair().unwrap();
        let serving = std::thread::spawn(move || {
            Builder::unix_stream(theirs)
                .server(zbus::Guid::generate())
                .unwrap()
                .p2p()
                .serve_at(path, service)
                .unwrap()
                .build()
                .unwrap()
        });
        let bus = Builder::unix_stream(ours).p2p().build().unwrap();
        (bus, serving.join().unwrap())
    }

    const PORTAL: &str = "/org/freedesktop/portal/desktop";
    const SESSION: &str = "/org/freedesktop/portal/desktop/session/1/cogno";

    struct Portal(Sender<String>);

    #[zbus::interface(name = "org.freedesktop.portal.Inhibit")]
    impl Portal {
        fn create_monitor(
            &self,
            _window: &str,
            options: HashMap<String, OwnedValue>,
        ) -> OwnedObjectPath {
            assert!(options.contains_key("session_handle_token"));
            self.0.send("watched".into()).unwrap();
            ObjectPath::try_from("/request").unwrap().into()
        }

        fn query_end_response(&self, session: ObjectPath<'_>) {
            self.0.send(format!("answered {session}")).unwrap();
        }
    }

    #[test]
    fn saves_before_it_answers_a_logout() {
        let (events, seen) = channel();
        let (bus, portal) = connect(PORTAL, Portal(events.clone()));
        std::thread::spawn(move || save_at_logout(&bus, || events.send("saved".into()).unwrap()));
        assert_eq!(seen.recv_timeout(TIMEOUT).unwrap(), "watched");

        for session_state in [1u32, QUERY_END, 3] {
            portal
                .emit_signal(
                    None::<&str>,
                    PORTAL,
                    "org.freedesktop.portal.Inhibit",
                    "StateChanged",
                    &(
                        ObjectPath::try_from(SESSION).unwrap(),
                        HashMap::from([("session-state", Value::from(session_state))]),
                    ),
                )
                .unwrap();
        }

        assert_eq!(seen.recv_timeout(TIMEOUT).unwrap(), "saved");
        assert_eq!(
            seen.recv_timeout(TIMEOUT).unwrap(),
            format!("answered {SESSION}")
        );
        assert!(seen.recv_timeout(Duration::from_millis(200)).is_err());
    }

    #[test]
    fn asks_a_portal_that_starts_again() {
        let (events, seen) = channel();
        let (bus, portal) = connect(PORTAL, Portal(events));
        std::thread::spawn(move || save_at_logout(&bus, || ()));
        assert_eq!(seen.recv_timeout(TIMEOUT).unwrap(), "watched");

        // As the bus says it; a peer's own signals name no sender.
        let restarted = zbus::Message::signal(
            "/org/freedesktop/DBus",
            "org.freedesktop.DBus",
            "NameOwnerChanged",
        )
        .and_then(|signal| signal.sender("org.freedesktop.DBus"))
        .and_then(|signal| signal.build(&("org.freedesktop.portal.Desktop", "", ":1.2")))
        .unwrap();
        // Said until it is heard: nothing tells when Cogno listens.
        let asked_again = (0..50).any(|_| {
            zbus::block_on(portal.inner().send(&restarted)).unwrap();
            seen.recv_timeout(TIMEOUT / 50).is_ok()
        });
        assert!(asked_again);
    }

    const LOGIND: &str = "/org/freedesktop/login1";

    struct Logind(Sender<UnixStream>);

    #[zbus::interface(name = "org.freedesktop.login1.Manager")]
    impl Logind {
        fn inhibit(&self, what: &str, _who: &str, _why: &str, mode: &str) -> OwnedFd {
            assert_eq!((what, mode), ("shutdown", "delay"));
            let (held, watched) = UnixStream::pair().unwrap();
            watched.set_read_timeout(Some(TIMEOUT)).unwrap();
            self.0.send(watched).unwrap();
            std::os::fd::OwnedFd::from(held).into()
        }
    }

    #[test]
    fn holds_a_shutdown_up_until_all_is_saved() {
        let (holds, held) = channel();
        let (saves, saved) = channel();
        let (go_on, wait) = channel::<()>();
        let (bus, logind) = connect(LOGIND, Logind(holds));
        std::thread::spawn(move || {
            save_at_shutdown(&bus, || {
                saves.send(()).unwrap();
                wait.recv().unwrap();
            })
        });
        let announce = |starts: bool| {
            logind
                .emit_signal(
                    None::<&str>,
                    LOGIND,
                    "org.freedesktop.login1.Manager",
                    "PrepareForShutdown",
                    &(starts,),
                )
                .unwrap()
        };

        let mut first = held.recv_timeout(TIMEOUT).unwrap();
        announce(true);
        saved.recv_timeout(TIMEOUT).unwrap();
        first.set_nonblocking(true).unwrap();
        let still_held = first.read(&mut [0]).unwrap_err();
        assert_eq!(still_held.kind(), std::io::ErrorKind::WouldBlock);

        first.set_nonblocking(false).unwrap();
        go_on.send(()).unwrap();
        assert_eq!(first.read(&mut [0]).unwrap(), 0, "released");

        // Called off: the next shutdown waits again.
        announce(false);
        held.recv_timeout(TIMEOUT).unwrap();
    }
}
