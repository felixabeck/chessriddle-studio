use super::*;
use diesel::{connection::SimpleConnection, RunQueryDsl};
use std::sync::mpsc;

const SIGNAL_TIMEOUT: Duration = Duration::from_secs(10);
const SHORT_WAIT: Duration = Duration::from_millis(300);
// Retirement completion stays bounded independently of the ordinary pool timeout.
const COMPLETION_BOUND: Duration = Duration::from_millis(1500);
const MULTI_PREDECESSOR_BUDGET: Duration = Duration::from_millis(700);
const FIRST_PREDECESSOR_RELEASE_DELAY: Duration = Duration::from_millis(500);
// Above the single retirement budget, below release delay + a refreshed retirement budget.
const MULTI_PREDECESSOR_COMPLETION_BOUND: Duration = Duration::from_millis(1050);

#[test]
fn ordinary_empty_refusal_preserves_explicit_initialization() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("empty.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    for _ in 0..3 {
        assert!(matches!(
            repository.connection(&target, None),
            Err(Error::InvalidInput(message))
                if message == "Database has not been initialized yet"
        ));
        assert!(std::fs::read(&path).unwrap().is_empty());
        assert_eq!(target.probe_current().unwrap().identity, target.identity());
        assert!(repository.state.lock().unwrap().entries.is_empty());
    }
    let mut initialized = repository.initialization_connection(&target, None).unwrap();
    assert!(migrations::prepare_database(&mut initialized, "Explicit import", "kept").unwrap());
    drop(initialized);
    let mut ordinary = repository.connection(&target, None).unwrap();
    let title = sql_query("SELECT Value AS value FROM Info WHERE Name='Title'")
        .get_result::<RevisionRow>(&mut *ordinary)
        .unwrap();
    assert_eq!(title.value.as_deref(), Some("Explicit import"));
}

#[test]
fn ordinary_empty_cancellation_and_deletion_precede_uninitialized() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("empty.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    assert!(matches!(
        repository.connection(&target, Some(&cancellation)),
        Err(Error::Cancellation)
    ));
    let deletion = repository.reserve_for_deletion(&target, None).unwrap();
    assert!(matches!(
        repository.connection(&target, None),
        Err(Error::Conflict(message)) if message == "database is being deleted"
    ));
    assert!(matches!(
        repository.connection(&target, Some(&cancellation)),
        Err(Error::Cancellation)
    ));
    repository.release_deletion(deletion).unwrap();
    assert!(std::fs::read(&path).unwrap().is_empty());
    assert!(repository.state.lock().unwrap().entries.is_empty());
}

#[test]
fn ordinary_empty_retained_identity_refuses_replacement() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("empty.db3");
    let held = directory.path().join("held.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    std::fs::rename(&path, &held).unwrap();
    std::fs::File::create(&path).unwrap();
    assert!(matches!(
        repository.connection(&target, None),
        Err(Error::Conflict(message))
            if message == "database changed after capability resolution"
    ));
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    assert!(matches!(
        repository.connection(&target, Some(&cancellation)),
        Err(Error::Cancellation)
    ));
    assert!(std::fs::read(&path).unwrap().is_empty());
    assert!(std::fs::read(&held).unwrap().is_empty());
    assert!(repository.state.lock().unwrap().entries.is_empty());
}

#[test]
fn ordinary_empty_mid_probe_cancellation_precedes_uninitialized() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("empty.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let cancellation = CancellationToken::new();
    let callback_token = cancellation.clone();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| callback_token.cancel()));
    });
    assert!(matches!(
        repository.connection(&target, Some(&cancellation)),
        Err(Error::Cancellation)
    ));
    assert!(std::fs::read(&path).unwrap().is_empty());
    assert!(repository.state.lock().unwrap().entries.is_empty());
}

#[test]
fn ordinary_empty_mid_probe_tombstone_precedes_uninitialized() {
    let directory = tempfile::tempdir().unwrap();
    let child = directory.path().join("child");
    std::fs::create_dir(&child).unwrap();
    let path = child.join("..").join("empty.db3");
    let target = test_target(&path);
    assert_ne!(path, target.path());
    let repository = Arc::new(DatabaseRepository::default());
    let callback_repository = Arc::clone(&repository);
    let callback_path = target.path().to_path_buf();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| {
            callback_repository
                .state
                .lock()
                .unwrap()
                .tombstones
                .insert(callback_path.clone());
        }));
    });
    assert!(matches!(
        repository.connection(&target, None),
        Err(Error::Conflict(message)) if message == "database is being deleted"
    ));
    assert!(std::fs::read(&path).unwrap().is_empty());
    assert!(repository.state.lock().unwrap().entries.is_empty());
}

#[test]
fn pool_wake_preserves_a_notification_published_before_wait() {
    let wake = PoolWake::default();
    let observed = *wake.generation.lock();
    wake.notify();
    assert_ne!(*wake.generation.lock(), observed);
    let (ready, readiness) = signal();
    let (done, completion) = signal();
    std::thread::scope(|scope| {
        let waiter = scope.spawn(|| {
            ready.send(()).unwrap();
            wake.wait_since(observed, SIGNAL_TIMEOUT);
            done.send(()).unwrap();
        });
        reached(&readiness);
        let deadline = Instant::now() + SIGNAL_TIMEOUT;
        let outcome = loop {
            if Instant::now() >= deadline {
                break Err("notification completion was not observed");
            }
            if completion.try_recv().is_ok() {
                break Ok(());
            }
            // A true result observes and releases a genuinely parked consumer. The first
            // production notification was already published, so it must not need this one.
            if wake.changed.notify_one() {
                break Err("consumer parked for a second notification");
            }
            std::thread::yield_now();
        };
        // Release and join before asserting, including when the guard fault parks the waiter.
        wake.notify();
        waiter.join().unwrap();
        assert!(
            outcome.is_ok(),
            "POOL_WAKE_LOST_PUBLISHED_NOTIFICATION: {outcome:?}"
        );
    });
}

#[test]
fn stale_retirement_cleanup_preserves_the_current_database_generation() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("same-database.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let (key, old, _) = repository.entry(&target, None).unwrap();
    old.get_connection()
        .unwrap()
        .batch_execute("CREATE TABLE Retained (value INTEGER); INSERT INTO Retained VALUES (42);")
        .unwrap();
    repository.retire_replaced(&key, &old, None).unwrap();
    assert!(old.pool.read().is_none());
    let (current_key, current, _) = repository.entry(&target, None).unwrap();
    assert_eq!(current_key, key);
    assert!(!Arc::ptr_eq(&current, &old));

    repository.close_retired_entry(&key, &old, None).unwrap();
    assert!(
        repository
            .state
            .lock()
            .unwrap()
            .entries
            .get(&key)
            .is_some_and(|entry| Arc::ptr_eq(entry, &current)),
        "STALE_RETIREMENT_REMOVED_CURRENT_GENERATION"
    );
    let (reused_key, reused, _) = repository.entry(&target, None).unwrap();
    assert_eq!(reused_key, key);
    assert!(Arc::ptr_eq(&reused, &current));
    current
        .get_connection()
        .unwrap()
        .batch_execute("UPDATE Retained SET value = value + 1 WHERE value = 42;")
        .unwrap();
    assert_eq!(
        diesel::select(diesel::dsl::sql::<diesel::sql_types::BigInt>(
            "(SELECT value FROM Retained)"
        ))
        .get_result::<i64>(&mut **reused.get_connection().unwrap())
        .unwrap(),
        43
    );
}

#[test]
fn retirement_capacity_rechecks_cancellation_before_reserving() {
    let root = tempfile::tempdir().unwrap();
    let target = test_target(&root.path().join("capacity-cancellation.db3"));
    let repository = DatabaseRepository::default();
    let (key, entry, _) = repository.entry(&target, None).unwrap();
    let cancellation = CancellationToken::new();
    cancellation.cancel();

    let result = repository
        .reserve_retirement_capacity(Instant::now() + SIGNAL_TIMEOUT, Some(&cancellation));
    assert!(
        matches!(result, Err(Error::Cancellation)),
        "CANCELLED_RETIREMENT_CAPACITY_WAS_RESERVED"
    );
    {
        let state = repository.state.lock().unwrap();
        assert_eq!(state.retirement_reservations, 0);
        assert!(state.retired.is_empty());
        assert!(state.admissions.is_empty());
        assert!(state.building.is_empty());
        assert!(state.tombstones.is_empty());
        assert_eq!(state.entries.len(), 1);
        assert!(Arc::ptr_eq(state.entries.get(&key).unwrap(), &entry));
    }
    assert!(!entry.connections.snapshot().closed);
    assert!(!entry.owners.snapshot().closed);
    assert!(entry.pool.read().is_some());

    let uncancelled = CancellationToken::new();
    let reservation = repository
        .reserve_retirement_capacity(Instant::now() + SIGNAL_TIMEOUT, Some(&uncancelled))
        .unwrap();
    assert_eq!(repository.state.lock().unwrap().retirement_reservations, 1);
    drop(reservation);
    let state = repository.state.lock().unwrap();
    assert_eq!(state.retirement_reservations, 0);
    assert!(state.retired.is_empty());
    assert_eq!(state.entries.len(), 1);
    assert!(Arc::ptr_eq(state.entries.get(&key).unwrap(), &entry));
}

