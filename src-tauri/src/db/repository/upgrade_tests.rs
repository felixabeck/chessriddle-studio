use super::*;
use crate::db::{blocking_database_case, get_db_info_blocking, DatabaseInfoResult};
use crate::infra::path_authority::DatabaseHandle;
use std::sync::atomic::{AtomicUsize, Ordering};
use tauri::Manager;

struct Case {
    _directory: tempfile::TempDir,
    app: tauri::AppHandle<tauri::test::MockRuntime>,
    handle: DatabaseHandle,
    path: PathBuf,
}

impl Case {
    fn new(old: bool) -> Self {
        if old {
            return Self::with_schema(
                &migrations::pre_game_count_schema(),
                migrations::PRE_GAME_COUNT_DATABASE_VERSION,
            );
        }
        let (directory, app, handle, path) = blocking_database_case();
        Self {
            _directory: directory,
            app,
            handle,
            path,
        }
    }

    fn with_schema(schema: &str, version: &str) -> Self {
        let (directory, app, handle, path) = super::super::arbitrary_database_case(b"");
        let connection = rusqlite::Connection::open(&path).unwrap();
        connection.execute_batch(schema).unwrap();
        connection
            .execute(
                "INSERT INTO Info (Name, Value) VALUES ('Version', ?)",
                [version],
            )
            .unwrap();
        Self {
            _directory: directory,
            app,
            handle,
            path,
        }
    }

    fn repository(&self) -> Arc<DatabaseRepository> {
        Arc::clone(&self.app.state::<crate::AppState>().database_repository)
    }

    fn info(&self) -> DatabaseInfoResult {
        let state = self.app.state::<crate::AppState>();
        get_db_info_blocking(
            &state.pgn_path_authority,
            &state.database_repository,
            self.handle.clone(),
        )
        .unwrap()
        .info
    }

    fn job(&self) -> Arc<UpgradeJob> {
        let repository = self.repository();
        let (_, entry, _) = repository.entry(&test_target(&self.path), None).unwrap();
        let state = entry.upgrade.lock();
        Arc::clone(&state.as_ref().unwrap().job)
    }

    fn version(&self) -> String {
        rusqlite::Connection::open(&self.path)
            .unwrap()
            .query_row("SELECT Value FROM Info WHERE Name='Version'", [], |row| {
                row.get(0)
            })
            .unwrap()
    }
}

struct Hold {
    released: Arc<(ParkingMutex<bool>, ParkingCondvar)>,
    entered: std::sync::mpsc::Receiver<()>,
    calls: Arc<AtomicUsize>,
}

impl Hold {
    fn install(repository: &DatabaseRepository, failure: bool) -> Self {
        Self::install_at(repository, failure, false)
    }

    fn after_first_write(repository: &DatabaseRepository) -> Self {
        Self::install_at(repository, false, true)
    }

    fn install_at(repository: &DatabaseRepository, failure: bool, after_write: bool) -> Self {
        let released = Arc::new((ParkingMutex::new(false), ParkingCondvar::new()));
        let held = Arc::clone(&released);
        let (send, entered) = std::sync::mpsc::channel();
        let calls = Arc::new(AtomicUsize::new(0));
        let seen = Arc::clone(&calls);
        let hook: UpgradeTestHook = Arc::new(move |_, token| {
            seen.fetch_add(1, Ordering::SeqCst);
            send.send(()).unwrap();
            let (lock, changed) = &*held;
            let mut released = lock.lock();
            while !*released && !token.is_cancelled() {
                changed.wait_for(&mut released, Duration::from_millis(10));
            }
            super::super::cancellation_check(token)?;
            if failure {
                return Err(Error::InvalidInput(
                    "injected permanent upgrade failure".into(),
                ));
            }
            Ok(())
        });
        if after_write {
            *repository.upgrade_after_write_test_hook.lock() = Some(hook);
        } else {
            *repository.upgrade_test_hook.lock() = Some(hook);
        }
        Self {
            released,
            entered,
            calls,
        }
    }

    fn entered(&self) {
        self.entered.recv_timeout(Duration::from_secs(5)).unwrap();
    }

