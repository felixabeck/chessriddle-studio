//! What a folder move may delete.
//!
//! A move to another drive leaves every file in two places, and a file may be deleted from one of
//! them only when the other one still has it (`f-20270102-56`). The player, a sync client or
//! another program can change either folder while the files are copied, and between an interruption
//! and the next start.
//!
//! A database and its write-ahead log or rollback journal are one thing: either all of them go, or
//! none does.
use super::folder_switch::{db3_sidecar_candidates, is_db3_leaf, JournalItem, MAX_COPY_TREE_DEPTH};
use super::*;
use crate::infra::fs::{
    entry_identity_at, open_directory_at, open_regular_at, open_removal_directory_at_with_access,
    read_directory_entries_at, remove_empty_directory_at, remove_entry_at,
    remove_file_unflushed_at, DirectoryEntry, DirectoryEntryKind, RegularFileAccess,
};
use std::collections::HashSet;

/// An original as it was when its copy began.
#[derive(Debug, PartialEq, Eq)]
struct FileState {
    identity: (u64, u64),
    length: u64,
    modified: SystemTime,
    /// Also changes when a program sets the modification time back.
    #[cfg(unix)]
    changed: (i64, i64),
}

impl FileState {
    fn of(file: &OwnedFile) -> Result<Self, Error> {
        let metadata = file.metadata()?;
        Ok(Self {
            identity: opened_file_identity(file)?,
            length: metadata.len(),
            modified: metadata.modified()?,
            #[cfg(unix)]
            changed: {
                use std::os::unix::fs::MetadataExt;
                (metadata.ctime(), metadata.ctime_nsec())
            },
        })
    }
}

/// The files and folders a running move has copied, by their path below the previous folder.
#[derive(Debug, Default)]
pub(super) struct CopiedOriginals {
    files: HashMap<PathBuf, FileState>,
    folders: HashSet<PathBuf>,
}

impl CopiedOriginals {
    /// Called before the first byte of `original` is read: a later change is then always seen.
    pub(super) fn note_file(&mut self, path: PathBuf, original: &OwnedFile) -> Result<(), Error> {
        self.files.insert(path, FileState::of(original)?);
        Ok(())
    }

    pub(super) fn note_folder(&mut self, path: PathBuf) {
        self.folders.insert(path);
    }
}

/// How an original is known to have its copy.
pub(super) enum CopyProof<'a> {
    /// In the running move: it is still what was copied.
    Noted(&'a CopiedOriginals),
    /// After a restart: the copy is there, and the original was last written before the copying
    /// began.
    Found {
        copies: &'a fs::File,
        copying_began: SystemTime,
    },
}

/// What stayed in the previous folder although it was to be deleted.
#[derive(Debug, Default)]
struct Kept {
    count: usize,
    first_failure: Option<Error>,
}

impl Kept {
    fn add(&mut self) {
        self.count += 1;
    }

    fn failed(&mut self, error: Error) {
        self.first_failure.get_or_insert(error);
    }

    fn into_result(self) -> Result<(), Error> {
        match (self.count, self.first_failure) {
            (0, _) => Ok(()),
            (_, Some(error)) => Err(error),
            (count, None) => Err(Error::Conflict(format!(
                "{count} entries have no proven copy"
            ))),
        }
    }
}

/// A folder of the originals, with the folder of their copies when the proof looks there.
struct Folder<'a> {
    originals: &'a fs::File,
    copies: Option<&'a fs::File>,
    /// Below the previous folder.
    path: &'a Path,
    /// In the previous folder itself, what was moved out of it. Everything else there is not part
    /// of the move.
    items: Option<&'a HashMap<OsString, &'a JournalItem>>,
}

impl Folder<'_> {
    fn item(&self, leaf: &OsStr) -> Option<&JournalItem> {
        self.items.and_then(|items| items.get(leaf).copied())
    }

    fn moves(&self, leaf: &OsStr) -> bool {
        self.items.is_none() || self.item(leaf).is_some()
    }
}