#[test]
fn a_test_thread_retires_the_idle_entries_of_the_repositories_it_built() {
    let root = tempfile::tempdir().unwrap();
    let idle_path = root.path().join("thread-exit-idle.db3");
    let busy_path = root.path().join("thread-exit-busy.db3");
    let (thread_idle, thread_busy) = (idle_path.clone(), busy_path.clone());
    let (repository, idle_workers, busy, busy_workers) = std::thread::spawn(move || {
        let repository = DatabaseRepository::default();
        let mut idle = repository
            .initialization_connection(&test_target(&thread_idle), None)
            .unwrap();
        assert!(migrations::prepare_database(&mut idle, "Idle", "kept").unwrap());
        // Returned to its pool: the pool keeps an open SQLite connection.
        drop(idle);
        let idle_workers = LAST_BUILT_POOL_WORKERS
            .with(|slot| slot.borrow_mut().take())
            .expect("repository pool builder did not use pool_worker_threads");
        let busy = repository
            .initialization_connection(&test_target(&thread_busy), None)
            .unwrap();
        let busy_workers = LAST_BUILT_POOL_WORKERS
            .with(|slot| slot.borrow_mut().take())
            .expect("repository pool builder did not use pool_worker_threads");
        (
            repository,
            Arc::downgrade(&idle_workers),
            busy,
            Arc::downgrade(&busy_workers),
        )
    })
    .join()
    .unwrap();
    // `join` returns after the thread's thread-local destructors ran, so the retirement
    // itself is decided here; no deadline would rescue a skipped one.
    let remaining: Vec<PathBuf> = repository
        .state
        .lock()
        .unwrap()
        .entries
        .keys()
        .map(|key| key.path.clone())
        .collect();
    assert!(
        remaining.len() == 1 && remaining[0].file_name() == busy_path.file_name(),
        "the building thread's exit retired the wrong entries; still open: {remaining:?}"
    );
    let deadline = Instant::now() + SIGNAL_TIMEOUT;
    while idle_workers.upgrade().is_some() {
        assert!(
            Instant::now() < deadline,
            "a retired idle pool outlived the thread that built its repository"
        );
        std::thread::yield_now();
    }
    assert!(
        busy_workers.upgrade().is_some(),
        "a pool with a connection out was retired when the building thread exited"
    );
    drop(busy);
    // The retired database opens again through the same repository.
    let mut reopened = repository
        .connection(&test_target(&idle_path), None)
        .unwrap();
    let title = sql_query("SELECT Value AS value FROM Info WHERE Name='Title'")
        .get_result::<RevisionRow>(&mut *reopened)
        .unwrap();
    assert_eq!(title.value.as_deref(), Some("Idle"));
}

/// A hold placed on the building thread's repository just before that thread exits; the
/// returned closure releases it.
type RetirementHold = fn(&DatabaseRepository, &Path) -> Box<dyn FnOnce() + Send + 'static>;

/// f-20261217-05: the thread exit is an idle entry's only retirement, so whatever holds the
/// retirement back is waited for, as the LRU eviction waits, never skipped for good.
fn assert_thread_exit_waits_for(hold: RetirementHold) {
    const HOLD_DURATION: Duration = Duration::from_millis(300);

    let root = tempfile::tempdir().unwrap();
    let idle_path = root.path().join("thread-exit-idle.db3");
    let directory = root.path().to_owned();
    let (repository, idle_workers, releaser) = std::thread::spawn(move || {
        let repository = DatabaseRepository::default();
        let mut idle = repository
            .initialization_connection(&test_target(&idle_path), None)
            .unwrap();
        assert!(migrations::prepare_database(&mut idle, "Idle", "kept").unwrap());
        drop(idle);
        let idle_workers = LAST_BUILT_POOL_WORKERS
            .with(|slot| slot.borrow_mut().take())
            .expect("repository pool builder did not use pool_worker_threads");
        let release = hold(&repository, &directory);
        let state = Arc::clone(&repository.state);
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(HOLD_DURATION);
            assert_eq!(
                state.lock().unwrap().entries.len(),
                1,
                "the thread exit retired the idle entry while its retirement was held back"
            );
            release();
        });
        (repository, Arc::downgrade(&idle_workers), releaser)
    })
    .join()
    .unwrap();
    releaser.join().unwrap();
    let remaining: Vec<PathBuf> = repository
        .state
        .lock()
        .unwrap()
        .entries
        .keys()
        .map(|key| key.path.clone())
        .collect();
    assert!(
        remaining.is_empty(),
        "a held-back retirement made the thread exit skip its idle entry: {remaining:?}"
    );
    let deadline = Instant::now() + SIGNAL_TIMEOUT;
    while idle_workers.upgrade().is_some() {
        assert!(
            Instant::now() < deadline,
            "a retired idle pool outlived the thread that built its repository"
        );
        std::thread::yield_now();
    }
}

/// An establishment of another database in the same directory holds an admission that
/// reserves the idle entry's retirement.
#[test]
fn a_test_thread_waits_for_a_sibling_admission_before_retiring_its_idle_entries() {
    assert_thread_exit_waits_for(|repository, directory| {
        let sibling_path = directory.join("thread-exit-sibling.db3");
        std::fs::write(&sibling_path, b"").unwrap();
        let sibling = entry_key(&test_target(&sibling_path)).unwrap();
        let admission = predecessor_admission(
            &repository.state,
            &sibling,
            None,
            Instant::now() + SIGNAL_TIMEOUT,
            None,
        )
        .unwrap();
        Box::new(move || drop(admission))
    });
}

#[test]
fn a_test_thread_waits_for_retirement_capacity_before_retiring_its_idle_entries() {
    assert_thread_exit_waits_for(|repository, _| {
        repository.state.lock().unwrap().retirement_reservations += MAX_OPEN_DATABASES;
        let state = Arc::clone(&repository.state);
        Box::new(move || {
            state.lock().unwrap().retirement_reservations -= MAX_OPEN_DATABASES;
        })
    });
}

