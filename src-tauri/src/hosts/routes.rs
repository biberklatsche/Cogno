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
    /// What each route whose request is still on its way took the place of,
    /// by that route's stream. Locked only while the routes are.
    Mutex<HashMap<StreamId, Option<Route>>>,
    /// The terminals a window reads along while another Cogno shows them, by
    /// the stream they come under. Nothing is typed or sized through these.
    Mutex<HashMap<StreamId, (TerminalId, Route)>>,
);

impl TerminalRoutes {
    /// Routes `terminal_id` before its request goes out: the shell's first
    /// output and its end can overtake the reply. Unless committed, the
    /// route is taken back when the returned guard goes, and what routed the
    /// id before (a shell that already runs under it) does again. A route
    /// registered after it for the same id is not touched by that: two
    /// windows can ask for one terminal at the same time.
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
        let stream = route.stream;
        let previous = routes.insert(terminal_id.clone(), route);
        lock(&self.2).insert(stream, previous);
        Ok(PendingRoute {
            routes: self,
            terminal_id: terminal_id.clone(),
            stream,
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
    /// What the window read it along under is returned.
    pub fn pane_closed(&self, terminal_id: &str, window: &str) -> Option<Route> {
        self.remove_of_window(terminal_id, window);
        let watched = take_watch(&mut lock(&self.3), |id, watch| {
            id == terminal_id && watch.window == window
        })
        .map(|(_, watch)| watch);
        let mut lost = lock(&self.1);
        if lost
            .get(terminal_id)
            .is_some_and(|lost_by| lost_by == window)
        {
            lost.remove(terminal_id);
        }
        watched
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

    /// `route.window` reads along `terminal_id` under `route.stream`, in
    /// place of what it read it along under before, which is returned. Not
    /// in place of a later stream: one of an earlier watch only overtook it
    /// on its way (`WatchedLater`).
    pub fn watch(
        &self,
        terminal_id: &TerminalId,
        route: Route,
    ) -> Result<Option<Route>, WatchedLater> {
        let mut watches = lock(&self.3);
        let is_of_window =
            |id: &str, watch: &Route| id == terminal_id && watch.window == route.window;
        if watches
            .iter()
            .any(|(stream, (id, watch))| is_of_window(id, watch) && *stream > route.stream)
        {
            return Err(WatchedLater);
        }
        let before = take_watch(&mut watches, is_of_window);
        watches.insert(route.stream, (terminal_id.clone(), route));
        Ok(before.map(|(_, before)| before))
    }

    /// What `window` reads `terminal_id` along under, if it does.
    pub fn watch_of_window(&self, terminal_id: &str, window: &str) -> Option<Route> {
        lock(&self.3)
            .values()
            .find(|(id, watch)| id == terminal_id && watch.window == window)
            .map(|(_, watch)| watch.clone())
    }

    /// The window reads along under `stream` no more, if it did: the
    /// terminal and the route it read it along by.
    pub fn end_watch(&self, stream: StreamId) -> Option<(TerminalId, Route)> {
        lock(&self.3).remove(&stream)
    }

    /// Like `end_watch`, only for a stream of `host`: another host's stream
    /// of that number is not its to end.
    pub fn end_watch_of(
        &self,
        host: Option<&str>,
        stream: StreamId,
    ) -> Option<(TerminalId, Route)> {
        let mut watches = lock(&self.3);
        let of_host = watches
            .get(&stream)
            .is_some_and(|(_, watch)| watch.host.as_deref() == host);
        if of_host {
            watches.remove(&stream)
        } else {
            None
        }
    }

    /// Takes out what is read along through `connection`, or by `window`.
    pub fn drain_watches(&self, ends: impl Fn(&Route) -> bool) -> Vec<(TerminalId, Route)> {
        lock(&self.3)
            .extract_if(|_, (_, watch)| ends(watch))
            .map(|(_, watch)| watch)
            .collect()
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

/// The window reads the terminal along under a later stream already.
#[derive(Debug)]
pub struct WatchedLater;

fn take_watch(
    watches: &mut HashMap<StreamId, (TerminalId, Route)>,
    is: impl Fn(&str, &Route) -> bool,
) -> Option<(TerminalId, Route)> {
    let stream = *watches.iter().find(|(_, (id, watch))| is(id, watch))?.0;
    watches.remove(&stream)
}

/// A route whose request is still on its way (`TerminalRoutes::register`).
pub struct PendingRoute<'a> {
    routes: &'a TerminalRoutes,
    terminal_id: TerminalId,
    stream: StreamId,
}

impl PendingRoute<'_> {
    /// The request went through: the route stays.
    pub fn commit(self) {
        let _routes = lock(&self.routes.0);
        lock(&self.routes.2).remove(&self.stream);
    }
}

impl Drop for PendingRoute<'_> {
    fn drop(&mut self) {
        let mut routes = lock(&self.routes.0);
        let mut pending = lock(&self.routes.2);
        // Committed: nothing to take back.
        let Some(previous) = pending.remove(&self.stream) else {
            return;
        };
        let routed = routes.get(&self.terminal_id).map(|route| route.stream);
        if routed == Some(self.stream) {
            match previous {
                Some(previous) => routes.insert(self.terminal_id.clone(), previous),
                None => routes.remove(&self.terminal_id),
            };
            return;
        }
        // A later request took this route's place and would bring it back
        // should it fail too: it gets what this one took the place of.
        for replaced in pending.values_mut() {
            if replaced.as_ref().map(|route| route.stream) == Some(self.stream) {
                *replaced = previous;
                return;
            }
        }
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
    fn a_window_that_reads_along_is_no_route_for_requests() {
        let routes = routed_to("second");

        assert!(routes
            .watch(&"t1".to_string(), route("main", 2))
            .unwrap()
            .is_none());

        assert!(routes.of_window("t1", "main").is_err());
        assert_eq!(
            routes.watch_of_window("t1", "main").unwrap().stream,
            StreamId(2)
        );
    }

    #[test]
    fn a_window_reads_a_terminal_along_under_its_newest_stream_only() {
        let routes = TerminalRoutes::default();
        routes.watch(&"t1".to_string(), route("main", 2)).unwrap();

        let before = routes.watch(&"t1".to_string(), route("main", 3)).unwrap();

        assert_eq!(before.unwrap().stream, StreamId(2));
        assert!(routes.end_watch(StreamId(2)).is_none());
        assert_eq!(
            routes.watch_of_window("t1", "main").unwrap().stream,
            StreamId(3)
        );
    }

    #[test]
    fn an_earlier_watch_that_comes_late_replaces_no_later_one() {
        let routes = TerminalRoutes::default();
        routes.watch(&"t1".to_string(), route("main", 3)).unwrap();

        assert!(routes.watch(&"t1".to_string(), route("main", 2)).is_err());

        assert!(routes.end_watch(StreamId(2)).is_none());
        assert_eq!(
            routes.watch_of_window("t1", "main").unwrap().stream,
            StreamId(3)
        );
    }

    #[test]
    fn closing_its_pane_or_window_ends_reading_along() {
        let routes = TerminalRoutes::default();
        routes.watch(&"t1".to_string(), route("main", 2)).unwrap();
        routes.watch(&"t2".to_string(), route("main", 3)).unwrap();

        assert_eq!(
            routes.pane_closed("t1", "main").unwrap().stream,
            StreamId(2)
        );
        let drained = routes.drain_watches(|watch| watch.window == "main");

        assert_eq!(drained.len(), 1);
        assert!(routes.watch_of_window("t2", "main").is_none());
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
    fn a_failed_request_takes_nothing_from_one_made_after_it() {
        let routes = routed_to("main");
        let id = "t1".to_string();

        // Two windows ask for the terminal at once; the first is turned down.
        let first = routes.register(&id, route("first", 2)).unwrap();
        let second = routes.register(&id, route("second", 3)).unwrap();
        drop(first);
        assert_eq!(routes.window_of("t1").as_deref(), Some("second"));
        second.commit();
        assert_eq!(
            routes.of_window("t1", "second").unwrap().stream,
            StreamId(3)
        );
    }

    #[test]
    fn two_failed_requests_leave_the_route_from_before_them() {
        let routes = routed_to("main");
        let id = "t1".to_string();

        let first = routes.register(&id, route("first", 2)).unwrap();
        let second = routes.register(&id, route("second", 3)).unwrap();
        drop(first);
        drop(second);
        assert_eq!(routes.of_window("t1", "main").unwrap().stream, StreamId(1));

        // Also the other way round.
        let first = routes.register(&id, route("first", 4)).unwrap();
        let second = routes.register(&id, route("second", 5)).unwrap();
        drop(second);
        drop(first);
        assert_eq!(routes.of_window("t1", "main").unwrap().stream, StreamId(1));
    }

    #[test]
    fn a_request_that_fails_after_an_earlier_one_went_through_gives_way_to_that_one() {
        let routes = routed_to("main");
        let id = "t1".to_string();

        let first = routes.register(&id, route("first", 2)).unwrap();
        let second = routes.register(&id, route("second", 3)).unwrap();
        first.commit();
        drop(second);
        assert_eq!(routes.of_window("t1", "first").unwrap().stream, StreamId(2));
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
