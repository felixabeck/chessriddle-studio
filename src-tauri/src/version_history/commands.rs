//! Specta IPC commands for version history. The renderer names a live file by its capability
//! handle and a removed file by its opaque bucket id; stable keys and store paths never cross
//! the boundary.

use super::store::{StoredVersion, VersionAccess, VersionKind, VersionReason, VersionStore};
use crate::infra::path_authority::Place;
use crate::{
    db::version_restore::{
        copy_database_version_blocking, restore_database_version_blocking, DatabaseRestoreError,
    },
    error::Error,
    file_workspace::{CreatedFileContent, WorkspaceEntry, WorkspaceFileType, WorkspaceMetadata},
    infra::{
        blocking::BLOCKING_GATEWAY,
        fs::is_missing_path,
        path_authority::{
            DatabaseCreateTarget, DatabaseHandle, DatabaseRootHandle, FileWorkspaceHandle,
            FolderSwitchKind, PathOperation, SharedPathAuthority,
        },
    },
    AppState,
};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::sync::Arc;
use tokio_util::sync::CancellationToken;

/// One version as the renderer lists it.
#[derive(Clone, Debug, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FileVersion {
    pub id: String,
    /// RFC 3339 UTC.
    pub created_at: String,
    pub game_count: u32,
    /// Bytes of the file and its practice copy; a JSON number (exact below 2^53).
    pub size: f64,
    pub has_practice: bool,
    pub reason: VersionReason,
}

impl From<StoredVersion> for FileVersion {
    fn from(version: StoredVersion) -> Self {
        Self {
            created_at: chrono::DateTime::<chrono::Utc>::from_timestamp(version.created_at, 0)
                .unwrap_or_default()
                .to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
            size: version.stored_bytes() as f64,
            id: version.id,
            game_count: u32::try_from(version.game_count).unwrap_or(u32::MAX),
            has_practice: version.has_practice,
            reason: version.reason,
        }
    }
}

/// Whose versions a command means.
#[derive(Clone, Debug, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VersionSource {
    File {
        file: FileWorkspaceHandle,
    },
    Database {
        file: DatabaseHandle,
    },
    /// A file that no longer exists, named by the bucket id Settings listed.
    Removed {
        bucket: String,
    },
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VersionList {
    /// Whether new versions are taken: always for PGN files, the per-database switch otherwise.
    pub enabled: bool,
    pub versions: Vec<FileVersion>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RestoreOutcome {
    Restored,
    /// The current state could not be saved as a version first; nothing changed. The renderer
    /// asks the user and may retry with `skipSafetyVersion`.
    SafetyVersionFailed,
}

/// Where "Restore as copy" creates the new file.
#[derive(Clone, Debug, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CopyDestination {
    File {
        workspace: FileWorkspaceHandle,
        parent: FileWorkspaceHandle,
        name: String,
        metadata: WorkspaceMetadata,
    },
    Database {
        root: DatabaseRootHandle,
        target: DatabaseCreateTarget,
        filename: String,
        /// The copy's database title (the original's title with the version date).
        title: String,
    },
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RestoredCopy {
    #[serde(rename_all = "camelCase")]
    File {
        entry: WorkspaceEntry,
        /// The copy is there, but the removed file's practice progress could not be restored.
        practice_missing: bool,
    },
    Database {
        file: DatabaseHandle,
    },
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RemovedFileVersions {
    pub bucket: String,
    pub kind: VersionKind,
    pub display_name: String,
    /// Type and tags for a copy of a PGN file; none for a database.
    pub metadata: Option<WorkspaceMetadata>,
    pub bytes: f64,
    pub versions: Vec<FileVersion>,
}

#[derive(Clone, Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VersionHistoryOverview {
    pub pgn_bytes: f64,
    pub database_bytes: f64,
    pub removed: Vec<RemovedFileVersions>,
}

fn store(state: &AppState) -> Result<Arc<VersionStore>, Error> {
    state
        .pgn_repository
        .version_store()?
        .ok_or_else(|| Error::Conflict("version history is unavailable".into()))
}

fn file_key(authority: &SharedPathAuthority, file: &FileWorkspaceHandle) -> Result<String, Error> {
    authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
        authority.resolve(file.path_ref(), PathOperation::ReadPgn, &[])?;
        authority.practice_storage_key(file.path_ref())
    })?
}