#[test]
fn retired_pool_workers_discard_pending_scheduled_jobs() {
    const PENDING_JOB_DELAY: Duration = Duration::from_millis(200);
    const OBSERVATION_WAIT: Duration = Duration::from_millis(700);

    LAST_BUILT_POOL_WORKERS.with(|slot| slot.borrow_mut().take());
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("scheduler-retirement.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let (_, entry, _) = repository.entry(&target, None).unwrap();
    let scheduler = LAST_BUILT_POOL_WORKERS
        .with(|slot| slot.borrow_mut().take())
        .expect("repository pool builder did not use pool_worker_threads");
    assert!(
        Arc::strong_count(&scheduler) >= 2,
        "live repository pool did not retain its worker scheduler"
    );
    let retired_scheduler = Arc::downgrade(&scheduler);
    let workers_ready = mpsc::channel();
    let release = Arc::new(std::sync::Barrier::new(POOL_WORKER_THREADS + 1));
    for _ in 0..POOL_WORKER_THREADS {
        let ready = workers_ready.0.clone();
        let release = Arc::clone(&release);
        scheduler.execute(move || {
            ready.send(()).unwrap();
            release.wait();
        });
    }
    for _ in 0..POOL_WORKER_THREADS {
        reached(&workers_ready.1);
    }

    let (completed, completion) = mpsc::channel();
    let scheduled_completion = completed.clone();
    scheduler.execute_after(PENDING_JOB_DELAY, move || {
        scheduled_completion.send(()).unwrap();
    });
    drop(scheduler);
    drop(entry);
    repository.close_and_invalidate(&target).unwrap();
    let deadline = Instant::now() + SIGNAL_TIMEOUT;
    while retired_scheduler.upgrade().is_some() {
        assert!(
            Instant::now() < deadline,
            "retired repository pool retained its worker scheduler"
        );
        std::thread::yield_now();
    }
    release.wait();
    // Keep the channel connected so the observation extends beyond the pending job's delay.
    assert!(
        matches!(
            completion.recv_timeout(OBSERVATION_WAIT),
            Err(mpsc::RecvTimeoutError::Timeout)
        ),
        "a retired pool ran a pending scheduled job"
    );
    drop(completed);
}

fn signal() -> (mpsc::Sender<()>, mpsc::Receiver<()>) {
    mpsc::channel()
}

fn reached(receiver: &mpsc::Receiver<()>) {
    receiver
        .recv_timeout(SIGNAL_TIMEOUT)
        .expect("lifecycle boundary was not reached");
}

fn pause(entered: mpsc::Sender<()>, resume: mpsc::Receiver<()>) -> Box<dyn FnMut() + Send> {
    Box::new(move || {
        entered.send(()).unwrap();
        resume
            .recv_timeout(SIGNAL_TIMEOUT)
            .expect("paused lifecycle was not resumed");
    })
}

fn path_in(root: &Path, parent: &str, leaf: &str) -> PathBuf {
    let directory = root.join(parent);
    std::fs::create_dir_all(&directory).unwrap();
    directory.join(leaf)
}

fn scan_target(
    path: &Path,
    expected_key: &EntryKey,
) -> crate::infra::path_authority::DatabaseFileTarget {
    // Scans write durable sidecars through the parent, which Windows cannot sync when read-only.
    let target = crate::infra::path_authority::DatabaseFileTarget::for_test_deletion(path).unwrap();
    assert_eq!(entry_key(&target).unwrap(), *expected_key);
    target
}

fn held_handle(
    repository: &DatabaseRepository,
    path: &Path,
) -> (
    EntryKey,
    Arc<DrainGate>,
    PooledConnection<BoundConnectionManager>,
) {
    let target = test_target(path);
    let (key, entry, _) = repository.entry(&target, None).unwrap();
    let mut held = entry.get_connection().unwrap();
    held.batch_execute("SELECT 1;").unwrap();
    let gate = Arc::clone(&entry.connections);
    drop(entry);
    (key, gate, held)
}

fn force_lru(repository: &DatabaseRepository, key: &EntryKey, root: &Path, tag: &str) {
    let predecessor_connections = {
        let state = repository.state.lock().unwrap();
        let entry = state
            .entries
            .get(key)
            .expect("predecessor must still be cached");
        assert_eq!(
            Arc::strong_count(entry),
            1,
            "LRU predecessor must have no external entry holder"
        );
        assert!(entry.is_idle(), "LRU predecessor must have no caller lease");
        Arc::clone(&entry.connections)
    };
    for index in 0..=MAX_OPEN_DATABASES {
        let path = path_in(root, tag, &format!("{index}.db3"));
        drop(repository.entry(&test_target(&path), None).unwrap());
        if repository
            .state
            .lock()
            .unwrap()
            .entries
            .get(key)
            .is_none_or(|entry| !Arc::ptr_eq(&entry.connections, &predecessor_connections))
        {
            return;
        }
    }
    panic!("real LRU selection did not remove the eligible predecessor");
}

fn assert_retained(repository: &DatabaseRepository, key: &EntryKey) -> Retirement {
    let state = repository.state.lock().unwrap();
    let retired = state
        .retired
        .iter()
        .find(|retired| retired.key == *key)
        .expect("undrained predecessor ownership must remain discoverable");
    assert!(!retired.complete());
    assert!(
        retired.connections.snapshot().closed,
        "retirement must close connection admission"
    );
    assert!(state.retired.len() + state.retirement_reservations <= MAX_OPEN_DATABASES);
    retired.clone()
}

#[test]
fn lru_retains_actual_handle_and_fences_same_key_reopen() {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "database.db3");
    let repository = DatabaseRepository::default();
    let (key, gate, held) = held_handle(&repository, &path);
    force_lru(&repository, &key, root.path(), "churn");
    assert_retained(&repository, &key);
    assert!(gate.enter().is_none());
    let (waiting, waited) = signal();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }))
    });
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let path = &path;
        scope.spawn(move || {
            done.send(
                repository
                    .initialization_connection(&test_target(path), None)
                    .map(|_| ()),
            )
            .unwrap();
        });
        reached(&waited);
        assert!(
            result.try_recv().is_err(),
            "same-key reopen crossed a live predecessor"
        );
        let other = path_in(root.path(), "other", "progress.db3");
        drop(
            repository
                .initialization_connection(&test_target(&other), None)
                .unwrap(),
        );
        assert_retained(repository, &key);
        drop(held);
        result.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
    });
    assert_eq!(gate.snapshot().outstanding, 0);
    assert!(repository.state.lock().unwrap().retired.is_empty());
}

#[cfg(unix)]
#[test]
fn cross_capability_retired_draining_pool_refuses_ordinary_alias_and_preserves_locks() {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "holder", "database.db3");
    let repository = DatabaseRepository::default();
    let target = test_target(&path);
    let probe = std::fs::File::open(&path).unwrap();
    let (key, gate, mut held) = held_handle(&repository, &path);
    migrations::prepare_database(&mut held, "retired ownership", "").unwrap();
    held.batch_execute("BEGIN; SELECT Value FROM Info WHERE Name='DataRevision';")
        .unwrap();
    super::bound_sqlite_witnesses::assert_sqlite_shared_read_lock_is_held(&probe);
    force_lru(&repository, &key, root.path(), "churn");
    assert_retained(&repository, &key);
    let alias = path.with_file_name("alias.pgn");
    std::fs::hard_link(&path, &alias).unwrap();
    for leaf in [target.leaf(), alias.file_name().unwrap()] {
        let result = crate::infra::fs::open_regular_at(
            target.parent(),
            leaf,
            crate::infra::fs::RegularFileAccess::ReadOnly,
        );
        assert!(matches!(result, Err(Error::Conflict(_))));
        super::bound_sqlite_witnesses::assert_sqlite_shared_read_lock_is_held(&probe);
    }
    drop(held);
    assert_eq!(gate.snapshot().outstanding, 0);
    drop(repository);
    drop(probe);
    drop(
        crate::infra::fs::open_regular_at(
            target.parent(),
            target.leaf(),
            crate::infra::fs::RegularFileAccess::ReadOnly,
        )
        .unwrap(),
    );
}

#[cfg(unix)]
#[test]
fn cross_capability_ordinary_conflict_precedes_retired_parent_wait() {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "holder", "database.db3");
    let repository = DatabaseRepository::default();
    let (key, _gate, held) = held_handle(&repository, &path);
    force_lru(&repository, &key, root.path(), "churn");
    assert_retained(&repository, &key);
    let ordinary_path = path.with_file_name("ordinary.db3");
    let target = test_target(&ordinary_path);
    let ordinary = crate::infra::fs::open_regular_at(
        target.parent(),
        target.leaf(),
        crate::infra::fs::RegularFileAccess::ReadOnly,
    )
    .unwrap();
    let cancellation = CancellationToken::new();
    let cancel_wait = cancellation.clone();
    let waited = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let observed = Arc::clone(&waited);
    let _hooks = configure_test_hooks(&ordinary_path, |hooks| {
        hooks.predecessor_wait = Some(Box::new(move || {
            observed.store(true, std::sync::atomic::Ordering::SeqCst);
            cancel_wait.cancel();
        }));
    });
    let result = repository.initialization_connection(&target, Some(&cancellation));
    assert!(
        matches!(result, Err(Error::Conflict(_))),
        "an ordinary conflict must refuse before predecessor admission"
    );
    assert!(
        !waited.load(std::sync::atomic::Ordering::SeqCst),
        "ownership refusal cannot wait on retirement"
    );
    drop(ordinary);
    drop(held);
}

#[test]
fn lru_disposal_is_outstanding_even_without_sqlite_tickets() {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "empty.db3");
    let repository = DatabaseRepository::default();
    let key = repository.entry(&test_target(&path), None).unwrap().0;
    let (published, publication) = signal();
    let (resume, resumed) = signal();
    let (waiting, waited) = signal();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.retirement_published = Some(pause(published, resumed));
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }));
    });
    std::thread::scope(|scope| {
        scope.spawn(|| force_lru(&repository, &key, root.path(), "churn"));
        reached(&publication);
        assert_retained(&repository, &key);
        assert_eq!(
            repository.state.lock().unwrap().retired[0]
                .connections
                .snapshot()
                .outstanding,
            0
        );
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let path = &path;
        scope.spawn(move || {
            done.send(
                repository
                    .initialization_connection(&test_target(path), None)
                    .map(|_| ()),
            )
            .unwrap();
        });
        reached(&waited);
        assert!(
            result.try_recv().is_err(),
            "zero tickets must not hide evictor-owned pool disposal"
        );
        let other = path_in(root.path(), "other", "progress.db3");
        drop(
            repository
                .initialization_connection(&test_target(&other), None)
                .unwrap(),
        );
        resume.send(()).unwrap();
        result.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
    });
}

fn boundary_case(boundary: &str) {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "old.db3");
    let successor = path_in(root.path(), "old", "successor.db3");
    let repository = DatabaseRepository::default();
    let (key, _, held) = held_handle(&repository, &path);
    if boundary == "cached" {
        drop(repository.entry(&test_target(&successor), None).unwrap());
    }
    force_lru(&repository, &key, root.path(), "churn");
    let (waiting, waited) = signal();
    let _hooks = configure_test_hooks(&successor, |hooks| {
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }))
    });
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let successor = &successor;
        scope.spawn(move || {
            let target = test_target(successor);
            let result = match boundary {
                "revision" => repository
                    .read_revision(&target, &CancellationToken::new())
                    .map(|_| ()),
                "delete" => repository.delete_exclusive_cancellable(
                    &target,
                    &CancellationToken::new(),
                    || Ok(()),
                ),
                _ => repository
                    .initialization_connection(&target, None)
                    .map(|_| ()),
            };
            done.send(result).unwrap();
        });
        reached(&waited);
        assert!(
            result.try_recv().is_err(),
            "same-parent boundary crossed a live predecessor"
        );
        drop(held);
        result.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
    });
}

