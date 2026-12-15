//! The paths windows of this app watch on a host (`Request::WatchPath`):
//! which channel hears what changed under which watch.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use cogno_host::protocol::WatchId;
use cogno_host::sync::lock;
use tauri::ipc::Channel;

struct Watching {
    /// The host that watches; `None` for this machine's.
    host: Option<String>,
    /// The connection the watch was asked over.
    connection: u64,
    channel: Channel<()>,
}

pub struct PathWatches {
    next: AtomicU64,
    open: Mutex<HashMap<WatchId, Watching>>,
}

impl Default for PathWatches {
    fn default() -> Self {
        Self {
            next: AtomicU64::new(1),
            open: Mutex::default(),
        }
    }
}

impl PathWatches {
    /// A watch asked of `host` over `connection`, heard on `channel`.
    pub fn open(&self, host: Option<String>, connection: u64, channel: Channel<()>) -> WatchId {
        let watch = WatchId(self.next.fetch_add(1, Ordering::Relaxed));
        lock(&self.open).insert(
            watch,
            Watching {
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

    /// `connection` ended: nothing comes under its watches any more.
    pub fn drain_connection(&self, connection: u64) {
        lock(&self.open).retain(|_, watching| watching.connection != connection);
    }
}
