#[cfg(test)]
use std::path::Path;
use std::{
    collections::{HashMap, HashSet},
    ops::{Deref, DerefMut},
    path::PathBuf,
    sync::{Arc, Condvar, Mutex, Weak},
    time::{Duration, Instant},
};

#[cfg(all(test, unix))]
std::thread_local! {
    pub(crate) static FAIL_NEXT_REVISION_BUMP: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
}

#[cfg(all(test, unix))]
pub(crate) struct RevisionBumpFailureGuard;

#[cfg(all(test, unix))]
impl Drop for RevisionBumpFailureGuard {
    fn drop(&mut self) {
        FAIL_NEXT_REVISION_BUMP.with(|fail| fail.set(false));
    }
}

#[cfg(all(test, unix))]
pub(crate) fn fail_next_revision_bump() -> RevisionBumpFailureGuard {
    FAIL_NEXT_REVISION_BUMP.with(|fail| fail.set(true));
    RevisionBumpFailureGuard
}

use diesel::sql_types::{Nullable, Text};
use diesel::{
    connection::SimpleConnection,
    prelude::*,
    r2d2::{CustomizeConnection, ManageConnection, Pool, PooledConnection},
    sql_query, Connection, OptionalExtension, SqliteConnection,
};
use parking_lot::{Condvar as ParkingCondvar, Mutex as ParkingMutex, RwLock as ParkingRwLock};
use scheduled_thread_pool::{OnPoolDropBehavior, ScheduledThreadPool};
use tokio_util::sync::CancellationToken;

use super::quiesce::QuiesceScope;
use super::write_transaction::immediate_write_transaction;

use crate::error::{
    Error, DATABASE_OPEN_THROUGH_ANOTHER_DIRECTORY, DATABASE_OPEN_THROUGH_ANOTHER_NAME,
};

use super::{
    bound_sqlite::{BoundDatabase, SqliteMode, VanishedWal},
    migrations, ConnectionOptions, DatabaseSchemaIdentity, RegularFileMetadata,
    CONNECTION_BUSY_TIMEOUT_MS,
};

const MAX_OPEN_DATABASES: usize = 16;

#[cfg(test)]
const RELEASE_DELAY: Duration = Duration::from_millis(150);
#[cfg(all(test, unix))]
const DRAIN_START_TIMEOUT: Duration = Duration::from_secs(2);

#[cfg(test)]
fn spawn_after_release_delay<'scope, 'env, F>(
    scope: &'scope std::thread::Scope<'scope, 'env>,
    release: F,
) -> Instant
where
    F: FnOnce() + Send + 'scope,
{
    // Capture before spawn so parent descheduling cannot shift timing past the release sleep.
    let started = Instant::now();
    scope.spawn(move || {
        std::thread::sleep(RELEASE_DELAY);
        release();
    });
    started
}

// Maximum number of pooled SQLite connections per database.
const MAX_CONNECTIONS_PER_DATABASE: u32 = 16;
const POOL_WORKER_THREADS: usize = 3;
// Ordinary lazy pools need the same establishment budget in every build.
const POOL_CONNECTION_TIMEOUT: Duration = Duration::from_secs(30);
const METADATA_READ_BUSY_TIMEOUT_MS: u64 = 1000;
#[cfg(test)]
const SHORT_POOL_CONNECTION_TIMEOUT: Duration = Duration::from_secs(2);
// Must exceed `CONNECTION_BUSY_TIMEOUT_MS` in `db/mod.rs` so an ordinary
// contended write completes rather than tripping retirement.
const RETIRE_WAIT_TIMEOUT: Duration = Duration::from_secs(60);
const RETIRE_CANCELLATION_POLL: Duration = Duration::from_millis(25);

fn pool_worker_threads() -> Arc<ScheduledThreadPool> {
    // Retired pool workers must not wait for a reaper tick of a pool that no longer exists.
    let scheduler = Arc::new(
        ScheduledThreadPool::builder()
            .num_threads(POOL_WORKER_THREADS)
            .thread_name_pattern("r2d2-worker-{}")
            .on_drop_behavior(OnPoolDropBehavior::DiscardPendingScheduled)
            .build(),
    );
    #[cfg(test)]
    LAST_BUILT_POOL_WORKERS.with(|slot| *slot.borrow_mut() = Some(Arc::clone(&scheduler)));
    scheduler
}

#[cfg(test)]
thread_local! {
    static LAST_BUILT_POOL_WORKERS: std::cell::RefCell<Option<Arc<ScheduledThreadPool>>> = const { std::cell::RefCell::new(None) };
}

type SqlitePool = Pool<BoundConnectionManager>;
type AcquiredConnection = (
    Arc<DatabaseEntry>,
    EntryLease,
    PooledConnection<BoundConnectionManager>,
    RegularFileMetadata,
);

/// Keeps the binding alive until after the SQLite connection closes. Field
/// order is deliberate: Rust drops the native connection and its binding before the ticket.
struct BoundSqliteConnection {
    connection: super::bound_sqlite::BoundConnection<SqliteConnection>,
    // The ticket drops last, after SQLite has closed and the binding is released.
    _connection: DrainTicket,
}

/// Admission gate with an outstanding-ticket count. `close` refuses new tickets; `wait_drained`
/// blocks until every ticket issued before the close has been dropped, bounded by a deadline and
/// an optional cancellation token. Entries use gates for caller leases, SQLite connection tickets,
/// and pool/manager ownership plus disposal tickets (`owners`). Retirement requires drained
/// connections AND zero owners: an upgraded-but-unadmitted r2d2 worker still holds the manager.
#[derive(Debug, Default)]
struct DrainGate {
    state: ParkingMutex<DrainState>,
    changed: ParkingCondvar,
}

#[derive(Clone, Copy, Debug, Default)]
struct DrainState {
    closed: bool,
    outstanding: usize,
    #[cfg(test)]
    waiting: usize,
    /// Every wait entered so far.
    #[cfg(test)]
    waits: usize,
}

struct DrainTicket {
    gate: Arc<DrainGate>,
}

impl DrainGate {
    fn enter(self: &Arc<Self>) -> Option<DrainTicket> {
        let mut state = self.state.lock();
        if state.closed {
            return None;
        }
        state.outstanding = state.outstanding.saturating_add(1);
        Some(DrainTicket {
            gate: Arc::clone(self),
        })
    }

    fn close(&self) {
        self.state.lock().closed = true;
        self.changed.notify_all();
    }

    fn reopen(&self) {
        self.state.lock().closed = false;
        self.changed.notify_all();
    }

    fn snapshot(&self) -> DrainState {
        *self.state.lock()
    }

    fn wait_drained(
        &self,
        timeout: Duration,
        cancellation: Option<&CancellationToken>,
        timeout_message: &'static str,
    ) -> Result<(), Error> {
        self.wait_drained_until(Instant::now() + timeout, cancellation, timeout_message)
    }

    fn wait_drained_until(
        &self,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
        timeout_message: &'static str,
    ) -> Result<(), Error> {
        let mut state = self.state.lock();
        while state.outstanding != 0 {
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                return Err(Error::Cancellation);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(Error::Conflict(timeout_message.into()));
            }
            #[cfg(test)]
            {
                state.waiting += 1;
                state.waits += 1;
                self.changed.notify_all();
            }
            self.changed.wait_for(
                &mut state,
                if cancellation.is_some() {
                    deadline
                        .saturating_duration_since(now)
                        .min(RETIRE_CANCELLATION_POLL)
                } else {
                    deadline.saturating_duration_since(now)
                },
            );
            #[cfg(test)]
            {
                state.waiting -= 1;
            }
        }
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancellation);
        }
        Ok(())
    }

    #[cfg(test)]
    fn wait_until_waiting(&self, deadline: Instant) {
        let mut state = self.state.lock();
        while state.waiting == 0 {
            let now = Instant::now();
            assert!(now < deadline, "predecessor drain wait was not entered");
            self.changed
                .wait_for(&mut state, deadline.saturating_duration_since(now));
        }
    }
}

impl Drop for DrainTicket {
    fn drop(&mut self) {
        let mut state = self.gate.state.lock();
        state.outstanding = state.outstanding.saturating_sub(1);
        self.gate.changed.notify_all();
    }
}

impl Deref for BoundSqliteConnection {
    type Target = SqliteConnection;

    fn deref(&self) -> &Self::Target {
        &self.connection
    }
}

impl DerefMut for BoundSqliteConnection {
    fn deref_mut(&mut self) -> &mut Self::Target {
        &mut self.connection
    }
}

#[derive(Clone)]
struct BoundConnectionManager {
    database: BoundDatabase,
    uri: String,
    connections: Arc<DrainGate>,
    barrier: Option<PoolBarrier>,
    // Last field: every manager binding is released before this ownership ticket.
    _owner: Arc<DrainTicket>,
}

#[derive(Clone)]
struct PoolBarrier {
    state: Weak<Mutex<RepositoryState>>,
    key: EntryKey,
    retire_wait: Duration,
}

#[derive(Debug)]
enum BoundPoolError {
    Admission(Error),
    Binding(Error),
    Establish(diesel::ConnectionError),
    Customize(diesel::r2d2::Error),
    Validate(diesel::result::Error),
}

impl std::fmt::Display for BoundPoolError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Admission(error) | Self::Binding(error) => {
                formatter.write_str(&error.diagnostic())
            }
            Self::Establish(error) => error.fmt(formatter),
            Self::Customize(error) => error.fmt(formatter),
            Self::Validate(error) => error.fmt(formatter),
        }
    }
}

impl std::error::Error for BoundPoolError {}

// Keep the existing pooled error category and renderer-safe payload while retaining
// the concrete query error or native connection diagnostic.
fn pooled_diesel_error(error: diesel::r2d2::Error) -> Error {
    match error {
        diesel::r2d2::Error::QueryError(error) => Error::from(error),
        diesel::r2d2::Error::ConnectionError(error) => {
            Error::from(diesel::result::Error::DatabaseError(
                diesel::result::DatabaseErrorKind::Unknown,
                Box::new(error.to_string()),
            ))
        }
    }
}

impl std::fmt::Debug for BoundConnectionManager {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("BoundConnectionManager")
            .field("database", &self.database)
            .finish()
    }
}

impl ManageConnection for BoundConnectionManager {
    type Connection = BoundSqliteConnection;
    type Error = BoundPoolError;

    fn connect(&self) -> Result<Self::Connection, Self::Error> {
        #[cfg(test)]
        if let Some(barrier) = &self.barrier {
            run_test_hook(TestHook::WorkerBeforeAdmission, &barrier.key.path);
        }
        let ticket = self.connections.enter().ok_or_else(|| {
            BoundPoolError::Admission(Error::Conflict("database pool is retiring".into()))
        })?;
        if self.connections.snapshot().closed {
            return Err(BoundPoolError::Admission(Error::Conflict(
                "database pool is retiring".into(),
            )));
        }
        #[cfg(test)]
        if let Some(barrier) = &self.barrier {
            run_test_hook(TestHook::WorkerAfterAdmission, &barrier.key.path);
        }
        // An admitted predecessor is counted by its own retirement, never waited on by it.
        let _admission = self
            .barrier
            .as_ref()
            .map(|barrier| {
                let state = barrier
                    .state
                    .upgrade()
                    .ok_or_else(|| Error::Conflict("database repository has closed".into()))?;
                predecessor_admission_inner(
                    &state,
                    &barrier.key,
                    Some(&self.connections),
                    Instant::now() + barrier.retire_wait,
                    None,
                    #[cfg(test)]
                    true,
                )
            })
            .transpose()
            .map_err(BoundPoolError::Admission)?;
        if self.connections.snapshot().closed {
            return Err(BoundPoolError::Admission(Error::Conflict(
                "database pool is retiring".into(),
            )));
        }
        #[cfg(test)]
        if let Some(barrier) = &self.barrier {
            run_test_hook(TestHook::WorkerBeforeEstablish, &barrier.key.path);
        }
        let binding = self
            .database
            .connection_lifetime()
            .map_err(BoundPoolError::Binding)?;
        let connection =
            SqliteConnection::establish(&self.uri).map_err(BoundPoolError::Establish)?;
        Ok(BoundSqliteConnection {
            connection: binding.wrap(connection),
            _connection: ticket,
        })
    }

    fn is_valid(&self, connection: &mut Self::Connection) -> Result<(), Self::Error> {
        <SqliteConnection as diesel::r2d2::R2D2Connection>::ping(&mut connection.connection)
            .map_err(BoundPoolError::Validate)
    }

