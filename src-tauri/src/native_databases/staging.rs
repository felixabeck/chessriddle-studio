//! Copies a picked database (ChessBase or SCID), or unpacks a picked ChessBase archive, into a
//! private staging folder in the database root, so a reader only ever opens app-owned files under a
//! fixed ASCII name.
//!
//! The picked file arrives opened and identity-checked through its `ReadDatabaseSet` grant; its
//! same-stem siblings are opened through the grant's retained parent with `open_regular_at`
//! (no-follow, regular files only). Nothing here follows a symlink or opens a user path by name.

use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use cbvault_format::archive::{Archive, Member, Scratch};
use tokio_util::sync::CancellationToken;

use crate::error::{DatabaseImportFailure, Error};
use crate::infra::fs::{open_regular_at, OwnedStagingDir, RegularFileAccess};
use crate::infra::path_authority::DatabaseSetSource;

/// Prefix of every staging folder in the database root; the root sweep removes leftovers.
pub(crate) const STAGING_PREFIX: &str = ".database-import";
/// The prefix staging folders had before SCID databases were imported too; the sweep still removes
/// leftovers under it.
const FORMER_STAGING_PREFIX: &str = ".chessbase-import";
/// Stem every staged member is written under, whatever the database was called.
const STEM: &str = "db";
/// Bytes copied between two cancellation checks.
const COPY_CHUNK: usize = 1 << 20;

/// The on-disk sets of files a database is made of.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DatabaseSet {
    /// A ChessBase `.cbh` and its companions.
    ChessBaseClassic,
    /// A ChessBase `.2cbh` and its companions (ChessBase 17 and later).
    ChessBaseTwo,
    /// A SCID 4 `.si4` with its game (`.sg4`) and name (`.sn4`) files.
    Scid4,
    /// A SCID 5 `.si5` with its game (`.sg5`) and name (`.sn5`) files.
    Scid5,
}

impl DatabaseSet {
    /// The members the reader cannot open the database without, the headers or index first.
    fn required(self) -> &'static [&'static str] {
        match self {
            Self::ChessBaseClassic => &["cbh", "cbg", "cba", "cbp", "cbt", "cbc", "cbs"],
            Self::ChessBaseTwo => &["2cbh", "2cbg", "2lid"],
            Self::Scid4 => &["si4", "sg4", "sn4"],
            Self::Scid5 => &["si5", "sg5", "sn5"],
        }
    }

    /// The members the reader uses when they are there. Search boosters, opening keys, media and
    /// SCID tree caches are never staged.
    fn optional(self) -> &'static [&'static str] {
        match self {
            Self::ChessBaseClassic => &["cbj", "cbe", "flags", "cbtt", "cbl"],
            Self::ChessBaseTwo => &["2cba", "2lcd", "2lgd"],
            Self::Scid4 | Self::Scid5 => &[],
        }
    }

    pub(crate) fn headers_extension(self) -> &'static str {
        self.required()[0]
    }

    /// The SCID game file's extension; `None` for a ChessBase set.
    pub(crate) fn scid_games_extension(self) -> Option<&'static str> {
        match self {
            Self::Scid4 | Self::Scid5 => Some(self.required()[1]),
            Self::ChessBaseClassic | Self::ChessBaseTwo => None,
        }
    }

    pub(crate) fn is_scid(self) -> bool {
        self.scid_games_extension().is_some()
    }

    fn uses(self, extension: &str) -> bool {
        self.required()
            .iter()
            .chain(self.optional())
            .any(|known| known.eq_ignore_ascii_case(extension))
    }

    /// The set whose headers or index file has `extension`.
    pub(crate) fn of_extension(extension: &str) -> Option<Self> {
        Self::chessbase_of_extension(extension).or_else(|| {
            [Self::Scid4, Self::Scid5]
                .into_iter()
                .find(|set| extension.eq_ignore_ascii_case(set.headers_extension()))
        })
    }

    /// The ChessBase set whose headers file has `extension`: what an archive can hold.
    fn chessbase_of_extension(extension: &str) -> Option<Self> {
        [Self::ChessBaseClassic, Self::ChessBaseTwo]
            .into_iter()
            .find(|set| extension.eq_ignore_ascii_case(set.headers_extension()))
    }
}

/// Staging folders of running imports in this process. The root sweep never removes one of them;
/// one process serves a database root (the single-instance locks), so this set is complete.
static LIVE: Mutex<BTreeSet<OsString>> = Mutex::new(BTreeSet::new());

fn live_set() -> std::sync::MutexGuard<'static, BTreeSet<OsString>> {
    // A panic while the set was held cannot leave it inconsistent: every critical section is a
    // single insert, remove or lookup.
    LIVE.lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// Whether `leaf` names the staging folder of a running import.
#[cfg(test)]
pub(crate) fn is_live(leaf: &OsStr) -> bool {
    live_set().contains(leaf)
}

