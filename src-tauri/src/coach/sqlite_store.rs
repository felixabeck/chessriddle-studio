//! Shared descriptor-bound SQLite store owner for Coach storage (`reviews.db3`, `notebook.db3`,
//! `material-files.db3`).
//!
//! Every store lives inside the private app-owned `coach` root (`0o700` on Unix), open lazily on
//! first use via [`AuthorizedDir::database_target`] and [`BoundDatabase`], require the
//! application-data instance lock, run every statement as cancellable work on [`BLOCKING_GATEWAY`],
//! track consecutive runtime storage failures, and cancel + drop their connection on shutdown.
//!
//! The stores differ only in their open policy (recreate on an unusable file vs. keep untouched in
//! `Damaged` / `TooNew` states; the stores of [`open_or_recreate_store`] keep a newer file and
//! recreate a damaged or older one), which is supplied as a closure to [`CoachSqliteStore::run`].
//! No policy removes a file that merely cannot be read ([`OpenExistingError::Unreadable`]).

use std::{
    ffi::OsStr,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use rusqlite::{Connection, ErrorCode, OpenFlags};
use tokio_util::sync::CancellationToken;

use crate::{
    coach::search_text::register_search_function,
    db::{
        bound_sqlite::{BoundConnection, BoundDatabase, SqliteMode},
        sqlite_cancellation,
    },
    error::Error,
    infra::{
        blocking::BLOCKING_GATEWAY,
        fs::{create_regular_at, entry_identity_at, NewEntryAccess},
        path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
        },
    },
};

/// Number of consecutive runtime storage failures (with no success between them) that closes a
/// store as unavailable for the remainder of the run.
pub(crate) const MAX_CONSECUTIVE_STORAGE_FAILURES: u32 = 3;

/// Lifecycle state of a [`CoachSqliteStore`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum StoreLifecycle {
    Ready,
    Unavailable,
    Damaged,
    TooNew,
}

/// Result of a store's lazy open hook.
pub(crate) enum OpenOutcome<T> {
    Opened(T),
    Unavailable(String),
    Damaged(String),
    TooNew(String),
    Cancelled,
}

/// Failure modes when opening and validating an existing SQLite file.
#[derive(Debug)]
pub(crate) enum OpenExistingError {
    /// The file could not be opened, read or written (no permission, a lock, a full disk, a read
    /// error). Says nothing about its content, so it is never a reason to remove the file.
    Unreadable(String),
    /// The content is no usable database: SQLite calls it malformed or no database, the integrity
    /// check found an error, or a required table is missing.
    Damaged(String),
    TooNew {
        found: i32,
        expected: i32,
    },
    WrongVersion {
        found: i32,
        expected: i32,
    },
}

impl OpenExistingError {
    /// A failed statement on an existing file: damage only when SQLite says that the content is
    /// malformed or no database.
    pub(crate) fn from_statement(context: &str, error: &rusqlite::Error) -> Self {
        let reason = format!("{context} failed: {error}");
        match error.sqlite_error_code() {
            Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt) => Self::Damaged(reason),
            _ => Self::Unreadable(reason),
        }
    }

    /// An `integrity_check` result other than "ok". The check reports a page it could not read as a
    /// line of its result and not as an error, so a read error of the disk looks like damage there.
    /// Measured with SQLite 3.39.2 and reads that fail with `EIO`: "Page 2: unable to get the page.
    /// error code=8458" for a page of a table, "On tree page 2 cell 0: failed to get page 7" for
    /// one of a long value, "Main freelist: failed to get page 14" for a free one.
    fn from_integrity_result(result: &str) -> Self {
        let reason = format!("integrity_check returned {result}");
        if result.contains("unable to get the page") || result.contains("failed to get page") {
            Self::Unreadable(reason)
        } else {
            Self::Damaged(reason)
        }
    }
}

impl std::fmt::Display for OpenExistingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Unreadable(reason) | Self::Damaged(reason) => write!(f, "{reason}"),
            Self::TooNew { found, expected } => {
                write!(
                    f,
                    "schema version {found} is newer than expected {expected}"
                )
            }
            Self::WrongVersion { found, expected } => {
                write!(f, "unexpected schema version {found} (expected {expected})")
            }
        }
    }
}

/// Error returned by a synchronous database closure passed to [`CoachSqliteStore::run`].
#[derive(Debug)]
pub(crate) enum StoreOpError<D> {
    Domain(D),
    Sqlite(rusqlite::Error),
    Cancelled,
}

impl<D> From<rusqlite::Error> for StoreOpError<D> {
    fn from(error: rusqlite::Error) -> Self {
        Self::Sqlite(error)
    }
}