    fn release(&self) {
        *self.released.0.lock() = true;
        self.released.1.notify_all();
    }
}

impl Drop for Hold {
    fn drop(&mut self) {
        self.release();
    }
}

fn until(mut predicate: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !predicate() {
        assert!(Instant::now() < deadline, "upgrade checkpoint timed out");
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn an_upgrading_database_reports_its_title_on_every_read() {
    for title in [Some("Club games"), None] {
        let case = Case::new(true);
        if let Some(title) = title {
            rusqlite::Connection::open(&case.path)
                .unwrap()
                .execute(
                    "INSERT INTO Info (Name, Value) VALUES ('Title', ?)",
                    [title],
                )
                .unwrap();
        }
        let repository = case.repository();
        let hold = Hold::install(&repository, false);
        // The first read admits the upgrade; the second finds it running.
        for _ in 0..2 {
            match case.info() {
                DatabaseInfoResult::Upgrading {
                    title: reported, ..
                } => assert_eq!(reported.as_deref(), title),
                _ => panic!("expected an upgrading database"),
            }
        }
        hold.entered();
        let job = case.job();
        hold.release();
        job.wait(None).unwrap();
    }
}

#[test]
fn an_unreadable_title_does_not_keep_an_upgrade_from_being_admitted() {
    let case = Case::new(true);
    rusqlite::Connection::open(&case.path)
        .unwrap()
        .execute_batch("DROP TABLE Info")
        .unwrap();
    let repository = case.repository();
    let hold = Hold::install(&repository, false);
    assert!(matches!(
        case.info(),
        DatabaseInfoResult::Upgrading { title: None, .. }
    ));
    hold.entered();
    let job = case.job();
    hold.release();
    // The upgrade itself reports what is wrong with the file.
    assert!(job.wait(None).is_err());
}

#[test]
fn upgrade_owner_interrupts_a_running_sqlite_statement() {
    let case = Case::new(true);
    let repository = case.repository();
    let (entered, running) = std::sync::mpsc::channel();
    *repository.upgrade_test_hook.lock() = Some(Arc::new(move |connection, _| {
        entered.send(()).unwrap();
        // This hook never polls the token. Only the worker's SQLite wrapper can stop it.
        sql_query("WITH RECURSIVE numbers(n) AS (VALUES(0) UNION ALL SELECT n+1 FROM numbers WHERE n<100000000) SELECT COUNT(*) AS count FROM numbers")
                .get_result::<CountRow>(connection)?;
        Ok(())
    }));
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    running.recv_timeout(Duration::from_secs(5)).unwrap();
    let job = case.job();
    let token = job.cancellation.clone();
    let canceller = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(50));
        token.cancel();
    });
    let started = Instant::now();
    let error = job.wait(None).unwrap_err();
    canceller.join().unwrap();
    assert_eq!(error.category(), crate::error::ErrorCategory::Cancellation);
    assert_eq!(case.version(), "2.1.0");
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "running SQLite cancellation took {:?}",
        started.elapsed()
    );
}

fn count_upgrade_calls(repository: &DatabaseRepository) -> Arc<AtomicUsize> {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&calls);
    *repository.upgrade_test_hook.lock() = Some(Arc::new(move |_, _| {
        seen.fetch_add(1, Ordering::SeqCst);
        Ok(())
    }));
    calls
}

