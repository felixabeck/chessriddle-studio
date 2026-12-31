//! Version history: Studio keeps earlier states of Library PGN files and of game databases whose
//! history the user switched on, and restores them on request (feedback row 20, d-20261201-07).
//!
//! The store lives in the app-owned `version-history` directory and is owned by the PGN and
//! database repositories, which take a version right before they change a file. Capture is best
//! effort: a failed capture is logged and never fails the edit it precedes.

pub mod commands;
pub mod store;

use crate::{
    db::bound_sqlite::{open_bound_rusqlite, SqliteMode},
    error::Error,
    infra::path_authority::{
        DatabaseFileTarget, DatabaseHandle, FileWorkspaceHandle, PathOperation, Place,
        SharedPathAuthority,
    },
    pgn::PgnRepository,
};
use std::sync::Arc;
use store::{
    write_database_payload, CaptureMode, CapturedPayload, StoredVersion, VersionKind,
    VersionReason, VersionStore,
};
use tokio_util::sync::CancellationToken;

fn read_failed(subject: &str, error: rusqlite::Error) -> Error {
    log::warn!("{subject} could not be read: {error}");
    Error::Conflict(format!("{subject} could not be read"))
}

/// Game count and title of a database file, read from `Info` (kept by every import and edit)
/// with a `COUNT(*)` fallback for the count. Refuses a file without a `Games` table yet.
pub(crate) fn database_version_info(
    target: &DatabaseFileTarget,
) -> Result<(u64, Option<String>), Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadOnly, "database version")?;
    let initialised: i64 = connection
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'Games'",
            [],
            |row| row.get(0),
        )
        .map_err(|error| read_failed("database version", error))?;
    if initialised == 0 {
        return Err(Error::Conflict(UNINITIALISED_DATABASE.into()));
    }
    let info = |name: &str| -> Option<String> {
        connection
            .query_row("SELECT Value FROM Info WHERE Name = ?1", [name], |row| {
                row.get(0)
            })
            .ok()
            .flatten()
    };
    let title = info("Title");
    if let Some(count) = info("GameCount").and_then(|value| value.parse::<u64>().ok()) {
        return Ok((count, title));
    }
    let count: i64 = connection
        .query_row("SELECT count(*) FROM Games", [], |row| row.get(0))
        .map_err(|error| read_failed("database version", error))?;
    Ok((count.max(0) as u64, title))
}

/// Switches a freshly written version copy to rollback journaling, so reading it later (count,
/// restore, copy) never creates `-wal`/`-shm` files inside the store.
pub(crate) fn detach_from_wal(target: &DatabaseFileTarget) -> Result<(), Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadWrite, "database version")?;
    let mode: String = connection
        .query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))
        .map_err(|error| read_failed("database version journal mode", error))?;
    if !mode.eq_ignore_ascii_case("delete") {
        return Err(Error::Conflict(
            "database version journal could not be set".into(),
        ));
    }
    Ok(())
}

/// Gives a database created by "Restore as copy" its own title, so the Library does not show
/// two databases with the same name.
pub(crate) fn set_database_title(target: &DatabaseFileTarget, title: &str) -> Result<(), Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadWrite, "restored copy")?;
    connection
        .execute(
            "INSERT INTO Info (Name, Value) VALUES ('Title', ?1)
             ON CONFLICT(Name) DO UPDATE SET Value = excluded.Value",
            [title],
        )
        .map_err(|error| read_failed("restored copy", error))?;
    Ok(())
}

const UNINITIALISED_DATABASE: &str = "database has no games table yet";

fn database_display_name(target: &DatabaseFileTarget) -> String {
    target.leaf().to_string_lossy().into_owned()
}

/// Takes a version of `target` before a database mutation, when the user switched history on
/// for this database. Runs inside the repository write lock, after the linked-collection guard,
/// so linked-collection caches never reach the store and no other writer changes the file while
/// it is copied.
pub(crate) fn capture_database_before_mutation(
    store: Option<&Arc<VersionStore>>,
    authority: &SharedPathAuthority,
    file: &DatabaseHandle,
    target: &DatabaseFileTarget,
    cancellation: &CancellationToken,
) {
    let result = capture_database_if_enabled(
        store,
        authority,
        file,
        target,
        CaptureMode::Throttled,
        cancellation,
    );
    match result {
        Ok(()) | Err(Error::Cancellation) => {}
        Err(Error::Conflict(message)) if message == UNINITIALISED_DATABASE => {}
        Err(error) => log::warn!(
            "database version could not be taken: {}",
            error.diagnostic()
        ),
    }
}

/// Saves the database as a version before a change that rewrites all of it (a renumber), when
/// version history is on for it. Unlike `capture_database_before_mutation` it is not throttled,
/// and a failed capture is returned so the change does not run without its version.
pub(crate) fn capture_database_before_rewrite(
    store: Option<&Arc<VersionStore>>,
    authority: &SharedPathAuthority,
    file: &DatabaseHandle,
    target: &DatabaseFileTarget,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    capture_database_if_enabled(
        store,
        authority,
        file,
        target,
        CaptureMode::Forced,
        cancellation,
    )
}