/// Error returned by [`CoachSqliteStore::run`].
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum StoreRunError<D> {
    Unavailable,
    Damaged,
    TooNew,
    Storage,
    Cancelled,
    Domain(D),
}

/// The errors a Coach store built on [`CoachSqliteStore`] answers with, so a run's outcome maps
/// the same way in every such store.
pub(crate) trait StoreDomainError: Sized {
    /// The store could not be opened, was damaged, or was written by a newer Studio.
    fn unavailable() -> Self;
    /// A storage failure while the store was open.
    fn storage() -> Self;
    /// The run was cancelled.
    fn cancelled() -> Self;
}

/// A run's outcome in the store's own errors: unavailable, damaged and too-new all answer
/// unavailable.
pub(crate) fn map_store_run<R, E: StoreDomainError>(
    outcome: Result<R, StoreRunError<E>>,
) -> Result<R, E> {
    match outcome {
        Ok(value) => Ok(value),
        Err(StoreRunError::Unavailable | StoreRunError::Damaged | StoreRunError::TooNew) => {
            Err(E::unavailable())
        }
        Err(StoreRunError::Storage) => Err(E::storage()),
        Err(StoreRunError::Cancelled) => Err(E::cancelled()),
        Err(StoreRunError::Domain(error)) => Err(error),
    }
}

/// One Coach store file and its schema, for [`open_or_recreate_store`].
pub(crate) struct StoreFileSpec<'a> {
    /// The store's name in log lines.
    pub(crate) log_label: &'a str,
    pub(crate) file_name: &'a str,
    /// Every leaf a reset removes: the database and its journal files.
    pub(crate) side_files: &'a [&'a str],
    pub(crate) schema_version: i32,
    pub(crate) required_tables: &'a [&'a str],
    /// The statements that create an empty store at `schema_version`.
    pub(crate) schema_sql: &'a str,
}

/// Adds `column` to `table` of a file written before the column existed. A column added this way
/// needs no schema version, which would recreate every older store empty.
pub(crate) fn add_missing_column(
    connection: &Connection,
    table: &str,
    column: &str,
    definition: &str,
) -> Result<(), String> {
    let present: bool = connection
        .query_row(
            "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
            [table, column],
            |row| row.get(0),
        )
        .map_err(|error| format!("reading the columns of {table} failed: {error}"))?;
    if present {
        return Ok(());
    }
    connection
        .execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN {column} {definition};"
        ))
        .map_err(|error| format!("adding the column {table}.{column} failed: {error}"))
}

/// The open policy of a Coach store kept beside the notebook: an existing file of the expected
/// schema is opened and handed to `after_open`; a newer Studio's file is left untouched and
/// answers too new; a file that cannot be read is left untouched and answers unavailable; a
/// damaged or older file is removed and created again empty.
pub(crate) fn open_or_recreate_store(
    app_data: &AppDataDir,
    spec: &StoreFileSpec<'_>,
    after_open: impl FnOnce(&BoundConnection<Connection>) -> Result<(), String>,
) -> OpenOutcome<BoundConnection<Connection>> {
    let label = spec.log_label;
    let dir = match open_coach_dir(app_data) {
        Ok(dir) => dir,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };
    let existing = match entry_exists(&dir, spec.file_name) {
        Ok(exists) => exists,
        Err(reason) => return OpenOutcome::Unavailable(reason),
    };
    if existing {
        match open_existing_and_validate(
            &dir,
            spec.file_name,
            spec.schema_version,
            spec.required_tables,
        ) {
            Ok(connection) => {
                return match after_open(&connection) {
                    Ok(()) => OpenOutcome::Opened(connection),
                    Err(reason) => OpenOutcome::Unavailable(reason),
                };
            }
            // A newer Studio's records survive a downgrade: the file is left untouched.
            Err(error @ OpenExistingError::TooNew { .. }) => {
                return OpenOutcome::TooNew(error.to_string())
            }
            // The records may all be there: the next start of Studio reads them again.
            Err(OpenExistingError::Unreadable(reason)) => return OpenOutcome::Unavailable(reason),
            Err(
                error @ (OpenExistingError::Damaged(_) | OpenExistingError::WrongVersion { .. }),
            ) => {
                log::warn!("{label}: resetting a damaged or older store: {error}");
                if let Err(reason) = remove_database_files(&dir, spec.side_files) {
                    return OpenOutcome::Unavailable(reason);
                }
            }
        }
    }
    match create_fresh_database(&dir, spec.file_name, spec.schema_sql) {
        Ok(connection) => OpenOutcome::Opened(connection),
        Err(reason) => OpenOutcome::Unavailable(reason),
    }
}

