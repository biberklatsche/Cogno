//! The paths windows of this app watch on a host (`Request::WatchPath`):
//! which channel hears what changed under which watch.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use cogno_host::protocol::{WatchId, WindowLabel};
use cogno_host::sync::lock;
use tauri::ipc::Channel;

struct Watching {
    window: WindowLabel,
    /// The host that watches; `None` for this machine's.
    host: Option<String>,
    /// The connection the watch was asked over.
    connection: u64,
    channel: Channel<()>,
}

#[derive(Default)]
pub struct PathWatches {
    next: AtomicU64,
    open: Mutex<HashMap<WatchId, Watching>>,
}

impl PathWatches {
    /// A watch `window` asked of `host` over `connection`, heard on `channel`.
    pub fn open(
        &self,
        window: WindowLabel,
        host: Option<String>,
        connection: u64,
        channel: Channel<()>,
    ) -> WatchId {
        let watch = WatchId(self.next.fetch_add(1, Ordering::Relaxed));
        lock(&self.open).insert(
            watch,
            Watching {
                window,
                host,
                connection,
                channel,
            },
        );
        watch
    }

    /// `host` says something changed under `watch`. A host is heard only
    /// about the watches asked of it.
    pub fn changed(&self, host: Option<&str>, watch: WatchId) {
        let open = lock(&self.open);
        if let Some(watching) = open.get(&watch).filter(|w| w.host.as_deref() == host) {
            let _ = watching.channel.send(());
        }
    }

    /// The watch is over: the host and the connection it was asked over.
    pub fn close(&self, watch: WatchId) -> Option<(Option<String>, u64)> {
        let watching = lock(&self.open).remove(&watch)?;
        Some((watching.host, watching.connection))
    }

    pub fn is_open(&self, watch: WatchId) -> bool {
        lock(&self.open).contains_key(&watch)
    }

    /// `window` is gone: the watches it had open.
    pub fn of_window(&self, window: &str) -> Vec<WatchId> {
        lock(&self.open)
            .iter()
            .filter(|(_, watching)| watching.window == window)
            .map(|(watch, _)| *watch)
            .collect()
    }

    /// `connection` ended: nothing comes under its watches any more.
    pub fn drain_connection(&self, connection: u64) {
        lock(&self.open).retain(|_, watching| watching.connection != connection);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_that_closes_leaves_only_the_watches_of_the_others() {
        let watches = PathWatches::default();
        let open = |window: &str, host: Option<&str>| {
            watches.open(
                window.into(),
                host.map(Into::into),
                7,
                Channel::new(|_| Ok(())),
            )
        };
        let here = open("main", None);
        let there = open("main", Some("office"));
        let other = open("second", None);

        let mut of_main = watches.of_window("main");
        of_main.sort_by_key(|watch| watch.0);
        assert_eq!(of_main, vec![here, there]);
        assert_eq!(watches.close(there), Some((Some("office".into()), 7)));
        assert!(!watches.is_open(there));
        assert!(watches.is_open(other));
    }
}