#[test]
fn version_2_2_background_upgrade_populates_event_game_count() {
    let case = Case::with_schema(
        &migrations::pre_event_summary_schema(),
        migrations::PRE_EVENT_SUMMARY_DATABASE_VERSION,
    );
    rusqlite::Connection::open(&case.path)
        .unwrap()
        .execute_batch(
            "INSERT INTO Events(ID, Name) VALUES(1, 'Event');
                 INSERT INTO Games(EventID) VALUES(1);",
        )
        .unwrap();
    let repository = case.repository();
    let hold = Hold::install(&repository, false);
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    hold.entered();
    let job = case.job();
    assert_eq!(case.version(), "2.2.0");
    hold.release();
    until(|| job.outcome.lock().is_some());
    job.wait(None).unwrap();
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
    assert_eq!(case.version(), migrations::CURRENT_DATABASE_VERSION);
    assert_eq!(
        rusqlite::Connection::open(&case.path)
            .unwrap()
            .query_row("SELECT GameCount FROM Events WHERE ID=1", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn convert_pgn_upgrades_version_2_1_through_owner_before_import() {
    let case = Case::new(true);
    let repository = case.repository();
    let calls = count_upgrade_calls(&repository);
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events!(crate::db::ConvertProgress))
        .mount_events(&case.app);
    let source = case._directory.path().join("upgrade-import.pgn");
    std::fs::write(
        &source,
        "[White \"Player\"]\n[Black \"Opponent\"]\n\n1. e4 e5 *\n",
    )
    .unwrap();
    let file = crate::db::grant_pgn_file(
        &case.app,
        &source,
        "upgrade-import.pgn",
        vec![crate::infra::path_authority::PathOperation::ReadPgn],
    );
    let state = case.app.state::<crate::AppState>();
    crate::db::convert_pgn_blocking(
        &state.pgn_path_authority,
        &repository,
        &state.search_cache,
        vec![file],
        case.handle.clone(),
        None,
        case.app.clone(),
        "Imported".into(),
        None,
        "upgrade-import".into(),
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(case.version(), migrations::CURRENT_DATABASE_VERSION);
    let raw = rusqlite::Connection::open(&case.path).unwrap();
    assert_eq!(
        raw.query_row("SELECT COUNT(*) FROM Games", [], |row| row.get::<_, i64>(0))
            .unwrap(),
        1
    );
    assert_eq!(
        raw.query_row("SELECT SUM(GameCount) FROM Players", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
}

#[test]
fn account_sync_cursor_upgrades_version_2_1_through_owner_before_read() {
    let case = Case::new(true);
    let repository = case.repository();
    let calls = count_upgrade_calls(&repository);
    rusqlite::Connection::open(&case.path)
        .unwrap()
        .execute_batch("INSERT INTO Info VALUES('AccountSyncCursor','123456789');")
        .unwrap();
    let state = case.app.state::<crate::AppState>();
    let cursor = crate::db::account_sync_cursor_blocking(
        &state.pgn_path_authority,
        &repository,
        &case.handle,
        &CancellationToken::new(),
    )
    .unwrap();
    assert_eq!(cursor, Some(123456789));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(case.version(), migrations::CURRENT_DATABASE_VERSION);
}

#[test]
fn retirement_during_a_schema_probe_refuses_late_upgrade_admission() {
    let case = Case::new(true);
    let repository = case.repository();
    let target = test_target(&case.path);
    let (_, entry, _) = repository.entry(&target, None).unwrap();
    let hold = Hold::install(&repository, false);
    let (entered, probing) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    let released = ParkingMutex::new(released);
    *repository.schema_probe_test_hook.lock() = Some(Arc::new(move || {
        entered.send(()).unwrap();
        let _ = released.lock().recv_timeout(Duration::from_secs(5));
    }));
    let reader = {
        let repository = Arc::clone(&repository);
        let path = case.path.clone();
        std::thread::spawn(move || {
            repository
                .schema_access(&test_target(&path), None)
                .map(|_| ())
        })
    };
    probing.recv_timeout(Duration::from_secs(5)).unwrap();
    let deletion = {
        let repository = Arc::clone(&repository);
        let path = case.path.clone();
        std::thread::spawn(move || repository.close_and_invalidate(&test_target(&path)))
    };
    until(|| entry.leases.snapshot().closed);
    release.send(()).unwrap();
    let result = reader.join().unwrap();
    // Also release an incorrectly admitted owner so a failing regression never strands deletion.
    if let Some(record) = entry.upgrade.lock().as_ref() {
        record.job.cancellation.cancel();
    }
    hold.release();
    deletion.join().unwrap().unwrap();
    assert!(
        matches!(result, Err(Error::Conflict(message)) if message == "database is being replaced or deleted")
    );
    assert_eq!(hold.calls.load(Ordering::SeqCst), 0);
    assert_eq!(case.version(), "2.1.0");
}

#[test]
fn validated_connections_skip_schema_probes_and_reprobe_changed_files() {
    let case = Case::new(false);
    let repository = case.repository();
    let target = test_target(&case.path);
    drop(repository.connection(&target, None).unwrap());
    let (_, entry, before) = repository.entry(&target, None).unwrap();
    assert_eq!(entry.schema_probe_count.load(Ordering::SeqCst), 1);
    std::thread::scope(|scope| {
        // Only fail a genuine stall, a green run never waits for this bound.
        const CONNECT_TIMEOUT: Duration = Duration::from_secs(30);
        let (entered, connected) = std::sync::mpsc::channel();
        let mut releases = Vec::new();
        let mut readers = Vec::new();
        let started = Instant::now();
        for index in 0..4 {
            let repository = Arc::clone(&repository);
            let path = case.path.clone();
            let entered = entered.clone();
            let (release, released) = std::sync::mpsc::channel();
            releases.push(release);
            readers.push(scope.spawn(move || {
                let connection = repository.connection(&test_target(&path), None);
                entered
                    .send((index, connection.is_ok(), started.elapsed()))
                    .unwrap();
                let _ = released.recv();
                connection.map(|_| ())
            }));
        }
        let deadline = started + CONNECT_TIMEOUT;
        let mut outcomes = Vec::new();
        for _ in 0..4 {
            match connected.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(outcome) => outcomes.push(outcome),
                Err(_) => break,
            }
        }
        for release in releases {
            let _ = release.send(());
        }
        let results: Vec<_> = readers
            .into_iter()
            .map(|reader| reader.join().unwrap())
            .collect();
        assert!(
                outcomes.len() == 4 && outcomes.iter().all(|(_, ok, _)| *ok),
                "all validated readers must connect while their siblings still hold connections: received {outcomes:?}, missing {} readers",
                4 - outcomes.len()
            );
        for result in results {
            result.unwrap();
        }
    });
    assert_eq!(
        entry.schema_probe_count.load(Ordering::SeqCst),
        1,
        "validated reads must not open a schema-probe connection"
    );
    let mut writer = repository.initialization_connection(&target, None).unwrap();
    sql_query("INSERT OR REPLACE INTO Info(Name,Value) VALUES('Title',?)")
        .bind::<Text, _>("changed".repeat(4096))
        .execute(&mut *writer)
        .unwrap();
    writer
        .batch_execute("PRAGMA wal_checkpoint(TRUNCATE)")
        .unwrap();
    drop(writer);
    assert!(
        target.probe_current().unwrap().length > before.length,
        "the fixture must change the cached file identity"
    );
    drop(repository.connection(&target, None).unwrap());
    assert_eq!(
        entry.schema_probe_count.load(Ordering::SeqCst),
        2,
        "changed files must be re-probed"
    );
}

#[test]
fn slow_schema_probes_do_not_hold_the_upgrade_admission_lock() {
    let case = Case::new(false);
    let repository = case.repository();
    let entered = Arc::new((ParkingMutex::new(0usize), ParkingCondvar::new()));
    let timed_out = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let held = Arc::clone(&entered);
    let failed = Arc::clone(&timed_out);
    *repository.schema_probe_test_hook.lock() = Some(Arc::new(move || {
        let (lock, changed) = &*held;
        let mut count = lock.lock();
        *count += 1;
        changed.notify_all();
        let deadline = Instant::now() + Duration::from_secs(2);
        while *count < 2 {
            if Instant::now() >= deadline {
                failed.store(true, Ordering::SeqCst);
                break;
            }
            changed.wait_for(
                &mut count,
                deadline.saturating_duration_since(Instant::now()),
            );
        }
    }));
    std::thread::scope(|scope| {
        let readers: Vec<_> = (0..2)
            .map(|_| {
                let repository = Arc::clone(&repository);
                let path = case.path.clone();
                scope.spawn(move || repository.connection(&test_target(&path), None).map(|_| ()))
            })
            .collect();
        for reader in readers {
            reader.join().unwrap().unwrap();
        }
    });
    assert_eq!(*entered.0.lock(), 2);
    assert!(
        !timed_out.load(Ordering::SeqCst),
        "a schema probe must not exclude another probe through the admission lock"
    );
}

#[test]
fn simultaneous_initial_metadata_admissions_and_connection_start_one_upgrade() {
    let case = Case::new(true);
    let repository = case.repository();
    let hold = Hold::install(&repository, false);
    let start = Arc::new(std::sync::Barrier::new(4));
    let metadata: Vec<_> = (0..2)
        .map(|_| {
            let start = Arc::clone(&start);
            let repository = Arc::clone(&repository);
            let authority = case
                .app
                .state::<crate::AppState>()
                .pgn_path_authority
                .clone();
            let handle = case.handle.clone();
            std::thread::spawn(move || {
                start.wait();
                get_db_info_blocking(&authority, &repository, handle).map(|metadata| metadata.info)
            })
        })
        .collect();
    let waiter = {
        let start = Arc::clone(&start);
        let repository = Arc::clone(&repository);
        let path = case.path.clone();
        std::thread::spawn(move || {
            start.wait();
            repository.connection(&test_target(&path), None).map(|_| ())
        })
    };
    start.wait();
    for metadata in metadata {
        assert!(matches!(
            metadata.join().unwrap().unwrap(),
            DatabaseInfoResult::Upgrading { .. }
        ));
    }
    hold.entered();
    let job = case.job();
    until(|| job.waiters.load(Ordering::SeqCst) == 1);
    assert_eq!(hold.calls.load(Ordering::SeqCst), 1);
    assert!(!waiter.is_finished());
    hold.release();
    waiter.join().unwrap().unwrap();
    assert_eq!(hold.calls.load(Ordering::SeqCst), 1);
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
}

#[test]
fn real_pool_customization_busy_is_shared_and_marks_the_renderer_payload() {
    let case = Case::new(false);
    let raw = rusqlite::Connection::open(&case.path).unwrap();
    assert_eq!(
        raw.pragma_query_value(None, "journal_mode", |row| row.get::<_, String>(0))
            .unwrap(),
        "delete"
    );
    raw.execute_batch("BEGIN IMMEDIATE; UPDATE Info SET Value=Value WHERE Name='Version';")
        .unwrap();
    // The production customizer installs a 30 s busy timeout. Keep acquisition open long
    // enough to observe its actual query failure rather than a generic pool timeout.
    let repository = DatabaseRepository {
        pool_connection_timeout: Duration::from_secs(35),
        ..DatabaseRepository::with_operations(Default::default())
    };
    let target = test_target(&case.path);
    let error = repository
        .initialization_connection(&target, None)
        .err()
        .expect("foreign writer must refuse the pool's WAL customization");
    let Error::Shared(cause) = &error else {
        panic!("customization failure must survive acquisition as Error::Shared: {error:?}");
    };
    assert!(matches!(cause.as_ref(), Error::Diesel(_)));
    assert!(cause.diagnostic().contains("database is locked"));
    let (_, entry, _) = repository.entry(&target, None).unwrap();
    let cached = entry.pool_wake.failure.lock().latest.clone().unwrap();
    assert!(
        !cached.native_open,
        "failure must come from customization after establishment"
    );
    assert!(Arc::ptr_eq(&cached.error, cause));
    assert_eq!(serde_json::to_value(&error).unwrap()["databaseBusy"], true);
    raw.execute_batch("ROLLBACK").unwrap();
    repository.close_and_invalidate(&target).unwrap();
}

#[test]
fn overlapping_metadata_connection_and_mutation_join_one_immediate_upgrade() {
    let case = Case::new(true);
    let repository = case.repository();
    let hold = Hold::install(&repository, false);
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    hold.entered();
    let job = case.job();
    let started = Instant::now();
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    assert!(started.elapsed() < Duration::from_secs(1));
    // This runs before the owner's first statement. Only BEGIN IMMEDIATE can exclude it.
    let raw = rusqlite::Connection::open(&case.path).unwrap();
    raw.busy_timeout(Duration::ZERO).unwrap();
    assert!(
        matches!(raw.execute_batch("BEGIN IMMEDIATE"), Err(rusqlite::Error::SqliteFailure(error, _)) if error.code == rusqlite::ErrorCode::DatabaseBusy)
    );
    let reader_path = case.path.clone();
    let reader_repository = Arc::clone(&repository);
    let reader = std::thread::spawn(move || {
        reader_repository
            .connection(&test_target(&reader_path), None)
            .map(|_| ())
    });
    let mutation_repository = Arc::clone(&repository);
    let authority = case
        .app
        .state::<crate::AppState>()
        .pgn_path_authority
        .clone();
    let handle = case.handle.clone();
    let path = case.path.clone();
    let mutation = std::thread::spawn(move || {
        super::super::with_validated_mutation(
            &mutation_repository,
            &crate::SearchCache::default(),
            &test_target(&path),
            &CancellationToken::new(),
            &authority,
            &handle,
            |connection| {
                connection.batch_execute("INSERT INTO Info VALUES('UpgradeMutation','done')")?;
                Ok(())
            },
        )
    });
    until(|| job.waiters.load(Ordering::SeqCst) == 2);
    assert!(!reader.is_finished());
    assert!(!mutation.is_finished());
    hold.release();
    reader.join().unwrap().unwrap();
    mutation.join().unwrap().unwrap();
    assert_eq!(hold.calls.load(Ordering::SeqCst), 1);
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
    assert_eq!(case.version(), migrations::CURRENT_DATABASE_VERSION);
    let raw = rusqlite::Connection::open(&case.path).unwrap();
    assert_eq!(
        raw.query_row(
            "SELECT Value FROM Info WHERE Name='UpgradeMutation'",
            [],
            |row| row.get::<_, String>(0)
        )
        .unwrap(),
        "done"
    );
}

#[test]
fn shutdown_cancels_rolls_back_and_a_later_owner_upgrades() {
    let case = Case::new(true);
    let repository = case.repository();
    let hold = Hold::after_first_write(&repository);
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    hold.entered();
    let job = case.job();
    case.app
        .state::<crate::AppState>()
        .operations
        .seal_and_request_cancellation()
        .unwrap();
    assert!(
        matches!(job.wait(None), Err(error) if error.category() == crate::error::ErrorCategory::Cancellation)
    );
    assert_eq!(case.version(), "2.1.0");
    let raw = rusqlite::Connection::open(&case.path).unwrap();
    assert_eq!(
        raw.query_row(
            "SELECT COUNT(*) FROM pragma_table_info('Players') WHERE name='GameCount'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0,
        "rollback must remove the column written by the migration"
    );
    drop(raw);
    assert!(case
        .app
        .state::<crate::AppState>()
        .operations
        .wait_for_drain(Duration::from_secs(5))
        .unwrap());
    drop(repository);
    // A restart supplies a fresh application owner and retries the unchanged old schema.
    let restarted = DatabaseRepository::with_operations(Default::default());
    restarted
        .connection(&test_target(&case.path), None)
        .unwrap();
    assert_eq!(case.version(), migrations::CURRENT_DATABASE_VERSION);
}

#[test]
fn deletion_cancels_the_owner_before_draining_and_allows_a_later_upgrade() {
    let case = Case::new(true);
    let repository = case.repository();
    let hold = Hold::after_first_write(&repository);
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    hold.entered();
    let job = case.job();
    repository
        .delete_exclusive_cancellable(&test_target(&case.path), &CancellationToken::new(), || {
            Ok(())
        })
        .unwrap();
    assert!(
        matches!(job.wait(None), Err(error) if error.category() == crate::error::ErrorCategory::Cancellation)
    );
    assert_eq!(case.version(), "2.1.0");
    *repository.upgrade_test_hook.lock() = None;
    *repository.upgrade_after_write_test_hook.lock() = None;
    repository
        .connection(&test_target(&case.path), None)
        .unwrap();
    assert_eq!(case.version(), migrations::CURRENT_DATABASE_VERSION);
}

#[test]
fn permanent_failure_is_retained_for_metadata_and_three_joined_waiters() {
    let case = Case::new(true);
    let repository = case.repository();
    let hold = Hold::install(&repository, true);
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    hold.entered();
    let job = case.job();
    let readers: Vec<_> = (0..3)
        .map(|_| {
            let repository = Arc::clone(&repository);
            let path = case.path.clone();
            std::thread::spawn(move || repository.connection(&test_target(&path), None).map(|_| ()))
        })
        .collect();
    until(|| job.waiters.load(Ordering::SeqCst) == 3);
    hold.release();
    for reader in readers {
        let error = reader.join().unwrap().unwrap_err();
        assert_eq!(
            error.to_string(),
            "Invalid input: injected permanent upgrade failure"
        );
    }
    for _ in 0..2 {
        assert!(
            matches!(case.info(), DatabaseInfoResult::UpgradeFailed { message, .. } if message.contains("injected permanent upgrade failure"))
        );
        assert!(
            matches!(
                case.info(),
                DatabaseInfoResult::UpgradeFailed {
                    reason: crate::db::DatabaseUpgradeFailureReason::Other,
                    ..
                }
            ),
            "non-disk upgrade failures must report reason Other"
        );
    }
    assert!(
        matches!(repository.connection(&test_target(&case.path), None), Err(error) if error.to_string().contains("injected permanent upgrade failure"))
    );
    assert_eq!(hold.calls.load(Ordering::SeqCst), 1);
    assert_eq!(case.version(), "2.1.0");
}

#[test]
fn cancelling_a_waiter_leaves_the_shared_owner_running() {
    let case = Case::new(true);
    let repository = case.repository();
    let hold = Hold::install(&repository, false);
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    hold.entered();
    let job = case.job();
    let token = CancellationToken::new();
    let waiter_token = token.clone();
    let path = case.path.clone();
    let waiter_repository = Arc::clone(&repository);
    let waiter = std::thread::spawn(move || {
        waiter_repository
            .connection(&test_target(&path), Some(&waiter_token))
            .map(|_| ())
    });
    until(|| job.waiters.load(Ordering::SeqCst) == 1);
    token.cancel();
    assert!(matches!(waiter.join().unwrap(), Err(Error::Cancellation)));
    assert!(!job.cancellation.is_cancelled());
    assert!(job.outcome.lock().is_none());
    hold.release();
    job.wait(None).unwrap();
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
}

#[test]
fn metadata_returns_admission_refusal_instead_of_upgrading() {
    let case = Case::new(true);
    case.app
        .state::<crate::AppState>()
        .operations
        .seal_and_request_cancellation()
        .unwrap();
    let state = case.app.state::<crate::AppState>();
    let result = get_db_info_blocking(
        &state.pgn_path_authority,
        &state.database_repository,
        case.handle.clone(),
    );
    assert!(
        matches!(result, Err(Error::Conflict(message)) if message == "native operation admission is sealed")
    );
    assert_eq!(case.version(), "2.1.0");
}

#[test]
fn disk_full_upgrade_failure_has_a_typed_reason_and_safe_message() {
    let case = Case::new(true);
    let repository = case.repository();
    *repository.upgrade_test_hook.lock() = Some(Arc::new(|_, _| {
        Err(Error::Shared(Arc::new(Error::from(
            diesel::result::Error::DatabaseError(
                diesel::result::DatabaseErrorKind::Unknown,
                Box::new("database or disk is full".to_owned()),
            ),
        ))))
    }));
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    assert!(case.job().wait(None).unwrap_err().is_database_disk_full());
    let wire = serde_json::to_value(case.info()).unwrap();
    assert_eq!(wire["status"], "upgrade-failed");
    assert_eq!(wire["reason"], "disk-full");
    assert_eq!(wire["message"], "database failure");
    assert_eq!(case.version(), "2.1.0");
}

#[test]
fn busy_upgrade_is_reported_once_then_a_new_owner_is_admitted() {
    let case = Case::new(true);
    let repository = case.repository();
    let calls = Arc::new(AtomicUsize::new(0));
    let seen = Arc::clone(&calls);
    *repository.upgrade_test_hook.lock() = Some(Arc::new(move |_, _| {
        seen.fetch_add(1, Ordering::SeqCst);
        Err(diesel::result::Error::DatabaseError(
            diesel::result::DatabaseErrorKind::Unknown,
            Box::new("database is locked".to_string()),
        )
        .into())
    }));
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    assert!(case.job().wait(None).unwrap_err().is_database_busy());
    assert!(matches!(case.info(), DatabaseInfoResult::Busy { .. }));
    *repository.upgrade_test_hook.lock() = None;
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    case.job().wait(None).unwrap();
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn current_schema_foreign_exclusive_lock_returns_busy_on_the_short_metadata_timeout() {
    let case = Case::new(false);
    let raw = rusqlite::Connection::open(&case.path).unwrap();
    raw.execute_batch("BEGIN EXCLUSIVE").unwrap();
    let started = Instant::now();
    assert!(matches!(case.info(), DatabaseInfoResult::Busy { .. }));
    // Tells the metadata timeout from the ordinary 30 s one, with room for a loaded runner.
    assert!(started.elapsed() < Duration::from_secs(10));
    raw.execute_batch("ROLLBACK").unwrap();
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
}

#[test]
fn waiting_connection_outlasts_a_foreign_exclusive_lock_longer_than_the_metadata_budget() {
    let case = Case::new(false);
    {
        let raw = rusqlite::Connection::open(&case.path).unwrap();
        let journal_mode: String = raw
            .query_row("PRAGMA journal_mode", [], |row| row.get(0))
            .unwrap();
        assert_eq!(
            journal_mode.to_ascii_lowercase(),
            "delete",
            "EXCLUSIVE locks only block readers outside WAL mode"
        );
    }

    let repository = case.repository();
    let fired = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let holder = Arc::new(ParkingMutex::new(None));
    let hook_fired = Arc::clone(&fired);
    let hook_holder = Arc::clone(&holder);
    let hook_path = case.path.clone();
    *repository.schema_probe_test_hook.lock() = Some(Arc::new(move || {
        if hook_fired.swap(true, Ordering::SeqCst) {
            return;
        }
        let raw = rusqlite::Connection::open(&hook_path).unwrap();
        raw.execute_batch("BEGIN EXCLUSIVE").unwrap();
        let join = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_secs(3));
            let _ = raw.execute_batch("ROLLBACK");
        });
        *hook_holder.lock() = Some(join);
    }));

    let result = repository.connection(&test_target(&case.path), None);
    if let Some(join) = holder.lock().take() {
        join.join().unwrap();
    }
    assert!(fired.load(Ordering::SeqCst));
    result.unwrap();
}

#[test]
fn empty_metadata_still_returns_the_uninitialized_error_without_a_job() {
    let (_dir, app, handle, _path) = super::super::arbitrary_database_case(b"");
    let state = app.state::<crate::AppState>();
    assert!(
        matches!(get_db_info_blocking(&state.pgn_path_authority, &state.database_repository, handle), Err(Error::InvalidInput(message)) if message == "Database has not been initialized yet")
    );
    assert!(state
        .database_repository
        .state
        .lock()
        .unwrap()
        .entries
        .is_empty());
}

#[tokio::test]
async fn upgrade_completes_with_every_awaiting_thread_gateway_permit_held() {
    use crate::infra::blocking::{tests::park_global_gateway_holders, BLOCKING_GATEWAY_PERMITS};
    let case = Case::new(true);
    let (releases, holders) = park_global_gateway_holders(BLOCKING_GATEWAY_PERMITS).await;
    assert!(matches!(case.info(), DatabaseInfoResult::Upgrading { .. }));
    let job = case.job();
    tokio::time::timeout(Duration::from_secs(5), async {
        while job.outcome.lock().is_none() {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("upgrade must run without a gateway permit on this awaiting thread");
    job.wait(None).unwrap();
    assert!(matches!(case.info(), DatabaseInfoResult::Ready(_)));
    drop(releases);
    for holder in holders {
        holder.await.unwrap().unwrap();
    }
}
