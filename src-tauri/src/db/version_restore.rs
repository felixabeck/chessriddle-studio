//! Restoring a database version (d-20261201-07).
//!
//! The version is copied back into the live file through SQLite's online backup API while the
//! repository holds the database exclusively, so the live file keeps its inode (its capability
//! and stable key stay valid) and SQLite owns its own WAL handling. The restored file gets a
//! `DataRevision` above every value the live file ever had, which invalidates the search index
//! and every renderer cache keyed on the revision exactly like an ordinary edit.

use super::{
    bound_sqlite::{open_bound_rusqlite, SqliteMode},
    content_validation, guard_database_mutation,
    online_history::ONLINE_HISTORY_INFO,
    DatabaseRepository,
};
use crate::infra::path_authority::Place;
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
pub enum DatabaseRestoreError {
    /// The current state could not be saved as a version first (a damaged file, a full disk).
    /// The renderer asks the user and retries with `skip_safety_version`.
    SafetyVersionFailed,
    /// The database could not be held exclusively right now (in use, being moved or deleted);
    /// nothing was written.
    Unavailable(Error),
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
    replace_database_in_place_blocking(
        store,
        repository,
        search_cache,
        authority,
        file,
        key,
        SafetyVersion {
            skip: skip_safety_version,
            reason: VersionReason::BeforeRestore,
            protect: Some(id),
        },
        cancellation,
        |target| {
            store.with_version(key, id, |access| {
                if access.kind() != VersionKind::Database {
                    return Err(Error::InvalidInput("unknown version".into()));
                }
                let previous = live_data_revision(target);
                // The version may be older than the mark, or carry one the file never had. A
                // damaged file has no readable mark, so the version's own stays.
                let mark = read_info(target, &[ONLINE_HISTORY_INFO]).ok();
                if skip_safety_version {
                    // Only "Restore anyway" reaches a file the safety capture could not read.
                    reset_unreadable_database(target)?;
                }
                crate::db::bound_sqlite::backup_bound_database(
                    &access.database_target()?,
                    target,
                    cancellation,
                )?;
                if let Some(mark) = mark {
                    write_info(target, &mark)?;
                }
                publish_revision_above(target, previous)
            })
        },
    )
}

/// The safety version taken before an in-place replacement.
pub struct SafetyVersion<'a> {
    /// Replace without one (the user chose "Restore anyway" after a failed capture).
    pub skip: bool,
    pub reason: VersionReason,
    /// A version retention must keep while the replacement reads it.
    pub protect: Option<&'a str>,
}

/// Replaces the content of the database `file` in place, the core shared by a version restore and
/// a Library sync download: no background validation scan reads the file, the repository holds it
/// exclusively, a forced safety version is taken first (its failure refuses the replacement), and
/// afterwards cached search results and a remembered validation failure are dropped. `copy`
/// writes the new content into the live target and publishes a revision above the old one.
#[allow(clippy::too_many_arguments)]
pub fn replace_database_in_place_blocking(
    store: &VersionStore,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    authority: &SharedPathAuthority,
    file: &DatabaseHandle,
    key: &str,
    safety: SafetyVersion<'_>,
    cancellation: &CancellationToken,
    copy: impl FnOnce(&DatabaseFileTarget) -> Result<(), Error>,
) -> Result<(), DatabaseRestoreError> {
    guard_database_mutation(authority, file, PathOperation::DatabaseMutate)?;
    let target = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
        authority.database_file_target(file, PathOperation::DatabaseMutate)
    })??;
    // Background validation scans read the file outside the pool; they finish and no new one
    // starts while the replacement writes, exactly as for a delete or move.
    let _validation = content_validation::begin_delete(repository, target.path(), cancellation)
        .map_err(unavailable)?;
    // The safety capture takes this bucket's lock itself, so it runs before a version copy takes
    // it; `protect` keeps retention from dropping the version being restored.
    let result = repository.move_exclusive_cancellable(&target, cancellation, || {
        if !safety.skip {
            match capture_database(
                store,
                key,
                &target,
                CaptureMode::Forced,
                safety.reason,
                safety.protect,
                cancellation,
            ) {
                Ok(_) => {}
                Err(Error::Cancellation) => return Err(Error::Cancellation),
                Err(error) => {
                    log::warn!(
                        "safety version before a database replacement failed: {}",
                        error.diagnostic()
                    );
                    return Ok(Err(DatabaseRestoreError::SafetyVersionFailed));
                }
            }
        }
        // A failed copy is a failed replacement; only the exclusive hold failing means "in use".
        Ok(copy(&target).map_err(DatabaseRestoreError::Failed))
    });
    match result {
        Ok(Ok(())) => {
            search_cache.invalidate_database(&target);
            // A failure recorded for the replaced content no longer describes the file.
            content_validation::forget(repository, target.path());
            Ok(())
        }
        Ok(Err(DatabaseRestoreError::Failed(error))) => {
            // The copy may have started before it failed, so cached results go either way.
            search_cache.invalidate_database(&target);
            Err(DatabaseRestoreError::Failed(error))
        }
        Ok(Err(error)) => Err(error),
        Err(error) => Err(unavailable(error)),
    }
}