#[test]
fn same_parent_cached_acquisition_waits_for_lru_predecessor() {
    boundary_case("cached");
}

#[test]
fn ordinary_pool_establishment_outlives_short_retire_wait_without_predecessors() {
    enum AcquisitionEvent {
        BeyondRetireDeadline,
        Completed(Result<(), Error>),
    }
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "ordinary", "database.db3");
    let repository = DatabaseRepository::with_retire_wait(SHORT_WAIT);
    let (entered, entry_signal) = signal();
    let (resume, resumed) = signal();
    let (event, events) = mpsc::channel();
    let beyond_deadline = event.clone();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.worker_before_establish = Some(pause(entered, resumed));
        hooks.pool_beyond_retire_deadline = Some(Box::new(move || {
            beyond_deadline
                .send(AcquisitionEvent::BeyondRetireDeadline)
                .unwrap();
        }));
    });
    std::thread::scope(|scope| {
        let repository = &repository;
        let path = &path;
        let started = Instant::now();
        scope.spawn(move || {
            event
                .send(AcquisitionEvent::Completed(
                    repository
                        .initialization_connection(&test_target(path), None)
                        .map(|_| ()),
                ))
                .unwrap();
        });
        let first_event = entry_signal
            .recv_timeout(SIGNAL_TIMEOUT)
            .and_then(|()| events.recv_timeout(SIGNAL_TIMEOUT));
        let observed_after = started.elapsed();
        // Release before asserting so every negative proof cleans up the held worker.
        resume.send(()).unwrap();
        assert!(repository.state.lock().unwrap().retired.is_empty());
        match first_event.expect("ordinary acquisition did not reach a budget observation") {
            AcquisitionEvent::BeyondRetireDeadline => {}
            AcquisitionEvent::Completed(outcome) => {
                panic!(
                    "ordinary pool acquisition expired at the predecessor deadline: {outcome:?}"
                );
            }
        }
        assert!(observed_after >= SHORT_WAIT);
        match events.recv_timeout(SIGNAL_TIMEOUT).unwrap() {
            AcquisitionEvent::Completed(outcome) => outcome.unwrap(),
            AcquisitionEvent::BeyondRetireDeadline => panic!("duplicate budget observation"),
        }
        eprintln!(
                "ordinary acquisition completed in {:?} after observing its {:?} retire wait, with {:?} signal bound per phase",
                started.elapsed(),
                SHORT_WAIT,
                SIGNAL_TIMEOUT
            );
    });
}

#[test]
fn default_pool_first_establishment_outlives_two_seconds() {
    const BLOCKED_ESTABLISHMENT_WAIT: Duration = Duration::from_millis(2500);

    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "default-budget", "database.db3");
    let repository = DatabaseRepository::default();
    let (entered, entry_signal) = signal();
    let (resume, resumed) = signal();
    let (completed, completion) = mpsc::channel();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.worker_before_establish = Some(pause(entered, resumed));
    });
    std::thread::scope(|scope| {
        let repository = &repository;
        let path = &path;
        scope.spawn(move || {
            completed
                .send(
                    repository
                        .initialization_connection(&test_target(path), None)
                        .map(|_| ()),
                )
                .unwrap();
        });
        reached(&entry_signal);
        let blocked_since = Instant::now();
        let pending = completion.recv_timeout(BLOCKED_ESTABLISHMENT_WAIT);
        // Release before asserting so the old-budget negative proof cleans up its worker.
        resume.send(()).unwrap();
        assert!(
            matches!(pending, Err(mpsc::RecvTimeoutError::Timeout)),
            "default first acquisition ended while establishment was blocked: {pending:?}"
        );
        let blocked_for = blocked_since.elapsed();
        assert!(blocked_for >= BLOCKED_ESTABLISHMENT_WAIT);
        completion.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
        eprintln!(
                "default first acquisition succeeded after establishment was blocked for {blocked_for:?} with {:?} pool budget",
                repository.pool_connection_timeout
            );
    });
}

#[test]
fn transient_revision_waits_for_lru_predecessor() {
    boundary_case("revision");
}

#[test]
fn unlink_callback_waits_for_lru_predecessor() {
    boundary_case("delete");
}

fn predecessor_worker_case(admitted: bool, alias: bool) {
    #[derive(Debug, PartialEq, Eq)]
    enum PredecessorEvent {
        WorkerPredecessorWait,
        CallerDrained,
    }

    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "worker.db3");
    let repository = DatabaseRepository::with_retire_wait(SIGNAL_TIMEOUT);
    let target = test_target(&path);
    let (key, entry, _) = repository.entry(&target, None).unwrap();
    let gate = Arc::clone(&entry.connections);
    let pool = entry.pool.read().as_ref().unwrap().clone();
    drop(entry);
    let successor = if alias {
        let alias = path.with_file_name("alias.db3");
        std::fs::hard_link(&path, &alias).unwrap();
        alias
    } else {
        path.clone()
    };
    let (entered, entry_signal) = signal();
    let (resume, resumed) = signal();
    let (waiting, waited) = signal();
    let (event, events) = mpsc::channel();
    let worker_wait = event.clone();
    let _hooks = configure_test_hooks(path.parent().unwrap(), |hooks| {
        if admitted {
            hooks.worker_after_admission = Some(pause(entered, resumed));
        } else {
            hooks.worker_before_admission = Some(pause(entered, resumed));
        }
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }));
        hooks.worker_predecessor_wait = Some(Box::new(move || {
            worker_wait
                .send(PredecessorEvent::WorkerPredecessorWait)
                .unwrap();
        }));
        hooks.predecessor_drained = Some(Box::new(move || {
            event.send(PredecessorEvent::CallerDrained).unwrap();
        }));
    });
    assert!(pool.get_timeout(Duration::ZERO).is_err());
    reached(&entry_signal);
    drop(pool);
    assert_eq!(gate.snapshot().outstanding, usize::from(admitted));
    force_lru(&repository, &key, root.path(), "churn");
    let retirement = assert_retained(&repository, &key);
    let (done, result) = mpsc::channel();
    std::thread::scope(|scope| {
        let repository = &repository;
        let successor = &successor;
        scope.spawn(move || {
            done.send(
                repository
                    .initialization_connection(&test_target(successor), None)
                    .map(|_| ()),
            )
            .unwrap();
        });
        reached(&waited);
        let drain = if admitted {
            &retirement.connections
        } else {
            &retirement.owners
        };
        drain.wait_until_waiting(Instant::now() + SIGNAL_TIMEOUT);
        assert!(
            result.try_recv().is_err(),
            "worker ownership must fence the successor even before ticket admission"
        );
        resume.send(()).unwrap();
        assert_eq!(
            events.recv_timeout(SIGNAL_TIMEOUT).unwrap(),
            PredecessorEvent::CallerDrained,
            "retired worker entered WorkerPredecessorWait before caller drainage"
        );
        assert!(
            retirement.complete(),
            "caller drainage must complete the old retirement"
        );
        result
            .recv_timeout(SIGNAL_TIMEOUT)
            .expect("successor acquisition did not complete")
            .expect("alias reopen must wait and succeed, never return alias admission conflict");
    });
    assert_eq!(gate.snapshot().outstanding, 0);
}

#[test]
fn admitted_predecessor_worker_refuses_without_self_wait() {
    predecessor_worker_case(true, false);
}

