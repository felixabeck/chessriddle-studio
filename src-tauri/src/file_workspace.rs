//! Native PGN collection management.
//!
//! This is deliberately the only layer that knows collection filenames. The renderer receives
//! opaque [`FileWorkspaceHandle`] values plus safe display metadata; it never receives an OS
//! path or sends one back for a PGN operation.

use crate::infra::path_authority::Place;
use crate::{
    error::{CommittedRemoval, Error, ErrorCategory},
    infra::blocking::BLOCKING_GATEWAY,
    infra::cancellable_lock::lock_std_cancellable,
    infra::path_authority::{
        equivalent_sibling_leaves, fold_leaf_name_for_collision,
        workspace_sidecar_leaf as sidecar_leaf, AppDataDir, DefaultDatabaseFolder,
        DefaultDirLookups, FileWorkspaceDescriptor, FileWorkspaceHandle, FolderStatus,
        IdentityBinding, NativePath, PathAuthority, PathClass, PathOperation, PathRef,
        SharedPathAuthority, WorkspaceMutationTarget, WorkspaceRemovalStatus,
        PICKER_DIALOG_GRANT_TTL,
    },
    pgn, AppState,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tokio_util::sync::CancellationToken;

use crate::infra::fs::DirectoryEntryKind;
use crate::infra::fs::{
    check_directory_listing_bound, DirectoryEntry, NewEntryAccess, RegularFileAccess,
    MAX_DIRECTORY_LISTING_ENTRIES,
};
use crate::infra::path_authority::CommitDurability;
use crate::infra::path_authority::{CapabilityDirectory, PreparedEntry};
use std::ffi::OsStr;

mod listing;
pub use listing::*;
mod trash;
pub use trash::*;

pub(crate) fn workspace_locator_exists(
    authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    locator: &[std::ffi::OsString],
) -> Result<bool, Error> {
    let root = directory_target(authority, workspace)?;
    let Some((leaf, parents)) = locator.split_last() else {
        return Err(Error::StaleGame);
    };
    let result = (|| {
        let mut directory = root.directory()?.try_clone()?;
        for parent in parents {
            crate::infra::fs::single_leaf(parent)?;
            directory = crate::infra::fs::open_directory_at(&directory, parent, true)?;
        }
        crate::infra::fs::single_leaf(leaf)?;
        crate::infra::fs::entry_identity_at(&directory, leaf, false)?;
        Ok::<_, Error>(())
    })();
    match result {
        Ok(()) => Ok(true),
        Err(error) if error.is_missing_entry() => Ok(false),
        Err(error) => Err(error),
    }
}
const MAX_WORKSPACE_METADATA_BYTES: usize = 1024 * 1024;
const METADATA_LIMIT_MESSAGE: &str = "PGN metadata exceeds the supported size limit";

#[cfg(test)]
std::thread_local! {
    static ROOT_FAILURE_POST_WALK_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceEntryKind {
    File,
    Directory,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum WorkspaceFileType {
    Repertoire,
    Game,
    Tournament,
    Puzzle,
    Other,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceMetadata {
    #[serde(rename = "type")]
    pub file_type: WorkspaceFileType,
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WorkspaceFileContent {
    Text {
        pgn: String,
    },
    Copy {
        source: FileWorkspaceHandle,
        revision: String,
    },
    Games {
        pgns: Vec<String>,
    },
}

/// What a newly created workspace file is filled with.
pub enum CreatedFileContent {
    /// Content the renderer asked for.
    Request(WorkspaceFileContent),
    /// A stream the backend owns, such as a version copied back by "Restore as copy".
    Stream {
        source: crate::infra::inode_ownership::OwnedFile,
        size: u64,
    },
}

impl Default for WorkspaceMetadata {
    fn default() -> Self {
        Self {
            file_type: WorkspaceFileType::Other,
            tags: vec![],
        }
    }
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub handle: FileWorkspaceHandle,
    pub kind: WorkspaceEntryKind,
    pub name: String,
    pub children: Vec<WorkspaceEntry>,
    pub metadata: Option<WorkspaceMetadata>,
    pub read_error: Option<ErrorCategory>,
    pub game_count: Option<i32>,
    pub last_modified: i64,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceUnread {
    pub name: String,
    pub kind: Option<WorkspaceEntryKind>,
    pub category: ErrorCategory,
    pub parent: Option<FileWorkspaceHandle>,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceListing {
    pub entries: Vec<WorkspaceEntry>,
    pub unread: Vec<WorkspaceUnread>,
}

fn validate_name(name: &str) -> Result<&str, Error> {
    let name = name.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name == TRASH_DIRECTORY
        || name.contains(['/', '\\', '\0'])
        || name.ends_with(".info")
    {
        return Err(Error::InvalidInput("invalid workspace basename".into()));
    }
    // On NTFS a colon opens an alternate data stream on ANOTHER file: `existing.pgn:secret`
    // reaches the filesystem as a stream of `existing.pgn`, and `pgn_name` only appends `.pgn`
    // to it. The check is Windows-only because a colon is a legal filename byte on unix and
    // rejecting it unconditionally would change the Linux invoke contract; the same precedent
    // governs `validate_components`' `#[cfg(unix)]` separator-and-NUL check.
    #[cfg(windows)]
    if name.contains(':') {
        return Err(Error::InvalidInput("invalid workspace basename".into()));
    }
    Ok(name)
}

pub fn pgn_name(name: &str) -> Result<String, Error> {
    let name = validate_name(name)?;
    Ok(if name.to_ascii_lowercase().ends_with(".pgn") {
        name.to_string()
    } else {
        format!("{name}.pgn")
    })
}

fn is_admitted_pgn_leaf(leaf: &OsStr) -> bool {
    leaf.to_string_lossy()
        .to_ascii_lowercase()
        .ends_with(".pgn")
}

fn refuse_workspace_composition_variant(
    directory: &fs::File,
    leaf: &OsStr,
    ignored: Option<&OsStr>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    if equivalent_sibling_leaves(directory, leaf, cancellation)?
        .iter()
        .any(|entry| entry.name != leaf && Some(entry.name.as_os_str()) != ignored)
    {
        return Err(Error::Conflict(
            crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
        ));
    }
    Ok(())
}

/// The sidecar address is not injective across admitted PGNs. This is the one test for sharing it.
fn sibling_pgn_shares_sidecar(
    directory: &fs::File,
    pgn_leaf: &OsStr,
    also_ignored: Option<&OsStr>,
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    let info_leaf = sidecar_leaf(pgn_leaf)?;
    let entries = crate::infra::fs::read_directory_entries_at(
        directory,
        cancellation,
        Some(MAX_DIRECTORY_LISTING_ENTRIES),
        &mut |name| {
            name != pgn_leaf
                && Some(name) != also_ignored
                && is_admitted_pgn_leaf(name)
                && sidecar_leaf(name).is_ok_and(|leaf| leaf == info_leaf)
        },
    )?;
    Ok(entries
        .iter()
        .any(|entry| entry.kind == DirectoryEntryKind::RegularFile))
}

#[cfg(all(test, unix))]
fn info_path(pgn: &Path) -> Result<PathBuf, Error> {
    let leaf = pgn
        .file_name()
        .ok_or_else(|| Error::InvalidInput("PGN has no filename".into()))?;
    Ok(pgn.with_file_name(sidecar_leaf(leaf)?))
}

fn serialize_metadata(metadata: &WorkspaceMetadata) -> Result<Vec<u8>, Error> {
    let bytes =
        serde_json::to_vec(metadata).map_err(|error| Error::InvalidInput(error.to_string()))?;
    if bytes.len() > MAX_WORKSPACE_METADATA_BYTES {
        return Err(Error::ResourceLimit(METADATA_LIMIT_MESSAGE.into()));
    }
    Ok(bytes)
}

pub(crate) fn metadata_from(
    directory: &CapabilityDirectory,
    pgn: &DirectoryEntry,
) -> Result<WorkspaceMetadata, Error> {
    let mut sidecar = directory.open_metadata_sidecar(pgn)?;
    let Some(sidecar) = sidecar.as_mut() else {
        return Ok(WorkspaceMetadata::default());
    };
    read_metadata(sidecar)
}

fn read_metadata(
    sidecar: &mut crate::infra::inode_ownership::OwnedFile,
) -> Result<WorkspaceMetadata, Error> {
    let declared = sidecar.metadata()?.len();
    let bytes = crate::infra::fs::read_bounded_bytes(
        sidecar,
        declared,
        MAX_WORKSPACE_METADATA_BYTES,
        METADATA_LIMIT_MESSAGE,
        || Ok(()),
    )?;
    serde_json::from_slice(&bytes).map_err(|error| {
        log::warn!("invalid PGN metadata: {error}");
        Error::InvalidInput("invalid PGN metadata".into())
    })
}

/// Complete an interrupted publication without replacing any existing sidecar.
/// The caller must establish its durable creation owner before invoking this primitive.
pub(crate) fn create_missing_workspace_file_metadata(
    authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    entry: &FileWorkspaceHandle,
    metadata: WorkspaceMetadata,
    cancellation: &CancellationToken,
) -> Result<WorkspaceMetadata, Error> {
    let root = directory_target(authority, workspace)?;
    let source = mutation_target(authority, entry)?;
    ensure_registered_descendant(&root, &source)?;
    if source.is_dir {
        return Err(Error::InvalidInput("workspace entry must be a file".into()));
    }
    let confirm = || {
        crate::infra::fs::assert_entry_identity(
            &source.parent,
            &source.leaf,
            source.identity,
            false,
        )?;
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        Ok(())
    };
    confirm()?;
    let info_leaf = sidecar_leaf(&source.leaf)?;
    match crate::infra::fs::open_regular_at(&source.parent, &info_leaf, RegularFileAccess::ReadOnly)
    {
        Ok(mut sidecar) => {
            let metadata = read_metadata(&mut sidecar)?;
            confirm()?;
            return Ok(metadata);
        }
        Err(error) if error.is_missing_entry() => {}
        Err(error) => return Err(error),
    }
    let bytes = serialize_metadata(&metadata)?;
    let installed = crate::infra::fs::atomic_create_at_identified_with_precommit(
        &source.parent,
        &info_leaf,
        crate::infra::fs::NewEntryAccess::LikeSibling(&source.leaf),
        confirm,
        |file| {
            use std::io::Write;
            file.write_all(&bytes).map_err(Error::from)
        },
    )?;
    if let Some(stage) = durability_uncertainty(
        installed.outcome,
        crate::error::DurabilityStage::WorkspaceSidecarCreation,
    ) {
        return Err(Error::CommittedDurabilityUncertain(stage));
    }
    Ok(metadata)
}

/// The listed modification time, in Unix seconds, exactly as the enumerator reported it.
///
/// A pre-1970 timestamp is legitimately negative on both platforms: unix `st_mtime` is signed,
/// and the Windows `LastWriteTime` FILETIME converts below the epoch through
/// `filetime_to_unix_seconds`, which `windows_filetime_ticks_become_unix_seconds` asserts. The
/// renderer reads `WorkspaceEntry.lastModified` as a plain number of Unix seconds and renders a
/// negative one as the date it is, so rejecting it here failed the *whole* workspace listing over
/// one old file rather than listing it.
fn listed_mtime(entry: &DirectoryEntry) -> i64 {
    entry.modified_seconds
}

fn workspace_root(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
) -> Result<PathBuf, Error> {
    pgn_path_authority.with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
        authority.workspace_root(workspace, PathOperation::ReadPgn)
    })?
}

/// Locks the Library for one operation on `entries`. They answer first: while a folder does not, the
/// lock stays free for the other Library folders.
pub(crate) fn lock_workspace<'a>(
    authority: &SharedPathAuthority,
    workspace_mutation: &'a Mutex<()>,
    entries: &[&FileWorkspaceHandle],
    cancellation: &CancellationToken,
) -> Result<std::sync::MutexGuard<'a, ()>, Error> {
    let places: Vec<_> = entries
        .iter()
        .map(|entry| Place::Stored(entry.path_ref()))
        .collect();
    authority.with_paths_cancellable(&places, cancellation, |_| ())?;
    lock_std_cancellable(
        workspace_mutation,
        cancellation,
        "workspace mutation lock was poisoned",
    )
}

fn mutation_target(
    pgn_path_authority: &SharedPathAuthority,
    entry: &FileWorkspaceHandle,
) -> Result<WorkspaceMutationTarget, Error> {
    pgn_path_authority.with_paths(&[Place::Stored(entry.path_ref())], |authority| {
        authority.workspace_mutation_target(entry)
    })?
}

/// A directory whose own entry the operation never changes: the root, a creation parent, a move
/// destination. Its parent is opened read-only (f-20261207-06).
fn directory_target(
    pgn_path_authority: &SharedPathAuthority,
    directory: &FileWorkspaceHandle,
) -> Result<WorkspaceMutationTarget, Error> {
    pgn_path_authority.with_paths(&[Place::Stored(directory.path_ref())], |authority| {
        authority.workspace_directory_target(directory)
    })?
}

fn durability_uncertainty(
    outcome: crate::infra::fs::AtomicFileOutcome,
    stage: crate::error::DurabilityStage,
) -> Option<crate::error::DurabilityStage> {
    crate::infra::fs::map_atomic_file_outcome(outcome, stage, |error| {
        log::warn!("{stage} parent sync failed: {error}");
    })
}

fn replace_workspace_file_metadata(
    parent: &fs::File,
    pgn_leaf: &OsStr,
    pgn_identity: (u64, u64),
    metadata_bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<Option<crate::error::DurabilityStage>, Error> {
    let info_leaf = sidecar_leaf(pgn_leaf)?;
    let outcome = crate::infra::fs::atomic_replace_at_with_precommit(
        parent,
        &info_leaf,
        crate::infra::fs::NewEntryAccess::LikeSibling(pgn_leaf),
        || {
            crate::infra::fs::assert_entry_identity(parent, pgn_leaf, pgn_identity, false)?;
            if sibling_pgn_shares_sidecar(parent, pgn_leaf, None, cancellation)? {
                return Err(Error::Conflict(
                    crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
                ));
            }
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            Ok(())
        },
        |file| {
            use std::io::Write;
            file.write_all(metadata_bytes).map_err(Error::from)
        },
    )?;
    Ok(durability_uncertainty(
        outcome,
        crate::error::DurabilityStage::WorkspaceSidecarReplacement,
    ))
}

#[tauri::command]
#[specta::specta]
pub async fn write_workspace_file_metadata(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    metadata: WorkspaceMetadata,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("write_workspace_file_metadata")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    let pgn_repository = state.pgn_repository.clone();
    crate::infra::operations::run_native_operation(
        operation,
        "write_workspace_file_metadata",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let result = write_workspace_file_metadata_blocking(
                        workspace.clone(),
                        entry.clone(),
                        metadata,
                        &pgn_path_authority,
                        &workspace_mutation,
                        token,
                    );
                    finish_committed_workspace_step(result, || {
                        crate::version_history::record_file_metadata(
                            &pgn_repository,
                            &pgn_path_authority,
                            &entry,
                        );
                        reconcile_workspace_collections(&pgn_path_authority, &workspace)
                    })
                })
                .await
        },
    )
    .await
}

pub fn reconcile_workspace_collections(
    authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
) -> Result<(), Error> {
    let Some(collections) = authority.collections()? else {
        return Ok(());
    };
    let token = CancellationToken::new();
    let result = collections
        .discover(authority, workspace, &token)
        .map(|_| ());
    result.map_err(|error| {
        log::warn!(
            "collection reconciliation failed after workspace publication: {}",
            error.diagnostic()
        );
        Error::CommittedDurabilityUncertain(
            crate::error::DurabilityStage::WorkspaceSidecarReplacement,
        )
    })
}

/// A committed uncertainty must finish dependent work. Keep its stage unless a
/// later hard failure takes precedence, recording the other evidence natively.
fn finish_committed_workspace_step(
    result: Result<(), Error>,
    finish: impl FnOnce() -> Result<(), Error>,
) -> Result<(), Error> {
    let first = match result {
        Ok(()) => None,
        Err(Error::CommittedDurabilityUncertain(stage)) => Some(stage),
        Err(error) => return Err(error),
    };
    match (first, finish()) {
        (Some(stage), Ok(())) => Err(Error::CommittedDurabilityUncertain(stage)),
        (Some(stage), Err(Error::CommittedDurabilityUncertain(later))) => {
            log::warn!(
                "workspace completion also has uncertain durability at {later}, keeping {stage}"
            );
            Err(Error::CommittedDurabilityUncertain(stage))
        }
        (Some(stage), Err(error)) => {
            log::warn!(
                "workspace completion failed after uncertainty at {stage}: {}",
                error.diagnostic()
            );
            Err(error)
        }
        (None, result) => result,
    }
}

fn finish_workspace_rename(
    outcome: crate::infra::fs::AtomicFileOutcome,
    finish: impl FnOnce() -> Result<(), Error>,
) -> Result<(), Error> {
    finish_committed_workspace_step(
        crate::infra::fs::require_durable(outcome, crate::error::DurabilityStage::WorkspaceRename),
        finish,
    )
}

pub(crate) fn write_workspace_file_metadata_blocking(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    metadata: WorkspaceMetadata,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let metadata_bytes = serialize_metadata(&metadata)?;
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[&workspace, &entry],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, &workspace)?;
    let source = mutation_target(pgn_path_authority, &entry)?;
    ensure_registered_descendant(&root, &source)?;
    if source.is_dir {
        return Err(Error::InvalidInput("workspace entry must be a file".into()));
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    match replace_workspace_file_metadata(
        &source.parent,
        &source.leaf,
        source.identity,
        &metadata_bytes,
        cancellation,
    )? {
        Some(stage) => Err(Error::CommittedDurabilityUncertain(stage)),
        None => Ok(()),
    }
}

fn join_cleanup(left: Result<(), Error>, right: Result<(), Error>) -> Result<(), Error> {
    match (left, right) {
        (Ok(()), other) => other,
        (Err(first), Ok(())) => Err(first),
        (Err(first), Err(second)) => Err(Error::with_cleanup(first, Err(second))),
    }
}

/// Only objects this call created are removed, each checked against the identity it was created
/// with; a replaced leaf is left in place and reported as a failed cleanup; every removal is
/// attempted. `repository` is passed once a count was attempted, to invalidate any index the count
/// may have cached for this PGN identity; invalidating an absent entry is harmless.
fn rollback_created_workspace_file(
    parent: &fs::File,
    pgn_leaf: &OsStr,
    pgn_identity: (u64, u64),
    sidecar: Option<(&OsStr, (u64, u64))>,
    repository: Option<&pgn::PgnRepository>,
) -> Result<(), Error> {
    let sidecar_cleanup = match sidecar {
        Some((leaf, identity)) => crate::infra::fs::remove_entry_at(parent, leaf, identity, false),
        None => Ok(()),
    };
    let pgn_cleanup = crate::infra::fs::remove_entry_at(parent, pgn_leaf, pgn_identity, false);
    let cache_cleanup = match repository {
        Some(repository) => repository.invalidate(
            &crate::infra::path_authority::PgnSnapshotIdentity::from_pair(pgn_identity),
        ),
        None => Ok(()),
    };
    join_cleanup(join_cleanup(sidecar_cleanup, pgn_cleanup), cache_cleanup)
}

fn unidentified_directory_not_removed() -> Error {
    Error::Conflict("created directory could not be identified and was not removed".into())
}

pub(crate) fn count_installed_workspace_pgn(
    parent: &fs::File,
    leaf: &OsStr,
    identity: (u64, u64),
    repository: &pgn::PgnRepository,
    cancellation: &CancellationToken,
) -> Result<i32, Error> {
    let file = crate::infra::fs::open_regular_at(parent, leaf, RegularFileAccess::ReadOnly)?;
    let snapshot = crate::infra::path_authority::ResolvedPath::pgn_snapshot_from_identified_file(
        file, identity,
    )?;
    pgn::count_pgn_games_core_blocking(snapshot, cancellation, repository)
}

fn ensure_registered_descendant(
    root: &WorkspaceMutationTarget,
    entry: &WorkspaceMutationTarget,
) -> Result<(), Error> {
    entry
        .path()
        .strip_prefix(root.path())
        .map_err(|_| Error::InvalidInput("workspace entry escapes its root".into()))?;
    Ok(())
}

fn workspace_components(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    path: &Path,
) -> Result<Vec<std::ffi::OsString>, Error> {
    let root = workspace_root(pgn_path_authority, workspace)?;
    let relative = path
        .strip_prefix(&root)
        .map_err(|_| Error::InvalidInput("workspace entry escapes its root".into()))?;
    Ok(relative
        .components()
        .map(|component| component.as_os_str().to_os_string())
        .collect())
}

fn register_created_entry(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    path: &Path,
    display_name: String,
    identity: (u64, u64),
    parent_identity: (u64, u64),
    is_dir: bool,
) -> Result<FileWorkspaceHandle, Error> {
    let components = workspace_components(pgn_path_authority, workspace, path)?;
    #[cfg(test)]
    WORKSPACE_CREATED_CHILD_PRE_REGISTER_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
    pgn_path_authority.with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
        authority.register_workspace_child_observed_with_parent(
            workspace,
            &components,
            display_name,
            IdentityBinding::from_pairs(identity, parent_identity),
            is_dir,
            PathOperation::WritePgn,
        )
    })?
}

