//! Restoring a database version (d-20261201-07).
//!
//! The version is copied back into the live file through SQLite's online backup API while the
//! repository holds the database exclusively, so the live file keeps its inode (its capability
//! and stable key stay valid) and SQLite owns its own WAL handling. The restored file gets a
//! `DataRevision` above every value the live file ever had, which invalidates the search index
//! and every renderer cache keyed on the revision exactly like an ordinary edit.

use super::{
    bound_sqlite::{open_bound_rusqlite, SqliteMode},
    content_validation, guard_database_mutation, DatabaseRepository,
};
use crate::{
    error::Error,
    infra::path_authority::{
        DatabaseFileTarget, DatabaseHandle, PathOperation, SharedPathAuthority,
    },
    version_history::{
        capture_database,
        store::{CaptureMode, VersionKind, VersionReason, VersionStore},
    },
    SearchCache,
};
use tokio_util::sync::CancellationToken;

/// Why a database restore did not run.
#[derive(Debug)]
pub(crate) enum DatabaseRestoreError {
    /// The current state could not be saved as a version first (a damaged file, a full disk).
    /// The renderer asks the user and retries with `skip_safety_version`.
    SafetyVersionFailed,
    Failed(Error),
}

impl From<Error> for DatabaseRestoreError {
    fn from(error: Error) -> Self {
        Self::Failed(error)
    }
}

fn data_revision(connection: &rusqlite::Connection) -> Option<u64> {
    connection
        .query_row(
            "SELECT Value FROM Info WHERE Name = 'DataRevision'",
            [],
            |row| row.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten()
        .and_then(|value| value.parse().ok())
}

/// The live file's revision before the restore; `None` when it cannot be read (a damaged file).
fn live_data_revision(target: &DatabaseFileTarget) -> Option<u64> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadOnly, "database").ok()?;
    data_revision(&connection)
}

fn publish_revision_above(target: &DatabaseFileTarget, previous: Option<u64>) -> Result<(), Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadWrite, "restored database")?;
    let restored = data_revision(&connection).unwrap_or(0);
    let next = previous
        .unwrap_or(0)
        .max(restored)
        .checked_add(1)
        .and_then(|next| i64::try_from(next).ok())
        .ok_or_else(|| Error::InvalidInput("DataRevision overflow".into()))?;
    connection
        .execute(
            "INSERT INTO Info (Name, Value) VALUES ('DataRevision', ?1)
             ON CONFLICT(Name) DO UPDATE SET Value = excluded.Value",
            [next.to_string()],
        )
        .map_err(|error| {
            log::warn!("restored database revision write failed: {error}");
            Error::Conflict("restored database revision could not be written".into())
        })?;
    Ok(())
}

/// Empties a live database whose schema SQLite cannot read, so "Restore anyway" can copy a
/// version into it: the online backup cannot write into a file whose header is damaged.
/// SQLite documents `SQLITE_DBCONFIG_RESET_DATABASE` + `VACUUM` as working on badly corrupted
/// files. A readable file is left alone; its content is replaced by the backup itself.
fn reset_unreadable_database(target: &DatabaseFileTarget) -> Result<(), Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadWrite, "damaged database")?;
    let readable = connection
        .query_row("SELECT count(*) FROM sqlite_master", [], |row| {
            row.get::<_, i64>(0)
        })
        .is_ok();
    if readable {
        return Ok(());
    }
    log::warn!("restoring over a database SQLite cannot read; its content is reset first");
    let reset = |enable: bool| {
        connection
            .set_db_config(
                rusqlite::config::DbConfig::SQLITE_DBCONFIG_RESET_DATABASE,
                enable,
            )
            .map(|_| ())
    };
    reset(true)
        .and_then(|()| connection.execute_batch("VACUUM"))
        .and_then(|()| reset(false))
        .map_err(|error| {
            log::warn!("damaged database reset failed: {error}");
            Error::Conflict("the damaged database could not be replaced".into())
        })
}

