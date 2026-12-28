//! Background fail-closed mark-and-sweep for unreferenced scoresheet photos.
//!
//! Runs once per process after startup when the application-data instance lock is held, waits for
//! the startup reconciliation of path owners and any startup database folder-switch migration gate,
//! executes blocking I/O off the Tokio worker pool via [`BLOCKING_GATEWAY`], and is cancelled
//! cleanly on application exit.
//!
//! It lists the stored photos first. The mark sources are read only while a photo older than the
//! grace period is still unnamed. Without one, only the entries without an owner are read (see
//! below), and without any stored photo nothing is.
//!
//! Mark sources:
//! - Library PGN files including the Library trash (`.en-croissant-trash`), enumerated
//!   descriptor-relative, no-follow, depth- and entry-bounded, with ASCII case-insensitive `.pgn`
//!   matching;
//! - `ScoresheetPhotos` tables (absent table = no references) of the databases anywhere below the
//!   default, legacy and registered database folders, whether or not Studio has listed the
//!   subfolder before. The walk is the one used for PGN files, so hidden folders count too; only
//!   Studio's own import staging folders are left out, because they hold unfinished copies that
//!   another sweep deletes. Databases are opened read-only through the bound SQLite authority;
//! - Every PGN file, PGN workspace, database root, and database currently registered in
//!   [`PathAuthority`], opened through the authority rather than by stored pathname;
//! - Native workspace-session leaves (`<app_data>/workspace-session/`), decoded from
//!   `LZString.compressToUTF16(JSON)` or legacy plain JSON, reading `headers.other`;
//! - The Coach notebook's lesson pictures (`coach/notebook.db3`, `Entries.PictureId` since schema
//!   6), read only through [`lesson_picture_ids_for_sweep`]. Its backups are not read: a restored
//!   older backup can name a picture that was removed after its lesson was deleted;
//! - Every version the version history keeps, because restoring one brings its games back. The ids
//!   of a PGN version are recorded beside it, so a later start need not read it again. Versions
//!   are read after the live files: a version Studio takes for a change is stored before the file
//!   changes, so such a change during the sweep cannot hide a reference from both. Not every change
//!   takes a version (at most one an hour), and only what a kept version names is kept for it.
//!
//! Fail-closed invariant: any unreadable or undecodable location, any skipped, quarantined, or
//! omitted session leaf, any unresolved database folder-switch journal, or any exceeded scan bound
//! (depth, entries, files, bytes) aborts the sweep with zero deletions and logs one abort line
//! naming the location class and error category. The one exception is a registered entry provably
//! gone (`PathAuthority::registered_entry_is_gone`): it refers to nothing and is skipped and
//! counted. An entry on a drive that is not connected, a changed one, and a missing Databases or
//! Library folder that is still in use abort.
//!
//! Entries without an owner: startup reconciliation does not drop a folder this sweep reads, nor a
//! file outside of all of them, because its photos would lose their only reference. The sweep drops
//! such an entry after it read all of it without finding a stored photo, proved it gone, or found
//! no photo stored at all; also when the deletion part aborted or had nothing to do
//! ([`drop_unowned_entries`]). One it could not read stays.
//!
//! Known limit: PGN files are looked for below the Library folders and databases below the Databases
//! folders. A file copied or moved outside Studio to any other place that is not registered keeps
//! only the reference; if every copy the sweep can find is deleted or moved away, the photo is
//! removed after the 24-hour grace period.

use crate::infra::path_authority::Place;
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    ffi::OsStr,
    fmt,
    io::Read,
    sync::Arc,
    time::{Duration, SystemTime},
};

use rusqlite::{Connection, OpenFlags};
use tokio::sync::{Mutex as AsyncMutex, Notify};
use tokio_util::sync::CancellationToken;

use super::notebook::lesson_picture_ids_for_sweep;
use super::scoresheet_photo_store::{
    is_valid_photo_id, lock_store, validate_scoresheet_photos_tag, MAX_SCORESHEET_PHOTOS_TAG_LEN,
    SCORESHEET_PHOTOS_TAG,
};
use crate::{
    db::bound_sqlite::{BoundDatabase, SqliteMode},
    error::{Error, ErrorCategory},
    infra::{
        blocking::BLOCKING_GATEWAY,
        fs::{
            is_atomic_temp_name, open_regular_at, probe_regular_file_at, read_directory_entries_at,
            remove_atomic_temp_orphan_at, AtomicTempSweepOutcome, DirectoryEntry,
            DirectoryEntryKind, RegularFileAccess,
        },
        inode_ownership::OwnedFile,
        path_authority::{
            open_existing_app_owned_default_dir, open_existing_visible_default_dir,
            opened_file_identity, with_app_default_lookups, AppDataDir, AppOwnedDefaultRoot,
            DatabaseFileTarget, DatabaseHandle, DatabaseRootHandle, DefaultDirLookups,
            FileWorkspaceHandle, FolderSwitchCoordinator, FolderSwitchKind, PathAuthority,
            PathOperation, PathRef, PhotoSweepAuthoritySnapshot, SharedPathAuthority,
            SweepDirectory, VisibleDefaultKind, MAX_DATABASE_TREE_DEPTH,
        },
        staging_folders::is_staging_name,
    },
    native_databases,
    version_history::store::{StoredPayload, VersionKind, VersionStore},
    workspace_session::{
        list_names_in, read_fixed_in, read_keys_in, WorkspaceSessionLeafState, QUARANTINE_PREFIX,
        WORKSPACE_SESSION_READ_MAX_KEYS,
    },
};

/// Grace period before an unmarked photo leaf is eligible for deletion (24 hours).
const PHOTO_SWEEP_GRACE: Duration = Duration::from_secs(24 * 60 * 60);
/// Minimum age before an unlocked `.atomic-<UUID>` temporary in the photo root is removed.
const ATOMIC_TEMP_ORPHAN_GRACE: Duration = Duration::from_secs(60);
/// Default read chunk size for streaming PGN scanning.
const PGN_SCAN_CHUNK_BYTES: usize = 64 * 1024;
/// Overlap window retained between PGN read chunks; must exceed the maximum valid tag line length.
const PGN_SCAN_OVERLAP_BYTES: usize = 1024;
/// As deep as Studio lists a Databases folder, so a file it shows is never out of reach. The Library
/// listing has the same bound of its own (`MAX_WORKSPACE_LISTING_DEPTH` in `file_workspace.rs`).
const MAX_SCAN_DEPTH: usize = MAX_DATABASE_TREE_DEPTH;
const MAX_SCAN_ENTRIES: usize = 65_536;
const MAX_SCAN_FILES: usize = 16_384;
const MAX_PGN_FILE_BYTES: u64 = 512 * 1024 * 1024;
const MAX_TOTAL_PGN_BYTES: u64 = 2 * 1024 * 1024 * 1024;
const MAX_PHOTO_SWEEP_ENTRIES: usize = 16_384;
const MAX_SESSION_DIR_ENTRIES: usize = 4_096;
const MAX_DECODED_SESSION_UTF16_UNITS: usize = 32 * 1024 * 1024;
const MAX_DECODED_SESSION_DICT_ENTRIES: usize = 1_048_576;
const SQLITE_BUSY_TIMEOUT: Duration = Duration::from_secs(2);
const SWEEP_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(2);
/// UTF-16 codepoint offset added by `LZString.compressToUTF16` (0x20, ASCII space).
const LZ_UTF16_CODE_OFFSET: u16 = 32;
/// Upper bound on LZW bit width before failing closed with `ResourceLimit`.
const LZ_MAX_CODE_BITS: u32 = 24;

/// Scan bounds varied in tests; hitting any bound aborts fail-closed with zero deletions.
#[derive(Clone, Copy, Debug)]
struct SweepLimits {
    pgn_chunk_bytes: usize,
    pgn_overlap_bytes: usize,
    max_scan_depth: usize,
    max_scan_entries: usize,
    max_scan_files: usize,
    max_pgn_file_bytes: u64,
    max_total_pgn_bytes: u64,
    max_photo_entries: usize,
}

impl Default for SweepLimits {
    fn default() -> Self {
        Self {
            pgn_chunk_bytes: PGN_SCAN_CHUNK_BYTES,
            pgn_overlap_bytes: PGN_SCAN_OVERLAP_BYTES,
            max_scan_depth: MAX_SCAN_DEPTH,
            max_scan_entries: MAX_SCAN_ENTRIES,
            max_scan_files: MAX_SCAN_FILES,
            max_pgn_file_bytes: MAX_PGN_FILE_BYTES,
            max_total_pgn_bytes: MAX_TOTAL_PGN_BYTES,
            max_photo_entries: MAX_PHOTO_SWEEP_ENTRIES,
        }
    }
}

impl SweepLimits {
    /// The byte limits bound work that is repeated at every start. What normally need not be read
    /// again is read to its end, whatever its size.
    fn for_reading_once(self) -> Self {
        Self {
            max_pgn_file_bytes: u64::MAX,
            max_total_pgn_bytes: u64::MAX,
            ..self
        }
    }
}

/// Location class reported in the single abort log line when the sweep fails closed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum SweepLocation {
    Lifecycle,
    Authority,
    LibraryPgn,
    LibraryDatabase,
    RegisteredPgn,
    RegisteredDatabase,
    WorkspaceSession,
    Notebook,
    VersionHistory,
    PhotoStore,
}

impl fmt::Display for SweepLocation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Lifecycle => f.write_str("lifecycle"),
            Self::Authority => f.write_str("authority"),
            Self::LibraryPgn => f.write_str("library_pgn"),
            Self::LibraryDatabase => f.write_str("library_database"),
            Self::RegisteredPgn => f.write_str("registered_pgn"),
            Self::RegisteredDatabase => f.write_str("registered_database"),
            Self::WorkspaceSession => f.write_str("workspace_session"),
            Self::Notebook => f.write_str("notebook"),
            Self::VersionHistory => f.write_str("version_history"),
            Self::PhotoStore => f.write_str("photo_store"),
        }
    }
}

/// Fail-closed abort reason carrying only a closed location class and error category (no paths).
/// When cancellation occurs mid-deletion inside the photo store after one or more removals,
/// `partial` records the real counts deleted before stopping.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct SweepAbort {
    location: SweepLocation,
    category: ErrorCategory,
    partial: Option<SweepSummary>,
}

impl SweepAbort {
    fn new(location: SweepLocation, category: ErrorCategory) -> Self {
        Self {
            location,
            category,
            partial: None,
        }
    }

    fn from_error(location: SweepLocation, error: &Error) -> Self {
        Self {
            location,
            category: error.category(),
            partial: None,
        }
    }

    fn cancelled_in_photo_store(summary: SweepSummary) -> Self {
        let partial = (summary.deleted > 0 || summary.temps_removed > 0).then_some(summary);
        Self {
            location: SweepLocation::PhotoStore,
            category: ErrorCategory::Cancellation,
            partial,
        }
    }

    fn log_message(&self) -> String {
        match self.partial {
            Some(summary) => format!(
                "scoresheet photo sweep aborted at {}: {} (partial: marked={}, deleted={}, kept={}, temps_removed={}, errors={})",
                self.location,
                self.category,
                summary.marked,
                summary.deleted,
                summary.kept,
                summary.temps_removed,
                summary.errors,
            ),
            None => format!(
                "scoresheet photo sweep aborted at {}: {} (zero deletions)",
                self.location, self.category,
            ),
        }
    }
}

/// Counters logged once when a sweep completes.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct SweepSummary {
    marked: usize,
    deleted: usize,
    kept: usize,
    temps_removed: usize,
    errors: usize,
    /// Registered files and folders skipped because they are provably gone.
    missing_registered: usize,
}

/// Owned handle for the once-per-process background scoresheet photo sweep.
/// Disabled when `app_data_locked` is false; cancelled and joined on application exit.
pub(crate) struct ScoresheetPhotoSweep(Option<SweepOwner>);

struct SweepOwner {
    cancellation: CancellationToken,
    task: AsyncMutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl ScoresheetPhotoSweep {
    /// Starts the background sweep once when the application-data instance lock is held.
    /// Returns an inactive handle without spawning anything when `app_data_locked` is false.
    /// It runs once `owners_reconciled` is told, which decides the entries without an owner.
    /// `versions` is `None` when the version history could not be opened; the sweep then aborts.
    pub(crate) fn start<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        authority: SharedPathAuthority,
        folder_switch: FolderSwitchCoordinator,
        owners_reconciled: Arc<Notify>,
        versions: Option<Arc<VersionStore>>,
        app_data_locked: bool,
    ) -> Self {
        if !app_data_locked {
            return Self(None);
        }
        let app_handle = app.clone();
        Self::spawn_with_runner(folder_switch, owners_reconciled, move |token| {
            let app_data = match AppDataDir::for_app(&app_handle) {
                Ok(data) => data,
                Err(error) => {
                    return Err(SweepAbort::from_error(SweepLocation::PhotoStore, &error));
                }
            };
            match with_app_default_lookups(&app_handle, |lookups| {
                Ok(run_sweep(
                    &app_data,
                    lookups,
                    &authority,
                    versions.as_deref(),
                    SystemTime::now(),
                    &SweepLimits::default(),
                    token,
                ))
            }) {
                Ok(inner) => inner,
                Err(error) => Err(SweepAbort::from_error(SweepLocation::Authority, &error)),
            }
        })
    }

    fn spawn_with_runner<F>(
        folder_switch: FolderSwitchCoordinator,
        owners_reconciled: Arc<Notify>,
        runner: F,
    ) -> Self
    where
        F: FnOnce(&CancellationToken) -> Result<SweepSummary, SweepAbort> + Send + 'static,
    {
        let cancellation = CancellationToken::new();
        let task_token = cancellation.clone();
        let handle = tauri::async_runtime::spawn(async move {
            tokio::select! {
                () = owners_reconciled.notified() => {}
                () = task_token.cancelled() => return,
            }
            if let Err(error) = folder_switch
                .wait_for_migration(FolderSwitchKind::Database, Some(&task_token))
                .await
            {
                log::warn!(
                    "scoresheet photo sweep aborted at {}: {} (zero deletions)",
                    SweepLocation::LibraryDatabase,
                    error.category()
                );
                return;
            }
            let outcome = BLOCKING_GATEWAY
                .spawn_cancellable(task_token, move |token| Ok(runner(token)))
                .await;

            match outcome {
                Ok(Ok(summary)) => {
                    log::info!(
                        "scoresheet photo sweep finished: marked={}, deleted={}, kept={}, temps_removed={}, errors={}, missing_registered={}",
                        summary.marked,
                        summary.deleted,
                        summary.kept,
                        summary.temps_removed,
                        summary.errors,
                        summary.missing_registered
                    );
                }
                Ok(Err(abort)) => {
                    log::warn!("{}", abort.log_message());
                }
                Err(error) => {
                    log::warn!(
                        "scoresheet photo sweep aborted at {}: {} (zero deletions)",
                        SweepLocation::Lifecycle,
                        error.category()
                    );
                }
            }
        });
        Self(Some(SweepOwner {
            cancellation,
            task: AsyncMutex::new(Some(handle)),
        }))
    }

    /// Cancels the background sweep and waits up to [`SWEEP_SHUTDOWN_TIMEOUT`] for it to exit.
    pub(crate) async fn shutdown(&self) {
        let Some(owner) = &self.0 else {
            return;
        };
        owner.cancellation.cancel();
        let handle = owner.task.lock().await.take();
        if let Some(handle) = handle {
            let _ = tokio::time::timeout(SWEEP_SHUTDOWN_TIMEOUT, handle).await;
        }
    }
}

/// The stored photos and which of them a source named so far.
#[derive(Default)]
struct Marks {
    /// Every photo in the store.
    stored: HashSet<String>,
    /// The photos past the grace period that nothing named yet. Only these are ever deleted.
    unnamed: HashSet<String>,
    /// Every id a source named, stored or not.
    marked: HashSet<String>,
}

impl Marks {
    /// Returns whether `found` names a stored photo.
    fn add(&mut self, found: HashSet<String>) -> bool {
        let mut names_stored = false;
        for id in found {
            names_stored |= self.stored.contains(&id);
            self.unnamed.remove(&id);
            self.marked.insert(id);
        }
        names_stored
    }
}

/// When a scan has learned enough to leave the rest unread.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Goal {
    /// Every photo past the grace period is named.
    NameEveryPhoto,
    /// The place being read names any stored photo.
    FindOnePhoto,
}

/// One sweep's reading of files and folders.
struct Scan<'a> {
    marks: Marks,
    counters: ScanCounters,
    goal: Goal,
    /// Registered entries that are provably gone.
    gone: BTreeSet<String>,
    limits: SweepLimits,
    cancellation: &'a CancellationToken,
}

#[derive(Default)]
struct ScanCounters {
    entries: usize,
    files: usize,
    pgn_bytes: u64,
    visited_pgn_dirs: HashSet<(u64, u64)>,
    visited_db_dirs: HashSet<(u64, u64)>,
    /// The files read to their end, and whether they name a stored photo.
    read_pgns: HashMap<(u64, u64), bool>,
    read_dbs: HashMap<(u64, u64), bool>,
}

impl ScanCounters {
    fn count_file(
        &mut self,
        location: SweepLocation,
        limits: &SweepLimits,
    ) -> Result<(), SweepAbort> {
        if self.files >= limits.max_scan_files {
            return Err(SweepAbort::new(location, ErrorCategory::ResourceLimit));
        }
        self.files += 1;
        Ok(())
    }
}

fn check_cancelled(
    location: SweepLocation,
    cancellation: &CancellationToken,
) -> Result<(), SweepAbort> {
    if cancellation.is_cancelled() {
        return Err(SweepAbort::new(location, ErrorCategory::Cancellation));
    }
    Ok(())
}

/// Compares bytes, so a name that is not valid UTF-8 is read like any other.
fn has_ascii_extension(name: &OsStr, expected: &str) -> bool {
    let name = name.as_encoded_bytes();
    name.iter()
        .rposition(|byte| *byte == b'.')
        .is_some_and(|dot| name[dot + 1..].eq_ignore_ascii_case(expected.as_bytes()))
}

fn mark_tag_value(raw: &str, marked: &mut HashSet<String>) {
    if let Some(valid) = validate_scoresheet_photos_tag(raw) {
        for id in valid.split(',') {
            marked.insert(id.to_owned());
        }
    }
}

