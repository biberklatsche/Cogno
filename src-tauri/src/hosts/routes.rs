//! Which host each terminal of this app runs on, through which connection,
//! for which window, and under which output stream. A request about a
//! terminal finds its host here, so the webview never has to name it.

use std::collections::HashMap;
use std::sync::Mutex;

use cogno_host::protocol::{HostError, StreamId, TerminalId, WindowLabel};
use cogno_host::sync::lock;

use crate::command_error::{AppErrorCode, CommandError, CommandResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Route {
    /// The host on another machine; `None` for this machine's.
    pub host: Option<String>,
    /// The connection it came through (`HostConnection::id`): it ends with
    /// that one, not with a newer connection to the same host.
    pub connection: u64,
    /// The window that spawned or attached it: where its messages and its
    /// end go.
    pub window: WindowLabel,
    pub stream: StreamId,
}

#[derive(Default)]
pub struct TerminalRoutes(
    Mutex<HashMap<TerminalId, Route>>,
    /// The terminals of this machine a window lost to another Cogno: its
    /// pane stays, and says so. Until the terminal is routed again or ends.
    Mutex<HashMap<TerminalId, WindowLabel>>,
);

impl TerminalRoutes {
    /// Routes `terminal_id` before its request goes out: the shell's first
    /// output and its end can overtake the reply. Unless committed, the
    /// route is taken back when the returned guard goes, and what routed the
    /// id before (a shell that already runs under it) does again.
    ///
    /// Not an id that routes to another host: every host makes up its own
    /// ids, and one that names a terminal of another under its id takes
    /// nothing from it.
    pub fn register(
        &self,
        terminal_id: &TerminalId,
        route: Route,
    ) -> CommandResult<PendingRoute<'_>> {
        let mut routes = lock(&self.0);
        if routes
            .get(terminal_id)
            .is_some_and(|routed| routed.host != route.host)
        {
            return Err(CommandError::new(
                AppErrorCode::UnexpectedReply,
                "A terminal of another machine has this id here",
            ));
        }
        lock(&self.1).remove(terminal_id);
        let previous = routes.insert(terminal_id.clone(), route);
        Ok(PendingRoute {
            routes: self,
            terminal_id: terminal_id.clone(),
            previous: Some(previous),
        })
    }

    /// The route of a terminal of `window`: a window that lost the terminal
    /// to another one reaches it no more.
    pub fn of_window(&self, terminal_id: &str, window: &str) -> CommandResult<Route> {
        lock(&self.0)
            .get(terminal_id)
            .filter(|route| route.window == window)
            .cloned()
            .ok_or_else(|| HostError::session_not_found(terminal_id).into())
    }

    /// Whether `window` is the one that shows the terminal.
    pub fn is_of_window(&self, terminal_id: &str, window: &str) -> bool {
        lock(&self.0)
            .get(terminal_id)
            .is_some_and(|route| route.window == window)
    }

    pub fn window_of(&self, terminal_id: &str) -> Option<WindowLabel> {
        lock(&self.0)
            .get(terminal_id)
            .map(|route| route.window.clone())
    }

    /// The window with the terminal's pane: the one that shows it, or the
    /// one that lost a terminal of this machine to another Cogno.
    pub fn pane_window(&self, terminal_id: &str) -> Option<WindowLabel> {
        self.window_of(terminal_id)
            .or_else(|| lock(&self.1).get(terminal_id).cloned())
    }

    /// Whether `host` (this machine's when `None`) may report about the
    /// terminal: not about one that came through another host, nor about one
    /// of this machine a window lost to another Cogno. One without a route
    /// may have been its own.
    pub fn may_report(&self, host: Option<&str>, terminal_id: &str) -> bool {
        if let Some(route) = lock(&self.0).get(terminal_id) {
            return route.host.as_deref() == host;
        }
        host.is_none() || !lock(&self.1).contains_key(terminal_id)
    }

    pub fn remove(&self, terminal_id: &str) -> Option<Route> {
        lock(&self.1).remove(terminal_id);
        lock(&self.0).remove(terminal_id)
    }

    /// Takes out the terminal if it came through `host` (this machine's
    /// when `None`): what one host says ended is no other host's terminal.
    pub fn remove_of_host(&self, terminal_id: &str, host: Option<&str>) -> Option<Route> {
        let mut routes = lock(&self.0);
        if routes
            .get(terminal_id)
            .is_none_or(|route| route.host.as_deref() != host)
        {
            return None;
        }
        lock(&self.1).remove(terminal_id);
        routes.remove(terminal_id)
    }

    /// The window lost the terminal to another Cogno. That other one may be
    /// a window of this very app, which has routed it to itself by then: its
    /// route stays. A terminal of this machine keeps its pane there.
    pub fn lost_to_another(&self, terminal_id: &str, window: &str) {
        if let Some(Route { host: None, .. }) = self.remove_of_window(terminal_id, window) {
            lock(&self.1).insert(terminal_id.to_string(), window.to_string());
        }
    }

    /// The window's pane of the terminal is gone for good, whoever shows it.
    pub fn pane_closed(&self, terminal_id: &str, window: &str) {
        self.remove_of_window(terminal_id, window);
        let mut lost = lock(&self.1);
        if lost
            .get(terminal_id)
            .is_some_and(|lost_by| lost_by == window)
        {
            lost.remove(terminal_id);
        }
    }

    fn remove_of_window(&self, terminal_id: &str, window: &str) -> Option<Route> {
        let mut routes = lock(&self.0);
        if routes
            .get(terminal_id)
            .is_none_or(|route| route.window != window)
        {
            return None;
        }
        routes.remove(terminal_id)
    }

    /// Takes out every terminal that came through `connection`.
    pub fn drain_connection(&self, connection: u64) -> Vec<(TerminalId, Route)> {
        lock(&self.0)
            .extract_if(|_, route| route.connection == connection)
            .collect()
    }

    /// Takes out every terminal of `window`.
    pub fn drain_window(&self, window: &str) -> Vec<Route> {
        lock(&self.1).retain(|_, lost_by| lost_by != window);
        lock(&self.0)
            .extract_if(|_, route| route.window == window)
            .map(|(_, route)| route)
            .collect()
    }
}