/// Captures `target` as an edit version in `mode` when history is on for the database.
fn capture_database_if_enabled(
    store: Option<&Arc<VersionStore>>,
    authority: &SharedPathAuthority,
    file: &DatabaseHandle,
    target: &DatabaseFileTarget,
    mode: CaptureMode,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let Some(store) = store else {
        return Ok(());
    };
    let key = authority.with_mut(|authority| authority.practice_storage_key(file.path_ref()))??;
    if !store.database_enabled(&key)? {
        return Ok(());
    }
    capture_database(
        store,
        &key,
        target,
        mode,
        VersionReason::Edit,
        None,
        cancellation,
    )
    .map(|_| ())
}

/// Keeps the type and tags of a file with versions current after Studio wrote them. Best effort
/// like a capture: the metadata is already saved, and the next version records it again.
pub(crate) fn record_file_metadata(
    repository: &PgnRepository,
    authority: &SharedPathAuthority,
    file: &FileWorkspaceHandle,
) {
    let record = || -> Result<(), Error> {
        let Some(store) = repository.version_store()? else {
            return Ok(());
        };
        let key =
            authority.with_mut(|authority| authority.practice_storage_key(file.path_ref()))??;
        let resolved = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.resolve(file.path_ref(), PathOperation::ReadPgn, &[])
        })??;
        let (directory, entry) = resolved.pgn_directory_entry()?;
        store.record_metadata(&key, || {
            crate::file_workspace::metadata_from(&directory, &entry)
        })
    };
    if let Err(error) = record() {
        log::warn!(
            "version history could not record a file's type: {}",
            error.diagnostic()
        );
    }
}

#[allow(clippy::too_many_arguments)]
pub fn capture_database(
    store: &VersionStore,
    key: &str,
    target: &DatabaseFileTarget,
    mode: CaptureMode,
    reason: VersionReason,
    protect: Option<&str>,
    cancellation: &CancellationToken,
) -> Result<Option<StoredVersion>, Error> {
    store.capture(
        key,
        VersionKind::Database,
        &database_display_name(target),
        mode,
        reason,
        protect,
        Box::new(|bucket, leaf, _| {
            let (game_count, title) = write_database_payload(bucket, leaf, target, cancellation)?;
            Ok(CapturedPayload {
                game_count,
                has_practice: false,
                display_name: title,
            })
        }),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::path_authority::{
        ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
    };

    fn make_database(path: &std::path::Path, games: i64) {
        let connection = rusqlite::Connection::open(path).unwrap();
        connection
            .execute_batch(
                "PRAGMA journal_mode = WAL;
                 CREATE TABLE Games (ID INTEGER PRIMARY KEY);
                 CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);",
            )
            .unwrap();
        for _ in 0..games {
            connection
                .execute("INSERT INTO Games DEFAULT VALUES", [])
                .unwrap();
        }
        connection
            .execute(
                "INSERT INTO Info (Name, Value) VALUES ('GameCount', ?1)",
                [games.to_string()],
            )
            .unwrap();
    }

    #[test]
    fn database_capture_copies_contents_and_records_game_count() {
        let temp = tempfile::tempdir().unwrap();
        let root = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .unwrap();
        let store = VersionStore::open(root);
        let live = temp.path().join("games.db3");
        make_database(&live, 3);
        let target = DatabaseFileTarget::for_test_path(&live).unwrap();
        let version = capture_database(
            &store,
            "db-key",
            &target,
            CaptureMode::Forced,
            VersionReason::Edit,
            None,
            &CancellationToken::new(),
        )
        .unwrap()
        .unwrap();
        assert_eq!(version.game_count, 3);
        assert!(version.size > 0);
        let copied = store
            .with_version("db-key", &version.id, |access| {
                database_version_info(&access.database_target()?)
            })
            .unwrap();
        assert_eq!(copied.0, 3);
    }

    #[test]
    fn uninitialised_database_is_not_versioned() {
        let temp = tempfile::tempdir().unwrap();
        let root = ensure_app_owned_default_dir(
            &AppDataDir::for_test(temp.path()),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .unwrap();
        let store = VersionStore::open(root);
        let live = temp.path().join("empty.db3");
        std::fs::write(&live, b"").unwrap();
        let target = DatabaseFileTarget::for_test_path(&live).unwrap();
        let error = capture_database(
            &store,
            "empty",
            &target,
            CaptureMode::Forced,
            VersionReason::Edit,
            None,
            &CancellationToken::new(),
        )
        .unwrap_err();
        assert!(matches!(error, Error::Conflict(message) if message == UNINITIALISED_DATABASE));
        assert!(store.list("empty").unwrap().is_empty());
    }
}