fn database_key(authority: &SharedPathAuthority, file: &DatabaseHandle) -> Result<String, Error> {
    authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
        authority.database_file_target(file, PathOperation::DatabaseRead)?;
        authority.practice_storage_key(file.path_ref())
    })?
}

fn source_key(
    store: &VersionStore,
    authority: &SharedPathAuthority,
    source: &VersionSource,
) -> Result<(String, Option<VersionKind>), Error> {
    match source {
        VersionSource::File { file } => Ok((file_key(authority, file)?, Some(VersionKind::Pgn))),
        VersionSource::Database { file } => {
            Ok((database_key(authority, file)?, Some(VersionKind::Database)))
        }
        VersionSource::Removed { bucket } => Ok((
            store
                .key_for_bucket(bucket)?
                .ok_or_else(|| Error::InvalidInput("unknown version history entry".into()))?,
            None,
        )),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn list_versions(
    source: VersionSource,
    state: tauri::State<'_, AppState>,
) -> Result<VersionList, Error> {
    // A database source resolves a database capability.
    state
        .folder_switch
        .wait_for_migration(FolderSwitchKind::Database, None)
        .await?;
    let store = store(&state)?;
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(&state.operations, "list_versions", move || {
        let (key, kind) = source_key(&store, &authority, &source)?;
        let enabled = match kind {
            Some(VersionKind::Database) => store.database_enabled(&key)?,
            _ => true,
        };
        Ok(VersionList {
            enabled,
            versions: store
                .list(&key)?
                .into_iter()
                .map(FileVersion::from)
                .collect(),
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_database_version_history(
    file: DatabaseHandle,
    enabled: bool,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    // A database source resolves a database capability.
    state
        .folder_switch
        .wait_for_migration(FolderSwitchKind::Database, None)
        .await?;
    let store = store(&state)?;
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "set_database_version_history",
        move || {
            let key = database_key(&authority, &file)?;
            store.set_database_enabled(&key, enabled)
        },
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn restore_file_version(
    file: FileWorkspaceHandle,
    id: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let lease = state.operations.accept("restore_file_version")?;
    let cancellation = lease.token();
    let resolved = crate::pgn::resolve_pgn(&state, &file, PathOperation::WritePgn)?;
    let repository = state.pgn_repository.clone();
    let rebind = crate::pgn::PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    crate::infra::operations::run_native_operation(lease, "restore_file_version", async move {
        crate::pgn::restore_pgn_version_core(resolved, repository, rebind, id, cancellation).await
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn restore_database_version(
    file: DatabaseHandle,
    id: String,
    skip_safety_version: bool,
    state: tauri::State<'_, AppState>,
) -> Result<RestoreOutcome, Error> {
    state
        .folder_switch
        .wait_for_migration(FolderSwitchKind::Database, None)
        .await?;
    let store = store(&state)?;
    let lease = state.operations.accept("restore_database_version")?;
    let cancellation = lease.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(lease, "restore_database_version", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                let key = database_key(&authority, &file)?;
                match restore_database_version_blocking(
                    &store,
                    &repository,
                    &search_cache,
                    &authority,
                    &file,
                    &key,
                    &id,
                    skip_safety_version,
                    token,
                ) {
                    Ok(()) => Ok(RestoreOutcome::Restored),
                    Err(DatabaseRestoreError::SafetyVersionFailed) => {
                        Ok(RestoreOutcome::SafetyVersionFailed)
                    }
                    Err(
                        DatabaseRestoreError::Unavailable(error)
                        | DatabaseRestoreError::Failed(error),
                    ) => Err(error),
                }
            })
            .await
    })
    .await
}

/// What "Restore as copy" needs from the application state.
pub(crate) struct CopyContext {
    pub authority: SharedPathAuthority,
    pub workspace_mutation: Arc<std::sync::Mutex<()>>,
    pub pgn_repository: crate::pgn::PgnRepository,
    pub database_repository: Arc<crate::db::DatabaseRepository>,
    pub search_cache: Arc<crate::SearchCache>,
}

/// Whether no file is left under any path that `key` was stored for. An entry outlives its file
/// until a listing sees the folder again, so the file itself decides. A stored path that does not
/// convert counts as live.
fn is_removed(authority: &SharedPathAuthority, key: &str) -> Result<bool, Error> {
    Ok(authority
        .with_mut(|authority| authority.storage_key_paths(key))?
        .is_ok_and(|paths| paths.iter().all(|path| is_missing_path(path))))
}

/// Carries the practice progress of the removed file `key` into its new copy.
fn carry_practice(
    context: &CopyContext,
    key: &str,
    access: &VersionAccess<'_>,
    copy: &WorkspaceEntry,
) -> Result<(), Error> {
    let target = context
        .authority
        .with_mut(|authority| authority.practice_storage_key(copy.handle.path_ref()))??;
    // A version's copy that cannot be opened matters only when the practice store has nothing.
    let version = access.practice_dir();
    let stored = version.as_ref().ok().and_then(Option::as_ref);
    if !context
        .pgn_repository
        .carry_practice(key, &target, stored)?
    {
        version?;
    }
    Ok(())
}

/// Creates a new file from one version, next to the original or (for a removed file) wherever
/// the renderer chose. The copy of a removed file gets the newest practice progress still stored
/// for it; beside a file that still exists a copy has none, or each position would be asked twice.
pub(crate) fn restore_version_as_copy_blocking(
    store: &VersionStore,
    context: &CopyContext,
    source: &VersionSource,
    id: &str,
    destination: CopyDestination,
    cancellation: &CancellationToken,
) -> Result<RestoredCopy, Error> {
    let (key, expected) = source_key(store, &context.authority, source)?;
    store.with_version(&key, id, |access| {
        if expected.is_some_and(|kind| kind != access.kind()) {
            return Err(Error::InvalidInput("unknown version".into()));
        }
        match (access.kind(), destination) {
            (
                VersionKind::Pgn,
                CopyDestination::File {
                    workspace,
                    parent,
                    name,
                    metadata,
                },
            ) => {
                // Asked before the copy exists, which may take the removed file's own path.
                let removed = is_removed(&context.authority, &key)?;
                let entry = crate::file_workspace::create_owned_workspace_file_blocking(
                    workspace.clone(),
                    parent,
                    name,
                    metadata,
                    CreatedFileContent::Stream {
                        source: access.open_payload()?,
                        size: access.version.size,
                    },
                    &context.authority,
                    &context.workspace_mutation,
                    &context.pgn_repository,
                    cancellation,
                    None,
                )?;
                let practice_missing = removed
                    && carry_practice(context, &key, access, &entry)
                        .inspect_err(|error| {
                            log::warn!(
                                "a removed file was restored without its practice progress: {}",
                                error.diagnostic()
                            );
                        })
                        .is_err();
                crate::file_workspace::reconcile_workspace_collections(
                    &context.authority,
                    &workspace,
                )?;
                Ok(RestoredCopy::File {
                    entry,
                    practice_missing,
                })
            }
            (
                VersionKind::Database,
                CopyDestination::Database {
                    root,
                    target,
                    filename,
                    title,
                },
            ) => Ok(RestoredCopy::Database {
                file: copy_database_version_blocking(
                    access,
                    &context.authority,
                    &context.database_repository,
                    &context.search_cache,
                    root,
                    target,
                    filename,
                    &title,
                    cancellation,
                )?,
            }),
            _ => Err(Error::InvalidInput(
                "a version is copied into a file of its own kind".into(),
            )),
        }
    })
}

#[tauri::command]
#[specta::specta]
pub async fn restore_version_as_copy(
    source: VersionSource,
    id: String,
    destination: CopyDestination,
    state: tauri::State<'_, AppState>,
) -> Result<RestoredCopy, Error> {
    // A database source or destination resolves a database capability.
    state
        .folder_switch
        .wait_for_migration(FolderSwitchKind::Database, None)
        .await?;
    let store = store(&state)?;
    let context = CopyContext {
        authority: state.pgn_path_authority.clone(),
        workspace_mutation: Arc::clone(&state.workspace_mutation),
        pgn_repository: state.pgn_repository.clone(),
        database_repository: Arc::clone(&state.database_repository),
        search_cache: Arc::clone(&state.search_cache),
    };
    let lease = state.operations.accept("restore_version_as_copy")?;
    let cancellation = lease.token();
    crate::infra::operations::run_native_operation(lease, "restore_version_as_copy", async move {
        BLOCKING_GATEWAY
            .spawn_cancellable(cancellation, move |token| {
                restore_version_as_copy_blocking(&store, &context, &source, &id, destination, token)
            })
            .await
    })
    .await
}

/// Removes every version of a file that no longer exists (Settings "Versions of removed
/// files"). A bucket id names no live capability, so no folder migration can change it.
#[tauri::command]
#[specta::specta]
pub async fn delete_removed_versions(
    bucket: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let store = store(&state)?;
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "delete_removed_versions",
        move || match store.key_for_bucket(&bucket)? {
            Some(key) => store.delete_bucket(&key),
            None => Ok(()),
        },
    )
    .await
}

/// Type and tags of a removed PGN file whose index an older Studio wrote without them: only a
/// repertoire has practice progress.
fn assumed_metadata(versions: &[StoredVersion]) -> WorkspaceMetadata {
    let file_type = if versions.iter().any(|version| version.has_practice) {
        WorkspaceFileType::Repertoire
    } else {
        WorkspaceFileType::Game
    };
    WorkspaceMetadata {
        file_type,
        tags: Vec::new(),
    }
}

/// Space used per kind and the files whose versions outlived them.
pub(crate) fn overview_blocking(
    store: &VersionStore,
    authority: &SharedPathAuthority,
) -> Result<VersionHistoryOverview, Error> {
    let mut overview = VersionHistoryOverview {
        pgn_bytes: 0.0,
        database_bytes: 0.0,
        removed: Vec::new(),
    };
    for summary in store.summaries()? {
        match summary.kind {
            VersionKind::Pgn => overview.pgn_bytes += summary.bytes as f64,
            VersionKind::Database => overview.database_bytes += summary.bytes as f64,
        }
        if summary.version_count == 0 || !is_removed(authority, &summary.key)? {
            continue;
        }
        let versions = store.list(&summary.key)?;
        let metadata = match summary.kind {
            VersionKind::Pgn => Some(
                summary
                    .metadata
                    .unwrap_or_else(|| assumed_metadata(&versions)),
            ),
            VersionKind::Database => None,
        };
        overview.removed.push(RemovedFileVersions {
            bucket: super::store::bucket_leaf(&summary.key),
            metadata,
            versions: versions.into_iter().map(FileVersion::from).collect(),
            kind: summary.kind,
            display_name: summary.display_name,
            bytes: summary.bytes as f64,
        });
    }
    overview
        .removed
        .sort_by(|left, right| left.display_name.cmp(&right.display_name));
    Ok(overview)
}

#[tauri::command]
#[specta::specta]
pub async fn version_history_overview(
    state: tauri::State<'_, AppState>,
) -> Result<VersionHistoryOverview, Error> {
    let store = store(&state)?;
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "version_history_overview",
        move || overview_blocking(&store, &authority),
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn delete_all_versions(state: tauri::State<'_, AppState>) -> Result<(), Error> {
    let store = store(&state)?;
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "delete_all_versions",
        move || store.delete_all(),
    )
    .await
}