fn same_parent_retired_workers_case(already_waiting: bool) {
    let root = tempfile::tempdir().unwrap();
    let b = path_in(root.path(), "old", "b.db3");
    let a = b.with_file_name("a.db3");
    let repository = DatabaseRepository::with_retire_wait(SIGNAL_TIMEOUT);
    let (b_key, b_entry, _) = repository.entry(&test_target(&b), None).unwrap();
    let b_gate = Arc::clone(&b_entry.connections);
    let b_pool = b_entry.pool.read().as_ref().unwrap().clone();
    drop(b_entry);
    let (a_key, a_entry, _) = repository.entry(&test_target(&a), None).unwrap();
    let a_gate = Arc::clone(&a_entry.connections);
    let a_pool = a_entry.pool.read().as_ref().unwrap().clone();
    drop(a_entry);
    let (a_entered, a_admitted) = signal();
    let (a_resume, a_resumed) = signal();
    let (b_entered, b_admitted) = signal();
    let (b_resume, b_resumed) = signal();
    let (waiting, waited) = signal();
    let (a_published, a_retired) = mpsc::channel();
    let state = Arc::clone(&repository.state);
    let published_key = a_key.clone();
    let _hooks = configure_test_hooks(b.parent().unwrap(), |hooks| {
        hooks.by_path.insert(
            (TestHook::WorkerAfterAdmission, normalize_test_hook_path(&a)),
            pause(a_entered, a_resumed),
        );
        hooks.by_path.insert(
            (TestHook::WorkerAfterAdmission, normalize_test_hook_path(&b)),
            pause(b_entered, b_resumed),
        );
        hooks.by_path.insert(
            (
                TestHook::WorkerPredecessorWait,
                normalize_test_hook_path(&a),
            ),
            Box::new(move || waiting.send(()).unwrap()),
        );
        hooks.by_path.insert(
            (TestHook::RetirementPublished, normalize_test_hook_path(&a)),
            Box::new(move || {
                let retirement = state
                    .lock()
                    .unwrap()
                    .retired
                    .iter()
                    .find(|retirement| retirement.key == published_key)
                    .unwrap()
                    .clone();
                a_published.send(retirement).unwrap();
            }),
        );
    });
    assert!(a_pool.get_timeout(Duration::ZERO).is_err());
    assert!(b_pool.get_timeout(Duration::ZERO).is_err());
    reached(&a_admitted);
    reached(&b_admitted);
    assert_eq!(a_gate.snapshot().outstanding, 1);
    assert_eq!(b_gate.snapshot().outstanding, 1);
    drop(a_pool);
    drop(b_pool);
    force_lru(&repository, &b_key, root.path(), "churn-b");
    let b_retirement = assert_retained(&repository, &b_key);
    if already_waiting {
        a_resume.send(()).unwrap();
        reached(&waited);
        b_gate.wait_until_waiting(Instant::now() + SIGNAL_TIMEOUT);
    }
    force_lru(&repository, &a_key, root.path(), "churn-a");
    let retirements = [
        a_retired.recv_timeout(SIGNAL_TIMEOUT).unwrap(),
        b_retirement,
    ];
    let started = Instant::now();
    if !already_waiting {
        a_resume.send(()).unwrap();
    } else {
        retirements
            .iter()
            .find(|retirement| retirement.key == a_key)
            .unwrap()
            .wait(started + COMPLETION_BOUND, None)
            .expect("own retirement failed to interrupt an in-progress predecessor wait");
    }
    b_resume.send(()).unwrap();
    for retirement in &retirements {
        retirement
            .wait(started + COMPLETION_BOUND, None)
            .expect("retired same-parent workers waited on each other's ownership");
        assert!(retirement.complete());
    }
    assert!(started.elapsed() < COMPLETION_BOUND);
    assert_eq!(a_gate.snapshot().outstanding, 0);
    assert_eq!(b_gate.snapshot().outstanding, 0);
    let next = a.with_file_name("after.db3");
    drop(
        repository
            .initialization_connection(&test_target(&next), None)
            .unwrap(),
    );
}

#[test]
fn same_parent_workers_refuse_when_both_pools_retire_after_admission() {
    same_parent_retired_workers_case(false);
}

#[test]
fn same_parent_worker_wait_is_interrupted_when_its_own_pool_retires() {
    same_parent_retired_workers_case(true);
}

#[test]
fn scan_establishment_waits_for_retirement_published_after_identity_check() {
    let root = tempfile::tempdir().unwrap();
    let scan = path_in(root.path(), "old", "scan.db3");
    let repository = DatabaseRepository::default();
    let (key, _, mut held) = held_handle(&repository, &scan);
    let target = scan_target(&scan, &key);
    // Rollback mode keeps the identity stable when the predecessor's final handle closes.
    held.batch_execute(
        "PRAGMA journal_mode=DELETE;
             CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);
             INSERT INTO Info VALUES ('DataRevision', '0');",
    )
    .unwrap();
    let identity = repository.database_identity(&target).unwrap();
    let (checked, check_signal) = signal();
    let (resume, resumed) = signal();
    let (waiting, waited) = signal();
    let (establishing, established) = signal();
    let _hooks = configure_test_hooks(&scan, |hooks| {
        hooks.scan_before_admission = Some(pause(checked, resumed));
        hooks.predecessor_wait = Some(Box::new(move || waiting.send(()).unwrap()));
        hooks.scan_after_establish = Some(Box::new(move || establishing.send(()).unwrap()));
    });
    std::thread::scope(|scope| {
        let repository = &repository;
        let target = &target;
        let identity = &identity;
        let (done, result) = mpsc::channel();
        scope.spawn(move || {
            done.send(super::super::content_validation::scan_worker(
                repository,
                target,
                identity,
                &CancellationToken::new(),
            ))
            .unwrap();
        });
        reached(&check_signal);
        force_lru(repository, &key, root.path(), "churn");
        assert_retained(repository, &key);
        resume.send(()).unwrap();
        reached(&waited);
        assert!(
            established.try_recv().is_err(),
            "scan established SQLite beside a live retired predecessor"
        );
        assert!(result.try_recv().is_err());
        drop(held);
        reached(&established);
        let outcome = result.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        outcome.result.unwrap();
        assert!(outcome.event.is_none());
    });
}

#[test]
fn scan_admission_blocks_retirement_only_through_establishment() {
    let root = tempfile::tempdir().unwrap();
    let scan = path_in(root.path(), "scan", "scan.db3");
    let repository = DatabaseRepository::default();
    let (key, gate, mut held) = held_handle(&repository, &scan);
    held.batch_execute(
        "PRAGMA journal_mode=DELETE;
             CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);
             INSERT INTO Info VALUES ('DataRevision', '0');",
    )
    .unwrap();
    drop(held);
    let target = scan_target(&scan, &key);
    let identity = repository.database_identity(&target).unwrap();
    for index in 1..MAX_OPEN_DATABASES {
        let path = path_in(root.path(), "fill", &format!("{index}.db3"));
        drop(repository.entry(&test_target(&path), None).unwrap());
    }
    let (established, establish_signal) = signal();
    let (establish_resume, establish_resumed) = signal();
    let (validating, validation_signal) = signal();
    let (validation_resume, validation_resumed) = signal();
    let (boundary, boundaries) = mpsc::channel();
    let first_reserved = boundary.clone();
    let second_reserved = boundary.clone();
    let (retirement_resume, retirement_resumed) = signal();
    let _hooks = configure_test_hooks(&scan, |hooks| {
        hooks.scan_after_establish = Some(pause(established, establish_resumed));
        hooks.scan_validation_checkpoint = Some(pause(validating, validation_resumed));
        hooks.by_path.insert(
            (
                TestHook::RetirementReservedWait,
                normalize_test_hook_path(&scan),
            ),
            Box::new(move || {
                first_reserved.send(false).unwrap();
                reached(&retirement_resumed);
            }),
        );
        hooks.retirement_reserved_wait =
            Some(Box::new(move || second_reserved.send(false).unwrap()));
        hooks.retirement_published = Some(Box::new(move || boundary.send(true).unwrap()));
    });
    let (scan_done, scan_result) = mpsc::channel();
    std::thread::scope(|scope| {
        let repository = &repository;
        let target = &target;
        let identity = &identity;
        scope.spawn(move || {
            scan_done
                .send(super::super::content_validation::scan_worker(
                    repository,
                    target,
                    identity,
                    &CancellationToken::new(),
                ))
                .unwrap();
        });
        reached(&establish_signal);
        let first_target = test_target(&path_in(root.path(), "churn", "first.db3"));
        let first_cancellation = CancellationToken::new();
        let cancellation = first_cancellation.clone();
        let (first_done, first_result) = mpsc::channel();
        scope.spawn(move || {
            first_done
                .send(
                    repository
                        .entry(&first_target, Some(&cancellation))
                        .map(|_| ()),
                )
                .unwrap();
        });
        let published_during_establishment = boundaries.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        if !published_during_establishment {
            assert!(!gate.snapshot().closed);
            let state = repository.state.lock().unwrap();
            assert!(state.entries.contains_key(&key));
            assert!(state.retired.is_empty());
            assert!(first_result.try_recv().is_err());
        }
        // Cancel the blocked attempt so validation gets a fresh publication attempt.
        first_cancellation.cancel();
        let _ = retirement_resume.send(());
        let first_outcome = first_result.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        if published_during_establishment {
            establish_resume.send(()).unwrap();
            validation_resume.send(()).unwrap();
            panic!("matching retirement published while scan establishment admission was held");
        }
        assert!(matches!(first_outcome, Err(Error::Cancellation)));
        establish_resume.send(()).unwrap();
        reached(&validation_signal);

        let second_target = test_target(&path_in(root.path(), "churn", "second.db3"));
        let second_cancellation = CancellationToken::new();
        let cancellation = second_cancellation.clone();
        let (second_done, second_result) = mpsc::channel();
        scope.spawn(move || {
            second_done
                .send(
                    repository
                        .entry(&second_target, Some(&cancellation))
                        .map(|_| ()),
                )
                .unwrap();
        });
        let published_during_validation = boundaries.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        if published_during_validation {
            assert!(gate.snapshot().closed);
            assert!(!repository.state.lock().unwrap().entries.contains_key(&key));
            assert!(scan_result.try_recv().is_err());
        } else {
            second_cancellation.cancel();
        }
        let second_outcome = second_result.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        validation_resume.send(()).unwrap();
        let outcome = scan_result.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        assert!(
            published_during_validation,
            "matching retirement still waited on scan admission during content validation"
        );
        second_outcome.unwrap();
        outcome.result.unwrap();
        assert!(outcome.event.is_none());
    });
}