/// The sidecars without which a database can lose its latest changes.
fn holds_changes(db_leaf: &OsStr) -> [OsString; 2] {
    ["-wal", "-journal"].map(|suffix| {
        let mut leaf = db_leaf.to_os_string();
        leaf.push(suffix);
        leaf
    })
}

/// The index and the stamp of a database name the file they belong to, so the move writes them anew
/// for the copy.
fn is_rewritten_for_the_copy(leaf: &OsStr) -> bool {
    Path::new(leaf)
        .extension()
        .is_some_and(|extension| extension == "ecsi" || extension == "integrity")
}

impl CopyProof<'_> {
    /// Deletes the originals of `items` from `source_dir` as far as they have a copy. One that stays
    /// is an error after everything else is deleted.
    pub(super) fn remove_originals(
        &self,
        source_dir: &fs::File,
        items: &[JournalItem],
    ) -> Result<(), Error> {
        let mut wanted = HashMap::new();
        for item in items {
            wanted.insert(item.leaf.to_path()?.into_os_string(), item);
        }
        let folder = Folder {
            originals: source_dir,
            copies: match self {
                Self::Noted(_) => None,
                Self::Found { copies, .. } => Some(copies),
            },
            path: Path::new(""),
            items: Some(&wanted),
        };
        let mut kept = Kept::default();
        self.remove_from(&folder, 0, &mut kept)?;
        kept.into_result()
    }

    /// Each file is compared right before it is deleted, because another program may change it at
    /// any time.
    fn remove_from(&self, folder: &Folder<'_>, depth: usize, kept: &mut Kept) -> Result<(), Error> {
        // The previous folder itself is no level of a copied tree.
        if depth > MAX_COPY_TREE_DEPTH {
            return Err(Error::FolderSwitch(
                crate::error::FolderSwitchFailure::SourceUnreadable,
            ));
        }
        let entries = read_directory_entries_at(
            folder.originals,
            &CancellationToken::new(),
            None,
            &mut |_| true,
        )?;
        let (files, others): (Vec<_>, Vec<_>) = entries
            .into_iter()
            .filter(|entry| folder.moves(&entry.name))
            .partition(|entry| entry.kind == DirectoryEntryKind::RegularFile);
        let (databases, rest): (Vec<_>, Vec<_>) =
            files.iter().partition(|file| is_db3_leaf(&file.name));
        let mut stay_with_database = HashSet::new();
        for database in databases {
            let whole = holds_changes(&database.name)
                .iter()
                .all(|log| self.proves_log(folder, log, kept));
            if !(whole && self.remove_file(folder, database, kept)) {
                stay_with_database.extend(db3_sidecar_candidates(&database.name));
                kept.add();
            }
        }
        for file in rest {
            if stay_with_database.contains(&file.name) || !self.remove_file(folder, file, kept) {
                kept.add();
            }
        }
        for entry in &others {
            let removed = self
                .remove_folder(folder, entry, depth, kept)
                .unwrap_or_else(|error| {
                    kept.failed(error);
                    false
                });
            if !removed {
                kept.add();
            }
        }
        if let Err(error) = crate::infra::fs::sync_file(folder.originals) {
            log::warn!("a folder could not be flushed after its originals were deleted: {error}");
        }
        Ok(())
    }

    /// `false` when the file stays.
    fn remove_file(&self, folder: &Folder<'_>, file: &DirectoryEntry, kept: &mut Kept) -> bool {
        let removed = self
            .proves_file(folder, &file.name, file.identity)
            .and_then(|proven| {
                if proven {
                    remove_file_unflushed_at(folder.originals, &file.name, file.identity)?;
                }
                Ok(proven)
            });
        removed.unwrap_or_else(|error| {
            kept.failed(error);
            false
        })
    }

    /// Whether the database of `log` may go: it has no such log, or the log was copied too.
    fn proves_log(&self, folder: &Folder<'_>, log: &OsStr, kept: &mut Kept) -> bool {
        let proven = match entry_identity_at(folder.originals, log, false) {
            Ok(identity) => self.proves_file(folder, log, identity),
            Err(error) if error.is_missing_entry() => Ok(true),
            Err(error) => Err(error),
        };
        proven.unwrap_or_else(|error| {
            kept.failed(error);
            false
        })
    }

    /// `false` when the folder stays, because something in it stays or because it was not copied.
    fn remove_folder(
        &self,
        parent: &Folder<'_>,
        entry: &DirectoryEntry,
        depth: usize,
        kept: &mut Kept,
    ) -> Result<bool, Error> {
        let item = parent.item(&entry.name);
        if entry.kind != DirectoryEntryKind::Directory
            || item
                .is_some_and(|item| !item.is_dir || item.source_identity.pair() != entry.identity)
        {
            return Ok(false);
        }
        let path = parent.path.join(&entry.name);
        let copies = match (self, parent.copies) {
            (Self::Noted(originals), _) => {
                if !originals.folders.contains(&path) {
                    return Ok(false);
                }
                None
            }
            (Self::Found { .. }, None) => return Ok(false),
            (Self::Found { .. }, Some(copies)) => {
                let copies = match open_directory_at(copies, &entry.name, false) {
                    Ok(copies) => copies,
                    Err(error) if error.is_missing_entry() => return Ok(false),
                    Err(error) => return Err(error),
                };
                if !is_recorded_copy(item, opened_file_identity(&copies)?) {
                    return Ok(false);
                }
                Some(copies)
            }
        };
        let originals = open_removal_directory_at_with_access(
            parent.originals,
            &entry.name,
            entry.identity,
            true,
        )?;
        let kept_before = kept.count;
        self.remove_from(
            &Folder {
                originals: originals.as_file(),
                copies: copies.as_ref(),
                path: &path,
                items: None,
            },
            depth + 1,
            kept,
        )?;
        // Windows deletes no folder that is still open.
        drop(originals);
        if kept.count > kept_before {
            return Ok(false);
        }
        remove_empty_directory_at(parent.originals, &entry.name, entry.identity)?;
        Ok(true)
    }

    fn proves_file(
        &self,
        folder: &Folder<'_>,
        leaf: &OsStr,
        identity: (u64, u64),
    ) -> Result<bool, Error> {
        let item = folder.item(leaf);
        if !folder.moves(leaf)
            || item.is_some_and(|item| item.is_dir || item.source_identity.pair() != identity)
        {
            return Ok(false);
        }
        let original = open_regular_at(folder.originals, leaf, RegularFileAccess::ReadOnly)?;
        if opened_file_identity(&original)? != identity {
            return Ok(false);
        }
        match self {
            Self::Noted(originals) => {
                let now = FileState::of(&original)?;
                Ok(originals.files.get(&folder.path.join(leaf)) == Some(&now))
            }
            Self::Found { copying_began, .. } => {
                let Some(copies) = folder.copies else {
                    return Ok(false);
                };
                let original = original.metadata()?;
                if original.modified()? >= *copying_began {
                    return Ok(false);
                }
                let copy = match open_regular_at(copies, leaf, RegularFileAccess::ReadOnly) {
                    Ok(copy) => copy,
                    Err(error) if error.is_missing_entry() => return Ok(false),
                    Err(error) => return Err(error),
                };
                Ok(is_recorded_copy(item, opened_file_identity(&copy)?)
                    && (is_rewritten_for_the_copy(leaf)
                        || copy.metadata()?.len() == original.len()))
            }
        }
    }
}

