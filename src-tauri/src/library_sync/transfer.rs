//! Getting a website version onto this device: checking a download and writing it into a PGN
//! file or a game database, in place (a pull) or as a new item (Get, "Keep both").

use crate::infra::path_authority::Place;
use crate::{
    db::{
        import::{check_download_pgn, import_download_into_scratch, DownloadImportError},
        version_restore::{
            copy_download_into_database, replace_database_in_place_blocking, DatabaseRestoreError,
            SafetyVersion,
        },
        DatabaseRepository,
    },
    error::Error,
    file_workspace::{CreatedFileContent, WorkspaceFileType, WorkspaceMetadata},
    infra::path_authority::{
        AuthorizedDir, DatabaseCreateTarget, DatabaseHandle, DatabaseRootHandle,
        FileWorkspaceHandle, PathOperation, SharedPathAuthority,
    },
    library_sync::{
        wire::{LibraryFileKind, LIBRARY_MAX_BYTES, LIBRARY_MAX_GAMES},
        LibrarySyncTransferProblem,
    },
    version_history::store::{VersionReason, VersionStore},
    SearchCache,
};
use sha2::{Digest, Sha256};
use std::{
    ffi::{OsStr, OsString},
    io::Write,
    sync::{Arc, Mutex},
};
use tokio_util::sync::CancellationToken;

/// Leaf of the app-owned folder holding scratch files of downloads in progress.
pub(super) const SCRATCH_DIR: &str = "downloads";
/// Collision suffixes tried for a new item's name before giving up.
const MAX_NAME_ATTEMPTS: u32 = 50;
/// UTF-8 bytes of a website name kept for a new local item: with " (50)", the extension and a
/// sidecar suffix the leaf stays under 255 bytes (Linux, macOS) and 255 UTF-16 units (Windows).
const MAX_LEAF_STEM_BYTES: usize = 200;

/// What applying or creating from a download did.
#[derive(Debug)]
pub(crate) enum TransferOutcome<T> {
    Done(T),
    /// The local item changed since it was scanned, or is in use right now; nothing was written.
    Stale,
    Failed(LibrarySyncTransferProblem),
}

/// The application parts writing a download needs.
#[derive(Clone)]
pub(crate) struct TransferContext {
    pub authority: SharedPathAuthority,
    pub workspace_mutation: Arc<Mutex<()>>,
    pub pgn_repository: crate::pgn::PgnRepository,
    pub database_repository: Arc<DatabaseRepository>,
    pub search_cache: Arc<SearchCache>,
    pub state_dir: Arc<AuthorizedDir>,
}

pub(crate) fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn check_problem(error: DownloadImportError) -> LibrarySyncTransferProblem {
    match error {
        DownloadImportError::Invalid => LibrarySyncTransferProblem::Invalid,
        DownloadImportError::Failed(error) => {
            log::warn!(
                "library sync could not check a download: {}",
                error.diagnostic()
            );
            LibrarySyncTransferProblem::LocalWrite
        }
    }
}

/// Replaces the PGN `file` (scanned at `expected_revision`) with a download. Returns the hash of
/// the written bytes.
pub(crate) async fn apply_pgn_download(
    context: &TransferContext,
    file: &FileWorkspaceHandle,
    expected_revision: String,
    bytes: Vec<u8>,
    cancellation: CancellationToken,
) -> Result<TransferOutcome<String>, Error> {
    let checked = bytes.clone();
    let check = crate::BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            Ok(check_download_pgn(&checked, LIBRARY_MAX_GAMES, token))
        })
        .await?;
    if let Err(error) = check {
        return match error {
            DownloadImportError::Failed(Error::Cancellation) => Err(Error::Cancellation),
            error => Ok(TransferOutcome::Failed(check_problem(error))),
        };
    }
    let sha = sha256_hex(&bytes);
    match crate::pgn::replace_pgn_with_download(
        context.authority.clone(),
        context.pgn_repository.clone(),
        file,
        expected_revision,
        bytes,
        cancellation,
    )
    .await
    {
        Ok(()) => Ok(TransferOutcome::Done(sha)),
        Err(Error::Cancellation) => Err(Error::Cancellation),
        Err(Error::StaleGame) => Ok(TransferOutcome::Stale),
        Err(error) if crate::pgn::is_download_version_failure(&error) => Ok(
            TransferOutcome::Failed(LibrarySyncTransferProblem::SafetyVersion),
        ),
        Err(error) => {
            log::warn!(
                "library sync could not write a download: {}",
                error.diagnostic()
            );
            Ok(TransferOutcome::Failed(
                LibrarySyncTransferProblem::LocalWrite,
            ))
        }
    }
}