    fn has_broken(&self, connection: &mut Self::Connection) -> bool {
        std::thread::panicking()
            || <SqliteConnection as diesel::r2d2::R2D2Connection>::is_broken(
                &mut connection.connection,
            )
    }
}

impl CustomizeConnection<BoundSqliteConnection, BoundPoolError> for ConnectionOptions {
    fn on_acquire(&self, connection: &mut BoundSqliteConnection) -> Result<(), BoundPoolError> {
        <ConnectionOptions as CustomizeConnection<SqliteConnection, diesel::r2d2::Error>>::on_acquire(
            self,
            &mut connection.connection,
        ).map_err(BoundPoolError::Customize)
    }
}
/// A pooled or read-only connection cannot outlive the repository lifecycle lease which
/// admitted it. Keeping the two values together makes an unleased connection
/// unrepresentable at the repository boundary.
pub struct DatabaseConnection {
    connection: DatabaseConnectionInner,
    _lease: EntryLease,
}

enum DatabaseConnectionInner {
    Pooled(PooledConnection<BoundConnectionManager>),
    BoundRead(super::bound_sqlite::BoundConnection<SqliteConnection>),
}

impl Deref for DatabaseConnection {
    type Target = SqliteConnection;
    fn deref(&self) -> &Self::Target {
        match &self.connection {
            DatabaseConnectionInner::Pooled(connection) => connection,
            DatabaseConnectionInner::BoundRead(connection) => connection,
        }
    }
}

impl DerefMut for DatabaseConnection {
    fn deref_mut(&mut self) -> &mut Self::Target {
        match &mut self.connection {
            DatabaseConnectionInner::Pooled(connection) => connection,
            DatabaseConnectionInner::BoundRead(connection) => connection,
        }
    }
}

/// Canonical object identity used by caches that consume non-game SQLite
/// databases as well. The filesystem component catches replacement outside
/// this process; `data_revision` is persisted in the database's Info table.
#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct DatabaseIdentity {
    pub data_revision: u64,
    pub object: (u64, u64),
    pub length: u64,
    pub modified: std::time::SystemTime,
}

struct DatabaseEntry {
    // Declared before `bound`: fields drop in order, so pooled connections close before the
    // entry's binding handle is released.
    pool: ParkingRwLock<Option<SqlitePool>>,
    bound: BoundDatabase,
    connections: Arc<DrainGate>,
    owners: Arc<DrainGate>,
    pool_wake: Arc<PoolWake>,
    write_lock: Arc<ParkingMutex<()>>,
    index_lock: Arc<ParkingMutex<()>>,
    upgrade: ParkingMutex<Option<UpgradeRecord>>,
    upgrade_generation: std::sync::atomic::AtomicU64,
    retain_upgrade_failure: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    schema_probe_count: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    pool_request_count: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    pool_loop_observer: ParkingMutex<Option<PoolLoopCallback>>,
    state: Mutex<EntryState>,
    leases: Arc<DrainGate>,
}

#[derive(Debug, Default)]
struct PoolWake {
    generation: ParkingMutex<u64>,
    establishments: std::sync::atomic::AtomicU64,
    changed: ParkingCondvar,
    failure: ParkingMutex<PoolFailureState>,
}

#[derive(Debug, Default)]
struct PoolFailureState {
    latest: Option<CachedPoolFailure>,
    reported: bool,
}

#[derive(Clone, Debug)]
struct CachedPoolFailure {
    error: Arc<Error>,
    native_open: bool,
}

#[derive(Debug)]
struct PoolEvents {
    wake: Arc<PoolWake>,
    path: PathBuf,
}

impl PoolWake {
    fn notify(&self) {
        let mut generation = self.generation.lock();
        *generation = generation.wrapping_add(1);
        self.changed.notify_all();
    }

    fn wait_since(&self, observed: u64, duration: Duration) {
        let mut generation = self.generation.lock();
        if *generation == observed {
            self.changed.wait_for(&mut generation, duration);
        }
    }
}

impl diesel::r2d2::HandleEvent for PoolEvents {
    fn handle_acquire(&self, _: diesel::r2d2::event::AcquireEvent) {
        *self.wake.failure.lock() = PoolFailureState::default();
        let mut generation = self.wake.generation.lock();
        self.wake
            .establishments
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        *generation = generation.wrapping_add(1);
        self.wake.changed.notify_all();
    }

    fn handle_checkin(&self, _: diesel::r2d2::event::CheckinEvent) {
        self.wake.notify();
    }
}

impl diesel::r2d2::HandleError<BoundPoolError> for PoolEvents {
    fn handle_error(&self, error: BoundPoolError) {
        let mut failure = self.wake.failure.lock();
        if !failure.reported {
            log::error!("database pool error for {:?}: {error}", self.path);
            failure.reported = true;
        }
        let error = match error {
            // Worker admission belongs to that worker. Callers observe their own barriers.
            BoundPoolError::Admission(_) => None,
            BoundPoolError::Binding(error) => Some((error, true)),
            BoundPoolError::Establish(error) => Some((
                pooled_diesel_error(diesel::r2d2::Error::ConnectionError(error)),
                true,
            )),
            BoundPoolError::Customize(error) => Some((pooled_diesel_error(error), false)),
            BoundPoolError::Validate(error) => Some((Error::from(error), false)),
        };
        if let Some((error, native_open)) = error {
            failure.latest = Some(CachedPoolFailure {
                error: Arc::new(error),
                native_open,
            });
        }
        drop(failure);
        self.wake.notify();
    }
}

struct EntryLease {
    _entry: Arc<DatabaseEntry>,
    _ticket: DrainTicket,
}

#[derive(Default)]
struct EntryState {
    schema_identity: Option<DatabaseSchemaIdentity>,
    passed_stamp_due: Option<DatabaseIdentity>,
    last_used: u64,
}

struct UpgradeRecord {
    identity: DatabaseSchemaIdentity,
    job: Arc<UpgradeJob>,
}

impl UpgradeRecord {
    fn access(
        state: &mut Option<Self>,
        identity: &DatabaseSchemaIdentity,
        report_busy: bool,
    ) -> Option<SchemaAccess> {
        let record = state.as_ref()?;
        let outcome = record.job.outcome.lock().clone();
        match outcome {
            None => Some(SchemaAccess::Upgrade(Arc::clone(&record.job))),
            Some(Err(error)) if error.is_database_busy() => {
                if report_busy {
                    *state = None;
                }
                Some(SchemaAccess::Failed(error))
            }
            Some(Err(error))
                if error.category() != crate::error::ErrorCategory::Cancellation
                    && &record.identity == identity =>
            {
                Some(SchemaAccess::Failed(error))
            }
            _ => {
                *state = None;
                None
            }
        }
    }
}

/// One outcome per admitted owner. A waiter's token never cancels this shared token.
pub(super) struct UpgradeJob {
    /// Read before the upgrade was admitted, so naming the database never waits on its owner.
    pub(super) title: Option<String>,
    cancellation: CancellationToken,
    outcome: ParkingMutex<Option<Result<(), Arc<Error>>>>,
    changed: ParkingCondvar,
    #[cfg(test)]
    waiters: std::sync::atomic::AtomicUsize,
    #[cfg(test)]
    content_pragma_counts: ParkingMutex<(usize, usize)>,
}

impl UpgradeJob {
    fn wait(&self, cancellation: Option<&CancellationToken>) -> Result<(), Error> {
        #[cfg(test)]
        self.waiters
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let mut outcome = self.outcome.lock();
        loop {
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                return Err(Error::Cancellation);
            }
            if let Some(result) = outcome.as_ref() {
                return result.clone().map_err(Error::Shared);
            }
            self.changed
                .wait_for(&mut outcome, RETIRE_CANCELLATION_POLL);
        }
    }
}

struct UpgradeGuard(Arc<UpgradeJob>, Arc<DatabaseEntry>);
impl UpgradeGuard {
    fn finish(&self, result: Result<(), Error>) -> Result<(), Error> {
        let result = result.map_err(Arc::new);
        self.1.retain_upgrade_failure.store(
            result.as_ref().is_err_and(|error| {
                !error.is_database_busy()
                    && error.category() != crate::error::ErrorCategory::Cancellation
            }),
            std::sync::atomic::Ordering::Release,
        );
        *self.0.outcome.lock() = Some(result.clone());
        self.0.changed.notify_all();
        result.map_err(Error::Shared)
    }
}
impl Drop for UpgradeGuard {
    fn drop(&mut self) {
        let mut outcome = self.0.outcome.lock();
        if outcome.is_none() {
            *outcome = Some(Err(Arc::new(Error::Conflict(
                "database upgrade owner stopped unexpectedly".into(),
            ))));
            self.1
                .retain_upgrade_failure
                .store(true, std::sync::atomic::Ordering::Release);
        }
        self.0.changed.notify_all();
    }
}

pub(super) enum SchemaAccess {
    Current(Box<DatabaseConnection>),
    Upgrade(Arc<UpgradeJob>),
    Failed(Arc<Error>),
}

#[cfg(test)]
type UpgradeTestHook =
    Arc<dyn Fn(&mut SqliteConnection, &CancellationToken) -> Result<(), Error> + Send + Sync>;

#[cfg(test)]
type SchemaProbeTestHook = Arc<dyn Fn() + Send + Sync>;

/// RAII guard for a database quiesce barrier over one [`QuiesceScope`]. Lifts the barrier on
/// explicit `lift()` or on `Drop` (best-effort, never panics).
pub(crate) struct DatabaseQuiesceGuard<'a> {
    repository: &'a DatabaseRepository,
    id: u64,
    scope: QuiesceScope,
    lifted: bool,
}

impl DatabaseQuiesceGuard<'_> {
    /// The scope this barrier holds, for the search cache and other holders to join.
    pub(crate) fn scope(&self) -> &QuiesceScope {
        &self.scope
    }

    pub(crate) fn lift(mut self) {
        self.lift_inner();
    }

    fn lift_inner(&mut self) {
        if self.lifted {
            return;
        }
        self.lifted = true;
        let mut state = self
            .repository
            .state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        state.quiesced.retain(|(id, _)| *id != self.id);
    }
}

impl Drop for DatabaseQuiesceGuard<'_> {
    fn drop(&mut self) {
        self.lift_inner();
    }
}

/// Why a quiesce barrier could not be raised; each caller maps it to its own contract.
enum QuiesceRefusal {
    /// A deletion, move or pool build is in flight inside the scope.
    Busy,
    /// Another barrier already covers part of the scope.
    Overlapping,
    Failed(Error),
}

#[derive(Default)]
struct RepositoryState {
    entries: HashMap<EntryKey, Arc<DatabaseEntry>>,
    tombstones: HashSet<PathBuf>,
    /// Tombstoned paths whose database is being moved, not deleted: readers see it as busy.
    moving: HashSet<PathBuf>,
    quiesced: Vec<(u64, QuiesceScope)>,
    next_quiesce_id: u64,
    building: HashSet<EntryKey>,
    retired: Vec<Retirement>,
    retirement_reservations: usize,
    admissions: Vec<Weak<Admission>>,
    clock: u64,
}

impl RepositoryState {
    fn quiesce_covers(&self, parent: (u64, u64)) -> bool {
        self.quiesced
            .iter()
            .any(|(_, scope)| scope.covers_parent(parent))
    }
}