pub(crate) struct StoreInner<T> {
    pub(crate) app_data: Option<AppDataDir>,
    pub(crate) app_data_locked: bool,
    pub(crate) state: StoreLifecycle,
    pub(crate) consecutive_failures: u32,
    pub(crate) open: Option<T>,
}

/// Shared process-wide owner for a single SQLite file inside the Coach app-data root.
pub(crate) struct CoachSqliteStore<T> {
    inner: Mutex<StoreInner<T>>,
    shutdown: CancellationToken,
    log_label: &'static str,
}

impl<T: Send + 'static> CoachSqliteStore<T> {
    pub(crate) fn new(log_label: &'static str) -> Self {
        Self {
            inner: Mutex::new(StoreInner {
                app_data: None,
                app_data_locked: false,
                state: StoreLifecycle::Ready,
                consecutive_failures: 0,
                open: None,
            }),
            shutdown: CancellationToken::new(),
            log_label,
        }
    }

    /// Acquires the app-data root for `app` and records whether the instance lock is held.
    pub(crate) fn configure_for_app(
        &self,
        app: &tauri::AppHandle,
        app_data_locked: bool,
    ) -> Result<(), Error> {
        let app_data = AppDataDir::for_app(app)?;
        let mut inner = self.lock_inner();
        inner.app_data = Some(app_data);
        inner.app_data_locked = app_data_locked;
        if !app_data_locked {
            inner.open = None;
            inner.state = StoreLifecycle::Unavailable;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn configure_for_test(&self, app_data: AppDataDir, app_data_locked: bool) {
        let mut inner = self.lock_inner();
        inner.app_data = Some(app_data);
        inner.app_data_locked = app_data_locked;
        inner.state = if app_data_locked {
            StoreLifecycle::Ready
        } else {
            StoreLifecycle::Unavailable
        };
    }

    pub(crate) fn lock_inner(&self) -> MutexGuard<'_, StoreInner<T>> {
        self.inner.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Cancels any running statements and drops the open SQLite connection on exit.
    pub(crate) async fn shutdown(self: &Arc<Self>) {
        self.shutdown.cancel();
        let this = Arc::clone(self);
        let _ = BLOCKING_GATEWAY
            .spawn(move || {
                let mut inner = this.lock_inner();
                inner.state = StoreLifecycle::Unavailable;
                inner.open = None;
                Ok(())
            })
            .await;
    }

    /// Runs a synchronous operation on [`BLOCKING_GATEWAY`] while holding the store's exclusive
    /// lock so no SQLite statement can run concurrently (used for damaged-store inspection and
    /// recovery).
    pub(crate) async fn run_locked<R, D, F>(
        self: &Arc<Self>,
        operation_name: &'static str,
        work: F,
    ) -> Result<R, StoreRunError<D>>
    where
        R: Send + 'static,
        D: Send + 'static,
        F: FnOnce(&mut StoreInner<T>, &CancellationToken) -> Result<R, StoreRunError<D>>
            + Send
            + 'static,
    {
        self.run_locked_with(self.shutdown.child_token(), operation_name, work)
            .await
    }

    /// [`Self::run_locked`] under `token`, a child of the store's shutdown token.
    async fn run_locked_with<R, D, F>(
        self: &Arc<Self>,
        token: CancellationToken,
        operation_name: &'static str,
        work: F,
    ) -> Result<R, StoreRunError<D>>
    where
        R: Send + 'static,
        D: Send + 'static,
        F: FnOnce(&mut StoreInner<T>, &CancellationToken) -> Result<R, StoreRunError<D>>
            + Send
            + 'static,
    {
        let this = Arc::clone(self);
        let outcome = BLOCKING_GATEWAY
            .spawn_cancellable(token, move |cancel| {
                if cancel.is_cancelled() {
                    return Ok(Err(StoreRunError::Cancelled));
                }
                let mut inner = this.lock_inner();
                Ok(work(&mut inner, cancel))
            })
            .await;

        match outcome {
            Ok(inner) => inner,
            Err(Error::Cancellation) => Err(StoreRunError::Cancelled),
            Err(error) => {
                log::warn!(
                    "{}: blocking dispatch failed ({operation_name}): {error}",
                    self.log_label
                );
                Err(StoreRunError::Storage)
            }
        }
    }

    /// Runs a synchronous SQLite operation on [`BLOCKING_GATEWAY`] with lazy open,
    /// shutdown cancellation, and consecutive-failure tracking.
    pub(crate) async fn run<R, D, OpenFn, WorkFn>(
        self: &Arc<Self>,
        operation_name: &'static str,
        open: OpenFn,
        work: WorkFn,
    ) -> Result<R, StoreRunError<D>>
    where
        R: Send + 'static,
        D: Send + 'static,
        OpenFn: FnOnce(&AppDataDir, &CancellationToken) -> OpenOutcome<T> + Send + 'static,
        WorkFn: FnOnce(&mut T, &CancellationToken) -> Result<R, StoreOpError<D>> + Send + 'static,
    {
        let log_label = self.log_label;
        self.run_locked(operation_name, move |inner, cancel| {
            run_sync_locked(log_label, inner, cancel, operation_name, open, work)
        })
        .await
    }

    /// [`Self::run`] that also stops on `caller` (a Coach turn's cancellation): either the store's
    /// shutdown or the caller cancels the operation's token, so a cancelled caller stops a long
    /// scan between rows and frees the store's lock. The link between the two tokens is a future of
    /// this call, dropped when the call returns; nothing is spawned.
    pub(crate) async fn run_with_caller<R, D, OpenFn, WorkFn>(
        self: &Arc<Self>,
        operation_name: &'static str,
        caller: &CancellationToken,
        open: OpenFn,
        work: WorkFn,
    ) -> Result<R, StoreRunError<D>>
    where
        R: Send + 'static,
        D: Send + 'static,
        OpenFn: FnOnce(&AppDataDir, &CancellationToken) -> OpenOutcome<T> + Send + 'static,
        WorkFn: FnOnce(&mut T, &CancellationToken) -> Result<R, StoreOpError<D>> + Send + 'static,
    {
        if caller.is_cancelled() {
            return Err(StoreRunError::Cancelled);
        }
        let combined = self.shutdown.child_token();
        let link = {
            let combined = combined.clone();
            async move {
                tokio::select! {
                    () = caller.cancelled() => combined.cancel(),
                    () = combined.cancelled() => {}
                }
            }
        };
        let log_label = self.log_label;
        let run = self.run_locked_with(combined, operation_name, move |inner, cancel| {
            run_sync_locked(log_label, inner, cancel, operation_name, open, work)
        });
        tokio::pin!(run);
        tokio::select! {
            biased;
            outcome = &mut run => outcome,
            () = link => run.await,
        }
    }
}

fn run_sync_locked<T, R, D, OpenFn, WorkFn>(
    log_label: &'static str,
    inner: &mut StoreInner<T>,
    cancel: &CancellationToken,
    operation_name: &'static str,
    open: OpenFn,
    work: WorkFn,
) -> Result<R, StoreRunError<D>>
where
    OpenFn: FnOnce(&AppDataDir, &CancellationToken) -> OpenOutcome<T>,
    WorkFn: FnOnce(&mut T, &CancellationToken) -> Result<R, StoreOpError<D>>,
{
    if !inner.app_data_locked {
        return Err(StoreRunError::Unavailable);
    }
    match inner.state {
        StoreLifecycle::Ready => {}
        StoreLifecycle::Unavailable => return Err(StoreRunError::Unavailable),
        StoreLifecycle::Damaged => return Err(StoreRunError::Damaged),
        StoreLifecycle::TooNew => return Err(StoreRunError::TooNew),
    }

    if inner.open.is_none() {
        let open_outcome = match inner.app_data.as_ref() {
            Some(app_data) => open(app_data, cancel),
            None => OpenOutcome::Unavailable("app data directory not configured".into()),
        };
        match open_outcome {
            OpenOutcome::Opened(opened) => {
                inner.open = Some(opened);
            }
            OpenOutcome::Cancelled => {
                return Err(StoreRunError::Cancelled);
            }
            OpenOutcome::Unavailable(reason) => {
                log::warn!("{log_label}: closing store after open failure: {reason}");
                inner.state = StoreLifecycle::Unavailable;
                return Err(StoreRunError::Unavailable);
            }
            OpenOutcome::Damaged(reason) => {
                log::warn!("{log_label}: store is damaged: {reason}");
                inner.state = StoreLifecycle::Damaged;
                return Err(StoreRunError::Damaged);
            }
            OpenOutcome::TooNew(reason) => {
                log::warn!("{log_label}: store is too new: {reason}");
                inner.state = StoreLifecycle::TooNew;
                return Err(StoreRunError::TooNew);
            }
        }
    }

    let Some(open_state) = inner.open.as_mut() else {
        inner.state = StoreLifecycle::Unavailable;
        return Err(StoreRunError::Unavailable);
    };

    let result: Result<Result<R, D>, Error> =
        sqlite_cancellation::with_sqlite_cancellation(cancel, || match work(open_state, cancel) {
            Ok(value) => Ok(Ok(value)),
            Err(StoreOpError::Domain(domain_err)) => Ok(Err(domain_err)),
            Err(StoreOpError::Cancelled) => Err(Error::Cancellation),
            Err(StoreOpError::Sqlite(err)) => Err(Error::Conflict(err.to_string())),
        });

    match result {
        Ok(Ok(value)) => {
            inner.consecutive_failures = 0;
            Ok(value)
        }
        Ok(Err(domain_err)) => Err(StoreRunError::Domain(domain_err)),
        Err(Error::Cancellation) => Err(StoreRunError::Cancelled),
        Err(error) => {
            if cancel.is_cancelled() {
                return Err(StoreRunError::Cancelled);
            }
            log::warn!("{log_label}: statement failed ({operation_name}): {error}");
            inner.consecutive_failures = inner.consecutive_failures.saturating_add(1);
            if inner.consecutive_failures >= MAX_CONSECUTIVE_STORAGE_FAILURES {
                log::warn!(
                    "{log_label}: closing store for the run after {} consecutive storage failures",
                    inner.consecutive_failures
                );
                inner.open = None;
                inner.state = StoreLifecycle::Unavailable;
            }
            Err(StoreRunError::Storage)
        }
    }
}

/// A millisecond time stamp the renderer sent: finite, after 2000 and before 2200.
pub(crate) fn valid_renderer_time(at: f64) -> Option<i64> {
    const EARLIEST: f64 = 946_684_800_000.0;
    const LATEST: f64 = 7_258_118_400_000.0;
    (at.is_finite() && (EARLIEST..LATEST).contains(&at)).then_some(at as i64)
}

/// Ensures the SQLite cancellation hook is installed and opens the private app-owned `coach` root.
pub(crate) fn open_coach_dir(app_data: &AppDataDir) -> Result<AuthorizedDir, String> {
    sqlite_cancellation::install()
        .map_err(|error| format!("sqlite cancellation install failed: {error}"))?;
    ensure_app_owned_default_dir(app_data, AppOwnedDefaultRoot::Coach)
        .map_err(|error| format!("could not open coach root: {error}"))
}

/// Checks whether a leaf entry named `file_name` exists inside `dir`.
pub(crate) fn entry_exists(dir: &AuthorizedDir, file_name: &str) -> Result<bool, String> {
    match entry_identity_at(dir.descriptor(), OsStr::new(file_name), false) {
        Ok(_) => Ok(true),
        Err(error) if error.is_missing_entry() => Ok(false),
        Err(error) => Err(format!("existing leaf check failed: {error}")),
    }
}

/// Removes a database file and its side files (`leaves`: the file and its `-wal`, `-shm` and
/// `-journal` names) from `dir` by identity, then syncs the directory. Every handle on the file must
/// be dropped first. A missing leaf is not an error. Used by the stores that create their file again
/// empty when its content cannot be used (the review cache and [`open_or_recreate_store`]).
pub(crate) fn remove_database_files(dir: &AuthorizedDir, leaves: &[&str]) -> Result<(), String> {
    for leaf in leaves {
        let leaf_os = OsStr::new(leaf);
        match entry_identity_at(dir.descriptor(), leaf_os, false) {
            Ok(identity) => match dir.remove_leaf_identified_pair(leaf_os, identity) {
                Ok(()) => {}
                Err(error) if error.is_missing_entry() => {}
                Err(error) => {
                    return Err(format!("could not remove {leaf}: {error}"));
                }
            },
            Err(error) if error.is_missing_entry() => {}
            Err(error) => {
                return Err(format!("could not inspect {leaf} for removal: {error}"));
            }
        }
    }
    crate::infra::fs::sync_file(dir.descriptor())
        .map_err(|error| format!("directory sync after removal failed: {error}"))?;
    Ok(())
}

/// Opens a descriptor-bound SQLite connection to `file_name` inside `dir` in `mode`.
pub(crate) fn open_bound_connection(
    dir: &AuthorizedDir,
    file_name: &str,
    mode: SqliteMode,
) -> Result<BoundConnection<Connection>, String> {
    let target = dir
        .database_target(OsStr::new(file_name))
        .map_err(|error| format!("database target failed: {error}"))?;
    let binding = BoundDatabase::acquire(&target)
        .map_err(|error| format!("bound database acquire failed: {error}"))?;
    let lifetime = binding
        .connection_lifetime()
        .map_err(|error| format!("connection lifetime failed: {error}"))?;
    let uri = binding
        .uri(mode)
        .map_err(|error| format!("bound database uri failed: {error}"))?;
    let flags = match mode {
        SqliteMode::ReadOnly => OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
        SqliteMode::ReadWrite => OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_URI,
    };
    let connection = Connection::open_with_flags(uri, flags)
        .map_err(|error| format!("sqlite open failed: {error}"))?;
    register_search_function(&connection)
        .map_err(|error| format!("search function setup failed: {error}"))?;
    Ok(lifetime.wrap(connection))
}

pub(crate) fn validate_schema_and_integrity(
    connection: &Connection,
    expected_version: i32,
    required_tables: &[&str],
) -> Result<(), OpenExistingError> {
    let version: i32 = connection
        .query_row("PRAGMA user_version", [], |row| row.get(0))
        .map_err(|error| OpenExistingError::from_statement("user_version read", &error))?;
    if version > expected_version {
        return Err(OpenExistingError::TooNew {
            found: version,
            expected: expected_version,
        });
    }
    if version != expected_version {
        return Err(OpenExistingError::WrongVersion {
            found: version,
            expected: expected_version,
        });
    }

    let integrity: String = connection
        .query_row("PRAGMA integrity_check(1)", [], |row| row.get(0))
        .map_err(|error| OpenExistingError::from_statement("integrity_check", &error))?;
    if integrity != "ok" {
        return Err(OpenExistingError::from_integrity_result(&integrity));
    }

    for table in required_tables {
        let exists: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |row| row.get(0),
            )
            .map_err(|error| OpenExistingError::from_statement("schema check", &error))?;
        if exists != 1 {
            return Err(OpenExistingError::Damaged(format!(
                "required table {table} is missing"
            )));
        }
    }

    Ok(())
}

