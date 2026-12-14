//! Copies a picked ChessBase database, or unpacks a picked archive, into a private staging folder
//! in the database root, so the reader only ever opens app-owned files under a fixed ASCII name.
//!
//! The picked file arrives opened and identity-checked through its `ReadChessBase` grant; its
//! same-stem siblings are opened through the grant's retained parent with `open_regular_at`
//! (no-follow, regular files only). Nothing here follows a symlink or opens a user path by name.

use std::collections::BTreeSet;
use std::ffi::{OsStr, OsString};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use cbvault_format::archive::{Archive, Member, Scratch};
use tokio_util::sync::CancellationToken;

use crate::error::{ChessBaseImportFailure, Error};
use crate::infra::fs::{open_regular_at, OwnedStagingDir, RegularFileAccess};
use crate::infra::path_authority::ChessBaseSourceFiles;

/// Prefix of every staging folder in the database root; the root sweep removes leftovers.
pub(crate) const STAGING_PREFIX: &str = ".chessbase-import";
/// Stem every staged member is written under, whatever the database was called.
const STEM: &str = "db";
/// Bytes copied between two cancellation checks.
const COPY_CHUNK: usize = 1 << 20;

/// The two on-disk generations of a ChessBase database.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Generation {
    /// `.cbh` and its companions.
    Classic,
    /// `.2cbh` and its companions (ChessBase 17 and later).
    TwoCbh,
}

impl Generation {
    /// The members the reader cannot open the database without, the headers first.
    fn required(self) -> &'static [&'static str] {
        match self {
            Self::Classic => &["cbh", "cbg", "cba", "cbp", "cbt", "cbc", "cbs"],
            Self::TwoCbh => &["2cbh", "2cbg", "2lid"],
        }
    }

    /// The members the reader uses when they are there. Search boosters, opening keys and media
    /// are never staged.
    fn optional(self) -> &'static [&'static str] {
        match self {
            Self::Classic => &["cbj", "cbe", "flags", "cbtt", "cbl"],
            Self::TwoCbh => &["2cba", "2lcd", "2lgd"],
        }
    }

    pub(crate) fn headers_extension(self) -> &'static str {
        self.required()[0]
    }

    fn uses(self, extension: &str) -> bool {
        self.required()
            .iter()
            .chain(self.optional())
            .any(|known| known.eq_ignore_ascii_case(extension))
    }

    pub(crate) fn of_extension(extension: &str) -> Option<Self> {
        if extension.eq_ignore_ascii_case("cbh") {
            Some(Self::Classic)
        } else if extension.eq_ignore_ascii_case("2cbh") {
            Some(Self::TwoCbh)
        } else {
            None
        }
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

/// Whether `leaf` is a staging folder name, live or left behind.
pub(crate) fn is_staging_name(leaf: &OsStr) -> bool {
    leaf.to_str()
        .and_then(|name| name.strip_prefix(STAGING_PREFIX))
        .and_then(|rest| rest.strip_prefix('-'))
        .is_some_and(|suffix| uuid::Uuid::parse_str(suffix).is_ok())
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
}

impl StagedDatabase {
    /// The staged headers file (`db.cbh` or `db.2cbh`), the path the reader opens.
    pub(crate) fn headers(&self) -> &Path {
        &self.headers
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

/// Copies `source` into a new file `name` of `folder`, checking for cancellation between chunks.
/// Returns the new file's identity.
fn copy_into(
    source: &mut impl Read,
    folder: &OwnedStagingDir,
    name: &str,
    cancellation: &CancellationToken,
) -> Result<(u64, u64), Error> {
    let mut target = folder.create_relative_regular(Path::new(name))?;
    let mut buffer = vec![0u8; COPY_CHUNK];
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
    }
    target.flush()?;
    crate::infra::path_authority::opened_file_identity(&target)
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
                    "ChessBase import refused a database file: {}",
                    error.diagnostic()
                );
                return Err(Error::ChessBaseImport(ChessBaseImportFailure::Unreadable));
            }
        }
    }
    Ok(None)
}