fn repository_state_poisoned<T>(_: std::sync::PoisonError<T>) -> Error {
    Error::Conflict("database repository state poisoned".into())
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
struct EntryKey {
    identity: (u64, u64),
    parent_identity: (u64, u64),
    path: PathBuf,
}

impl EntryKey {
    fn matches_predecessor(&self, other: &Self) -> bool {
        self.identity == other.identity || self.parent_identity == other.parent_identity
    }
}

#[derive(Clone)]
struct Retirement {
    key: EntryKey,
    connections: Arc<DrainGate>,
    owners: Arc<DrainGate>,
}

impl Retirement {
    fn complete(&self) -> bool {
        let connections = self.connections.snapshot();
        connections.closed
            && connections.outstanding == 0
            && self.owners.snapshot().outstanding == 0
    }

    fn wait(
        &self,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        const MESSAGE: &str = "database connections did not close before retirement timed out";
        self.connections
            .wait_drained_until(deadline, cancellation, MESSAGE)?;
        self.owners
            .wait_drained_until(deadline, cancellation, MESSAGE)
    }
}

struct Admission {
    key: EntryKey,
    connections: Option<Arc<DrainGate>>,
}

struct RetirementCapacity {
    state: Arc<Mutex<RepositoryState>>,
    reserved: bool,
}

impl RetirementCapacity {
    fn publish(&mut self, state: &mut RepositoryState) {
        state.retirement_reservations -= 1;
        self.reserved = false;
    }
}

impl Drop for RetirementCapacity {
    fn drop(&mut self) {
        if self.reserved {
            if let Ok(mut state) = self.state.lock() {
                state.retirement_reservations = state.retirement_reservations.saturating_sub(1);
            }
        }
    }
}

impl RepositoryState {
    fn prune_retirements(&mut self) {
        self.retired.retain(|retired| !retired.complete());
        self.admissions
            .retain(|admission| admission.strong_count() != 0);
    }

    fn retirement_reserved(&self, key: &EntryKey, connections: &Arc<DrainGate>) -> bool {
        self.admissions
            .iter()
            .filter_map(Weak::upgrade)
            .any(|admission| {
                key.matches_predecessor(&admission.key)
                    && !admission
                        .connections
                        .as_ref()
                        .is_some_and(|gate| Arc::ptr_eq(gate, connections))
            })
    }

    fn publish_retirement(
        &mut self,
        key: &EntryKey,
        entry: &DatabaseEntry,
    ) -> Result<DrainTicket, Error> {
        // The disposal ticket is published before removal, even if the pool has no handles.
        let disposal = entry
            .owners
            .enter()
            .ok_or_else(|| Error::Conflict("database disposal admission has closed".into()))?;
        entry.connections.close();
        self.retired.push(Retirement {
            key: key.clone(),
            connections: Arc::clone(&entry.connections),
            owners: Arc::clone(&entry.owners),
        });
        Ok(disposal)
    }
}

fn predecessor_admission(
    state: &Arc<Mutex<RepositoryState>>,
    key: &EntryKey,
    own: Option<&Arc<DrainGate>>,
    deadline: Instant,
    cancellation: Option<&CancellationToken>,
) -> Result<Arc<Admission>, Error> {
    predecessor_admission_inner(
        state,
        key,
        own,
        deadline,
        cancellation,
        #[cfg(test)]
        false,
    )
}

fn predecessor_admission_inner(
    state: &Arc<Mutex<RepositoryState>>,
    key: &EntryKey,
    own: Option<&Arc<DrainGate>>,
    deadline: Instant,
    cancellation: Option<&CancellationToken>,
    #[cfg(test)] worker: bool,
) -> Result<Arc<Admission>, Error> {
    loop {
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancellation);
        }
        let mut state = state.lock().map_err(repository_state_poisoned)?;
        state.prune_retirements();
        if own.is_some_and(|gate| gate.snapshot().closed) {
            return Err(Error::Conflict("database pool is retiring".into()));
        }
        let predecessors: Vec<_> = state
            .retired
            .iter()
            .filter(|retired| {
                key.matches_predecessor(&retired.key)
                    && !own.is_some_and(|gate| Arc::ptr_eq(gate, &retired.connections))
            })
            .cloned()
            .collect();
        if predecessors.is_empty() {
            if state.tombstones.contains(&key.path) && own.is_some() {
                return Err(Error::Conflict("database is being deleted".into()));
            }
            let admission = Arc::new(Admission {
                key: key.clone(),
                connections: own.cloned(),
            });
            state.admissions.push(Arc::downgrade(&admission));
            return Ok(admission);
        }
        drop(state);
        #[cfg(test)]
        run_test_hook(
            if worker {
                TestHook::WorkerPredecessorWait
            } else {
                TestHook::PredecessorWait
            },
            &key.path,
        );
        for predecessor in predecessors {
            if let Some(own) = own {
                loop {
                    if cancellation.is_some_and(CancellationToken::is_cancelled) {
                        return Err(Error::Cancellation);
                    }
                    if own.snapshot().closed {
                        return Err(Error::Conflict("database pool is retiring".into()));
                    }
                    let slice = deadline.min(Instant::now() + RETIRE_CANCELLATION_POLL);
                    match predecessor.wait(slice, cancellation) {
                        Ok(()) => break,
                        Err(Error::Conflict(_)) if Instant::now() < deadline => continue,
                        Err(error) => return Err(error),
                    }
                }
            } else {
                predecessor.wait(deadline, cancellation)?;
            }
            #[cfg(test)]
            run_test_hook(TestHook::PredecessorDrained, &key.path);
        }
    }
}

/// The sole owner of SQLite pools and per-database lifecycle state.
///
/// Canonical parent spellings share pools, locks, revisions and cache invalidations.
/// Distinct hard-link names keep separate keys, but bound SQLite admits only one
/// name per inode at a time. The bounded LRU eviction only releases idle entries,
/// and live callers keep their entry alive via Arc.
pub struct DatabaseRepository {
    pub(super) content_validation: super::content_validation::ContentValidationState,
    state: Arc<Mutex<RepositoryState>>,
    build_changed: Condvar,
    retire_wait: Duration,
    pool_connection_timeout: Duration,
    operations: crate::infra::operations::OperationRegistry,
    /// Set once at startup; absent in tests and when the app-data store could not be opened.
    version_store: std::sync::OnceLock<Arc<crate::version_history::store::VersionStore>>,
    #[cfg(test)]
    upgrade_test_hook: ParkingMutex<Option<UpgradeTestHook>>,
    #[cfg(test)]
    upgrade_after_write_test_hook: ParkingMutex<Option<UpgradeTestHook>>,
    #[cfg(test)]
    schema_probe_test_hook: ParkingMutex<Option<SchemaProbeTestHook>>,
    #[cfg(test)]
    fail_next_deletion_release: std::sync::atomic::AtomicBool,
    #[cfg(test)]
    vanished_retirement_attempts: std::sync::atomic::AtomicUsize,
}

/// Tauri mock apps never drop their managed state, so without this every pool a test opened
/// kept its r2d2 workers and SQLite files until the test binary exited, which pushed
/// `rust-macos-test` over the macOS per-process thread ceiling (f-20261205-01). libtest runs each
/// test on its own thread: when that thread exits, the repositories it built retire their idle
/// entries.
#[cfg(any(test, feature = "test-support"))]
struct TestThreadRepositories(std::cell::RefCell<Vec<std::sync::Weak<Mutex<RepositoryState>>>>);

#[cfg(any(test, feature = "test-support"))]
impl Drop for TestThreadRepositories {
    fn drop(&mut self) {
        for state in self.0.get_mut().drain(..) {
            if let Some(state) = state.upgrade() {
                retire_idle_entries(&state);
            }
        }
    }
}

/// Retires every idle entry exactly as an LRU eviction does (`entry_until`): the same idleness
/// test, the same refusal while an admission waits on it, the same retirement capacity, and the
/// retirement published before removal, so a connection still being established is fenced off.
/// Like the eviction, an entry whose retirement is held back — by an admission of a database in
/// the same directory, or by full retirement capacity — is waited for within `RETIRE_WAIT_TIMEOUT`,
/// never skipped: the thread exit is its only chance to be retired (f-20261217-05).
#[cfg(any(test, feature = "test-support"))]
fn retire_idle_entries(state: &Mutex<RepositoryState>) {
    let deadline = Instant::now() + RETIRE_WAIT_TIMEOUT;
    loop {
        let mut retired = Vec::new();
        let mut held_back = false;
        {
            let Ok(mut state) = state.lock() else {
                return;
            };
            state.prune_retirements();
            let idle: Vec<EntryKey> = state
                .entries
                .iter()
                .filter(|(_, entry)| Arc::strong_count(entry) == 1 && entry.is_idle())
                .map(|(key, _)| key.clone())
                .collect();
            for key in idle {
                if state.retired.len() + state.retirement_reservations >= MAX_OPEN_DATABASES {
                    held_back = true;
                    break;
                }
                let Some(entry) = state.entries.get(&key).cloned() else {
                    continue;
                };
                if state.retirement_reserved(&key, &entry.connections) {
                    held_back = true;
                    continue;
                }
                let Ok(disposal) = state.publish_retirement(&key, &entry) else {
                    continue;
                };
                let removed = state.entries.remove(&key);
                retired.push((entry, removed, disposal));
            }
        }
        // Pools close after the lock is released, in the eviction's order: closing reaches back in.
        for (entry, removed, disposal) in retired {
            drop(entry);
            drop(removed);
            drop(disposal);
        }
        if !held_back || Instant::now() >= deadline {
            return;
        }
        std::thread::sleep(RETIRE_CANCELLATION_POLL);
    }
}

#[cfg(any(test, feature = "test-support"))]
thread_local! {
    static TEST_THREAD_REPOSITORIES: TestThreadRepositories =
        const { TestThreadRepositories(std::cell::RefCell::new(Vec::new())) };
}

impl Default for DatabaseRepository {
    fn default() -> Self {
        let state = Arc::new(Mutex::new(RepositoryState::default()));
        // A repository built while its thread is already exiting is not released early.
        #[cfg(any(test, feature = "test-support"))]
        let _ = TEST_THREAD_REPOSITORIES.try_with(|repositories| {
            repositories.0.borrow_mut().push(Arc::downgrade(&state));
        });
        Self {
            content_validation: Default::default(),
            state,
            build_changed: Condvar::new(),
            retire_wait: RETIRE_WAIT_TIMEOUT,
            pool_connection_timeout: POOL_CONNECTION_TIMEOUT,
            operations: Default::default(),
            version_store: std::sync::OnceLock::new(),
            #[cfg(test)]
            upgrade_test_hook: Default::default(),
            #[cfg(test)]
            upgrade_after_write_test_hook: Default::default(),
            #[cfg(test)]
            schema_probe_test_hook: Default::default(),
            #[cfg(test)]
            fail_next_deletion_release: std::sync::atomic::AtomicBool::new(false),
            #[cfg(test)]
            vanished_retirement_attempts: std::sync::atomic::AtomicUsize::new(0),
        }
    }
}

impl DatabaseRepository {
    pub fn initialize_version_history(
        &self,
        store: Arc<crate::version_history::store::VersionStore>,
    ) {
        if self.version_store.set(store).is_err() {
            log::warn!("database version history was already initialized");
        }
    }

    pub(crate) fn version_store(
        &self,
    ) -> Option<&Arc<crate::version_history::store::VersionStore>> {
        self.version_store.get()
    }

    pub(crate) fn with_operations(operations: crate::infra::operations::OperationRegistry) -> Self {
        Self {
            operations,
            ..Self::default()
        }
    }

