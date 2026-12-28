//! Workspace scanning, revision-gated hashing, name normalisation and identity matching (S-3).

use crate::infra::path_authority::{FolderSwitchKind, Place};
use crate::{
    db::{
        is_retired_database,
        online_history::is_opponent_download_name,
        resolve_database,
        sync_export::{
            export_database_pgn_bounded, is_deferred_database_error, read_cheap_database_info,
            BoundedDatabaseExport, CheapDatabaseInfo,
        },
        DatabaseIdentity, DatabaseRepository,
    },
    error::{Error, RootFailure},
    file_workspace::{WorkspaceEntry, WorkspaceEntryKind, WorkspaceFileType},
    infra::path_authority::{
        DatabaseHandle, FileWorkspaceHandle, PathAvailability, PathOperation, SharedPathAuthority,
    },
    library_sync::{
        planner::{base_from, upload_arrived},
        state::{
            new_studio_file_id, RememberedDeselection, StoredLocator, SyncBase, SyncEntry,
            SyncSource, SyncState, MAX_STATE_ENTRIES, NEW_FILE_PGN,
        },
        wire::{
            is_valid_studio_file_id, LibraryFileKind, LibrarySource, StudioLibraryFile,
            LIBRARY_MAX_BYTES, LIBRARY_MAX_GAMES,
        },
        LibrarySyncHandle, ABSENCE_DELETE_THRESHOLD,
    },
};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    ffi::OsString,
    hash::Hash,
    io::Read,
    sync::Mutex,
};
use tokio_util::sync::CancellationToken;

const HASH_CHUNK_BYTES: usize = 64 * 1024;
const MAX_LIBRARY_NAME_CHARS: usize = 120;

fn trim_and_cut(value: &str) -> String {
    let trimmed = value.trim();
    let cut: String = trimmed.chars().take(MAX_LIBRARY_NAME_CHARS).collect();
    cut.trim().to_owned()
}

/// Normalises a Studio PGN file leaf name exactly as the server stores it: strips one trailing
/// `.pgn` in any ASCII case, trims, cuts to 120 Unicode scalar values and trims again. An empty
/// result falls back to the full leaf name normalised the same way.
pub(crate) fn normalize_library_name(file_name: &str) -> String {
    let bytes = file_name.as_bytes();
    let stripped = if bytes.len() >= 4 && bytes[bytes.len() - 4..].eq_ignore_ascii_case(b".pgn") {
        &file_name[..file_name.len() - 4]
    } else {
        file_name
    };
    let normalized = trim_and_cut(stripped);
    if normalized.is_empty() {
        trim_and_cut(file_name)
    } else {
        normalized
    }
}

pub(crate) fn kind_for_file_type(file_type: Option<&WorkspaceFileType>) -> LibraryFileKind {
    match file_type {
        Some(WorkspaceFileType::Repertoire) => LibraryFileKind::Repertoire,
        _ => LibraryFileKind::Games,
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct CandidateFingerprint {
    pub source: SyncSource,
    pub locator: Vec<OsString>,
    pub name: String,
    pub kind: LibraryFileKind,
    pub revision: Option<String>,
    pub oversized: bool,
    pub unreadable: bool,
    pub too_many_games: bool,
    pub empty: bool,
    pub invalid_pgn: bool,
    pub deferred: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ScannedCandidate {
    pub source: SyncSource,
    pub handle: LibrarySyncHandle,
    pub locator: Vec<OsString>,
    pub name: String,
    pub normalized_name: String,
    pub folder_label: String,
    pub kind: LibraryFileKind,
    pub revision: Option<String>,
    pub content_sha256: Option<String>,
    pub oversized: bool,
    pub unreadable: bool,
    pub too_many_games: bool,
    pub empty: bool,
    pub invalid_pgn: bool,
    pub deferred: bool,
    /// A PGN file without any game yet, as "Create file" writes it. Known once it was hashed.
    pub without_games: bool,
    /// See [`SyncEntry::storage_key`].
    pub storage_key: Option<String>,
}

impl ScannedCandidate {
    pub(crate) fn fingerprint(&self) -> CandidateFingerprint {
        CandidateFingerprint {
            source: self.source,
            locator: self.locator.clone(),
            name: self.name.clone(),
            kind: self.kind,
            revision: self.revision.clone(),
            oversized: self.oversized,
            unreadable: self.unreadable,
            too_many_games: self.too_many_games,
            empty: self.empty,
            invalid_pgn: self.invalid_pgn,
            deferred: self.deferred,
        }
    }

    /// Databases that fail the cheap size/game-count/empty gate default to unselected so huge
    /// reference databases (e.g. Mega Database) do not raise Attention on every launch.
    pub(crate) fn fails_cheap_gate(&self) -> bool {
        self.source == SyncSource::Database && (self.too_many_games || self.oversized || self.empty)
    }

    /// Whether a candidate without an entry gets none yet: the database is in use, or cannot be
    /// read, as while a new one is being filled. Its gate status, and with it the default tick, is
    /// known only once it was read.
    pub(crate) fn awaits_first_read(&self) -> bool {
        self.deferred || (self.source == SyncSource::Database && self.unreadable)
    }

    pub(crate) fn default_selected(&self) -> bool {
        !self.fails_cheap_gate()
    }
}

/// Revision-bound cached scan outcome. Only deterministic outcomes tied to a revision are cached;
/// transient (`Deferred`) and error (`Unreadable`) outcomes are never cached.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CachedScanOutcome {
    Hash(String),
    /// The hash of a PGN file without any game ([`ScannedCandidate::without_games`]).
    HashWithoutGames(String),
    Empty,
    TooManyGames,
    TooLarge,
    InvalidPgn,
}

pub(crate) type ScanHashCache = HashMap<(SyncSource, Vec<OsString>), (String, CachedScanOutcome)>;

/// How far a scan could read the Databases folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum DatabaseReach {
    Complete,
    /// Something passing is in the way (a folder move, a database in use): the run is retried.
    Busy,
    /// The folder, or a part of it, cannot be read (an unplugged drive, a missing permission).
    /// Retrying soon does not help, so the run ends and the ordinary scans go on.
    Unavailable,
    /// Left out of the run until the user answers for databases that are not in the new folder.
    Held,
}

/// The Databases folder a scan read and how far it got.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct DatabaseScan {
    /// Registry id of the active Databases folder, also when it could not be read. `None` without
    /// one, while a folder move is running, and once the run leaves the databases out.
    pub root: Option<String>,
    pub reach: DatabaseReach,
    /// Why the folder could not be read, for the log.
    pub failure: Option<String>,
}

impl DatabaseScan {
    pub(crate) fn complete(&self) -> bool {
        self.reach == DatabaseReach::Complete
    }
}

/// An interrupted folder move is repaired by Studio itself; every other failure means the folder
/// cannot be read now.
fn reach_after_failure(error: &Error) -> DatabaseReach {
    if error.root_failure() == Some(RootFailure::InterruptedMove) {
        DatabaseReach::Busy
    } else {
        DatabaseReach::Unavailable
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ScanResult {
    pub candidates: Vec<ScannedCandidate>,
    pub files_complete: bool,
    pub databases: DatabaseScan,
    pub updated_hash_cache: ScanHashCache,
}

impl ScanResult {
    pub(crate) fn complete(&self) -> bool {
        self.files_complete && self.databases.complete()
    }

    pub(crate) fn fingerprints(&self) -> Vec<CandidateFingerprint> {
        self.candidates
            .iter()
            .map(ScannedCandidate::fingerprint)
            .collect()
    }
}

/// Controls whether `scan_workspace_blocking` hashes PGN files and exports eligible databases to PGN
/// for hashing.
pub(crate) enum ScanReadPolicy<'a> {
    /// Off-mode snapshot / turn-on preview: cheap Info only, never export databases. Nothing is
    /// compared then, so PGN files are not hashed either.
    CheapInfoOnly,
    /// On-mode scan: export an eligible database only when it is selected or will default-select.
    SelectedOrDefault {
        entries: &'a BTreeMap<String, SyncEntry>,
        pending_deselected_handles: &'a HashSet<LibrarySyncHandle>,
        pending_deselected_locators: &'a HashSet<Vec<OsString>>,
    },
}

impl ScanReadPolicy<'_> {
    fn hashes_files(&self) -> bool {
        !matches!(self, Self::CheapInfoOnly)
    }

    fn knows_databases(&self) -> bool {
        match self {
            Self::CheapInfoOnly => false,
            Self::SelectedOrDefault { entries, .. } => entries
                .values()
                .any(|entry| entry.source == SyncSource::Database),
        }
    }

    fn should_export(&self, handle: &LibrarySyncHandle, locator: &[OsString]) -> bool {
        match self {
            Self::CheapInfoOnly => false,
            Self::SelectedOrDefault {
                entries,
                pending_deselected_handles,
                pending_deselected_locators,
            } => {
                if let Some((_, entry)) = entries.iter().find(|(_, entry)| {
                    entry.source == SyncSource::Database && entry.handle.as_ref() == Some(handle)
                }) {
                    return entry.selected;
                }
                if let Some((_, entry)) = entries.iter().find(|(_, entry)| {
                    entry.source == SyncSource::Database && entry.locator.as_slice() == locator
                }) {
                    return entry.selected;
                }
                !pending_deselected_handles.contains(handle)
                    && !pending_deselected_locators.contains(locator)
            }
        }
    }
}

/// Result of reading/exporting a candidate's PGN bytes for upload.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CandidateReadOutcome {
    Bytes { bytes: Vec<u8>, sha256: String },
    Empty,
    TooManyGames,
    TooLarge,
    InvalidPgn,
    Deferred,
    Unreadable,
}

/// The data revision a database revision string (`database_revision_string`) ends with.
pub(crate) fn database_data_revision(revision: &str) -> Option<u64> {
    revision
        .strip_prefix("db:")?
        .rsplit(':')
        .next()?
        .parse()
        .ok()
}

fn database_revision_string(identity: &DatabaseIdentity) -> String {
    let modified = match identity.modified.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => format!("{}:{}", d.as_secs(), d.subsec_nanos()),
        Err(e) => {
            let d = e.duration();
            format!("-{}:{}", d.as_secs(), d.subsec_nanos())
        }
    };
    format!(
        "db:{}:{}:{}:{}:{}",
        identity.object.0, identity.object.1, identity.length, modified, identity.data_revision
    )
}

fn adopt_post_export_cache_revision(
    pre: &DatabaseIdentity,
    post: &DatabaseIdentity,
) -> Option<String> {
    (post.object == pre.object && post.data_revision == pre.data_revision)
        .then(|| database_revision_string(post))
}

struct WalkedFile {
    handle: FileWorkspaceHandle,
    locator: Vec<OsString>,
    name: String,
    folder_label: String,
    kind: LibraryFileKind,
    read_error: bool,
}

struct WalkContext<'a> {
    authority: &'a SharedPathAuthority,
    workspace: &'a FileWorkspaceHandle,
    excluded_handles: &'a HashSet<FileWorkspaceHandle>,
    excluded_locators: &'a HashSet<Vec<OsString>>,
    folder_parts: Vec<String>,
    out: Vec<WalkedFile>,
    incomplete: bool,
}

fn collect_walked_files(entries: &[WorkspaceEntry], ctx: &mut WalkContext<'_>) {
    for entry in entries {
        match entry.kind {
            WorkspaceEntryKind::Directory => {
                if entry.read_error.is_some() {
                    ctx.incomplete = true;
                }
                ctx.folder_parts.push(entry.name.clone());
                collect_walked_files(&entry.children, ctx);
                ctx.folder_parts.pop();
            }
            WorkspaceEntryKind::File => {
                if ctx.excluded_handles.contains(&entry.handle) {
                    continue;
                }
                let locator = match crate::db::linked_collections::relative_locator(
                    ctx.authority,
                    ctx.workspace,
                    &entry.handle,
                ) {
                    Ok(locator) => locator,
                    Err(error) => {
                        // A candidate whose locator cannot be resolved makes the scan incomplete so
                        // absence deletion and pruning never run on a partial observation.
                        log::warn!("library sync could not resolve relative locator: {error}");
                        ctx.incomplete = true;
                        continue;
                    }
                };
                if ctx.excluded_locators.contains(&locator) {
                    continue;
                }
                let kind = kind_for_file_type(entry.metadata.as_ref().map(|m| &m.file_type));
                ctx.out.push(WalkedFile {
                    handle: entry.handle.clone(),
                    locator,
                    name: entry.name.clone(),
                    folder_label: ctx.folder_parts.join("/"),
                    kind,
                    read_error: entry.read_error.is_some(),
                });
            }
        }
    }
}

const UTF8_BOM: &[u8] = b"\xEF\xBB\xBF";
/// One byte more than a file without games can have besides white space.
const MAX_VISIBLE_BYTES: usize = UTF8_BOM.len() + NEW_FILE_PGN.len() + 1;

/// The hash of a PGN file and whether it holds anything but white space and what "Create file"
/// writes, or `None` when it is over the size limit.
fn hash_file_bounded(
    file: &mut impl Read,
    token: &CancellationToken,
) -> Result<Option<CachedScanOutcome>, Error> {
    let mut hasher = Sha256::new();
    let mut visible: Vec<u8> = Vec::new();
    let mut total: u64 = 0;
    let mut buf = [0u8; HASH_CHUNK_BYTES];
    loop {
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        total = total.saturating_add(n as u64);
        if total > LIBRARY_MAX_BYTES {
            return Ok(None);
        }
        hasher.update(&buf[..n]);
        let room = MAX_VISIBLE_BYTES - visible.len();
        visible.extend(
            buf[..n]
                .iter()
                .filter(|byte| !byte.is_ascii_whitespace())
                .take(room),
        );
    }
    let sha256 = format!("{:x}", hasher.finalize());
    let text = visible.strip_prefix(UTF8_BOM).unwrap_or(&visible);
    Ok(Some(if text.is_empty() || text == NEW_FILE_PGN {
        CachedScanOutcome::HashWithoutGames(sha256)
    } else {
        CachedScanOutcome::Hash(sha256)
    }))
}

