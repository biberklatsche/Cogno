//! The files of the machine the sessions run on, as a feature reads them in
//! a session's context (`Request::ReadTextFile`, `ListDir`),
//! and what changes under a path (`Request::WatchPath`).

use std::collections::HashMap;
use std::io::Read;
use std::path::Path;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};

use crate::host::{ClientId, EventSink};
use crate::protocol::{DirEntry, Event, HostError, TextFile, WatchId};
use crate::runner::text_of;
use crate::sync::lock;

/// The most a reply holds of a file: it is one frame (`runner`).
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// A burst of changes is over once nothing changed for this long.
const QUIET: Duration = Duration::from_millis(300);
/// Changes that never pause are told at least this often.
const LONGEST_BURST: Duration = Duration::from_secs(2);

/// The text of the file at `path`, at most `max_bytes` of it.
pub(crate) fn read_text(path: &str, max_bytes: Option<u64>) -> Result<TextFile, HostError> {
    let limit = max_bytes.unwrap_or(MAX_FILE_BYTES).min(MAX_FILE_BYTES);
    let file = std::fs::File::open(path).map_err(|error| HostError::io(path, error))?;
    let mut bytes = Vec::new();
    // One more than is kept says whether there is more.
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| HostError::io(path, error))?;
    let truncated = bytes.len() as u64 > limit;
    bytes.truncate(limit as usize);
    Ok(TextFile {
        content: text_of(&bytes, truncated),
        truncated,
    })
}

/// What the folder at `path` holds. A folder that is not there holds
/// nothing: while a path is typed that is the usual case, not a failure.
pub(crate) fn list(path: &str) -> Result<Vec<DirEntry>, HostError> {
    let entries = match std::fs::read_dir(path) {
        Ok(entries) => entries,
        Err(_) if !Path::new(path).exists() => return Ok(Vec::new()),
        Err(error) => return Err(HostError::io(path, error)),
    };
    Ok(entries
        .flatten()
        .map(|entry| {
            // What a link points to, as the shell would see it. Only a link
            // is looked up: the listing already says what the rest is.
            let kind = match entry.file_type() {
                Ok(kind) if !kind.is_symlink() => Some(kind),
                _ => std::fs::metadata(entry.path())
                    .ok()
                    .map(|target| target.file_type()),
            };
            DirEntry {
                name: entry.file_name().to_string_lossy().to_string(),
                is_directory: kind.as_ref().is_some_and(|kind| kind.is_dir()),
                is_file: kind.as_ref().is_some_and(|kind| kind.is_file()),
            }
        })
        .collect())
}

/// Whether `event` is content that changed: created, written, renamed or
/// removed. Reads and attribute changes do not count - a client that reacted
/// to its own reads would loop. Nor do `*.lock` files: they are the
/// transient guards of a write in progress (git), not a change.
fn counts(event: &notify::Event) -> bool {
    let content = match event.kind {
        EventKind::Create(_) | EventKind::Remove(_) => true,
        EventKind::Modify(kind) => !matches!(kind, ModifyKind::Metadata(_)),
        _ => false,
    };
    content
        && event
            .paths
            .iter()
            .any(|path| path.extension().is_none_or(|extension| extension != "lock"))
}

/// The paths the clients watch. A watch ends when its client says so or
/// goes.
#[derive(Default)]
pub(crate) struct Watches {
    watchers: Mutex<HashMap<(ClientId, WatchId), RecommendedWatcher>>,
}

impl Watches {
    /// `client` hears under `watch` from now on whenever something under
    /// `path` changed, once for a burst of changes.
    pub fn watch(
        &self,
        client: ClientId,
        sink: Arc<dyn EventSink>,
        path: &str,
        watch: WatchId,
    ) -> Result<(), HostError> {
        let (changed, changes) = mpsc::channel::<()>();
        let mut watcher =
            notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
                if event.is_ok_and(|event| counts(&event)) {
                    let _ = changed.send(());
                }
            })
            .map_err(|error| HostError::io(path, error))?;
        watcher
            .watch(Path::new(path), RecursiveMode::Recursive)
            .map_err(|error| HostError::io(path, error))?;
        // Ends when the watcher is dropped: nothing sends any more then.
        std::thread::spawn(move || {
            while changes.recv().is_ok() {
                let began = Instant::now();
                while began.elapsed() < LONGEST_BURST && changes.recv_timeout(QUIET).is_ok() {}
                sink.event(Event::PathChanged { watch });
            }
        });
        lock(&self.watchers).insert((client, watch), watcher);
        Ok(())
    }

    pub fn unwatch(&self, client: ClientId, watch: WatchId) {
        // Dropped after the lock is released: it waits for its thread.
        let _ended = lock(&self.watchers).remove(&(client, watch));
    }

    /// `client` is gone: it watches nothing any more.
    pub fn gone(&self, client: ClientId) {
        lock(&self.watchers).retain(|(watching, _), _| *watching != client);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder() -> std::path::PathBuf {
        let folder = std::env::temp_dir().join(format!("cogno-files-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&folder).unwrap();
        folder
    }

    #[test]
    fn a_file_is_read_up_to_the_limit_and_says_when_it_is_longer() {
        let folder = folder();
        let file = folder.join("text");
        std::fs::write(&file, "hällo").unwrap();
        let path = file.to_str().unwrap();

        let read = |max_bytes| {
            let file = read_text(path, max_bytes).unwrap();
            (file.content, file.truncated)
        };
        assert_eq!(read(None), ("hällo".to_string(), false));
        assert_eq!(read(Some(6)), ("hällo".to_string(), false));
        // The cut goes through the ä: it is left out.
        assert_eq!(read(Some(2)), ("h".to_string(), true));
        assert!(read_text(folder.join("none").to_str().unwrap(), None).is_err());
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_folder_lists_what_it_holds_and_a_missing_one_nothing() {
        let folder = folder();
        std::fs::write(folder.join("file"), "").unwrap();
        std::fs::create_dir(folder.join("sub")).unwrap();

        let mut entries = list(folder.to_str().unwrap()).unwrap();
        entries.sort_by(|a, b| a.name.cmp(&b.name));

        assert_eq!(
            entries,
            vec![
                DirEntry {
                    name: "file".into(),
                    is_directory: false,
                    is_file: true
                },
                DirEntry {
                    name: "sub".into(),
                    is_directory: true,
                    is_file: false
                },
            ]
        );
        assert_eq!(list(folder.join("none").to_str().unwrap()).unwrap(), vec![]);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_lock_file_and_a_change_of_attributes_do_not_count() {
        use notify::event::{CreateKind, DataChange, MetadataKind};
        let of = |kind, path: &str| notify::Event::new(kind).add_path(path.into());

        assert!(counts(&of(EventKind::Create(CreateKind::File), "/r/a.txt")));
        assert!(counts(&of(
            EventKind::Modify(ModifyKind::Data(DataChange::Content)),
            "/r/a.txt"
        )));
        assert!(!counts(&of(
            EventKind::Create(CreateKind::File),
            "/r/index.lock"
        )));
        assert!(!counts(&of(
            EventKind::Modify(ModifyKind::Metadata(MetadataKind::Any)),
            "/r/a.txt"
        )));
        assert!(!counts(&of(
            EventKind::Access(notify::event::AccessKind::Any),
            "/r/a.txt"
        )));
    }
}