#[test]
fn admitted_successor_defers_matching_lru_retirement_publication() {
    let root = tempfile::tempdir().unwrap();
    let old = path_in(root.path(), "old", "old.db3");
    let next = old.with_file_name("next.db3");
    let repository = DatabaseRepository::default();
    let (key, entry, _) = repository.entry(&test_target(&old), None).unwrap();
    let gate = Arc::clone(&entry.connections);
    drop(entry);
    let (_, entry, _) = repository.entry(&test_target(&next), None).unwrap();
    let pool = entry.pool.read().as_ref().unwrap().clone();
    drop(entry);
    for index in 2..MAX_OPEN_DATABASES {
        let path = path_in(root.path(), "fill", &format!("{index}.db3"));
        drop(repository.entry(&test_target(&path), None).unwrap());
    }
    let (entered, entry_signal) = signal();
    let (resume, resumed) = signal();
    let (boundary, boundary_signal) = mpsc::channel();
    let reserved = boundary.clone();
    let (publish_resume, publish_resumed) = signal();
    let _hooks = configure_test_hooks(old.parent().unwrap(), |hooks| {
        hooks.worker_before_establish = Some(pause(entered, resumed));
        hooks.retirement_reserved_wait = Some(Box::new(move || reserved.send(false).unwrap()));
        hooks.retirement_published = Some(Box::new(move || {
            boundary.send(true).unwrap();
            reached(&publish_resumed);
        }));
    });
    assert!(pool.get_timeout(Duration::ZERO).is_err());
    reached(&entry_signal);
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let root = root.path();
        scope.spawn(move || {
            let path = path_in(root, "new", "trigger.db3");
            done.send(repository.entry(&test_target(&path), None).map(|_| ()))
                .unwrap();
        });
        assert!(
            !boundary_signal.recv_timeout(SIGNAL_TIMEOUT).unwrap(),
            "matching retirement was published while successor admission was held"
        );
        assert!(!gate.snapshot().closed);
        assert!(repository.state.lock().unwrap().retired.is_empty());
        assert!(result.try_recv().is_err());
        resume.send(()).unwrap();
        assert!(boundary_signal.recv_timeout(SIGNAL_TIMEOUT).unwrap());
        assert!(gate.snapshot().closed);
        assert_retained(repository, &key);
        publish_resume.send(()).unwrap();
        result.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
    });
    drop(pool.get_timeout(SIGNAL_TIMEOUT).unwrap());
}

#[test]
fn upgraded_unadmitted_worker_keeps_retirement_incomplete() {
    predecessor_worker_case(false, false);
}

#[cfg(unix)]
#[test]
fn upgraded_unadmitted_worker_alias_reopen_waits_and_succeeds() {
    predecessor_worker_case(false, true);
}

#[cfg(unix)]
#[test]
fn different_parent_hard_link_alias_waits_by_object_identity() {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "database.db3");
    let alias = path_in(root.path(), "alias", "database.db3");
    let repository = DatabaseRepository::default();
    let (key, _, held) = held_handle(&repository, &path);
    std::fs::hard_link(&path, &alias).unwrap();
    let alias_target = test_target(&alias);
    assert_eq!(key.identity, alias_target.identity());
    assert_ne!(
        key.parent_identity,
        entry_key(&alias_target).unwrap().parent_identity
    );
    force_lru(&repository, &key, root.path(), "churn");
    let (waiting, waited) = signal();
    let _hooks = configure_test_hooks(&alias, |hooks| {
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }))
    });
    std::thread::scope(|scope| {
        let repository = &repository;
        let alias_target = &alias_target;
        let (done, result) = mpsc::channel();
        scope.spawn(move || {
            done.send(
                repository
                    .initialization_connection(alias_target, None)
                    .map(|_| ()),
            )
            .unwrap();
        });
        reached(&waited);
        assert!(
            result.try_recv().is_err(),
            "object matching must fence an alias in another retained parent"
        );
        drop(held);
        result.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
    });
}

#[test]
fn delayed_cached_successor_worker_establishment_waits_at_retirement_boundary() {
    let root = tempfile::tempdir().unwrap();
    let old = path_in(root.path(), "old", "old.db3");
    let next = old.with_file_name("next.db3");
    let repository = DatabaseRepository::default();
    let (key, _, held) = held_handle(&repository, &old);
    let (_, entry, _) = repository.entry(&test_target(&next), None).unwrap();
    let pool = entry.pool.read().as_ref().unwrap().clone();
    drop(entry);
    let (entered, entry_signal) = signal();
    let (resume, resumed) = signal();
    let (waiting, waited) = signal();
    let (establishing, established) = signal();
    let _hooks = configure_test_hooks(&next, |hooks| {
        hooks.worker_before_admission = Some(pause(entered, resumed));
        hooks.worker_predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }));
        hooks.worker_before_establish = Some(Box::new(move || {
            establishing.send(()).unwrap();
        }));
    });
    assert!(pool.get_timeout(Duration::ZERO).is_err());
    reached(&entry_signal);
    force_lru(&repository, &key, root.path(), "churn");
    resume.send(()).unwrap();
    reached(&waited);
    assert!(
        established.try_recv().is_err(),
        "cached successor worker established across a live predecessor"
    );
    drop(held);
    reached(&established);
    drop(pool.get_timeout(SIGNAL_TIMEOUT).unwrap());
}

fn failed_drain_case(cancel: bool) {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "drain.db3");
    let repository = DatabaseRepository::with_retire_wait(SHORT_WAIT);
    let (key, gate, held) = held_handle(&repository, &path);
    let (published, publication) = signal();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.retirement_published = Some(Box::new(move || {
            published.send(()).unwrap();
        }))
    });
    let cancellation = CancellationToken::new();
    let ran = std::sync::atomic::AtomicBool::new(false);
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let path = &path;
        let cancellation = &cancellation;
        let ran = &ran;
        scope.spawn(move || {
            done.send(repository.delete_exclusive_cancellable(
                &test_target(path),
                cancellation,
                || {
                    ran.store(true, std::sync::atomic::Ordering::SeqCst);
                    Ok(())
                },
            ))
            .unwrap();
        });
        reached(&publication);
        assert!(
            gate.snapshot().closed,
            "cancellation must select the connection-drain phase"
        );
        if cancel {
            cancellation.cancel();
        }
        let error = result.recv_timeout(COMPLETION_BOUND).unwrap().unwrap_err();
        if cancel {
            assert!(matches!(error, Error::Cancellation));
        } else {
            assert!(matches!(error, Error::Conflict(_)));
        }
    });
    assert!(!ran.load(std::sync::atomic::Ordering::SeqCst));
    assert_retained(&repository, &key);
    assert!(repository.state.lock().unwrap().tombstones.is_empty());
    assert!(matches!(
        repository.initialization_connection(&test_target(&path), None),
        Err(Error::Conflict(_))
    ));
    assert!(matches!(
        repository.delete_exclusive_cancellable(
            &test_target(&path),
            &CancellationToken::new(),
            || {
                ran.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            }
        ),
        Err(Error::Conflict(_))
    ));
    assert!(!ran.load(std::sync::atomic::Ordering::SeqCst));
    drop(held);
    drop(
        repository
            .initialization_connection(&test_target(&path), None)
            .unwrap(),
    );
    repository
        .delete_exclusive_cancellable(&test_target(&path), &CancellationToken::new(), || Ok(()))
        .unwrap();
    assert!(repository
        .state
        .lock()
        .unwrap()
        .retired
        .iter()
        .all(Retirement::complete));
}

#[test]
fn cancelled_connection_drain_preserves_barrier_until_retry() {
    failed_drain_case(true);
}

#[test]
fn timed_out_connection_drain_preserves_barrier_until_retry() {
    failed_drain_case(false);
}