/// A scratch database for one download, removed when dropped.
struct ScratchDatabase<'a> {
    dir: AuthorizedDir,
    leaf: OsString,
    /// `Some` until dropped; the target keeps the file bound while it lives.
    target: Option<crate::infra::path_authority::DatabaseFileTarget>,
    repository: &'a DatabaseRepository,
}

impl<'a> ScratchDatabase<'a> {
    fn new(state_dir: &AuthorizedDir, repository: &'a DatabaseRepository) -> Result<Self, Error> {
        let dir = state_dir.ensure_child(OsStr::new(SCRATCH_DIR))?;
        let leaf = OsString::from(format!("{}.db3", uuid::Uuid::new_v4().hyphenated()));
        // An empty file is a new SQLite database; the target resolves only an existing file. A
        // scratch file is removed again after the run, so an uncertain durable rename is fine.
        let _durability = dir.atomic_replace_leaf_identified(&leaf, |_| Ok(()))?;
        let target = dir.database_target(&leaf)?;
        Ok(Self {
            dir,
            leaf,
            target: Some(target),
            repository,
        })
    }

    fn target(&self) -> &crate::infra::path_authority::DatabaseFileTarget {
        // Present until `drop`.
        self.target
            .as_ref()
            .expect("scratch target lives until drop")
    }
}

impl Drop for ScratchDatabase<'_> {
    fn drop(&mut self) {
        let Some(target) = self.target.take() else {
            return;
        };
        // The repository closes its connections and retires the entry first, then the target's
        // own binding goes, so the files can be removed (also on Windows).
        let retired = self.repository.delete_exclusive_cancellable(
            &target,
            &CancellationToken::new(),
            || Ok(()),
        );
        drop(target);
        if let Err(error) = retired {
            log::warn!("library sync scratch database could not be closed: {error}");
        }
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut name = self.leaf.clone();
            name.push(suffix);
            let removed = match self.dir.open_leaf_identified(&name) {
                Ok(identity) => self.dir.remove_leaf_identified(&name, identity),
                Err(error) if error.is_missing_entry() => Ok(()),
                Err(error) => Err(error),
            };
            if let Err(error) = removed {
                log::warn!("library sync scratch file could not be removed: {error}");
            }
        }
    }
}

/// Replaces the content of the database `file` (scanned at `expected_revision`) with a download,
/// keeping its title and description. Returns the hash of the database exported as PGN.
pub(crate) fn apply_database_download_blocking(
    context: &TransferContext,
    store: &VersionStore,
    file: &DatabaseHandle,
    expected_revision: u64,
    bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<TransferOutcome<String>, Error> {
    let scratch = ScratchDatabase::new(&context.state_dir, &context.database_repository)?;
    let sha = match import_download_into_scratch(
        &context.database_repository,
        scratch.target(),
        "",
        bytes,
        LIBRARY_MAX_GAMES,
        LIBRARY_MAX_BYTES,
        cancellation,
    ) {
        Ok(sha) => sha,
        Err(DownloadImportError::Failed(Error::Cancellation)) => return Err(Error::Cancellation),
        Err(error) => return Ok(TransferOutcome::Failed(check_problem(error))),
    };
    let key = context
        .authority
        .with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.database_file_target(file, PathOperation::DatabaseRead)?;
            authority.practice_storage_key(file.path_ref())
        })??;
    match replace_database_in_place_blocking(
        store,
        &context.database_repository,
        &context.search_cache,
        &context.authority,
        file,
        &key,
        SafetyVersion {
            skip: false,
            reason: VersionReason::Edit,
            protect: None,
        },
        cancellation,
        |live| copy_download_into_database(scratch.target(), live, expected_revision, cancellation),
    ) {
        Ok(()) => Ok(TransferOutcome::Done(sha)),
        Err(DatabaseRestoreError::SafetyVersionFailed) => Ok(TransferOutcome::Failed(
            LibrarySyncTransferProblem::SafetyVersion,
        )),
        Err(DatabaseRestoreError::Failed(Error::StaleGame)) => Ok(TransferOutcome::Stale),
        Err(DatabaseRestoreError::Failed(Error::Cancellation)) => Err(Error::Cancellation),
        // A database in use right now (leased, being moved or deleted) is tried again later,
        // not remembered as a failed download; a failed copy is a failure.
        Err(DatabaseRestoreError::Unavailable(error)) => {
            log::debug!("library sync download waits for a database in use: {error}");
            Ok(TransferOutcome::Stale)
        }
        Err(DatabaseRestoreError::Failed(error)) => {
            log::warn!(
                "library sync could not write a database download: {}",
                error.diagnostic()
            );
            Ok(TransferOutcome::Failed(
                LibrarySyncTransferProblem::LocalWrite,
            ))
        }
    }
}