    /// The job never acquires write_lock or index_lock. Their holders may wait on it.
    /// Entry leases bound ownership and make deletion/replacement cancel and drain the job.
    pub(super) fn schema_access(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<SchemaAccess, Error> {
        self.schema_access_inner(target, cancellation, true)
    }

    fn schema_access_inner(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
        report_busy: bool,
    ) -> Result<SchemaAccess, Error> {
        loop {
            let token = cancellation.cloned().unwrap_or_default();
            if self.identity_from_probe(target, &token, false)?.length == 0 {
                return Err(migrations::uninitialized_database_error());
            }
            let (key, entry, probe) = self.entry(target, cancellation)?;
            let identity = DatabaseSchemaIdentity::from_probe(&probe);
            let generation = {
                let mut state = entry.upgrade.lock();
                if let Some(access) = UpgradeRecord::access(&mut state, &identity, report_busy) {
                    return Ok(access);
                }
                entry
                    .retain_upgrade_failure
                    .store(false, std::sync::atomic::Ordering::Release);
                entry
                    .upgrade_generation
                    .load(std::sync::atomic::Ordering::Relaxed)
            };
            let lease = entry.acquire()?;
            let admission = self.predecessor_admission_for(target, &token)?;
            let probe_result = (|| {
                #[cfg(test)]
                {
                    entry
                        .schema_probe_count
                        .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                    let hook = self.schema_probe_test_hook.lock().clone();
                    if let Some(hook) = hook {
                        hook();
                    }
                }
                let mut connection = self.establish_read_only(target, &entry.bound)?;
                let busy_timeout_ms = if report_busy {
                    METADATA_READ_BUSY_TIMEOUT_MS
                } else {
                    CONNECTION_BUSY_TIMEOUT_MS
                };
                connection.batch_execute(&format!("PRAGMA busy_timeout = {busy_timeout_ms};"))?;
                drop(admission);
                let needs_upgrade = match migrations::needs_upgrade(&mut connection) {
                    Ok(needs_upgrade) => needs_upgrade,
                    Err(error @ Error::InvalidInput(_))
                        if !migrations::is_uninitialized_database(&error) =>
                    {
                        true
                    }
                    Err(error) => return Err(error),
                };
                // A missing title only costs the waiting row its name, never the upgrade.
                let title = if needs_upgrade {
                    migrations::info_value(&mut connection, "Title").unwrap_or_else(|error| {
                        log::warn!(
                            "title of {:?} awaiting upgrade was not read: {}",
                            target.leaf(),
                            error.diagnostic()
                        );
                        None
                    })
                } else {
                    None
                };
                Ok((connection, needs_upgrade, title))
            })();
            let mut state = entry.upgrade.lock();
            // Another owner may have finished and its record may already have been consumed.
            // Re-probe that generation rather than admitting a job from an obsolete SQLite read.
            if entry
                .upgrade_generation
                .load(std::sync::atomic::Ordering::Relaxed)
                != generation
            {
                drop(state);
                continue;
            }
            if entry.leases.snapshot().closed {
                return Err(Error::Conflict(
                    "database is being replaced or deleted".into(),
                ));
            }
            let (connection, needs_upgrade, title) = probe_result?;
            if !needs_upgrade {
                drop(state);
                return Ok(SchemaAccess::Current(Box::new(DatabaseConnection {
                    connection: DatabaseConnectionInner::BoundRead(connection),
                    _lease: lease,
                })));
            }
            let parent = target.parent().try_clone()?;
            let leaf = target.leaf().to_owned();
            let operation = self.operations.accept("database_schema_upgrade")?;
            let job = Arc::new(UpgradeJob {
                title,
                cancellation: operation.token(),
                outcome: ParkingMutex::new(None),
                changed: ParkingCondvar::new(),
                #[cfg(test)]
                waiters: std::sync::atomic::AtomicUsize::new(0),
                #[cfg(test)]
                content_pragma_counts: ParkingMutex::new((0, 0)),
            });
            let guard = UpgradeGuard(Arc::clone(&job), Arc::clone(&entry));
            *state = Some(UpgradeRecord {
                identity,
                job: Arc::clone(&job),
            });
            entry
                .upgrade_generation
                .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            drop(state);
            drop(connection);
            let worker_entry = Arc::clone(&entry);
            let repository_state = Arc::clone(&self.state);
            let cancellation = job.cancellation.clone();
            #[cfg(test)]
            let hook = self.upgrade_test_hook.lock().clone();
            #[cfg(test)]
            let after_write_hook = self.upgrade_after_write_test_hook.lock().clone();
            #[cfg(test)]
            let worker_job = Arc::clone(&job);
            let workflow = async move {
                let _ = crate::infra::operations::run_native_operation(
                operation,
                "database_schema_upgrade",
                async move {
                    // Waiters can occupy every gateway permit. This worker must stay outside it.
                    let outcome = tokio::task::spawn_blocking(move || {
                        let _lease = lease;
                        let mut connection = worker_entry.get_connection_cancellable(
                            &repository_state,
                            &key,
                            Instant::now() + RETIRE_WAIT_TIMEOUT,
                            Some(&cancellation),
                        )?;
                        super::cancellation_check(&cancellation)?;
                        if !worker_entry.bound.retained_name_is_current()? {
                            return Err(Error::Conflict(
                                "database changed after capability resolution".into(),
                            ));
                        }
                        #[cfg(test)]
                        let _after_write_hook = after_write_hook.map(|hook| {
                            let cancellation = cancellation.clone();
                            migrations::after_first_write_hook(move |connection| {
                                let count = sql_query("SELECT COUNT(*) AS count FROM pragma_table_info('Players') WHERE name='GameCount'")
                                    .get_result::<CountRow>(connection)?.count;
                                assert_eq!(count, 1, "the migration must have written the new column before this checkpoint");
                                hook(connection, &cancellation)
                            })
                        });
                        #[cfg(test)]
                        migrations::take_content_pragma_counts();
                        let result =
                            immediate_write_transaction(&mut connection, |connection| {
                                let validated =
                                    super::sqlite_cancellation::with_sqlite_cancellation(
                                        &cancellation,
                                        || {
                                            #[cfg(test)]
                                            if let Some(hook) = hook {
                                                hook(connection, &cancellation)?;
                                            }
                                            migrations::validate_existing_database(connection)
                                        },
                                    )?;
                                super::cancellation_check(&cancellation)?;
                                // Bind the revision to the content validation snapshot. Failure
                                // to capture a stamp must not roll back a successful upgrade.
                                Ok(validated.then(|| read_data_revision(connection)))
                            });
                        #[cfg(test)]
                        { *worker_job.content_pragma_counts.lock() = migrations::take_content_pragma_counts(); }
                        super::settle_wal(&mut connection, &leaf);
                        let committed_probe = crate::infra::fs::probe_regular_file_at(&parent, &leaf);
                        if let Ok(probe) = &committed_probe {
                            if let Some(record) = worker_entry.upgrade.lock().as_mut() {
                                record.identity = DatabaseSchemaIdentity::from_probe(probe);
                            }
                        }
                        match result {
                            Ok(Some(Ok(data_revision))) => {
                                match committed_probe {
                                    Ok(probe) => {
                                        worker_entry.state.lock().map_err(repository_state_poisoned)?
                                            .passed_stamp_due = Some(DatabaseIdentity {
                                                data_revision,
                                                object: probe.identity,
                                                length: probe.length,
                                                modified: probe.modified,
                                            });
                                    }
                                    Err(error) => log::warn!(
                                        "passed content validation identity lookup failed for {:?}: {}",
                                        leaf, error.diagnostic()
                                    ),
                                }
                                Ok(())
                            }
                            Ok(Some(Err(error))) => {
                                log::warn!(
                                    "passed content validation identity lookup failed for {:?}: {}",
                                    leaf, error.diagnostic()
                                );
                                Ok(())
                            }
                            Ok(None) => Ok(()),
                            Err(_) if cancellation.is_cancelled() => Err(Error::Cancellation),
                            Err(error) => Err(error),
                        }
                    })
                    .await
                    .map_err(|error| {
                        Error::task_join(
                            "database upgrade worker failed",
                            &error,
                            "database_schema_upgrade",
                        )
                    })
                    .and_then(|result| result);
                    guard.finish(outcome)
                },
            )
            .await;
            };
            match tokio::runtime::Handle::try_current() {
                Ok(runtime) => {
                    runtime.spawn(workflow);
                }
                Err(_) => {
                    tauri::async_runtime::spawn(workflow);
                }
            }
            return Ok(SchemaAccess::Upgrade(job));
        }
    }

    pub(super) fn ensure_schema_current(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        match self.schema_access_inner(target, cancellation, false)? {
            SchemaAccess::Current(_) => Ok(()),
            SchemaAccess::Upgrade(job) => job.wait(cancellation),
            SchemaAccess::Failed(error) => Err(Error::Shared(error)),
        }
    }

    /// Reads the existing pragma-count witness on the thread that now owns migration.
    #[cfg(test)]
    pub(super) fn upgrade_content_pragma_counts_for_test(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<(usize, usize), Error> {
        let (_, entry, _) = self.entry(target, None)?;
        let upgrade = entry.upgrade.lock();
        let record = upgrade
            .as_ref()
            .ok_or_else(|| Error::Conflict("test expected an upgrade record".into()))?;
        let counts = *record.job.content_pragma_counts.lock();
        Ok(counts)
    }

    pub(super) fn ensure_schema_if_initialized(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        if self
            .identity_from_probe(target, cancellation, false)?
            .length
            == 0
        {
            return Ok(());
        }
        // An empty SQLite header is also an import destination, not an existing schema.
        match self.ensure_schema_current(target, Some(cancellation)) {
            Err(error) if migrations::is_uninitialized_database(&error) => Ok(()),
            result => result,
        }
    }
    #[cfg(test)]
    pub(crate) fn with_retire_wait(retire_wait: Duration) -> Self {
        Self {
            retire_wait,
            ..Self::default()
        }
    }

    /// Retires this repository's idle entries, as its building test thread does when it exits;
    /// for a fixture that builds many repositories in one test.
    #[cfg(any(test, feature = "test-support"))]
    // Its caller, the linked-collections fixture, exists only on Unix.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) fn retire_idle_entries_for_test(&self) {
        retire_idle_entries(&self.state);
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn with_pool_connection_timeout(pool_connection_timeout: Duration) -> Self {
        Self {
            pool_connection_timeout,
            ..Self::default()
        }
    }

    pub fn connection(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<DatabaseConnection, Error> {
        let token = cancellation.cloned().unwrap_or_default();
        if self.identity_from_probe(target, &token, false)?.length == 0 {
            return Err(migrations::uninitialized_database_error());
        }
        let (_, cached_entry, probe) = self.entry(target, cancellation)?;
        let cached_identity = DatabaseSchemaIdentity::from_probe(&probe);
        let cached = {
            let upgrade = cached_entry.upgrade.lock();
            upgrade.is_none()
                && cached_entry
                    .state
                    .lock()
                    .map_err(repository_state_poisoned)?
                    .schema_identity
                    .as_ref()
                    == Some(&cached_identity)
        };
        // Neither admission nor schema-state locks extend into pool acquisition or SQLite.
        if !cached {
            self.ensure_schema_current(target, cancellation)?;
        }
        drop(cached_entry);
        super::sqlite_cancellation::install()?;
        let (entry, lease, mut connection, probe) = self.acquire_probed(target, cancellation)?;
        let identity = DatabaseSchemaIdentity::from_probe(&probe);
        let requires_validation = entry
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .schema_identity
            .as_ref()
            != Some(&identity);
        if requires_validation {
            migrations::check_current_database(&mut connection)?;
            self.mark_schema_validated_entry(&entry, identity)?;
        }
        Ok(DatabaseConnection {
            connection: DatabaseConnectionInner::Pooled(connection),
            _lease: lease,
        })
    }

    /// Consumes a committed migration's publication record only for that identity.
    pub(super) fn take_passed_stamp_due(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<Option<DatabaseIdentity>, Error> {
        let entry = self
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .entries
            .get(&entry_key(target)?)
            .cloned();
        let Some(entry) = entry else {
            return Ok(None);
        };
        let due = entry
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .passed_stamp_due
            .clone();
        let Some(identity) = due else {
            return Ok(None);
        };
        if self.database_identity(target)? != identity {
            return Ok(None);
        }
        let mut state = entry.state.lock().map_err(repository_state_poisoned)?;
        if state.passed_stamp_due.as_ref() == Some(&identity) {
            state.passed_stamp_due = None;
            Ok(Some(identity))
        } else {
            Ok(None)
        }
    }

    pub fn initialization_connection(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<DatabaseConnection, Error> {
        super::sqlite_cancellation::install()?;
        let (_entry, lease, connection, _probe) = self.acquire_probed(target, cancellation)?;
        Ok(DatabaseConnection {
            connection: DatabaseConnectionInner::Pooled(connection),
            _lease: lease,
        })
    }

    /// Keep the production pool exhausted for command acquisition regression tests.
    /// Remove with the shared acquisition contention harness if it is superseded.
    ///
    /// Retries pool timeouts: the caller's `with_pool_connection_timeout` is the
    /// export-contention budget (often 100 ms), not the budget to open
    /// `MAX_CONNECTIONS_PER_DATABASE` SQLite connections under `cargo test`.
    #[cfg(any(test, feature = "test-support"))]
    pub fn hold_all_connections_for_test(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<Vec<DatabaseConnection>, Error> {
        const HOLD_DEADLINE: Duration = Duration::from_secs(10);
        let deadline = Instant::now() + HOLD_DEADLINE;
        let mut held = Vec::with_capacity(MAX_CONNECTIONS_PER_DATABASE as usize);
        while held.len() < MAX_CONNECTIONS_PER_DATABASE as usize {
            match self.initialization_connection(target, None) {
                Ok(connection) => held.push(connection),
                Err(error) if error.is_database_busy() && Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                Err(error) => return Err(error),
            }
        }
        Ok(held)
    }

    /// Test-fixture helper for creating non-game SQLite schemas. Production
    /// puzzle reads use the read-only open below.
    #[cfg(all(test, unix))]
    pub fn schema_specific_connection(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<DatabaseConnection, Error> {
        self.initialization_connection(target, None)
    }

    /// Opens the authorized file itself, read-only, for schemas this repository does not own
    /// (puzzle databases). The pool is not used because its setup switches a file to WAL.
    /// The entry lease makes deletion and folder moves wait for the read, like any pooled one.
    pub(crate) fn leased_read_only_connection(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<DatabaseConnection, Error> {
        let (_, entry, _) = self.entry(target, Some(cancellation))?;
        let lease = entry.acquire()?;
        let admission = self.predecessor_admission_for(target, cancellation)?;
        let mut connection = self.establish_read_only(target, &entry.bound)?;
        connection.batch_execute(&format!(
            "PRAGMA busy_timeout = {CONNECTION_BUSY_TIMEOUT_MS};"
        ))?;
        drop(admission);
        Ok(DatabaseConnection {
            connection: DatabaseConnectionInner::BoundRead(connection),
            _lease: lease,
        })
    }

    /// The caller holds the predecessor admission across this open.
    fn establish_read_only(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        bound: &BoundDatabase,
    ) -> Result<super::bound_sqlite::BoundConnection<SqliteConnection>, Error> {
        let uri = bound.uri(SqliteMode::ReadOnly)?;
        let refusal_count = bound.refusal_count();
        let lifetime = bound.connection_lifetime()?;
        SqliteConnection::establish(&uri)
            .map_err(crate::error::map_sqlite_establish)
            .map(|connection| lifetime.wrap(connection))
            .map_err(|error| self.classify_bound_open_error(target, bound, refusal_count, error))
    }

    pub fn database_identity(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<DatabaseIdentity, Error> {
        self.database_identity_with_cancellation(target, None)
    }

    fn database_identity_with_cancellation(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<DatabaseIdentity, Error> {
        let owned_cancellation;
        let cancellation = match cancellation {
            Some(cancellation) => cancellation,
            None => {
                owned_cancellation = CancellationToken::new();
                &owned_cancellation
            }
        };
        self.identity_from_probe(target, cancellation, true)
    }

    pub fn database_identity_expected(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        expected_object: (u64, u64),
        cancellation: Option<&CancellationToken>,
    ) -> Result<DatabaseIdentity, Error> {
        let identity = self.database_identity_with_cancellation(target, cancellation)?;
        if identity.object != expected_object {
            return Err(Error::Conflict(
                "database changed after capability resolution".into(),
            ));
        }
        Ok(identity)
    }

    pub fn identity_from_probe(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        hydrate: bool,
    ) -> Result<DatabaseIdentity, Error> {
        if !hydrate {
            let schema = self.probe_schema(target, cancellation)?;
            self.tombstone_conflict(target)?;
            super::cancellation_check(cancellation)?;
            return Ok(DatabaseIdentity {
                data_revision: 0,
                object: schema.object,
                length: schema.length,
                modified: schema.modified,
            });
        }

        let mut wrote_main = false;
        for sample in 0..2 {
            let (s1, r1) = self.probe_schema_and_revision(target, cancellation, &mut wrote_main)?;
            let (s2, r2) = self.probe_schema_and_revision(target, cancellation, &mut wrote_main)?;
            let (s3, r3) = self.probe_schema_and_revision(target, cancellation, &mut wrote_main)?;
            let (s4, r4) = self.probe_schema_and_revision(target, cancellation, &mut wrote_main)?;
            self.tombstone_conflict(target)?;
            if s1 == s2 && s2 == s3 && s3 == s4 && r1 == r2 && r2 == r3 && r3 == r4 {
                super::cancellation_check(cancellation)?;
                return Ok(DatabaseIdentity {
                    data_revision: r4,
                    object: s4.object,
                    length: s4.length,
                    modified: s4.modified,
                });
            }
            if sample != 0 || !wrote_main {
                break;
            }
        }
        Err(Error::Conflict(
            "database changed while reading its identity".into(),
        ))
    }

    fn probe_schema_and_revision(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        wrote_main: &mut bool,
    ) -> Result<(DatabaseSchemaIdentity, u64), Error> {
        let schema = self.probe_schema(target, cancellation)?;
        let revision = self.read_revision_tracking_writes(target, cancellation, wrote_main)?;
        Ok((schema, revision))
    }

    fn probe_schema(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<DatabaseSchemaIdentity, Error> {
        super::cancellation_check(cancellation)?;
        self.tombstone_conflict(target)?;
        let probe = self.probe_current(target)?;
        Ok(DatabaseSchemaIdentity::from_probe(&probe))
    }

    /// Waits for every retired predecessor sharing object or parent identity, with cancellation
    /// and one absolute deadline of now + retire_wait. The guard blocks matching retirement
    /// publication through retirement_reserved. Hold it across SQLite establishment, then drop
    /// it before long work, as content scans do before validate_content.
    pub(super) fn predecessor_admission_for(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<impl Drop, Error> {
        super::cancellation_check(cancellation)?;
        crate::infra::inode_ownership::check_sqlite(target.identity())?;
        let key = entry_key(target)?;
        predecessor_admission(
            &self.state,
            &key,
            None,
            Instant::now() + self.retire_wait,
            Some(cancellation),
        )
    }

    #[cfg(test)]
    fn read_revision(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
    ) -> Result<u64, Error> {
        self.read_revision_tracking_writes(target, cancellation, &mut false)
    }

    pub(super) fn with_read_only_connection<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        operation: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
    ) -> Result<T, Error> {
        let mut wrote_main = false;
        self.with_read_only_connection_tracking_writes(
            target,
            cancellation,
            &mut wrote_main,
            operation,
        )
    }

    fn with_read_only_connection_tracking_writes<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        wrote_main: &mut bool,
        operation: impl FnOnce(&mut SqliteConnection) -> Result<T, Error>,
    ) -> Result<T, Error> {
        super::cancellation_check(cancellation)?;
        super::sqlite_cancellation::install()?;
        let mut attempted_retirement = false;
        let (_admission, bound) = loop {
            let admission = self.predecessor_admission_for(target, cancellation)?;
            self.tombstone_conflict(target)?;
            match self.acquire_bound(target) {
                Ok(bound) => break (admission, bound),
                Err(error) => {
                    drop(admission);
                    *wrote_main |= self.recover_vanished_holder_conflict(
                        target,
                        Some(cancellation),
                        &mut attempted_retirement,
                        error,
                    )?;
                }
            }
        };
        let mut connection = self.establish_read_only(target, &bound)?;
        super::sqlite_cancellation::with_sqlite_cancellation(cancellation, || {
            operation(&mut connection)
        })
    }

    fn read_revision_tracking_writes(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        wrote_main: &mut bool,
    ) -> Result<u64, Error> {
        let revision = self.with_read_only_connection_tracking_writes(
            target,
            cancellation,
            wrote_main,
            read_data_revision,
        )?;
        #[cfg(test)]
        run_test_hook(TestHook::AfterReadRevision, target.path());
        Ok(revision)
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn insert_tombstone_for_test(&self, path: PathBuf) {
        self.state
            .lock()
            .expect("repository state")
            .tombstones
            .insert(path);
    }

    #[cfg(any(test, feature = "test-support"))]
    pub fn remove_tombstone_for_test(&self, path: &std::path::Path) {
        self.state
            .lock()
            .expect("repository state")
            .tombstones
            .remove(path);
    }

    /// Whether a quiesce barrier covers databases in directory `parent`.
    pub(crate) fn is_quiesced(&self, parent: (u64, u64)) -> bool {
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .quiesce_covers(parent)
    }

    pub(crate) fn check_target_not_quiesced(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<(), Error> {
        let parent_identity = crate::infra::path_authority::opened_file_identity(target.parent())?;
        if self.is_quiesced(parent_identity) {
            return Err(Error::Conflict(crate::error::DATABASE_QUIESCED.into()));
        }
        Ok(())
    }

    /// Refuses database access when `target` has an active deletion tombstone OR a quiesce
    /// barrier covers it (`state.quiesced`).
    fn tombstone_conflict(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<(), Error> {
        let parent_identity = crate::infra::path_authority::opened_file_identity(target.parent())?;
        let state = self.state.lock().map_err(repository_state_poisoned)?;
        if state.moving.contains(target.path()) {
            return Err(Error::Conflict(crate::error::DATABASE_QUIESCED.into()));
        }
        if state.tombstones.contains(target.path()) {
            return Err(Error::Conflict("database is being deleted".into()));
        }
        if state.quiesce_covers(parent_identity) {
            return Err(Error::Conflict(crate::error::DATABASE_QUIESCED.into()));
        }
        Ok(())
    }

    #[cfg(all(test, unix))]
    pub fn mark_schema_validated(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<(), Error> {
        let (_key, entry, probe) = self.entry(target, None)?;
        self.mark_schema_validated_entry(&entry, DatabaseSchemaIdentity::from_probe(&probe))
    }

    #[cfg(all(test, unix))]
    pub fn with_write_lock<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        let (_, entry, _) = self.entry(target, None)?;
        let _lease = entry.acquire()?;
        let _guard = entry.write_lock.lock();
        operation()
    }

    pub fn with_write_lock_cancellable<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        let (_, entry, _) = self.entry(target, Some(cancellation))?;
        let _lease = entry.acquire()?;
        let _guard =
            crate::infra::cancellable_lock::lock_cancellable(&entry.write_lock, cancellation)?;
        operation()
    }

    #[cfg(test)]
    pub(crate) fn index_lock_for_test(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<Arc<ParkingMutex<()>>, Error> {
        let (_, entry, _) = self.entry(target, None)?;
        Ok(Arc::clone(&entry.index_lock))
    }

    pub fn with_index_lock_cancellable<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        let (_, entry, _) = self.entry(target, Some(cancellation))?;
        let _lease = entry.acquire()?;
        let _guard =
            crate::infra::cancellable_lock::lock_cancellable(&entry.index_lock, cancellation)?;
        operation()
    }

    /// Evicts every resource owned by this canonical database. A future open
    /// receives a fresh pool and therefore cannot use a deleted/replaced file.
    #[cfg(test)]
    pub fn close_and_invalidate(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<(), Error> {
        let key = entry_key(target)?;
        let entry = self
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .entries
            .get(&key)
            .cloned();
        if let Some(entry) = entry {
            entry.retire_and_wait(self.retire_wait)?;
            self.close_retired_entry(&key, &entry, None)?;
        }
        Ok(())
    }

    #[cfg(all(test, unix))]
    pub fn deletion_is_waiting(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<bool, Error> {
        let key = entry_key(target)?;
        let entry = self
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .entries
            .get(&key)
            .cloned();
        Ok(entry.is_some_and(|entry| {
            let snapshot = entry.leases.snapshot();
            snapshot.closed && snapshot.outstanding != 0
        }))
    }

    #[cfg(all(test, unix))]
    pub(crate) fn is_building(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<bool, Error> {
        let key = entry_key(target)?;
        Ok(self
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .building
            .contains(&key))
    }

    /// Reserves a database name before unlinking it so no concurrent command
    /// can recreate a pool for the soon-to-be-deleted inode. The reservation
    /// is released only after the deletion operation has reached a terminal
    /// success/failure result.
    #[cfg(all(test, unix))]
    pub fn delete_exclusive<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        self.delete_exclusive_inner(target, None, operation)
    }

    /// Reserves and retires a database entry cooperatively. Cancellation may stop the wait only
    /// before `operation` starts; once unlink begins, the operation and its caller-owned cleanup
    /// tail retain the committed outcome.
    pub fn delete_exclusive_cancellable<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        self.delete_exclusive_inner(target, Some(cancellation), operation)
    }

    /// Reserves and retires a database entry like [`Self::delete_exclusive_cancellable`], for a
    /// move: while `operation` runs, opens of the database refuse with the retryable
    /// `databaseBusy` conflict instead of "being deleted".
    pub fn move_exclusive_cancellable<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: &CancellationToken,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        let path = target.path().to_owned();
        self.state
            .lock()
            .map_err(repository_state_poisoned)?
            .moving
            .insert(path.clone());
        let result = self.delete_exclusive_inner(target, Some(cancellation), operation);
        self.state
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .moving
            .remove(&path);
        result
    }

    fn delete_exclusive_inner<T>(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
        operation: impl FnOnce() -> Result<T, Error>,
    ) -> Result<T, Error> {
        let tombstone = self.reserve_for_deletion(target, cancellation)?;
        let result = operation();
        self.release_deletion(tombstone)?;
        result
    }

    fn reserve_for_deletion(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<TombstoneGuard<'_>, Error> {
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancellation);
        }
        let deadline = Instant::now() + self.retire_wait;
        let key = entry_key(target)?;
        let path = target.path().to_owned();
        let entry = {
            let state = self.state.lock().map_err(repository_state_poisoned)?;
            let mut state = self.wait_while_building_until(state, &key, deadline, cancellation)?;
            if !state.tombstones.insert(path.clone()) {
                return Err(Error::Conflict(
                    "database deletion is already in progress".into(),
                ));
            }
            state.entries.get(&key).cloned()
        };
        let mut tombstone = TombstoneGuard::new(self, path.clone(), entry.clone());
        if let Some(entry) = &entry {
            entry.retire_and_wait_cancellable(
                deadline.saturating_duration_since(Instant::now()),
                cancellation,
            )?;
        }
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancellation);
        }
        if let Some(entry) = &entry {
            self.close_retired_entry_until(&key, entry, deadline, cancellation)?;
        }
        // Retain admission through the unlink callback. A matching retirement cannot be
        // published in the gap after the final recheck and before destructive work.
        tombstone.admission = Some(predecessor_admission(
            &self.state,
            &key,
            None,
            deadline,
            cancellation,
        )?);
        Ok(tombstone)
    }

    fn release_deletion(&self, mut tombstone: TombstoneGuard<'_>) -> Result<(), Error> {
        #[cfg(test)]
        if self
            .fail_next_deletion_release
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            return Err(Error::Conflict(
                "injected database deletion release failure".into(),
            ));
        }
        let mut state = self.state.lock().map_err(repository_state_poisoned)?;
        state.tombstones.remove(&tombstone.path);
        tombstone.disarm();
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn fail_next_deletion_release(&self) {
        self.fail_next_deletion_release
            .store(true, std::sync::atomic::Ordering::SeqCst);
    }

    /// Installs a barrier over the whole tree of the root at `root_path` (`root_identity` and
    /// every directory below it) refusing new database openings there, checks for in-flight
    /// mutations/builds there, and exclusively closes and drops every open pool/binding there.
    /// Lifting the guard (explicitly or on drop) removes the barrier on every exit path.
    /// Refusals keep the folder-switch contract (`RootBusy`, `SwitchInProgress`).
    pub(crate) fn quiesce_root<'a>(
        &'a self,
        root_identity: (u64, u64),
        root_path: &std::path::Path,
        cancellation: &CancellationToken,
    ) -> Result<DatabaseQuiesceGuard<'a>, Error> {
        let root = crate::infra::path_authority::open_directory_for_identity_probe(root_path)?;
        let mut scope = QuiesceScope::for_tree(&root, cancellation)?;
        scope.include_directory(root_identity);
        self.quiesce_scope_inner(scope, Some(root_path), cancellation)
            .map_err(|refusal| match refusal {
                QuiesceRefusal::Busy => {
                    Error::FolderSwitch(crate::error::FolderSwitchFailure::RootBusy)
                }
                QuiesceRefusal::Overlapping => {
                    Error::FolderSwitch(crate::error::FolderSwitchFailure::SwitchInProgress)
                }
                QuiesceRefusal::Failed(error) => error,
            })
    }

    /// Installs a barrier over `scope` (a database folder being moved or renamed). Work in flight
    /// inside the scope, or another barrier overlapping it, refuses with the retryable
    /// `databaseBusy` conflict.
    pub(crate) fn quiesce_subtree<'a>(
        &'a self,
        scope: QuiesceScope,
        cancellation: &CancellationToken,
    ) -> Result<DatabaseQuiesceGuard<'a>, Error> {
        self.quiesce_scope_inner(scope, None, cancellation)
            .map_err(|refusal| match refusal {
                QuiesceRefusal::Busy | QuiesceRefusal::Overlapping => {
                    Error::Conflict(crate::error::DATABASE_QUIESCED.into())
                }
                // A pool or validation scan that outlives the wait is busy work, not a failure.
                QuiesceRefusal::Failed(Error::Conflict(message))
                    if message.contains("timed out") =>
                {
                    Error::Conflict(crate::error::DATABASE_QUIESCED.into())
                }
                QuiesceRefusal::Failed(error) => error,
            })
    }

    fn quiesce_scope_inner<'a>(
        &'a self,
        scope: QuiesceScope,
        root_path: Option<&std::path::Path>,
        cancellation: &CancellationToken,
    ) -> Result<DatabaseQuiesceGuard<'a>, QuiesceRefusal> {
        let deadline = Instant::now() + self.retire_wait;
        let under_scope = |key: &EntryKey| {
            scope.covers_parent(key.parent_identity)
                || root_path.is_some_and(|root| key.path.starts_with(root))
        };
        let (id, matching_entries): (u64, Vec<(EntryKey, Arc<DatabaseEntry>)>) = {
            let mut state = self
                .state
                .lock()
                .map_err(|error| QuiesceRefusal::Failed(repository_state_poisoned(error)))?;
            let tombstone_matches = state.tombstones.iter().any(|path| {
                if root_path.is_some_and(|root| path.starts_with(root)) {
                    return true;
                }
                let Some(parent) = path.parent() else {
                    return true;
                };
                match crate::infra::path_authority::open_directory_for_identity_probe(parent)
                    .and_then(|dir| crate::infra::path_authority::opened_file_identity(&dir))
                {
                    Ok(id) => scope.covers_parent(id),
                    // Never silently degrade to unrelated when an identity probe fails.
                    Err(_) => true,
                }
            });
            if tombstone_matches || state.building.iter().any(under_scope) {
                return Err(QuiesceRefusal::Busy);
            }
            if state
                .quiesced
                .iter()
                .any(|(_, existing)| existing.overlaps(&scope))
            {
                return Err(QuiesceRefusal::Overlapping);
            }
            state.next_quiesce_id = state.next_quiesce_id.wrapping_add(1);
            let id = state.next_quiesce_id;
            state.quiesced.push((id, scope.clone()));
            let matching = state
                .entries
                .iter()
                .filter(|(key, _)| under_scope(key))
                .map(|(key, entry)| (key.clone(), Arc::clone(entry)))
                .collect();
            (id, matching)
        };
        let guard = DatabaseQuiesceGuard {
            repository: self,
            id,
            scope,
            lifted: false,
        };
        for (key, entry) in matching_entries {
            entry
                .retire_and_wait_cancellable(
                    deadline.saturating_duration_since(Instant::now()),
                    Some(cancellation),
                )
                .map_err(QuiesceRefusal::Failed)?;
            self.close_retired_entry_until(&key, &entry, deadline, Some(cancellation))
                .map_err(QuiesceRefusal::Failed)?;
        }
        super::content_validation::quiesce_scope(self, guard.scope(), root_path, cancellation)
            .map_err(QuiesceRefusal::Failed)?;
        Ok(guard)
    }

    fn entry(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(EntryKey, Arc<DatabaseEntry>, RegularFileMetadata), Error> {
        self.entry_until(target, Instant::now() + self.retire_wait, cancellation)
    }

    fn entry_until(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(EntryKey, Arc<DatabaseEntry>, RegularFileMetadata), Error> {
        if let Some(cancellation) = cancellation {
            super::cancellation_check(cancellation)?;
        }
        crate::infra::inode_ownership::check_sqlite(target.identity())?;
        // Identity and lock-only callers can create the pool before `connection()` is reached.
        // Register the SQLite auto-extension at the one shared construction boundary so every
        // pooled connection receives the cancellation progress handler.
        super::sqlite_cancellation::install()?;
        let key = entry_key(target)?;
        let mut initial_probe = self.entry_probe(target, &key, cancellation)?;
        let mut attempted_retirement = false;
        loop {
            let mut state = self.state.lock().map_err(repository_state_poisoned)?;
            state.prune_retirements();
            if state.moving.contains(target.path()) {
                return Err(Error::Conflict(crate::error::DATABASE_QUIESCED.into()));
            }
            if state.tombstones.contains(target.path()) {
                return Err(Error::Conflict("database is being deleted".into()));
            }
            if state.quiesce_covers(key.parent_identity) {
                return Err(Error::Conflict(crate::error::DATABASE_QUIESCED.into()));
            }
            state.clock = state.clock.saturating_add(1);
            let now = state.clock;
            if let Some(entry) = state.entries.get(&key).cloned() {
                let retiring = entry.leases.snapshot().closed;
                if retiring {
                    return Err(Error::Conflict(
                        "database is being replaced or deleted".into(),
                    ));
                }
                entry
                    .state
                    .lock()
                    .map_err(repository_state_poisoned)?
                    .last_used = now;
                return Ok((key, entry, initial_probe));
            }
            if state.building.contains(&key) {
                drop(state);
                self.wait_while_building_key(&key, deadline, cancellation)?;
                initial_probe = self.entry_probe(target, &key, cancellation)?;
                continue;
            }
            state.building.insert(key.clone());
            drop(state);
            let mut build_guard = BuildGuard {
                repository: self,
                key: key.clone(),
                finished: false,
            };

            let mut capacity = Some(self.reserve_retirement_capacity(deadline, cancellation)?);
            let (admission, bound) = loop {
                let admission =
                    predecessor_admission(&self.state, &key, None, deadline, cancellation)?;

                self.probe_current(target)?;
                #[cfg(all(test, unix))]
                run_test_hook(TestHook::PreBuild, target.path());
                match self.acquire_bound(target) {
                    Ok(bound) => break (admission, bound),
                    Err(error) => {
                        drop(admission);
                        drop(capacity.take());
                        self.recover_vanished_holder_conflict(
                            target,
                            cancellation,
                            &mut attempted_retirement,
                            error,
                        )?;
                    }
                }
            };
            let uri = bound.uri(SqliteMode::ReadWrite)?;
            let connections = Arc::new(DrainGate::default());
            let owners = Arc::new(DrainGate::default());
            let pool_wake = Arc::new(PoolWake::default());
            let owner = owners
                .enter()
                .ok_or_else(|| Error::Conflict("database ownership admission has closed".into()))?;
            let pool = Pool::builder()
                .thread_pool(pool_worker_threads())
                .max_size(MAX_CONNECTIONS_PER_DATABASE)
                .min_idle(Some(0))
                .connection_timeout(self.pool_connection_timeout)
                .connection_customizer(Box::new(ConnectionOptions))
                .event_handler(Box::new(PoolEvents {
                    wake: Arc::clone(&pool_wake),
                    path: target.path().to_path_buf(),
                }))
                .error_handler(Box::new(PoolEvents {
                    wake: Arc::clone(&pool_wake),
                    path: target.path().to_path_buf(),
                }))
                .build(BoundConnectionManager {
                    database: bound.clone(),
                    uri,
                    connections: Arc::clone(&connections),
                    barrier: Some(PoolBarrier {
                        state: Arc::downgrade(&self.state),
                        key: key.clone(),
                        retire_wait: self.retire_wait,
                    }),
                    _owner: Arc::new(owner),
                })?;
            #[cfg(all(test, unix))]
            run_test_hook(TestHook::PostBuild, target.path());
            initial_probe = self.probe_current(target)?;

            // The unopened pool is protected by the construction reservation. Its first
            // SQLite open receives a separate admission in the manager.
            drop(admission);
            let mut capacity = match capacity {
                Some(capacity) => capacity,
                None => self.reserve_retirement_capacity(deadline, cancellation)?,
            };
            let mut state = loop {
                let mut state = self.state.lock().map_err(repository_state_poisoned)?;
                state.prune_retirements();
                if cancellation.is_some_and(CancellationToken::is_cancelled) {
                    return Err(Error::Cancellation);
                }
                if state.entries.len() < MAX_OPEN_DATABASES {
                    break state;
                }
                let eviction = self.eviction_candidate(&state, &key);
                let Some(eviction) = eviction else {
                    break state;
                };
                if !capacity.reserved {
                    drop(state);
                    capacity = self.reserve_retirement_capacity(deadline, cancellation)?;
                    continue;
                }
                let Some(evicted) = state.entries.get(&eviction).cloned() else {
                    continue;
                };
                if state.retirement_reserved(&eviction, &evicted.connections) {
                    drop(state);
                    #[cfg(test)]
                    run_test_hook(TestHook::RetirementReservedWait, &eviction.path);
                    self.wait_retirement_change(deadline, cancellation)?;
                    continue;
                }
                let disposal = state.publish_retirement(&eviction, &evicted)?;
                capacity.publish(&mut state);
                let removed = state.entries.remove(&eviction);
                drop(state);
                #[cfg(test)]
                run_test_hook(TestHook::RetirementPublished, &eviction.path);
                drop(evicted);
                drop(removed);
                drop(disposal);
            };
            #[cfg(all(test, unix))]
            run_test_hook(TestHook::PreInsert, target.path());
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                drop(state);
                drop(build_guard);
                return Err(Error::Cancellation);
            }
            if state.tombstones.contains(target.path()) {
                drop(state);
                drop(build_guard);
                return Err(Error::Conflict("database is being deleted".into()));
            }
            state.clock = state.clock.saturating_add(1);
            let entry = Arc::new(DatabaseEntry {
                pool: ParkingRwLock::new(Some(pool)),
                bound,
                connections,
                owners,
                pool_wake,
                write_lock: Arc::new(ParkingMutex::new(())),
                index_lock: Arc::new(ParkingMutex::new(())),
                upgrade: ParkingMutex::new(None),
                upgrade_generation: std::sync::atomic::AtomicU64::new(0),
                retain_upgrade_failure: std::sync::atomic::AtomicBool::new(false),
                #[cfg(test)]
                schema_probe_count: std::sync::atomic::AtomicUsize::new(0),
                #[cfg(test)]
                pool_request_count: std::sync::atomic::AtomicUsize::new(0),
                #[cfg(test)]
                pool_loop_observer: ParkingMutex::new(None),
                state: Mutex::new(EntryState {
                    last_used: state.clock,
                    ..EntryState::default()
                }),
                leases: Arc::new(DrainGate::default()),
            });
            state.entries.insert(key.clone(), entry.clone());
            state.building.remove(&key);
            self.build_changed.notify_all();
            build_guard.finish();
            drop(build_guard);
            drop(state);
            return Ok((key, entry, initial_probe));
        }
    }

    fn mark_schema_validated_entry(
        &self,
        entry: &Arc<DatabaseEntry>,
        identity: DatabaseSchemaIdentity,
    ) -> Result<(), Error> {
        entry
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .schema_identity = Some(identity);
        Ok(())
    }

    fn recover_vanished_holder_conflict(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
        attempted_retirement: &mut bool,
        error: Error,
    ) -> Result<bool, Error> {
        if *attempted_retirement
            || !matches!(&error, Error::Conflict(message)
                if message == DATABASE_OPEN_THROUGH_ANOTHER_NAME
                    || message == DATABASE_OPEN_THROUGH_ANOTHER_DIRECTORY)
        {
            return Err(error);
        }
        *attempted_retirement = true;
        self.retire_vanished_idle_holders(target, cancellation)?
            .ok_or(error)
    }

    /// Select only unowned idle holders, then preserve their WAL before the existing drain.
    /// The incoming predecessor admission and construction capacity must already be released.
    fn retire_vanished_idle_holders(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<Option<bool>, Error> {
        #[cfg(test)]
        self.vanished_retirement_attempts
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        let incoming = entry_key(target)?;
        let selected = {
            let state = self.state.lock().map_err(repository_state_poisoned)?;
            let mut stale = Vec::new();
            for (key, entry) in &state.entries {
                if *key == incoming
                    || key.identity != incoming.identity
                    || state.tombstones.contains(&key.path)
                    || Arc::strong_count(entry) != 1
                    || !entry.is_idle()
                {
                    continue;
                }
                if !entry.bound.retained_name_is_current()?
                    && Arc::strong_count(entry) == 1
                    && entry.is_idle()
                {
                    stale.push((key, entry));
                }
            }
            stale
                .into_iter()
                .map(|(key, entry)| {
                    entry.leases.close();
                    (key.clone(), Arc::clone(entry))
                })
                .collect::<Vec<_>>()
        };
        let mut retired = false;
        let mut wrote_main = false;
        let result = (|| {
            for (key, entry) in &selected {
                if cancellation.is_some_and(CancellationToken::is_cancelled) {
                    return Err(Error::Cancellation);
                }
                let preserved = {
                    let pool = entry.pool.read();
                    if let Some(pool) = pool.as_ref().filter(|pool| pool.state().connections != 0) {
                        // try_get never schedules a new connection. An idle connection's
                        // descriptors retain the vanished inode and its WAL.
                        let mut connection = pool.try_get().ok_or_else(|| {
                            Error::Conflict(
                                "database idle checkpoint connection is unavailable".into(),
                            )
                        })?;
                        #[derive(QueryableByName)]
                        struct Checkpoint {
                            #[diesel(sql_type = diesel::sql_types::Integer)]
                            busy: i32,
                        }
                        let mut checkpoint = || -> Result<Checkpoint, Error> {
                            Ok(sql_query("PRAGMA wal_checkpoint(TRUNCATE)")
                                .get_result::<Checkpoint>(&mut **connection)?)
                        };
                        let outcome = match cancellation {
                            Some(token) => super::sqlite_cancellation::with_sqlite_cancellation(
                                token, checkpoint,
                            )?,
                            None => checkpoint()?,
                        };
                        if outcome.busy != 0 {
                            return Err(Error::Conflict("database idle checkpoint is busy".into()));
                        }
                        true
                    } else {
                        #[cfg(test)]
                        run_test_hook(TestHook::VanishedHolderSelected, &key.path);
                        match entry.bound.move_vanished_wal(target)? {
                            VanishedWal::Empty => false,
                            VanishedWal::Moved => true,
                            VanishedWal::Unproven => return Ok(None),
                        }
                    }
                };
                self.retire_replaced(key, entry, cancellation)?;
                retired = true;
                wrote_main |= preserved;
            }
            Ok(retired.then_some(wrote_main))
        })();
        // Also restore any selected but unprocessed lease gates on an error. A published
        // retirement keeps its closed connection gate and cannot be reopened here.
        for (_, entry) in &selected {
            entry.cancel_retirement();
        }
        drop(selected);
        #[cfg(test)]
        if matches!(result, Ok(Some(_))) {
            run_test_hook(TestHook::VanishedHoldersRetired, target.path());
        }
        result
    }

    fn retire_replaced(
        &self,
        key: &EntryKey,
        entry: &Arc<DatabaseEntry>,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        let deadline = Instant::now() + self.retire_wait;
        entry.retire_and_wait_cancellable(
            deadline.saturating_duration_since(Instant::now()),
            cancellation,
        )?;
        let result = self.close_retired_entry_until(key, entry, deadline, cancellation);
        if result.is_err() {
            entry.cancel_retirement();
        }
        result
    }

    #[cfg(test)]
    fn close_retired_entry(
        &self,
        key: &EntryKey,
        entry: &Arc<DatabaseEntry>,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        self.close_retired_entry_until(key, entry, Instant::now() + self.retire_wait, cancellation)
    }

    fn close_retired_entry_until(
        &self,
        key: &EntryKey,
        entry: &Arc<DatabaseEntry>,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        let mut capacity = self.reserve_retirement_capacity(deadline, cancellation)?;
        let retirement = loop {
            let mut state = self.state.lock().map_err(repository_state_poisoned)?;
            state.prune_retirements();
            if let Some(retired) = state
                .retired
                .iter()
                .find(|retired| Arc::ptr_eq(&retired.connections, &entry.connections))
                .cloned()
            {
                break retired;
            }
            if state.retirement_reserved(key, &entry.connections) {
                drop(state);
                self.wait_retirement_change(deadline, cancellation)?;
                continue;
            }
            let disposal = state.publish_retirement(key, entry)?;
            capacity.publish(&mut state);
            let removed = if state
                .entries
                .get(key)
                .is_some_and(|current| Arc::ptr_eq(current, entry))
            {
                state.entries.remove(key)
            } else {
                None
            };
            let retirement =
                state.retired.last().cloned().ok_or_else(|| {
                    Error::Conflict("database retirement was not published".into())
                })?;
            drop(state);
            #[cfg(test)]
            run_test_hook(TestHook::RetirementPublished, &key.path);
            drop(entry.pool.write().take());
            drop(removed);
            drop(disposal);
            break retirement;
        };
        drop(capacity);
        retirement.wait(deadline, cancellation)
    }

    fn reserve_retirement_capacity(
        &self,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<RetirementCapacity, Error> {
        loop {
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                return Err(Error::Cancellation);
            }
            let mut state = self.state.lock().map_err(repository_state_poisoned)?;
            state.prune_retirements();
            if state.retired.len() + state.retirement_reservations < MAX_OPEN_DATABASES {
                state.retirement_reservations += 1;
                return Ok(RetirementCapacity {
                    state: Arc::clone(&self.state),
                    reserved: true,
                });
            }
            drop(state);
            #[cfg(test)]
            run_test_hook(TestHook::RetirementCapacityWait, std::path::Path::new("."));
            self.wait_retirement_change(deadline, cancellation)?;
        }
    }

    fn wait_retirement_change(
        &self,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        if cancellation.is_some_and(CancellationToken::is_cancelled) {
            return Err(Error::Cancellation);
        }
        let now = Instant::now();
        if now >= deadline {
            return Err(Error::Conflict(
                "database retirement capacity timed out".into(),
            ));
        }
        let state = self.state.lock().map_err(repository_state_poisoned)?;
        drop(
            self.build_changed
                .wait_timeout(
                    state,
                    deadline
                        .saturating_duration_since(now)
                        .min(RETIRE_CANCELLATION_POLL),
                )
                .map_err(repository_state_poisoned)?,
        );
        Ok(())
    }

    fn eviction_candidate(
        &self,
        state: &RepositoryState,
        protected: &EntryKey,
    ) -> Option<EntryKey> {
        state
            .entries
            .iter()
            .filter(|(key, entry)| {
                *key != protected && Arc::strong_count(entry) == 1 && entry.is_idle()
            })
            .filter_map(|(path, entry)| {
                entry
                    .state
                    .lock()
                    .ok()
                    .map(|entry_state| (path.clone(), entry_state.last_used))
            })
            .min_by_key(|(_, last_used)| *last_used)
            .map(|(path, _)| path)
    }

    fn probe_current(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<RegularFileMetadata, Error> {
        let result = target.probe_current();
        #[cfg(test)]
        run_test_hook(TestHook::AfterProbeCurrent, target.path());
        result
    }

    fn entry_probe(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        key: &EntryKey,
        cancellation: Option<&CancellationToken>,
    ) -> Result<RegularFileMetadata, Error> {
        match self.probe_current(target) {
            Ok(probe) => Ok(probe),
            Err(error @ Error::Conflict(_)) => match self.probe_current(target) {
                Ok(probe) => Ok(probe),
                Err(Error::Conflict(_)) => {
                    let stale_entry = self
                        .state
                        .lock()
                        .map_err(repository_state_poisoned)?
                        .entries
                        .get(key)
                        .cloned();
                    if let Some(entry) = stale_entry {
                        let active = entry.leases.snapshot().outstanding;
                        if active == 0 {
                            self.retire_replaced(key, &entry, cancellation)?;
                        }
                    }
                    Err(error)
                }
                Err(error) => Err(error),
            },
            Err(error) => Err(error),
        }
    }

    fn acquire_probed(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        cancellation: Option<&CancellationToken>,
    ) -> Result<AcquiredConnection, Error> {
        self.acquire_probed_until(target, Instant::now() + self.retire_wait, cancellation)
    }

    fn acquire_probed_until(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<AcquiredConnection, Error> {
        let (key, entry, _) = self.entry_until(target, deadline, cancellation)?;
        let lease = entry.acquire()?;
        #[cfg(all(test, unix))]
        run_test_hook(TestHook::PreGet, target.path());
        if let Err(error) = self.probe_current(target) {
            drop(lease);
            return Err(self.retire_after_probe_conflict(&key, &entry, error, cancellation)?);
        }
        let refusal_count = entry.bound.refusal_count();
        #[cfg(test)]
        run_test_hook(TestHook::BeforePoolGet, target.path());
        let connection =
            match entry.get_connection_cancellable(&self.state, &key, deadline, cancellation) {
                Ok(connection) => connection,
                Err(error) => {
                    if matches!(error, Error::Cancellation | Error::Conflict(_))
                        && target.probe_current().is_ok()
                    {
                        return Err(error);
                    }
                    #[cfg(test)]
                    run_test_hook(TestHook::PoolGetFailed, target.path());
                    let error =
                        self.classify_bound_open_error(target, &entry.bound, refusal_count, error);
                    drop(lease);
                    return Err(self.retire_after_probe_conflict(
                        &key,
                        &entry,
                        error,
                        cancellation,
                    )?);
                }
            };
        #[cfg(test)]
        run_test_hook(TestHook::PostGet, target.path());
        let post_get_probe = match self.probe_current(target) {
            Ok(probe) => probe,
            Err(error) => {
                drop(connection);
                drop(lease);
                return Err(self.retire_after_probe_conflict(&key, &entry, error, cancellation)?);
            }
        };
        Ok((entry, lease, connection, post_get_probe))
    }

    fn acquire_bound(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
    ) -> Result<BoundDatabase, Error> {
        #[cfg(test)]
        run_test_hook(TestHook::BeforeAcquireBound, target.path());
        let result = BoundDatabase::acquire(target);
        #[cfg(unix)]
        return result.map_err(|error| self.classify_bound_failure(target, false, error));
        #[cfg(windows)]
        result
    }

    fn classify_bound_open_error(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        bound: &BoundDatabase,
        refusal_count_before: u64,
        error: Error,
    ) -> Error {
        self.classify_bound_failure(target, bound.refusal_count() > refusal_count_before, error)
    }

    fn classify_bound_failure(
        &self,
        target: &crate::infra::path_authority::DatabaseFileTarget,
        refused_identity: bool,
        error: Error,
    ) -> Error {
        #[cfg(test)]
        if refused_identity {
            run_test_hook(TestHook::BoundRefusal, target.path());
        }
        classify_bound_open_error_result(
            refused_identity,
            || {
                let probe = target.probe_current().map(|_| ());
                #[cfg(test)]
                if matches!(&probe, Err(Error::Conflict(_))) {
                    run_test_hook(TestHook::BoundRefusal, target.path());
                }
                probe
            },
            error,
        )
    }

    fn retire_after_probe_conflict(
        &self,
        key: &EntryKey,
        entry: &Arc<DatabaseEntry>,
        error: Error,
        cancellation: Option<&CancellationToken>,
    ) -> Result<Error, Error> {
        if !matches!(&error, Error::Conflict(_)) {
            return Err(error);
        }
        let active = entry.leases.snapshot().outstanding;
        if active == 0 {
            self.retire_replaced(key, entry, cancellation)?;
        }
        Ok(error)
    }

    fn wait_while_building_key(
        &self,
        key: &EntryKey,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        let state = self.state.lock().map_err(repository_state_poisoned)?;
        drop(self.wait_while_building_until(state, key, deadline, cancellation)?);
        Ok(())
    }

    fn wait_while_building_until<'a>(
        &self,
        mut state: std::sync::MutexGuard<'a, RepositoryState>,
        key: &EntryKey,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<std::sync::MutexGuard<'a, RepositoryState>, Error> {
        while state.building.contains(key) {
            if cancellation.is_some_and(CancellationToken::is_cancelled) {
                return Err(Error::Cancellation);
            }
            let now = Instant::now();
            if now >= deadline {
                return Err(Error::Conflict("database construction timed out".into()));
            }
            let duration = if cancellation.is_some() {
                deadline
                    .saturating_duration_since(now)
                    .min(RETIRE_CANCELLATION_POLL)
            } else {
                deadline.saturating_duration_since(now)
            };
            let (guard, result) = self
                .build_changed
                .wait_timeout(state, duration)
                .map_err(repository_state_poisoned)?;
            state = guard;
            if result.timed_out() && state.building.contains(key) && Instant::now() >= deadline {
                return Err(Error::Conflict("database construction timed out".into()));
            }
        }
        Ok(state)
    }
}

fn entry_key(target: &crate::infra::path_authority::DatabaseFileTarget) -> Result<EntryKey, Error> {
    Ok(EntryKey {
        identity: target.identity(),
        parent_identity: crate::infra::path_authority::opened_file_identity(target.parent())?,
        path: target.path().to_owned(),
    })
}

fn classify_bound_open_error_result(
    refused_identity: bool,
    probe_current: impl FnOnce() -> Result<(), Error>,
    original: Error,
) -> Error {
    if refused_identity {
        return Error::Conflict("database changed after capability resolution".into());
    }
    match probe_current() {
        Err(Error::Conflict(_)) => {
            Error::Conflict("database changed after capability resolution".into())
        }
        Err(error) => error,
        Ok(()) => original,
    }
}

#[derive(QueryableByName)]
struct RevisionRow {
    #[diesel(sql_type = Nullable<Text>)]
    value: Option<String>,
}

#[derive(QueryableByName)]
struct CountRow {
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    count: i64,
}

pub(crate) fn read_data_revision(conn: &mut SqliteConnection) -> Result<u64, Error> {
    let info_exists = sql_query(
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = 'Info'",
    )
    .get_result::<CountRow>(conn)?
    .count
        != 0;
    if !info_exists {
        return Ok(0);
    }

    let Some(row) = sql_query("SELECT Value AS value FROM Info WHERE Name = 'DataRevision'")
        .get_result::<RevisionRow>(conn)
        .optional()?
    else {
        return Ok(0);
    };
    let Some(value) = row.value else {
        return Err(Error::InvalidInput(
            "DataRevision is not a non-negative i64".into(),
        ));
    };
    let value = value
        .parse::<i64>()
        .map_err(|_| Error::InvalidInput("DataRevision is not a non-negative i64".into()))?;
    if value < 0 {
        return Err(Error::InvalidInput(
            "DataRevision is not a non-negative i64".into(),
        ));
    }
    u64::try_from(value)
        .map_err(|_| Error::InvalidInput("DataRevision is not a non-negative i64".into()))
}

struct BuildGuard<'a> {
    repository: &'a DatabaseRepository,
    key: EntryKey,
    finished: bool,
}

impl BuildGuard<'_> {
    fn finish(&mut self) {
        self.finished = true;
    }
}

impl Drop for BuildGuard<'_> {
    fn drop(&mut self) {
        if self.finished {
            return;
        }
        if let Ok(mut state) = self.repository.state.lock() {
            state.building.remove(&self.key);
            self.repository.build_changed.notify_all();
        }
    }
}

struct TombstoneGuard<'a> {
    repository: &'a DatabaseRepository,
    path: PathBuf,
    entry: Option<Arc<DatabaseEntry>>,
    disarmed: bool,
    admission: Option<Arc<Admission>>,
}

impl<'a> TombstoneGuard<'a> {
    fn new(
        repository: &'a DatabaseRepository,
        path: PathBuf,
        entry: Option<Arc<DatabaseEntry>>,
    ) -> Self {
        Self {
            repository,
            path,
            entry,
            disarmed: false,
            admission: None,
        }
    }