/// Restores version `id` of the database `file` (stable key `key`) in place.
#[allow(clippy::too_many_arguments)]
pub(crate) fn restore_database_version_blocking(
    store: &VersionStore,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    authority: &SharedPathAuthority,
    file: &DatabaseHandle,
    key: &str,
    id: &str,
    skip_safety_version: bool,
    cancellation: &CancellationToken,
) -> Result<(), DatabaseRestoreError> {
    guard_database_mutation(authority, file, PathOperation::DatabaseMutate)?;
    let target = authority
        .with_mut(|authority| authority.database_file_target(file, PathOperation::DatabaseMutate))
        .map_err(Error::from)??;
    // Background validation scans read the file outside the pool; they finish and no new one
    // starts while the restore writes, exactly as for a delete or move.
    let _validation = content_validation::begin_delete(repository, target.path(), cancellation)?;
    // The safety capture takes this bucket's lock itself, so it runs before `with_version`
    // takes it for the copy; it protects `id` so retention cannot drop the version restored.
    let result = repository.move_exclusive_cancellable(&target, cancellation, || {
        if !skip_safety_version {
            match capture_database(
                store,
                key,
                &target,
                CaptureMode::Forced,
                VersionReason::BeforeRestore,
                Some(id),
                cancellation,
            ) {
                Ok(_) => {}
                Err(Error::Cancellation) => return Err(Error::Cancellation),
                Err(error) => {
                    log::warn!(
                        "safety version before database restore failed: {}",
                        error.diagnostic()
                    );
                    return Ok(Err(DatabaseRestoreError::SafetyVersionFailed));
                }
            }
        }
        store.with_version(key, id, |access| {
            if access.kind != VersionKind::Database {
                return Err(Error::InvalidInput("unknown version".into()));
            }
            let previous = live_data_revision(&target);
            if skip_safety_version {
                // Only "Restore anyway" reaches a file the safety capture could not read.
                reset_unreadable_database(&target)?;
            }
            crate::db::bound_sqlite::backup_bound_database(
                &access.database_target()?,
                &target,
                cancellation,
            )?;
            publish_revision_above(&target, previous)
        })?;
        Ok(Ok(()))
    });
    match result {
        Ok(Ok(())) => {
            search_cache.invalidate_database(&target);
            // A failure recorded for the replaced content no longer describes the file.
            content_validation::forget(repository, target.path());
            Ok(())
        }
        Ok(Err(error)) => Err(error),
        Err(error) => {
            // The copy may have started before it failed, so cached results go either way.
            search_cache.invalidate_database(&target);
            Err(DatabaseRestoreError::Failed(error))
        }
    }
}

/// "Restore as copy" for a database version: a new database in the Databases folder, filled
/// from the version through SQLite's online backup and given `title`. A copy that fails or is
/// cancelled half-way is deleted again, so no empty database is left in the Library.
#[allow(clippy::too_many_arguments)]
pub(crate) fn copy_database_version_blocking(
    access: &crate::version_history::store::VersionAccess<'_>,
    authority: &SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    root: crate::infra::path_authority::DatabaseRootHandle,
    target: crate::infra::path_authority::DatabaseCreateTarget,
    filename: String,
    title: &str,
    cancellation: &CancellationToken,
) -> Result<DatabaseHandle, Error> {
    let file = crate::workspace_commands::create_workspace_database_blocking(
        authority, root, filename, target,
    )?;
    let filled = (|| {
        let created = authority
            .with_mut(|authority| {
                authority.database_file_target(&file, PathOperation::DatabaseMutate)
            })
            .map_err(Error::from)??;
        crate::db::bound_sqlite::backup_bound_database(
            &access.database_target()?,
            &created,
            cancellation,
        )?;
        crate::version_history::set_database_title(&created, title)
    })();
    if let Err(error) = filled {
        let cleanup = super::deletion::delete_database_blocking(
            authority,
            repository,
            search_cache,
            file,
            &CancellationToken::new(),
        );
        if let Err(cleanup) = &cleanup {
            log::warn!(
                "incomplete restored copy could not be removed: {}",
                cleanup.diagnostic()
            );
        }
        return Err(Error::with_cleanup(error, cleanup));
    }
    Ok(file)
}