/// Validates an existing SQLite file inside `dir` in read-only mode (version, integrity, required
/// tables) and drops the connection immediately without writing to the file.
pub(crate) fn validate_existing_readonly(
    dir: &AuthorizedDir,
    file_name: &str,
    expected_version: i32,
    required_tables: &[&str],
) -> Result<(), OpenExistingError> {
    let connection = open_bound_connection(dir, file_name, SqliteMode::ReadOnly)
        .map_err(OpenExistingError::Unreadable)?;
    validate_schema_and_integrity(&connection, expected_version, required_tables)
}

/// Opens an existing SQLite file inside `dir`, checks `user_version`, runs
/// `PRAGMA integrity_check(1)`, verifies all `required_tables` exist, and only then applies
/// runtime pragmas so a damaged or too-new file is never written to by the app while still
/// allowing SQLite hot-journal crash recovery on open.
pub(crate) fn open_existing_and_validate(
    dir: &AuthorizedDir,
    file_name: &str,
    expected_version: i32,
    required_tables: &[&str],
) -> Result<BoundConnection<Connection>, OpenExistingError> {
    let connection = open_bound_connection(dir, file_name, SqliteMode::ReadWrite)
        .map_err(OpenExistingError::Unreadable)?;

    validate_schema_and_integrity(&connection, expected_version, required_tables)?;

    connection
        .execute_batch(
            "PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL; PRAGMA temp_store=FILE;",
        )
        .map_err(|error| OpenExistingError::from_statement("pragma setup", &error))?;

    Ok(connection)
}