/// Runs the complete mark-and-sweep synchronously using an injected `now` and explicit `limits`.
/// Returns `Err(SweepAbort)` with zero deletions if any mark source fails or hits a bound.
fn run_sweep(
    app_data: &AppDataDir,
    lookups: &DefaultDirLookups<'_>,
    authority: &SharedPathAuthority,
    versions: Option<&VersionStore>,
    now: SystemTime,
    limits: &SweepLimits,
    cancellation: &CancellationToken,
) -> Result<SweepSummary, SweepAbort> {
    check_cancelled(SweepLocation::Authority, cancellation)?;
    let mut scan = Scan {
        marks: list_photos(app_data, now, limits, cancellation)?,
        counters: ScanCounters::default(),
        goal: Goal::NameEveryPhoto,
        gone: BTreeSet::new(),
        limits: *limits,
        cancellation,
    };
    // Snapshot registered handles from PathAuthority without holding its lock during I/O.
    let snapshot = authority
        .with_mut(|auth| auth.photo_sweep_snapshot())
        .map_err(Error::from)
        .and_then(|snapshot| snapshot);

    let swept = scan
        .mark_every_source(app_data, lookups, authority, versions, &snapshot)
        .and_then(|()| {
            // Only reached when every photo is named or every mark source completed cleanly.
            let mut summary = sweep_photo_root(app_data, &scan.marks, now, limits, cancellation)?;
            summary.missing_registered = scan.gone.len();
            Ok(summary)
        });
    match &snapshot {
        Ok(snapshot) => drop_unowned_entries(authority, snapshot, &mut scan),
        Err(error) => log::warn!(
            "scoresheet photo sweep kept unused registered paths, the path registry is not usable: {}",
            error.category()
        ),
    }
    swept
}

/// Lists the photo store. A photo whose age cannot be read counts as old, so that the deletion
/// step reports it.
fn list_photos(
    app_data: &AppDataDir,
    now: SystemTime,
    limits: &SweepLimits,
    cancellation: &CancellationToken,
) -> Result<Marks, SweepAbort> {
    let abort = |error: Error| SweepAbort::from_error(SweepLocation::PhotoStore, &error);
    let mut marks = Marks::default();
    let Some(photo_dir) =
        open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::ScoresheetPhotos, false)
            .map_err(abort)?
    else {
        return Ok(marks);
    };
    let entries = read_directory_entries_at(
        photo_dir.descriptor(),
        cancellation,
        Some(limits.max_photo_entries),
        &mut |_| true,
    )
    .map_err(abort)?;
    for entry in entries {
        check_cancelled(SweepLocation::PhotoStore, cancellation)?;
        let Some(id) = photo_id_of(&entry) else {
            continue;
        };
        let old = match probe_regular_file_at(photo_dir.descriptor(), &entry.name) {
            Ok(probe) => is_past_grace(probe.modified, now),
            Err(error) if error.is_missing_entry() => continue,
            Err(_) => true,
        };
        if old {
            marks.unnamed.insert(id.clone());
        }
        marks.stored.insert(id);
    }
    Ok(marks)
}

/// The id of a photo leaf; `None` for everything else in the store.
fn photo_id_of(entry: &DirectoryEntry) -> Option<String> {
    let id = entry.name.to_str()?.to_ascii_lowercase();
    (entry.kind == DirectoryEntryKind::RegularFile && is_valid_photo_id(&id)).then_some(id)
}

fn is_past_grace(modified: SystemTime, now: SystemTime) -> bool {
    now.duration_since(modified)
        .is_ok_and(|age| age > PHOTO_SWEEP_GRACE)
}

/// Drops the registered entries without an owner that are gone or name no stored photo, reading
/// them to their end. One that cannot be read stays and does not hold up the others. With no photo
/// stored there is nothing to read for.
fn drop_unowned_entries(
    authority: &SharedPathAuthority,
    snapshot: &PhotoSweepAuthoritySnapshot,
    scan: &mut Scan<'_>,
) {
    let mut free = snapshot.held.clone();
    let mut unreadable = Vec::new();
    if !scan.marks.stored.is_empty() {
        scan.goal = Goal::FindOnePhoto;
        // An entry that names no photo is dropped afterwards. One that does is read at every start,
        // a folder up to the first file that names one.
        scan.limits = scan.limits.for_reading_once();
        // A Library over the limits must not keep these entries for good.
        scan.counters.entries = 0;
        scan.counters.files = 0;
        // Files first, so that one huge folder does not reach the limits before them.
        for handle in &snapshot.pgn_files {
            keep_unless_free(&mut free, &mut unreadable, handle.path_ref(), || {
                scan.read_registered_pgn(authority, handle)
            });
        }
        for handle in &snapshot.database_files {
            keep_unless_free(&mut free, &mut unreadable, handle.path_ref(), || {
                scan.read_registered_database(authority, handle)
            });
        }
        for handle in &snapshot.pgn_workspaces {
            keep_unless_free(&mut free, &mut unreadable, handle.path_ref(), || {
                scan.read_library_folder(authority, handle)
            });
        }
        for handle in &snapshot.database_roots {
            keep_unless_free(&mut free, &mut unreadable, handle.path_ref(), || {
                scan.read_database_folder(authority, handle)
            });
        }
        if scan.cancellation.is_cancelled() {
            return;
        }
        if let Some(first) = unreadable.first() {
            log::warn!(
                "scoresheet photo sweep kept {} unused registered path(s) it could not read, the first at {}: {}",
                unreadable.len(),
                first.location,
                first.category
            );
        }
    }
    // Among these are subfolders of a Databases folder that was given up. No listing retires them.
    free.extend(scan.gone.iter().cloned());
    if free.is_empty() {
        return;
    }
    match authority
        .with_mut(|auth| auth.drop_swept_entries(&free))
        .map_err(Error::from)
        .and_then(|released| released)
    {
        Ok(0) => {}
        Ok(released) => {
            log::info!("scoresheet photo sweep dropped {released} unused registered path(s)");
        }
        Err(error) => log::warn!(
            "scoresheet photo sweep could not confirm that unused registered paths were dropped: {}",
            error.category()
        ),
    }
}

/// Takes `id` out of `free` when it names a stored photo or cannot be read.
fn keep_unless_free(
    free: &mut BTreeSet<String>,
    unreadable: &mut Vec<SweepAbort>,
    id: &PathRef,
    names_a_photo: impl FnOnce() -> Result<bool, SweepAbort>,
) {
    if !free.contains(&id.id) {
        return;
    }
    match names_a_photo() {
        Ok(false) => return,
        Ok(true) => {}
        Err(failure) => unreadable.push(failure),
    }
    free.remove(&id.id);
}

impl Scan<'_> {
    fn every_old_photo_is_named(&self) -> bool {
        self.marks.unnamed.is_empty()
    }

    /// Whether the rest of a folder can stay unread; `named` tells whether it named a stored photo
    /// so far.
    fn is_done(&self, named: bool) -> bool {
        match self.goal {
            Goal::NameEveryPhoto => self.every_old_photo_is_named(),
            Goal::FindOnePhoto => named,
        }
    }

    /// Reads the mark sources until every photo past the grace period is named.
    fn mark_every_source(
        &mut self,
        app_data: &AppDataDir,
        lookups: &DefaultDirLookups<'_>,
        authority: &SharedPathAuthority,
        versions: Option<&VersionStore>,
        snapshot: &Result<PhotoSweepAuthoritySnapshot, Error>,
    ) -> Result<(), SweepAbort> {
        if self.every_old_photo_is_named() {
            return Ok(());
        }
        let snapshot = snapshot
            .as_ref()
            .map_err(|error| SweepAbort::from_error(SweepLocation::Authority, error))?;

        // 1. Default Library PGN root (absent = no references; unreadable = abort).
        let library_abort =
            |error: Error| SweepAbort::from_error(SweepLocation::LibraryPgn, &error);
        if let Some(root) = open_existing_visible_default_dir(lookups, VisibleDefaultKind::Pgn)
            .map_err(library_abort)?
        {
            let dir = root.sweep_directory().map_err(library_abort)?;
            self.read_tree(TreeFiles::Pgn, &dir, 0)?;
        }

        // 2. Registered Library PGN workspaces (including their .en-croissant-trash directories).
        for workspace in &snapshot.pgn_workspaces {
            if self.every_old_photo_is_named() {
                return Ok(());
            }
            self.read_library_folder(authority, workspace)?;
        }

        // 3. Registered individual PGN files, opened through PathAuthority.
        for handle in &snapshot.pgn_files {
            if self.every_old_photo_is_named() {
                return Ok(());
            }
            self.read_registered_pgn(authority, handle)?;
        }

        // 4. Library database folders with everything below them: visible default, legacy app-data
        //    default, and registered roots and subfolders. A folder reached twice is read once.
        if self.every_old_photo_is_named() {
            return Ok(());
        }
        let database_abort =
            |error: Error| SweepAbort::from_error(SweepLocation::LibraryDatabase, &error);
        let default_db_dir =
            open_existing_visible_default_dir(lookups, VisibleDefaultKind::Databases)
                .map_err(database_abort)?;
        let legacy_db_dir =
            open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::Databases, false)
                .map_err(database_abort)?;
        for root in [default_db_dir, legacy_db_dir].into_iter().flatten() {
            let dir = root.sweep_directory().map_err(database_abort)?;
            self.read_tree(TreeFiles::Databases, &dir, 0)?;
        }
        for root in &snapshot.database_roots {
            if self.every_old_photo_is_named() {
                return Ok(());
            }
            self.read_database_folder(authority, root)?;
        }

        // 5. Registered individual databases, opened through PathAuthority.
        for handle in &snapshot.database_files {
            if self.every_old_photo_is_named() {
                return Ok(());
            }
            self.read_registered_database(authority, handle)?;
        }

        // 6. Native workspace-session leaves (open and restorable tabs).
        if self.every_old_photo_is_named() {
            return Ok(());
        }
        let mut open_tabs = HashSet::new();
        scan_workspace_session(app_data, &mut open_tabs, self.cancellation)?;
        self.marks.add(open_tabs);

        // 7. The Coach notebook's lesson pictures; any notebook that cannot be read aborts.
        if self.every_old_photo_is_named() {
            return Ok(());
        }
        check_cancelled(SweepLocation::Notebook, self.cancellation)?;
        let lesson_pictures = lesson_picture_ids_for_sweep(app_data, self.cancellation)
            .map_err(|category| SweepAbort::new(SweepLocation::Notebook, category))?;
        self.marks.add(lesson_pictures.into_iter().collect());

        // 8. Kept versions, after every live file (see the module documentation).
        self.read_version_history(versions)
    }

    /// Opens a registered entry through the authority; `None`, and noted, when it is gone.
    fn open_registered<T>(
        &mut self,
        authority: &SharedPathAuthority,
        location: SweepLocation,
        id: &PathRef,
        open: impl FnOnce(&mut PathAuthority) -> Result<T, Error>,
    ) -> Result<Option<T>, SweepAbort> {
        check_cancelled(location, self.cancellation)?;
        let opened = authority
            .with_paths(&[Place::Stored(id)], |auth| {
                auth.open_for_photo_sweep(id, open)
            })
            .and_then(|opened| opened)
            .map_err(|error| SweepAbort::from_error(location, &error))?;
        if opened.is_none() {
            self.gone.insert(id.id.clone());
        }
        Ok(opened)
    }

    // The four readers of registered entries return whether the entry names a stored photo.

    fn read_library_folder(
        &mut self,
        authority: &SharedPathAuthority,
        workspace: &FileWorkspaceHandle,
    ) -> Result<bool, SweepAbort> {
        let files = TreeFiles::Pgn;
        let dir =
            self.open_registered(authority, files.location(), workspace.path_ref(), |auth| {
                auth.open_pgn_workspace_for_sweep(workspace)
            })?;
        self.read_registered_folder(files, dir)
    }

    fn read_database_folder(
        &mut self,
        authority: &SharedPathAuthority,
        root: &DatabaseRootHandle,
    ) -> Result<bool, SweepAbort> {
        let files = TreeFiles::Databases;
        let dir = self.open_registered(authority, files.location(), root.path_ref(), |auth| {
            auth.open_database_root_for_sweep(root)
        })?;
        self.read_registered_folder(files, dir)
    }

    fn read_registered_folder(
        &mut self,
        files: TreeFiles,
        dir: Option<SweepDirectory>,
    ) -> Result<bool, SweepAbort> {
        let Some(dir) = dir else {
            return Ok(false);
        };
        if self.goal == Goal::FindOnePhoto {
            // The answer is for this folder alone, so what an earlier one shares with it counts.
            files.visited_dirs(&mut self.counters).clear();
        }
        self.read_tree(files, &dir, 0)
    }

    fn read_registered_pgn(
        &mut self,
        authority: &SharedPathAuthority,
        handle: &FileWorkspaceHandle,
    ) -> Result<bool, SweepAbort> {
        let location = SweepLocation::RegisteredPgn;
        let id = handle.path_ref();
        let opened = self.open_registered(authority, location, id, |auth| {
            auth.resolve(id, PathOperation::ReadPgn, &[])?
                .pgn_snapshot()
        })?;
        opened.map_or(Ok(false), |mut pgn| self.read_pgn(&mut pgn.file, location))
    }

    fn read_registered_database(
        &mut self,
        authority: &SharedPathAuthority,
        handle: &DatabaseHandle,
    ) -> Result<bool, SweepAbort> {
        let location = SweepLocation::RegisteredDatabase;
        let opened = self.open_registered(authority, location, handle.path_ref(), |auth| {
            auth.database_file_target(handle, PathOperation::DatabaseRead)
        })?;
        opened.map_or(Ok(false), |target| self.read_database(&target, location))
    }

    /// Marks what a PGN file names and returns whether it names a stored photo.
    fn read_pgn(
        &mut self,
        file: &mut OwnedFile,
        location: SweepLocation,
    ) -> Result<bool, SweepAbort> {
        let abort = |error: Error| SweepAbort::from_error(location, &error);
        let identity = opened_file_identity(file).map_err(abort)?;
        if let Some(named) = self.counters.read_pgns.get(&identity) {
            return Ok(*named);
        }
        self.counters.count_file(location, &self.limits)?;
        let mut found = HashSet::new();
        scan_pgn_reader(
            file,
            &mut found,
            &mut self.counters.pgn_bytes,
            &self.limits,
            self.cancellation,
        )
        .map_err(abort)?;
        let named = self.marks.add(found);
        self.counters.read_pgns.insert(identity, named);
        Ok(named)
    }

    /// Marks what a database names and returns whether it names a stored photo.
    fn read_database(
        &mut self,
        target: &DatabaseFileTarget,
        location: SweepLocation,
    ) -> Result<bool, SweepAbort> {
        if let Some(named) = self.counters.read_dbs.get(&target.identity()) {
            return Ok(*named);
        }
        self.counters.count_file(location, &self.limits)?;
        let mut found = HashSet::new();
        scan_database_target(target, location, &mut found, self.cancellation)?;
        let named = self.marks.add(found);
        self.counters.read_dbs.insert(target.identity(), named);
        Ok(named)
    }

    /// Marks the references of every matching file in `dir` and below it, hidden folders included,
    /// and returns whether one names a stored photo. Links are never followed; an unreadable entry
    /// or a reached bound aborts.
    fn read_tree(
        &mut self,
        files: TreeFiles,
        dir: &SweepDirectory,
        depth: usize,
    ) -> Result<bool, SweepAbort> {
        let location = files.location();
        let abort = |error: Error| SweepAbort::from_error(location, &error);
        check_cancelled(location, self.cancellation)?;
        if depth > self.limits.max_scan_depth {
            return Err(SweepAbort::new(location, ErrorCategory::ResourceLimit));
        }
        if !files
            .visited_dirs(&mut self.counters)
            .insert(dir.identity())
        {
            return Ok(false);
        }
        let remaining_entries = self
            .limits
            .max_scan_entries
            .saturating_sub(self.counters.entries);
        let entries = read_directory_entries_at(
            dir.descriptor(),
            self.cancellation,
            Some(remaining_entries),
            &mut |_| true,
        )
        .map_err(abort)?;
        self.counters.entries = self.counters.entries.saturating_add(entries.len());

        let mut named = false;
        for entry in entries {
            check_cancelled(location, self.cancellation)?;
            if self.is_done(named) {
                break;
            }
            named |= match entry.kind {
                DirectoryEntryKind::Directory if files.enters(&entry.name) => {
                    let child = dir.open_child(&entry.name).map_err(abort)?;
                    self.read_tree(files, &child, depth + 1)?
                }
                DirectoryEntryKind::RegularFile
                    if has_ascii_extension(&entry.name, files.extension()) =>
                {
                    match files {
                        TreeFiles::Pgn => {
                            let mut file = open_regular_at(
                                dir.descriptor(),
                                &entry.name,
                                RegularFileAccess::ReadOnly,
                            )
                            .map_err(abort)?;
                            self.read_pgn(&mut file, location)?
                        }
                        TreeFiles::Databases => {
                            let target = dir.database_target(&entry.name).map_err(abort)?;
                            self.read_database(&target, location)?
                        }
                    }
                }
                // Symlinks, FIFOs, sockets, etc. are never followed or opened by Studio.
                _ => false,
            };
        }
        Ok(named)
    }

    /// Marks the references of every kept version. The number of versions and their total size are
    /// bounded by the version store.
    fn read_version_history(&mut self, versions: Option<&VersionStore>) -> Result<(), SweepAbort> {
        let location = SweepLocation::VersionHistory;
        let abort = |error: Error| SweepAbort::from_error(location, &error);
        if self.every_old_photo_is_named() {
            return Ok(());
        }
        let versions =
            versions.ok_or_else(|| SweepAbort::new(location, ErrorCategory::MissingResource))?;
        for name in versions.payloads().map_err(abort)? {
            check_cancelled(location, self.cancellation)?;
            if self.every_old_photo_is_named() {
                return Ok(());
            }
            let mut found = HashSet::new();
            let scanned = versions
                .with_payload(&name, |payload| match payload.kind {
                    VersionKind::Pgn => {
                        found.extend(pgn_version_photo_ids(
                            payload,
                            &self.limits,
                            self.cancellation,
                        )?);
                        Ok(())
                    }
                    VersionKind::Database => {
                        let target = payload.database_target().map_err(abort)?;
                        scan_database_target(&target, location, &mut found, self.cancellation)
                    }
                })
                .map_err(abort)
                // A version removed since it was listed can no longer be restored.
                .and_then(|scanned| scanned.unwrap_or(Ok(())));
            if let Err(failure) = scanned {
                if failure.category != ErrorCategory::Cancellation {
                    log::warn!("scoresheet photo sweep could not read version {name}");
                }
                return Err(failure);
            }
            self.marks.add(found);
        }
        Ok(())
    }
}

/// Which files of a folder tree hold photo references.
#[derive(Clone, Copy)]
enum TreeFiles {
    Pgn,
    Databases,
}