/// Whether `leaf` is a staging folder name, live or left behind, under the current or the former
/// prefix.
pub(crate) fn is_staging_name(leaf: &OsStr) -> bool {
    leaf.to_str().is_some_and(|name| {
        [STAGING_PREFIX, FORMER_STAGING_PREFIX]
            .iter()
            .any(|prefix| {
                name.strip_prefix(prefix)
                    .and_then(|rest| rest.strip_prefix('-'))
                    .is_some_and(|suffix| uuid::Uuid::parse_str(suffix).is_ok())
            })
    })
}

/// Removes a folder's name from the live set when the import that owns it ends.
struct LiveEntry(OsString);

impl Drop for LiveEntry {
    fn drop(&mut self) {
        live_set().remove(&self.0);
    }
}

/// A staged database: its private folder and the path of its headers file for the reader.
pub(crate) struct StagedDatabase {
    // Declaration order is drop order: the folder is removed before its name leaves the live set,
    // so the root sweep never sees an unregistered folder of a running import. Held for its drop.
    #[cfg_attr(not(test), allow(dead_code))]
    folder: OwnedStagingDir,
    _live: LiveEntry,
    headers: PathBuf,
    /// Byte length of every staged member, by lower-case extension.
    lengths: BTreeMap<String, u64>,
}

impl StagedDatabase {
    /// The staged headers or index file (`db.cbh`, `db.2cbh`, `db.si4`, `db.si5`), the path the
    /// reader opens.
    pub(crate) fn headers(&self) -> &Path {
        &self.headers
    }

    /// The byte length of the staged member with `extension`, as copied.
    pub(crate) fn member_len(&self, extension: &str) -> Option<u64> {
        self.lengths.get(extension).copied()
    }

    /// The staging folder's name in the database root.
    #[cfg(test)]
    pub(crate) fn folder_leaf(&self) -> OsString {
        self.folder.binding().1.to_os_string()
    }
}

/// Where staging folders are created: the active database root's directory and its verified path.
pub(crate) struct StagingRoot {
    pub(crate) directory: File,
    pub(crate) path: PathBuf,
}

/// Creates a registered staging folder. The registry stays locked until the folder's name is in
/// it, so a concurrent root sweep cannot list the folder before it is protected. The entry comes
/// first so that callers bind it first: locals drop in reverse order, so on an early error the
/// folder is removed before its name leaves the registry.
fn create_folder(root: &StagingRoot) -> Result<(LiveEntry, OwnedStagingDir, PathBuf), Error> {
    let mut live = live_set();
    let folder = OwnedStagingDir::create_in(&root.directory, STAGING_PREFIX)?;
    let leaf = folder.binding().1.to_os_string();
    live.insert(leaf.clone());
    drop(live);
    let path = root.path.join(&leaf);
    Ok((LiveEntry(leaf), folder, path))
}

fn staged_name(extension: &str) -> String {
    format!("{STEM}.{}", extension.to_ascii_lowercase())
}

/// A staged copy: the new file's identity and the number of bytes copied.
struct Copied {
    identity: (u64, u64),
    len: u64,
}

/// Copies `source` into a new file `name` of `folder`, checking for cancellation between chunks.
fn copy_into(
    source: &mut impl Read,
    folder: &OwnedStagingDir,
    name: &str,
    cancellation: &CancellationToken,
) -> Result<Copied, Error> {
    let mut target = folder.create_relative_regular(Path::new(name))?;
    let mut buffer = vec![0u8; COPY_CHUNK];
    let mut len = 0u64;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let read = match source.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => read,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error.into()),
        };
        target.write_all(&buffer[..read])?;
        len += read as u64;
    }
    target.flush()?;
    Ok(Copied {
        identity: crate::infra::path_authority::opened_file_identity(&target)?,
        len,
    })
}

/// Writes `bytes` as a new file `name` of `folder`.
fn write_into(folder: &OwnedStagingDir, name: &str, bytes: &[u8]) -> Result<(), Error> {
    let mut target = folder.create_relative_regular(Path::new(name))?;
    target.write_all(bytes)?;
    target.flush()?;
    Ok(())
}

/// Opens the sibling `stem.extension` through the picked file's parent, trying the extension in
/// the picked file's case first and then in the other case (a set copied from Windows can mix
/// them). `None` when neither exists; any other refusal (a symlink, a folder, a device) is an error.
fn open_sibling(
    parent: &File,
    stem: &OsStr,
    extension: &str,
    upper_first: bool,
) -> Result<Option<crate::infra::inode_ownership::OwnedFile>, Error> {
    let lower = extension.to_ascii_lowercase();
    let upper = extension.to_ascii_uppercase();
    let candidates = if upper_first {
        [upper, lower]
    } else {
        [lower, upper]
    };
    for candidate in candidates {
        let mut name = stem.to_os_string();
        name.push(".");
        name.push(&candidate);
        match open_regular_at(parent, &name, RegularFileAccess::ReadOnly) {
            Ok(file) => return Ok(Some(file)),
            Err(error) if error.is_missing_entry() => continue,
            Err(error) => {
                log::warn!(
                    "database import refused a database file: {}",
                    error.diagnostic()
                );
                return Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable));
            }
        }
    }
    Ok(None)
}