pub fn map_picker_join(error: tokio::task::JoinError) -> Error {
    if error.is_cancelled() {
        Error::Cancellation
    } else {
        Error::InvalidInput("native picker task failed".into())
    }
}

/// Production seam for `FileDialogBuilder::set_directory`. Production dialogs and the
/// recording picker in tests share this one start-directory application.
pub(crate) trait FolderPickerStart {
    fn with_start_directory(self, path: PathBuf) -> Self;
}

impl<R: tauri::Runtime> FolderPickerStart for tauri_plugin_dialog::FileDialogBuilder<R> {
    fn with_start_directory(self, path: PathBuf) -> Self {
        self.set_directory(path)
    }
}

pub(crate) fn apply_folder_picker_start<B: FolderPickerStart>(
    builder: B,
    start: Option<PathBuf>,
) -> B {
    match start {
        Some(path) => builder.with_start_directory(path),
        None => builder,
    }
}

pub(crate) fn resolve_folder_picker_start<R: tauri::Runtime>(
    authority: &SharedPathAuthority,
    app: &tauri::AppHandle<R>,
    place: Option<Place<'_>>,
    resolve: impl FnOnce(&mut PathAuthority, &DefaultDirLookups<'_>) -> Option<PathBuf>,
) -> Option<PathBuf> {
    authority
        .with_paths(place.as_slice(), |authority| {
            let home = || crate::infra::path_authority::HomeDir::for_app(app);
            let app_data = || AppDataDir::for_app(app);
            resolve(authority, &DefaultDirLookups::new(&home, &app_data))
        })
        .ok()
        .flatten()
}

/// Resolves the picker start directory and applies it to the dialog builder.
pub(crate) fn seed_folder_picker<B: FolderPickerStart, R: tauri::Runtime>(
    builder: B,
    authority: &SharedPathAuthority,
    app: &tauri::AppHandle<R>,
    place: Option<Place<'_>>,
    resolve: impl FnOnce(&mut PathAuthority, &DefaultDirLookups<'_>) -> Option<PathBuf>,
) -> B {
    apply_folder_picker_start(
        builder,
        resolve_folder_picker_start(authority, app, place, resolve),
    )
}

pub(crate) fn open_resolved_folder(
    path: &Path,
    opener: impl FnOnce(&Path) -> Result<(), tauri_plugin_opener::Error>,
) -> Result<(), Error> {
    opener(path).map_err(|error| {
        let error = Error::from(error);
        log::error!("cannot open folder: {}", error.diagnostic());
        error
    })
}

#[cfg(test)]
mod folder_shell_tests;

#[cfg(test)]
pub(crate) fn canonical_shell_path(path: &Path) -> PathBuf {
    crate::infra::path_authority::native_shell_path(&std::fs::canonicalize(path).unwrap())
}

#[cfg(test)]
pub(crate) use crate::infra::path_authority::RELEASE_APP_IDENTIFIER;

#[cfg(test)]
pub(crate) fn idle_default_parents(
    directory: &tempfile::TempDir,
) -> (SharedPathAuthority, PathBuf, PathBuf) {
    let home_path = directory.path().join("home");
    let app_path = directory.path().join("app-data");
    std::fs::create_dir(&home_path).unwrap();
    std::fs::create_dir(&app_path).unwrap();
    (
        SharedPathAuthority::installed(
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap(),
        ),
        home_path,
        app_path,
    )
}

#[cfg(test)]
pub(crate) fn assert_kind_folder_open_path_identity(
    authority: &SharedPathAuthority,
    home_path: &Path,
    app_path: &Path,
    selected: &Path,
    default_kind: crate::infra::path_authority::VisibleDefaultKind,
    open_path: impl Fn(&SharedPathAuthority, &DefaultDirLookups<'_>) -> Option<PathBuf>,
    issue: impl FnOnce(&SharedPathAuthority, PathBuf),
) {
    use crate::infra::path_authority::{ensure_home_owned_default_dir, HomeDir};
    let home = || Ok(HomeDir::for_test(home_path, RELEASE_APP_IDENTIFIER));
    let app_data = || Ok(AppDataDir::for_test(app_path));
    let lookups = DefaultDirLookups::new(&home, &app_data);
    let idle = open_path(authority, &lookups);
    let expected_default = canonical_shell_path(
        ensure_home_owned_default_dir(
            &HomeDir::for_test(home_path, RELEASE_APP_IDENTIFIER),
            default_kind,
        )
        .unwrap()
        .path(),
    );
    assert_eq!(idle.as_deref(), Some(expected_default.as_path()));

    std::fs::create_dir(selected).unwrap();
    issue(authority, selected.to_path_buf());
    let custom = open_path(authority, &lookups);
    assert_eq!(
        custom.as_deref(),
        Some(canonical_shell_path(selected).as_path())
    );

    #[cfg(unix)]
    {
        let displaced = selected.with_file_name(format!(
            "{}-displaced",
            selected.file_name().unwrap().to_string_lossy()
        ));
        std::fs::rename(selected, &displaced).unwrap();
        assert_eq!(open_path(authority, &lookups), None);
        std::fs::create_dir(selected).unwrap();
        assert_eq!(open_path(authority, &lookups), None);
    }
}

#[cfg(all(test, unix))]
type WorkspaceListingConfirmHook = Box<dyn FnMut(&DirectoryEntry)>;

#[cfg(test)]
std::thread_local! {
    static WORKSPACE_LISTING_PRE_REGISTER_HOOK: std::cell::RefCell<Option<Box<dyn FnMut()>>> =
        const { std::cell::RefCell::new(None) };
    static WORKSPACE_CREATED_CHILD_PRE_REGISTER_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static WORKSPACE_REBIND_PRE_REGISTER_HOOK: std::cell::RefCell<Option<WorkspaceRebindHook>> =
        const { std::cell::RefCell::new(None) };
    static WORKSPACE_CREATED_DIRECTORY_PRE_OBSERVE_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static WORKSPACE_CREATED_FILE_POST_WRITE_HOOK: std::cell::RefCell<Option<WorkspaceFileWriteHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
type WorkspaceFileWriteHook =
    Box<dyn FnOnce(&crate::infra::inode_ownership::OwnedFile) -> Result<(), Error>>;

/// Runs `hook` with the identity of the next file this thread creates in a workspace, once its
/// bytes are written and before it has its name and its registry entry.
#[cfg(test)]
pub(crate) fn on_next_created_file(hook: impl FnOnce((u64, u64)) + 'static) {
    WORKSPACE_CREATED_FILE_POST_WRITE_HOOK.with(|slot| {
        *slot.borrow_mut() = Some(Box::new(move |file| {
            hook(crate::infra::path_authority::opened_file_identity(file)?);
            Ok(())
        }));
    });
}

#[cfg(test)]
type WorkspaceRebindHook = Box<dyn FnOnce() -> Result<(), Error>>;

#[cfg(all(test, unix))]
std::thread_local! {
    static WORKSPACE_LISTING_PRE_CONFIRM_HOOK: std::cell::RefCell<Option<WorkspaceListingConfirmHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn set_workspace_listing_pre_register_hook(hook: Option<Box<dyn FnMut()>>) {
    WORKSPACE_LISTING_PRE_REGISTER_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
fn set_workspace_created_child_pre_register_hook(hook: Option<Box<dyn FnOnce()>>) {
    WORKSPACE_CREATED_CHILD_PRE_REGISTER_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(all(test, unix))]
fn set_workspace_rebind_pre_register_hook(hook: Option<Box<dyn FnOnce()>>) {
    WORKSPACE_REBIND_PRE_REGISTER_HOOK.with(|slot| {
        *slot.borrow_mut() = hook.map(|hook| {
            Box::new(move || {
                hook();
                Ok(())
            }) as WorkspaceRebindHook
        });
    });
}

#[cfg(all(test, unix))]
pub(crate) fn set_workspace_listing_pre_confirm_hook(hook: Option<WorkspaceListingConfirmHook>) {
    WORKSPACE_LISTING_PRE_CONFIRM_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

/// Runs `access` on its own thread once the next rename or move on this thread has changed the
/// disk and not yet the registry. The rename goes on when `access` has ended or waits for the
/// workspace mutation lock.
#[cfg(test)]
pub(crate) fn run_in_the_middle_of_the_next_rename<T: Send + 'static>(
    workspace_mutation: &Arc<Mutex<()>>,
    access: impl FnOnce() -> T + Send + 'static,
) -> std::sync::mpsc::Receiver<std::thread::JoinHandle<T>> {
    use std::time::{Duration, Instant};
    let (handle_tx, handle_rx) = std::sync::mpsc::channel();
    let workspace_mutation = Arc::clone(workspace_mutation);
    PAIRED_RENAME_POST_PRIMARY_HOOK.with(|slot| {
        *slot.borrow_mut() = Some(Box::new(move || {
            let waiting =
                crate::infra::cancellable_lock::observe_std_lock_wait(workspace_mutation.as_ref());
            let worker = std::thread::spawn(access);
            let deadline = Instant::now() + Duration::from_secs(10);
            while !worker.is_finished() && waiting.recv_timeout(Duration::from_millis(5)).is_err() {
                assert!(
                    Instant::now() < deadline,
                    "the access neither ends nor waits"
                );
            }
            handle_tx.send(worker).unwrap();
        }));
    });
    handle_rx
}

#[tauri::command]
#[specta::specta]
pub async fn get_file_folder_status(
    app: tauri::AppHandle,
    workspace: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<FolderStatus, Error> {
    let pgn_path_authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "get_file_folder_status",
        move || {
            crate::infra::path_authority::with_app_default_lookups(&app, |lookups| {
                get_file_folder_status_blocking(&pgn_path_authority, &workspace, lookups)
            })
        },
    )
    .await
}

fn get_file_folder_status_blocking(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    lookups: &DefaultDirLookups<'_>,
) -> Result<FolderStatus, Error> {
    pgn_path_authority.with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
        authority.file_folder_status(workspace, lookups)
    })?
}

/// Native get-or-create of the default PGN collection folder. The renderer writer is the
/// only caller that persists the resulting handle.
#[tauri::command]
#[specta::specta]
pub async fn get_default_file_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> Result<FileWorkspaceDescriptor, Error> {
    let pgn_path_authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "get_default_file_workspace",
        move || {
            crate::infra::path_authority::with_app_default_lookups(&app, |lookups| {
                get_default_file_workspace_blocking(&pgn_path_authority, lookups)
            })
        },
    )
    .await
}

fn get_default_file_workspace_blocking(
    pgn_path_authority: &SharedPathAuthority,
    lookups: &DefaultDirLookups<'_>,
) -> Result<FileWorkspaceDescriptor, Error> {
    pgn_path_authority.with_paths_unasked(|authority| {
        let authorized_dir = crate::infra::path_authority::resolve_visible_default_dir(
            lookups,
            crate::infra::path_authority::VisibleDefaultKind::Pgn,
        )
        .map_err(Error::label_root_failure)?;
        let root = authority.get_or_create_file_workspace_root(
            authorized_dir.path(),
            "PGN",
            Some(authorized_dir.identity()),
        )?;
        authority.file_workspace_descriptor(root)
    })?
}

#[tauri::command]
#[specta::specta]
pub async fn open_file_workspace(
    app: tauri::AppHandle,
    workspace: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let pgn_path_authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "open_file_workspace",
        move || {
            open_file_workspace_blocking(&pgn_path_authority, &workspace, |path| {
                crate::infra::system_open::open_path(&app, path)
            })
        },
    )
    .await
}

fn open_file_workspace_blocking(
    pgn_path_authority: &SharedPathAuthority,
    workspace: &FileWorkspaceHandle,
    opener: impl FnOnce(&Path) -> Result<(), tauri_plugin_opener::Error>,
) -> Result<(), Error> {
    let path = pgn_path_authority
        .with_paths(&[Place::Stored(workspace.path_ref())], |authority| {
            authority.file_folder_open_path(workspace)
        })??;
    open_resolved_folder(&path, opener)
}

#[tauri::command]
#[specta::specta]
pub async fn issue_file_workspace(
    app: tauri::AppHandle,
    workspace: Option<FileWorkspaceHandle>,
    state: tauri::State<'_, AppState>,
) -> Result<FileWorkspaceDescriptor, Error> {
    let pgn_path_authority = state.pgn_path_authority.clone();
    let picker_authority = pgn_path_authority.clone();
    let path = tokio::task::spawn_blocking(move || {
        use tauri_plugin_dialog::DialogExt;
        seed_folder_picker(
            app.dialog().file(),
            &picker_authority,
            &app,
            workspace
                .as_ref()
                .map(|workspace| Place::Stored(workspace.path_ref())),
            |authority, _| authority.file_folder_open_path(workspace.as_ref()?).ok(),
        )
        .blocking_pick_folder()
        .ok_or(Error::Cancellation)?
        .into_path()
        .map_err(|error| Error::native_selection("invalid native folder selection", error))
    })
    .await
    .map_err(map_picker_join)??;
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "issue_file_workspace",
        move || issue_file_workspace_blocking(&pgn_path_authority, path),
    )
    .await
}

fn issue_file_workspace_blocking(
    pgn_path_authority: &SharedPathAuthority,
    path: PathBuf,
) -> Result<FileWorkspaceDescriptor, Error> {
    let display_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "PGN collection".into());
    pgn_path_authority.with_paths(&[Place::Picked(&path)], |authority| {
        let temporary = authority.grant_dialog_operations(
            &path,
            display_name.clone(),
            PathClass::BoundedDialogGrant,
            vec![PathOperation::ReadPgn, PathOperation::WritePgn],
            PICKER_DIALOG_GRANT_TTL,
            1,
        )?;
        let committed = authority.promote_dialog(
            &temporary,
            PathClass::PersistentCustomRoot,
            display_name.clone(),
            vec![PathOperation::ReadPgn, PathOperation::WritePgn],
        )?;
        Ok(FileWorkspaceDescriptor {
            handle: FileWorkspaceHandle::new(committed.id),
            display_name,
            availability: crate::infra::path_authority::PathAvailability::Available,
        })
    })?
}