/// Copies the picked database and its siblings into a new staging folder.
pub(crate) fn stage_database(
    source: ChessBaseSourceFiles,
    generation: Generation,
    root: &StagingRoot,
    cancellation: &CancellationToken,
) -> Result<StagedDatabase, Error> {
    let ChessBaseSourceFiles {
        mut file,
        parent,
        leaf,
    } = source;
    let picked = Path::new(&leaf);
    let stem = picked
        .file_stem()
        .ok_or(Error::ChessBaseImport(ChessBaseImportFailure::Unreadable))?;
    let upper_first = picked
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|extension| extension.bytes().any(|byte| byte.is_ascii_uppercase()));
    let (live, folder, path) = create_folder(root)?;
    let headers = generation.headers_extension();
    copy_into(&mut file, &folder, &staged_name(headers), cancellation)?;
    drop(file);
    for extension in generation.required().iter().skip(1) {
        let mut sibling = open_sibling(&parent, stem, extension, upper_first)?
            .ok_or(Error::ChessBaseImport(ChessBaseImportFailure::MissingFile))?;
        copy_into(&mut sibling, &folder, &staged_name(extension), cancellation)?;
    }
    for extension in generation.optional() {
        if let Some(mut sibling) = open_sibling(&parent, stem, extension, upper_first)? {
            copy_into(&mut sibling, &folder, &staged_name(extension), cancellation)?;
        }
    }
    Ok(StagedDatabase {
        headers: path.join(staged_name(headers)),
        folder,
        _live: live,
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

/// The one database an archive holds: its stem (in lower case: archives made on Windows may spell
/// one set's names in different cases) and generation.
fn archive_database(archive: &Archive) -> Result<(String, Generation), Error> {
    let mut databases = BTreeSet::new();
    for member in archive.list() {
        if let Some((stem, extension)) = top_level(member) {
            if let Some(generation) = Generation::of_extension(extension) {
                databases.insert((stem.to_ascii_lowercase(), generation == Generation::TwoCbh));
            }
        }
    }
    let mut databases = databases.into_iter();
    match (databases.next(), databases.next()) {
        (None, _) => Err(Error::ChessBaseImport(ChessBaseImportFailure::NoDatabase)),
        (Some(_), Some(_)) => Err(Error::ChessBaseImport(
            ChessBaseImportFailure::SeveralDatabases,
        )),
        (Some((stem, two)), None) => Ok((
            stem,
            if two {
                Generation::TwoCbh
            } else {
                Generation::Classic
            },
        )),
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
            Error::ChessBaseImport(ChessBaseImportFailure::MissingFile)
        }
        cbvault_format::Error::WrongPassword { .. } => {
            Error::ChessBaseImport(ChessBaseImportFailure::WrongPassword)
        }
        _ => Error::ChessBaseImport(ChessBaseImportFailure::Unreadable),
    }
}

fn archive_failure(error: cbvault_format::archive::Error) -> Error {
    match error {
        cbvault_format::archive::Error::Format(error) => reading_failure(error),
        other => {
            log::warn!("ChessBase import: {other}");
            Error::ChessBaseImport(ChessBaseImportFailure::Unreadable)
        }
    }
}

/// Copies the picked archive into a new staging folder, then unpacks its one database there under
/// the fixed stem and removes the archive copy. `.cbz` archives need their password.
pub(crate) fn stage_archive(
    source: ChessBaseSourceFiles,
    protected: bool,
    password: Option<&str>,
    root: &StagingRoot,
    cancellation: &CancellationToken,
) -> Result<StagedDatabase, Error> {
    let password = match (protected, password) {
        (true, None) => {
            return Err(Error::ChessBaseImport(
                ChessBaseImportFailure::PasswordRequired,
            ))
        }
        (true, Some(password)) => Some(password),
        (false, _) => None,
    };
    let ChessBaseSourceFiles { mut file, .. } = source;
    let (live, folder, path) = create_folder(root)?;
    let archive_name = if protected {
        "archive.cbz"
    } else {
        "archive.cbv"
    };
    let archive_identity = copy_into(&mut file, &folder, archive_name, cancellation)?;
    drop(file);
    // The copy is app-owned: the reader's file mapping of it cannot be truncated by the user's
    // file changing underneath.
    let archive_path = path.join(archive_name);
    let archive = match password {
        Some(password) => Archive::open_with_password(&archive_path, password),
        None => Archive::open(&archive_path),
    }
    .map_err(archive_failure)?;
    let (stem, generation) = archive_database(&archive)?;
    let mut scratch = Scratch::new();
    let mut bytes = Vec::new();
    let mut staged = BTreeSet::new();
    for member in archive.list() {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let Some((member_stem, extension)) = top_level(member) else {
            continue;
        };
        if !member_stem.eq_ignore_ascii_case(&stem) || !generation.uses(extension) {
            continue;
        }
        let extension = extension.to_ascii_lowercase();
        if member.size() > Scratch::DEFAULT_MEMBER_LIMIT as u64 {
            return Err(Error::ChessBaseImport(
                ChessBaseImportFailure::MemberTooLarge,
            ));
        }
        if !staged.insert(extension.clone()) {
            // Two members differing only in case: the database is ambiguous.
            return Err(Error::ChessBaseImport(ChessBaseImportFailure::Unreadable));
        }
        bytes.clear();
        archive
            .decode_into(member, &mut bytes, &mut scratch)
            .map_err(archive_failure)?;
        write_into(&folder, &staged_name(&extension), &bytes)?;
    }
    drop(bytes);
    drop(archive);
    if let Some(missing) = generation
        .required()
        .iter()
        .find(|extension| !staged.contains(**extension))
    {
        log::warn!("ChessBase import: the archive has no .{missing} file");
        return Err(Error::ChessBaseImport(ChessBaseImportFailure::MissingFile));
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
        headers: path.join(staged_name(generation.headers_extension())),
        folder,
        _live: live,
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
                "ChessBase staging sweep listing failed: {}",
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
                "ChessBase staging sweep could not remove {}: {}",
                entry.name.to_string_lossy(),
                error.category()
            ),
        }
        drop(live);
    }
    removed
}