/// Copies the picked database and its siblings into a new staging folder.
pub(crate) fn stage_database(
    source: DatabaseSetSource,
    set: DatabaseSet,
    root: &StagingRoot,
    cancellation: &CancellationToken,
) -> Result<StagedDatabase, Error> {
    let DatabaseSetSource {
        mut file,
        parent,
        leaf,
    } = source;
    let picked = Path::new(&leaf);
    let stem = picked
        .file_stem()
        .ok_or(Error::DatabaseImport(DatabaseImportFailure::Unreadable))?;
    let upper_first = picked
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| extension.bytes().any(|byte| byte.is_ascii_uppercase()));
    let (live, folder, path) = create_folder(root)?;
    let headers = set.headers_extension();
    let mut lengths = BTreeMap::new();
    let copied = copy_into(&mut file, &folder, &staged_name(headers), cancellation)?;
    lengths.insert(headers.to_owned(), copied.len);
    drop(file);
    for extension in set.required().iter().skip(1) {
        let mut sibling = open_sibling(&parent, stem, extension, upper_first)?
            .ok_or(Error::DatabaseImport(DatabaseImportFailure::MissingFile))?;
        let copied = copy_into(&mut sibling, &folder, &staged_name(extension), cancellation)?;
        lengths.insert((*extension).to_owned(), copied.len);
    }
    for extension in set.optional() {
        if let Some(mut sibling) = open_sibling(&parent, stem, extension, upper_first)? {
            let copied = copy_into(&mut sibling, &folder, &staged_name(extension), cancellation)?;
            lengths.insert((*extension).to_owned(), copied.len);
        }
    }
    Ok(StagedDatabase {
        headers: path.join(staged_name(headers)),
        folder,
        _live: live,
        lengths,
    })
}

/// A database member of an archive: its stem and extension, when the member sits at the archive's
/// top level. Members in folders (pictures, media) are not database files.
fn top_level(member: &Member) -> Option<(&str, &str)> {
    let name = member.name();
    if name.contains(['\\', '/']) {
        return None;
    }
    let (stem, extension) = name.rsplit_once('.')?;
    (!stem.is_empty()).then_some((stem, extension))
}

/// The one ChessBase database an archive holds: its stem (in lower case: archives made on Windows
/// may spell one set's names in different cases) and set. Only ChessBase sets count: any other
/// member, a SCID index included, is not a database of the archive.
fn archive_database(archive: &Archive) -> Result<(String, DatabaseSet), Error> {
    let mut databases = BTreeSet::new();
    for member in archive.list() {
        if let Some((stem, extension)) = top_level(member) {
            if let Some(set) = DatabaseSet::chessbase_of_extension(extension) {
                databases.insert((stem.to_ascii_lowercase(), set.headers_extension()));
            }
        }
    }
    let mut databases = databases.into_iter();
    match (databases.next(), databases.next()) {
        (None, _) => Err(Error::DatabaseImport(DatabaseImportFailure::NoDatabase)),
        (Some(_), Some(_)) => Err(Error::DatabaseImport(
            DatabaseImportFailure::SeveralDatabases,
        )),
        (Some((stem, headers)), None) => DatabaseSet::chessbase_of_extension(headers)
            .map(|set| (stem, set))
            .ok_or(Error::DatabaseImport(DatabaseImportFailure::NoDatabase)),
    }
}

/// Maps a reader error to the import's typed error, logging the reader's own text (which names
/// host paths) natively only. An operating-system error keeps its kind, so a full disk is still
/// reported as one.
pub(crate) fn reading_failure(error: cbvault_format::Error) -> Error {
    log::warn!("ChessBase import: {error}");
    match error {
        cbvault_format::Error::Io { source, .. } => Error::from(source),
        cbvault_format::Error::MissingFile { .. } => {
            Error::DatabaseImport(DatabaseImportFailure::MissingFile)
        }
        cbvault_format::Error::WrongPassword { .. } => {
            Error::DatabaseImport(DatabaseImportFailure::WrongPassword)
        }
        _ => Error::DatabaseImport(DatabaseImportFailure::Unreadable),
    }
}

fn archive_failure(error: cbvault_format::archive::Error) -> Error {
    match error {
        cbvault_format::archive::Error::Format(error) => reading_failure(error),
        other => {
            log::warn!("ChessBase import: {other}");
            Error::DatabaseImport(DatabaseImportFailure::Unreadable)
        }
    }
}