/// The journal records the copies in the new folder itself, not what is below them.
fn is_recorded_copy(item: Option<&JournalItem>, found: (u64, u64)) -> bool {
    item.is_none_or(|item| {
        item.target_identity
            .as_ref()
            .is_some_and(|recorded| recorded.pair() == found)
    })
}

/// The copies an undo has to leave, by their position in `items`: the previous folder no longer has
/// what they were made from.
pub(super) fn copies_without_original(
    items: &[JournalItem],
    source_dir: &fs::File,
    target_dir: &fs::File,
) -> Result<HashSet<usize>, Error> {
    let mut kept = HashSet::new();
    let mut start = 0;
    while start < items.len() {
        // The sidecars of a database follow it in the list.
        let end = (start + 1..items.len())
            .find(|next| items[*next].is_primary_db || items[*next].is_dir)
            .unwrap_or(items.len());
        let logs = holds_changes(items[start].leaf.to_path()?.as_os_str());
        for (offset, item) in items[start..end].iter().enumerate() {
            let leaf = item.leaf.to_path()?;
            let decides = offset == 0 || logs.iter().any(|log| log == leaf.as_os_str());
            if decides && !has_original(item, leaf.as_os_str(), source_dir, target_dir) {
                kept.extend(start..end);
                break;
            }
        }
        start = end;
    }
    Ok(kept)
}