/// Creates a fresh regular file inside `dir`, opens it descriptor-bound, runs `schema_sql`,
/// and syncs the directory.
pub(crate) fn create_fresh_database(
    dir: &AuthorizedDir,
    file_name: &str,
    schema_sql: &str,
) -> Result<BoundConnection<Connection>, String> {
    let (file, _) = create_regular_at(
        dir.descriptor(),
        OsStr::new(file_name),
        NewEntryAccess::Private,
    )
    .map_err(|error| format!("could not create database file: {error}"))?;
    file.sync_all()
        .map_err(|error| format!("could not sync new database file: {error}"))?;
    drop(file);
    crate::infra::fs::sync_file(dir.descriptor())
        .map_err(|error| format!("could not sync coach dir: {error}"))?;

    let connection = open_bound_connection(dir, file_name, SqliteMode::ReadWrite)?;
    connection
        .execute_batch(schema_sql)
        .map_err(|error| format!("schema creation failed: {error}"))?;
    crate::infra::fs::sync_file(dir.descriptor())
        .map_err(|error| format!("could not sync coach dir after schema: {error}"))?;

    Ok(connection)
}

#[cfg(all(test, unix))]
pub(crate) mod test_support {
    use std::{
        cell::Cell,
        fs,
        os::{
            raw::{c_int, c_void},
            unix::fs::PermissionsExt,
        },
        path::{Path, PathBuf},
        sync::Once,
    };