/// Copies the picked archive into a new staging folder, then unpacks its one database there under
/// the fixed stem and removes the archive copy. `.cbz` archives need their password.
pub(crate) fn stage_archive(
    source: DatabaseSetSource,
    protected: bool,
    password: Option<&str>,
    root: &StagingRoot,
    cancellation: &CancellationToken,
) -> Result<StagedDatabase, Error> {
    let password = match (protected, password) {
        (true, None) => {
            return Err(Error::DatabaseImport(
                DatabaseImportFailure::PasswordRequired,
            ))
        }
        (true, Some(password)) => Some(password),
        (false, _) => None,
    };
    let DatabaseSetSource { mut file, .. } = source;
    let (live, folder, path) = create_folder(root)?;
    let archive_name = if protected {
        "archive.cbz"
    } else {
        "archive.cbv"
    };
    let archive_identity = copy_into(&mut file, &folder, archive_name, cancellation)?.identity;
    drop(file);
    // The copy is app-owned: the reader's file mapping of it cannot be truncated by the user's
    // file changing underneath.
    let archive_path = path.join(archive_name);
    let archive = match password {
        Some(password) => Archive::open_with_password(&archive_path, password),
        None => Archive::open(&archive_path),
    }
    .map_err(archive_failure)?;
    let (stem, set) = archive_database(&archive)?;
    let mut scratch = Scratch::new();
    let mut bytes = Vec::new();
    let mut lengths = BTreeMap::new();
    for member in archive.list() {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let Some((member_stem, extension)) = top_level(member) else {
            continue;
        };
        if !member_stem.eq_ignore_ascii_case(&stem) || !set.uses(extension) {
            continue;
        }
        let extension = extension.to_ascii_lowercase();
        if member.size() > Scratch::DEFAULT_MEMBER_LIMIT as u64 {
            return Err(Error::DatabaseImport(DatabaseImportFailure::MemberTooLarge));
        }
        if lengths.contains_key(&extension) {
            // Two members differing only in case: the database is ambiguous.
            return Err(Error::DatabaseImport(DatabaseImportFailure::Unreadable));
        }
        bytes.clear();
        archive
            .decode_into(member, &mut bytes, &mut scratch)
            .map_err(archive_failure)?;
        write_into(&folder, &staged_name(&extension), &bytes)?;
        lengths.insert(extension, bytes.len() as u64);
    }
    drop(bytes);
    drop(archive);
    if let Some(missing) = set
        .required()
        .iter()
        .find(|extension| !lengths.contains_key(**extension))
    {
        log::warn!("ChessBase import: the archive has no .{missing} file");
        return Err(Error::DatabaseImport(DatabaseImportFailure::MissingFile));
    }
    // The archive copy is no longer needed; it goes with the folder at the latest.
    if let Err(error) = folder.directory().and_then(|directory| {
        crate::infra::fs::remove_entry_at(
            directory,
            OsStr::new(archive_name),
            archive_identity,
            false,
        )
    }) {
        log::warn!(
            "ChessBase import could not remove its archive copy early: {}",
            error.diagnostic()
        );
    }
    Ok(StagedDatabase {
        headers: path.join(staged_name(set.headers_extension())),
        folder,
        _live: live,
        lengths,
    })
}

/// Removes staging folders a crashed import left in the database root, skipping those of running
/// imports. Called by the one-shot database-root orphan sweep, which passes its bound on the
/// root's listing: the bound counts every entry of the root, not only staging folders.
pub(crate) fn sweep_leftovers(
    root: &File,
    listing_bound: usize,
    cancellation: &CancellationToken,
) -> usize {
    let listing = match crate::infra::fs::read_listing_directory_entries_at(
        root,
        cancellation,
        Some(listing_bound),
        &mut is_staging_name,
    ) {
        Ok(listing) => listing,
        Err(Error::Cancellation) => return 0,
        Err(error) => {
            log::warn!(
                "database import staging sweep listing failed: {}",
                error.category()
            );
            return 0;
        }
    };
    let mut removed = 0;
    for entry in &listing.entries {
        if cancellation.is_cancelled() {
            break;
        }
        if entry.kind != crate::infra::fs::DirectoryEntryKind::Directory {
            continue;
        }
        // Held across the removal: a folder registered after this check cannot be this entry,
        // because registration happens under the same lock as creation.
        let live = live_set();
        if live.contains(&entry.name) {
            continue;
        }
        match crate::infra::fs::remove_entry_at(root, &entry.name, entry.identity, true) {
            Ok(()) => removed += 1,
            Err(error) => log::warn!(
                "database import staging sweep could not remove {}: {}",
                entry.name.to_string_lossy(),
                error.category()
            ),
        }
        drop(live);
    }
    removed
}
