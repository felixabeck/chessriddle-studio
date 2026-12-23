//! Shared descriptor-bound SQLite store owner for Coach storage (`reviews.db3`, `notebook.db3`,
//! `material-files.db3`).
//!
//! Every store lives inside the private app-owned `coach` root (`0o700` on Unix), open lazily on
//! first use via [`AuthorizedDir::database_target`] and [`BoundDatabase`], require the
//! application-data instance lock, run every statement as cancellable work on [`BLOCKING_GATEWAY`],
//! track consecutive runtime storage failures, and cancel + drop their connection on shutdown.
//!
//! The stores differ only in their open policy (recreate on an unusable file vs. keep untouched in
//! `Damaged` / `TooNew` states; the material file store keeps a newer file and recreates a damaged
//! or older one), which is supplied as a closure to [`CoachSqliteStore::run`].

use std::{
    ffi::OsStr,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
};

use rusqlite::{Connection, OpenFlags};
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
    OpenFailed(String),
    TooNew { found: i32, expected: i32 },
    WrongVersion { found: i32, expected: i32 },
    IntegrityFailed(String),
    MissingTables(String),
}

impl std::fmt::Display for OpenExistingError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::OpenFailed(reason) => write!(f, "{reason}"),
            Self::TooNew { found, expected } => {
                write!(
                    f,
                    "schema version {found} is newer than expected {expected}"
                )
            }
            Self::WrongVersion { found, expected } => {
                write!(f, "unexpected schema version {found} (expected {expected})")
            }
            Self::IntegrityFailed(reason) => write!(f, "{reason}"),
            Self::MissingTables(reason) => write!(f, "{reason}"),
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
/// answers too new; a damaged or older file is removed and created again empty.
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
        Err(reason) => {
            log::warn!("{label}: {reason}, attempting reset");
            true
        }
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
            Err(error) => {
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
/// empty when it cannot be used (the review cache, the material file store).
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
        .map_err(|error| {
            OpenExistingError::OpenFailed(format!("user_version read failed: {error}"))
        })?;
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
        .map_err(|error| {
            OpenExistingError::IntegrityFailed(format!("integrity_check failed: {error}"))
        })?;
    if integrity != "ok" {
        return Err(OpenExistingError::IntegrityFailed(format!(
            "integrity_check returned {integrity}"
        )));
    }

    for table in required_tables {
        let exists: i64 = connection
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
                [table],
                |row| row.get(0),
            )
            .map_err(|error| {
                OpenExistingError::MissingTables(format!("schema check failed: {error}"))
            })?;
        if exists != 1 {
            return Err(OpenExistingError::MissingTables(format!(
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
        .map_err(OpenExistingError::OpenFailed)?;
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
        .map_err(OpenExistingError::OpenFailed)?;

    validate_schema_and_integrity(&connection, expected_version, required_tables)?;

    connection
        .execute_batch(
            "PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL; PRAGMA temp_store=FILE;",
        )
        .map_err(|error| OpenExistingError::OpenFailed(format!("pragma setup failed: {error}")))?;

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