#[cfg(test)]
mod file_picker_scan_tests;

#[cfg(test)]
std::thread_local! {
    static PAIRED_RENAME_POST_PRIMARY_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = const { std::cell::RefCell::new(None) };
    static TRASH_POST_ORIGIN_HOOK: std::cell::RefCell<Option<WorkspaceRebindHook>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn paired_rename(
    source: &WorkspaceMutationTarget,
    target_parent: &fs::File,
    target_leaf: &std::ffi::OsStr,
) -> Result<crate::infra::fs::AtomicFileOutcome, Error> {
    paired_rename_inner(
        source,
        target_parent,
        target_leaf,
        &CancellationToken::new(),
        None,
    )
    .map(|(outcome, _)| outcome)
}

#[derive(Debug)]
enum WorkspaceSidecarDisposition {
    Absent,
    Existing {
        identity: (u64, u64),
        saved_bytes: Option<Vec<u8>>,
        renamed: bool,
    },
    Created((u64, u64)),
}

fn replace_owned_workspace_metadata(
    parent: &fs::File,
    leaf: &OsStr,
    identity: &mut (u64, u64),
    bytes: &[u8],
    precommit: impl FnOnce() -> Result<(), Error>,
) -> Result<(), Error> {
    let installed = crate::infra::fs::atomic_replace_at_identified_with_precommit(
        parent,
        leaf,
        crate::infra::fs::NewEntryAccess::Private,
        || {
            crate::infra::fs::assert_entry_identity(parent, leaf, *identity, false)?;
            precommit()
        },
        |file| {
            use std::io::Write;
            file.write_all(bytes).map_err(Error::from)
        },
    )?;
    *identity = installed.identity;
    crate::infra::fs::require_durable(
        installed.outcome,
        crate::error::DurabilityStage::WorkspaceSidecarReplacement,
    )
}

fn rewrite_existing_workspace_metadata(
    source: &WorkspaceMutationTarget,
    target_leaf: &OsStr,
    disposition: &mut WorkspaceSidecarDisposition,
    bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let WorkspaceSidecarDisposition::Existing {
        identity,
        saved_bytes,
        ..
    } = disposition
    else {
        return Ok(());
    };
    let info = sidecar_leaf(target_leaf)?;
    let mut file =
        crate::infra::fs::open_regular_at(&source.parent, &info, RegularFileAccess::ReadOnly)?;
    if crate::infra::path_authority::opened_file_identity(&file)? != *identity {
        return Err(Error::Conflict(
            "workspace sidecar changed before metadata rewrite".into(),
        ));
    }
    let declared = file.metadata()?.len();
    let original = crate::infra::fs::read_bounded_bytes(
        &mut file,
        declared,
        MAX_WORKSPACE_METADATA_BYTES,
        METADATA_LIMIT_MESSAGE,
        || Ok(()),
    )?;
    let result = replace_owned_workspace_metadata(&source.parent, &info, identity, bytes, || {
        crate::infra::fs::assert_entry_identity(
            &source.parent,
            target_leaf,
            source.identity,
            false,
        )?;
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        Ok(())
    });
    if matches!(
        &result,
        Ok(()) | Err(Error::CommittedDurabilityUncertain(_))
    ) {
        *saved_bytes = Some(original);
    }
    result
}

fn reverse_workspace_primary_rename(
    source: &WorkspaceMutationTarget,
    target_parent: &fs::File,
    target_leaf: &OsStr,
) -> Result<(), Error> {
    crate::infra::fs::rename_entry_at(
        target_parent,
        target_leaf,
        source.identity,
        source.is_dir,
        &source.parent,
        &source.leaf,
    )
    .and_then(|outcome| {
        crate::infra::fs::require_durable(outcome, crate::error::DurabilityStage::WorkspaceRename)
    })
}

fn reverse_workspace_rename(
    source: &WorkspaceMutationTarget,
    target_parent: &fs::File,
    target_leaf: &OsStr,
    disposition: &mut WorkspaceSidecarDisposition,
    bucket: Option<&TrashBucket>,
) -> Result<(), Error> {
    use crate::infra::fs::{remove_entry_at, rename_entry_at, require_durable};
    let target_info = sidecar_leaf(target_leaf)?;
    let restoration =
        match disposition {
            WorkspaceSidecarDisposition::Existing {
                identity,
                saved_bytes: Some(bytes),
                ..
            } => replace_owned_workspace_metadata(
                target_parent,
                &target_info,
                identity,
                bytes,
                || Ok(()),
            ),
            _ => Ok(()),
        };
    finish_committed_workspace_step(restoration, || {
        let sidecar = match disposition {
            WorkspaceSidecarDisposition::Existing { renamed: false, .. } => Ok(()),
            WorkspaceSidecarDisposition::Existing { identity, .. } => rename_entry_at(
                target_parent,
                &target_info,
                *identity,
                false,
                &source.parent,
                &sidecar_leaf(&source.leaf)?,
            )
            .and_then(|outcome| {
                require_durable(outcome, crate::error::DurabilityStage::WorkspaceRename)
            }),
            WorkspaceSidecarDisposition::Created(identity) => {
                remove_entry_at(target_parent, &target_info, *identity, false)
            }
            _ => Ok(()),
        };
        finish_committed_workspace_step(sidecar, || {
            let primary = reverse_workspace_primary_rename(source, target_parent, target_leaf);
            finish_committed_workspace_step(primary, || match bucket {
                Some(bucket) => bucket.cleanup(),
                None => Ok(()),
            })
        })
    })
}

fn compensate_workspace_rename(
    result: Result<(), Error>,
    source: &WorkspaceMutationTarget,
    target_parent: &fs::File,
    target_leaf: &OsStr,
    disposition: &mut WorkspaceSidecarDisposition,
    bucket: Option<&TrashBucket>,
) -> Result<(), Error> {
    match result {
        Err(error) if !matches!(error, Error::CommittedDurabilityUncertain(_)) => {
            Err(Error::with_cleanup(
                error,
                reverse_workspace_rename(source, target_parent, target_leaf, disposition, bucket),
            ))
        }
        result => result,
    }
}

/// Forward file mutations own the destination sidecar whether retained, renamed or created.
/// Publication refusal belongs to the pair so only its retained primary object is reversed.
fn paired_workspace_rename(
    source: &WorkspaceMutationTarget,
    target_parent: &fs::File,
    target_leaf: &OsStr,
    metadata_bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<
    (
        crate::infra::fs::AtomicFileOutcome,
        WorkspaceSidecarDisposition,
    ),
    Error,
> {
    paired_rename_inner(
        source,
        target_parent,
        target_leaf,
        cancellation,
        Some(metadata_bytes),
    )
}

fn paired_rename_inner(
    source: &WorkspaceMutationTarget,
    target_parent: &fs::File,
    target_leaf: &OsStr,
    cancellation: &CancellationToken,
    forward_metadata: Option<&[u8]>,
) -> Result<
    (
        crate::infra::fs::AtomicFileOutcome,
        WorkspaceSidecarDisposition,
    ),
    Error,
> {
    use crate::infra::fs::{
        assert_entry_identity, atomic_create_workspace_sidecar_at, entry_identity_at,
        rename_entry_at, rename_optional_regular_at, rename_workspace_entry_at,
        rename_workspace_sidecar_at, AtomicFileOutcome,
    };
    let rename_entry_at = if forward_metadata.is_some() {
        rename_workspace_entry_at
    } else {
        rename_entry_at
    };
    let rename_primary = || {
        let primary = rename_entry_at(
            &source.parent,
            &source.leaf,
            source.identity,
            source.is_dir,
            target_parent,
            target_leaf,
        )?;
        #[cfg(test)]
        PAIRED_RENAME_POST_PRIMARY_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().take() {
                hook();
            }
        });
        Ok::<_, Error>(primary)
    };
    // Directories never own metadata, including names shared with a sibling PGN.
    if source.is_dir {
        return Ok((rename_primary()?, WorkspaceSidecarDisposition::Absent));
    }
    let source_info = sidecar_leaf(&source.leaf)?;
    let target_info = sidecar_leaf(target_leaf)?;
    let same_parent = crate::infra::path_authority::opened_file_identity(&source.parent)?
        == crate::infra::path_authority::opened_file_identity(target_parent)?;
    refuse_workspace_composition_variant(
        target_parent,
        target_leaf,
        same_parent.then_some(source.leaf.as_os_str()),
        cancellation,
    )?;
    let source_sidecar_shared =
        sibling_pgn_shares_sidecar(&source.parent, &source.leaf, None, cancellation)?;
    refuse_workspace_composition_variant(
        target_parent,
        &target_info,
        (same_parent && !source_sidecar_shared).then_some(source_info.as_os_str()),
        cancellation,
    )?;
    let publishes_sidecar = if forward_metadata.is_some() {
        true
    } else if source_sidecar_shared {
        false
    } else {
        match entry_identity_at(&source.parent, &source_info, false) {
            Ok(_) => true,
            Err(error) if error.is_missing_entry() => false,
            Err(error) => return Err(error),
        }
    };
    if publishes_sidecar
        && sibling_pgn_shares_sidecar(target_parent, target_leaf, Some(&source.leaf), cancellation)?
    {
        return Err(Error::Conflict(
            crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
        ));
    }
    let rename_optional_regular_at = if forward_metadata.is_some() {
        rename_workspace_sidecar_at
    } else {
        rename_optional_regular_at
    };
    let primary = rename_primary()?;
    let mut disposition = WorkspaceSidecarDisposition::Absent;
    let sidecar_result: Result<Option<AtomicFileOutcome>, Error> = (|| {
        // A shared sidecar stays with the sibling that remains in the source directory.
        let identity = if source_sidecar_shared {
            None
        } else {
            match entry_identity_at(&source.parent, &source_info, false) {
                Ok(identity) => Some(identity),
                Err(error) if error.is_missing_entry() => None,
                Err(error) => return Err(error),
            }
        };
        if let Some(identity) = identity {
            assert_entry_identity(&source.parent, &source_info, identity, false)?;
            // The same stem in the same directory keeps the sidecar at its existing address.
            if source_info == target_info
                && crate::infra::path_authority::opened_file_identity(&source.parent)?
                    == crate::infra::path_authority::opened_file_identity(target_parent)?
            {
                disposition = WorkspaceSidecarDisposition::Existing {
                    identity,
                    saved_bytes: None,
                    renamed: false,
                };
                return Ok(None);
            }
            if let Some(sidecar) = rename_optional_regular_at(
                &source.parent,
                &source_info,
                target_parent,
                &target_info,
            )? {
                disposition = WorkspaceSidecarDisposition::Existing {
                    identity,
                    saved_bytes: None,
                    renamed: true,
                };
                return Ok(Some(sidecar));
            }
        }
        let Some(bytes) = forward_metadata else {
            return Ok(None);
        };
        let precommit = || {
            assert_entry_identity(target_parent, target_leaf, source.identity, source.is_dir)?;
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            Ok(())
        };
        let installed = atomic_create_workspace_sidecar_at(
            target_parent,
            &target_info,
            NewEntryAccess::LikeSibling(target_leaf),
            precommit,
            |file| {
                use std::io::Write;
                file.write_all(bytes).map_err(Error::from)
            },
        )?;
        disposition = WorkspaceSidecarDisposition::Created(installed.identity);
        Ok(Some(installed.outcome))
    })();
    let sidecar = match sidecar_result {
        Ok(sidecar) => sidecar,
        Err(error) => {
            if let AtomicFileOutcome::CommittedDurabilityUncertain(cause) = &primary {
                log::warn!("primary rename parent sync failed before sidecar refusal: {cause}");
            }
            // The same retained descriptors are used for rollback; never reopen a mutable pathname.
            let rollback = reverse_workspace_primary_rename(source, target_parent, target_leaf);
            if let Err(rollback) = &rollback {
                log::error!(
                    "paired rename failed: {}; rollback cleanup reported: {}",
                    error.diagnostic(),
                    rollback.diagnostic()
                );
            }
            return Err(Error::with_cleanup(error, rollback));
        }
    };
    let outcome = match (primary, sidecar) {
        (
            AtomicFileOutcome::CommittedDurabilityUncertain(first),
            Some(AtomicFileOutcome::CommittedDurabilityUncertain(later)),
        ) => {
            log::warn!("additional workspace sidecar rename parent sync failed: {later}");
            AtomicFileOutcome::CommittedDurabilityUncertain(first)
        }
        (AtomicFileOutcome::DurableCommit, Some(sidecar)) => sidecar,
        (primary, _) => primary,
    };
    Ok((outcome, disposition))
}