/// A website name as a leaf stem valid on every supported system: characters Windows refuses
/// and control characters become `_`, the length is cut, trailing dots and spaces go, and a
/// reserved device name (checked by path authority's own rule) gets `_` after its first
/// dot-separated part. An empty result becomes `fallback`.
pub(crate) fn portable_stem(name: &str, fallback: &str) -> String {
    let mut replaced = String::new();
    for c in name.chars() {
        let c = if c.is_control()
            || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        {
            '_'
        } else {
            c
        };
        if replaced.len() + c.len_utf8() > MAX_LEAF_STEM_BYTES {
            break;
        }
        replaced.push(c);
    }
    let trimmed = replaced.trim().trim_end_matches(['.', ' ']).to_owned();
    let stem = if trimmed.is_empty() {
        fallback.to_owned()
    } else {
        trimmed
    };
    let leaf = format!("{stem}.pgn");
    let stem =
        if crate::infra::path_authority::windows_component_refusal(OsStr::new(&leaf)).is_some() {
            let (first, rest) = stem.split_at(stem.find('.').unwrap_or(stem.len()));
            format!("{first}_{rest}")
        } else {
            stem
        };
    // Names the Library keeps for itself: a sidecar and its trash folder.
    if stem.to_ascii_lowercase().ends_with(".info")
        || stem == crate::file_workspace::TRASH_DIRECTORY
    {
        format!("{stem}_")
    } else {
        stem
    }
}

fn numbered(stem: &str, attempt: u32) -> String {
    if attempt == 1 {
        stem.to_owned()
    } else {
        format!("{stem} ({attempt})")
    }
}

fn is_name_taken(error: &Error) -> bool {
    matches!(
        error,
        Error::Conflict(message)
            if message == crate::error::WORKSPACE_FILE_NAME_TAKEN || message == crate::error::DATABASE_FILENAME_TAKEN
    )
}