    use rusqlite::ffi;

    /// SQLite's page size when a file does not choose another one.
    pub(crate) const PAGE_BYTES: usize = 4096;

    type ReadFn = unsafe extern "C" fn(c_int, *mut c_void, usize) -> isize;
    type PreadFn = unsafe extern "C" fn(c_int, *mut c_void, usize, libc::off_t) -> isize;

    thread_local! {
        static FAILING_PAGE: Cell<Option<usize>> = const { Cell::new(None) };
    }

    /// `fd`, or no descriptor when `position` lies in the failing page: that read fails and sets
    /// `errno`.
    fn readable(fd: c_int, position: libc::off_t) -> c_int {
        let page = usize::try_from(position).map_or(0, |position| position / PAGE_BYTES + 1);
        if FAILING_PAGE.get() == Some(page) {
            -1
        } else {
            fd
        }
    }

    unsafe extern "C" fn read_or_fail(fd: c_int, buffer: *mut c_void, bytes: usize) -> isize {
        let position = unsafe { libc::lseek(fd, 0, libc::SEEK_CUR) };
        unsafe { libc::read(readable(fd, position), buffer, bytes) }
    }

    unsafe extern "C" fn pread_or_fail(
        fd: c_int,
        buffer: *mut c_void,
        bytes: usize,
        position: libc::off_t,
    ) -> isize {
        unsafe { libc::pread(readable(fd, position), buffer, bytes, position) }
    }