fn rebind_after_move(
    pgn_path_authority: &SharedPathAuthority,
    entry: &FileWorkspaceHandle,
    source: &WorkspaceMutationTarget,
    target: &Path,
    target_parent_identity: (u64, u64),
) -> Result<(), Error> {
    pgn_path_authority.with_mut(|authority| {
        #[cfg(test)]
        WORKSPACE_REBIND_PRE_REGISTER_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().take() {
                hook()?;
            }
            Ok::<(), Error>(())
        })?;
        if source.is_dir {
            authority.rebase_workspace_entries(source.path(), target)
        } else {
            authority.rebind_workspace_entry(
                entry,
                target,
                target.file_stem().unwrap_or_default().to_string_lossy(),
                target_parent_identity,
            )
        }
    })?
}

#[tauri::command]
#[specta::specta]
pub async fn create_workspace_file(
    workspace: FileWorkspaceHandle,
    parent: FileWorkspaceHandle,
    name: String,
    metadata: WorkspaceMetadata,
    content: WorkspaceFileContent,
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceEntry, Error> {
    let operation = state.operations.accept("create_workspace_file")?;
    let cancellation = operation.token();
    let state = state.inner().clone();
    crate::infra::operations::run_native_operation(operation, "create_workspace_file", async move {
        let pgn_path_authority = state.pgn_path_authority.clone();
        let workspace_mutation = Arc::clone(&state.workspace_mutation);
        let pgn_repository = state.pgn_repository.clone();
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                let result = create_workspace_file_blocking(
                    workspace.clone(),
                    parent,
                    name,
                    metadata,
                    content,
                    &pgn_path_authority,
                    &workspace_mutation,
                    &pgn_repository,
                    token,
                )?;
                reconcile_workspace_collections(&pgn_path_authority, &workspace)?;
                Ok(result)
            })
            .await
    })
    .await
}