fn has_original(
    item: &JournalItem,
    leaf: &OsStr,
    source_dir: &fs::File,
    target_dir: &fs::File,
) -> bool {
    item.target_identity.is_none()
        || is_still_in_source(
            source_dir,
            target_dir,
            leaf,
            item.source_identity.pair(),
            item.is_dir,
        )
}

/// Whether `source_dir` still has the `original` named `leaf` and, for a folder, every file of its
/// copy.
fn is_still_in_source(
    source_dir: &fs::File,
    target_dir: &fs::File,
    leaf: &OsStr,
    original: (u64, u64),
    is_dir: bool,
) -> bool {
    if !entry_identity_at(source_dir, leaf, is_dir).is_ok_and(|found| found == original) {
        return false;
    }
    if !is_dir {
        return true;
    }
    match open_directory_at(target_dir, leaf, false) {
        Ok(copies) => open_directory_at(source_dir, leaf, false)
            .and_then(|originals| every_file_has_an_original(&copies, &originals, 0))
            .unwrap_or(false),
        Err(error) => error.is_missing_entry(),
    }
}

/// Removes what a failed or stopped copy of `leaf` has written. It stays when its original is gone
/// by now.
pub(super) fn remove_partial_copy(
    source_dir: &fs::File,
    target_dir: &fs::File,
    leaf: &OsStr,
    original: (u64, u64),
    copy: (u64, u64),
    is_dir: bool,
) {
    if !is_still_in_source(source_dir, target_dir, leaf, original, is_dir) {
        log::warn!("a partial copy stays, its original is gone");
        return;
    }
    if let Err(error) = remove_entry_at(target_dir, leaf, copy, is_dir) {
        if !error.is_missing_entry() {
            log::warn!(
                "could not immediately remove a partial copy: {}",
                error.diagnostic()
            );
        }
    }
}

/// The lengths are not compared: a copy that was interrupted is shorter.
fn every_file_has_an_original(
    copies: &fs::File,
    originals: &fs::File,
    depth: usize,
) -> Result<bool, Error> {
    if depth >= MAX_COPY_TREE_DEPTH {
        return Ok(false);
    }
    for entry in read_directory_entries_at(copies, &CancellationToken::new(), None, &mut |_| true)?
    {
        let has_original = match entry.kind {
            DirectoryEntryKind::RegularFile => {
                entry_identity_at(originals, &entry.name, false).is_ok()
            }
            DirectoryEntryKind::Directory => every_file_has_an_original(
                &open_directory_at(copies, &entry.name, false)?,
                &open_directory_at(originals, &entry.name, false)?,
                depth + 1,
            )?,
            DirectoryEntryKind::Other => false,
        };
        if !has_original {
            return Ok(false);
        }
    }
    Ok(true)
}
