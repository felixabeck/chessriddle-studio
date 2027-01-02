//! Recognises stored entries on drives without lasting inodes.
//!
//! Linux makes up the inodes of FAT and exFAT, so a file has another one after the drive was
//! unplugged. A stored file there also keeps its creation time. A file at the stored path, on the
//! same volume and with that creation time is the stored one, and the entry takes over its current
//! number (`d-20261223-07`). A file that replaced it was created at another time and is refused by
//! the checks that compare the numbers.
//!
//! A folder is recognised by path and volume alone. On exFAT, Linux sets its creation time anew
//! when a file inside it is renamed, and its identity would not protect what is in it anyway.
//!
//! A creation time is no identity: files written in a row can share it. It only confirms what is
//! found at the stored path.
use super::*;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(super) struct Creation {
    /// The number this record vouches for. An entry that got another number since has no record.
    number: u64,
    /// FAT and exFAT store a creation time in steps of 10 ms.
    centiseconds: u64,
}

/// An entry is worth more than its record, so an unreadable record counts as none.
pub(super) fn readable_or_none<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Creation>, D::Error> {
    let stored = serde_json::Value::deserialize(deserializer)?;
    Ok(serde_json::from_value(stored).ok())
}

impl PathAuthority {
    pub(super) fn renew_entry(&mut self, id: &PathRef) {
        if let Some(entry) = self.persistent.get_mut(&id.id) {
            renew(&mut entry.stored);
        }
    }

    /// Renews the entries whose stored path is `wanted`.
    pub(super) fn renew_entries(&mut self, wanted: impl Fn(&Path) -> bool) {
        for entry in self.persistent.values_mut() {
            if may_need_renewal(&entry.stored)
                && entry.stored.path.to_path().is_ok_and(|path| wanted(&path))
            {
                renew(&mut entry.stored);
            }
        }
    }
}

/// Whether an object at `path` can have another number than the recorded one and still be the same.
pub(super) fn may_get_another_number(path: &Path, recorded: &Identity) -> bool {
    has_stand_in(recorded) || !crate::infra::volume_numbers::is_lasting(recorded.a, path)
}

/// The current number of the file or folder a folder move recorded, when `path` still leads to it
/// and its drive has given it another one.
///
/// A file on FAT or exFAT has to have the recorded creation time, unless none was recorded. Where
/// only the number of the volume changes, as on a network share, the inode has to be the same.
#[cfg(unix)]
pub(super) fn found_again(
    path: &Path,
    recorded: &Identity,
    is_dir: bool,
    creation: Option<u64>,
) -> Option<Identity> {
    if has_stand_in(recorded) {
        return on_made_up_inodes(path, recorded, is_dir, creation);
    }
    if !may_get_another_number(path, recorded) {
        return None;
    }
    let metadata = fs::symlink_metadata(path).ok()?;
    let found = resolved::file_identity(&metadata);
    let same_kind = if is_dir {
        metadata.is_dir()
    } else {
        metadata.is_file()
    };
    (same_kind && found.b == recorded.b && has_no_link(path)).then_some(found)
}

/// Windows records lasting numbers.
#[cfg(not(unix))]
pub(super) fn found_again(_: &Path, _: &Identity, _: bool, _: Option<u64>) -> Option<Identity> {
    None
}

/// A link in the path could lead to another object that looks like the recorded one.
#[cfg(unix)]
fn has_no_link(path: &Path) -> bool {
    matches!(
        classify_canonical_binding(path),
        CanonicalBindingStatus::Canonical
    )
}

#[cfg(target_os = "linux")]
pub(super) use linux::{adopt_raw_inodes, may_need_renewal, of_file, record, renew};
#[cfg(target_os = "linux")]
use linux::{has_stand_in, on_made_up_inodes};

#[cfg(not(target_os = "linux"))]
fn may_need_renewal(_: &StoredEntry) -> bool {
    false
}
#[cfg(not(target_os = "linux"))]
fn has_stand_in(_: &Identity) -> bool {
    false
}
#[cfg(all(unix, not(target_os = "linux")))]
fn on_made_up_inodes(_: &Path, _: &Identity, _: bool, _: Option<u64>) -> Option<Identity> {
    None
}
#[cfg(not(target_os = "linux"))]
pub(super) fn of_file(_: &Path, _: &Identity) -> Option<u64> {
    None
}
#[cfg(not(target_os = "linux"))]
pub(super) fn renew(_: &mut StoredEntry) {}
#[cfg(not(target_os = "linux"))]
pub(super) fn record(_: &mut StoredEntry) {}
#[cfg(not(target_os = "linux"))]
pub(super) fn adopt_raw_inodes(_: &mut StoredEntry) {}

#[cfg(target_os = "linux")]
mod linux {
    use super::*;
    use crate::infra::volume_numbers::{has_made_up_inodes, is_stand_in};
    use std::os::unix::fs::MetadataExt;

    /// FAT writes an empty creation time as 1980-01-01 (3652 days after 1970-01-01), read with the
    /// offset of a time zone. A creation time counts from two days later.
    const FIRST_CREATION: Duration = Duration::from_secs((3_652 + 2) * 24 * 60 * 60);

