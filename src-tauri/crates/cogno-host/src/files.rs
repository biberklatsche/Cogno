//! The files of the machine the sessions run on, as a feature reads them in
//! a session's context (`Request::ReadTextFile`, `ListDir`),
//! and what changes under a path (`Request::WatchPath`).

use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use notify::event::{EventKind, ModifyKind};
use notify::{RecommendedWatcher, RecursiveMode, Watcher};

use crate::host::{ClientId, EventSink};
use crate::protocol::{DirEntry, EntryKind, Event, HostError, TextFile, WatchId};
use crate::runner::text_of;
use crate::sync::lock;

/// The most a reply holds of a file: it is one frame (`runner`).
const MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// The most entries a reply holds of a folder, for the same reason: even with
/// the longest names they fit in one frame.
const MAX_DIR_ENTRIES: usize = 5_000;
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

/// What the folder at `path` holds whose name contains `query`, upper or lower
/// case, of `kind` when named, `MAX_DIR_ENTRIES` at most: the limit counts only
/// what was asked for. A folder that is not there holds nothing:
/// while a path is typed that is the usual case, not a failure.
pub(crate) fn list(
    path: &str,
    query: &str,
    wanted: Option<EntryKind>,
) -> Result<Vec<DirEntry>, HostError> {
    let entries = match std::fs::read_dir(path) {
        Ok(entries) => entries,
        Err(_) if !Path::new(path).exists() => return Ok(Vec::new()),
        Err(error) => return Err(HostError::io(path, error)),
    };
    let query = query.to_lowercase();
    Ok(entries
        .flatten()
        .filter(|entry| {
            let name = entry.file_name();
            name.to_string_lossy().to_lowercase().contains(&query)
        })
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
        .filter(|entry| match wanted {
            None => true,
            Some(EntryKind::Directory) => entry.is_directory,
            Some(EntryKind::File) => entry.is_file,
        })
        .take(MAX_DIR_ENTRIES)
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
    watching: Mutex<Watching>,
}

#[derive(Default)]
struct Watching {
    watchers: HashMap<(ClientId, WatchId), RecommendedWatcher>,
    /// Clients that went. Setting up a watch takes a while on a large folder,
    /// and its client may go meanwhile: a watch that comes after it would
    /// never end. An id is never used again.
    gone: HashSet<ClientId>,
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
        let mut watching = lock(&self.watching);
        if !watching.gone.contains(&client) {
            watching.watchers.insert((client, watch), watcher);
        }
        Ok(())
    }

    pub fn unwatch(&self, client: ClientId, watch: WatchId) {
        // Dropped after the lock is released: it waits for its thread.
        let _ended = lock(&self.watching).watchers.remove(&(client, watch));
    }

    /// `client` is gone: it watches nothing any more.
    pub fn gone(&self, client: ClientId) {
        let mut watching = lock(&self.watching);
        watching.gone.insert(client);
        watching.watchers.retain(|(of, _), _| *of != client);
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

        let mut entries = list(folder.to_str().unwrap(), "", None).unwrap();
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
        assert_eq!(
            list(folder.join("none").to_str().unwrap(), "", None).unwrap(),
            vec![]
        );
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_folder_lists_only_what_was_asked_for_and_never_more_than_a_reply_holds() {
        let folder = folder();
        for index in 0..MAX_DIR_ENTRIES + 10 {
            std::fs::write(folder.join(format!("file-{index}")), "").unwrap();
        }
        std::fs::write(folder.join("My Notes"), "").unwrap();
        std::fs::create_dir(folder.join("sub")).unwrap();
        let names = |query: &str, kind: Option<EntryKind>| -> Vec<String> {
            let entries = list(folder.to_str().unwrap(), query, kind).unwrap();
            entries.into_iter().map(|entry| entry.name).collect()
        };

        assert_eq!(names("note", None), vec!["My Notes"]);
        assert_eq!(names("", None).len(), MAX_DIR_ENTRIES);
        assert_eq!(names("", Some(EntryKind::Directory)), vec!["sub"]);
        std::fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_watch_that_stands_only_after_its_client_went_is_not_kept() {
        struct Deaf;
        impl EventSink for Deaf {
            fn event(&self, _: Event) {}
            fn reply(&self, _: u64, _: crate::protocol::Reply) {}
            fn output(&self, _: crate::wire::Output) -> bool {
                false
            }
        }
        let folder = folder();
        let path = folder.to_str().unwrap();
        let client = |id| ClientId(std::num::NonZeroU64::new(id).unwrap());
        let watches = Watches::default();

        watches.gone(client(1));
        for id in [1, 2] {
            watches
                .watch(client(id), Arc::new(Deaf), path, WatchId(1))
                .unwrap();
        }

        let kept: Vec<ClientId> = lock(&watches.watching)
            .watchers
            .keys()
            .map(|(client, _)| *client)
            .collect();
        assert_eq!(kept, vec![client(2)]);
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
