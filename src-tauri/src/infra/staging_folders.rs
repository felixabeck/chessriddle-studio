//! Private staging folders of running installs and imports, and the removal of those a killed
//! process left behind.
//!
//! `OwnedStagingDir` registers its name here before the folder exists and until it is removed or
//! published, so a sweep never takes the folder of running work. One process serves an app-data
//! directory (the instance locks), so the set is complete for the folders that belong to it.

use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::sync::{Mutex, MutexGuard, PoisonError};

use tokio_util::sync::CancellationToken;

use super::fs::{read_listing_directory_entries_at, remove_entry_at, DirectoryEntryKind};
use crate::error::Error;

/// Prefix of the folder an engine or speech archive is unpacked into.
pub(crate) const ARCHIVE_STAGING_PREFIX: &str = ".archive";

/// One entry for each staging folder this process owns.
static LIVE: Mutex<Vec<OsString>> = Mutex::new(Vec::new());

fn live() -> MutexGuard<'static, Vec<OsString>> {
    // Every critical section is a single push, removal or lookup, so a panic leaves the set whole.
    LIVE.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Keeps a staging folder's name registered as in use.
pub(super) struct LiveStagingName(OsString);

impl LiveStagingName {
    pub(super) fn register(leaf: &OsStr) -> Self {
        live().push(leaf.to_os_string());
        Self(leaf.to_os_string())
    }
}

impl Drop for LiveStagingName {
    fn drop(&mut self) {
        let mut live = live();
        if let Some(index) = live.iter().position(|name| *name == self.0) {
            live.swap_remove(index);
        }
    }
}

/// Whether `leaf` names a staging folder of running work.
pub(crate) fn is_live(leaf: &OsStr) -> bool {
    live().iter().any(|name| name == leaf)
}

/// Whether `leaf` is `<prefix>-<UUID>` in the spelling Studio writes. The folder can be the
/// user's own, so nothing looser counts.
pub(crate) fn is_staging_name(leaf: &OsStr, prefixes: &[&str]) -> bool {
    leaf.to_str().is_some_and(|name| {
        prefixes.iter().any(|prefix| {
            name.strip_prefix(prefix)
                .and_then(|rest| rest.strip_prefix('-'))
                .is_some_and(|suffix| {
                    uuid::Uuid::parse_str(suffix)
                        .is_ok_and(|id| id.hyphenated().to_string() == suffix)
                })
        })
    })
}