    fn disarm(&mut self) {
        self.disarmed = true;
    }
}

impl Drop for TombstoneGuard<'_> {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        if let Some(entry) = &self.entry {
            entry.cancel_retirement();
        }
        if let Ok(mut state) = self.repository.state.lock() {
            state.tombstones.remove(&self.path);
        }
    }
}

#[cfg(test)]
mod test_hooks;
#[cfg(all(test, unix))]
use test_hooks::TestHooks;
#[cfg(test)]
pub(crate) use test_hooks::{configure_test_hooks, run_test_hook, TestHook};
#[cfg(test)]
use test_hooks::{normalize_test_hook_path, TEST_HOOKS};

#[cfg(test)]
type PoolLoopCallback = Arc<dyn Fn(u64) + Send + Sync>;

fn record_pool_failure(
    recorded: &mut Option<diesel::r2d2::PoolError>,
    error: diesel::r2d2::PoolError,
) {
    // r2d2 exposes its optional retained diagnostic only through Display.
    if recorded.is_none()
        || error
            .to_string()
            .strip_prefix("timed out waiting for connection: ")
            .is_some_and(|diagnostic| !diagnostic.is_empty())
    {
        *recorded = Some(error);
    }
}

impl DatabaseEntry {
    #[cfg(test)]
    fn get_connection(&self) -> Result<PooledConnection<BoundConnectionManager>, Error> {
        let pool = self.pool.read();
        let pool = pool
            .as_ref()
            .ok_or_else(|| Error::Conflict("database pool has been retired".into()))?;
        pool.get().map_err(Error::from)
    }