// This core deliberately mirrors the flat command boundary plus its three shared owners (path
// authority, mutation lock, PGN repository). Grouping those values would introduce a one-off
// request type with no second consumer.
#[allow(clippy::too_many_arguments)]
pub(crate) fn create_workspace_file_blocking(
    workspace: FileWorkspaceHandle,
    parent: FileWorkspaceHandle,
    name: String,
    metadata: WorkspaceMetadata,
    content: WorkspaceFileContent,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    pgn_repository: &pgn::PgnRepository,
    cancellation: &CancellationToken,
) -> Result<WorkspaceEntry, Error> {
    create_owned_workspace_file_blocking(
        workspace,
        parent,
        name,
        metadata,
        CreatedFileContent::Request(content),
        pgn_path_authority,
        workspace_mutation,
        pgn_repository,
        cancellation,
        None,
    )
}

type WorkspaceFileOwner<'a> = dyn FnMut((u64, u64)) -> Result<(), Error> + 'a;

#[allow(clippy::too_many_arguments)]
pub fn create_owned_workspace_file_blocking(
    workspace: FileWorkspaceHandle,
    parent: FileWorkspaceHandle,
    name: String,
    metadata: WorkspaceMetadata,
    content: CreatedFileContent,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    pgn_repository: &pgn::PgnRepository,
    cancellation: &CancellationToken,
    mut owner: Option<&mut WorkspaceFileOwner<'_>>,
) -> Result<WorkspaceEntry, Error> {
    let (content, mut stream) = match content {
        CreatedFileContent::Request(content) => (Some(content), None),
        CreatedFileContent::Stream { source, size } => (None, Some((source, size))),
    };
    let metadata_bytes = serialize_metadata(&metadata)?;
    let mut entries = vec![&workspace, &parent];
    if let Some(WorkspaceFileContent::Copy { source, .. }) = &content {
        entries.push(source);
    }
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &entries,
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, &workspace)?;
    let parent_target = directory_target(pgn_path_authority, &parent)?;
    ensure_registered_descendant(&root, &parent_target)?;
    let parent_dir = parent_target.directory()?;
    let destination_identity = parent_target.identity;
    let filename = pgn_name(&name)?;
    let target_leaf = std::ffi::OsString::from(&filename);
    let target = parent_target.path().join(&filename);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let info_leaf = sidecar_leaf(&target_leaf)?;
    crate::infra::fs::ensure_atomic_create_available_at(parent_dir, &target_leaf)?;
    crate::infra::fs::ensure_atomic_create_available_at(parent_dir, &info_leaf)?;
    refuse_workspace_composition_variant(parent_dir, &target_leaf, None, cancellation)?;
    refuse_workspace_composition_variant(parent_dir, &info_leaf, None, cancellation)?;
    if sibling_pgn_shares_sidecar(parent_dir, &target_leaf, None, cancellation)? {
        return Err(Error::Conflict(
            crate::error::WORKSPACE_FILE_NAME_TAKEN.into(),
        ));
    }
    let stale_entries =
        pgn_path_authority.with_mut(|authority| authority.pgn_entries_at(&target))?;
    let source_snapshot = match &content {
        None
        | Some(WorkspaceFileContent::Text { .. })
        | Some(WorkspaceFileContent::Games { .. }) => None,
        Some(WorkspaceFileContent::Copy { source, revision }) => {
            let resolved = {
                pgn_path_authority
                    .with_paths(&[Place::Stored(source.path_ref())], |authority| {
                        authority.resolve(source.path_ref(), PathOperation::ReadPgn, &[])
                    })??
            };
            let snapshot = resolved.pgn_snapshot()?;
            if pgn::revision_string(&snapshot) != revision.as_str() {
                return Err(Error::Conflict(
                    "source PGN changed since it was opened".into(),
                ));
            }
            Some(snapshot)
        }
    };
    let mut source_file = source_snapshot
        .as_ref()
        .map(|snapshot| snapshot.file.try_clone())
        .transpose()?;
    let source_size = source_snapshot
        .as_ref()
        .map(|snapshot| snapshot.revision.size);
    let mut assembled_games = match &content {
        Some(WorkspaceFileContent::Games { pgns }) => {
            let segments: Vec<pgn::AssembleSegment<'_>> = pgns
                .iter()
                .enumerate()
                .map(|(index, pgn)| pgn::AssembleSegment::Text {
                    game_id: u32::try_from(index).unwrap_or(u32::MAX),
                    pgn: pgn.as_str(),
                })
                .collect();
            Some(pgn::assemble_games::<std::fs::File>(
                None,
                0,
                b"\n",
                &segments,
                cancellation,
            )?)
        }
        _ => None,
    };
    let installed = crate::infra::fs::atomic_create_at_identified_with_precommit(
        parent_dir,
        &target_leaf,
        crate::infra::fs::NewEntryAccess::FolderDefault,
        || {
            let current_root = directory_target(pgn_path_authority, &workspace)?;
            let current_parent = directory_target(pgn_path_authority, &parent)?;
            ensure_registered_descendant(&current_root, &current_parent)?;
            if current_parent.identity != destination_identity {
                return Err(Error::Conflict(
                    "workspace destination changed during file creation".into(),
                ));
            }
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if let Some(snapshot) = &source_snapshot {
                if snapshot.current_revision()? != snapshot.revision {
                    return Err(Error::Conflict("source PGN changed during import".into()));
                }
            }
            Ok(())
        },
        |file| {
            use std::io::Write;
            match &content {
                Some(WorkspaceFileContent::Text { pgn }) => {
                    file.write_all(pgn.as_bytes()).map_err(Error::from)
                }
                Some(WorkspaceFileContent::Copy { .. }) => {
                    let source = source_file.as_mut().ok_or_else(|| {
                        Error::Conflict("source PGN snapshot is unavailable".into())
                    })?;
                    let end = source_size.ok_or_else(|| {
                        Error::Conflict("source PGN snapshot size is unavailable".into())
                    })?;
                    pgn::copy_range(source, file, 0, end, cancellation)
                }
                Some(WorkspaceFileContent::Games { .. }) => {
                    let assembled = assembled_games.as_mut().ok_or_else(|| {
                        Error::Conflict("assembled PGN games are unavailable".into())
                    })?;
                    pgn::copy_range(
                        assembled.file.as_file_mut(),
                        file,
                        0,
                        assembled.size,
                        cancellation,
                    )
                }
                None => {
                    let (source, size) = stream.as_mut().ok_or_else(|| {
                        Error::Conflict("restored PGN stream is unavailable".into())
                    })?;
                    pgn::copy_range(source, file, 0, *size, cancellation)
                }
            }?;
            if let Some(owner) = owner.as_mut() {
                owner(crate::infra::path_authority::opened_file_identity(file)?)?;
            }
            #[cfg(test)]
            WORKSPACE_CREATED_FILE_POST_WRITE_HOOK.with(|slot| {
                if let Some(hook) = slot.borrow_mut().take() {
                    hook(file)?;
                }
                Ok::<(), Error>(())
            })?;
            Ok(())
        },
    )?;
    let pgn_uncertainty = durability_uncertainty(
        installed.outcome,
        crate::error::DurabilityStage::WorkspacePgnCreation,
    );
    let sidecar = match crate::infra::fs::atomic_create_at_identified(
        parent_dir,
        &info_leaf,
        crate::infra::fs::NewEntryAccess::LikeSibling(&target_leaf),
        |file| {
            use std::io::Write;
            file.write_all(&metadata_bytes).map_err(Error::from)
        },
    ) {
        Ok(sidecar) => sidecar,
        Err(error) => {
            let cleanup = rollback_created_workspace_file(
                parent_dir,
                &target_leaf,
                installed.identity,
                None,
                None,
            );
            return Err(Error::with_cleanup(error, cleanup));
        }
    };
    let sidecar_uncertainty = durability_uncertainty(
        sidecar.outcome,
        crate::error::DurabilityStage::WorkspaceSidecarCreation,
    );
    let game_count = match count_installed_workspace_pgn(
        parent_dir,
        &target_leaf,
        installed.identity,
        pgn_repository,
        cancellation,
    ) {
        Ok(count) => count,
        Err(error) => {
            let cleanup = rollback_created_workspace_file(
                parent_dir,
                &target_leaf,
                installed.identity,
                Some((&info_leaf, sidecar.identity)),
                Some(pgn_repository),
            );
            return Err(Error::with_cleanup(error, cleanup));
        }
    };
    let registered = pgn_path_authority
        .with_mut(|authority| {
            authority.drop_entries_replaced_by_created_file(&stale_entries, installed.identity)
        })
        .map_err(Error::from)
        .and_then(|dropped| dropped)
        .and_then(|()| {
            register_created_entry(
                pgn_path_authority,
                &workspace,
                &target,
                name.clone(),
                installed.identity,
                parent_target.identity,
                false,
            )
        });
    let handle = match registered {
        Ok(handle) => handle,
        Err(Error::CommittedDurabilityUncertain(stage)) => {
            return Err(Error::CommittedDurabilityUncertain(
                pgn_uncertainty.or(sidecar_uncertainty).unwrap_or(stage),
            ));
        }
        Err(error) => {
            let cleanup = rollback_created_workspace_file(
                parent_dir,
                &target_leaf,
                installed.identity,
                Some((&info_leaf, sidecar.identity)),
                Some(pgn_repository),
            );
            return Err(Error::with_cleanup(error, cleanup));
        }
    };
    #[cfg(test)]
    if let Some(hook) = pgn_repository.take_create_post_register_hook()? {
        hook();
    }
    let entry = WorkspaceEntry {
        handle,
        kind: WorkspaceEntryKind::File,
        name,
        children: vec![],
        metadata: Some(metadata),
        read_error: None,
        game_count: Some(game_count),
        last_modified: installed.modified_seconds,
    };
    if let Some(error) = pgn_uncertainty.or(sidecar_uncertainty) {
        return Err(Error::CommittedDurabilityUncertain(error));
    }
    Ok(entry)
}