impl TreeFiles {
    fn location(self) -> SweepLocation {
        match self {
            Self::Pgn => SweepLocation::LibraryPgn,
            Self::Databases => SweepLocation::LibraryDatabase,
        }
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Pgn => "pgn",
            Self::Databases => "db3",
        }
    }

    /// Whether the folder `name` can hold references. An import staging folder holds unfinished
    /// copies Studio deletes itself, and one of them would fail to open and stop every sweep.
    fn enters(self, name: &OsStr) -> bool {
        match self {
            Self::Pgn => true,
            Self::Databases => !is_staging_name(name, &native_databases::SWEPT_PREFIXES),
        }
    }

    fn visited_dirs(self, counters: &mut ScanCounters) -> &mut HashSet<(u64, u64)> {
        match self {
            Self::Pgn => &mut counters.visited_pgn_dirs,
            Self::Databases => &mut counters.visited_db_dirs,
        }
    }
}

fn scan_database_target(
    target: &DatabaseFileTarget,
    location: SweepLocation,
    marked: &mut HashSet<String>,
    cancellation: &CancellationToken,
) -> Result<(), SweepAbort> {
    check_cancelled(location, cancellation)?;
    let binding =
        BoundDatabase::acquire(target).map_err(|error| SweepAbort::from_error(location, &error))?;
    let lifetime = binding
        .connection_lifetime()
        .map_err(|error| SweepAbort::from_error(location, &error))?;
    let uri = binding
        .uri(SqliteMode::ReadOnly)
        .map_err(|error| SweepAbort::from_error(location, &error))?;
    let db_abort = |_| SweepAbort::new(location, ErrorCategory::Database);
    let conn = lifetime.wrap(
        Connection::open_with_flags(
            uri,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        )
        .map_err(db_abort)?,
    );
    conn.busy_timeout(SQLITE_BUSY_TIMEOUT).map_err(db_abort)?;

    let table_exists: bool = {
        let mut stmt = conn
            .prepare(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ScoresheetPhotos' LIMIT 1",
            )
            .map_err(db_abort)?;
        let mut rows = stmt.query([]).map_err(db_abort)?;
        rows.next().map_err(db_abort)?.is_some()
    };
    if !table_exists {
        return Ok(());
    }

    let mut stmt = conn
        .prepare("SELECT Photos FROM ScoresheetPhotos")
        .map_err(db_abort)?;
    let mut rows = stmt.query([]).map_err(db_abort)?;
    while let Some(row) = rows.next().map_err(db_abort)? {
        check_cancelled(location, cancellation)?;
        let raw: String = row.get(0).map_err(db_abort)?;
        mark_tag_value(&raw, marked);
    }
    Ok(())
}

/// The photo ids a PGN version names: the recorded ones, or read from the version and recorded.
fn pgn_version_photo_ids(
    payload: &StoredPayload<'_>,
    limits: &SweepLimits,
    cancellation: &CancellationToken,
) -> Result<BTreeSet<String>, SweepAbort> {
    if let Some(recorded) = payload.photo_ids() {
        return Ok(recorded);
    }
    let abort = |error: Error| SweepAbort::from_error(SweepLocation::VersionHistory, &error);
    // Not repeated once its result is recorded.
    let limits = limits.for_reading_once();
    let mut found = HashSet::new();
    scan_pgn_reader(
        &mut payload.open_payload().map_err(abort)?,
        &mut found,
        &mut 0,
        &limits,
        cancellation,
    )
    .map_err(abort)?;
    let found: BTreeSet<String> = found.into_iter().collect();
    payload.record_photo_ids(found.clone());
    Ok(found)
}

/// Streams a PGN reader in bounded chunks with an overlap window at least the maximum tag-line
/// length, extracting valid `ScoresheetPhotos` tags regardless of BOM, CRLF, multi-tag lines,
/// or spacing around the tag name and value.
fn scan_pgn_reader(
    reader: &mut impl Read,
    marked: &mut HashSet<String>,
    total_bytes: &mut u64,
    limits: &SweepLimits,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let chunk_size = limits.pgn_chunk_bytes.max(1);
    let overlap = limits.pgn_overlap_bytes;
    let mut read_buf = vec![0u8; chunk_size];
    let mut window = Vec::with_capacity(overlap.saturating_add(chunk_size));
    let mut file_bytes = 0u64;

    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let read = reader.read(&mut read_buf)?;
        if read == 0 {
            break;
        }
        let read_u64 = read as u64;
        file_bytes = file_bytes.saturating_add(read_u64);
        *total_bytes = total_bytes.saturating_add(read_u64);
        if file_bytes > limits.max_pgn_file_bytes || *total_bytes > limits.max_total_pgn_bytes {
            return Err(Error::ResourceLimit("PGN scan exceeded byte limit".into()));
        }

        window.extend_from_slice(&read_buf[..read]);
        extract_pgn_tags_from_slice(&window, marked);

        if window.len() > overlap {
            let drain_len = window.len() - overlap;
            window.drain(..drain_len);
        }
    }
    Ok(())
}

/// Leniently matches `[` + optional whitespace + `ScoresheetPhotos` + optional whitespace + `"`
/// followed by a validated tag value, `"`, optional whitespace, and `]` anywhere in `slice`.
///
/// Marking is intentionally lenient (matching every layout accepted by `pgn-reader` / `parsePGN`):
/// a false positive only keeps a photo, whereas a false negative deletes user data.
fn extract_pgn_tags_from_slice(slice: &[u8], marked: &mut HashSet<String>) {
    let tag = SCORESHEET_PHOTOS_TAG.as_bytes();
    let tag_len = tag.len();
    let mut cursor = 0usize;

    while cursor + tag_len <= slice.len() {
        let Some(rel) = slice[cursor..]
            .windows(tag_len)
            .position(|window| window == tag)
        else {
            break;
        };
        let pos = cursor + rel;
        cursor = pos + tag_len;

        // Walk backward over optional horizontal whitespace before the tag name; require '['.
        let mut before = pos;
        while before > 0 && matches!(slice[before - 1], b' ' | b'\t') {
            before -= 1;
        }
        if before == 0 || slice[before - 1] != b'[' {
            continue;
        }

        // Walk forward over optional horizontal whitespace after the tag name; require '"'.
        let mut after = pos + tag_len;
        while after < slice.len() && matches!(slice[after], b' ' | b'\t') {
            after += 1;
        }
        if after >= slice.len() || slice[after] != b'"' {
            continue;
        }
        let value_start = after + 1;
        // Include `+ 1` so the closing '"' of a full 4-photo (259-byte) value sits inside the slice.
        let max_quote_end = value_start
            .saturating_add(MAX_SCORESHEET_PHOTOS_TAG_LEN)
            .saturating_add(1)
            .min(slice.len());
        let Some(rel_quote) = slice[value_start..max_quote_end]
            .iter()
            .position(|byte| *byte == b'"')
        else {
            continue;
        };
        let value_end = value_start + rel_quote;
        let mut closing = value_end + 1;
        while closing < slice.len() && matches!(slice[closing], b' ' | b'\t') {
            closing += 1;
        }
        if closing >= slice.len() || slice[closing] != b']' {
            continue;
        }
        if let Ok(raw) = std::str::from_utf8(&slice[value_start..value_end]) {
            mark_tag_value(raw, marked);
        }
    }
}

fn scan_workspace_session(
    app_data: &AppDataDir,
    marked: &mut HashSet<String>,
    cancellation: &CancellationToken,
) -> Result<(), SweepAbort> {
    check_cancelled(SweepLocation::WorkspaceSession, cancellation)?;
    let Some(session_dir) =
        open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::WorkspaceSession, false)
            .map_err(|error| SweepAbort::from_error(SweepLocation::WorkspaceSession, &error))?
    else {
        return Ok(());
    };

    // Fail closed if any quarantine bucket exists in workspace-session/.
    let dir_entries = read_directory_entries_at(
        session_dir.descriptor(),
        cancellation,
        Some(MAX_SESSION_DIR_ENTRIES),
        &mut |_| true,
    )
    .map_err(|error| SweepAbort::from_error(SweepLocation::WorkspaceSession, &error))?;
    if dir_entries.iter().any(|entry| {
        entry
            .name
            .to_str()
            .is_some_and(|name| name.starts_with(QUARANTINE_PREFIX))
    }) {
        return Err(SweepAbort::new(
            SweepLocation::WorkspaceSession,
            ErrorCategory::Conflict,
        ));
    }

    // Fail closed if fixed session leaves are unreadable/skipped.
    let fixed = read_fixed_in(&session_dir)
        .map_err(|error| SweepAbort::from_error(SweepLocation::WorkspaceSession, &error))?;
    if matches!(fixed.workspace, WorkspaceSessionLeafState::Skipped { .. })
        || matches!(fixed.page_tabs, WorkspaceSessionLeafState::Skipped { .. })
    {
        return Err(SweepAbort::new(
            SweepLocation::WorkspaceSession,
            ErrorCategory::Conflict,
        ));
    }

    // List all UUID tree leaves; any omitted count fails closed.
    let listing = list_names_in(&session_dir)
        .map_err(|error| SweepAbort::from_error(SweepLocation::WorkspaceSession, &error))?;
    if listing.omitted > 0 {
        return Err(SweepAbort::new(
            SweepLocation::WorkspaceSession,
            ErrorCategory::ResourceLimit,
        ));
    }

    for chunk in listing.names.chunks(WORKSPACE_SESSION_READ_MAX_KEYS) {
        check_cancelled(SweepLocation::WorkspaceSession, cancellation)?;
        let entries = read_keys_in(&session_dir, chunk)
            .map_err(|error| SweepAbort::from_error(SweepLocation::WorkspaceSession, &error))?;
        for entry in entries {
            check_cancelled(SweepLocation::WorkspaceSession, cancellation)?;
            match entry.state {
                WorkspaceSessionLeafState::Record { content } => {
                    let value = decode_session_leaf_json(
                        &content,
                        MAX_DECODED_SESSION_UTF16_UNITS,
                        MAX_DECODED_SESSION_DICT_ENTRIES,
                    )
                    .map_err(|category| {
                        SweepAbort::new(SweepLocation::WorkspaceSession, category)
                    })?;
                    extract_photos_from_session_json(&value, marked);
                }
                WorkspaceSessionLeafState::Skipped { .. } | WorkspaceSessionLeafState::Absent => {
                    return Err(SweepAbort::new(
                        SweepLocation::WorkspaceSession,
                        ErrorCategory::Conflict,
                    ));
                }
            }
        }
    }
    Ok(())
}

/// Decodes a workspace-session leaf from `LZString.compressToUTF16(JSON)` first, falling back to
/// legacy plain JSON (matching `decodeCompressedOrJson` in `src/state/store/debouncedStorage.ts`).
/// Returns `Err(ErrorCategory)` when the leaf is empty, undecodable, exceeds bounds, or is not a
/// JSON object.
fn decode_session_leaf_json(
    stored: &str,
    max_utf16_units: usize,
    max_dict_entries: usize,
) -> Result<serde_json::Value, ErrorCategory> {
    if stored.is_empty() {
        return Err(ErrorCategory::InvalidInput);
    }
    match lz_decompress_utf16(stored, max_utf16_units, max_dict_entries) {
        Ok(json) => {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&json) {
                if value.is_object() {
                    return Ok(value);
                }
            }
        }
        Err(ErrorCategory::ResourceLimit) => return Err(ErrorCategory::ResourceLimit),
        Err(_) => {}
    }
    match serde_json::from_str::<serde_json::Value>(stored) {
        Ok(value) if value.is_object() => Ok(value),
        _ => Err(ErrorCategory::InvalidInput),
    }
}

fn extract_photos_from_session_json(value: &serde_json::Value, marked: &mut HashSet<String>) {
    let headers = value
        .get("state")
        .and_then(|state| state.get("headers"))
        .or_else(|| value.get("headers"));
    let Some(raw) = headers
        .and_then(|headers| headers.get("other"))
        .and_then(|other| other.get(SCORESHEET_PHOTOS_TAG))
        .and_then(serde_json::Value::as_str)
    else {
        return;
    };
    mark_tag_value(raw, marked);
}

/// Pure-Rust port of `LZString.decompressFromUTF16` (lz-string 1.4.5) with explicit output and
/// dictionary bounds so malformed or adversarial inputs fail closed without panicking.
fn lz_decompress_utf16(
    compressed: &str,
    max_utf16_units: usize,
    max_dict_entries: usize,
) -> Result<String, ErrorCategory> {
    if compressed.is_empty() {
        return Err(ErrorCategory::InvalidInput);
    }
    struct BitReader<'a> {
        units: &'a [u16],
        val: u32,
        position: u32,
        index: usize,
    }

    impl<'a> BitReader<'a> {
        const RESET_VALUE: u32 = 16_384; // 1 << 14 (15 bits per UTF-16 char)

        fn new(units: &'a [u16]) -> Result<Self, ErrorCategory> {
            let first = Self::unit_val(units, 0)?;
            Ok(Self {
                units,
                val: first,
                position: Self::RESET_VALUE,
                index: 1,
            })
        }

        fn unit_val(units: &[u16], idx: usize) -> Result<u32, ErrorCategory> {
            let unit = *units.get(idx).ok_or(ErrorCategory::InvalidInput)?;
            Ok(u32::from(
                unit.checked_sub(LZ_UTF16_CODE_OFFSET)
                    .ok_or(ErrorCategory::InvalidInput)?,
            ))
        }

        fn exhausted(&self) -> bool {
            self.index > self.units.len()
        }

        fn read_bits(&mut self, num_bits: u32) -> Result<u32, ErrorCategory> {
            let mut bits: u32 = 0;
            for shift in 0..num_bits {
                let resb = self.val & self.position;
                self.position >>= 1;
                if self.position == 0 {
                    self.position = Self::RESET_VALUE;
                    if self.index < self.units.len() {
                        self.val = Self::unit_val(self.units, self.index)?;
                        self.index += 1;
                    } else {
                        // Matches lz-string.js: reading past the final char on the EOS bits yields
                        // 0 and increments index; the main loop checks `exhausted()`.
                        self.val = 0;
                        self.index = self.index.saturating_add(1);
                    }
                }
                if resb != 0 {
                    bits |= 1u32 << shift;
                }
            }
            Ok(bits)
        }
    }

    let units: Vec<u16> = compressed.encode_utf16().collect();
    let mut reader = BitReader::new(&units)?;

    let mut dictionary: Vec<Vec<u16>> = vec![Vec::new(), Vec::new(), Vec::new()];
    let mut enlarge_in: usize = 4;
    let mut num_bits: u32 = 3;

    let first_code = reader.read_bits(2)?;
    let first_char: u16 = match first_code {
        0 => reader.read_bits(8)? as u16,
        1 => reader.read_bits(16)? as u16,
        2 => return Ok(String::new()),
        _ => return Err(ErrorCategory::InvalidInput),
    };

    if max_utf16_units == 0 || max_dict_entries < 4 {
        return Err(ErrorCategory::ResourceLimit);
    }
    let mut w: Vec<u16> = vec![first_char];
    dictionary.push(w.clone());
    let mut result: Vec<u16> = vec![first_char];

    loop {
        if reader.exhausted() {
            return Err(ErrorCategory::InvalidInput);
        }
        let mut code = reader.read_bits(num_bits)? as usize;
        match code {
            0 => {
                let ch = reader.read_bits(8)? as u16;
                if dictionary.len() >= max_dict_entries {
                    return Err(ErrorCategory::ResourceLimit);
                }
                dictionary.push(vec![ch]);
                code = dictionary.len() - 1;
                enlarge_in -= 1;
            }
            1 => {
                let ch = reader.read_bits(16)? as u16;
                if dictionary.len() >= max_dict_entries {
                    return Err(ErrorCategory::ResourceLimit);
                }
                dictionary.push(vec![ch]);
                code = dictionary.len() - 1;
                enlarge_in -= 1;
            }
            2 => {
                return String::from_utf16(&result).map_err(|_| ErrorCategory::InvalidInput);
            }
            _ => {}
        }

        if enlarge_in == 0 {
            enlarge_in = 1usize
                .checked_shl(num_bits)
                .ok_or(ErrorCategory::ResourceLimit)?;
            num_bits = num_bits
                .checked_add(1)
                .ok_or(ErrorCategory::ResourceLimit)?;
            if num_bits > LZ_MAX_CODE_BITS {
                return Err(ErrorCategory::ResourceLimit);
            }
        }

        let entry = if code >= 3 && code < dictionary.len() {
            dictionary[code].clone()
        } else if code == dictionary.len() {
            let Some(&first) = w.first() else {
                return Err(ErrorCategory::InvalidInput);
            };
            let mut next = Vec::with_capacity(w.len() + 1);
            next.extend_from_slice(&w);
            next.push(first);
            next
        } else {
            return Err(ErrorCategory::InvalidInput);
        };

        if result.len().saturating_add(entry.len()) > max_utf16_units {
            return Err(ErrorCategory::ResourceLimit);
        }
        result.extend_from_slice(&entry);

        let Some(&entry_first) = entry.first() else {
            return Err(ErrorCategory::InvalidInput);
        };
        if dictionary.len() >= max_dict_entries {
            return Err(ErrorCategory::ResourceLimit);
        }
        let mut combined = Vec::with_capacity(w.len() + 1);
        combined.extend_from_slice(&w);
        combined.push(entry_first);
        dictionary.push(combined);
        enlarge_in -= 1;

        w = entry;

        if enlarge_in == 0 {
            enlarge_in = 1usize
                .checked_shl(num_bits)
                .ok_or(ErrorCategory::ResourceLimit)?;
            num_bits = num_bits
                .checked_add(1)
                .ok_or(ErrorCategory::ResourceLimit)?;
            if num_bits > LZ_MAX_CODE_BITS {
                return Err(ErrorCategory::ResourceLimit);
            }
        }
    }
}

fn sweep_photo_root(
    app_data: &AppDataDir,
    marks: &Marks,
    now: SystemTime,
    limits: &SweepLimits,
    cancellation: &CancellationToken,
) -> Result<SweepSummary, SweepAbort> {
    sweep_photo_root_with_hook(app_data, marks, now, limits, cancellation, |_| {})
}