    fn get_connection_cancellable(
        &self,
        state: &Arc<Mutex<RepositoryState>>,
        key: &EntryKey,
        deadline: Instant,
        cancellation: Option<&CancellationToken>,
    ) -> Result<PooledConnection<BoundConnectionManager>, Error> {
        let pool = self
            .pool
            .read()
            .as_ref()
            .cloned()
            .ok_or_else(|| Error::Conflict("database pool has been retired".into()))?;
        let pool_deadline = Instant::now() + pool.connection_timeout();
        let mut requested_establishments = None;
        let mut pool_failure = None;
        loop {
            // Each caller observes its own barrier, token and absolute deadline.
            drop(predecessor_admission(
                state,
                key,
                Some(&self.connections),
                deadline,
                cancellation,
            )?);
            let (generation, establishments) = {
                let generation = self.pool_wake.generation.lock();
                (
                    *generation,
                    self.pool_wake
                        .establishments
                        .load(std::sync::atomic::Ordering::Relaxed),
                )
            };
            // Sample before availability. AcquireEvent clears stale failure before r2d2
            // inserts its connection, so it is not itself an availability notification.
            let failure = self.pool_wake.failure.lock().latest.clone();
            let remaining = pool_deadline.saturating_duration_since(Instant::now());
            #[cfg(test)]
            if Instant::now() >= deadline && remaining > RETIRE_CANCELLATION_POLL {
                run_test_hook(TestHook::PoolBeyondRetireDeadline, &key.path);
            }
            // Re-arm once per observed establishment we did not obtain. Other wakes and
            // polls only probe availability, preserving pending work and its diagnostic.
            let mut available = if requested_establishments.is_some() {
                pool.try_get()
            } else {
                None
            };
            if available.is_none() && requested_establishments != Some(establishments) {
                // try_get alone never schedules r2d2 replenishment for an empty pool.
                #[cfg(test)]
                let first_request = requested_establishments.is_none();
                requested_establishments = Some(
                    self.pool_wake
                        .establishments
                        .load(std::sync::atomic::Ordering::Relaxed),
                );
                #[cfg(test)]
                self.pool_request_count
                    .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                available = match pool.get_timeout(Duration::ZERO) {
                    Ok(connection) => Some(connection),
                    Err(error) => {
                        record_pool_failure(&mut pool_failure, error);
                        None
                    }
                };
                #[cfg(test)]
                if first_request {
                    run_test_hook(TestHook::PoolAfterFirstRequest, &key.path);
                }
            }
            if let Some(connection) = available {
                let _admission = predecessor_admission(
                    state,
                    key,
                    Some(&self.connections),
                    deadline,
                    cancellation,
                )?;
                return Ok(connection);
            }
            if failure.as_ref().is_some_and(|failure| failure.native_open) || remaining.is_zero() {
                let _admission = predecessor_admission(
                    state,
                    key,
                    Some(&self.connections),
                    deadline,
                    cancellation,
                )?;
                // A success or newer failure since the availability observation requires
                // another observation. There is no atomic publication seam across r2d2.
                #[cfg(test)]
                run_test_hook(TestHook::PoolBeforeFailureArbitration, &key.path);
                let current = self.pool_wake.failure.lock();
                match (failure, current.latest.as_ref()) {
                    (Some(failure), Some(latest)) if Arc::ptr_eq(&latest.error, &failure.error) => {
                        return Err(Error::Shared(failure.error));
                    }
                    (None, None) => {}
                    _ => continue,
                }
                drop(current);
                return Err(pool_failure.take().map(Error::from).unwrap_or_else(|| {
                    Error::Conflict("database connection acquisition timed out".into())
                }));
            }
            #[cfg(test)]
            {
                let observer = self.pool_loop_observer.lock().clone();
                if let Some(observer) = observer {
                    observer(generation);
                }
            }
            self.pool_wake
                .wait_since(generation, remaining.min(RETIRE_CANCELLATION_POLL));
        }
    }