#[tauri::command]
#[specta::specta]
pub async fn create_workspace_directory(
    workspace: FileWorkspaceHandle,
    parent: FileWorkspaceHandle,
    name: String,
    state: tauri::State<'_, AppState>,
) -> Result<WorkspaceEntry, Error> {
    let operation = state.operations.accept("create_workspace_directory")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(
        operation,
        "create_workspace_directory",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    create_workspace_directory_inner(
                        workspace,
                        parent,
                        name,
                        &pgn_path_authority,
                        &workspace_mutation,
                        token,
                    )
                })
                .await
        },
    )
    .await
}

/// The folder `name` directly below `workspace`, created when it is missing. Opened without
/// following links: a link, a junction or a file of that name fails closed, and so does a case
/// or Unicode variant of the name on a filesystem that tells them apart (on one that does not,
/// the variant opens as the folder itself and is reused under its spelling on disk).
pub(crate) fn ensure_workspace_folder_blocking(
    workspace: &FileWorkspaceHandle,
    name: &str,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    cancellation: &CancellationToken,
) -> Result<FileWorkspaceHandle, Error> {
    let root = directory_target(pgn_path_authority, workspace)?;
    match crate::infra::path_authority::find_named_directory_at(
        root.directory()?,
        name,
        cancellation,
    )? {
        crate::infra::path_authority::NamedDirectory::Existing { spelling, identity } => {
            register_created_entry(
                pgn_path_authority,
                workspace,
                &root.path().join(&spelling),
                spelling.to_string_lossy().into_owned(),
                identity,
                root.identity,
                true,
            )
        }
        crate::infra::path_authority::NamedDirectory::Missing => create_workspace_directory_inner(
            workspace.clone(),
            workspace.clone(),
            name.into(),
            pgn_path_authority,
            workspace_mutation,
            cancellation,
        )
        .map(|entry| entry.handle),
    }
}