/// Removes the staging folders under `prefixes` that a killed process left in `root` and returns
/// their number. `label` names the root in the log. `listing_bound` counts every entry of the
/// root, not only staging folders.
pub(crate) fn sweep_leftovers(
    label: &str,
    root: &File,
    prefixes: &[&str],
    listing_bound: usize,
    cancellation: &CancellationToken,
) -> usize {
    let listing = match read_listing_directory_entries_at(
        root,
        cancellation,
        Some(listing_bound),
        &mut |leaf| is_staging_name(leaf, prefixes),
    ) {
        Ok(listing) => listing,
        Err(Error::Cancellation) => return 0,
        Err(error) => {
            log::warn!(
                "staging sweep could not list the {label} folder: {}",
                error.category()
            );
            return 0;
        }
    };
    for (name, _, error) in &listing.unread {
        if !error.is_missing_entry() {
            log::warn!(
                "staging sweep could not read {} in the {label} folder: {}",
                name.to_string_lossy(),
                error.category()
            );
        }
    }
    let mut removed = 0;
    for entry in &listing.entries {
        if cancellation.is_cancelled() {
            break;
        }
        // A listed folder that is not registered cannot become so: a name is registered before
        // its folder is created, and no name is used twice.
        if entry.kind != DirectoryEntryKind::Directory || is_live(&entry.name) {
            continue;
        }
        match remove_entry_at(root, &entry.name, entry.identity, true) {
            Ok(()) => removed += 1,
            // Its owner published or removed it after the listing.
            Err(error) if error.is_missing_entry() => {}
            Err(error) => log::warn!(
                "staging sweep could not remove {} from the {label} folder: {}",
                entry.name.to_string_lossy(),
                error.category()
            ),
        }
    }
    removed
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::fs::{open_parent_no_follow, NewEntryAccess, OwnedStagingDir};

    #[test]
    fn only_the_exact_spelling_of_a_staging_name_counts() {
        let id = uuid::uuid!("0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d");
        let is_archive =
            |name: String| is_staging_name(OsStr::new(&name), &[ARCHIVE_STAGING_PREFIX]);
        assert!(is_archive(format!(".archive-{id}")));
        for other in [
            ".archive".to_owned(),
            ".archive-".to_owned(),
            ".archive-notes".to_owned(),
            format!(".archive{id}"),
            format!("archive-{id}"),
            format!(".archive-{id}-old"),
            format!(".archive-{}", id.simple()),
            format!(".archive-{}", id.braced()),
            format!(".archive-{}", id.to_string().to_uppercase()),
            format!(".database-import-{id}"),
        ] {
            assert!(!is_archive(other.clone()), "{other}");
        }
    }

    #[test]
    fn a_leaked_folder_goes_and_everything_else_stays() {
        let root = tempfile::tempdir().unwrap();
        let parent = open_parent_no_follow(&root.path().join("any")).unwrap();
        let create = || {
            OwnedStagingDir::create_in(&parent, ARCHIVE_STAGING_PREFIX, NewEntryAccess::Private)
                .unwrap()
        };
        let sweep = || {
            sweep_leftovers(
                "test",
                &parent,
                &[ARCHIVE_STAGING_PREFIX],
                64,
                &CancellationToken::new(),
            )
        };

        let leaked = root
            .path()
            .join(format!(".archive-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(leaked.join("stockfish/src")).unwrap();
        std::fs::write(leaked.join("stockfish/engine"), b"half").unwrap();
        for kept in [".archive", ".archive-notes", "stockfish"] {
            std::fs::create_dir(root.path().join(kept)).unwrap();
            std::fs::write(root.path().join(kept).join("file"), b"keep").unwrap();
        }
        let file = root
            .path()
            .join(format!(".archive-{}", uuid::Uuid::new_v4()));
        std::fs::write(&file, b"a file, not a folder").unwrap();
        let running = create();
        let running_leaf = running.binding().1.to_os_string();

        assert_eq!(sweep(), 1);

        assert!(!leaked.exists());
        for kept in [".archive", ".archive-notes", "stockfish"] {
            assert_eq!(
                std::fs::read(root.path().join(kept).join("file")).unwrap(),
                b"keep"
            );
        }
        assert!(file.is_file());
        assert!(root.path().join(&running_leaf).is_dir());
        assert!(is_live(&running_leaf));

        drop(running);
        assert!(!is_live(&running_leaf));
        assert!(!root.path().join(&running_leaf).exists());
        assert_eq!(sweep(), 0);
    }

    #[test]
    fn a_cancelled_or_oversized_sweep_removes_nothing() {
        let root = tempfile::tempdir().unwrap();
        let parent = open_parent_no_follow(&root.path().join("any")).unwrap();
        for _ in 0..3 {
            let name = format!(".archive-{}", uuid::Uuid::new_v4());
            std::fs::create_dir(root.path().join(name)).unwrap();
        }
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        let prefixes = [ARCHIVE_STAGING_PREFIX];
        assert_eq!(
            sweep_leftovers("test", &parent, &prefixes, 64, &cancelled),
            0
        );
        let running = CancellationToken::new();
        assert_eq!(sweep_leftovers("test", &parent, &prefixes, 2, &running), 0);
        assert_eq!(sweep_leftovers("test", &parent, &prefixes, 64, &running), 3);
    }
}