fn cached_worker_failure_case(cancel: bool) {
    let root = tempfile::tempdir().unwrap();
    let old = path_in(root.path(), "old", "old.db3");
    let next = old.with_file_name("cached.db3");
    // The caller's deadline starts at call entry, before the paused admission hook.
    // Give cancellation a budget only it ends, keeping the timeout case's asserted 300 ms.
    let repository =
        DatabaseRepository::with_retire_wait(if cancel { SIGNAL_TIMEOUT } else { SHORT_WAIT });
    let (key, _, held) = held_handle(&repository, &old);
    // A valid WAL database avoids racing initial journal-mode conversion between
    // the failed worker's r2d2 retry and the independently admitted healthy caller.
    let mut seed = SqliteConnection::establish(next.to_str().unwrap()).unwrap();
    seed.batch_execute("PRAGMA journal_mode=WAL; CREATE TABLE Ready (value INTEGER);")
        .unwrap();
    drop(seed);
    drop(repository.entry(&test_target(&next), None).unwrap());
    let (entered, entry_signal) = signal();
    let (resume, resumed) = signal();
    let (waiting, waited) = signal();
    let (caller_waiting, caller_waited) = signal();
    let _hooks = configure_test_hooks(&next, |hooks| {
        hooks.worker_before_admission = Some(pause(entered, resumed));
        hooks.worker_predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }));
        hooks.predecessor_wait = Some(Box::new(move || {
            caller_waiting.send(()).unwrap();
        }));
    });
    let cancellation = CancellationToken::new();
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let next = &next;
        let cancellation = &cancellation;
        scope.spawn(move || {
            done.send(
                repository
                    .initialization_connection(&test_target(next), Some(cancellation))
                    .map(|_| ()),
            )
            .unwrap();
        });
        reached(&entry_signal);
        force_lru(repository, &key, root.path(), "churn");
        // The worker's deadline starts in connect after the admission hook, excluding setup before resume.
        let resumed_at = Instant::now();
        resume.send(()).unwrap();
        reached(&waited);
        let cancelled_at = Instant::now();
        if cancel {
            cancellation.cancel();
        }
        let error = result
            .recv_timeout(COMPLETION_BOUND)
            .expect("cached acquisition consumed an additional pool timeout")
            .unwrap_err();
        eprintln!(
            "cached worker {} completed in {:?} from worker resume, {:?} after synchronized signal",
            if cancel { "cancellation" } else { "timeout" },
            resumed_at.elapsed(),
            cancelled_at.elapsed()
        );
        assert!(
            resumed_at.elapsed() < COMPLETION_BOUND,
            "cached acquisition refreshed its predecessor budget"
        );
        if cancel {
            assert!(cancelled_at.elapsed() < COMPLETION_BOUND);
            assert_eq!(error.category(), crate::error::ErrorCategory::Cancellation);
            assert!(
                matches!(error, Error::Cancellation),
                "worker transport lost typed Cancellation"
            );
        } else {
            assert_eq!(error.category(), crate::error::ErrorCategory::Conflict);
            assert!(
                matches!(error, Error::Conflict(_)),
                "worker transport lost typed Conflict"
            );
        }
        assert_retained(repository, &key);
        // This healthy operation has its own recovery budget, including r2d2 backoff.
        // The failed caller's deadline and cancellation cannot poison it.
        while caller_waited.try_recv().is_ok() {}
        let (healthy, healthy_result) = mpsc::channel();
        scope.spawn(move || {
            healthy
                .send(
                    repository
                        .acquire_probed_until(
                            &test_target(next),
                            Instant::now() + SIGNAL_TIMEOUT,
                            None,
                        )
                        .map(|_| ()),
                )
                .unwrap();
        });
        reached(&caller_waited);
        drop(held);
        let healthy_outcome = healthy_result.recv_timeout(SIGNAL_TIMEOUT).unwrap();
        if healthy_outcome.is_err() {
            let state = repository.state.lock().unwrap();
            let entry = state
                .entries
                .get(&entry_key(&test_target(next)).unwrap())
                .unwrap();
            eprintln!(
                    "healthy outcome {healthy_outcome:?}, pool {:?}, connections {:?}, retired {}, factory failure {:?}",
                    entry.pool.read().as_ref().unwrap().state(),
                    entry.connections.snapshot(),
                    state.retired.len(),
                    entry.pool_wake.failure.lock().latest.as_ref().map(|failure| failure.error.diagnostic())
                );
        }
        healthy_outcome.unwrap();
    });
    drop(
        repository
            .initialization_connection(&test_target(&next), None)
            .unwrap(),
    );
}

#[test]
fn cached_worker_timeout_is_typed_bounded_and_retry_is_independent() {
    cached_worker_failure_case(false);
}

#[test]
fn cached_worker_cancellation_is_typed_prompt_and_retry_is_independent() {
    cached_worker_failure_case(true);
}

#[test]
fn retirement_churn_is_bounded_and_completed_names_are_pruned_on_other_access() {
    let body = || {
        let root = tempfile::tempdir().unwrap();
        let repository = DatabaseRepository::default();
        for index in 0..MAX_OPEN_DATABASES * 4 {
            let path = path_in(root.path(), &format!("parent-{index}"), "churn.db3");
            drop(
                repository
                    .initialization_connection(&test_target(&path), None)
                    .unwrap(),
            );
            let state = repository.state.lock().unwrap();
            assert!(state.retired.len() + state.retirement_reservations <= MAX_OPEN_DATABASES);
            assert!(state.entries.len() <= MAX_OPEN_DATABASES);
        }
        let path = path_in(root.path(), "unrelated", "prune.db3");
        drop(
            repository
                .initialization_connection(&test_target(&path), None)
                .unwrap(),
        );
        assert!(repository.state.lock().unwrap().retired.is_empty());
    };
    #[cfg(unix)]
        crate::db::test_support::run_isolated("db::repository::retirement_tests::retirement_churn_is_bounded_and_completed_names_are_pruned_on_other_access", body);
    #[cfg(not(unix))]
    body();
}

#[test]
fn active_lease_lru_exception_is_preserved() {
    let root = tempfile::tempdir().unwrap();
    let repository = DatabaseRepository::default();
    let mut leases = Vec::new();
    for index in 0..=MAX_OPEN_DATABASES {
        let path = path_in(root.path(), "active", &format!("{index}.db3"));
        leases.push(
            repository
                .initialization_connection(&test_target(&path), None)
                .unwrap(),
        );
    }
    assert_eq!(
        repository.state.lock().unwrap().entries.len(),
        MAX_OPEN_DATABASES + 1
    );
    assert!(repository.state.lock().unwrap().retired.is_empty());
    drop(leases);
    let path = path_in(root.path(), "active", "after.db3");
    drop(
        repository
            .initialization_connection(&test_target(&path), None)
            .unwrap(),
    );
    assert_eq!(
        repository.state.lock().unwrap().entries.len(),
        MAX_OPEN_DATABASES
    );
}

#[test]
fn retirement_saturation_fails_closed_cancels_and_recovers_after_release() {
    let root = tempfile::tempdir().unwrap();
    let repository = DatabaseRepository::with_retire_wait(SHORT_WAIT);
    let mut held = Vec::new();
    for index in 0..MAX_OPEN_DATABASES {
        let path = path_in(root.path(), &format!("held-{index}"), "database.db3");
        held.push(held_handle(&repository, &path).2);
    }
    for index in 0..MAX_OPEN_DATABASES {
        let path = path_in(root.path(), "fill", &format!("{index}.db3"));
        let result = repository.entry(&test_target(&path), None);
        drop(result.unwrap());
    }
    assert_eq!(
        repository.state.lock().unwrap().retired.len(),
        MAX_OPEN_DATABASES
    );
    assert_eq!(repository.state.lock().unwrap().retirement_reservations, 0);
    let (pending_key, pending_entry) = {
        let state = repository.state.lock().unwrap();
        let (key, entry) = state.entries.iter().next().unwrap();
        (key.clone(), Arc::clone(entry))
    };
    assert!(matches!(
        repository.retire_replaced(&pending_key, &pending_entry, None),
        Err(Error::Conflict(_))
    ));
    assert!(
        pending_entry.is_idle(),
        "capacity failure before connection retirement must restore caller admission"
    );
    assert!(!pending_entry.connections.snapshot().closed);
    drop(pending_entry);
    let path = path_in(root.path(), "other", "blocked.db3");
    assert!(
        matches!(
            repository.entry(&test_target(&path), None),
            Err(Error::Conflict(_))
        ),
        "saturated retirement capacity must time out before publishing a cache entry"
    );
    let cancellation = CancellationToken::new();
    let (started, waiting) = signal();
    let _hooks = configure_test_hooks(Path::new("."), |hooks| {
        hooks.retirement_capacity_wait = Some(Box::new(move || {
            started.send(()).unwrap();
        }))
    });
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let path = &path;
        let cancellation = &cancellation;
        scope.spawn(move || {
            done.send(
                repository
                    .entry(&test_target(path), Some(cancellation))
                    .map(|_| ()),
            )
            .unwrap();
        });
        reached(&waiting);
        cancellation.cancel();
        assert!(matches!(
            result.recv_timeout(COMPLETION_BOUND).unwrap(),
            Err(Error::Cancellation)
        ));
    });
    let state = repository.state.lock().unwrap();
    assert!(state.building.is_empty());
    assert_eq!(state.retirement_reservations, 0);
    assert!(!state
        .entries
        .contains_key(&entry_key(&test_target(&path)).unwrap()));
    drop(state);
    drop(held);
    drop(
        repository
            .acquire_probed_until(&test_target(&path), Instant::now() + SIGNAL_TIMEOUT, None)
            .unwrap(),
    );
    assert!(repository.state.lock().unwrap().retired.is_empty());
}