    fn acquire(self: &Arc<Self>) -> Result<EntryLease, Error> {
        self.leases
            .enter()
            .map(|_ticket| EntryLease {
                _entry: self.clone(),
                _ticket,
            })
            .ok_or_else(|| Error::Conflict("database is being replaced or deleted".into()))
    }

    #[cfg(test)]
    fn retire_and_wait(&self, timeout: Duration) -> Result<(), Error> {
        self.retire_and_wait_cancellable(timeout, None)
    }

    fn retire_and_wait_cancellable(
        &self,
        timeout: Duration,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        self.leases.close();
        if let Some(record) = self.upgrade.lock().as_ref() {
            record.job.cancellation.cancel();
        }
        let result =
            self.leases
                .wait_drained(timeout, cancellation, "database retirement timed out");
        if result.is_err() {
            self.cancel_retirement();
        }
        result
    }

    fn cancel_retirement(&self) {
        if !self.connections.snapshot().closed {
            self.leases.reopen();
        }
    }

    fn is_idle(&self) -> bool {
        let snapshot = self.leases.snapshot();
        snapshot.outstanding == 0
            && !snapshot.closed
            && !self
                .retain_upgrade_failure
                .load(std::sync::atomic::Ordering::Acquire)
    }
}

#[cfg(test)]
mod upgrade_tests;

#[cfg(test)]
mod drain_gate_tests;

#[cfg(test)]
pub(crate) fn test_target(path: &Path) -> crate::infra::path_authority::DatabaseFileTarget {
    crate::infra::path_authority::DatabaseFileTarget::for_test_path(path)
        .expect("test database path must produce a target")
}

#[cfg(test)]
mod retirement_tests;

#[cfg(all(test, unix))]
mod vanished_holder_tests;

#[cfg(all(test, unix))]
mod tests;

#[cfg(test)]
mod bound_sqlite_witnesses;