/// Walks the Library folder under `workspace_mutation`, excludes account-linked collection
/// histories, hashes files outside the lock only while sync is on and when their revision changed, and lists standalone
/// game databases from the active Databases root except those holding downloaded online games.
///
/// A PGN walk error still fails the whole scan (yielding `FolderUnavailable`). A database-root
/// listing error or failed migration wait omits database candidates and says why in `databases`
/// without failing the PGN side.
#[allow(clippy::too_many_arguments)]
pub(crate) fn scan_workspace_blocking(
    authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    workspace: &FileWorkspaceHandle,
    database_repository: &DatabaseRepository,
    db_migration_ready: bool,
    read_policy: ScanReadPolicy<'_>,
    hash_cache: &ScanHashCache,
    token: &CancellationToken,
) -> Result<ScanResult, Error> {
    let (listing, _missing) = crate::file_workspace::lock_and_collect_tree_entries(
        authority,
        workspace_mutation,
        workspace,
        token,
    )?;

    let (excluded_handles, excluded_locators) = match authority.collections()? {
        Some(collections) => collections.account_linked_files(authority, workspace, token)?,
        None => (HashSet::new(), HashSet::new()),
    };

    let mut ctx = WalkContext {
        authority,
        workspace,
        excluded_handles: &excluded_handles,
        excluded_locators: &excluded_locators,
        folder_parts: Vec::new(),
        out: Vec::new(),
        incomplete: false,
    };
    collect_walked_files(&listing.entries, &mut ctx);

    let files_complete = listing.unread.is_empty() && !ctx.incomplete;
    let mut candidates = Vec::with_capacity(ctx.out.len());
    let mut updated_hash_cache = HashMap::with_capacity(ctx.out.len());

    for item in ctx.out {
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
        // Normalise from the raw leaf (last locator component) because `WorkspaceEntry.name` has
        // already been stripped of `.pgn` by `collect_tree_entries` (S-4).
        let raw_leaf = item
            .locator
            .last()
            .map(|leaf| leaf.to_string_lossy())
            .unwrap_or(Cow::Borrowed(&item.name));
        let normalized_name = normalize_library_name(&raw_leaf);
        let cache_key = (SyncSource::File, item.locator.clone());

        let (revision, hashed, oversized, unreadable) = if item.read_error {
            (None, None, false, true)
        } else {
            let snapshot = authority
                .with_paths(&[Place::Stored(item.handle.path_ref())], |auth| {
                    auth.ensure_pgn_not_trashed(&item.handle)?;
                    auth.resolve(item.handle.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                })
                .and_then(|snapshot| snapshot);
            match snapshot {
                Err(_) => (None, None, false, true),
                Ok(mut snapshot) => {
                    let revision = crate::pgn::revision_string(&snapshot);
                    if snapshot.revision.size > LIBRARY_MAX_BYTES {
                        (Some(revision), None, true, false)
                    } else if let Some((_, cached)) = hash_cache
                        .get(&cache_key)
                        .filter(|(cached_rev, _)| cached_rev == &revision)
                    {
                        updated_hash_cache.insert(cache_key, (revision.clone(), cached.clone()));
                        (Some(revision), Some(cached.clone()), false, false)
                    } else if !read_policy.hashes_files() {
                        (Some(revision), None, false, false)
                    } else {
                        match hash_file_bounded(&mut snapshot.file, token) {
                            Ok(Some(hashed)) => {
                                updated_hash_cache
                                    .insert(cache_key, (revision.clone(), hashed.clone()));
                                (Some(revision), Some(hashed), false, false)
                            }
                            Ok(None) => (Some(revision), None, true, false),
                            Err(Error::Cancellation) => return Err(Error::Cancellation),
                            Err(_) => (Some(revision), None, false, true),
                        }
                    }
                }
            }
        };

        let (content_sha256, without_games) = match hashed {
            Some(CachedScanOutcome::Hash(sha256)) => (Some(sha256), false),
            Some(CachedScanOutcome::HashWithoutGames(sha256)) => (Some(sha256), true),
            _ => (None, false),
        };
        candidates.push(ScannedCandidate {
            source: SyncSource::File,
            handle: LibrarySyncHandle::File(item.handle),
            locator: item.locator,
            name: item.name,
            normalized_name,
            folder_label: item.folder_label,
            kind: item.kind,
            revision,
            content_sha256,
            oversized,
            unreadable,
            too_many_games: false,
            empty: false,
            invalid_pgn: false,
            deferred: false,
            without_games,
            storage_key: None,
        });
    }

    let databases = scan_databases_into(
        authority,
        database_repository,
        db_migration_ready,
        &read_policy,
        hash_cache,
        &mut updated_hash_cache,
        &mut candidates,
        token,
    )?;

    Ok(ScanResult {
        candidates,
        files_complete,
        databases,
        updated_hash_cache,
    })
}

/// The folder names from the Databases root down to `parent`. A database's locator is this chain
/// followed by its leaf, so a database directly in the root keeps the one-component locator it had
/// before folders existed.
fn database_folder_chain<'a>(
    folders: &std::collections::HashMap<
        &'a str,
        &'a crate::infra::path_authority::DatabaseFolderDescriptor,
    >,
    mut parent: Option<&'a crate::infra::path_authority::DatabaseFolderHandle>,
) -> Vec<OsString> {
    let mut chain = Vec::new();
    while let Some(folder) = parent.and_then(|handle| folders.get(handle.id.id.as_str()).copied()) {
        chain.push(OsString::from(&folder.name));
        parent = folder.parent.as_ref();
        if chain.len() > crate::infra::path_authority::MAX_DATABASE_TREE_DEPTH {
            break;
        }
    }
    chain.reverse();
    chain
}

#[allow(clippy::too_many_arguments)]
fn scan_databases_into(
    authority: &SharedPathAuthority,
    database_repository: &DatabaseRepository,
    db_migration_ready: bool,
    read_policy: &ScanReadPolicy<'_>,
    hash_cache: &ScanHashCache,
    updated_hash_cache: &mut ScanHashCache,
    candidates: &mut Vec<ScannedCandidate>,
    token: &CancellationToken,
) -> Result<DatabaseScan, Error> {
    if !db_migration_ready {
        return Ok(DatabaseScan {
            root: None,
            reach: DatabaseReach::Busy,
            failure: None,
        });
    }
    if token.is_cancelled() {
        return Err(Error::Cancellation);
    }

    let unread_scan = |root: Option<String>, error: &Error| DatabaseScan {
        root,
        reach: reach_after_failure(error),
        failure: Some(error.diagnostic()),
    };
    let active_root = match authority
        .with_paths(&[Place::ActiveRoot(FolderSwitchKind::Database)], |auth| {
            auth.active_database_root()
        }) {
        Ok(Ok(Some(root))) => root,
        // Without a Databases folder nothing says that known databases were removed.
        Ok(Ok(None)) => {
            let (reach, failure) = if read_policy.knows_databases() {
                (
                    DatabaseReach::Unavailable,
                    Some("no Databases folder is set".into()),
                )
            } else {
                (DatabaseReach::Complete, None)
            };
            return Ok(DatabaseScan {
                root: None,
                reach,
                failure,
            });
        }
        Ok(Err(error)) | Err(error) => {
            // Named also when the folder cannot be reached, so that its databases are not taken for
            // those of the folder the user chooses instead.
            let chosen_root = authority
                .with_mut(|auth| auth.active_root_id_for_kind(FolderSwitchKind::Database))
                .ok()
                .flatten()
                .map(|root| root.id);
            return Ok(unread_scan(chosen_root, &error));
        }
    };
    let root = Some(active_root.path_ref().id.clone());

    let db_listing = match crate::workspace_commands::list_workspace_databases_blocking(
        authority,
        active_root,
        token,
    ) {
        Ok(listing) => listing,
        Err(Error::Cancellation) => return Err(Error::Cancellation),
        Err(error) => {
            return Ok(unread_scan(root, &error));
        }
    };

    let crate::infra::path_authority::DatabaseListing {
        entries: database_entries,
        folders: database_folders,
        unread: database_unread,
    } = db_listing;
    let (mut reach, failure) = if database_unread.is_empty() {
        (DatabaseReach::Complete, None)
    } else {
        (
            DatabaseReach::Unavailable,
            Some(format!(
                "{} entries cannot be read, the first is {:?}",
                database_unread.len(),
                database_unread[0]
            )),
        )
    };
    let folders: std::collections::HashMap<
        &str,
        &crate::infra::path_authority::DatabaseFolderDescriptor,
    > = database_folders
        .iter()
        .map(|folder| (folder.handle.id.id.as_str(), folder))
        .collect();

    for descriptor in database_entries {
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let target =
            match resolve_database(authority, &descriptor.handle, PathOperation::DatabaseRead) {
                Ok(target) => target,
                Err(Error::Cancellation) => return Err(Error::Cancellation),
                // The old copy of a linked database is refused for good: its PGN file syncs instead.
                Err(error) => {
                    match is_retired_database(authority, &descriptor.handle) {
                        Ok(true) => continue,
                        Ok(false) => {}
                        Err(check) => log::warn!(
                            "library sync could not check whether {} was linked: {}",
                            descriptor.filename,
                            check.diagnostic()
                        ),
                    }
                    log::warn!(
                        "library sync could not resolve database {}: {}",
                        descriptor.filename,
                        error.diagnostic()
                    );
                    if reach == DatabaseReach::Complete {
                        reach = DatabaseReach::Busy;
                    }
                    continue;
                }
            };

        // Downloaded online games stay on this computer. This name finds an opponent's download from
        // before the mark `CheapDatabaseInfo::OnlineHistory` reports.
        if is_opponent_download_name(target.leaf()) {
            continue;
        }

        let mut locator = database_folder_chain(&folders, descriptor.parent.as_ref());
        locator.push(target.leaf().to_os_string());
        let handle = LibrarySyncHandle::Database(descriptor.handle.clone());
        let storage_key = authority
            .with_mut(|auth| auth.practice_storage_key(descriptor.handle.path_ref()))
            .map_err(Error::from)
            .and_then(|key| key)
            .inspect_err(|error| {
                log::warn!(
                    "library sync could not read the storage key of {}: {}",
                    descriptor.filename,
                    error.diagnostic()
                );
            })
            .ok();

        if descriptor.availability != PathAvailability::Available {
            let display_name = descriptor.filename;
            let normalized_name = normalize_library_name(&display_name);
            candidates.push(ScannedCandidate {
                source: SyncSource::Database,
                handle,
                locator,
                name: display_name,
                normalized_name,
                folder_label: String::new(),
                kind: LibraryFileKind::Games,
                revision: None,
                content_sha256: None,
                oversized: false,
                unreadable: true,
                too_many_games: false,
                empty: false,
                invalid_pgn: false,
                deferred: false,
                without_games: false,
                storage_key,
            });
            continue;
        }

        let cheap_info =
            read_cheap_database_info(database_repository, &target, LIBRARY_MAX_GAMES, token)?;

        let mut display_name = descriptor.filename;
        let mut revision: Option<String> = None;
        let mut content_sha256: Option<String> = None;
        let mut oversized = false;
        let mut unreadable = false;
        let mut too_many_games = false;
        let mut empty = false;
        let mut invalid_pgn = false;
        let mut deferred = false;

        match cheap_info {
            CheapDatabaseInfo::Eligible {
                identity, title, ..
            } => {
                if let Some(title) = title {
                    display_name = title;
                }
                let rev = database_revision_string(&identity);
                revision = Some(rev.clone());
                let cache_key = (SyncSource::Database, locator.clone());
                if let Some((_, outcome)) = hash_cache
                    .get(&cache_key)
                    .filter(|(cached_rev, _)| cached_rev == &rev)
                {
                    updated_hash_cache.insert(cache_key, (rev, outcome.clone()));
                    match outcome {
                        // Only a PGN file is cached as without games.
                        CachedScanOutcome::Hash(sha) | CachedScanOutcome::HashWithoutGames(sha) => {
                            if read_policy.should_export(&handle, &locator) {
                                content_sha256 = Some(sha.clone());
                            }
                        }
                        CachedScanOutcome::Empty => empty = true,
                        CachedScanOutcome::TooManyGames => too_many_games = true,
                        CachedScanOutcome::TooLarge => oversized = true,
                        CachedScanOutcome::InvalidPgn => invalid_pgn = true,
                    }
                } else if read_policy.should_export(&handle, &locator) {
                    let export_outcome = export_resolved_database_bounded(
                        authority,
                        database_repository,
                        &descriptor.handle,
                        token,
                    )?;
                    let cacheable = match export_outcome {
                        BoundedDatabaseExport::Exported { sha256, .. } => {
                            content_sha256 = Some(sha256.clone());
                            Some(CachedScanOutcome::Hash(sha256))
                        }
                        BoundedDatabaseExport::Empty => {
                            empty = true;
                            Some(CachedScanOutcome::Empty)
                        }
                        BoundedDatabaseExport::TooManyGames => {
                            too_many_games = true;
                            Some(CachedScanOutcome::TooManyGames)
                        }
                        BoundedDatabaseExport::TooLarge => {
                            oversized = true;
                            Some(CachedScanOutcome::TooLarge)
                        }
                        BoundedDatabaseExport::InvalidPgn => {
                            invalid_pgn = true;
                            Some(CachedScanOutcome::InvalidPgn)
                        }
                        BoundedDatabaseExport::Deferred => {
                            deferred = true;
                            None
                        }
                        BoundedDatabaseExport::Unreadable => {
                            unreadable = true;
                            None
                        }
                    };
                    if let Some(outcome) = cacheable {
                        // Opening a pooled connection for export can transition a DELETE-mode DB
                        // to WAL, updating main-file mtime. Re-probe so the cache key and
                        // candidate revision match the settled post-export file state, while
                        // refusing to adopt a concurrent writer's data_revision or replaced file.
                        let effective_rev =
                            match database_repository.identity_from_probe(&target, token, true) {
                                Ok(post_identity) => {
                                    adopt_post_export_cache_revision(&identity, &post_identity)
                                }
                                Err(error) if matches!(error.unlabelled(), Error::Cancellation) => {
                                    return Err(Error::Cancellation);
                                }
                                Err(_) => Some(rev),
                            };
                        if let Some(effective_rev) = effective_rev {
                            revision = Some(effective_rev.clone());
                            updated_hash_cache.insert(cache_key, (effective_rev, outcome));
                        }
                    }
                }
            }
            CheapDatabaseInfo::Empty { identity, title } => {
                if let Some(title) = title {
                    display_name = title;
                }
                revision = Some(database_revision_string(&identity));
                empty = true;
            }
            CheapDatabaseInfo::TooManyGames {
                identity, title, ..
            } => {
                if let Some(title) = title {
                    display_name = title;
                }
                revision = Some(database_revision_string(&identity));
                too_many_games = true;
            }
            CheapDatabaseInfo::OnlineHistory => continue,
            CheapDatabaseInfo::Deferred => {
                deferred = true;
            }
            CheapDatabaseInfo::Unreadable => {
                unreadable = true;
            }
        }

        let normalized_name = normalize_library_name(&display_name);
        candidates.push(ScannedCandidate {
            source: SyncSource::Database,
            handle,
            locator,
            name: display_name,
            normalized_name,
            folder_label: String::new(),
            kind: LibraryFileKind::Games,
            revision,
            content_sha256,
            oversized,
            unreadable,
            too_many_games,
            empty,
            invalid_pgn,
            deferred,
            without_games: false,
            storage_key,
        });
    }

    Ok(DatabaseScan {
        root,
        reach,
        failure,
    })
}

fn export_resolved_database_bounded(
    authority: &SharedPathAuthority,
    database_repository: &DatabaseRepository,
    db_handle: &DatabaseHandle,
    token: &CancellationToken,
) -> Result<BoundedDatabaseExport, Error> {
    let target = match resolve_database(authority, db_handle, PathOperation::DatabaseExport) {
        Ok(target) => target,
        Err(Error::Cancellation) => return Err(Error::Cancellation),
        Err(error) if is_deferred_database_error(&error) => {
            return Ok(BoundedDatabaseExport::Deferred);
        }
        Err(error) => {
            log::warn!(
                "library sync could not resolve database {} for export: {error}",
                db_handle.path_ref().id
            );
            return Ok(BoundedDatabaseExport::Unreadable);
        }
    };
    export_database_pgn_bounded(
        database_repository,
        &target,
        LIBRARY_MAX_GAMES,
        LIBRARY_MAX_BYTES,
        token,
    )
}

/// Reads or exports the exact PGN bytes of one candidate for upload, bounded to `LIBRARY_MAX_BYTES`
/// (and `LIBRARY_MAX_GAMES` for databases).
pub(crate) fn read_candidate_bytes_blocking(
    authority: &SharedPathAuthority,
    database_repository: &DatabaseRepository,
    handle: &LibrarySyncHandle,
    token: &CancellationToken,
) -> Result<CandidateReadOutcome, Error> {
    match handle {
        LibrarySyncHandle::File(file_handle) => {
            let mut snapshot =
                authority.with_paths(&[Place::Stored(file_handle.path_ref())], |auth| {
                    auth.ensure_pgn_not_trashed(file_handle)?;
                    auth.resolve(file_handle.path_ref(), PathOperation::ReadPgn, &[])?
                        .pgn_snapshot()
                })??;
            if snapshot.revision.size > LIBRARY_MAX_BYTES {
                return Ok(CandidateReadOutcome::TooLarge);
            }
            let mut bytes =
                Vec::with_capacity(snapshot.revision.size.min(LIBRARY_MAX_BYTES) as usize);
            let mut buf = [0u8; HASH_CHUNK_BYTES];
            loop {
                if token.is_cancelled() {
                    return Err(Error::Cancellation);
                }
                let n = snapshot.file.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                if bytes.len().saturating_add(n) as u64 > LIBRARY_MAX_BYTES {
                    return Ok(CandidateReadOutcome::TooLarge);
                }
                bytes.extend_from_slice(&buf[..n]);
            }
            let sha256 = format!("{:x}", Sha256::digest(&bytes));
            Ok(CandidateReadOutcome::Bytes { bytes, sha256 })
        }
        LibrarySyncHandle::Database(db_handle) => {
            match export_resolved_database_bounded(
                authority,
                database_repository,
                db_handle,
                token,
            )? {
                BoundedDatabaseExport::Exported { bytes, sha256 } => {
                    Ok(CandidateReadOutcome::Bytes { bytes, sha256 })
                }
                BoundedDatabaseExport::Empty => Ok(CandidateReadOutcome::Empty),
                BoundedDatabaseExport::TooManyGames => Ok(CandidateReadOutcome::TooManyGames),
                BoundedDatabaseExport::TooLarge => Ok(CandidateReadOutcome::TooLarge),
                BoundedDatabaseExport::InvalidPgn => Ok(CandidateReadOutcome::InvalidPgn),
                BoundedDatabaseExport::Deferred => Ok(CandidateReadOutcome::Deferred),
                BoundedDatabaseExport::Unreadable => Ok(CandidateReadOutcome::Unreadable),
            }
        }
    }
}