    /// While this lives, SQLite's reads of one page (the first is 1) fail on this thread.
    pub(crate) struct FailingPage;

    impl FailingPage {
        pub(crate) fn new(page: usize) -> Self {
            static INSTALL: Once = Once::new();
            INSTALL.call_once(|| unsafe {
                let vfs = ffi::sqlite3_vfs_find(c"unix".as_ptr());
                let set = (*vfs).xSetSystemCall.expect("the unix VFS takes hooks");
                // The bundled SQLite seeks and reads on Linux and calls `pread` on macOS.
                let read = std::mem::transmute::<ReadFn, unsafe extern "C" fn()>(read_or_fail);
                let pread = std::mem::transmute::<PreadFn, unsafe extern "C" fn()>(pread_or_fail);
                assert_eq!(set(vfs, c"read".as_ptr(), Some(read)), ffi::SQLITE_OK);
                assert_eq!(set(vfs, c"pread".as_ptr(), Some(pread)), ffi::SQLITE_OK);
            });
            FAILING_PAGE.set(Some(page));
            Self
        }
    }

    impl Drop for FailingPage {
        fn drop(&mut self) {
            FAILING_PAGE.set(None);
        }
    }

    /// A store file nobody may read (mode 0000) until this is dropped.
    pub(crate) struct UnreadableFile {
        path: PathBuf,
        mode: u32,
    }

    impl UnreadableFile {
        /// `None` as root, who reads every file.
        pub(crate) fn new(path: &Path) -> Option<Self> {
            if unsafe { libc::geteuid() } == 0 {
                return None;
            }
            let mode = fs::metadata(path).unwrap().permissions().mode() & 0o777;
            fs::set_permissions(path, fs::Permissions::from_mode(0o0)).unwrap();
            Some(Self {
                path: path.to_path_buf(),
                mode,
            })
        }
    }

    impl Drop for UnreadableFile {
        fn drop(&mut self) {
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(self.mode));
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::{Path, PathBuf};

    use super::*;

    const SPEC: StoreFileSpec<'static> = StoreFileSpec {
        log_label: "test store",
        file_name: "test.db3",
        side_files: &[
            "test.db3",
            "test.db3-wal",
            "test.db3-shm",
            "test.db3-journal",
        ],
        schema_version: 1,
        required_tables: &["Notes"],
        schema_sql: "CREATE TABLE Notes (Text TEXT NOT NULL); PRAGMA user_version = 1;",
    };

    fn open(root: &Path) -> OpenOutcome<BoundConnection<Connection>> {
        open_or_recreate_store(&AppDataDir::for_test(root), &SPEC, |_| Ok(()))
    }

    fn notes(outcome: OpenOutcome<BoundConnection<Connection>>) -> i64 {
        let OpenOutcome::Opened(connection) = outcome else {
            panic!("the store opens");
        };
        connection
            .query_row("SELECT COUNT(*) FROM Notes", [], |row| row.get(0))
            .unwrap()
    }