fn create_workspace_directory_inner(
    workspace: FileWorkspaceHandle,
    parent: FileWorkspaceHandle,
    name: String,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    cancellation: &CancellationToken,
) -> Result<WorkspaceEntry, Error> {
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[&workspace, &parent],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, &workspace)?;
    let parent_target = directory_target(pgn_path_authority, &parent)?;
    ensure_registered_descendant(&root, &parent_target)?;
    let parent_dir = parent_target.directory()?;
    let name = validate_name(&name)?.to_string();
    let target = parent_target.path().join(&name);
    let target_leaf = std::ffi::OsString::from(&name);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let directory_uncertainty = durability_uncertainty(
        crate::infra::fs::create_workspace_directory_at(parent_dir, &target_leaf)?,
        crate::error::DurabilityStage::WorkspaceDirectoryCreation,
    );
    #[cfg(test)]
    WORKSPACE_CREATED_DIRECTORY_PRE_OBSERVE_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
    let (identity, modified_seconds) =
        match crate::infra::fs::entry_observation_at(parent_dir, &target_leaf, true) {
            Ok(observed) => observed,
            Err(error) => {
                return Err(Error::with_cleanup(
                    error,
                    Err(unidentified_directory_not_removed()),
                ));
            }
        };
    let handle = match register_created_entry(
        pgn_path_authority,
        &workspace,
        &target,
        name.clone(),
        identity,
        parent_target.identity,
        true,
    ) {
        Ok(handle) => handle,
        Err(Error::CommittedDurabilityUncertain(stage)) => {
            return Err(Error::CommittedDurabilityUncertain(
                directory_uncertainty.unwrap_or(stage),
            ));
        }
        Err(error) => {
            let cleanup =
                crate::infra::fs::remove_empty_directory_at(parent_dir, &target_leaf, identity);
            return Err(Error::with_cleanup(error, cleanup));
        }
    };
    let entry = WorkspaceEntry {
        handle,
        kind: WorkspaceEntryKind::Directory,
        name,
        children: vec![],
        metadata: None,
        read_error: None,
        game_count: None,
        last_modified: modified_seconds,
    };
    if let Some(stage) = directory_uncertainty {
        return Err(Error::CommittedDurabilityUncertain(stage));
    }
    Ok(entry)
}