#[test]
fn multiple_predecessors_share_one_absolute_acquisition_deadline() {
    let root = tempfile::tempdir().unwrap();
    let first = path_in(root.path(), "old", "first.db3");
    let second = first.with_file_name("second.db3");
    let next = first.with_file_name("cached.db3");
    let repository = DatabaseRepository::with_retire_wait(MULTI_PREDECESSOR_BUDGET);
    let (first_key, _, first_held) = held_handle(&repository, &first);
    let (second_key, _, second_held) = held_handle(&repository, &second);
    drop(repository.entry(&test_target(&next), None).unwrap());
    force_lru(&repository, &first_key, root.path(), "churn-a");
    force_lru(&repository, &second_key, root.path(), "churn-b");
    assert_retained(&repository, &first_key);
    assert_retained(&repository, &second_key);
    let (waiting, waited) = signal();
    let (drained, drain_signal) = signal();
    let acquisition_started = Arc::new(std::sync::OnceLock::<Instant>::new());
    let hook_started = Arc::clone(&acquisition_started);
    let _hooks = configure_test_hooks(&next, |hooks| {
        let mut first_held = Some(first_held);
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
            if let Some(first_held) = first_held.take() {
                let release_at = *hook_started.get().expect("acquisition start was not set")
                    + FIRST_PREDECESSOR_RELEASE_DELAY;
                let delay = release_at.saturating_duration_since(Instant::now());
                if !delay.is_zero() {
                    std::thread::sleep(delay);
                }
                // Release before waiting, independently of the test thread's wakeup.
                // The second predecessor stays held so refreshing its budget is visible.
                drop(first_held);
            }
        }));
        hooks.predecessor_drained = Some(Box::new(move || {
            drained.send(()).unwrap();
        }));
    });
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let next = &next;
        let started = Instant::now();
        acquisition_started.set(started).unwrap();
        scope.spawn(move || {
            let outcome = repository
                .initialization_connection(&test_target(next), None)
                .map(|_| ());
            let elapsed = started.elapsed();
            done.send((outcome, elapsed)).unwrap();
        });
        waited
            .recv_timeout(SIGNAL_TIMEOUT)
            .expect("predecessor-wait boundary was not reached");
        drain_signal
            .recv_timeout(SIGNAL_TIMEOUT)
            .expect("first-predecessor drain boundary was not reached");
        let (outcome, elapsed) = result.recv_timeout(COMPLETION_BOUND).unwrap();
        let error = outcome.unwrap_err();
        assert!(matches!(error, Error::Conflict(_)));
        assert!(
            elapsed < MULTI_PREDECESSOR_COMPLETION_BOUND,
            "each predecessor received a fresh retirement budget: {:?}",
            elapsed
        );
        assert_retained(repository, &second_key);
        eprintln!(
            "multiple predecessor acquisition completed in {:?} with one {:?} budget",
            elapsed, MULTI_PREDECESSOR_BUDGET
        );
        drop(second_held);
    });
    drop(
        repository
            .initialization_connection(&test_target(&next), None)
            .unwrap(),
    );
}

#[cfg(unix)]
fn replacement_case(boundary: &str, spelling_alias: bool) {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "GameCase.db3");
    let alias = path.with_file_name("gamecase.db3");
    std::fs::File::create(&path).unwrap();
    if spelling_alias {
        match std::fs::metadata(&alias) {
            Ok(_) => assert_eq!(
                test_target(&path).identity(),
                test_target(&alias).identity()
            ),
            Err(_) => {
                eprintln!("SKIP spelling alias witness: filesystem does not accept GameCase.db3 as gamecase.db3");
                return;
            }
        }
    }
    let repository = DatabaseRepository::default();
    let (key, gate, mut held) = held_handle(&repository, &path);
    held.batch_execute("PRAGMA journal_mode=DELETE; CREATE TABLE Predecessor (value INTEGER); INSERT INTO Predecessor VALUES (1);").unwrap();
    let wal = path.with_file_name("GameCase.db3-wal");
    let shm = path.with_file_name("GameCase.db3-shm");
    assert!(!wal.exists() && !shm.exists());
    let replacement = path.with_file_name("replacement.db3");
    let mut seed = SqliteConnection::establish(replacement.to_str().unwrap()).unwrap();
    seed.batch_execute(
        "CREATE TABLE Successor (value INTEGER); INSERT INTO Successor VALUES (42);",
    )
    .unwrap();
    drop(seed);
    std::fs::rename(&replacement, &path).unwrap();
    let successor = if spelling_alias { &alias } else { &path };
    let target = test_target(successor);
    assert_ne!(key.identity, target.identity());
    // This replacement pool exists before the predecessor becomes LRU-evicted.
    drop(repository.entry(&target, None).unwrap());
    force_lru(&repository, &key, root.path(), "churn");
    let (waiting, waited) = signal();
    let (establishing, established) = signal();
    let _hooks = configure_test_hooks(successor.parent().unwrap(), |hooks| {
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }));
        hooks.worker_before_establish = Some(Box::new(move || {
            establishing.send(()).unwrap();
        }));
    });
    std::thread::scope(|scope| {
        let (done, result) = mpsc::channel();
        let repository = &repository;
        let target = &target;
        let gate = &gate;
        let wal = &wal;
        let shm = &shm;
        scope.spawn(move || {
            let result = match boundary {
                "revision" => repository
                    .read_revision(target, &CancellationToken::new())
                    .map(|_| ()),
                "delete" => repository.delete_exclusive_cancellable(
                    target,
                    &CancellationToken::new(),
                    || {
                        assert_eq!(
                            gate.snapshot().outstanding,
                            0,
                            "unlink ran before predecessor SQLite close"
                        );
                        Ok(())
                    },
                ),
                _ => {
                    let mut connection =
                        repository.initialization_connection(target, None).unwrap();
                    assert_eq!(
                        gate.snapshot().outstanding,
                        0,
                        "successor WAL opened before predecessor SQLite close"
                    );
                    connection
                        .batch_execute(
                            "PRAGMA wal_autocheckpoint=0; INSERT INTO Successor VALUES (43);",
                        )
                        .unwrap();
                    assert!(
                        wal.exists() && shm.exists(),
                        "successor sidecars must remain intact"
                    );
                    assert_eq!(
                        sql_query("SELECT COUNT(*) AS count FROM Successor")
                            .get_result::<CountRow>(&mut *connection)
                            .unwrap()
                            .count,
                        2,
                        "successor remains queryable after final predecessor close"
                    );
                    Ok(())
                }
            };
            done.send(result).unwrap();
        });
        reached(&waited);
        assert!(
            result.try_recv().is_err(),
            "replacement boundary crossed a live predecessor"
        );
        assert!(
            established.try_recv().is_err(),
            "replacement worker established SQLite before predecessor close"
        );
        drop(held);
        result.recv_timeout(SIGNAL_TIMEOUT).unwrap().unwrap();
    });
}

#[cfg(unix)]
#[test]
fn cached_same_path_replacement_waits_and_preserves_successor_wal() {
    replacement_case("cached", false);
}

#[cfg(unix)]
#[test]
fn predecessor_final_wal_close_precedes_successor_sidecars_and_queries() {
    let root = tempfile::tempdir().unwrap();
    let path = path_in(root.path(), "old", "wal.db3");
    let repository = DatabaseRepository::default();
    let (key, gate, mut held) = held_handle(&repository, &path);
    held.batch_execute("PRAGMA wal_autocheckpoint=0; CREATE TABLE Lifetime (value INTEGER); INSERT INTO Lifetime VALUES (1);").unwrap();
    let wal = path.with_file_name("wal.db3-wal");
    let shm = path.with_file_name("wal.db3-shm");
    assert!(wal.exists() && shm.exists());
    force_lru(&repository, &key, root.path(), "churn");
    let (waiting, waited) = signal();
    let (before_open, open_signal) = signal();
    let (resume, resumed) = signal();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.predecessor_wait = Some(Box::new(move || {
            waiting.send(()).unwrap();
        }));
        hooks.worker_before_establish = Some(pause(before_open, resumed));
    });
    std::thread::scope(|scope| {
        let repository = &repository;
        let path = &path;
        let wal = &wal;
        let shm = &shm;
        let gate = &gate;
        let (done, result) = mpsc::channel();
        scope.spawn(move || {
            let mut connection = repository
                .initialization_connection(&test_target(path), None)
                .unwrap();
            assert_eq!(gate.snapshot().outstanding, 0);
            connection
                .batch_execute("PRAGMA wal_autocheckpoint=0; INSERT INTO Lifetime VALUES (2);")
                .unwrap();
            assert!(
                wal.exists() && shm.exists(),
                "successor WAL and SHM must survive predecessor teardown"
            );
            assert_eq!(
                sql_query("SELECT COUNT(*) AS count FROM Lifetime")
                    .get_result::<CountRow>(&mut *connection)
                    .unwrap()
                    .count,
                2
            );
            done.send(()).unwrap();
        });
        reached(&waited);
        assert!(open_signal.try_recv().is_err());
        drop(held);
        reached(&open_signal);
        assert!(
            !wal.exists() && !shm.exists(),
            "predecessor's final close must remove its sidecars before the successor opens"
        );
        resume.send(()).unwrap();
        reached(&result);
    });
}

#[cfg(unix)]
#[test]
fn spelling_alias_replacement_cached_acquisition_waits() {
    replacement_case("cached", true);
}

#[cfg(unix)]
#[test]
fn spelling_alias_replacement_revision_waits() {
    replacement_case("revision", true);
}

#[cfg(unix)]
#[test]
fn spelling_alias_replacement_delete_waits() {
    replacement_case("delete", true);
}