    /// A store with one note; answers its path.
    fn store_with_a_note(root: &Path) -> PathBuf {
        let OpenOutcome::Opened(connection) = open(root) else {
            panic!("the store opens");
        };
        connection
            .execute("INSERT INTO Notes VALUES ('kept')", [])
            .unwrap();
        drop(connection);
        root.join("coach").join(SPEC.file_name)
    }

    #[test]
    fn a_locked_store_is_left_untouched_and_opens_when_the_lock_is_gone() {
        let dir = tempfile::tempdir().unwrap();
        let path = store_with_a_note(dir.path());
        let before = std::fs::read(&path).unwrap();
        let other = Connection::open(&path).unwrap();
        other.execute_batch("BEGIN EXCLUSIVE").unwrap();

        assert!(matches!(open(dir.path()), OpenOutcome::Unavailable(_)));

        drop(other);
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(notes(open(dir.path())), 1);
    }

    #[test]
    fn damaged_content_and_a_missing_table_reset_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let path = store_with_a_note(dir.path());
        let mut bytes = std::fs::read(&path).unwrap();
        // The header and `user_version` on page 1 stay; the table's page is overwritten.
        assert!(bytes.len() >= 8192);
        bytes[4096..4128].fill(0xff);
        std::fs::write(&path, bytes).unwrap();
        assert_eq!(notes(open(dir.path())), 0);

        let dir = tempfile::tempdir().unwrap();
        let path = store_with_a_note(dir.path());
        Connection::open(&path)
            .unwrap()
            .execute_batch("ALTER TABLE Notes RENAME TO Other;")
            .unwrap();
        assert_eq!(notes(open(dir.path())), 0);
    }

    #[test]
    fn an_integrity_result_about_a_page_that_was_not_read_is_no_damage() {
        for (result, unreadable) in [
            ("Page 2: unable to get the page. error code=8458", true),
            ("On tree page 2 cell 0: failed to get page 4", true),
            ("Page 2: btreeInitPage() returns error code 11", false),
            ("On tree page 2 cell 0: 2nd reference to page 4", false),
        ] {
            let error = OpenExistingError::from_integrity_result(result);
            assert_eq!(
                matches!(error, OpenExistingError::Unreadable(_)),
                unreadable,
                "{result}"
            );
        }
    }

    /// Fails the read of every page in turn. SQLite reports most of them as a line of the integrity
    /// check's result and the schema's own pages as an error of the statement.
    #[cfg(unix)]
    #[test]
    fn a_read_error_on_any_page_leaves_the_store_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let path = store_with_a_note(dir.path());
        // A schema and a note that go on in overflow pages, and one free page.
        Connection::open(&path)
            .unwrap()
            .execute_batch(&format!(
                "CREATE TABLE Padding (Text TEXT DEFAULT '{}'); \
                 UPDATE Notes SET Text = '{}'; \
                 CREATE TABLE Gone (Text TEXT); \
                 DROP TABLE Gone;",
                "s".repeat(6_000),
                "n".repeat(10_000)
            ))
            .unwrap();
        let before = std::fs::read(&path).unwrap();
        let pages = before.len() / test_support::PAGE_BYTES;
        assert!(pages >= 7, "{pages} pages");

        let mut lost = Vec::new();
        for page in 1..=pages {
            let outcome = {
                let _failing = test_support::FailingPage::new(page);
                open(dir.path())
            };
            let unavailable = matches!(outcome, OpenOutcome::Unavailable(_));
            drop(outcome);
            if !unavailable || std::fs::read(&path).unwrap() != before {
                lost.push(page);
                std::fs::write(&path, &before).unwrap();
            }
        }
        assert_eq!(lost, Vec::<usize>::new(), "of {pages} pages");
        assert_eq!(notes(open(dir.path())), 1);
    }

    #[test]
    fn only_a_malformed_file_or_no_database_is_damage() {
        let failed = |code| {
            OpenExistingError::from_statement(
                "check",
                &rusqlite::Error::SqliteFailure(rusqlite::ffi::Error::new(code), None),
            )
        };
        for code in [rusqlite::ffi::SQLITE_NOTADB, rusqlite::ffi::SQLITE_CORRUPT] {
            assert!(matches!(failed(code), OpenExistingError::Damaged(_)));
        }
        for code in [
            rusqlite::ffi::SQLITE_BUSY,
            rusqlite::ffi::SQLITE_CANTOPEN,
            rusqlite::ffi::SQLITE_IOERR_READ,
            rusqlite::ffi::SQLITE_PERM,
            rusqlite::ffi::SQLITE_NOMEM,
            rusqlite::ffi::SQLITE_FULL,
        ] {
            assert!(matches!(failed(code), OpenExistingError::Unreadable(_)));
        }
    }
}