/// A route whose request is still on its way (`TerminalRoutes::register`).
pub struct PendingRoute<'a> {
    routes: &'a TerminalRoutes,
    terminal_id: TerminalId,
    /// What routed the id before; `None` once committed.
    previous: Option<Option<Route>>,
}

impl PendingRoute<'_> {
    /// The request went through: the route stays.
    pub fn commit(mut self) {
        self.previous = None;
    }
}

impl Drop for PendingRoute<'_> {
    fn drop(&mut self) {
        let Some(previous) = self.previous.take() else {
            return;
        };
        let mut routes = lock(&self.routes.0);
        match previous {
            Some(previous) => routes.insert(self.terminal_id.clone(), previous),
            None => routes.remove(&self.terminal_id),
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn route(window: &str, stream: u64) -> Route {
        Route {
            host: None,
            connection: 1,
            window: window.to_string(),
            stream: StreamId(stream),
        }
    }

    fn routed_to(window: &str) -> TerminalRoutes {
        let routes = TerminalRoutes::default();
        routes
            .register(&"t1".to_string(), route(window, 1))
            .unwrap()
            .commit();
        routes
    }

    #[test]
    fn a_window_that_lost_its_terminal_is_no_longer_where_requests_go() {
        let routes = routed_to("main");

        routes.lost_to_another("t1", "main");

        assert!(routes.of_window("t1", "main").is_err());
    }

    #[test]
    fn a_window_that_lost_a_terminal_of_this_machine_keeps_its_pane_until_it_is_routed_again() {
        let routes = routed_to("main");

        routes.lost_to_another("t1", "main");
        assert_eq!(routes.pane_window("t1").as_deref(), Some("main"));

        routes
            .register(&"t1".to_string(), route("window-2", 2))
            .unwrap()
            .commit();
        assert_eq!(routes.pane_window("t1").as_deref(), Some("window-2"));
        routes.remove("t1");
        assert_eq!(routes.pane_window("t1"), None);
    }

    #[test]
    fn a_closed_pane_is_no_window_s_any_more_also_after_it_was_lost() {
        let routes = routed_to("main");
        routes.pane_closed("t1", "main");
        assert_eq!(routes.pane_window("t1"), None);

        let routes = routed_to("main");
        routes.lost_to_another("t1", "main");
        routes.pane_closed("t1", "main");
        assert_eq!(routes.pane_window("t1"), None);
    }

    #[test]
    fn the_window_of_this_app_that_took_a_terminal_over_keeps_it() {
        // The other window attached first; then the old one hears of it.
        let routes = routed_to("window-2");

        routes.lost_to_another("t1", "main");

        assert_eq!(routes.window_of("t1").as_deref(), Some("window-2"));
    }

    #[test]
    fn a_host_reports_about_no_terminal_of_another_one() {
        let routes = routed_to("main");
        let borrowed = Route {
            host: Some("office".to_string()),
            ..route("main", 2)
        };
        routes
            .register(&"t2".to_string(), borrowed)
            .unwrap()
            .commit();

        assert!(routes.may_report(None, "t1"));
        assert!(!routes.may_report(Some("office"), "t1"));
        assert!(routes.may_report(Some("office"), "t2"));
        assert!(!routes.may_report(Some("other"), "t2"));
        assert!(!routes.may_report(None, "t2"));

        // Lost to another Cogno, it is still this machine's alone to speak of.
        routes.lost_to_another("t1", "main");
        assert!(routes.may_report(None, "t1"));
        assert!(!routes.may_report(Some("office"), "t1"));
    }

    #[test]
    fn a_route_whose_request_failed_gives_way_to_the_one_before() {
        let routes = routed_to("main");

        // A start under the same id that the host turned down.
        drop(
            routes
                .register(&"t1".to_string(), route("main", 2))
                .unwrap(),
        );
        assert_eq!(routes.of_window("t1", "main").unwrap().stream, StreamId(1));

        // A first route that failed leaves nothing behind.
        drop(
            routes
                .register(&"t2".to_string(), route("main", 3))
                .unwrap(),
        );
        assert_eq!(routes.window_of("t2"), None);
    }

    #[test]
    fn a_host_takes_no_terminal_of_another_host_by_naming_its_id() {
        let routes = routed_to("main");
        let of_the_office = Route {
            host: Some("office".into()),
            ..route("main", 2)
        };

        // Neither by opening one under the id ...
        assert!(routes.register(&"t1".to_string(), of_the_office).is_err());
        // ... nor by saying that it ended.
        assert_eq!(routes.remove_of_host("t1", Some("office")), None);
        assert_eq!(routes.of_window("t1", "main").unwrap().stream, StreamId(1));

        assert!(routes.remove_of_host("t1", None).is_some());
        assert_eq!(routes.window_of("t1"), None);
    }
}