/// A failure to hold the database exclusively; a cancellation stays a cancellation.
fn unavailable(error: Error) -> DatabaseRestoreError {
    match error {
        Error::Cancellation => DatabaseRestoreError::Failed(Error::Cancellation),
        error => DatabaseRestoreError::Unavailable(error),
    }
}

/// Copies the database `source` into the live `target` for a Library sync download, only while
/// `target` still has `expected_revision`. The live title and description stay: the download
/// replaces the games, not the name the user sees.
pub fn copy_download_into_database(
    source: &DatabaseFileTarget,
    target: &DatabaseFileTarget,
    expected_revision: u64,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let previous = live_data_revision(target);
    // A database that never stored a revision reads as revision 0, as the scan reports it.
    if previous.unwrap_or(0) != expected_revision {
        return Err(Error::StaleGame);
    }
    let kept = read_info(target, &["Title", "Description"])?;
    crate::db::bound_sqlite::backup_bound_database(source, target, cancellation)?;
    write_info(target, &kept)?;
    publish_revision_above(target, previous)
}

/// The values of the `Info` rows `names`; `None` for a row the database does not have.
fn read_info(
    target: &DatabaseFileTarget,
    names: &[&'static str],
) -> Result<Vec<(&'static str, Option<String>)>, Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadOnly, "database")?;
    names
        .iter()
        .map(|name| {
            connection
                .query_row("SELECT Value FROM Info WHERE Name = ?1", [name], |row| {
                    row.get::<_, Option<String>>(0)
                })
                .map(|value| (*name, value))
                .or_else(|error| match error {
                    rusqlite::Error::QueryReturnedNoRows => Ok((*name, None)),
                    error => {
                        log::warn!("database info read failed: {error}");
                        Err(Error::Conflict("database info could not be read".into()))
                    }
                })
        })
        .collect()
}

/// Writes `Info` rows; a `None` value removes the row.
fn write_info(
    target: &DatabaseFileTarget,
    values: &[(&'static str, Option<String>)],
) -> Result<(), Error> {
    let connection = open_bound_rusqlite(target, SqliteMode::ReadWrite, "database")?;
    for (name, value) in values {
        let result = match value {
            Some(value) => connection.execute(
                "INSERT INTO Info (Name, Value) VALUES (?1, ?2)
                 ON CONFLICT(Name) DO UPDATE SET Value = excluded.Value",
                [*name, value.as_str()],
            ),
            None => connection.execute("DELETE FROM Info WHERE Name = ?1", [*name]),
        };
        result.map_err(|error| {
            log::warn!("database info write failed: {error}");
            Error::Conflict("database info could not be written".into())
        })?;
    }
    Ok(())
}

/// "Restore as copy" for a database version: a new database in the Databases folder, filled
/// from the version through SQLite's online backup and given `title`.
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
    create_filled_database_blocking(
        authority,
        repository,
        search_cache,
        root,
        target,
        filename,
        |created| {
            crate::db::bound_sqlite::backup_bound_database(
                &access.database_target()?,
                created,
                cancellation,
            )?;
            // The copy is the user's own database, also when the version holds downloaded games.
            write_info(created, &[(ONLINE_HISTORY_INFO, None)])?;
            crate::version_history::set_database_title(created, title)
        },
    )
}

/// Creates the database `filename` in the Databases folder and fills it with `fill`. A database
/// whose filling fails or is cancelled half-way is deleted again, so no empty database is left
/// in the Library ("Restore as copy", a Library sync download).
pub fn create_filled_database_blocking(
    authority: &SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &SearchCache,
    root: crate::infra::path_authority::DatabaseRootHandle,
    target: crate::infra::path_authority::DatabaseCreateTarget,
    filename: String,
    fill: impl FnOnce(&crate::infra::path_authority::DatabaseFileTarget) -> Result<(), Error>,
) -> Result<DatabaseHandle, Error> {
    let file = crate::workspace_commands::create_workspace_database_blocking(
        authority, root, filename, target,
    )?;
    let filled = (|| {
        let created = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.database_file_target(&file, PathOperation::DatabaseMutate)
        })??;
        fill(&created)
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
                "incomplete new database could not be removed: {}",
                cleanup.diagnostic()
            );
        }
        return Err(Error::with_cleanup(error, cleanup));
    }
    Ok(file)
}