impl SyncEntry {
    /// The entry of an item sync does not know yet.
    fn found(candidate: &ScannedCandidate, selected: bool) -> Self {
        Self {
            source: candidate.source,
            locator: candidate.locator.clone(),
            handle: Some(candidate.handle.clone()),
            selected,
            last_content_sha256: candidate.content_sha256.clone(),
            missed_scans: 0,
            last_rejection: None,
            base: None,
            removed_by_deselect: false,
            storage_key: candidate.storage_key.clone(),
            name_linked: false,
            sent: None,
        }
    }

    /// Takes over where and how the scan found this item.
    fn see(&mut self, candidate: &ScannedCandidate) {
        self.handle = Some(candidate.handle.clone());
        self.locator = candidate.locator.clone();
        self.missed_scans = 0;
        if let Some(sha) = candidate.content_sha256.as_ref() {
            self.last_content_sha256 = Some(sha.clone());
        }
        if candidate.storage_key.is_some() {
            self.storage_key = candidate.storage_key.clone();
        }
    }
}

fn same_content(candidate: &ScannedCandidate, entry: &SyncEntry) -> bool {
    entry.last_content_sha256.is_some() && entry.last_content_sha256 == candidate.content_sha256
}

type SameItem<'r, T> = &'r dyn Fn(&ScannedCandidate, &T) -> bool;

/// Gives each open candidate the first known item of its source that `rules` call the same and no
/// other candidate has. Every rule goes over all candidates before the next, weaker one. Returns
/// the item per candidate and all items given away.
fn claim_in_passes<'k, K: Copy + Eq + Hash, T: 'k, I: Iterator<Item = (K, SyncSource, &'k T)>>(
    candidates: &[ScannedCandidate],
    is_open: impl Fn(usize) -> bool,
    known: impl Fn() -> I,
    rules: &[SameItem<'_, T>],
) -> (Vec<Option<K>>, HashSet<K>) {
    let mut found = vec![None; candidates.len()];
    let mut claimed = HashSet::new();
    for is_same in rules {
        for (idx, candidate) in candidates.iter().enumerate() {
            if found[idx].is_some() || !is_open(idx) {
                continue;
            }
            found[idx] = known()
                .find(|(key, source, item)| {
                    !claimed.contains(key)
                        && *source == candidate.source
                        && is_same(candidate, item)
                })
                .map(|(key, _, _)| key);
            claimed.extend(found[idx]);
        }
    }
    (found, claimed)
}

/// Pure read-only identity passes 1 to 3 (handle or storage key, locator, content hash) over
/// existing state entries of the same `source`. Returns per-candidate matched entry ids and the
/// set of claimed entry ids.
///
/// With `other_databases_folder` the scan read another Databases folder than the one the entries
/// come from. There an equal relative path or storage key does not make a database the same one
/// without equal content, so that an unrelated database never replaces the website copy. A
/// deselected one is the exception: its content is never read, and a database that may be it must
/// not be uploaded unasked.
fn match_existing_entries(
    candidates: &[ScannedCandidate],
    entries: &BTreeMap<String, SyncEntry>,
    other_databases_folder: bool,
) -> (Vec<Option<String>>, HashSet<String>) {
    let may_be_the_same = |candidate: &ScannedCandidate, entry: &SyncEntry| {
        entry.source == SyncSource::File
            || !other_databases_folder
            || !entry.selected
            || same_content(candidate, entry)
    };
    let (matched_ids, claimed_entries) = claim_in_passes(
        candidates,
        |_| true,
        || entries.iter().map(|(id, entry)| (id, entry.source, entry)),
        &[
            &|candidate, entry: &SyncEntry| entry.handle.as_ref() == Some(&candidate.handle),
            &|candidate, entry: &SyncEntry| {
                entry.storage_key.is_some()
                    && entry.storage_key == candidate.storage_key
                    && may_be_the_same(candidate, entry)
            },
            &|candidate, entry: &SyncEntry| {
                entry.locator == candidate.locator && may_be_the_same(candidate, entry)
            },
            &same_content,
        ],
    );
    (
        matched_ids.into_iter().map(|id| id.cloned()).collect(),
        claimed_entries.into_iter().cloned().collect(),
    )
}

/// Pure predicate reporting whether any entry in `state.entries` belonging to a completely scanned
/// source is left unmatched by `candidates` under identity passes 1 to 3. Databases of another
/// folder than the scanned one are no such gap: [`database_folder_change`] decides about them.
pub(crate) fn has_unmatched_entries(
    candidates: &[ScannedCandidate],
    state: &SyncState,
    files_complete: bool,
    databases: &DatabaseScan,
) -> bool {
    let other_folder = state.is_other_databases_root(databases.root.as_deref());
    let (_, claimed_entries) = match_existing_entries(candidates, &state.entries, other_folder);
    state.entries.iter().any(|(id, entry)| {
        let source_complete = match entry.source {
            SyncSource::File => files_complete,
            SyncSource::Database => databases.complete() && !other_folder,
        };
        source_complete && !claimed_entries.contains(id)
    })
}

/// What a scan means for the databases synced so far.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum DatabaseFolderChange {
    /// The same folder, or another one that holds every synced database: sync goes on there.
    Follow,
    /// Another folder that could not be read to the end yet.
    Wait,
    /// Another folder without these synced databases (their website ids). The user decides what
    /// becomes of their website copies.
    Ask(Vec<String>),
}

/// Compares the scanned Databases folder with the one the entries come from. Only databases with a
/// website copy matter: nothing is lost by forgetting the others.
pub(crate) fn database_folder_change(
    candidates: &[ScannedCandidate],
    state: &SyncState,
    server_files: &[StudioLibraryFile],
    databases: &DatabaseScan,
) -> DatabaseFolderChange {
    if !state.is_other_databases_root(databases.root.as_deref()) {
        return DatabaseFolderChange::Follow;
    }
    if !databases.complete() {
        return DatabaseFolderChange::Wait;
    }
    let (_, claimed_entries) = match_existing_entries(candidates, &state.entries, true);
    let missing: Vec<String> = server_files
        .iter()
        .map(|row| &row.studio_file_id)
        .filter(|id| {
            !claimed_entries.contains(*id)
                && state.entries.get(*id).is_some_and(|entry| {
                    // The row of an unanswered name link is not this device's copy.
                    entry.source == SyncSource::Database && entry.selected && !entry.name_linked
                })
        })
        .cloned()
        .collect();
    if missing.is_empty() {
        DatabaseFolderChange::Follow
    } else if candidates
        .iter()
        .any(|candidate| candidate.source == SyncSource::Database && candidate.deferred)
    {
        // A database in use may be one of the missing ones.
        DatabaseFolderChange::Wait
    } else {
        DatabaseFolderChange::Ask(missing)
    }
}

/// For each candidate without an entry, the index of the remembered deselection it is.
fn match_remembered_deselections(
    candidates: &[ScannedCandidate],
    matched_ids: &[Option<String>],
    remembered: &[RememberedDeselection],
) -> Vec<Option<usize>> {
    claim_in_passes(
        candidates,
        |idx| matched_ids[idx].is_none(),
        || {
            remembered
                .iter()
                .enumerate()
                .map(|(idx, known)| (idx, known.source, known))
        },
        &[
            &|candidate, known: &RememberedDeselection| {
                known.storage_key.is_some() && known.storage_key == candidate.storage_key
            },
            &|candidate, known: &RememberedDeselection| known.locator.0 == candidate.locator,
            &|candidate, known: &RememberedDeselection| {
                known.content_sha256.is_some() && known.content_sha256 == candidate.content_sha256
            },
        ],
    )
    .0
}

/// For each candidate `may_link` allows, the one unclaimed website row with its name and source.
/// Only a name that is unique on both sides says which file is meant.
fn match_rows_by_name<'r>(
    candidates: &[ScannedCandidate],
    may_link: impl Fn(usize) -> bool,
    state: &SyncState,
    server_files: &'r [StudioLibraryFile],
) -> Vec<Option<&'r StudioLibraryFile>> {
    let mut local_names: HashMap<(SyncSource, &str), usize> = HashMap::new();
    for candidate in candidates {
        *local_names
            .entry((candidate.source, candidate.normalized_name.as_str()))
            .or_default() += 1;
    }
    let mut rows: HashMap<(SyncSource, &str), Vec<&StudioLibraryFile>> = HashMap::new();
    for row in server_files {
        let source = match row.source {
            Some(LibrarySource::File) => SyncSource::File,
            Some(LibrarySource::Database) => SyncSource::Database,
            Some(LibrarySource::Other) | None => continue,
        };
        if is_valid_studio_file_id(&row.studio_file_id) && state.offers_row(&row.studio_file_id) {
            rows.entry((source, row.name.as_str()))
                .or_default()
                .push(row);
        }
    }
    candidates
        .iter()
        .enumerate()
        .map(|(idx, candidate)| {
            let name = (candidate.source, candidate.normalized_name.as_str());
            match rows.get(&name).map(Vec::as_slice) {
                Some([row]) if local_names[&name] == 1 && may_link(idx) => Some(*row),
                _ => None,
            }
        })
        .collect()
}

/// Links an item to the website file `row`: with the state both agree on, or by name only. The
/// entry it has so far moves to the id of the row; without one it stays unlinked when the state is
/// full. Returns whether it is linked.
fn link_to_row(
    state: &mut SyncState,
    matched_id: &mut Option<String>,
    candidate: &ScannedCandidate,
    row: &StudioLibraryFile,
    base: Option<SyncBase>,
) -> bool {
    if matched_id.is_none() && state.entries.len() >= MAX_STATE_ENTRIES {
        return false;
    }
    let mut entry = matched_id
        .take()
        .and_then(|own_id| state.entries.remove(&own_id))
        .unwrap_or_else(|| SyncEntry::found(candidate, true));
    entry.last_rejection = None;
    entry.sent = None;
    match base {
        Some(base) => entry.agree(base),
        None => entry.name_linked = true,
    }
    state.entries.insert(row.studio_file_id.clone(), entry);
    *matched_id = Some(row.studio_file_id.clone());
    true
}