/// Creates a new PGN file with `bytes` in the workspace root, named after `name` (numbered when
/// taken). Returns the created file's handle and leaf name.
pub(crate) fn create_pgn_from_download_blocking(
    context: &TransferContext,
    workspace: &FileWorkspaceHandle,
    name: &str,
    kind: LibraryFileKind,
    bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<TransferOutcome<(FileWorkspaceHandle, String)>, Error> {
    if let Err(error) = check_download_pgn(bytes, LIBRARY_MAX_GAMES, cancellation) {
        return match error {
            DownloadImportError::Failed(Error::Cancellation) => Err(Error::Cancellation),
            error => Ok(TransferOutcome::Failed(check_problem(error))),
        };
    }
    let staging = context.state_dir.ensure_child(OsStr::new(SCRATCH_DIR))?;
    let staged_leaf = OsString::from(format!("{}.pgn", uuid::Uuid::new_v4().hyphenated()));
    let (_, staged_identity) = staging.atomic_replace_leaf_identified(&staged_leaf, |file| {
        file.write_all(bytes)?;
        Ok(())
    })?;
    // A website name may end in ".pgn" already; the created file gets the extension once.
    let stem = portable_stem(name, "ChessRiddle");
    let stem = match stem.len().checked_sub(4) {
        Some(cut)
            if cut > 0
                && stem.is_char_boundary(cut)
                && stem[cut..].eq_ignore_ascii_case(".pgn") =>
        {
            portable_stem(&stem[..cut], "ChessRiddle")
        }
        _ => stem,
    };
    let file_type = match kind {
        LibraryFileKind::Repertoire => WorkspaceFileType::Repertoire,
        LibraryFileKind::Games => WorkspaceFileType::Game,
    };
    let mut outcome = Ok(TransferOutcome::Failed(
        LibrarySyncTransferProblem::LocalWrite,
    ));
    for attempt in 1..=MAX_NAME_ATTEMPTS {
        let source = match staging.open_regular_relative(std::path::Path::new(&staged_leaf)) {
            Ok(source) => source,
            Err(error) => {
                // Falls through to the removal of the staged file below.
                outcome = Err(error);
                break;
            }
        };
        let name = numbered(&stem, attempt);
        let created = crate::file_workspace::create_owned_workspace_file_blocking(
            workspace.clone(),
            workspace.clone(),
            name.clone(),
            WorkspaceMetadata {
                file_type: file_type.clone(),
                tags: Vec::new(),
            },
            CreatedFileContent::Stream {
                source,
                size: bytes.len() as u64,
            },
            &context.authority,
            &context.workspace_mutation,
            &context.pgn_repository,
            cancellation,
            None,
        );
        match created {
            Ok(entry) => {
                // The leaf exactly as the workspace named the file.
                let leaf = crate::file_workspace::pgn_name(&name)?;
                outcome = Ok(TransferOutcome::Done((entry.handle, leaf)));
                break;
            }
            Err(error) if is_name_taken(&error) => continue,
            Err(Error::Cancellation) => {
                outcome = Err(Error::Cancellation);
                break;
            }
            Err(error) => {
                log::warn!(
                    "library sync could not create a file: {}",
                    error.diagnostic()
                );
                break;
            }
        }
    }
    if let Err(error) = staging.remove_leaf_identified(&staged_leaf, staged_identity) {
        log::warn!("library sync staged download could not be removed: {error}");
    }
    if let Err(error) =
        crate::file_workspace::reconcile_workspace_collections(&context.authority, workspace)
    {
        log::warn!("library sync could not refresh linked collections: {error}");
    }
    outcome
}

/// Creates a new game database with a download in the database `root`, titled `title` and named
/// after it (numbered when taken). Returns its handle, its file name and the hash of its PGN
/// export.
pub(crate) fn create_database_from_download_blocking(
    context: &TransferContext,
    root: DatabaseRootHandle,
    title: &str,
    bytes: &[u8],
    cancellation: &CancellationToken,
) -> Result<TransferOutcome<(DatabaseHandle, String, String)>, Error> {
    let scratch = ScratchDatabase::new(&context.state_dir, &context.database_repository)?;
    let sha = match import_download_into_scratch(
        &context.database_repository,
        scratch.target(),
        title,
        bytes,
        LIBRARY_MAX_GAMES,
        LIBRARY_MAX_BYTES,
        cancellation,
    ) {
        Ok(sha) => sha,
        Err(DownloadImportError::Failed(Error::Cancellation)) => return Err(Error::Cancellation),
        Err(error) => return Ok(TransferOutcome::Failed(check_problem(error))),
    };
    let stem = portable_stem(title, "ChessRiddle");
    for attempt in 1..=MAX_NAME_ATTEMPTS {
        let filename = format!("{}.db3", numbered(&stem, attempt));
        let created = crate::db::version_restore::create_filled_database_blocking(
            &context.authority,
            &context.database_repository,
            &context.search_cache,
            root.clone(),
            DatabaseCreateTarget::Root,
            filename.clone(),
            |created| {
                context.database_repository.move_exclusive_cancellable(
                    created,
                    cancellation,
                    || {
                        crate::db::bound_sqlite::backup_bound_database(
                            scratch.target(),
                            created,
                            cancellation,
                        )
                    },
                )
            },
        );
        return match created {
            Ok(file) => Ok(TransferOutcome::Done((file, filename, sha))),
            Err(error) if is_name_taken(&error) => continue,
            Err(Error::Cancellation) => Err(Error::Cancellation),
            Err(error) => {
                log::warn!(
                    "library sync could not create a database: {}",
                    error.diagnostic()
                );
                Ok(TransferOutcome::Failed(
                    LibrarySyncTransferProblem::LocalWrite,
                ))
            }
        };
    }
    Ok(TransferOutcome::Failed(
        LibrarySyncTransferProblem::LocalWrite,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn portable_stem_replaces_reserved_and_invalid_names() {
        assert_eq!(portable_stem("Club: A/B?", "x"), "Club_ A_B_");
        assert_eq!(portable_stem("  ..  ", "ChessRiddle"), "ChessRiddle");
        assert_eq!(portable_stem("CON", "x"), "CON_");
        assert_eq!(portable_stem("com7.final", "x"), "com7_.final");
        assert_eq!(portable_stem("LPT¹.games", "x"), "LPT¹_.games");
        assert_eq!(portable_stem("Ends with dot.", "x"), "Ends with dot");
        assert_eq!(portable_stem("notes.info", "x"), "notes.info_");
        assert_eq!(
            portable_stem(".en-croissant-trash", "x"),
            ".en-croissant-trash_"
        );
        for long in ["ä".repeat(300), "♟".repeat(100), "🏆".repeat(80)] {
            let stem = portable_stem(&long, "x");
            assert!(stem.len() <= MAX_LEAF_STEM_BYTES, "{} bytes", stem.len());
            assert!(stem.len() > MAX_LEAF_STEM_BYTES - 4);
            for leaf in [
                format!("{stem} (50).pgn.info"),
                format!("{stem} (50).db3-journal"),
            ] {
                assert!(leaf.len() <= 255);
                assert!(
                    crate::infra::path_authority::windows_component_refusal(OsStr::new(&leaf))
                        .is_none()
                );
            }
        }
        assert_eq!(numbered("Club", 1), "Club");
        assert_eq!(numbered("Club", 2), "Club (2)");
    }
}