#[tauri::command]
#[specta::specta]
pub async fn move_workspace_entry(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    target_directory: FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("move_workspace_entry")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(operation, "move_workspace_entry", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                let result = move_workspace_entry_blocking(
                    workspace.clone(),
                    entry,
                    target_directory,
                    &pgn_path_authority,
                    &workspace_mutation,
                    token,
                );
                finish_committed_workspace_step(result, || {
                    reconcile_workspace_collections(&pgn_path_authority, &workspace)
                })
            })
            .await
    })
    .await
}

fn move_workspace_entry_blocking(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    target_directory: FileWorkspaceHandle,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[&workspace, &entry, &target_directory],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, &workspace)?;
    let source = mutation_target(pgn_path_authority, &entry)?;
    let destination = directory_target(pgn_path_authority, &target_directory)?;
    ensure_registered_descendant(&root, &source)?;
    ensure_registered_descendant(&root, &destination)?;
    let name = source.leaf.clone();
    let target = destination.path().join(&name);
    if source.path() == target {
        return Ok(());
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let metadata_bytes = serialize_metadata(&WorkspaceMetadata::default())?;
    let (outcome, mut disposition) = paired_workspace_rename(
        &source,
        destination.directory()?,
        &name,
        &metadata_bytes,
        cancellation,
    )?;
    let result = finish_workspace_rename(outcome, || {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        rebind_after_move(
            pgn_path_authority,
            &entry,
            &source,
            &target,
            destination.identity,
        )
    });
    compensate_workspace_rename(
        result,
        &source,
        destination.directory()?,
        &name,
        &mut disposition,
        None,
    )
}

#[tauri::command]
#[specta::specta]
pub async fn rename_workspace_file(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    name: String,
    metadata: WorkspaceMetadata,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("rename_workspace_file")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    let pgn_repository = state.pgn_repository.clone();
    crate::infra::operations::run_native_operation(operation, "rename_workspace_file", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                let result = rename_workspace_file_blocking(
                    workspace.clone(),
                    entry.clone(),
                    name,
                    metadata,
                    &pgn_path_authority,
                    &workspace_mutation,
                    token,
                );
                finish_committed_workspace_step(result, || {
                    crate::version_history::record_file_metadata(
                        &pgn_repository,
                        &pgn_path_authority,
                        &entry,
                    );
                    reconcile_workspace_collections(&pgn_path_authority, &workspace)
                })
            })
            .await
    })
    .await
}

pub(crate) fn rename_workspace_file_blocking(
    workspace: FileWorkspaceHandle,
    entry: FileWorkspaceHandle,
    name: String,
    metadata: WorkspaceMetadata,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let metadata_bytes = serialize_metadata(&metadata)?;
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[&workspace, &entry],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, &workspace)?;
    let source = mutation_target(pgn_path_authority, &entry)?;
    ensure_registered_descendant(&root, &source)?;
    if source.is_dir {
        return Err(Error::InvalidInput("workspace entry must be a file".into()));
    }
    let filename = pgn_name(&name)?;
    let target = source
        .path()
        .parent()
        .ok_or_else(|| Error::InvalidInput("workspace file has no parent".into()))?
        .join(&filename);
    let target_leaf = std::ffi::OsString::from(&filename);
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if target_leaf == source.leaf {
        return match replace_workspace_file_metadata(
            &source.parent,
            &source.leaf,
            source.identity,
            &metadata_bytes,
            cancellation,
        )? {
            Some(stage) => Err(Error::CommittedDurabilityUncertain(stage)),
            None => Ok(()),
        };
    }
    let target_parent_identity =
        crate::infra::path_authority::opened_file_identity(&source.parent)?;
    let (outcome, mut disposition) = paired_workspace_rename(
        &source,
        &source.parent,
        &target_leaf,
        &metadata_bytes,
        cancellation,
    )?;
    let result = finish_workspace_rename(outcome, || {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let sidecar = rewrite_existing_workspace_metadata(
            &source,
            &target_leaf,
            &mut disposition,
            &metadata_bytes,
            cancellation,
        );
        finish_committed_workspace_step(sidecar, || {
            rebind_after_move(
                pgn_path_authority,
                &entry,
                &source,
                &target,
                target_parent_identity,
            )
        })
    });
    compensate_workspace_rename(
        result,
        &source,
        &source.parent,
        &target_leaf,
        &mut disposition,
        None,
    )
}

/// What a folder rename came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum FolderRename {
    Renamed,
    /// The folder already has the new name.
    Unchanged,
    /// The folder no longer has the name the caller expected.
    ChangedSince,
}

#[tauri::command]
#[specta::specta]
pub async fn rename_workspace_folder(
    workspace: FileWorkspaceHandle,
    folder: FileWorkspaceHandle,
    name: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    rename_folder(&state, workspace, folder, None, name)
        .await
        .map(|_| ())
}

/// Renames a folder of the PGN workspace. Everything in it keeps its handle, as after a move, so
/// open tabs, practice and linked collections stay with their files. With `expected`, only a folder
/// that still has that name is renamed.
pub async fn rename_folder(
    state: &AppState,
    workspace: FileWorkspaceHandle,
    folder: FileWorkspaceHandle,
    expected: Option<String>,
    name: String,
) -> Result<FolderRename, Error> {
    let operation = state.operations.accept("rename_workspace_folder")?;
    let cancellation = operation.token();
    let pgn_path_authority = state.pgn_path_authority.clone();
    let workspace_mutation = Arc::clone(&state.workspace_mutation);
    crate::infra::operations::run_native_operation(
        operation,
        "rename_workspace_folder",
        async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    let mut renamed = FolderRename::Renamed;
                    let result = rename_workspace_folder_blocking(
                        &workspace,
                        &folder,
                        expected.as_deref(),
                        &name,
                        &pgn_path_authority,
                        &workspace_mutation,
                        token,
                    )
                    .map(|outcome| renamed = outcome);
                    if renamed != FolderRename::Renamed {
                        return Ok(renamed);
                    }
                    finish_committed_workspace_step(result, || {
                        reconcile_workspace_collections(&pgn_path_authority, &workspace)
                    })
                    .map(|()| renamed)
                })
                .await
        },
    )
    .await
}

pub(crate) fn rename_workspace_folder_blocking(
    workspace: &FileWorkspaceHandle,
    folder: &FileWorkspaceHandle,
    expected: Option<&str>,
    name: &str,
    pgn_path_authority: &SharedPathAuthority,
    workspace_mutation: &Mutex<()>,
    cancellation: &CancellationToken,
) -> Result<FolderRename, Error> {
    let _guard = lock_workspace(
        pgn_path_authority,
        workspace_mutation,
        &[workspace, folder],
        cancellation,
    )?;
    let root = directory_target(pgn_path_authority, workspace)?;
    let source = mutation_target(pgn_path_authority, folder)?;
    ensure_registered_descendant(&root, &source)?;
    if !source.is_dir || source.path() == root.path() {
        return Err(Error::InvalidInput(
            "workspace entry must be a folder inside the workspace".into(),
        ));
    }
    let parent = source
        .path()
        .parent()
        .ok_or_else(|| Error::InvalidInput("workspace folder has no parent".into()))?;
    let target_leaf = std::ffi::OsString::from(validate_name(name)?);
    // Downloads find this folder by its name, in the spelling the drive treats as the same one: it
    // would be made again, and a folder given this name could not be renamed back.
    let own = fold_leaf_name_for_collision(OsStr::new(DefaultDatabaseFolder::OnlineGames.name()));
    if parent == root.path()
        && [&source.leaf, &target_leaf]
            .map(|leaf| fold_leaf_name_for_collision(leaf))
            .contains(&own)
    {
        return Err(Error::InvalidInput(
            "the name of the online games' folder is taken by the app".into(),
        ));
    }
    if target_leaf == source.leaf {
        return Ok(FolderRename::Unchanged);
    }
    if expected.is_some_and(|expected| source.leaf != OsStr::new(expected)) {
        return Ok(FolderRename::ChangedSince);
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let target = parent.join(&target_leaf);
    let parent_identity = crate::infra::path_authority::opened_file_identity(&source.parent)?;
    let outcome = crate::infra::fs::rename_folder_at(
        &source.parent,
        &source.leaf,
        source.identity,
        &source.parent,
        &target_leaf,
    )?;
    let result = finish_workspace_rename(outcome, || {
        rebind_after_move(
            pgn_path_authority,
            folder,
            &source,
            &target,
            parent_identity,
        )
    });
    match result {
        Ok(()) => Ok(FolderRename::Renamed),
        Err(error @ Error::CommittedDurabilityUncertain(_)) => Err(error),
        Err(error) => {
            let restore = crate::infra::fs::rename_folder_at(
                &source.parent,
                &target_leaf,
                source.identity,
                &source.parent,
                &source.leaf,
            )
            .map(|_| ());
            Err(Error::with_cleanup(error, restore))
        }
    }
}

#[cfg(test)]
mod tests;

#[cfg(test)]
mod root_failure_tests;

#[cfg(unix)]
#[cfg(test)]
mod workspace_directory_enumeration_tests;