    /// An object on a drive without lasting inodes, as it is found now.
    struct Found {
        identity: Identity,
        raw_inode: u64,
        is_dir: bool,
        centiseconds: Option<u64>,
    }

    impl Found {
        /// `None` also for every failure: the entry then stays as it is, and the check that
        /// follows reports the reason.
        fn at(path: &Path) -> Option<Self> {
            let metadata = fs::symlink_metadata(path).ok()?;
            if !has_made_up_inodes(metadata.dev()) || !(metadata.is_dir() || metadata.is_file()) {
                return None;
            }
            let created = metadata
                .created()
                .ok()
                .and_then(|created| created.duration_since(std::time::UNIX_EPOCH).ok())
                .filter(|created| *created >= FIRST_CREATION);
            Some(Self {
                identity: resolved::file_identity(&metadata),
                raw_inode: metadata.ino(),
                is_dir: metadata.is_dir(),
                centiseconds: created
                    .and_then(|created| u64::try_from(created.as_millis() / 10).ok()),
            })
        }

        fn without_links(path: &Path) -> Option<Self> {
            Self::at(path).filter(|_| has_no_link(path))
        }

        fn is_folder_on(&self, volume: u64) -> bool {
            self.is_dir && self.identity.a == volume
        }

        fn is_file_on(&self, volume: u64) -> bool {
            !self.is_dir && self.identity.a == volume
        }
    }

    pub(in super::super) fn may_need_renewal(stored: &StoredEntry) -> bool {
        has_stand_in(&stored.identity) || stored.parent_identity.as_ref().is_some_and(has_stand_in)
    }

    pub(super) fn has_stand_in(recorded: &Identity) -> bool {
        is_stand_in(recorded.b)
    }

    pub(super) fn on_made_up_inodes(
        path: &Path,
        recorded: &Identity,
        is_dir: bool,
        creation: Option<u64>,
    ) -> Option<Identity> {
        Found::without_links(path)
            .filter(|found| {
                if is_dir {
                    found.is_folder_on(recorded.a)
                } else {
                    found.is_file_on(recorded.a)
                        && (creation.is_none() || found.centiseconds == creation)
                }
            })
            .map(|found| found.identity)
    }

    /// The creation time of the file `expected` at `path`, when its number does not last.
    pub(in super::super) fn of_file(path: &Path, expected: &Identity) -> Option<u64> {
        if !has_stand_in(expected) {
            return None;
        }
        Found::at(path)
            .filter(|found| found.identity == *expected)?
            .centiseconds
    }

    /// Gives an entry the current numbers of its file or folder and of the folder it is in.
    pub(in super::super) fn renew(stored: &mut StoredEntry) {
        if may_need_renewal(stored) {
            renew_where(stored, |stored, found| {
                stored.creation.as_ref().is_some_and(|known| {
                    known.number == stored.identity.b
                        && found.centiseconds == Some(known.centiseconds)
                })
            });
        }
    }

    /// Earlier versions stored the inode itself. A file is the stored one while it still matches.
    pub(in super::super) fn adopt_raw_inodes(stored: &mut StoredEntry) {
        if !may_need_renewal(stored) {
            renew_where(stored, |stored, found| found.raw_inode == stored.identity.b);
        }
    }

    fn renew_where(
        stored: &mut StoredEntry,
        is_stored_file: impl Fn(&StoredEntry, &Found) -> bool,
    ) {
        let Ok(path) = stored.path.to_path() else {
            return;
        };
        if let Some(found) = Found::without_links(&path) {
            if stored.target_is_dir {
                if found.is_folder_on(stored.identity.a) {
                    stored.identity = found.identity;
                }
            } else if found.is_file_on(stored.identity.a) && is_stored_file(stored, &found) {
                if let Some(known) = &mut stored.creation {
                    known.number = found.identity.b;
                }
                stored.identity = found.identity;
            }
        }
        // Also for a file that is gone: its folder proves that it was deleted.
        if let (Some(parent), Some(folder)) = (&mut stored.parent_identity, path.parent()) {
            if let Some(found) =
                Found::without_links(folder).filter(|found| found.is_folder_on(parent.a))
            {
                *parent = found.identity;
            }
        }
    }

    /// Notes the creation time of a file whose number has none yet. A file without one is left
    /// without a record.
    pub(in super::super) fn record(stored: &mut StoredEntry) {
        if stored.target_is_dir || !is_stand_in(stored.identity.b) {
            stored.creation = None;
            return;
        }
        if stored
            .creation
            .as_ref()
            .is_some_and(|known| known.number == stored.identity.b)
        {
            return;
        }
        stored.creation = stored
            .path
            .to_path()
            .ok()
            .and_then(|path| Found::at(&path))
            .filter(|found| found.identity == stored.identity)
            .and_then(|found| {
                Some(Creation {
                    number: found.identity.b,
                    centiseconds: found.centiseconds?,
                })
            });
    }
}