/// Identity matcher (S-3). Returns the matched `studio_file_id` for each candidate in
/// `candidates` (same index order), mutating `state.entries` in place.
///
/// Passes run in path order, each only over candidates and entries of the same source still
/// unmatched:
/// 1. handle match (in-session rename or move inside Studio), then storage key match (a database
///    renamed or moved outside Studio)
/// 2. locator match (after restart)
/// 3. last content hash match (rename or move outside Studio / while closed)
/// 4. ticked candidates only: what sync knew before it was turned off with "keep" (place in the
///    same folder, then content), as long as the website still has the row
/// 5. ticked candidates without a website file only: server file with same `content_sha256` whose id no entry holds
///    (adoption)
/// 6. ticked candidates without a website file only: the one server file with the same name, until the user says whether
///    it is the same file ([`SyncEntry::name_linked`])
/// 7. new entry with a new UUID v4: gate-failing databases default to `selected: false` unless
///    present in `initial_selected_*`; other candidates default to `selected: true` unless in
///    `initial_deselected_*` or known as deselected.
///
/// An unticked candidate skips passes 4 to 6: a deselected entry with a website row removes that
/// row, which may be another device's. Known as deselected are a remembered deselection that comes back, and any
/// new database in the scan in which a deselected one vanished: it may be that one, renamed while
/// Studio was closed, when nothing else tells.
///
/// The scanned Databases folder becomes the one the entries belong to, so the caller first asks
/// [`database_folder_change`] whether they may move there.
#[allow(clippy::too_many_arguments)]
pub(crate) fn match_candidates_to_entries(
    candidates: &[ScannedCandidate],
    state: &mut SyncState,
    server_files: Option<&[StudioLibraryFile]>,
    files_complete: bool,
    databases: &DatabaseScan,
    can_increment_file_missed: bool,
    can_increment_db_missed: bool,
    initial_deselected_handles: &HashSet<LibrarySyncHandle>,
    initial_deselected_locators: &HashSet<Vec<OsString>>,
    initial_selected_handles: &HashSet<LibrarySyncHandle>,
    initial_selected_locators: &HashSet<Vec<OsString>>,
) -> Vec<Option<String>> {
    let listed_ids: Option<HashSet<&str>> = server_files.map(|server_files| {
        server_files
            .iter()
            .map(|row| row.studio_file_id.as_str())
            .collect()
    });
    // The website file of an unanswered name link is gone: the question is, too. So it is once the
    // item was unticked while "Keep mine" was sent, and that upload did not arrive.
    if let Some(server_files) = server_files {
        let closed: Vec<String> = state
            .entries
            .iter()
            .filter(|(id, entry)| {
                let row = server_files.iter().find(|row| row.studio_file_id == **id);
                let holds = row.is_some_and(|row| {
                    let arrived = |sent| upload_arrived(sent, entry.base.as_ref(), row);
                    entry.selected || entry.sent.as_ref().is_some_and(arrived)
                });
                entry.name_linked && !holds
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in closed {
            state.release_name_link(&id);
        }
    }

    let databases_root = databases.root.as_deref();
    let other_folder = state.is_other_databases_root(databases_root);
    let (mut matched_ids, mut claimed_entries) =
        match_existing_entries(candidates, &state.entries, other_folder);
    if let Some(root) = databases_root {
        state.databases_root = Some(root.to_owned());
    }

    // Update all entries matched in passes 1-3.
    for (idx, candidate) in candidates.iter().enumerate() {
        if let Some(id) = matched_ids[idx].as_ref() {
            if let Some(entry) = state.entries.get_mut(id) {
                entry.see(candidate);
            }
        }
    }

    let is_initially_deselected = |candidate: &ScannedCandidate| {
        initial_deselected_handles.contains(&candidate.handle)
            || initial_deselected_locators.contains(&candidate.locator)
    };
    let is_initially_selected = |candidate: &ScannedCandidate| {
        initial_selected_handles.contains(&candidate.handle)
            || initial_selected_locators.contains(&candidate.locator)
    };

    let remembered = std::mem::take(&mut state.remembered_deselections);
    let returning = match_remembered_deselections(candidates, &matched_ids, &remembered);
    // Only a complete scan proves an absence: while a part of the folder cannot be read, every new
    // database would look like a rename.
    let a_deselected_database_vanished = !other_folder
        && databases.complete()
        && state.entries.iter().any(|(id, entry)| {
            entry.source == SyncSource::Database
                && !entry.selected
                && entry.missed_scans == 0
                && !claimed_entries.contains(id)
        });
    let known_as_deselected = |idx: usize| {
        returning[idx].is_some()
            || (a_deselected_database_vanished && candidates[idx].source == SyncSource::Database)
    };
    let is_ticked = |idx: usize| {
        let candidate = &candidates[idx];
        is_initially_selected(candidate)
            || (!candidate.fails_cheap_gate()
                && !is_initially_deselected(candidate)
                && !known_as_deselected(idx))
    };
    let mut settled = HashSet::new();

    // Pass 4: a file synced before sync was turned off takes its website row and base over, so
    // that an edit since then is an edit and not a new file.
    if let (Some(listed_ids), Some(kept)) = (&listed_ids, state.kept.as_ref()) {
        let same_account = state.account_id.as_ref() == Some(&kept.account_id);
        let (found, _) = claim_in_passes(
            candidates,
            |idx| same_account && matched_ids[idx].is_none() && is_ticked(idx),
            || {
                kept.entries
                    .iter()
                    .filter(|(id, entry)| {
                        entry.selected && listed_ids.contains(id.as_str()) && state.offers_row(id)
                    })
                    .map(|(id, entry)| (id, entry.source, entry))
            },
            &[
                &|candidate, entry: &SyncEntry| {
                    entry.locator == candidate.locator
                        && kept.same_folder(entry.source, state.workspace.as_ref(), databases_root)
                },
                &same_content,
            ],
        );
        let resumed: Vec<(usize, String, SyncEntry)> = found
            .into_iter()
            .enumerate()
            .filter_map(|(idx, id)| Some((idx, id?.clone(), kept.entries.get(id?)?.clone())))
            .collect();
        for (idx, id, mut entry) in resumed {
            if state.entries.len() >= MAX_STATE_ENTRIES {
                break;
            }
            let candidate = &candidates[idx];
            entry.see(candidate);
            state.entries.insert(id.clone(), entry);
            claimed_entries.insert(id.clone());
            matched_ids[idx] = Some(id);
        }
    }

    // Passes 5 and 6 are for ticked items without a website file: new ones, and ones whose entry
    // never got that far, because they were unticked so far or their upload did not succeed. A
    // file another device sent meanwhile is found this way, not uploaded a second time.
    let mut wants_row: Vec<bool> = (0..candidates.len())
        .map(|idx| {
            listed_ids
                .as_ref()
                .is_some_and(|listed_ids| match matched_ids[idx].as_ref() {
                    None => is_ticked(idx),
                    Some(id) => state.entries.get(id).is_some_and(|entry| {
                        entry.selected
                            && entry.base.is_none()
                            && !entry.removed_by_deselect
                            && !listed_ids.contains(id.as_str())
                    }),
                })
                && candidates[idx].content_sha256.is_some()
        })
        .collect();

    // Pass 5: adopt a server file with matching `content_sha256` whose id no entry holds
    // and which the user did not ask to remove.
    for (idx, candidate) in candidates.iter().enumerate() {
        let Some(sha) = candidate.content_sha256.as_ref().filter(|_| wants_row[idx]) else {
            continue;
        };
        let row = server_files.unwrap_or_default().iter().find(|row| {
            is_valid_studio_file_id(&row.studio_file_id)
                && state.offers_row(&row.studio_file_id)
                && row.content_sha256.as_ref() == Some(sha)
        });
        if let Some(row) = row {
            // Both sides hold these bytes now: the website half from its row, the local half from
            // the local item.
            let base = base_from(row, sha, candidate, None);
            if link_to_row(state, &mut matched_ids[idx], candidate, row, Some(base)) {
                claimed_entries.insert(row.studio_file_id.clone());
            }
            wants_row[idx] = false;
        }
    }

    // Pass 6: other content under the same name may be another version of the same file. The
    // planner finds a conflict, and the user decides.
    let same_name = match_rows_by_name(
        candidates,
        |idx| wants_row[idx],
        state,
        server_files.unwrap_or_default(),
    );
    for (idx, row) in same_name.into_iter().enumerate() {
        if let Some(row) = row {
            if link_to_row(state, &mut matched_ids[idx], &candidates[idx], row, None) {
                claimed_entries.insert(row.studio_file_id.clone());
            }
        }
    }

    // Pass 7: mint a new UUID v4 entry for each remaining candidate, skipping databases until
    // cheap-info/export observes their real gate status.
    for (idx, candidate) in candidates.iter().enumerate() {
        if matched_ids[idx].is_some() {
            continue;
        }
        if candidate.awaits_first_read() {
            // Without an entry yet, the deselection waits like one made at turn-on.
            if known_as_deselected(idx)
                && !is_initially_deselected(candidate)
                && !is_initially_selected(candidate)
            {
                state
                    .pending_deselected_locators
                    .push(StoredLocator(candidate.locator.clone()));
                settled.extend(returning[idx]);
            }
            continue;
        }
        if state.entries.len() >= MAX_STATE_ENTRIES {
            continue;
        }
        let id = new_studio_file_id();
        settled.extend(returning[idx]);
        state
            .entries
            .insert(id.clone(), SyncEntry::found(candidate, is_ticked(idx)));
        claimed_entries.insert(id.clone());
        matched_ids[idx] = Some(id);
    }

    state.remembered_deselections = remembered
        .into_iter()
        .enumerate()
        .filter_map(|(idx, known)| (!settled.contains(&idx)).then_some(known))
        .collect();

    // A complete scan has seen every item there is: hints it did not use are for nothing here.
    if let Some(mut kept) = state.kept.take_if(|_| listed_ids.is_some()) {
        kept.entries.retain(|_, entry| match entry.source {
            SyncSource::File => !files_complete,
            SyncSource::Database => !databases.complete(),
        });
        state.kept = (!kept.entries.is_empty()).then_some(kept);
    }

    // Missed-scan accounting and pruning for unmatched entries, gated per source.
    for (id, entry) in &mut state.entries {
        if claimed_entries.contains(id) {
            continue;
        }
        let (source_complete, can_inc) = match entry.source {
            SyncSource::File => (files_complete, can_increment_file_missed),
            // Left behind in another folder: known at once, not one interval later.
            SyncSource::Database => (
                databases.complete(),
                can_increment_db_missed || other_folder,
            ),
        };
        if source_complete && can_inc {
            entry.missed_scans = entry.missed_scans.saturating_add(1);
        }
    }
    if let Some(listed_ids) = &listed_ids {
        let gone: Vec<String> = state
            .entries
            .iter()
            .filter(|(id, entry)| {
                let source_complete = match entry.source {
                    SyncSource::File => files_complete,
                    SyncSource::Database => databases.complete(),
                };
                // A deselected entry this device already removed from the website keeps no claim
                // on a row another device re-created: once its local item is gone it is dropped.
                // An unanswered name link has none either.
                source_complete
                    && !claimed_entries.contains(*id)
                    && entry.missed_scans >= ABSENCE_DELETE_THRESHOLD
                    && (!listed_ids.contains(id.as_str())
                        || entry.removed_by_deselect
                        || entry.name_linked)
            })
            .map(|(id, _)| id.clone())
            .collect();
        for id in gone {
            state.drop_entry(&id);
        }
    }

    matched_ids
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{PathAuthority, PathClass, PathRef};
    use std::time::Duration;

    fn database_scan(complete: bool) -> DatabaseScan {
        DatabaseScan {
            root: None,
            reach: if complete {
                DatabaseReach::Complete
            } else {
                DatabaseReach::Busy
            },
            failure: None,
        }
    }

    fn cand(handle: &str, locator: &str, sha: Option<&str>) -> ScannedCandidate {
        ScannedCandidate {
            source: SyncSource::File,
            handle: LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
                id: handle.to_owned(),
            })),
            locator: vec![OsString::from(locator)],
            name: locator.to_owned(),
            normalized_name: normalize_library_name(locator),
            folder_label: String::new(),
            kind: LibraryFileKind::Games,
            revision: Some("rev-1".into()),
            content_sha256: sha.map(str::to_owned),
            oversized: false,
            unreadable: false,
            too_many_games: false,
            empty: false,
            invalid_pgn: false,
            deferred: false,
            without_games: false,
            storage_key: None,
        }
    }

    fn setup_workspace(
        files: &[(&str, &[u8])],
    ) -> (tempfile::TempDir, SharedPathAuthority, FileWorkspaceHandle) {
        let temp = tempfile::tempdir().unwrap();
        let workspace_dir = temp.path().join("library");
        std::fs::create_dir_all(&workspace_dir).unwrap();
        for (name, bytes) in files {
            let path = workspace_dir.join(name);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&path, bytes).unwrap();
        }
        let authority = SharedPathAuthority::uninitialized();
        let mut pa = PathAuthority::open(temp.path().join("path-authority.json"), vec![]).unwrap();
        let grant = pa
            .grant_dialog_operations(
                &workspace_dir,
                "Library",
                PathClass::BoundedDialogGrant,
                vec![PathOperation::ReadPgn, PathOperation::WritePgn],
                Duration::from_secs(60),
                1,
            )
            .unwrap();
        let committed = pa
            .promote_dialog(
                &grant,
                PathClass::PersistentCustomRoot,
                "Library",
                vec![PathOperation::ReadPgn, PathOperation::WritePgn],
            )
            .unwrap();
        authority.install(pa).unwrap();
        (temp, authority, FileWorkspaceHandle::new(committed.id))
    }

    #[test]
    fn only_a_file_of_white_space_and_one_result_mark_is_without_games() {
        for (text, without_games) in [
            (&b""[..], true),
            (b"*", true),
            (b"\xEF\xBB\xBF \r\n*\r\n", true),
            (b"\xEF\xBB\xBF", true),
            (b"* *", false),
            (b"1-0", false),
            (b"\xEF\xBB\xBF{note} *", false),
            (b"[Event \"E\"]\n\n*\n", false),
        ] {
            let sha256 = format!("{:x}", Sha256::digest(text));
            let expected = if without_games {
                CachedScanOutcome::HashWithoutGames(sha256)
            } else {
                CachedScanOutcome::Hash(sha256)
            };
            let mut file = text;
            let hashed = hash_file_bounded(&mut file, &CancellationToken::new()).unwrap();
            assert_eq!(hashed, Some(expected), "{text:?}");
        }
    }

    #[test]
    fn name_normalisation_matches_server_rules() {
        assert_eq!(normalize_library_name("Sicilian.pgn"), "Sicilian");
        assert_eq!(normalize_library_name("foo.pgn.pgn"), "foo.pgn");
        assert_eq!(normalize_library_name("  Sicilian.PGN  "), "Sicilian.PGN");
        assert_eq!(normalize_library_name("  Sicilian .PGN"), "Sicilian");
        assert_eq!(normalize_library_name(".pgn"), ".pgn");
        assert_eq!(normalize_library_name(" .pgn"), ".pgn");
        assert_eq!(normalize_library_name("   .PGN"), ".PGN");
        let long = format!("{}   .pgn", "ä".repeat(125));
        let norm = normalize_library_name(&long);
        assert_eq!(norm.chars().count(), 120);
        let padded = format!("{}   {}", "a".repeat(118), "b".repeat(10));
        let norm_padded = normalize_library_name(&padded);
        assert_eq!(norm_padded, "a".repeat(118));
    }

    #[test]
    fn scan_normalises_from_raw_leaf_for_double_extension_and_space_pgn() {
        let (_temp, authority, workspace) =
            setup_workspace(&[("foo.pgn.pgn", b"1. e4 e5 *\n"), (" .pgn", b"1. d4 d5 *\n")]);
        let mutation = Mutex::new(());
        let db_repo = DatabaseRepository::default();
        let result = scan_workspace_blocking(
            &authority,
            &mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(result.complete());
        let names: HashMap<String, String> = result
            .candidates
            .iter()
            .map(|c| {
                (
                    c.locator.last().unwrap().to_string_lossy().into_owned(),
                    c.normalized_name.clone(),
                )
            })
            .collect();
        assert_eq!(
            names.get("foo.pgn.pgn").map(String::as_str),
            Some("foo.pgn")
        );
        assert_eq!(names.get(" .pgn").map(String::as_str), Some(".pgn"));
    }

    #[test]
    fn only_a_scan_while_sync_is_on_hashes_pgn_files() {
        let (_temp, authority, workspace) = setup_workspace(&[("a.pgn", b"1. e4 e5 *\n")]);
        let (entries, handles, locators) = (BTreeMap::new(), HashSet::new(), HashSet::new());
        for (policy, hashed) in [
            (ScanReadPolicy::CheapInfoOnly, false),
            (
                ScanReadPolicy::SelectedOrDefault {
                    entries: &entries,
                    pending_deselected_handles: &handles,
                    pending_deselected_locators: &locators,
                },
                true,
            ),
        ] {
            let result = scan_workspace_blocking(
                &authority,
                &Mutex::new(()),
                &workspace,
                &DatabaseRepository::default(),
                true,
                policy,
                &HashMap::new(),
                &CancellationToken::new(),
            )
            .unwrap();
            assert_eq!(result.candidates[0].content_sha256.is_some(), hashed);
            assert!(!result.candidates[0].unreadable);
        }
    }

    #[test]
    fn scan_marks_oversized_file_without_reading_it() {
        let oversized = vec![b' '; (LIBRARY_MAX_BYTES + 1) as usize];
        let (_temp, authority, workspace) =
            setup_workspace(&[("big.pgn", &oversized), ("small.pgn", b"1. e4 *\n")]);
        let mutation = Mutex::new(());
        let db_repo = DatabaseRepository::default();
        let result = scan_workspace_blocking(
            &authority,
            &mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(result.complete());
        let big = result
            .candidates
            .iter()
            .find(|c| c.normalized_name == "big")
            .unwrap();
        assert!(big.oversized);
        assert!(!big.unreadable);
        assert!(big.content_sha256.is_none());
        let read = read_candidate_bytes_blocking(
            &authority,
            &db_repo,
            &big.handle,
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(read, CandidateReadOutcome::TooLarge);
    }

    #[test]
    fn unresolvable_relative_locator_marks_scan_incomplete() {
        let (_temp, authority, workspace) = setup_workspace(&[("ok.pgn", b"1. e4 *\n")]);
        let bogus_handle = FileWorkspaceHandle::new(PathRef {
            id: "missing-handle".to_owned(),
        });
        let entries = vec![WorkspaceEntry {
            handle: bogus_handle,
            kind: WorkspaceEntryKind::File,
            name: "ghost".into(),
            children: vec![],
            metadata: None,
            read_error: None,
            game_count: None,
            last_modified: 0,
        }];
        let excluded_handles = HashSet::new();
        let excluded_locators = HashSet::new();
        let mut ctx = WalkContext {
            authority: &authority,
            workspace: &workspace,
            excluded_handles: &excluded_handles,
            excluded_locators: &excluded_locators,
            folder_parts: Vec::new(),
            out: Vec::new(),
            incomplete: false,
        };
        collect_walked_files(&entries, &mut ctx);
        assert!(ctx.incomplete);
        assert!(ctx.out.is_empty());
    }

    #[test]
    fn without_collection_service_nothing_is_excluded() {
        let (_temp, authority, workspace) =
            setup_workspace(&[("mine.pgn", b"1. e4 *\n"), ("history.pgn", b"1. d4 *\n")]);
        let mutation = Mutex::new(());
        let db_repo = DatabaseRepository::default();
        let result = scan_workspace_blocking(
            &authority,
            &mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert_eq!(result.candidates.len(), 2);
    }

    #[cfg(any(target_os = "linux", target_os = "macos"))]
    #[test]
    fn scan_excludes_account_linked_collection_and_keeps_plain_collection() {
        use crate::{
            db::linked_collections::{AccountIdentity, CollectionService},
            infra::path_authority::{
                ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
            },
            pgn::PgnRepository,
            SearchCache,
        };
        use std::sync::Arc;

        let (temp, authority, workspace) = setup_workspace(&[
            (
                "mine.pgn",
                b"[Event \"Club\"]\n[Result \"*\"]\n\n1. e4 e5 *\n",
            ),
            ("mine.info", br#"{"type":"game","tags":[]}"#),
            (
                "history.pgn",
                b"[Event \"Online\"]\n[Result \"*\"]\n\n1. d4 d5 *\n",
            ),
            ("history.info", br#"{"type":"game","tags":[]}"#),
        ]);
        let app_data = AppDataDir::for_test(temp.path());
        let collections_root =
            ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::Collections).unwrap();
        let workspace_mutation = Arc::new(Mutex::new(()));
        let service = CollectionService::open(
            collections_root,
            Arc::clone(&workspace_mutation),
            Arc::new(crate::db::DatabaseRepository::default()),
            Arc::new(SearchCache::default()),
            PgnRepository::default(),
        );
        let token = CancellationToken::new();
        let (listing, _) = service.discover(&authority, &workspace, &token).unwrap();
        let history_handle = listing
            .entries
            .iter()
            .find(|e| e.name == "history")
            .unwrap()
            .handle
            .clone();
        service
            .set_test_record_account(
                &workspace,
                &history_handle,
                AccountIdentity {
                    provider: "lichess".into(),
                    account: "alice".into(),
                },
            )
            .unwrap();
        authority.install_collections(service).unwrap();

        let db_repo = DatabaseRepository::default();
        let result = scan_workspace_blocking(
            &authority,
            &workspace_mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &token,
        )
        .unwrap();
        assert!(result.complete());
        let names: Vec<&str> = result
            .candidates
            .iter()
            .map(|c| c.normalized_name.as_str())
            .collect();
        assert_eq!(names, vec!["mine"]);

        // Renamed outside Studio and scanned before the collections list it again: the account
        // file is still excluded through the storage key its fresh handle inherited
        // (f-20261204-03).
        let library = temp.path().join("library");
        for extension in ["pgn", "info"] {
            std::fs::rename(
                library.join(format!("history.{extension}")),
                library.join(format!("history renamed.{extension}")),
            )
            .unwrap();
        }
        let renamed = scan_workspace_blocking(
            &authority,
            &workspace_mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &token,
        )
        .unwrap();
        let names: Vec<&str> = renamed
            .candidates
            .iter()
            .map(|c| c.normalized_name.as_str())
            .collect();
        assert_eq!(
            names,
            vec!["mine"],
            "a renamed account file was offered for sync"
        );
    }

    #[test]
    fn pass_2_matches_by_locator_without_session_handle_even_when_content_changed() {
        let mut state = SyncState::off();
        let id = "11111111-1111-4111-8111-111111111111";
        state.entries.insert(
            id.into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("repertoire.pgn")],
                handle: None,
                selected: true,
                last_content_sha256: Some("old-sha".into()),
                missed_scans: 0,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        let candidates = vec![cand(
            "new-session-handle",
            "repertoire.pgn",
            Some("new-sha"),
        )];
        let matched = match_candidates_to_entries(
            &candidates,
            &mut state,
            Some(&[]),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(matched[0].as_deref(), Some(id));
        assert_eq!(
            state.entries[id].last_content_sha256.as_deref(),
            Some("new-sha")
        );
    }

    #[test]
    fn rename_inside_studio_with_new_file_at_old_name_keeps_original_entry() {
        let mut state = SyncState::off();
        let old_handle = LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
            id: "h-1".to_owned(),
        }));
        state.entries.insert(
            "11111111-1111-4111-8111-111111111111".into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("a.pgn")],
                handle: Some(old_handle),
                selected: false,
                last_content_sha256: Some("sha-a".into()),
                missed_scans: 0,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        let candidates = vec![
            cand("h-2", "a.pgn", Some("sha-new")),
            cand("h-1", "b.pgn", Some("sha-a")),
        ];
        let matched = match_candidates_to_entries(
            &candidates,
            &mut state,
            Some(&[]),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(
            matched[1].as_deref(),
            Some("11111111-1111-4111-8111-111111111111")
        );
        assert_ne!(
            matched[0].as_deref(),
            Some("11111111-1111-4111-8111-111111111111")
        );
        assert!(!state.entries["11111111-1111-4111-8111-111111111111"].selected);
        assert_eq!(
            state.entries["11111111-1111-4111-8111-111111111111"].locator,
            vec![OsString::from("b.pgn")]
        );
        assert!(state.entries[matched[0].as_ref().unwrap()].selected);
    }

    #[test]
    fn rename_outside_studio_keeps_entry_and_resets_missed_scans() {
        let mut state = SyncState::off();
        let id = "11111111-1111-4111-8111-111111111111";
        state.entries.insert(
            id.into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("old.pgn")],
                handle: None,
                selected: false,
                last_content_sha256: Some("sha-1".into()),
                missed_scans: 1,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        let candidates = vec![cand("h-new", "renamed.pgn", Some("sha-1"))];
        let matched = match_candidates_to_entries(
            &candidates,
            &mut state,
            Some(&[]),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(matched[0].as_deref(), Some(id));
        assert_eq!(state.entries[id].missed_scans, 0);
        assert_eq!(
            state.entries[id].locator,
            vec![OsString::from("renamed.pgn")]
        );
        assert!(!state.entries[id].selected);
    }

    #[test]
    fn content_pass_adopts_server_file_and_duplicate_content_gets_distinct_ids() {
        let mut state = SyncState::off();
        let server_id = "22222222-2222-4222-8222-222222222222";
        let server = vec![StudioLibraryFile {
            studio_file_id: server_id.into(),
            name: "Copy1".into(),
            kind: LibraryFileKind::Games,
            version: 1,
            content_sha256: Some("dup-sha".into()),
            source: None,
        }];
        let candidates = vec![
            cand("h-1", "a.pgn", Some("dup-sha")),
            cand("h-2", "b.pgn", Some("dup-sha")),
        ];
        let matched = match_candidates_to_entries(
            &candidates,
            &mut state,
            Some(&server),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(matched[0].as_deref(), Some(server_id));
        assert!(matched[1].is_some());
        assert_ne!(matched[1].as_deref(), Some(server_id));
        assert_eq!(state.entries.len(), 2);
    }

    #[test]
    fn incomplete_scan_never_increments_missed_or_prunes() {
        let mut state = SyncState::off();
        let id = "11111111-1111-4111-8111-111111111111";
        state.entries.insert(
            id.into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("missing.pgn")],
                handle: None,
                selected: false,
                last_content_sha256: Some("sha".into()),
                missed_scans: 1,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        match_candidates_to_entries(
            &[],
            &mut state,
            Some(&[]),
            false,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(state.entries[id].missed_scans, 1);
        assert!(state.entries.contains_key(id));
    }

    #[test]
    fn complete_scan_prunes_only_when_missed_twice_and_not_on_server() {
        let mut state = SyncState::off();
        let gone_id = "11111111-1111-4111-8111-111111111111";
        let server_id = "22222222-2222-4222-8222-222222222222";
        state.entries.insert(
            gone_id.into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("a.pgn")],
                handle: None,
                selected: true,
                last_content_sha256: None,
                missed_scans: 1,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        state.entries.insert(
            server_id.into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("b.pgn")],
                handle: None,
                selected: true,
                last_content_sha256: None,
                missed_scans: 1,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        let server = vec![StudioLibraryFile {
            studio_file_id: server_id.into(),
            name: "b".into(),
            kind: LibraryFileKind::Games,
            version: 1,
            content_sha256: None,
            source: None,
        }];
        match_candidates_to_entries(
            &[],
            &mut state,
            Some(&server),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert!(!state.entries.contains_key(gone_id));
        assert!(state.entries.contains_key(server_id));
        assert_eq!(state.entries[server_id].missed_scans, 2);
    }

    #[test]
    fn has_unmatched_entries_matches_by_content_hash_and_detects_missing_with_equal_counts() {
        let mut state = SyncState::off();
        state.entries.insert(
            "11111111-1111-4111-8111-111111111111".into(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("old.pgn")],
                handle: None,
                selected: true,
                last_content_sha256: Some("sha-alpha".into()),
                missed_scans: 0,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );

        let renamed_same_hash = cand("handle-renamed", "renamed.pgn", Some("sha-alpha"));
        assert!(!has_unmatched_entries(
            &[renamed_same_hash],
            &state,
            true,
            &database_scan(true)
        ));

        let unrelated_new_file = cand("handle-new", "new.pgn", Some("sha-beta"));
        assert!(has_unmatched_entries(
            &[unrelated_new_file],
            &state,
            true,
            &database_scan(true)
        ));
    }

    #[test]
    fn untagged_handle_serializes_as_underlying_capability_object() {
        use crate::infra::path_authority::DatabaseHandle;

        let file = LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
            id: "file-1".to_owned(),
        }));
        let file_json = serde_json::to_value(&file).unwrap();
        assert_eq!(
            file_json,
            serde_json::json!({ "id": { "id": "file-1" }, "kind": "fileWorkspace" })
        );
        assert_eq!(
            serde_json::from_value::<LibrarySyncHandle>(file_json).unwrap(),
            file
        );

        let db = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: "db-1".to_owned(),
        }));
        let db_json = serde_json::to_value(&db).unwrap();
        assert_eq!(
            db_json,
            serde_json::json!({ "id": { "id": "db-1" }, "kind": "database" })
        );
        assert_eq!(
            serde_json::from_value::<LibrarySyncHandle>(db_json).unwrap(),
            db
        );
    }

    #[test]
    fn candidate_fingerprint_distinguishes_deferred_at_same_revision() {
        let mut active = cand("db-1", "busy.db3", Some("sha-1"));
        active.source = SyncSource::Database;
        active.handle = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: "db-1".to_owned(),
        }));
        active.name = "Busy DB".to_owned();
        active.normalized_name = normalize_library_name("Busy DB");
        active.revision = Some("db:1:2:4096:1700000000:0:1".to_owned());
        active.deferred = false;

        let mut deferred = active.clone();
        deferred.deferred = true;

        assert_ne!(active.fingerprint(), deferred.fingerprint());
        deferred.deferred = false;
        assert_eq!(active.fingerprint(), deferred.fingerprint());
    }

    #[test]
    fn match_existing_entries_never_matches_across_sync_source() {
        let mut entries = BTreeMap::new();
        // Entry for Pass 2 (same locator as Database candidate).
        entries.insert(
            "11111111-1111-4111-8111-111111111111".to_owned(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("personal.db3")],
                handle: Some(LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
                    id: "file-handle-1".to_owned(),
                }))),
                selected: true,
                last_content_sha256: Some("sha-file-only".to_owned()),
                missed_scans: 0,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        // Entry for Pass 3 (same content_sha256 as Database candidate).
        entries.insert(
            "22222222-2222-4222-8222-222222222222".to_owned(),
            SyncEntry {
                source: SyncSource::File,
                locator: vec![OsString::from("other.pgn")],
                handle: Some(LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
                    id: "file-handle-2".to_owned(),
                }))),
                selected: true,
                last_content_sha256: Some("sha-shared".to_owned()),
                missed_scans: 0,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );

        let mut db_same_locator = cand("db-handle-1", "personal.db3", Some("sha-db-1"));
        db_same_locator.source = SyncSource::Database;
        db_same_locator.handle = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: "db-handle-1".to_owned(),
        }));

        let mut db_same_hash = cand("db-handle-2", "different.db3", Some("sha-shared"));
        db_same_hash.source = SyncSource::Database;
        db_same_hash.handle = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: "db-handle-2".to_owned(),
        }));

        let (matched, claimed) =
            match_existing_entries(&[db_same_locator, db_same_hash], &entries, false);
        assert_eq!(matched, vec![None, None]);
        assert!(claimed.is_empty());
    }

    #[test]
    fn scan_lists_the_active_database_tree_and_skips_collection_root_indexes() {
        use crate::{
            db::linked_collections::CollectionService,
            infra::path_authority::{
                ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, DatabaseRootHandle,
            },
            pgn::PgnRepository,
            SearchCache,
        };
        use diesel::{
            connection::SimpleConnection, sql_query, Connection, RunQueryDsl, SqliteConnection,
        };
        use std::sync::Arc;

        let (temp, authority, workspace) = setup_workspace(&[(
            "mine.pgn",
            b"[Event \"Club\"]\n[Result \"*\"]\n\n1. e4 e5 *\n",
        )]);
        let app_data = AppDataDir::for_test(temp.path());
        let collections_root =
            ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::Collections).unwrap();
        let db_dir = temp.path().join("databases");
        std::fs::create_dir_all(&db_dir).unwrap();

        // Seed one standalone database in the active Databases root with a blank title (must fall
        // back to listing filename).
        let db_path = db_dir.join("personal.db3");
        {
            let mut conn = SqliteConnection::establish(db_path.to_str().unwrap()).unwrap();
            conn.batch_execute(include_str!("../db/create.sql"))
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Version', ?)")
                .bind::<diesel::sql_types::Text, _>(crate::db::TEST_DATABASE_VERSION)
                .execute(&mut conn)
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Title', '   ')")
                .execute(&mut conn)
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('GameCount', '1')")
                .execute(&mut conn)
                .unwrap();
        }
        // A database in a folder is part of the tree; its locator names the folder.
        std::fs::create_dir_all(db_dir.join("Opponents")).unwrap();
        std::fs::copy(&db_path, db_dir.join("Opponents").join("opponent.db3")).unwrap();
        // Seed a second database inside Collections (must NOT be listed).
        let collection_db_path = collections_root.path().join("collection_index.db3");
        {
            let mut conn =
                SqliteConnection::establish(collection_db_path.to_str().unwrap()).unwrap();
            conn.batch_execute(include_str!("../db/create.sql"))
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Version', ?)")
                .bind::<diesel::sql_types::Text, _>(crate::db::TEST_DATABASE_VERSION)
                .execute(&mut conn)
                .unwrap();
            sql_query(
                "INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Title', 'Collection Index')",
            )
            .execute(&mut conn)
            .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('GameCount', '5')")
                .execute(&mut conn)
                .unwrap();
        }

        authority
            .with_mut(|pa| {
                let grant = pa
                    .grant_dialog_operations(
                        &db_dir,
                        "Databases",
                        PathClass::BoundedDialogGrant,
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseMutate,
                        ],
                        Duration::from_secs(60),
                        1,
                    )
                    .unwrap();
                let committed = pa
                    .promote_dialog(
                        &grant,
                        PathClass::PersistentCustomRoot,
                        "Databases",
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseMutate,
                        ],
                    )
                    .unwrap();
                let root = DatabaseRootHandle::new(committed.id);
                pa.set_active_database_root(&root).unwrap();
            })
            .unwrap();

        let workspace_mutation = Arc::new(Mutex::new(()));
        let db_repo = Arc::new(DatabaseRepository::default());
        let service = CollectionService::open(
            collections_root,
            Arc::clone(&workspace_mutation),
            Arc::clone(&db_repo),
            Arc::new(SearchCache::default()),
            PgnRepository::default(),
        );
        authority.install_collections(service).unwrap();

        let result = scan_workspace_blocking(
            &authority,
            &workspace_mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        assert!(result.files_complete);
        assert!(result.databases.complete());

        let mut db_candidates: Vec<&ScannedCandidate> = result
            .candidates
            .iter()
            .filter(|c| c.source == SyncSource::Database)
            .collect();
        db_candidates.sort_by_key(|candidate| candidate.locator.len());
        assert_eq!(db_candidates.len(), 2);
        // A database directly in the root keeps its one-component locator.
        assert_eq!(
            db_candidates[0].locator,
            vec![OsString::from("personal.db3")]
        );
        assert_eq!(db_candidates[0].name, "personal.db3");
        assert!(db_candidates[0].folder_label.is_empty());
        assert_eq!(db_candidates[0].kind, LibraryFileKind::Games);
        assert_eq!(
            db_candidates[1].locator,
            vec![OsString::from("Opponents"), OsString::from("opponent.db3")]
        );

        // A folder that cannot be read makes the database scan incomplete, so sync removes
        // nothing from the website on its account.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let locked = db_dir.join("Locked");
            std::fs::create_dir_all(&locked).unwrap();
            std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
            let readable = std::fs::read_dir(&locked).is_ok();
            let incomplete = scan_workspace_blocking(
                &authority,
                &workspace_mutation,
                &workspace,
                &db_repo,
                true,
                ScanReadPolicy::CheapInfoOnly,
                &HashMap::new(),
                &CancellationToken::new(),
            )
            .unwrap();
            std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
            if !readable {
                assert_eq!(incomplete.databases.reach, DatabaseReach::Unavailable);
            }
        }
    }

    #[test]
    fn databases_of_downloaded_online_games_are_no_candidates_wherever_they_are() {
        use diesel::{connection::SimpleConnection, Connection, SqliteConnection};

        let (temp, authority, workspace) = setup_workspace(&[]);
        let db_dir = temp.path().join("databases");
        std::fs::create_dir_all(db_dir.join("Moved")).unwrap();
        let seed = |place: &str, games: usize, mark: Option<&str>| {
            let mut conn =
                SqliteConnection::establish(db_dir.join(place).to_str().unwrap()).unwrap();
            conn.batch_execute(include_str!("../db/create.sql"))
                .unwrap();
            conn.batch_execute(&format!(
                "INSERT OR REPLACE INTO Info (Name, Value) VALUES
                    ('Version', '{}'), ('GameCount', '{games}');",
                crate::db::TEST_DATABASE_VERSION
            ))
            .unwrap();
            if let Some(mark) = mark {
                conn.batch_execute(&format!(
                    "INSERT INTO Info (Name, Value) VALUES ('{}', '{mark}');",
                    crate::db::online_history::ONLINE_HISTORY_INFO
                ))
                .unwrap();
            }
        };
        seed("me_lichess.db3", 1, Some("own"));
        seed("Moved/renamed.db3", LIBRARY_MAX_GAMES + 1, Some("own"));
        seed("Moved/no games.db3", 0, Some("own"));
        seed("opponent.db3", 1, Some("opponent"));
        // Downloaded before the mark existed.
        seed(
            "Moved/opponent-0b9c1f2e-1111-4222-8333-444455556666-0a1b2c3d.db3",
            1,
            None,
        );
        // The user's own files, though they are named like downloads.
        seed("x_lichess.db3", 1, None);
        seed("opponent-notes.db3", 1, None);
        activate_database_root(&authority, &db_dir);

        let result = scan_workspace_blocking(
            &authority,
            &Mutex::new(()),
            &workspace,
            &DatabaseRepository::default(),
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();

        assert!(
            result.databases.complete(),
            "copies already on the website go by the ordinary absence rule"
        );
        let mut found: Vec<_> = result
            .candidates
            .iter()
            .map(|candidate| candidate.locator.clone())
            .collect();
        found.sort();
        assert_eq!(
            found,
            [
                vec![OsString::from("opponent-notes.db3")],
                vec![OsString::from("x_lichess.db3")],
            ]
        );
    }

    #[test]
    fn an_unreadable_database_gets_no_entry_yet_but_keeps_one_it_has() {
        let unreadable = |mut candidate: ScannedCandidate| {
            candidate.unreadable = true;
            candidate
        };
        let mut state = SyncState::off();
        let database = unreadable(database_cand("new", "new.db3", None));
        let file = unreadable(cand("file", "file.pgn", None));
        let matched = match_in_root(&mut state, "root-a", &[database, file], &[]);
        assert_eq!(matched[0], None);
        assert!(matched[1].is_some(), "PGN files stay as they are");
        assert_eq!(state.entries.len(), 1);

        let mut state = synced_database_state(true);
        let known = unreadable(database_cand("known", "club.db3", None));
        let matched = match_in_root(&mut state, "root-a", &[known], &[website_row(DB_ID)]);
        assert_eq!(matched, [Some(DB_ID.to_owned())]);
        assert!(state.entries[DB_ID].selected);
    }

    #[test]
    fn a_database_moved_into_a_folder_keeps_its_entry_selection_and_takes_the_new_locator() {
        let handle = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: "db-moved".to_owned(),
        }));
        let mut state = SyncState::off();
        let id = "33333333-3333-4333-8333-333333333333".to_owned();
        state.entries.insert(
            id.clone(),
            SyncEntry {
                source: SyncSource::Database,
                locator: vec![OsString::from("games.db3")],
                handle: Some(handle.clone()),
                // Deselected and never uploaded, no storage key: only the handle finds it.
                selected: false,
                last_content_sha256: None,
                missed_scans: 0,
                last_rejection: None,
                base: None,
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        let mut moved = cand("db-moved", "games.db3", None);
        moved.source = SyncSource::Database;
        moved.handle = handle;
        moved.locator = vec![OsString::from("Opponents"), OsString::from("games.db3")];

        let matched = match_candidates_to_entries(
            &[moved],
            &mut state,
            Some(&[]),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(matched, vec![Some(id.clone())]);
        assert_eq!(
            state.entries.len(),
            1,
            "no second entry, so nothing is removed and re-uploaded"
        );
        let entry = &state.entries[&id];
        assert_eq!(
            entry.locator,
            vec![OsString::from("Opponents"), OsString::from("games.db3")]
        );
        assert!(!entry.selected);
    }

    fn database_cand(handle: &str, locator: &str, sha: Option<&str>) -> ScannedCandidate {
        let mut candidate = cand(handle, locator, sha);
        candidate.source = SyncSource::Database;
        candidate.handle = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: handle.to_owned(),
        }));
        candidate
    }

    fn activate_database_root(
        authority: &SharedPathAuthority,
        db_dir: &std::path::Path,
    ) -> crate::infra::path_authority::DatabaseRootHandle {
        authority
            .with_mut(|pa| {
                let root = pa.get_or_create_database_root(db_dir, "Databases", None)?;
                pa.set_active_database_root(&root)?;
                Ok::<_, Error>(root)
            })
            .unwrap()
            .unwrap()
    }

    const DB_ID: &str = "44444444-4444-4444-8444-444444444444";

    /// A database synced in folder `root-a`, with an agreed base.
    fn synced_database_state(selected: bool) -> SyncState {
        let mut state = SyncState::off();
        state.databases_root = Some("root-a".into());
        state.entries.insert(
            DB_ID.into(),
            SyncEntry {
                source: SyncSource::Database,
                locator: vec![OsString::from("club.db3")],
                handle: None,
                selected,
                last_content_sha256: Some("sha-1".into()),
                missed_scans: 1,
                last_rejection: None,
                base: Some(SyncBase {
                    server_version: 1,
                    server_sha256: Some("sha-1".into()),
                    local_sha256: "sha-1".into(),
                    local_name: "club".into(),
                    local_kind: LibraryFileKind::Games,
                }),
                removed_by_deselect: false,
                storage_key: None,
                name_linked: false,
                sent: None,
            },
        );
        state
    }

    fn website_row(id: &str) -> StudioLibraryFile {
        StudioLibraryFile {
            studio_file_id: id.to_owned(),
            name: "club".into(),
            kind: LibraryFileKind::Games,
            version: 1,
            content_sha256: Some("sha-1".into()),
            source: None,
        }
    }

    fn match_in_root(
        state: &mut SyncState,
        root: &str,
        candidates: &[ScannedCandidate],
        rows: &[StudioLibraryFile],
    ) -> Vec<Option<String>> {
        let scan = scan_of(root, DatabaseReach::Complete);
        let none_h = HashSet::new();
        let none_l = HashSet::new();
        match_candidates_to_entries(
            candidates,
            state,
            Some(rows),
            true,
            &scan,
            true,
            true,
            &none_h,
            &none_l,
            &none_h,
            &none_l,
        )
    }

    fn scan_of(root: &str, reach: DatabaseReach) -> DatabaseScan {
        DatabaseScan {
            root: Some(root.into()),
            reach,
            failure: None,
        }
    }

    fn change_in(
        state: &SyncState,
        root: &str,
        candidates: &[ScannedCandidate],
    ) -> DatabaseFolderChange {
        database_folder_change(
            candidates,
            state,
            &[website_row(DB_ID)],
            &scan_of(root, DatabaseReach::Complete),
        )
    }

    #[test]
    fn a_changed_databases_folder_asks_only_about_website_copies_that_stayed_behind() {
        let ask = DatabaseFolderChange::Ask(vec![DB_ID.to_owned()]);
        let state = synced_database_state(true);
        assert_eq!(
            change_in(&state, "root-a", &[]),
            DatabaseFolderChange::Follow
        );
        assert_eq!(change_in(&state, "root-b", &[]), ask);

        // Until the new folder was read to the end, there is nothing to ask.
        for reach in [DatabaseReach::Busy, DatabaseReach::Unavailable] {
            assert_eq!(
                database_folder_change(
                    &[],
                    &state,
                    &[website_row(DB_ID)],
                    &scan_of("root-b", reach)
                ),
                DatabaseFolderChange::Wait
            );
        }

        // Studio's own move keeps the handle, also for a database edited since the last scan.
        let mut moved = synced_database_state(true);
        let edited = database_cand("h-1", "club.db3", Some("sha-2"));
        moved.entries.get_mut(DB_ID).unwrap().handle = Some(edited.handle.clone());
        assert_eq!(
            change_in(&moved, "root-b", &[edited]),
            DatabaseFolderChange::Follow
        );
        // Copied by hand, also under another name.
        for locator in ["club.db3", "renamed.db3"] {
            let copied = database_cand("h-2", locator, Some("sha-1"));
            assert_eq!(
                change_in(&state, "root-b", &[copied]),
                DatabaseFolderChange::Follow
            );
        }
        // The same name with other or unreadable content is another database.
        for sha in [Some("sha-9"), None] {
            let unrelated = database_cand("h-3", "club.db3", sha);
            assert_eq!(change_in(&state, "root-b", &[unrelated]), ask);
        }
        // One in use may be the missing one.
        let mut busy = database_cand("h-4", "club.db3", None);
        busy.deferred = true;
        assert_eq!(
            change_in(&state, "root-b", &[busy]),
            DatabaseFolderChange::Wait
        );

        // Without a website copy, or deselected, there is nothing to decide.
        assert_eq!(
            database_folder_change(
                &[],
                &state,
                &[],
                &scan_of("root-b", DatabaseReach::Complete)
            ),
            DatabaseFolderChange::Follow
        );
        let deselected = synced_database_state(false);
        assert_eq!(
            change_in(&deselected, "root-b", &[]),
            DatabaseFolderChange::Follow
        );
        // State written before Studio remembered the folder takes the scanned one.
        let mut older = synced_database_state(true);
        older.databases_root = None;
        assert_eq!(
            change_in(&older, "root-b", &[]),
            DatabaseFolderChange::Follow
        );
    }

    #[test]
    fn an_edited_pgn_file_keeps_its_place_while_the_databases_folder_changes() {
        let mut state = synced_database_state(true);
        let entry = state.entries.get_mut(DB_ID).unwrap();
        entry.source = SyncSource::File;
        entry.locator = vec![OsString::from("Alpha.pgn")];
        let edited = cand("h-1", "Alpha.pgn", Some("sha-2"));
        let matched = match_in_root(&mut state, "root-b", &[edited], &[website_row(DB_ID)]);
        assert_eq!(matched[0].as_deref(), Some(DB_ID));
    }

    #[test]
    fn following_to_another_folder_adopts_it_and_a_deselected_database_stays_deselected() {
        let mut state = synced_database_state(false);
        let unhashed = database_cand("h-4", "club.db3", None);
        let matched = match_in_root(&mut state, "root-b", &[unhashed], &[]);
        assert_eq!(matched[0].as_deref(), Some(DB_ID));
        assert!(!state.entries[DB_ID].selected);
        assert_eq!(state.databases_root.as_deref(), Some("root-b"));
        // From here on an absence counts.
        match_in_root(&mut state, "root-b", &[], &[]);
        assert_eq!(state.entries[DB_ID].missed_scans, 1);
    }

    /// `state` after its only item was gone for two complete scans.
    fn after_absence(mut state: SyncState) -> SyncState {
        for _ in 0..ABSENCE_DELETE_THRESHOLD {
            match_in_root(&mut state, "root-a", &[], &[]);
        }
        assert!(state.entries.is_empty(), "{:?}", state.entries);
        state
    }

    /// `synced_database_state` as a PGN file `club.pgn`.
    fn synced_file_state(selected: bool) -> SyncState {
        let mut state = synced_database_state(selected);
        let entry = state.entries.get_mut(DB_ID).unwrap();
        entry.source = SyncSource::File;
        entry.locator = vec![OsString::from("club.pgn")];
        state
    }

    #[test]
    fn a_deselected_file_that_comes_back_starts_deselected_and_links_to_no_website_row() {
        for (locator, sha) in [
            ("club.pgn", "sha-edited"),
            ("club.pgn", "sha-1"),
            ("other/name.pgn", "sha-1"),
        ] {
            let mut state = after_absence(synced_file_state(false));
            let back = cand("h-new", locator, Some(sha));
            // Another device still has the same content on the website.
            let mut row = website_row(DB_ID);
            row.content_sha256 = Some(sha.into());
            let matched = match_in_root(&mut state, "root-a", &[back], &[row]);
            let id = matched[0].as_deref().unwrap();
            assert_ne!(
                id, DB_ID,
                "{locator} {sha}: would delete the other device's copy"
            );
            assert!(!state.entries[id].selected, "{locator} {sha}");
            assert!(state.remembered_deselections.is_empty());
        }
    }

    #[test]
    fn only_the_deselected_file_itself_comes_back_deselected() {
        let mut state = after_absence(synced_file_state(false));
        let new = cand("h-new", "new.pgn", Some("sha-new"));
        let matched = match_in_root(&mut state, "root-a", std::slice::from_ref(&new), &[]);
        assert!(state.entries[matched[0].as_deref().unwrap()].selected);
        assert_eq!(state.remembered_deselections.len(), 1);

        // One remembered file stands for one file: its place decides before its content.
        let copy = cand("h-copy", "copy.pgn", Some("sha-1"));
        let back = cand("h-back", "club.pgn", Some("sha-2"));
        let matched = match_in_root(&mut state, "root-a", &[new, copy, back], &[]);
        let selected = |idx: usize| state.entries[matched[idx].as_deref().unwrap()].selected;
        assert_eq!([selected(0), selected(1), selected(2)], [true, true, false]);

        let mut state = after_absence(synced_file_state(true));
        let back = cand("h-back", "club.pgn", Some("sha-1"));
        let matched = match_in_root(&mut state, "root-a", &[back], &[]);
        assert!(state.entries[matched[0].as_deref().unwrap()].selected);
    }

    #[test]
    fn a_renamed_database_keeps_its_entry_by_its_storage_key() {
        for selected in [true, false] {
            let mut state = synced_database_state(selected);
            state.entries.get_mut(DB_ID).unwrap().storage_key = Some("key-1".into());
            // Another database took the old name, and the renamed one was edited.
            let successor = database_cand("h-2", "club.db3", Some("sha-new"));
            let mut renamed = database_cand("h-3", "renamed.db3", Some("sha-2"));
            renamed.storage_key = Some("key-1".into());
            let matched = match_in_root(&mut state, "root-a", &[successor, renamed.clone()], &[]);
            assert_eq!(matched[1].as_deref(), Some(DB_ID));
            assert_ne!(matched[0].as_deref(), Some(DB_ID));
            assert_eq!(state.entries[DB_ID].selected, selected);

            // In another Databases folder the key alone does not make it the synced one.
            let mut state = synced_database_state(selected);
            state.entries.get_mut(DB_ID).unwrap().storage_key = Some("key-1".into());
            let matched = match_in_root(&mut state, "root-b", &[renamed], &[]);
            assert_eq!(matched[0].as_deref() == Some(DB_ID), !selected);
        }
    }

    #[test]
    fn a_deselected_database_comes_back_deselected_by_its_storage_key() {
        let mut state = synced_database_state(false);
        let mut known = database_cand("h-1", "club.db3", None);
        known.storage_key = Some("key-1".into());
        match_in_root(&mut state, "root-a", &[known], &[]);
        assert_eq!(state.entries[DB_ID].storage_key.as_deref(), Some("key-1"));

        let mut state = after_absence(state);
        let mut back = database_cand("h-2", "renamed.db3", Some("sha-2"));
        back.storage_key = Some("key-1".into());
        let matched = match_in_root(&mut state, "root-a", &[back], &[]);
        assert!(!state.entries[matched[0].as_deref().unwrap()].selected);
    }

    #[test]
    fn a_new_database_starts_deselected_only_while_a_deselected_one_vanishes() {
        let new = || database_cand("h-new", "new.db3", Some("sha-9"));
        // Whether `new.db3` is ticked after a scan of `root` that no longer finds `club.db3`.
        let ticked = |mut state: SyncState, root: &str, reach: DatabaseReach| {
            let mut row = website_row(DB_ID);
            row.studio_file_id = "55555555-5555-4555-8555-555555555555".into();
            row.content_sha256 = Some("sha-9".into());
            let none_h = HashSet::new();
            let none_l = HashSet::new();
            let matched = match_candidates_to_entries(
                &[new()],
                &mut state,
                Some(std::slice::from_ref(&row)),
                true,
                &scan_of(root, reach),
                true,
                true,
                &none_h,
                &none_l,
                &none_h,
                &none_l,
            );
            let id = matched[0].clone().unwrap();
            let selected = state.entries[&id].selected;
            assert_eq!(id == row.studio_file_id, selected, "linked only if ticked");
            selected
        };
        let vanishing = |selected: bool| {
            let mut state = synced_database_state(selected);
            state.entries.get_mut(DB_ID).unwrap().missed_scans = 0;
            state
        };
        use DatabaseReach::{Busy, Complete, Unavailable};
        assert!(!ticked(vanishing(false), "root-a", Complete));
        assert!(ticked(vanishing(false), "root-a", Busy));
        assert!(ticked(vanishing(false), "root-a", Unavailable));
        assert!(ticked(vanishing(false), "root-b", Complete));
        assert!(ticked(vanishing(true), "root-a", Complete));
        // Missed before this scan already: the new one did not replace it.
        assert!(ticked(synced_database_state(false), "root-a", Complete));

        // Nor while the deselected one is still there.
        let mut state = vanishing(false);
        let there = database_cand("h-1", "club.db3", None);
        let matched = match_in_root(&mut state, "root-a", &[there, new()], &[]);
        assert!(state.entries[matched[1].as_deref().unwrap()].selected);

        // Left behind in another folder, also right after the last counted scan: the next new
        // database there did not replace it.
        let mut state = vanishing(false);
        let none_h = HashSet::new();
        let none_l = HashSet::new();
        match_candidates_to_entries(
            &[],
            &mut state,
            Some(&[]),
            true,
            &scan_of("root-b", Complete),
            false,
            false,
            &none_h,
            &none_l,
            &none_h,
            &none_l,
        );
        assert!(ticked(state, "root-b", Complete));

        // A PGN file is never taken for a vanished database.
        let mut state = vanishing(false);
        let file = cand("h-file", "new.pgn", Some("sha-9"));
        let matched = match_in_root(&mut state, "root-a", &[file], &[]);
        assert!(state.entries[matched[0].as_deref().unwrap()].selected);
    }

    /// Matches one database, with the waiting choices in `state` as the worker passes them.
    fn match_waiting(state: &mut SyncState, candidate: &ScannedCandidate) -> Vec<Option<String>> {
        let none_h = HashSet::new();
        let waiting = |stored: &[StoredLocator]| stored.iter().map(|l| l.0.clone()).collect();
        let deselected = waiting(&state.pending_deselected_locators);
        let selected = waiting(&state.pending_selected_locators);
        match_candidates_to_entries(
            std::slice::from_ref(candidate),
            state,
            Some(&[]),
            true,
            &scan_of("root-a", DatabaseReach::Complete),
            true,
            true,
            &none_h,
            &deselected,
            &none_h,
            &selected,
        )
    }

    #[test]
    fn a_deselected_database_that_cannot_be_read_yet_waits_deselected() {
        let mut state = after_absence(synced_database_state(false));
        let mut busy = database_cand("h-new", "club.db3", None);
        busy.deferred = true;
        for _ in 0..2 {
            let matched = match_waiting(&mut state, &busy);
            assert_eq!(matched, [None]);
            assert_eq!(
                state.pending_deselected_locators,
                [StoredLocator(busy.locator.clone())]
            );
            // From here on the ordinary waiting choice counts, which the user can take back.
            assert!(state.remembered_deselections.is_empty());
        }
        let read = database_cand("h-new", "club.db3", None);
        let matched = match_waiting(&mut state, &read);
        assert!(!state.entries[matched[0].as_deref().unwrap()].selected);
    }

    #[test]
    fn a_remembered_deselection_is_never_found_by_missing_content_or_by_another_source() {
        let mut state = SyncState::off();
        state.remembered_deselections.push(RememberedDeselection {
            source: SyncSource::Database,
            locator: StoredLocator(vec![OsString::from("club.db3")]),
            content_sha256: None,
            storage_key: None,
        });
        let unhashed = database_cand("h-1", "new.db3", None);
        let other_source = cand("h-2", "club.db3", Some("sha-1"));
        let matched = match_in_root(&mut state, "root-a", &[unhashed, other_source], &[]);
        for id in matched {
            assert!(state.entries[&id.unwrap()].selected);
        }
        assert_eq!(state.remembered_deselections.len(), 1);
    }

    #[test]
    fn databases_of_another_folder_are_no_reason_for_an_absence_run() {
        let state = synced_database_state(true);
        let complete = DatabaseReach::Complete;
        assert!(has_unmatched_entries(
            &[],
            &state,
            true,
            &scan_of("root-a", complete)
        ));
        assert!(!has_unmatched_entries(
            &[],
            &state,
            true,
            &scan_of("root-b", complete)
        ));
    }

    #[test]
    fn a_website_copy_waiting_for_removal_is_not_linked_again() {
        let mut state = SyncState::off();
        state.pending_removals.insert(DB_ID.into());
        let same_content = database_cand("h-1", "club.db3", Some("sha-1"));
        let matched = match_in_root(&mut state, "root-b", &[same_content], &[website_row(DB_ID)]);
        assert_ne!(matched[0].as_deref(), Some(DB_ID));
        assert!(!state.offers_row(DB_ID));
    }

    #[test]
    fn without_a_reachable_databases_folder_known_databases_are_not_missing() {
        let (temp, authority, workspace) = setup_workspace(&[]);
        let none_h = HashSet::new();
        let none_l = HashSet::new();
        let scan = |state: &SyncState| {
            scan_workspace_blocking(
                &authority,
                &Mutex::new(()),
                &workspace,
                &DatabaseRepository::default(),
                true,
                ScanReadPolicy::SelectedOrDefault {
                    entries: &state.entries,
                    pending_deselected_handles: &none_h,
                    pending_deselected_locators: &none_l,
                },
                &HashMap::new(),
                &CancellationToken::new(),
            )
            .unwrap()
            .databases
        };

        // No folder was ever chosen: a gap only for someone with synced databases.
        assert!(scan(&SyncState::off()).complete());
        let state = synced_database_state(true);
        assert_eq!(scan(&state).reach, DatabaseReach::Unavailable);

        // A folder that is gone is still named, so its databases are not taken for those of the
        // folder chosen next.
        let db_dir = temp.path().join("databases");
        std::fs::create_dir(&db_dir).unwrap();
        let root = activate_database_root(&authority, &db_dir);
        std::fs::remove_dir(&db_dir).unwrap();
        let gone = scan(&state);
        assert_eq!(gone.reach, DatabaseReach::Unavailable);
        assert_eq!(gone.root, Some(root.path_ref().id.clone()));
        assert!(gone.failure.is_some());
    }

    /// The old copy of a linked database stays in the folder, and every read of it is refused.
    #[cfg(unix)]
    #[test]
    fn a_database_linked_to_a_pgn_file_leaves_the_scan_complete_also_after_a_rename() {
        use crate::db::linked_collections::fixture::{game, Fixture};

        let fixture = Fixture::new();
        let db_dir = fixture.directory.path().join("databases");
        std::fs::create_dir(&db_dir).unwrap();
        for name in ["linked", "plain"] {
            fixture.reference(name, &game(None, "e4 e5", name));
            let leaf = format!("{name}.db3");
            std::fs::copy(fixture.directory.path().join(&leaf), db_dir.join(&leaf)).unwrap();
        }
        let authority = &fixture.state.pgn_path_authority;
        let root = activate_database_root(authority, &db_dir);
        let listing = crate::workspace_commands::list_workspace_databases_blocking(
            authority,
            root,
            &CancellationToken::new(),
        )
        .unwrap();
        let linked = listing
            .entries
            .into_iter()
            .find(|entry| entry.filename.starts_with("linked"))
            .unwrap();
        fixture.link(linked.handle);

        let scanned_databases = || {
            let result = scan_workspace_blocking(
                authority,
                &fixture.state.workspace_mutation,
                &fixture.workspace,
                &fixture.state.database_repository,
                true,
                ScanReadPolicy::CheapInfoOnly,
                &HashMap::new(),
                &CancellationToken::new(),
            )
            .unwrap();
            let databases: Vec<Vec<OsString>> = result
                .candidates
                .iter()
                .filter(|candidate| candidate.source == SyncSource::Database)
                .map(|candidate| candidate.locator.clone())
                .collect();
            (result.databases.reach, databases)
        };
        let only_plain = (
            DatabaseReach::Complete,
            vec![vec![OsString::from("plain.db3")]],
        );
        assert_eq!(scanned_databases(), only_plain);
        std::fs::rename(db_dir.join("linked.db3"), db_dir.join("renamed.db3")).unwrap();
        assert_eq!(scanned_databases(), only_plain);
    }

    #[test]
    fn a_new_deferred_candidate_gets_no_entry() {
        let mut state = SyncState::off();
        let mut deferred_db = cand("db-1", "busy.db3", None);
        deferred_db.source = SyncSource::Database;
        deferred_db.handle = LibrarySyncHandle::Database(DatabaseHandle::new(PathRef {
            id: "db-1".to_owned(),
        }));
        deferred_db.deferred = true;

        let matched = match_candidates_to_entries(
            &[deferred_db],
            &mut state,
            Some(&[]),
            true,
            &database_scan(true),
            true,
            true,
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
            &HashSet::new(),
        );
        assert_eq!(matched, vec![None]);
        assert!(
            state.entries.is_empty(),
            "deferred candidate must not mint a SyncEntry before its gate status is observed"
        );
    }

    #[test]
    fn database_export_gate_outcomes_map_flags_default_unselect_and_survive_skip_export_at_same_revision(
    ) {
        use crate::infra::path_authority::DatabaseRootHandle;
        use diesel::{
            connection::SimpleConnection, sql_query, sql_types::Text, Connection, RunQueryDsl,
            SqliteConnection,
        };

        let (temp, authority, workspace) = setup_workspace(&[]);
        let db_dir = temp.path().join("databases");
        std::fs::create_dir_all(&db_dir).unwrap();

        let init_db = |path: &std::path::Path, title: &str, declared_count: &str| {
            let mut conn = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
            conn.batch_execute(include_str!("../db/create.sql"))
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Version', ?)")
                .bind::<diesel::sql_types::Text, _>(crate::db::TEST_DATABASE_VERSION)
                .execute(&mut conn)
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Description', '')")
                .execute(&mut conn)
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Title', ?)")
                .bind::<Text, _>(title)
                .execute(&mut conn)
                .unwrap();
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('GameCount', ?)")
                .bind::<Text, _>(declared_count)
                .execute(&mut conn)
                .unwrap();
            conn
        };

        // 1. Stale GameCount = 1 with 0 Games rows -> Eligible cheap-info, Empty bounded export.
        drop(init_db(&db_dir.join("stale_empty.db3"), "Stale Empty", "1"));

        // 2. Stale GameCount = 10 with 5001 Games rows -> Eligible cheap-info, TooManyGames export.
        {
            let mut conn = init_db(&db_dir.join("stale_overcap.db3"), "Stale Overcap", "10");
            conn.batch_execute("BEGIN IMMEDIATE;").unwrap();
            for i in 0..=LIBRARY_MAX_GAMES {
                sql_query(
                    "INSERT INTO Games (EventID, SiteID, Date, Round, WhiteID, BlackID, WhiteMaterial, BlackMaterial, Result, Moves, PlyCount) \
                     VALUES (0, 0, '2026.01.01', ?, 0, 0, 0, 0, '*', X'', 0)",
                )
                .bind::<Text, _>((i + 1).to_string())
                .execute(&mut conn)
                .unwrap();
            }
            conn.batch_execute("COMMIT;").unwrap();
        }

        // 3. 100 games referencing one 64 KiB Event name -> Eligible cheap-info, TooLarge export.
        {
            let mut conn = init_db(&db_dir.join("too_large.db3"), "Too Large DB", "100");
            let big_event = "E".repeat(64 * 1024);
            sql_query("INSERT INTO Events (ID, Name) VALUES (1, ?)")
                .bind::<Text, _>(&big_event)
                .execute(&mut conn)
                .unwrap();
            conn.batch_execute("BEGIN IMMEDIATE;").unwrap();
            for i in 0..100usize {
                sql_query(
                    "INSERT INTO Games (EventID, SiteID, Date, Round, WhiteID, BlackID, WhiteMaterial, BlackMaterial, Result, Moves, PlyCount) \
                     VALUES (1, 0, '2026.01.01', ?, 0, 0, 0, 0, '*', X'', 0)",
                )
                .bind::<Text, _>((i + 1).to_string())
                .execute(&mut conn)
                .unwrap();
            }
            conn.batch_execute("COMMIT;").unwrap();
        }

        authority
            .with_mut(|pa| {
                let grant = pa
                    .grant_dialog_operations(
                        &db_dir,
                        "Databases",
                        PathClass::BoundedDialogGrant,
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseMutate,
                        ],
                        Duration::from_secs(60),
                        1,
                    )
                    .unwrap();
                let committed = pa
                    .promote_dialog(
                        &grant,
                        PathClass::PersistentCustomRoot,
                        "Databases",
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseMutate,
                        ],
                    )
                    .unwrap();
                let root = DatabaseRootHandle::new(committed.id);
                pa.set_active_database_root(&root).unwrap();
            })
            .unwrap();

        let workspace_mutation = Mutex::new(());
        let db_repo = DatabaseRepository::default();
        let empty_handles = HashSet::new();
        let empty_locators = HashSet::new();
        let token = CancellationToken::new();

        let first = scan_workspace_blocking(
            &authority,
            &workspace_mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::SelectedOrDefault {
                entries: &BTreeMap::new(),
                pending_deselected_handles: &empty_handles,
                pending_deselected_locators: &empty_locators,
            },
            &HashMap::new(),
            &token,
        )
        .unwrap();

        fn by_name<'a>(scan: &'a ScanResult, name: &str) -> &'a ScannedCandidate {
            scan.candidates
                .iter()
                .find(|c| c.name == name)
                .unwrap_or_else(|| panic!("missing candidate {name}"))
        }

        let c_empty = by_name(&first, "Stale Empty");
        assert!(c_empty.empty && !c_empty.too_many_games && !c_empty.oversized);
        assert!(!c_empty.default_selected());

        let c_overcap = by_name(&first, "Stale Overcap");
        assert!(c_overcap.too_many_games && !c_overcap.empty && !c_overcap.oversized);
        assert!(!c_overcap.default_selected());

        let c_large = by_name(&first, "Too Large DB");
        assert!(c_large.oversized && !c_large.empty && !c_large.too_many_games);
        assert!(!c_large.default_selected());

        let mut state = SyncState::off();
        let matched = match_candidates_to_entries(
            &first.candidates,
            &mut state,
            Some(&[]),
            true,
            &database_scan(true),
            true,
            true,
            &empty_handles,
            &empty_locators,
            &empty_handles,
            &empty_locators,
        );
        assert_eq!(matched.len(), 3);
        assert!(
            state.entries.values().all(|e| !e.selected),
            "all export-gate-failing databases must mint selected=false"
        );

        // Second scan at the same revision with entry.selected=false (skip-export):
        // cached outcomes must reapply the flags and preserve fingerprints without re-exporting.
        let second = scan_workspace_blocking(
            &authority,
            &workspace_mutation,
            &workspace,
            &db_repo,
            true,
            ScanReadPolicy::SelectedOrDefault {
                entries: &state.entries,
                pending_deselected_handles: &empty_handles,
                pending_deselected_locators: &empty_locators,
            },
            &first.updated_hash_cache,
            &token,
        )
        .unwrap();

        assert!(by_name(&second, "Stale Empty").empty);
        assert!(by_name(&second, "Stale Overcap").too_many_games);
        assert!(by_name(&second, "Too Large DB").oversized);
        assert_eq!(second.fingerprints(), first.fingerprints());
        assert_eq!(second.updated_hash_cache, first.updated_hash_cache);
    }

    #[test]
    fn adopt_post_export_cache_revision_requires_same_object_and_data_revision() {
        let base_time = std::time::UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        let pre = DatabaseIdentity {
            data_revision: 7,
            object: (42, 99),
            length: 4096,
            modified: base_time,
        };

        // DELETE->WAL settlement changes length and/or modified without changing object or
        // data_revision, so the post-export revision must be adopted.
        let settled = DatabaseIdentity {
            data_revision: 7,
            object: (42, 99),
            length: 8192,
            modified: base_time + Duration::from_secs(5),
        };
        assert_eq!(
            adopt_post_export_cache_revision(&pre, &settled),
            Some(database_revision_string(&settled)),
            "same object and data_revision must adopt settled post-export revision"
        );

        // Concurrent WAL write bumped Info.DataRevision: must refuse cache adoption.
        let bumped_rev = DatabaseIdentity {
            data_revision: 8,
            object: (42, 99),
            length: 4096,
            modified: base_time,
        };
        assert_eq!(
            adopt_post_export_cache_revision(&pre, &bumped_rev),
            None,
            "different data_revision must refuse post-export cache adoption"
        );

        // Concurrent file replacement changed object identity: must refuse cache adoption.
        let replaced_obj = DatabaseIdentity {
            data_revision: 7,
            object: (42, 100),
            length: 4096,
            modified: base_time,
        };
        assert_eq!(
            adopt_post_export_cache_revision(&pre, &replaced_obj),
            None,
            "different object must refuse post-export cache adoption"
        );
    }

    const ACCOUNT: &str = "acct-1";

    fn folder(id: &str) -> FileWorkspaceHandle {
        FileWorkspaceHandle::new(PathRef { id: id.to_owned() })
    }

    /// `club.pgn` was synced in folder `ws-1` when sync was turned off with "keep"; it is on
    /// again in `now`.
    fn turned_on_again(now: &str, selected_before: bool) -> SyncState {
        let mut before = synced_file_state(selected_before);
        before.account_id = Some(ACCOUNT.into());
        before.workspace = Some(folder("ws-1"));
        let mut state = SyncState::off();
        state.account_id = Some(ACCOUNT.into());
        state.workspace = Some(folder(now));
        state.kept = before.into_kept();
        state
    }

    fn match_with_unticked(
        state: &mut SyncState,
        candidates: &[ScannedCandidate],
        rows: &[StudioLibraryFile],
        files_complete: bool,
        unticked: &[&str],
    ) -> Vec<Option<String>> {
        let none_h = HashSet::new();
        let none_l = HashSet::new();
        let unticked = unticked
            .iter()
            .map(|locator| vec![OsString::from(locator)])
            .collect();
        match_candidates_to_entries(
            candidates,
            state,
            Some(rows),
            files_complete,
            &scan_of("root-a", DatabaseReach::Complete),
            true,
            true,
            &none_h,
            &unticked,
            &none_h,
            &none_l,
        )
    }

    #[test]
    fn a_kept_file_resumes_its_website_row_by_place_in_the_same_folder_or_by_content() {
        for (now, locator, sha, resumed) in [
            ("ws-1", "club.pgn", "edited", true),
            ("ws-1", "renamed.pgn", "sha-1", true),
            ("ws-2", "club.pgn", "sha-1", true),
            ("ws-2", "club.pgn", "unrelated", false),
            ("ws-1", "renamed.pgn", "edited", false),
        ] {
            let mut state = turned_on_again(now, true);
            // The website has a newer version, so that the content pass finds nothing.
            let mut row = website_row(DB_ID);
            row.version = 2;
            row.content_sha256 = Some("newer".into());
            let file = cand("h", locator, Some(sha));
            let matched = match_with_unticked(&mut state, &[file], &[row], true, &[]);
            let id = matched[0].as_deref().unwrap();
            assert_eq!(id == DB_ID, resumed, "{now} {locator} {sha}");
            let base = state.entries[id].base.as_ref();
            assert_eq!(base.map(|b| b.server_version), resumed.then_some(1));
            assert!(state.entries[id].selected);
            assert_eq!(state.kept, None);
        }
    }

    #[test]
    fn a_kept_row_is_not_resumed_for_an_unticked_file_another_account_or_a_missing_row() {
        let edited = [cand("h", "club.pgn", Some("edited"))];
        let row = [website_row(DB_ID)];

        let mut state = turned_on_again("ws-1", true);
        let matched = match_with_unticked(&mut state, &edited, &row, true, &["club.pgn"]);
        let id = matched[0].as_deref().unwrap();
        assert_ne!(id, DB_ID);
        assert!(!state.entries[id].selected);

        // Unticked before: its removal from the website may be on record.
        let mut state = turned_on_again("ws-1", false);
        let matched = match_with_unticked(&mut state, &edited, &row, true, &[]);
        assert_ne!(matched[0].as_deref(), Some(DB_ID));

        let mut state = turned_on_again("ws-1", true);
        state.account_id = Some("acct-2".into());
        let matched = match_with_unticked(&mut state, &edited, &row, true, &[]);
        assert_ne!(matched[0].as_deref(), Some(DB_ID));

        let mut state = turned_on_again("ws-1", true);
        let matched = match_with_unticked(&mut state, &edited, &[], true, &[]);
        assert_ne!(matched[0].as_deref(), Some(DB_ID));
    }

    #[test]
    fn kept_hints_wait_for_a_complete_scan_and_never_become_missing_files() {
        let row = [website_row(DB_ID)];
        let mut state = turned_on_again("ws-1", true);
        match_with_unticked(&mut state, &[], &row, false, &[]);
        assert!(state.kept.is_some());
        match_with_unticked(&mut state, &[], &row, true, &[]);
        assert_eq!(state.kept, None);
        assert!(state.entries.is_empty());
    }

    #[test]
    fn an_unticked_file_is_never_linked_to_a_website_file_with_its_content() {
        let file = [cand("h", "club.pgn", Some("sha-1"))];
        let row = [website_row(DB_ID)];
        for unticked in [true, false] {
            let mut state = SyncState::off();
            let list: &[&str] = if unticked { &["club.pgn"] } else { &[] };
            let matched = match_with_unticked(&mut state, &file, &row, true, list);
            assert_eq!(matched[0].as_deref() == Some(DB_ID), !unticked);
            assert_eq!(state.entries.values().next().unwrap().selected, !unticked);
        }
    }

    fn named_row(id: &str, source: Option<LibrarySource>) -> StudioLibraryFile {
        StudioLibraryFile {
            source,
            content_sha256: Some("theirs".into()),
            ..website_row(id)
        }
    }

    #[test]
    fn a_ticked_file_is_linked_by_name_only_where_the_name_says_which_file_is_meant() {
        let file = || cand("h-1", "club.pgn", Some("mine"));
        let mut copy = cand("h-2", "club.pgn", Some("mine-2"));
        copy.locator = vec![OsString::from("sub"), OsString::from("club.pgn")];
        let mut unread = file();
        unread.content_sha256 = None;
        unread.unreadable = true;
        let row = || named_row(DB_ID, Some(LibrarySource::File));
        let second = named_row(
            "55555555-5555-4555-8555-555555555555",
            Some(LibrarySource::File),
        );
        let database = database_cand("h-db", "club.db3", None);

        let unticked: &[&str] = &["club.pgn"];
        for (case, candidates, rows, unticked, linked) in [
            ("one of each", vec![file()], vec![row()], &[][..], true),
            // A database of that name is something else.
            ("a database", vec![file(), database], vec![row()], &[], true),
            ("two here", vec![file(), copy], vec![row()], &[], false),
            ("two there", vec![file()], vec![row(), second], &[], false),
            ("unticked", vec![file()], vec![row()], unticked, false),
            ("unread", vec![unread], vec![row()], &[], false),
            (
                "unknown source",
                vec![file()],
                vec![named_row(DB_ID, None)],
                &[],
                false,
            ),
            (
                "other source",
                vec![file()],
                vec![named_row(DB_ID, Some(LibrarySource::Database))],
                &[],
                false,
            ),
        ] {
            let mut state = SyncState::off();
            let matched = match_with_unticked(&mut state, &candidates, &rows, true, unticked);
            let entry = &state.entries[matched[0].as_deref().unwrap()];
            assert_eq!(matched[0].as_deref() == Some(DB_ID), linked, "{case}");
            assert_eq!(entry.name_linked, linked, "{case}");
            assert_eq!(entry.base, None, "{case}");
        }

        // The same bytes are the same file: nothing to ask.
        let mut state = SyncState::off();
        let same = cand("h", "club.pgn", Some("theirs"));
        match_with_unticked(&mut state, &[same], &[row()], true, &[]);
        assert!(!state.entries[DB_ID].name_linked);
        assert!(state.entries[DB_ID].base.is_some());
    }

    #[test]
    fn a_name_link_ends_with_its_website_file_and_with_its_local_file() {
        let file = [cand("h", "club.pgn", Some("mine"))];
        let row = [named_row(DB_ID, Some(LibrarySource::File))];
        let mut linked = SyncState::off();
        match_with_unticked(&mut linked, &file, &row, true, &[]);
        assert!(linked.entries[DB_ID].name_linked);

        let mut state = linked.clone();
        let matched = match_with_unticked(&mut state, &file, &[], true, &[]);
        let id = matched[0].as_deref().unwrap();
        assert_ne!(id, DB_ID);
        assert_eq!(state.entries.len(), 1);
        assert!(state.entries[id].selected && !state.entries[id].name_linked);

        let mut state = linked;
        for _ in 0..ABSENCE_DELETE_THRESHOLD {
            match_with_unticked(&mut state, &[], &row, true, &[]);
        }
        assert!(state.entries.is_empty());
    }

    #[test]
    fn a_name_linked_database_is_no_copy_to_ask_about_in_another_folder() {
        let mut state = synced_database_state(true);
        assert!(matches!(
            change_in(&state, "root-b", &[]),
            DatabaseFolderChange::Ask(_)
        ));
        state.entries.get_mut(DB_ID).unwrap().name_linked = true;
        assert_eq!(
            change_in(&state, "root-b", &[]),
            DatabaseFolderChange::Follow
        );
    }

    #[test]
    fn a_ticked_file_that_never_reached_the_website_joins_a_file_sent_meanwhile() {
        let file = [cand("h", "club.pgn", Some("mine"))];
        let same = StudioLibraryFile {
            content_sha256: Some("mine".into()),
            ..website_row(DB_ID)
        };
        let named = named_row(DB_ID, Some(LibrarySource::File));
        for (row, by_name) in [(same, false), (named, true)] {
            for ticked in [true, false] {
                // Unticked at first, when the website was empty.
                let mut state = SyncState::off();
                let first = match_with_unticked(&mut state, &file, &[], true, &["club.pgn"]);
                let own_id = first[0].clone().unwrap();
                state.entries.get_mut(&own_id).unwrap().selected = ticked;
                let rows = std::slice::from_ref(&row);
                let matched = match_with_unticked(&mut state, &file, rows, true, &[]);
                assert_eq!(state.entries.len(), 1);
                let id = matched[0].as_deref().unwrap();
                assert_eq!(id, if ticked { DB_ID } else { own_id.as_str() });
                assert_eq!(state.entries[id].name_linked, ticked && by_name);
                assert_eq!(state.entries[id].base.is_some(), ticked && !by_name);
                assert_eq!(state.entries[id].selected, ticked);
            }
        }

        // One that was on the website keeps its id: its copy was removed there.
        let mut state = synced_file_state(true);
        let row = named_row(
            "55555555-5555-4555-8555-555555555555",
            Some(LibrarySource::File),
        );
        let matched = match_with_unticked(&mut state, &file, &[row], true, &[]);
        assert_eq!(matched[0].as_deref(), Some(DB_ID));
    }

    #[test]
    fn a_website_file_waiting_for_removal_is_neither_resumed_nor_linked_by_name() {
        let file = [cand("h", "club.pgn", Some("mine"))];
        let row = [named_row(DB_ID, Some(LibrarySource::File))];
        let mut state = turned_on_again("ws-1", true);
        state.pending_removals.insert(DB_ID.into());
        let matched = match_with_unticked(&mut state, &file, &row, true, &[]);
        assert_ne!(matched[0].as_deref(), Some(DB_ID));

        // Nor is one that another item here holds.
        let mut state = synced_database_state(true);
        let database = database_cand("h-db", "club.db3", Some("sha-1"));
        let both = [database, file[0].clone()];
        let matched = match_with_unticked(&mut state, &both, &row, true, &[]);
        assert_eq!(matched[0].as_deref(), Some(DB_ID));
        assert_ne!(matched[1].as_deref(), Some(DB_ID));
    }

    #[test]
    fn a_kept_database_resumes_by_place_in_its_own_folder_and_waits_for_a_complete_database_scan() {
        let kept_in = |root: &str| {
            let mut before = synced_database_state(true);
            before.account_id = Some(ACCOUNT.into());
            before.databases_root = Some(root.into());
            let mut state = SyncState::off();
            state.account_id = Some(ACCOUNT.into());
            state.kept = before.into_kept();
            state
        };
        let none_h = HashSet::new();
        let none_l = HashSet::new();
        let run = |state: &mut SyncState, candidates: &[ScannedCandidate], reach| {
            match_candidates_to_entries(
                candidates,
                state,
                Some(&[website_row(DB_ID)]),
                true,
                &scan_of("root-a", reach),
                true,
                true,
                &none_h,
                &none_l,
                &none_h,
                &none_l,
            )
        };
        let edited = [database_cand("h", "club.db3", Some("edited"))];
        for (root, resumed) in [("root-a", true), ("root-b", false)] {
            let mut state = kept_in(root);
            let matched = run(&mut state, &edited, DatabaseReach::Complete);
            assert_eq!(matched[0].as_deref() == Some(DB_ID), resumed, "{root}");
        }
        // In use at the first run: its entry is back already, so it is not a new one later.
        let mut in_use = edited.clone();
        in_use[0].content_sha256 = None;
        in_use[0].deferred = true;
        let mut state = kept_in("root-a");
        let matched = run(&mut state, &in_use, DatabaseReach::Complete);
        assert_eq!(matched[0].as_deref(), Some(DB_ID));

        let mut state = kept_in("root-a");
        run(&mut state, &[], DatabaseReach::Busy);
        assert!(
            state.kept.is_some(),
            "the files are read, the databases not"
        );
        run(&mut state, &[], DatabaseReach::Complete);
        assert_eq!(state.kept, None);
    }

    #[test]
    fn linking_to_website_files_never_grows_the_state_past_its_limit() {
        for by_name in [false, true] {
            let mut state = SyncState::off();
            let known = cand("known", "known.pgn", Some("known"));
            for n in 1..MAX_STATE_ENTRIES {
                let mut entry = SyncEntry::found(&known, true);
                entry.handle = None;
                entry.locator = vec![OsString::from(format!("{n}.pgn"))];
                entry.last_content_sha256 = None;
                let id = format!("11111111-1111-4111-8111-{n:012}");
                state.entries.insert(id, entry);
            }
            let files = ["a", "b"].map(|name| cand(name, &format!("{name}.pgn"), Some(name)));
            let rows = ["a", "b"].map(|name| StudioLibraryFile {
                studio_file_id: format!("{}-0000-4000-8000-000000000000", name.repeat(8)),
                name: name.into(),
                content_sha256: Some(if by_name { "theirs" } else { name }.into()),
                source: Some(LibrarySource::File),
                ..website_row(DB_ID)
            });
            let matched = match_with_unticked(&mut state, &files, &rows, false, &[]);
            assert_eq!(matched.iter().flatten().count(), 1);
            assert_eq!(state.entries.len(), MAX_STATE_ENTRIES);

            // Moving an entry to a website file needs no room.
            let own_id = matched.into_iter().flatten().next().unwrap();
            let entry = state.entries.get_mut(&own_id).unwrap();
            entry.base = None;
            entry.name_linked = false;
            let mut row = rows[0].clone();
            row.studio_file_id = DB_ID.into();
            let matched = match_with_unticked(&mut state, &files[..1], &[row], false, &[]);
            assert_eq!(matched[0].as_deref(), Some(DB_ID));
            assert_eq!(state.entries.len(), MAX_STATE_ENTRIES);
        }
    }

    #[test]
    fn an_open_name_link_stays_when_another_website_file_has_the_same_content() {
        let file = [cand("h", "club.pgn", Some("mine"))];
        let linked = named_row(DB_ID, Some(LibrarySource::File));
        let same_content = StudioLibraryFile {
            name: "other".into(),
            content_sha256: Some("mine".into()),
            ..website_row("55555555-5555-4555-8555-555555555555")
        };
        let mut state = SyncState::off();
        match_with_unticked(&mut state, &file, std::slice::from_ref(&linked), true, &[]);
        let matched = match_with_unticked(&mut state, &file, &[linked, same_content], true, &[]);
        assert_eq!(matched[0].as_deref(), Some(DB_ID));
        assert!(state.entries[DB_ID].name_linked);
    }
}