fn sweep_photo_root_with_hook(
    app_data: &AppDataDir,
    marks: &Marks,
    now: SystemTime,
    limits: &SweepLimits,
    cancellation: &CancellationToken,
    mut before_entry: impl FnMut(&SweepSummary),
) -> Result<SweepSummary, SweepAbort> {
    check_cancelled(SweepLocation::PhotoStore, cancellation)?;
    // Open writable so Windows parent directory flushes (`FlushFileBuffers`) succeed on removal.
    let Some(photo_dir) =
        open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::ScoresheetPhotos, true)
            .map_err(|error| SweepAbort::from_error(SweepLocation::PhotoStore, &error))?
    else {
        return Ok(SweepSummary {
            marked: marks.marked.len(),
            ..SweepSummary::default()
        });
    };

    let _guard = lock_store();
    check_cancelled(SweepLocation::PhotoStore, cancellation)?;

    let entries = read_directory_entries_at(
        photo_dir.descriptor(),
        cancellation,
        Some(limits.max_photo_entries),
        &mut |_| true,
    )
    .map_err(|error| SweepAbort::from_error(SweepLocation::PhotoStore, &error))?;

    let mut summary = SweepSummary {
        marked: marks.marked.len(),
        ..SweepSummary::default()
    };
    let mut atomic_locks_unsupported = false;
    let mut temp_error_category: Option<ErrorCategory> = None;
    let mut leaf_error_category: Option<ErrorCategory> = None;

    for entry in entries {
        before_entry(&summary);
        if cancellation.is_cancelled() {
            if let Some(category) = temp_error_category {
                log::warn!(
                    "scoresheet photo sweep encountered temporary-file removal error(s) in photo_store: {category}"
                );
            }
            if let Some(category) = leaf_error_category {
                log::warn!(
                    "scoresheet photo sweep encountered photo-leaf removal error(s) in photo_store: {category}"
                );
            }
            return Err(SweepAbort::cancelled_in_photo_store(summary));
        }
        if entry.kind != DirectoryEntryKind::RegularFile {
            continue;
        }
        if is_atomic_temp_name(&entry.name) {
            if !atomic_locks_unsupported {
                match remove_atomic_temp_orphan_at(
                    photo_dir.descriptor(),
                    &entry,
                    now,
                    ATOMIC_TEMP_ORPHAN_GRACE,
                ) {
                    AtomicTempSweepOutcome::Removed => summary.temps_removed += 1,
                    AtomicTempSweepOutcome::Kept => {}
                    AtomicTempSweepOutcome::Failed(category) => {
                        summary.errors += 1;
                        temp_error_category.get_or_insert(category);
                    }
                    AtomicTempSweepOutcome::LockUnsupported => {
                        atomic_locks_unsupported = true;
                    }
                }
            }
            continue;
        }

        let Some(id) = photo_id_of(&entry) else {
            continue;
        };
        if !marks.unnamed.contains(&id) {
            summary.kept += 1;
            continue;
        }

        // Probe the regular file directly for its live modification time (avoids stale NTFS
        // directory-enumeration timestamps and detects a concurrent atomic replacement).
        let probe = match probe_regular_file_at(photo_dir.descriptor(), &entry.name) {
            Ok(probe) if probe.identity == entry.identity => probe,
            Ok(_) => {
                summary.kept += 1;
                continue;
            }
            Err(error) if error.is_missing_entry() => continue,
            Err(error) => {
                summary.errors += 1;
                leaf_error_category.get_or_insert(error.category());
                continue;
            }
        };
        if !is_past_grace(probe.modified, now) {
            summary.kept += 1;
            continue;
        }

        let verified = match photo_dir.open_leaf_identified(&entry.name) {
            Ok(verified) if verified.pair() == entry.identity => verified,
            Ok(_) => {
                summary.kept += 1;
                continue;
            }
            Err(error) if error.is_missing_entry() => continue,
            Err(error) => {
                summary.errors += 1;
                leaf_error_category.get_or_insert(error.category());
                continue;
            }
        };
        match photo_dir.remove_leaf_identified(&entry.name, verified) {
            Ok(()) => summary.deleted += 1,
            Err(error) if error.is_missing_entry() => {}
            Err(error) => {
                summary.errors += 1;
                leaf_error_category.get_or_insert(error.category());
            }
        }
    }

    if let Some(category) = temp_error_category {
        log::warn!(
            "scoresheet photo sweep encountered temporary-file removal error(s) in photo_store: {category}"
        );
    }
    if let Some(category) = leaf_error_category {
        log::warn!(
            "scoresheet photo sweep encountered photo-leaf removal error(s) in photo_store: {category}"
        );
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        coach::{
            scoresheet_photo::encode_jpeg_data_url,
            scoresheet_photo_store::store_photos_in_app_data,
        },
        db::scoresheet_photo_tag::PHOTO_ID_HEX_LEN,
        infra::path_authority::{
            ensure_app_owned_default_dir, ensure_home_owned_default_dir, AuthorizedDir, HomeDir,
            LegacyMigrationCandidate, PathClass, PathOwnerFamily, StartupPathOwners,
        },
        version_history::store::{bytes_writer, CaptureMode, VersionReason},
        workspace_session::{self, WORKSPACE_SESSION_NAMES_MAX},
    };
    use std::{
        fs,
        io::Cursor,
        path::{Path, PathBuf},
        sync::{
            atomic::{AtomicBool, Ordering},
            mpsc,
        },
    };

    // Real fixtures generated via Node from `node_modules/lz-string/libs/lz-string.js`
    // (`LZString.compressToUTF16(JSON.stringify(...))`).
    const REAL_LZ_PAYLOAD_1: &str = "{\"version\":0,\"state\":{\"headers\":{\"event\":\"Club Championship\",\"white\":\"Müller, Jürgen\",\"black\":\"Test ♟️\",\"other\":{\"ScoresheetPhotos\":\"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa,0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\",\"Section\":\"Open\"}},\"root\":{\"fen\":\"rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1\",\"children\":[]}}}";
    const REAL_LZ_COMPRESSED_1: &str = "\u{1be1}\u{83b}\u{416c}\u{500}\u{6724}\u{583e}\u{605b}\u{825}\u{6023}\u{54}\u{10e0}\u{1722}\u{d90}\u{46c8}\u{4c}\u{1400}\u{4fa}\u{c44}\u{40b2}\u{12d9}\u{5120}\u{30a0}\u{1b21}\u{2e21}\u{c20}\u{12da}\u{2fa0}\u{16e0}\u{1f1}\u{92c}\u{2958}\u{1141}\u{5823}\u{5cc5}\u{8d0}\u{5b0}\u{21f}\u{378d}\u{9b7}\u{4034}\u{5574}\u{93}\u{434}\u{6cfd}\u{6e10}\u{338}\u{378}\u{5821}\u{2863}\u{6608}\u{fc6}\u{242f}\u{41d}\u{4920}\u{4bbc}\u{4a3d}\u{85}\u{5a4}\u{1423}\u{5ca2}\u{ba0}\u{75}\u{1298}\u{1189}\u{2840}\u{7c98}\u{4282}\u{2959}\u{12ba}\u{4b6f}\u{25c6}\u{31f0}\u{ac}\u{46}\u{53}\u{25}\u{402a}\u{6023}\u{3023}\u{5820}\u{1c20}\u{4e9c}\u{3725}\u{5aa0}\u{683}\u{4849}\u{1474}\u{6b0a}\u{d30}\u{66dc}\u{5179}\u{2ad6}\u{5f74}\u{698b}\u{77d6}\u{6db}\u{e0e}\u{5f28}\u{5ce}\u{1c65}\u{402f}\u{1136}\u{18a0}\u{19d}\u{2bf8}\u{2824}\u{27bd}\u{11c5}\u{3b35}\u{266}\u{7022}\u{1ccd}\u{5c68}\u{2820}\u{3d28}\u{4716}\u{7399}\u{3cc8}\u{3d5e}\u{1ee3}\u{2f8f}\u{57eb}\u{4032}\u{402e}\u{2024}\u{1024}\u{2821}\u{52df}\u{37f3}\u{7601}\u{64dc}\u{205f}\u{72d3}\u{edc}\u{36}\u{4be7}\u{2198}\u{6cdb}\u{4182}\u{49f8}\u{4a30}\u{22a5}\u{2020}\u{6d20}\u{177d}\u{3579}\u{20}\u{20}";
    const REAL_LZ_PAYLOAD_2: &str =
        "{\"version\":0,\"state\":{\"headers\":{\"event\":\"No photo\"}}}";
    const REAL_LZ_COMPRESSED_2: &str = "ᯡ࠻䅬Ԁ朤堾恛ࠥ怣Tრᜢඐ䛈L᐀Ӻౄ䂲ዙ儠Ტ(Z䡷ɀƝ䊠 ";
    const REAL_LZ_PAYLOAD_EMOJI: &str = "{\"version\":0,\"state\":{\"headers\":{\"event\":\"Surrogate 😀 test\",\"other\":{\"ScoresheetPhotos\":\"ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff\"}}}}";
    const REAL_LZ_COMPRESSED_EMOJI: &str =
        "ᯡ࠻䅬Ԁ朤堾恛ࠥ怣Tრᜢඐ䛈L᐀Ӻౄ䂲ዙ儠㊠坈偀ᳰ䐠ҡ㰻䀠㶡⊘⇐ጇኧ⫠ᣡਤಒࣘ5⒄ድ℠ڂ㪌糥旋歗噠̚Ὼ  ";

    struct SweepHarness {
        _temp: tempfile::TempDir,
        app_data_path: PathBuf,
        home_path: PathBuf,
        external_path: PathBuf,
        app_data: AppDataDir,
        authority: SharedPathAuthority,
        versions: Arc<VersionStore>,
    }

    impl SweepHarness {
        fn new() -> Self {
            let temp = tempfile::tempdir().expect("tempdir");
            let app_data_path = temp.path().join("app-data");
            let home_path = temp.path().join("home");
            let external_path = temp.path().join("external");
            fs::create_dir_all(&app_data_path).expect("app_data dir");
            fs::create_dir_all(&home_path).expect("home dir");
            fs::create_dir_all(&external_path).expect("external dir");
            // The registry stores canonical paths, which look different on Windows.
            let external_path = fs::canonicalize(external_path).expect("canonical external dir");

            let app_data = AppDataDir::for_test(&app_data_path);
            let registry = temp.path().join("path-authority.json");
            let authority = SharedPathAuthority::installed(
                PathAuthority::open(registry, Vec::new()).expect("open authority"),
            );
            let versions = Arc::new(VersionStore::open(
                ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::VersionHistory)
                    .expect("version history dir"),
            ));
            Self {
                _temp: temp,
                versions,
                app_data_path,
                home_path,
                external_path,
                app_data,
                authority,
            }
        }

        fn home_dir(&self) -> HomeDir {
            HomeDir::for_test(&self.home_path, "com.chessriddle.studio")
        }

        fn run_with(
            &self,
            now: SystemTime,
            limits: &SweepLimits,
            cancellation: &CancellationToken,
        ) -> Result<SweepSummary, SweepAbort> {
            let home_path = self.home_path.clone();
            let app_data_path = self.app_data_path.clone();
            let home_fn = move || Ok(HomeDir::for_test(&home_path, "com.chessriddle.studio"));
            let app_fn = move || Ok(AppDataDir::for_test(&app_data_path));
            let lookups = DefaultDirLookups::new(&home_fn, &app_fn);
            run_sweep(
                &self.app_data,
                &lookups,
                &self.authority,
                Some(&self.versions),
                now,
                limits,
                cancellation,
            )
        }

        fn photo_root(&self) -> PathBuf {
            ensure_app_owned_default_dir(&self.app_data, AppOwnedDefaultRoot::ScoresheetPhotos)
                .expect("photo root")
                .path()
                .to_path_buf()
        }

        fn write_photo(&self, id: &str, mtime: SystemTime) -> PathBuf {
            let root = self.photo_root();
            let path = root.join(id);
            fs::write(&path, [0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xD9]).expect("write photo");
            set_mtime(&path, mtime);
            path
        }

        fn default_pgn_dir(&self) -> PathBuf {
            ensure_home_owned_default_dir(&self.home_dir(), VisibleDefaultKind::Pgn)
                .expect("default pgn dir")
                .path()
                .to_path_buf()
        }

        fn default_db_dir(&self) -> PathBuf {
            ensure_home_owned_default_dir(&self.home_dir(), VisibleDefaultKind::Databases)
                .expect("default db dir")
                .path()
                .to_path_buf()
        }

        fn legacy_db_dir(&self) -> PathBuf {
            ensure_app_owned_default_dir(&self.app_data, AppOwnedDefaultRoot::Databases)
                .expect("legacy db dir")
                .path()
                .to_path_buf()
        }

        fn session_dir(&self) -> AuthorizedDir {
            ensure_app_owned_default_dir(&self.app_data, AppOwnedDefaultRoot::WorkspaceSession)
                .expect("session dir")
        }

        /// `relative` may name a subfolder as `folder/file`; it is joined per component so the
        /// path stays native on Windows, and the file name alone is the display name.
        fn external_file(&self, relative: &str) -> (PathBuf, String) {
            let path = relative
                .split('/')
                .fold(self.external_path.clone(), |path, part| path.join(part));
            let name = relative.rsplit('/').next().unwrap_or(relative).to_owned();
            (path, name)
        }

        fn register_external_pgn(&self, relative: &str, content: &[u8]) -> PathBuf {
            let (path, name) = self.external_file(relative);
            let name = name.as_str();
            fs::write(&path, content).expect("write external pgn");
            self.authority
                .with_mut(|auth| {
                    let grant = auth.grant_dialog_operations(
                        &path,
                        name,
                        PathClass::BoundedDialogGrant,
                        vec![PathOperation::ReadPgn, PathOperation::WritePgn],
                        Duration::from_secs(60),
                        4,
                    )?;
                    auth.promote_dialog(
                        &grant,
                        PathClass::PersistentFile,
                        name,
                        vec![PathOperation::ReadPgn, PathOperation::WritePgn],
                    )?;
                    Ok::<_, Error>(())
                })
                .expect("authority lock")
                .expect("register pgn");
            path
        }

        fn register_external_pgn_workspace(&self, name: &str) -> PathBuf {
            let path = self.external_path.join(name);
            fs::create_dir_all(&path).expect("create external pgn workspace");
            self.authority
                .with_mut(|auth| {
                    auth.get_or_create_file_workspace_root(&path, name, None)?;
                    Ok::<_, Error>(())
                })
                .expect("authority lock")
                .expect("register pgn workspace");
            path
        }

        fn register_external_db(&self, relative: &str, photo_tag: Option<&str>) -> PathBuf {
            let (path, name) = self.external_file(relative);
            let name = name.as_str();
            create_sqlite_db(&path, photo_tag);
            // What Studio registers a database file with.
            let operations = vec![
                PathOperation::DatabaseRead,
                PathOperation::DatabaseMutate,
                PathOperation::DatabaseCreate,
                PathOperation::DatabaseExport,
            ];
            self.authority
                .with_mut(|auth| {
                    let grant = auth.grant_dialog_operations(
                        &path,
                        name,
                        PathClass::BoundedDialogGrant,
                        operations.clone(),
                        Duration::from_secs(60),
                        4,
                    )?;
                    auth.promote_dialog(&grant, PathClass::PersistentFile, name, operations)?;
                    Ok::<_, Error>(())
                })
                .expect("authority lock")
                .expect("register db");
            path
        }

        /// Starts Studio again: the registry is read from disk, and startup reconciliation finds
        /// no owner for any file or folder. `active` is the Databases folder in use.
        fn restart(&self, active: Option<&Path>) {
            self.restart_with_owned(active, &[]);
        }

        fn restart_with_owned(&self, active: Option<&Path>, owned: &[&Path]) {
            let mut authority = PathAuthority::open(self.registry_path(), Vec::new())
                .expect("open authority again");
            if let Some(active) = active {
                authority.install_database_root_for_test(active);
            }
            let owners = StartupPathOwners {
                retained_ids: owned
                    .iter()
                    .map(|path| authority.id_at_for_test(path))
                    .collect(),
                trusted_families: vec![
                    PathOwnerFamily::FileWorkspace,
                    PathOwnerFamily::RecentFiles,
                    PathOwnerFamily::SessionWorkspace,
                    PathOwnerFamily::ExpandedDirectories,
                    PathOwnerFamily::PracticeDeck,
                    PathOwnerFamily::ReferenceDatabase,
                    PathOwnerFamily::DatabaseView,
                ],
            };
            authority
                .reconcile_startup_owners(owners, &|_| false)
                .expect("reconcile owners");
            *self.authority.raw_for_test().lock().expect("authority") = Some(authority);
        }

        fn registry_path(&self) -> PathBuf {
            self._temp.path().join("path-authority.json")
        }

        /// How many paths the registry holds after a restart.
        fn registered_paths(&self) -> usize {
            let snapshot = PathAuthority::open(self.registry_path(), Vec::new())
                .expect("open authority again")
                .photo_sweep_snapshot()
                .expect("snapshot");
            snapshot.pgn_workspaces.len()
                + snapshot.pgn_files.len()
                + snapshot.database_roots.len()
                + snapshot.database_files.len()
        }

        /// Writes `record_on_volume` to disk for the next restart.
        fn save_registry(&self) {
            self.authority
                .with_mut(|auth| auth.save_registry_for_test())
                .expect("authority lock")
                .expect("save registry");
        }

        fn record_on_volume(&self, path: &Path, volume: u64) -> u64 {
            self.authority
                .with_mut(|auth| auth.set_recorded_volume_for_test(path, volume))
                .expect("authority lock")
        }

        fn sweep(&self, now: SystemTime) -> Result<SweepSummary, SweepAbort> {
            self.run_with(now, &SweepLimits::default(), &CancellationToken::new())
        }

        /// Gives the test folder a volume with a lasting number, as every real disk has. Outside
        /// Linux it has one anyway.
        fn on_a_lasting_volume(&self) -> Box<dyn std::any::Any> {
            #[cfg(target_os = "linux")]
            {
                use crate::infra::volume_numbers::test_support::{start_with_volume, store_number};
                use std::os::unix::fs::MetadataExt;
                let device = fs::metadata(&self.app_data_path).expect("metadata").dev();
                store_number(&self.app_data_path, "uuid:other", OTHER_VOLUME);
                Box::new(start_with_volume(&self.app_data_path, device, "uuid:test"))
            }
            #[cfg(not(target_os = "linux"))]
            Box::new(())
        }

        /// A given up Databases folder that no longer exists, and an old photo nothing names.
        fn with_a_deleted_given_up_folder(&self, now: SystemTime) -> PathBuf {
            let given_up = self.register_external_db_root("given-up");
            self.restart(None);
            fs::remove_dir(&given_up).expect("delete the given up folder");
            self.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60))
        }

        fn register_external_db_root(&self, name: &str) -> PathBuf {
            let path = self.external_path.join(name);
            fs::create_dir_all(&path).expect("create external db root");
            self.authority
                .with_mut(|auth| {
                    auth.get_or_create_database_root(&path, name, None)?;
                    Ok::<_, Error>(())
                })
                .expect("authority lock")
                .expect("register db root");
            path
        }
    }

    /// Belongs to a known volume that is not connected (`on_a_lasting_volume`).
    const OTHER_VOLUME: u64 = 0x7fff_fff1;

    /// The signal of a finished startup reconciliation.
    fn told() -> Arc<Notify> {
        let owners_reconciled = Arc::new(Notify::new());
        owners_reconciled.notify_one();
        owners_reconciled
    }

    fn set_mtime(path: &Path, mtime: SystemTime) {
        fs::OpenOptions::new()
            .write(true)
            .open(path)
            .expect("open for mtime")
            .set_modified(mtime)
            .expect("set_modified");
    }

    fn create_sqlite_db(path: &Path, photo_tag: Option<&str>) {
        let conn = Connection::open(path).expect("create sqlite db");
        conn.execute_batch(
            "CREATE TABLE Games (ID INTEGER PRIMARY KEY, White TEXT);
             INSERT INTO Games (ID, White) VALUES (1, 'Alice');",
        )
        .expect("init Games");
        if let Some(tag) = photo_tag {
            conn.execute_batch(
                "CREATE TABLE ScoresheetPhotos (
                    GameID INTEGER PRIMARY KEY REFERENCES Games(ID) ON DELETE CASCADE,
                    Photos TEXT NOT NULL
                );",
            )
            .expect("create ScoresheetPhotos");
            conn.execute(
                "INSERT INTO ScoresheetPhotos (GameID, Photos) VALUES (1, ?1)",
                [tag],
            )
            .expect("insert ScoresheetPhotos");
        }
    }

    fn make_id(hex_char: char) -> String {
        std::iter::repeat_n(hex_char, PHOTO_ID_HEX_LEN).collect()
    }

    #[test]
    fn lz_decoder_decodes_real_lz_string_fixtures_and_rejects_malformed() {
        let decoded_1 = lz_decompress_utf16(
            REAL_LZ_COMPRESSED_1,
            MAX_DECODED_SESSION_UTF16_UNITS,
            MAX_DECODED_SESSION_DICT_ENTRIES,
        )
        .expect("decode fixture 1");
        assert_eq!(decoded_1, REAL_LZ_PAYLOAD_1);

        let decoded_2 = lz_decompress_utf16(
            REAL_LZ_COMPRESSED_2,
            MAX_DECODED_SESSION_UTF16_UNITS,
            MAX_DECODED_SESSION_DICT_ENTRIES,
        )
        .expect("decode fixture 2");
        assert_eq!(decoded_2, REAL_LZ_PAYLOAD_2);

        let decoded_emoji = lz_decompress_utf16(
            REAL_LZ_COMPRESSED_EMOJI,
            MAX_DECODED_SESSION_UTF16_UNITS,
            MAX_DECODED_SESSION_DICT_ENTRIES,
        )
        .expect("decode emoji fixture");
        assert_eq!(decoded_emoji, REAL_LZ_PAYLOAD_EMOJI);

        // Bounds and malformed inputs fail closed without panicking.
        assert_eq!(
            lz_decompress_utf16("", 1024, 1024),
            Err(ErrorCategory::InvalidInput)
        );
        assert_eq!(
            lz_decompress_utf16(REAL_LZ_COMPRESSED_1, 10, 1024),
            Err(ErrorCategory::ResourceLimit)
        );
        assert_eq!(
            lz_decompress_utf16("\x01\x02\x03", 1024, 1024),
            Err(ErrorCategory::InvalidInput)
        );
        let truncated: String = REAL_LZ_COMPRESSED_1.chars().take(12).collect();
        assert!(lz_decompress_utf16(&truncated, 1024, 1024).is_err());
    }

    #[test]
    fn pgn_scanner_handles_four_photo_tags_lenient_layouts_and_real_chunk_drain() {
        let id_bom = make_id('0');
        let id_ws = make_id('1');
        let id_nospace = make_id('2');
        let id_sameline = make_id('3');
        let id_3a = make_id('4');
        let id_3b = make_id('5');
        let id_3c = make_id('6');
        let id_4a = make_id('7');
        let id_4b = make_id('8');
        let id_4c = make_id('9');
        let id_4d = make_id('a');

        let mut pgn = Vec::new();
        // UTF-8 BOM right before a 1-photo tag.
        pgn.extend_from_slice(b"\xEF\xBB\xBF");
        pgn.extend_from_slice(format!("[ScoresheetPhotos \"{id_bom}\"]\r\n").as_bytes());
        // CRLF + extra spaces and tabs around brackets, tag name, and value.
        pgn.extend_from_slice(
            format!("  [ \t ScoresheetPhotos \t   \"{id_ws}\" \t ]\r\n").as_bytes(),
        );
        // Zero spaces between tag name and quote (accepted by pgn-reader).
        pgn.extend_from_slice(format!("[ScoresheetPhotos\"{id_nospace}\"]\r\n").as_bytes());
        // Multiple tag pairs on one line (accepted by pgn-reader and parsePGN).
        pgn.extend_from_slice(
            format!("[Event \"Club\"] [ScoresheetPhotos \"{id_sameline}\"]\r\n").as_bytes(),
        );
        // 3-photo tag.
        pgn.extend_from_slice(
            format!("[ScoresheetPhotos \"{id_3a},{id_3b},{id_3c}\"]\n").as_bytes(),
        );
        // Pad well past `pgn_overlap_bytes` (512 bytes) so `window.drain(..)` executes multiple
        // times, then place a maximum-length 4-photo tag (259-byte value) straddling the boundary.
        let padding_len = 900usize;
        pgn.extend(std::iter::repeat_n(b' ', padding_len));
        pgn.push(b'\n');
        // Align the 4-photo tag so its first half lands in one 256-byte chunk and its second half
        // lands in the next chunk after a drain.
        let pad_to_boundary = 256 - (pgn.len() % 256);
        if pad_to_boundary > 40 {
            pgn.extend(std::iter::repeat_n(b'x', pad_to_boundary - 40));
            pgn.push(b'\n');
        }
        pgn.extend_from_slice(
            format!("[ScoresheetPhotos \"{id_4a},{id_4b},{id_4c},{id_4d}\"]\r\n1. e4 e5 *\r\n")
                .as_bytes(),
        );
        // Malformed tag must be ignored without aborting.
        pgn.extend_from_slice(b"[ScoresheetPhotos \"not-a-valid-hash\"]\n");

        assert!(
            pgn.len() > 1500,
            "fixture must significantly exceed overlap window to exercise drain"
        );
        let limits = SweepLimits {
            pgn_chunk_bytes: 256,
            pgn_overlap_bytes: 512,
            ..SweepLimits::default()
        };
        let mut marked = HashSet::new();
        let mut total = 0u64;
        scan_pgn_reader(
            &mut Cursor::new(&pgn),
            &mut marked,
            &mut total,
            &limits,
            &CancellationToken::new(),
        )
        .expect("scan pgn");

        let expected = [
            &id_bom,
            &id_ws,
            &id_nospace,
            &id_sameline,
            &id_3a,
            &id_3b,
            &id_3c,
            &id_4a,
            &id_4b,
            &id_4c,
            &id_4d,
        ];
        for id in expected {
            assert!(marked.contains(id), "expected id {id} to be marked");
        }
        assert_eq!(marked.len(), expected.len());
    }

    #[test]
    fn each_mark_source_keeps_its_photo_and_unmarked_respects_24h_grace() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(24 * 60 * 60 + 60);
        let young = now - Duration::from_secs(23 * 60 * 60);

        let id_lib_pgn = make_id('1');
        let id_trash = make_id('2');
        let id_ext_pgn = make_id('3');
        let id_reg_workspace_pgn = make_id('4');
        let id_lib_db = make_id('5');
        let id_legacy_db = make_id('6');
        let id_reg_db_root = make_id('7');
        let id_ext_db = make_id('8');
        let id_lz_a = make_id('a');
        let id_lz_b = "0123456789abcdef".repeat(4);
        let id_plain_session = make_id('b');
        let id_unmarked_old = make_id('d');
        let id_unmarked_young = make_id('e');
        // Use a real hex letter ('C') so uppercase normalization is actually exercised on all FSes.
        let id_uppercase_old = make_id('c').to_ascii_uppercase();

        let kept_paths = [
            harness.write_photo(&id_lib_pgn, old),
            harness.write_photo(&id_trash, old),
            harness.write_photo(&id_ext_pgn, old),
            harness.write_photo(&id_reg_workspace_pgn, old),
            harness.write_photo(&id_lib_db, old),
            harness.write_photo(&id_legacy_db, old),
            harness.write_photo(&id_reg_db_root, old),
            harness.write_photo(&id_ext_db, old),
            harness.write_photo(&id_lz_a, old),
            harness.write_photo(&id_lz_b, old),
            harness.write_photo(&id_plain_session, old),
            harness.write_photo(&id_unmarked_young, young),
        ];
        let deleted_old = harness.write_photo(&id_unmarked_old, old);
        let deleted_upper = harness.write_photo(&id_uppercase_old, old);
        // Foreign file in scoresheet-photos must never be touched.
        let foreign = harness.photo_root().join("readme.txt");
        fs::write(&foreign, b"keep me").expect("write foreign");
        set_mtime(&foreign, old);

        // 1. Default Library PGN with uppercase .PGN extension.
        let pgn_dir = harness.default_pgn_dir();
        fs::write(
            pgn_dir.join("CLUB.PGN"),
            format!("[ScoresheetPhotos \"{id_lib_pgn}\"]\n1. e4 e5 *\n"),
        )
        .expect("write lib pgn");

        // 2. Library trash PGN.
        let trash_bucket = pgn_dir
            .join(".en-croissant-trash")
            .join("0f8fad5b-d9cb-469f-a165-70867728950e");
        fs::create_dir_all(&trash_bucket).expect("create trash bucket");
        fs::write(
            trash_bucket.join("deleted.pgn"),
            format!("[ScoresheetPhotos \"{id_trash}\"]\n1. d4 d5 *\n"),
        )
        .expect("write trashed pgn");

        // 3. Registered external PGN workspace (custom switched Library folder).
        let reg_pgn_ws = harness.register_external_pgn_workspace("custom-library-pgn");
        fs::write(
            reg_pgn_ws.join("switched.pgn"),
            format!("[ScoresheetPhotos \"{id_reg_workspace_pgn}\"]\n1. Nf3 Nf6 *\n"),
        )
        .expect("write registered workspace pgn");

        // 4. Registered external PGN file.
        harness.register_external_pgn(
            "outside.pgn",
            format!("[ScoresheetPhotos \"{id_ext_pgn}\"]\n1. c4 e5 *\n").as_bytes(),
        );

        // 5. Default Library DB (.DB3 uppercase), legacy app-data DB, registered DB root, and
        // registered standalone DB.
        let db_dir = harness.default_db_dir();
        create_sqlite_db(&db_dir.join("LIBRARY.DB3"), Some(&id_lib_db));
        create_sqlite_db(&db_dir.join("legacy-no-table.db3"), None);

        let legacy_db_dir = harness.legacy_db_dir();
        create_sqlite_db(&legacy_db_dir.join("legacy-root.db3"), Some(&id_legacy_db));

        let reg_db_root = harness.register_external_db_root("custom-db-root");
        create_sqlite_db(&reg_db_root.join("custom-root.db3"), Some(&id_reg_db_root));

        harness.register_external_db("registered.db3", Some(&id_ext_db));

        // 6. Native workspace-session leaves: real lz-string UTF-16 + legacy plain JSON.
        let session_dir = harness.session_dir();
        workspace_session::write_in(
            &session_dir,
            "0f8fad5b-d9cb-469f-a165-70867728950e",
            REAL_LZ_COMPRESSED_1,
        )
        .expect("write lz session leaf");
        workspace_session::write_in(
            &session_dir,
            "7c9e6679-7425-40de-944b-e07fc1f90ae7",
            &format!(
                "{{\"version\":0,\"state\":{{\"headers\":{{\"other\":{{\"ScoresheetPhotos\":\"{id_plain_session}\"}}}}}}}}"
            ),
        )
        .expect("write legacy json session leaf");

        let summary = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep succeeds");
        assert_eq!(summary.deleted, 2);
        assert_eq!(summary.kept, kept_paths.len());
        assert_eq!(summary.errors, 0);
        assert!(!deleted_old.exists(), "unmarked >24h photo must be deleted");
        assert!(
            !deleted_upper.exists(),
            "case-normalized unmarked >24h photo must be deleted"
        );
        assert!(foreign.exists(), "foreign file must remain");
        for path in &kept_paths {
            assert!(
                path.exists(),
                "referenced or young photo must stay: {path:?}"
            );
        }
    }

    /// A notebook holding only what the sweep reads: `Entries.PictureId` at schema version 6.
    fn write_notebook(harness: &SweepHarness, picture_ids: &[&str]) -> PathBuf {
        let coach_dir = harness.app_data_path.join("coach");
        fs::create_dir_all(&coach_dir).expect("coach dir");
        let path = coach_dir.join("notebook.db3");
        let conn = Connection::open(&path).expect("open notebook");
        conn.execute_batch(
            "CREATE TABLE Entries (Id TEXT, PictureId TEXT); PRAGMA user_version = 6;",
        )
        .expect("notebook schema");
        for (index, id) in picture_ids.iter().enumerate() {
            conn.execute(
                "INSERT INTO Entries (Id, PictureId) VALUES (?1, ?2)",
                rusqlite::params![index.to_string(), id],
            )
            .expect("insert lesson");
        }
        path
    }

    #[test]
    fn a_lesson_picture_in_the_notebook_is_kept_and_an_unreferenced_one_is_removed() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let lesson_picture = harness.write_photo(&make_id('c'), old);
        let orphan = harness.write_photo(&make_id('d'), old);
        write_notebook(&harness, &[&make_id('c')]);

        let summary = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep succeeds");
        assert_eq!(summary.marked, 1);
        assert_eq!(summary.deleted, 1);
        assert!(lesson_picture.exists(), "a lesson's picture stays");
        assert!(!orphan.exists(), "an unreferenced picture is removed");
    }

    #[test]
    fn a_damaged_notebook_aborts_the_sweep_with_zero_deletions() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let picture = harness.write_photo(&make_id('e'), old);
        let notebook = write_notebook(&harness, &[]);
        // A zero-byte file reads as user_version 0: never "no references".
        fs::write(&notebook, b"").expect("truncate notebook");

        let abort = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect_err("a damaged notebook aborts");
        assert_eq!(abort.location, SweepLocation::Notebook);
        assert_eq!(abort.partial, None);
        assert!(picture.exists(), "nothing is deleted");
    }

    fn capture_pgn_version(harness: &SweepHarness, key: &str, content: String) {
        harness
            .versions
            .capture(
                key,
                VersionKind::Pgn,
                "games.pgn",
                CaptureMode::Forced,
                VersionReason::Edit,
                None,
                bytes_writer(content, 1),
            )
            .expect("capture version")
            .expect("version taken");
    }

    fn capture_database_version(harness: &SweepHarness, key: &str, path: &Path) {
        crate::version_history::capture_database(
            &harness.versions,
            key,
            &DatabaseFileTarget::for_test_path(path).expect("database target"),
            CaptureMode::Forced,
            VersionReason::Edit,
            None,
            &CancellationToken::new(),
        )
        .expect("capture version")
        .expect("version taken");
    }

    /// The files of the version history whose name ends in `suffix`.
    fn version_files(harness: &SweepHarness, suffix: &str) -> Vec<PathBuf> {
        let root = harness.app_data_path.join("version-history");
        let mut files = Vec::new();
        for bucket in fs::read_dir(root).expect("version history") {
            for file in fs::read_dir(bucket.expect("bucket").path()).expect("bucket files") {
                let path = file.expect("version file").path();
                if path.to_string_lossy().ends_with(suffix) {
                    files.push(path);
                }
            }
        }
        files
    }

    /// f-20261224-60: the live file no longer names the photo, but restoring a version would.
    #[test]
    fn photos_named_only_by_kept_versions_stay_until_the_versions_go() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let in_pgn = harness.write_photo(&make_id('a'), old);
        let in_database = harness.write_photo(&make_id('b'), old);
        let orphan = harness.write_photo(&make_id('c'), old);

        let tag = make_id('a');
        capture_pgn_version(
            &harness,
            "pgn",
            format!("[Event \"Club\"]\n[ScoresheetPhotos \"{tag}\"]\n\n1. e4 *\n"),
        );
        fs::write(
            harness.default_pgn_dir().join("games.pgn"),
            "[Event \"Other\"]\n\n1. d4 *\n",
        )
        .expect("live file without the game");
        let live = harness.external_path.join("live.db3");
        create_sqlite_db(&live, Some(&make_id('b')));
        capture_database_version(&harness, "database", &live);

        let sweep = || {
            harness
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect("sweep completes")
        };
        assert_eq!((sweep().marked, sweep().marked), (2, 2));
        assert!(in_pgn.exists(), "a kept PGN version names this photo");
        assert!(in_database.exists(), "a kept database version names it");
        assert!(!orphan.exists(), "nothing names this photo");

        harness.versions.delete_bucket("pgn").expect("delete");
        sweep();
        assert!(!in_pgn.exists(), "its version is gone");
        assert!(in_database.exists());
        harness.versions.delete_bucket("database").expect("delete");
        sweep();
        assert!(!in_database.exists(), "its version is gone");
    }

    #[test]
    fn a_pgn_version_is_read_once_and_again_when_its_photo_list_is_unusable() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let photo = harness.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let tag = make_id('a');
        let content = format!("[ScoresheetPhotos \"{tag}\"]\n\n1. e4 *\n");
        capture_pgn_version(&harness, "pgn", content.clone());
        // Versions are read whatever their size, unlike the Library files.
        let limits = SweepLimits {
            max_pgn_file_bytes: 1,
            max_total_pgn_bytes: 1,
            ..SweepLimits::default()
        };
        let marked = || {
            harness
                .run_with(now, &limits, &CancellationToken::new())
                .expect("sweep completes")
                .marked
        };
        let index = version_files(&harness, "index.json").remove(0);
        let index_before = fs::read(&index).expect("index");
        assert_eq!(marked(), 1);
        assert_eq!(
            fs::read(&index).expect("index"),
            index_before,
            "the ids stay out of the size-limited index"
        );

        let payload = version_files(&harness, ".pgn").remove(0);
        let list = version_files(&harness, "-photos.json").remove(0);
        fs::write(&payload, "[Event \"no photo\"]\n").expect("replace payload");
        assert_eq!(marked(), 1, "the recorded list is used");

        fs::write(&payload, content).expect("restore payload");
        for unusable in ["", "{\"version\":2,\"photos\":[]}"] {
            fs::write(&list, unusable).expect("damage list");
            assert_eq!(marked(), 1, "the version is read again");
            assert!(fs::read_to_string(&list)
                .expect("list written again")
                .contains(&tag));
        }
        assert!(photo.exists());
    }

    #[test]
    fn a_pgn_version_whose_reading_was_cancelled_records_no_photo_list() {
        let harness = SweepHarness::new();
        let tag = make_id('a');
        capture_pgn_version(&harness, "pgn", format!("[ScoresheetPhotos \"{tag}\"]\n"));
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        let name = harness.versions.payloads().expect("payloads").remove(0);
        let abort = harness
            .versions
            .with_payload(&name, |payload| {
                pgn_version_photo_ids(payload, &SweepLimits::default(), &cancelled)
            })
            .expect("open version")
            .expect("version present")
            .expect_err("a cancelled read fails");
        assert_eq!(abort.category, ErrorCategory::Cancellation);
        assert!(version_files(&harness, "-photos.json").is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn a_pgn_version_or_version_folder_that_cannot_be_opened_aborts() {
        use std::os::unix::fs::PermissionsExt;
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let photo = harness.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let tag = make_id('a');
        capture_pgn_version(&harness, "pgn", format!("[ScoresheetPhotos \"{tag}\"]\n"));
        let payload = version_files(&harness, ".pgn").remove(0);
        let bucket = payload.parent().expect("bucket").to_path_buf();
        for (path, open_mode) in [(payload, 0o600), (bucket, 0o700)] {
            fs::set_permissions(&path, fs::Permissions::from_mode(0o000)).expect("chmod 000");
            let result = harness.run_with(now, &SweepLimits::default(), &CancellationToken::new());
            fs::set_permissions(&path, fs::Permissions::from_mode(open_mode)).expect("chmod back");
            let abort = result.expect_err("an unreadable version aborts");
            assert_eq!(abort.location, SweepLocation::VersionHistory);
            assert!(photo.exists(), "nothing is deleted");
            assert!(version_files(&harness, "-photos.json").is_empty());
        }
    }

    #[test]
    fn a_version_without_a_usable_index_keeps_its_photos() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let photo = harness.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let tag = make_id('a');
        capture_pgn_version(&harness, "pgn", format!("[ScoresheetPhotos \"{tag}\"]\n"));
        fs::write(version_files(&harness, "index.json").remove(0), "{broken")
            .expect("damage index");
        harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep completes");
        assert!(photo.exists());
    }

    #[test]
    fn an_unreadable_version_or_version_history_aborts_with_zero_deletions() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let photo = harness.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let live = harness.external_path.join("live.db3");
        create_sqlite_db(&live, None);
        capture_database_version(&harness, "database", &live);
        fs::write(
            version_files(&harness, ".db3").remove(0),
            "not a database".repeat(100),
        )
        .expect("damage version");
        let abort = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect_err("a damaged version aborts");
        assert_eq!(abort.location, SweepLocation::VersionHistory);

        let abort = Scan {
            marks: Marks {
                unnamed: HashSet::from([make_id('a')]),
                ..Marks::default()
            },
            counters: ScanCounters::default(),
            goal: Goal::NameEveryPhoto,
            gone: BTreeSet::new(),
            limits: SweepLimits::default(),
            cancellation: &CancellationToken::new(),
        }
        .read_version_history(None)
        .expect_err("an unavailable version history aborts");
        assert_eq!(abort.location, SweepLocation::VersionHistory);
        assert!(photo.exists(), "nothing is deleted");
    }

    #[test]
    fn database_without_scoresheet_photos_table_counts_as_no_references() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let orphan = harness.write_photo(&make_id('d'), old);

        let db_dir = harness.default_db_dir();
        create_sqlite_db(&db_dir.join("old-build.db3"), None);

        let summary = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep succeeds with absent table");
        assert_eq!(summary.marked, 0);
        assert_eq!(summary.deleted, 1);
        assert!(!orphan.exists());
    }

    #[test]
    fn deleted_registered_pgn_is_skipped_and_the_sweep_goes_on() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let orphan_id = make_id('a');
        let kept_id = make_id('b');
        let gone_id = make_id('c');
        let orphan = h.write_photo(&orphan_id, old);
        let kept = h.write_photo(&kept_id, old);
        let gone = h.write_photo(&gone_id, old);

        let deleted = h.register_external_pgn(
            "deleted.pgn",
            format!("[ScoresheetPhotos \"{gone_id}\"]\n\n1. e4 e5 *\n").as_bytes(),
        );
        h.register_external_pgn(
            "present.pgn",
            format!("[ScoresheetPhotos \"{kept_id}\"]\n\n1. d4 d5 *\n").as_bytes(),
        );
        fs::remove_file(&deleted).expect("delete registered pgn");

        let summary = h
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("a deleted registered pgn must not abort the sweep");
        assert_eq!(summary.missing_registered, 1);
        assert_eq!(summary.marked, 1);
        assert_eq!(summary.deleted, 2);
        assert!(
            kept.exists(),
            "photo referenced by the present file is kept"
        );
        assert!(!orphan.exists(), "unreferenced photo is removed");
        assert!(!gone.exists(), "a deleted file refers to nothing");
    }

    #[test]
    fn deleted_registered_database_is_skipped_and_the_sweep_goes_on() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let kept_id = make_id('a');
        let gone_id = make_id('b');
        let kept = h.write_photo(&kept_id, old);
        let gone = h.write_photo(&gone_id, old);

        let deleted = h.register_external_db("deleted.db3", Some(&gone_id));
        h.register_external_db("present.db3", Some(&kept_id));
        fs::remove_file(&deleted).expect("delete registered database");

        let summary = h
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("a deleted registered database must not abort the sweep");
        assert_eq!(summary.missing_registered, 1);
        assert_eq!(summary.marked, 1);
        assert_eq!(summary.deleted, 1);
        assert!(
            kept.exists(),
            "photo referenced by the present database is kept"
        );
        assert!(!gone.exists(), "a deleted database refers to nothing");
    }

    /// f-20261224-59: the file manager moved a listed database into a folder Studio never listed.
    #[test]
    fn a_database_moved_into_a_new_subfolder_keeps_its_photos() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let moved_id = make_id('a');
        let top_id = make_id('b');
        let listed_id = make_id('c');
        let hidden_id = make_id('d');
        let legacy_id = make_id('e');
        let custom_id = make_id('f');
        let kept = [
            &moved_id, &top_id, &listed_id, &hidden_id, &legacy_id, &custom_id,
        ]
        .map(|id| h.write_photo(id, old));
        let orphan = h.write_photo(&make_id('0'), old);

        let root = h.default_db_dir();
        create_sqlite_db(&root.join("games.db3"), Some(&moved_id));
        create_sqlite_db(&root.join("top.db3"), Some(&top_id));
        fs::create_dir(root.join("Listed")).expect("create listed folder");
        create_sqlite_db(&root.join("Listed").join("listed.db3"), Some(&listed_id));
        h.authority
            .with_mut(|auth| {
                let handle = auth.get_or_create_database_root(&root, "Databases", None)?;
                auth.list_database_children_cancellable(&handle, &CancellationToken::new())
            })
            .expect("authority lock")
            .expect("list databases");

        let own = root.join("Own").join("2026");
        fs::create_dir_all(&own).expect("create new folders");
        fs::rename(root.join("games.db3"), own.join("games.db3")).expect("move database");
        fs::create_dir(root.join(".private")).expect("create hidden folder");
        create_sqlite_db(&root.join(".private").join("h.db3"), Some(&hidden_id));
        let legacy = h.legacy_db_dir().join("Sub");
        fs::create_dir(&legacy).expect("create legacy subfolder");
        create_sqlite_db(&legacy.join("legacy.db3"), Some(&legacy_id));
        let custom = h.register_external_db_root("custom").join("Sub");
        fs::create_dir(&custom).expect("create custom subfolder");
        create_sqlite_db(&custom.join("custom.db3"), Some(&custom_id));

        let summary = h
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep completes");
        assert_eq!(
            summary.missing_registered, 1,
            "the moved file's old entry is provably gone"
        );
        for (index, path) in kept.iter().enumerate() {
            assert!(path.exists(), "referenced photo {index} must stay");
        }
        assert!(!orphan.exists(), "unreferenced photo is removed");
    }

    #[test]
    fn a_folder_used_for_pgn_files_and_databases_is_read_for_both() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let (pgn_id, db_id) = (make_id('a'), make_id('b'));
        let kept = [&pgn_id, &db_id].map(|id| h.write_photo(id, old));
        let shared = h.register_external_pgn_workspace("shared");
        assert_eq!(shared, h.register_external_db_root("shared"));
        fs::write(
            shared.join("g.pgn"),
            format!("[ScoresheetPhotos \"{pgn_id}\"]\n\n*\n"),
        )
        .expect("write pgn");
        create_sqlite_db(&shared.join("g.db3"), Some(&db_id));

        h.run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep completes");
        assert!(kept[0].exists(), "photo of the PGN file must stay");
        assert!(kept[1].exists(), "photo of the database must stay");
    }

    /// The walk once stopped at 32 levels.
    #[test]
    fn a_database_as_deep_as_studio_lists_does_not_stop_the_sweep() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let id = make_id('a');
        let kept = h.write_photo(&id, old);
        let orphan = h.write_photo(&make_id('b'), old);
        let deep = (0..MAX_DATABASE_TREE_DEPTH).fold(h.default_db_dir(), |path, _| path.join("d"));
        fs::create_dir_all(&deep).expect("deep dir");
        create_sqlite_db(&deep.join("g.db3"), Some(&id));

        h.run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep completes");
        assert!(kept.exists(), "photo of the deep database must stay");
        assert!(!orphan.exists(), "unreferenced photo is removed");
    }

    /// Linux alone stores such names; macOS and Windows refuse to create them. A PGN file is read
    /// like any other; a database SQLite cannot open under its name counts as unreadable.
    #[cfg(target_os = "linux")]
    #[test]
    fn files_whose_names_are_not_utf8_never_lose_their_photos() {
        use std::os::unix::ffi::OsStrExt;

        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let (pgn_id, db_id) = (make_id('a'), make_id('b'));
        let pgn_photo = h.write_photo(&pgn_id, old);
        fs::write(
            h.default_pgn_dir()
                .join(OsStr::from_bytes(b"M\xfcller.pgn")),
            format!("[ScoresheetPhotos \"{pgn_id}\"]\n\n*\n"),
        )
        .expect("write pgn");
        h.run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep completes");
        assert!(pgn_photo.exists(), "photo of the PGN file must stay");

        let db_photo = h.write_photo(&db_id, old);
        let dir = h.default_db_dir();
        create_sqlite_db(&dir.join("m.db3"), Some(&db_id));
        fs::rename(
            dir.join("m.db3"),
            dir.join(OsStr::from_bytes(b"M\xfcller.db3")),
        )
        .expect("rename database");
        let abort = h
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect_err("a database that cannot be opened must abort");
        assert_eq!(abort.location, SweepLocation::LibraryDatabase);
        assert!(db_photo.exists(), "photo of the database must stay");
    }

    #[test]
    fn an_import_staging_folder_does_not_stop_the_sweep_but_a_similar_name_does() {
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let id = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
        for prefix in native_databases::SWEPT_PREFIXES {
            for (name, read) in [
                (format!("{prefix}-{id}"), false),
                (format!("{prefix}-notes"), true),
            ] {
                let h = SweepHarness::new();
                let orphan = h.write_photo(&make_id('a'), old);
                let folder = h.default_db_dir().join(&name);
                fs::create_dir(&folder).expect("create folder");
                fs::write(folder.join("db.db3"), b"unfinished").expect("write unfinished copy");
                let result = h.run_with(now, &SweepLimits::default(), &CancellationToken::new());
                assert_eq!(result.is_err(), read, "{name}: {result:?}");
                assert_eq!(orphan.exists(), read, "{name}");
            }

            // Imports are never staged in a Library folder, so there the name means nothing.
            let h = SweepHarness::new();
            let id_photo = make_id('b');
            let kept = h.write_photo(&id_photo, old);
            let folder = h.default_pgn_dir().join(format!("{prefix}-{id}"));
            fs::create_dir(&folder).expect("create library folder");
            fs::write(
                folder.join("g.pgn"),
                format!("[ScoresheetPhotos \"{id_photo}\"]\n\n*\n"),
            )
            .expect("write pgn");
            h.run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect("sweep completes");
            assert!(kept.exists(), "{prefix}: photo of the PGN file must stay");
        }
    }

    #[test]
    fn registered_database_with_a_missing_folder_still_aborts() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let orphan = h.write_photo(&make_id('c'), old);
        let folder = h.external_path.join("volume");
        fs::create_dir_all(&folder).expect("create volume folder");
        let database = h.register_external_db("volume/games.db3", None);
        h.record_on_volume(&database, OTHER_VOLUME);
        fs::remove_dir_all(&folder).expect("remove volume folder");

        let abort = h
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect_err("registered database with a missing folder must abort");
        assert_eq!(abort.location, SweepLocation::RegisteredDatabase);
        assert!(orphan.exists(), "zero deletions on abort");
    }

    #[test]
    fn fail_closed_on_corrupt_db_missing_registered_and_session_anomalies() {
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);

        // (a) Corrupt database in Library DB root reports Database category.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('a'), old);
            fs::write(h.default_db_dir().join("corrupt.db3"), b"not sqlite").expect("corrupt db");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("corrupt db must abort");
            assert_eq!(abort.location, SweepLocation::LibraryDatabase);
            assert_eq!(abort.category, ErrorCategory::Database);
            assert!(orphan.exists(), "zero deletions on abort");
        }

        // (b) Registered external PGN on a volume that is not there: its folder is missing, and it
        //     may still hold references.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('b'), old);
            let folder = h.external_path.join("volume");
            fs::create_dir_all(&folder).expect("create volume folder");
            let pgn = h.register_external_pgn("volume/vanished.pgn", b"1. e4 e5 *\n");
            h.record_on_volume(&pgn, OTHER_VOLUME);
            fs::remove_dir_all(&folder).expect("remove volume folder");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("registered pgn with a missing folder must abort");
            assert_eq!(abort.location, SweepLocation::RegisteredPgn);
            assert!(orphan.exists(), "zero deletions on abort");
        }

        // (b2) Registered external PGN replaced by another file of the same name: it may hold
        //      references the sweep did not read.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('b'), old);
            let ext = h.register_external_pgn("replaced.pgn", b"1. e4 e5 *\n");
            let replacement = h.external_path.join("replacement.pgn");
            fs::write(&replacement, b"1. d4 d5 *\n").expect("write replacement");
            fs::rename(&replacement, &ext).expect("replace registered pgn");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("replaced registered pgn must abort");
            assert_eq!(abort.location, SweepLocation::RegisteredPgn);
            assert_eq!(abort.category, ErrorCategory::Conflict);
            assert!(orphan.exists(), "zero deletions on abort");
        }

        // (c) Undecodable session leaf.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('c'), old);
            workspace_session::write_in(
                &h.session_dir(),
                "0f8fad5b-d9cb-469f-a165-70867728950e",
                "<<<not-lz-and-not-json>>>",
            )
            .expect("write bad leaf");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("undecodable session leaf must abort");
            assert_eq!(abort.location, SweepLocation::WorkspaceSession);
            assert!(orphan.exists(), "zero deletions on abort");
        }

        // (d) Skipped UUID session leaf (non-UTF-8 bytes).
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('d'), old);
            let session_path = h.session_dir().path().to_path_buf();
            fs::write(
                session_path.join("0f8fad5b-d9cb-469f-a165-70867728950e.json"),
                [0xFFu8, 0xFE, 0x00],
            )
            .expect("write non-utf8 leaf");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("skipped session leaf must abort");
            assert_eq!(abort.location, SweepLocation::WorkspaceSession);
            assert!(orphan.exists(), "zero deletions on abort");
        }

        // (e) Skipped fixed leaves (workspace.json and page-tabs.json).
        for fixed_leaf in ["workspace.json", "page-tabs.json"] {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('1'), old);
            let session_path = h.session_dir().path().to_path_buf();
            fs::write(session_path.join(fixed_leaf), [0xFFu8, 0xFE, 0x00])
                .expect("write non-utf8 fixed leaf");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("skipped fixed leaf must abort");
            assert_eq!(abort.location, SweepLocation::WorkspaceSession);
            assert!(orphan.exists(), "zero deletions on {fixed_leaf} abort");
        }

        // (f) Quarantined session leaf bucket present.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('e'), old);
            let session_dir = h.session_dir();
            workspace_session::write_in(
                &session_dir,
                "0f8fad5b-d9cb-469f-a165-70867728950e",
                REAL_LZ_COMPRESSED_2,
            )
            .expect("write leaf");
            workspace_session::quarantine_in(
                &session_dir,
                Some(&["0f8fad5b-d9cb-469f-a165-70867728950e".to_owned()]),
            )
            .expect("quarantine leaf");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("quarantined session leaf must abort");
            assert_eq!(abort.location, SweepLocation::WorkspaceSession);
            assert!(orphan.exists(), "zero deletions on abort");
        }

        // (g) Omitted session leaves (> WORKSPACE_SESSION_NAMES_MAX).
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('f'), old);
            let session_path = h.session_dir().path().to_path_buf();
            for i in 0..=WORKSPACE_SESSION_NAMES_MAX {
                let id = uuid::Uuid::from_u128(i as u128 + 1)
                    .hyphenated()
                    .to_string();
                fs::write(session_path.join(format!("{id}.json")), "{}").expect("write leaf");
            }
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("omitted session leaves must abort");
            assert_eq!(abort.location, SweepLocation::WorkspaceSession);
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists(), "zero deletions on abort");
        }
    }

    #[test]
    fn fail_closed_on_unreadable_default_roots_and_home_lookup_failure() {
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);

        // (a) Regular file blocking default visible PGN folder.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('1'), old);
            let studio = h.home_path.join("ChessRiddle Studio");
            fs::create_dir_all(&studio).expect("studio dir");
            fs::write(studio.join("PGN"), b"not a directory").expect("pgn blocker");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("blocked default PGN root must abort");
            assert_eq!(abort.location, SweepLocation::LibraryPgn);
            assert!(orphan.exists());
        }

        // (b) Regular file blocking default visible Databases folder.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('2'), old);
            let studio = h.home_path.join("ChessRiddle Studio");
            fs::create_dir_all(&studio).expect("studio dir");
            fs::write(studio.join("Databases"), b"not a directory").expect("db blocker");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("blocked default DB root must abort");
            assert_eq!(abort.location, SweepLocation::LibraryDatabase);
            assert!(orphan.exists());
        }

        // (c) Regular file blocking workspace-session root.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('3'), old);
            fs::write(h.app_data_path.join("workspace-session"), b"not a dir")
                .expect("session blocker");
            let abort = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect_err("blocked session root must abort");
            assert_eq!(abort.location, SweepLocation::WorkspaceSession);
            assert!(orphan.exists());
        }

        // (d) Home lookup failure fails closed for both Pgn and Databases (never silently skips).
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('4'), old);
            let app_data_path = h.app_data_path.clone();
            let failing_home = || Err(Error::Conflict("home unavailable".into()));
            let app_fn = move || Ok(AppDataDir::for_test(&app_data_path));
            let lookups = DefaultDirLookups::new(&failing_home, &app_fn);
            assert!(
                open_existing_visible_default_dir(&lookups, VisibleDefaultKind::Databases).is_err(),
                "home lookup failure must fail closed for Databases"
            );
            let abort = run_sweep(
                &h.app_data,
                &lookups,
                &h.authority,
                Some(&h.versions),
                now,
                &SweepLimits::default(),
                &CancellationToken::new(),
            )
            .expect_err("home lookup failure must abort sweep");
            assert_eq!(abort.location, SweepLocation::LibraryPgn);
            assert!(orphan.exists());
        }
    }

    #[test]
    fn fail_closed_on_hit_scan_bounds_and_cancellation() {
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);

        // (a) Depth bound.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('1'), old);
            let deep = h.default_pgn_dir().join("a").join("b").join("c");
            fs::create_dir_all(&deep).expect("deep dir");
            let limits = SweepLimits {
                max_scan_depth: 2,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("depth bound must abort");
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists());
        }

        // (a2) Depth bound below a database folder; the bound itself is still read.
        for (max_scan_depth, aborts) in [(1, true), (2, false)] {
            let h = SweepHarness::new();
            let id = make_id('1');
            let kept = h.write_photo(&id, old);
            let deep = h.default_db_dir().join("a").join("b");
            fs::create_dir_all(&deep).expect("deep dir");
            create_sqlite_db(&deep.join("deep.db3"), Some(&id));
            let limits = SweepLimits {
                max_scan_depth,
                ..SweepLimits::default()
            };
            let result = h.run_with(now, &limits, &CancellationToken::new());
            match result {
                Err(abort) => {
                    assert!(aborts, "depth {max_scan_depth} must be read: {abort:?}");
                    assert_eq!(abort.location, SweepLocation::LibraryDatabase);
                    assert_eq!(abort.category, ErrorCategory::ResourceLimit);
                }
                Ok(_) => assert!(!aborts, "depth bound must abort"),
            }
            assert!(kept.exists());
        }

        // (b) Entries bound.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('2'), old);
            let pgn_dir = h.default_pgn_dir();
            for i in 0..5 {
                fs::write(pgn_dir.join(format!("g{i}.pgn")), b"1. e4 *\n").expect("write pgn");
            }
            let limits = SweepLimits {
                max_scan_entries: 3,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("entries bound must abort");
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists());
        }

        // (c) Files bound.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('3'), old);
            let pgn_dir = h.default_pgn_dir();
            fs::write(pgn_dir.join("a.pgn"), b"1. e4 *\n").expect("write a");
            fs::write(pgn_dir.join("b.pgn"), b"1. d4 *\n").expect("write b");
            let limits = SweepLimits {
                max_scan_files: 1,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("files bound must abort");
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists());
        }

        // (c2) Files bound reached by databases in a subfolder.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('3'), old);
            let folder = h.default_db_dir().join("Own");
            fs::create_dir(&folder).expect("create folder");
            create_sqlite_db(&folder.join("a.db3"), None);
            create_sqlite_db(&folder.join("b.db3"), None);
            let limits = SweepLimits {
                max_scan_files: 1,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("files bound must abort");
            assert_eq!(abort.location, SweepLocation::LibraryDatabase);
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists());
        }

        // (d) Per-file PGN bytes bound.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('4'), old);
            fs::write(h.default_pgn_dir().join("big.pgn"), vec![b'a'; 256]).expect("write big");
            let limits = SweepLimits {
                max_pgn_file_bytes: 128,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("per-file bytes bound must abort");
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists());
        }

        // (e) Total PGN bytes bound across multiple files (each under per-file cap).
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('5'), old);
            let pgn_dir = h.default_pgn_dir();
            fs::write(pgn_dir.join("part1.pgn"), vec![b'a'; 100]).expect("write part1");
            fs::write(pgn_dir.join("part2.pgn"), vec![b'b'; 100]).expect("write part2");
            let limits = SweepLimits {
                max_pgn_file_bytes: 150,
                max_total_pgn_bytes: 150,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("total PGN bytes bound must abort");
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(orphan.exists());
        }

        // (f) Photo root entries bound.
        {
            let h = SweepHarness::new();
            let p1 = h.write_photo(&make_id('6'), old);
            let p2 = h.write_photo(&make_id('7'), old);
            let p3 = h.write_photo(&make_id('8'), old);
            let limits = SweepLimits {
                max_photo_entries: 2,
                ..SweepLimits::default()
            };
            let abort = h
                .run_with(now, &limits, &CancellationToken::new())
                .expect_err("photo root entries bound must abort");
            assert_eq!(abort.location, SweepLocation::PhotoStore);
            assert_eq!(abort.category, ErrorCategory::ResourceLimit);
            assert!(p1.exists() && p2.exists() && p3.exists());
        }

        // (g) Cancellation before sweep deletes nothing.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('9'), old);
            let token = CancellationToken::new();
            token.cancel();
            let abort = h
                .run_with(now, &SweepLimits::default(), &token)
                .expect_err("cancelled sweep must abort");
            assert_eq!(abort.category, ErrorCategory::Cancellation);
            assert!(orphan.exists());
        }
    }

    #[cfg(unix)]
    #[test]
    fn unix_links_are_not_followed_and_unreadable_entries_abort() {
        use std::os::unix::fs::PermissionsExt;

        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);

        // Symlink inside scoresheet-photos named like a 64-hex id is never deleted.
        {
            let h = SweepHarness::new();
            let outside = h.external_path.join("outside.jpg");
            fs::write(&outside, b"outside").expect("write outside");
            let link_path = h.photo_root().join(make_id('a'));
            std::os::unix::fs::symlink(&outside, &link_path).expect("create symlink");

            let summary = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect("sweep succeeds");
            assert_eq!(summary.deleted, 0);
            assert!(link_path.symlink_metadata().is_ok());
            assert!(outside.exists());
        }

        // Linked folders are not entered: the files behind them would stop or feed the sweep.
        {
            let h = SweepHarness::new();
            let id = make_id('d');
            let unmarked = h.write_photo(&id, old);
            let outside = h.external_path.join("outside");
            fs::create_dir(&outside).expect("create outside folder");
            fs::write(outside.join("corrupt.db3"), b"not sqlite").expect("write corrupt db");
            fs::write(
                outside.join("g.pgn"),
                format!("[ScoresheetPhotos \"{id}\"]\n\n*\n"),
            )
            .expect("write outside pgn");
            for root in [h.default_db_dir(), h.default_pgn_dir()] {
                std::os::unix::fs::symlink(&outside, root.join("link")).expect("link folder");
            }
            let summary = h
                .run_with(now, &SweepLimits::default(), &CancellationToken::new())
                .expect("a linked folder must not be read");
            assert_eq!(summary.marked, 0);
            assert!(!unmarked.exists());
        }

        // Unreadable PGN file inside Library PGN dir aborts with zero deletions.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('b'), old);
            let pgn = h.default_pgn_dir().join("locked.pgn");
            fs::write(&pgn, b"1. e4 *\n").expect("write pgn");
            fs::set_permissions(&pgn, fs::Permissions::from_mode(0o000)).expect("chmod 000");

            let result = h.run_with(now, &SweepLimits::default(), &CancellationToken::new());
            // Restore permissions before asserting so tempdir cleanup always succeeds.
            let _ = fs::set_permissions(&pgn, fs::Permissions::from_mode(0o600));

            let abort = result.expect_err("unreadable pgn must abort");
            assert_eq!(abort.location, SweepLocation::LibraryPgn);
            assert!(orphan.exists(), "zero deletions on unreadable pgn");
        }

        // Unreadable subfolder of the Databases folder: it may hold references.
        {
            let h = SweepHarness::new();
            let orphan = h.write_photo(&make_id('c'), old);
            let locked = h.default_db_dir().join("Locked");
            fs::create_dir(&locked).expect("create locked folder");
            fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).expect("chmod 000");

            let result = h.run_with(now, &SweepLimits::default(), &CancellationToken::new());
            let _ = fs::set_permissions(&locked, fs::Permissions::from_mode(0o700));

            let abort = result.expect_err("unreadable database folder must abort");
            assert_eq!(abort.location, SweepLocation::LibraryDatabase);
            assert!(orphan.exists(), "zero deletions on unreadable folder");
        }
    }

    #[test]
    fn stale_atomic_temps_are_removed_and_fresh_ones_are_kept() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let stale_time = now - Duration::from_secs(120);
        let fresh_time = now - Duration::from_secs(10);

        let root = harness.photo_root();
        let stale_temp = root.join(format!(".atomic-{}", uuid::Uuid::new_v4().hyphenated()));
        let fresh_temp = root.join(format!(".atomic-{}", uuid::Uuid::new_v4().hyphenated()));
        fs::write(&stale_temp, b"stale").expect("write stale temp");
        fs::write(&fresh_temp, b"fresh").expect("write fresh temp");
        set_mtime(&stale_temp, stale_time);
        set_mtime(&fresh_temp, fresh_time);

        let summary = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep succeeds");
        assert_eq!(summary.temps_removed, 1);
        assert!(!stale_temp.exists(), "stale .atomic-* temp must be removed");
        assert!(fresh_temp.exists(), "fresh .atomic-* temp must be kept");
    }

    #[test]
    fn sweep_delete_step_blocks_on_store_lock_and_racing_store_keeps_its_file() {
        let harness = SweepHarness::new();
        let jpeg = vec![
            0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 77, 0xFF, 0xD9,
        ];
        let url = encode_jpeg_data_url(&jpeg);
        let ids = store_photos_in_app_data(&harness.app_data, std::slice::from_ref(&url))
            .expect("initial store");
        let id = &ids[0];
        let leaf_path = harness.photo_root().join(id);

        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        set_mtime(&leaf_path, old);

        // 1. Prove `sweep_photo_root` acquires `lock_store()`: holding `lock_store()` blocks a real
        // `run_sweep` call on another thread before it can delete the >24h orphan.
        let guard = lock_store();
        let app_data_path = harness.app_data_path.clone();
        let home_path = harness.home_path.clone();
        let authority = harness.authority.clone();
        let versions = Arc::clone(&harness.versions);
        let (started_tx, started_rx) = mpsc::channel();
        let (done_tx, done_rx) = mpsc::channel();
        let sweep_thread = std::thread::spawn(move || {
            started_tx.send(()).expect("signal sweep start");
            let app_data = AppDataDir::for_test(&app_data_path);
            let home_fn = move || Ok(HomeDir::for_test(&home_path, "com.chessriddle.studio"));
            let app_fn = move || Ok(AppDataDir::for_test(&app_data_path));
            let lookups = DefaultDirLookups::new(&home_fn, &app_fn);
            let res = run_sweep(
                &app_data,
                &lookups,
                &authority,
                Some(&versions),
                now,
                &SweepLimits::default(),
                &CancellationToken::new(),
            );
            done_tx.send(res).expect("signal sweep done");
        });
        started_rx.recv().expect("sweep thread started");
        assert!(
            done_rx.recv_timeout(Duration::from_millis(80)).is_err(),
            "run_sweep must block in sweep_photo_root while lock_store() is held"
        );
        assert!(
            leaf_path.exists(),
            "orphan must not be deleted while lock_store() is held"
        );
        drop(guard);

        let summary = done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("sweep completes after lock_store() is released")
            .expect("sweep succeeds");
        sweep_thread.join().expect("join sweep thread");
        assert_eq!(summary.deleted, 1);
        assert!(!leaf_path.exists());

        // 2. Re-store before sweep acquires lock_store -> atomic replace refreshes mtime -> kept!
        store_photos_in_app_data(&harness.app_data, std::slice::from_ref(&url))
            .expect("re-store refreshes mtime");
        let summary = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect("sweep succeeds");
        assert_eq!(summary.deleted, 0);
        assert!(leaf_path.exists(), "re-stored photo must survive sweep");
    }

    #[test]
    fn sweep_is_disabled_when_app_data_locked_is_false() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let orphan = harness.write_photo(&make_id('e'), old);

        let app = tauri::test::mock_app();
        let sweep = ScoresheetPhotoSweep::start(
            app.handle(),
            harness.authority.clone(),
            FolderSwitchCoordinator::default(),
            told(),
            None,
            false,
        );
        assert!(sweep.0.is_none(), "sweep must stay disabled when unlocked");
        tauri::async_runtime::block_on(sweep.shutdown());
        assert!(orphan.exists(), "unlocked sweep must delete nothing");
    }

    #[tokio::test]
    async fn sweep_waits_for_database_migration_gate_and_cancels_cleanly_on_shutdown() {
        let make_candidate = || LegacyMigrationCandidate {
            kind: FolderSwitchKind::Database,
            source_root: PathRef {
                id: "legacy-db".into(),
            },
            source_path: PathBuf::new(),
            source_identity: (0, 0),
            engine_descendants: HashSet::new(),
        };
        let coordinator = FolderSwitchCoordinator::default();
        let pending = coordinator.raise_migration_gates(vec![make_candidate()]);
        assert_eq!(pending.len(), 1);
        let (_, gate_guard) = pending.into_iter().next().expect("db gate");

        // While the database migration gate is raised, the sweep must not enter its runner.
        let ran = Arc::new(AtomicBool::new(false));
        let ran_clone = Arc::clone(&ran);
        let (done_tx, done_rx) = tokio::sync::oneshot::channel();
        let sweep =
            ScoresheetPhotoSweep::spawn_with_runner(coordinator.clone(), told(), move |_token| {
                ran_clone.store(true, Ordering::SeqCst);
                let _ = done_tx.send(());
                Ok(SweepSummary::default())
            });

        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(
            !ran.load(Ordering::SeqCst),
            "sweep must wait for FolderSwitchKind::Database migration gate before running"
        );

        // Releasing the gate lets the sweep run to completion.
        drop(gate_guard);
        tokio::time::timeout(Duration::from_secs(5), done_rx)
            .await
            .expect("sweep finishes after migration gate clears")
            .expect("runner signaled");
        assert!(ran.load(Ordering::SeqCst));
        sweep.shutdown().await;

        // Shutting down while the gate is raised cancels cleanly without running the sweep.
        let pending = coordinator.raise_migration_gates(vec![make_candidate()]);
        let (_, held_guard) = pending.into_iter().next().expect("db gate");
        let ran_cancelled = Arc::new(AtomicBool::new(false));
        let ran_cancelled_clone = Arc::clone(&ran_cancelled);
        let cancelled_sweep =
            ScoresheetPhotoSweep::spawn_with_runner(coordinator.clone(), told(), move |_token| {
                ran_cancelled_clone.store(true, Ordering::SeqCst);
                Ok(SweepSummary::default())
            });
        tokio::time::sleep(Duration::from_millis(40)).await;
        cancelled_sweep.shutdown().await;
        assert!(
            !ran_cancelled.load(Ordering::SeqCst),
            "shutdown while gated must cancel without running the sweep"
        );
        drop(held_guard);
    }

    #[tokio::test]
    async fn sweep_waits_for_the_startup_reconciliation_of_owners() {
        let ran = Arc::new(AtomicBool::new(false));
        let start = |owners_reconciled: &Arc<Notify>| {
            let ran = Arc::clone(&ran);
            let (done_tx, done_rx) = tokio::sync::oneshot::channel();
            let sweep = ScoresheetPhotoSweep::spawn_with_runner(
                FolderSwitchCoordinator::default(),
                Arc::clone(owners_reconciled),
                move |_| {
                    ran.store(true, Ordering::SeqCst);
                    let _ = done_tx.send(());
                    Ok(SweepSummary::default())
                },
            );
            (sweep, done_rx)
        };

        let owners_reconciled = Arc::new(Notify::new());
        let (sweep, _done) = start(&owners_reconciled);
        tokio::time::sleep(Duration::from_millis(60)).await;
        sweep.shutdown().await;
        assert!(!ran.load(Ordering::SeqCst), "nobody told the sweep yet");

        let (_sweep, done) = start(&owners_reconciled);
        owners_reconciled.notify_one();
        tokio::time::timeout(Duration::from_secs(5), done)
            .await
            .expect("the sweep starts once told")
            .expect("runner signaled");
    }

    /// f-20261224-61: the Databases folder is on an external disk, the player switches to another
    /// one, and Studio starts once with the disk unplugged.
    #[test]
    fn photos_of_a_given_up_folder_survive_a_start_without_its_disk() {
        let h = SweepHarness::new();
        let _volume = h.on_a_lasting_volume();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let photo = h.write_photo(&make_id('a'), old);
        let given_up = h.register_external_db_root("disk");
        create_sqlite_db(&given_up.join("games.db3"), Some(&make_id('a')));
        let active = h.external_path.join("new");
        fs::create_dir(&active).expect("new folder");

        h.restart(Some(&active));
        let unplugged = h.external_path.join("unplugged");
        fs::rename(&given_up, &unplugged).expect("unplug");
        let volume = h.record_on_volume(&given_up, OTHER_VOLUME);
        let abort = h.sweep(now).expect_err("the folder may hold references");
        assert_eq!(abort.location, SweepLocation::LibraryDatabase);

        fs::rename(&unplugged, &given_up).expect("plug in");
        h.record_on_volume(&given_up, volume);
        h.restart(Some(&active));
        h.sweep(now).expect("sweep completes");
        assert!(photo.exists(), "a game in the given up folder names it");
        h.restart(Some(&active));
        h.sweep(now).expect("sweep completes");
        assert!(photo.exists(), "the folder is still known");
    }

    #[test]
    fn entries_without_an_owner_go_once_they_were_read_and_name_no_photo() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let young = now - Duration::from_secs(60 * 60);
        h.write_photo(&make_id('a'), old);
        h.write_photo(&make_id('b'), young);
        h.register_external_pgn(
            "old-photo.pgn",
            format!("[ScoresheetPhotos \"{}\"]\n\n*\n", make_id('a')).as_bytes(),
        );
        h.register_external_db("young-photo.db3", Some(&make_id('b')));
        h.register_external_db("photo-gone.db3", Some(&make_id('c')));
        h.register_external_pgn("no-photo.pgn", b"1. e4 *\n");
        let unreadable = h.register_external_db("damaged.db3", None);
        fs::write(&unreadable, b"not sqlite").expect("damage");
        let library = h.register_external_pgn_workspace("library");
        fs::write(library.join("games.pgn"), b"1. d4 *\n").expect("library file");
        let library = h.register_external_pgn_workspace("library-with-photo");
        fs::create_dir(library.join("Club")).expect("library subfolder");
        fs::write(
            library.join("Club").join("games.pgn"),
            format!("[ScoresheetPhotos \"{}\"]\n\n*\n", make_id('b')),
        )
        .expect("library file");
        let databases = h.register_external_db_root("databases");
        fs::create_dir(databases.join("Own")).expect("databases subfolder");
        create_sqlite_db(
            &databases.join("Own").join("games.db3"),
            Some(&make_id('b')),
        );
        assert_eq!(h.registered_paths(), 8);

        h.restart(None);
        assert_eq!(h.registered_paths(), 8, "reconciliation alone drops none");
        h.sweep(now).expect("the only old photo is named early");
        assert_eq!(
            h.registered_paths(),
            5,
            "three name a young photo, one names an old photo, one is unreadable"
        );

        // Without any photo there is nothing an entry could be needed for.
        fs::remove_dir_all(h.photo_root()).expect("remove photos");
        h.restart(None);
        h.sweep(now).expect("sweep completes");
        assert_eq!(h.registered_paths(), 0);
    }

    #[test]
    fn an_entry_used_since_startup_or_kept_by_its_owner_is_not_dropped() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        h.write_photo(&make_id('a'), now);
        let used = h.register_external_pgn("used.pgn", b"1. e4 *\n");
        let owned = h.register_external_pgn("owned.pgn", b"1. c4 *\n");
        let deleted = h.register_external_pgn("owned-deleted.pgn", b"1. f4 *\n");
        h.register_external_pgn("unused.pgn", b"1. d4 *\n");
        h.restart_with_owned(None, &[&owned, &deleted]);
        fs::remove_file(&deleted).expect("delete");
        h.write_photo(&make_id('b'), now - Duration::from_secs(30 * 60 * 60));
        h.authority
            .with_mut(|auth| {
                let id = auth.id_at_for_test(&used);
                auth.resolve(&id, PathOperation::ReadPgn, &[]).map(|_| ())
            })
            .expect("authority lock")
            .expect("the player opens the file");
        assert_eq!(h.sweep(now).expect("sweep completes").missing_registered, 1);
        assert_eq!(
            h.registered_paths(),
            3,
            "used, owned, and owned but deleted"
        );
    }

    /// Without a finished reconciliation nobody knows whether the entry has an owner.
    #[test]
    fn a_deleted_file_stays_registered_when_its_owner_is_unknown() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        h.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let deleted = h.register_external_pgn("deleted.pgn", b"1. e4 *\n");
        fs::remove_file(&deleted).expect("delete");
        *h.authority.raw_for_test().lock().expect("authority") =
            Some(PathAuthority::open(h.registry_path(), Vec::new()).expect("open authority again"));
        assert_eq!(h.sweep(now).expect("sweep completes").missing_registered, 1);
        assert_eq!(h.registered_paths(), 1);
    }

    /// The deletion part aborts on the Library, which is over the limit. An entry without an owner
    /// is read once and then dropped, so no limit applies to it.
    #[test]
    fn unused_entries_go_even_when_the_deletion_part_aborts() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let photo = h.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        for name in ["one.pgn", "two.pgn"] {
            fs::write(h.default_pgn_dir().join(name), vec![b'a'; 100]).expect("library file");
        }
        h.register_external_pgn("unused.pgn", &[b'b'; 200]);
        let folder = h.register_external_db_root("unused-folder");
        create_sqlite_db(&folder.join("games.db3"), None);
        h.restart(None);
        // The two Library files use up the limits on files and entries.
        let limits = SweepLimits {
            max_scan_files: 2,
            max_scan_entries: 2,
            max_total_pgn_bytes: 150,
            ..SweepLimits::default()
        };
        let abort = h
            .run_with(now, &limits, &CancellationToken::new())
            .expect_err("the Library is over the limit");
        assert_eq!(abort.location, SweepLocation::LibraryPgn);
        assert!(photo.exists());
        assert_eq!(h.registered_paths(), 0);
    }

    /// The Library is larger than the sweep reads, so any reading of it aborts.
    #[test]
    fn sources_are_read_only_while_an_old_photo_is_unnamed() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        fs::write(h.default_pgn_dir().join("big.pgn"), vec![b'a'; 256]).expect("big file");
        let limits = SweepLimits {
            max_total_pgn_bytes: 128,
            ..SweepLimits::default()
        };
        let sweep = || h.run_with(now, &limits, &CancellationToken::new());
        sweep().expect("no photo folder");
        h.photo_root();
        sweep().expect("no photo");
        h.write_photo(&make_id('a'), now);
        sweep().expect("no photo past the grace period");
        let photo = h.write_photo(&make_id('b'), old);
        let abort = sweep().expect_err("the photo may be named in the Library");
        assert_eq!(abort.category, ErrorCategory::ResourceLimit);
        assert!(photo.exists());
    }

    #[test]
    fn reading_stops_once_every_old_photo_is_named() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let photo = h.write_photo(&make_id('a'), old);
        fs::write(
            h.default_pgn_dir().join("games.pgn"),
            format!("[ScoresheetPhotos \"{}\"]\n\n*\n", make_id('a')),
        )
        .expect("library file");
        fs::write(h.default_db_dir().join("corrupt.db3"), b"not sqlite").expect("corrupt db");
        assert_eq!(h.sweep(now).expect("the database stays unread").kept, 1);
        assert!(photo.exists());
        h.write_photo(&make_id('b'), old);
        h.sweep(now)
            .expect_err("an unnamed photo needs every source");
    }

    /// A given up Databases folder that was deleted, with a folder and a file below it.
    #[test]
    fn a_deleted_given_up_folder_does_not_stop_the_sweep() {
        let h = SweepHarness::new();
        let _volume = h.on_a_lasting_volume();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let given_up = h.register_external_db_root("given-up");
        fs::create_dir(given_up.join("Own")).expect("subfolder");
        h.authority
            .with_mut(|auth| {
                let root = auth.get_or_create_database_root(&given_up, "given-up", None)?;
                auth.list_database_children_cancellable(&root, &CancellationToken::new())
            })
            .expect("authority lock")
            .expect("list folder");
        h.register_external_db("given-up/Own/games.db3", None);
        let subfolder = given_up.join("Own");
        assert_eq!(h.registered_paths(), 3);
        let active = h.external_path.join("new");
        fs::create_dir(&active).expect("new folder");
        h.restart(Some(&active));
        fs::remove_dir_all(&given_up).expect("delete the given up folder");

        // Something below it was on another volume, which may only be unmounted.
        let orphan = h.write_photo(&make_id('a'), old);
        let volume = h.record_on_volume(&subfolder, OTHER_VOLUME);
        h.sweep(now).expect_err("the subfolder may still exist");
        assert!(orphan.exists());

        h.record_on_volume(&subfolder, volume);
        let summary = h.sweep(now).expect("nothing is left to read");
        assert!(summary.missing_registered >= 1);
        assert_eq!(summary.deleted, 1);
        assert_eq!(h.registered_paths(), 1, "only the active folder is left");
    }

    /// Another volume can have such a number after a restart, so it proves nothing.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_missing_folder_on_a_volume_without_a_lasting_number_stops_the_sweep() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let orphan = h.with_a_deleted_given_up_folder(now);
        h.sweep(now).expect_err("its volume may not be connected");
        assert!(orphan.exists());
        assert_eq!(h.registered_paths(), 1);
    }

    /// A file in a known folder needs no entry of its own: the folder is read, and kept while it
    /// names a photo. So the Library is not read at every start for its listed files.
    #[test]
    fn a_file_in_a_registered_folder_goes_at_once_and_its_photo_stays() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let photo = h.write_photo(&make_id('a'), old);
        let library = h.register_external_pgn_workspace("library");
        let content = format!("[ScoresheetPhotos \"{}\"]\n\n*\n", make_id('a'));
        h.register_external_pgn("library/games.pgn", content.as_bytes());
        h.register_external_db("library/games.db3", None);
        let elsewhere = h.register_external_pgn("library/other-volume.pgn", b"1. e4 *\n");
        assert_eq!(h.registered_paths(), 4);
        let volume = h.record_on_volume(&elsewhere, OTHER_VOLUME);
        h.save_registry();
        h.restart_with_owned(None, &[&library]);
        assert_eq!(
            h.registered_paths(),
            3,
            "a Library folder is not read for databases, nor for a file on another volume"
        );
        h.record_on_volume(&elsewhere, volume);
        h.write_photo(&make_id('b'), old);
        h.sweep(now).expect("sweep completes");
        assert_eq!(h.registered_paths(), 1);
        assert!(photo.exists());
    }

    #[test]
    fn a_file_at_the_place_of_a_given_up_folder_does_not_make_it_gone() {
        let h = SweepHarness::new();
        let _volume = h.on_a_lasting_volume();
        let now = SystemTime::now();
        let orphan = h.with_a_deleted_given_up_folder(now);
        let place = h.external_path.join("given-up");
        fs::write(&place, b"").expect("a file at its place");
        h.sweep(now).expect_err("something is there");
        assert!(orphan.exists());
        assert_eq!(h.registered_paths(), 1);
        fs::remove_file(&place).expect("remove the file");
        h.sweep(now).expect("nothing is there");
        assert!(!orphan.exists());
    }

    /// After a restart another share can have the number of the recorded one, and its folder the
    /// same inode.
    #[cfg(target_os = "linux")]
    #[test]
    fn a_replacement_on_a_volume_without_a_lasting_number_is_not_read_instead() {
        let h = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        for in_folder in [true, false] {
            let photo = h.write_photo(&make_id('a'), old);
            let new = h.external_path.join("new");
            let place = if in_folder {
                fs::create_dir(&new).expect("new folder");
                h.register_external_db_root("db")
            } else {
                fs::write(&new, b"1. d4 *\n").expect("new file");
                h.register_external_pgn("games.pgn", b"1. e4 *\n")
            };
            h.restart(None);
            fs::rename(&place, h.external_path.join(format!("old-{in_folder}"))).expect("unmount");
            fs::rename(&new, &place).expect("mount the other share");
            h.sweep(now)
                .expect_err("the recorded share may hold references");
            assert!(photo.exists());
        }
        assert_eq!(h.registered_paths(), 2);
    }

    /// Another program that saves a file puts a new one in its place.
    #[test]
    fn an_unowned_entry_replaced_by_another_object_is_read_and_then_dropped() {
        let h = SweepHarness::new();
        let _volume = h.on_a_lasting_volume();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(30 * 60 * 60);
        let named = h.write_photo(&make_id('a'), old);
        let orphan = h.write_photo(&make_id('b'), old);
        let with_photo = h.register_external_pgn("with-photo.pgn", b"1. e4 *\n");
        let without = h.register_external_pgn("without.pgn", b"1. d4 *\n");
        let folder = h.register_external_db_root("given-up");
        h.restart(None);
        let content = format!("[ScoresheetPhotos \"{}\"]\n\n1. e4 *\n", make_id('a'));
        for (path, content) in [(&with_photo, content.as_str()), (&without, "1. d4 d5 *\n")] {
            let saved = h.external_path.join("saved");
            fs::write(&saved, content).expect("save");
            fs::rename(&saved, path).expect("replace");
        }
        let new_folder = h.external_path.join("new-folder");
        fs::create_dir(&new_folder).expect("new folder");
        fs::remove_dir(&folder).expect("delete the given up folder");
        fs::rename(&new_folder, &folder).expect("same name again");

        let summary = h.sweep(now).expect("the new objects are read");
        assert_eq!(summary.missing_registered, 0);
        assert!(named.exists(), "the saved file still names it");
        assert!(!orphan.exists());
        assert_eq!(h.registered_paths(), 1, "only the file with the photo");
        h.restart(None);
        h.sweep(now).expect("and at the next start again");
        assert!(named.exists());
    }

    /// The mount point of a disk that is not connected can hold an empty folder of the same name.
    #[test]
    fn a_folder_that_only_covers_for_a_missing_disk_is_not_read_instead() {
        let h = SweepHarness::new();
        let _volume = h.on_a_lasting_volume();
        let now = SystemTime::now();
        let photo = h.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let folder = h.register_external_db_root("disk");
        h.restart(None);
        h.record_on_volume(&folder, OTHER_VOLUME);
        h.sweep(now).expect_err("the disk may hold references");
        assert!(photo.exists());
        assert_eq!(h.registered_paths(), 1);
    }

    #[test]
    fn a_missing_databases_folder_in_use_stops_the_sweep() {
        let h = SweepHarness::new();
        let _volume = h.on_a_lasting_volume();
        let now = SystemTime::now();
        let orphan = h.write_photo(&make_id('a'), now - Duration::from_secs(30 * 60 * 60));
        let active = h.register_external_db_root("active");
        h.restart(Some(&active));
        fs::rename(&active, h.external_path.join("moved")).expect("move in the file manager");
        let abort = h
            .sweep(now)
            .expect_err("the player can still choose it again");
        assert_eq!(abort.location, SweepLocation::LibraryDatabase);
        assert!(orphan.exists());
    }

    #[test]
    fn unresolved_database_folder_switch_journal_aborts_sweep_with_zero_deletions() {
        let harness = SweepHarness::new();
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let orphan = harness.write_photo(&make_id('a'), old);

        // Plant an unresolved Database folder-switch journal next to the path-authority registry.
        let journal_path = harness
            .authority
            .with_mut(|auth| auth.journal_path(FolderSwitchKind::Database))
            .expect("journal path");
        fs::write(&journal_path, b"{invalid-json-unresolved-journal")
            .expect("write corrupt journal");

        let abort = harness
            .run_with(now, &SweepLimits::default(), &CancellationToken::new())
            .expect_err("unresolved database journal must abort sweep");
        assert_eq!(abort.location, SweepLocation::Authority);
        assert!(orphan.exists(), "zero deletions on unresolved journal");
    }

    #[test]
    fn cancellation_mid_deletion_loop_reports_partial_deletions_and_stops_remaining() {
        let now = SystemTime::now();
        let old = now - Duration::from_secs(25 * 60 * 60);
        let stale_temp_time = now - Duration::from_secs(120);
        let all_unnamed = Marks {
            unnamed: ('1'..='3').map(make_id).collect(),
            ..Marks::default()
        };

        // 1a. Photo-only fixture: cancellation after deleting 1 photo reports `deleted=1`
        //     instead of zero deletions and leaves the remaining photo untouched.
        {
            let harness = SweepHarness::new();
            let p1 = harness.write_photo(&make_id('1'), old);
            let p2 = harness.write_photo(&make_id('2'), old);

            let token = CancellationToken::new();
            let cancel_token = token.clone();
            let abort = sweep_photo_root_with_hook(
                &harness.app_data,
                &all_unnamed,
                now,
                &SweepLimits::default(),
                &token,
                move |summary| {
                    if summary.deleted >= 1 {
                        cancel_token.cancel();
                    }
                },
            )
            .expect_err("mid-loop cancellation after photo deletion must abort");

            assert_eq!(abort.location, SweepLocation::PhotoStore);
            assert_eq!(abort.category, ErrorCategory::Cancellation);
            let partial = abort
                .partial
                .expect("mid-loop cancellation after a photo deletion must carry partial counts");
            assert_eq!(partial.deleted, 1);
            assert_eq!(partial.temps_removed, 0);

            let remaining = [&p1, &p2].iter().filter(|path| path.exists()).count();
            assert_eq!(
                remaining, 1,
                "cancellation must stop before deleting the second photo"
            );

            let log_line = abort.log_message();
            assert!(
                !log_line.contains("zero deletions"),
                "partial cancellation log must not claim zero deletions: {log_line}"
            );
            assert!(
                log_line
                    .contains("partial: marked=0, deleted=1, kept=0, temps_removed=0, errors=0"),
                "partial cancellation log must state real photo count: {log_line}"
            );
        }

        // 1b. Stale-temp-only fixture: cancellation after removing 1 stale temp reports
        //     `temps_removed=1` instead of zero deletions and leaves the second temp untouched.
        {
            let harness = SweepHarness::new();
            let root = harness.photo_root();
            let t1 = root.join(format!(".atomic-{}", uuid::Uuid::new_v4().hyphenated()));
            let t2 = root.join(format!(".atomic-{}", uuid::Uuid::new_v4().hyphenated()));
            fs::write(&t1, b"stale-1").expect("write stale temp 1");
            fs::write(&t2, b"stale-2").expect("write stale temp 2");
            set_mtime(&t1, stale_temp_time);
            set_mtime(&t2, stale_temp_time);

            let token = CancellationToken::new();
            let cancel_token = token.clone();
            let abort = sweep_photo_root_with_hook(
                &harness.app_data,
                &all_unnamed,
                now,
                &SweepLimits::default(),
                &token,
                move |summary| {
                    if summary.temps_removed >= 1 {
                        cancel_token.cancel();
                    }
                },
            )
            .expect_err("mid-loop cancellation after stale temp removal must abort");

            assert_eq!(abort.location, SweepLocation::PhotoStore);
            assert_eq!(abort.category, ErrorCategory::Cancellation);
            let partial = abort
                .partial
                .expect("mid-loop cancellation after a temp removal must carry partial counts");
            assert_eq!(partial.deleted, 0);
            assert_eq!(partial.temps_removed, 1);

            let remaining = [&t1, &t2].iter().filter(|path| path.exists()).count();
            assert_eq!(
                remaining, 1,
                "cancellation must stop before removing the second stale temp"
            );

            let log_line = abort.log_message();
            assert!(
                !log_line.contains("zero deletions"),
                "partial cancellation log must not claim zero deletions: {log_line}"
            );
            assert!(
                log_line
                    .contains("partial: marked=0, deleted=0, kept=0, temps_removed=1, errors=0"),
                "partial cancellation log must state real temp count: {log_line}"
            );
        }

        // 2. Cancellation on the first iteration before any deletion still reports zero deletions.
        {
            let harness = SweepHarness::new();
            let p1 = harness.write_photo(&make_id('3'), old);
            let token = CancellationToken::new();
            let cancel_token = token.clone();
            let abort = sweep_photo_root_with_hook(
                &harness.app_data,
                &all_unnamed,
                now,
                &SweepLimits::default(),
                &token,
                move |_| {
                    cancel_token.cancel();
                },
            )
            .expect_err("cancellation before first deletion must abort");

            assert_eq!(abort.location, SweepLocation::PhotoStore);
            assert_eq!(abort.category, ErrorCategory::Cancellation);
            assert!(abort.partial.is_none());
            assert!(p1.exists());
            assert!(abort.log_message().contains("(zero deletions)"));
        }
    }
}
