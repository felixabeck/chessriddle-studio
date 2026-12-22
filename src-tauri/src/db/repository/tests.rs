use super::*;
use diesel::{connection::SimpleConnection, RunQueryDsl};
use std::{sync::mpsc, time::Duration};

fn assert_repository_state_poison(error: Error) {
    assert!(
        matches!(&error, Error::Conflict(_)),
        "poison must return Conflict"
    );
    assert_eq!(error.category(), crate::error::ErrorCategory::Conflict);
    assert_eq!(
        error.to_string(),
        "Conflict: database repository state poisoned"
    );
    let payload = serde_json::to_value(&error).unwrap();
    assert_eq!(payload["category"], "conflict");
    assert_eq!(
        payload["message"],
        "Conflict: database repository state poisoned"
    );
}

#[test]
fn repository_state_poison_fails_public_operations_closed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let state = Arc::clone(&repository.state);
    assert!(std::thread::spawn(move || {
        let _guard = state.lock().unwrap();
        panic!("deliberate repository state poison");
    })
    .join()
    .is_err());
    assert!(repository.state.is_poisoned());

    assert_repository_state_poison(
        repository
            .connection(&target, None)
            .err()
            .expect("poisoned repository must refuse a connection"),
    );
    let mut called = false;
    let result = repository.with_write_lock_cancellable(&target, &CancellationToken::new(), || {
        called = true;
        Ok(())
    });
    assert_repository_state_poison(result.unwrap_err());
    assert!(
        !called,
        "poisoned repository must refuse the write callback"
    );
}

#[test]
fn entry_state_poison_fails_public_operations_closed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::default();
    let (target, _key, entry) = initialized_target_entry(&repository, &path);
    let poisoned_entry = Arc::clone(&entry);
    assert!(std::thread::spawn(move || {
        let _guard = poisoned_entry.state.lock().unwrap();
        panic!("deliberate entry state poison");
    })
    .join()
    .is_err());
    assert!(entry.state.is_poisoned());
    assert!(!repository.state.is_poisoned());

    assert_repository_state_poison(
        repository
            .connection(&target, None)
            .err()
            .expect("poisoned entry must refuse a connection"),
    );
    let mut called = false;
    let result = repository.with_write_lock_cancellable(&target, &CancellationToken::new(), || {
        called = true;
        Ok(())
    });
    assert_repository_state_poison(result.unwrap_err());
    assert!(!called, "poisoned entry must refuse the write callback");
}

#[derive(diesel::QueryableByName)]
struct TestText {
    #[diesel(sql_type = diesel::sql_types::Text)]
    value: String,
}

#[cfg(unix)]
#[test]
fn read_only_open_failure_sanitizes_payload_and_logs_native_cause() {
    const NATIVE_CAUSE: &str = "Unable to open the database file";
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("private-puzzles.db3");
    std::fs::write(&path, b"").unwrap();
    let target = test_target(&path);
    // The read reuses this live binding, whose next leaf open fails natively.
    let bound = BoundDatabase::acquire(&target).unwrap();
    bound.fail_next_leaf_fstat_with(libc::EIO).unwrap();
    let capture = crate::error::LogCaptureScope::start();

    let error = DatabaseRepository::default()
        .leased_read_only_connection(&target, &CancellationToken::new())
        .err()
        .expect("the injected native failure must reach the caller");

    assert!(
        matches!(&error, Error::Io(source) if source.kind() == std::io::ErrorKind::Other),
        "{error:?}"
    );
    assert!(
        error.diagnostic().contains(NATIVE_CAUSE),
        "{}",
        error.diagnostic()
    );
    let payload = serde_json::to_value(&error).unwrap();
    assert_eq!(payload["category"], "io");
    assert_eq!(payload["message"], "I/O failure");
    assert!(capture.records().iter().any(|record| {
        record.level == log::Level::Warn && record.message.contains(NATIVE_CAUSE)
    }));
}

#[test]
fn aliases_share_one_pool_and_revision_sequence() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let alias = directory.path().join(".").join("database.db3");
    let repository = DatabaseRepository::default();

    let mut connection = repository
        .initialization_connection(&test_target(&path), None)
        .unwrap();
    assert!(!repository.is_building(&test_target(&path)).unwrap());
    migrations::prepare_database(&mut connection, "title", "description").unwrap();
    drop(connection);
    repository
        .mark_schema_validated(&test_target(&path))
        .unwrap();
    repository.connection(&test_target(&alias), None).unwrap();

    assert_eq!(repository.state.lock().unwrap().entries.len(), 1);
    let mut revision_connection = repository
        .initialization_connection(&test_target(&alias), None)
        .unwrap();
    assert_eq!(read_data_revision(&mut revision_connection).unwrap(), 0);
    revision_connection
        .transaction::<_, Error, _>(|db| {
            crate::db::bump_revision_in_transaction(db, &alias, &CancellationToken::new(), |_| {
                Ok(())
            })
        })
        .unwrap();
    assert_eq!(read_data_revision(&mut revision_connection).unwrap(), 1);
}

#[cfg(unix)]
#[test]
fn bump_hook_matches_a_canonical_scope_for_a_raw_alias_path() {
    use diesel::connection::SimpleConnection;

    let directory = tempfile::tempdir().unwrap();
    let real_parent = directory.path().join("real");
    std::fs::create_dir(&real_parent).unwrap();
    let linked_parent = directory.path().join("linked");
    std::os::unix::fs::symlink(&real_parent, &linked_parent).unwrap();
    let raw_alias = linked_parent.join("database.db3");
    let scoped_target = test_target(&raw_alias);
    let canonical_scope = scoped_target.path().to_path_buf();
    let mut connection = SqliteConnection::establish(canonical_scope.to_str().unwrap()).unwrap();
    connection
        .batch_execute(
            "CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);\
                 INSERT INTO Info (Name, Value) VALUES ('DataRevision', '0');",
        )
        .unwrap();
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed = Arc::clone(&calls);
    let _hooks = configure_test_hooks(&canonical_scope, move |hooks| {
        hooks.after_bump_op = Some(Box::new(move || {
            observed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
    });

    connection
        .transaction::<_, Error, _>(|db| {
            crate::db::bump_revision_in_transaction(
                db,
                &raw_alias,
                &CancellationToken::new(),
                |_| Ok(()),
            )
        })
        .unwrap();

    assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 1);
}

#[cfg(unix)]
#[test]
fn hard_link_alias_is_refused_until_cached_entry_and_owners_are_released() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let alias = directory.path().join("alias.db3");
    std::fs::File::create(&path).unwrap();
    std::fs::hard_link(&path, &alias).unwrap();
    let path_target = test_target(&path);
    let alias_target = test_target(&alias);
    let repository = DatabaseRepository::default();

    let connection = repository
        .initialization_connection(&path_target, None)
        .unwrap();
    let path_entry = repository.entry(&path_target, None).unwrap().1;
    let alias_key = entry_key(&alias_target).unwrap();
    let assert_refused = || {
        assert!(
            matches!(repository.initialization_connection(&alias_target, None),
                Err(Error::Conflict(message)) if message == "database is open through another name"
            ),
            "repository must refuse a same-parent alias before constructing its pool"
        );
        let state = repository.state.lock().unwrap();
        assert!(
            !state.entries.contains_key(&alias_key),
            "refused alias must not publish an entry"
        );
        assert!(
            !state.building.contains(&alias_key),
            "refused alias must release its build marker"
        );
        assert_eq!(state.entries.len(), 1);
    };
    assert_refused();
    drop(connection);
    assert!(
        path_entry
            .pool
            .read()
            .as_ref()
            .unwrap()
            .state()
            .idle_connections
            > 0
    );
    assert_refused();
    repository.close_and_invalidate(&path_target).unwrap();
    assert!(
        matches!(repository.initialization_connection(&alias_target, None),
            Err(Error::Conflict(message)) if message == "database is open through another name"
        ),
        "an external entry holder must keep alias admission closed after eviction"
    );
    drop(path_entry);
    let mut alias_connection = repository
        .initialization_connection(&alias_target, None)
        .unwrap();
    alias_connection
        .batch_execute("CREATE TABLE AliasAdmitted (value INTEGER);")
        .unwrap();
    assert_eq!(repository.state.lock().unwrap().entries.len(), 1);
}

#[test]
fn wal_writer_survives_alias_refusal_without_alias_sidecars() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let alias = directory.path().join("alias.db3");
    std::fs::File::create(&path).unwrap();
    std::fs::hard_link(&path, &alias).unwrap();
    let path_target = test_target(&path);
    let alias_target = test_target(&alias);
    let repository = DatabaseRepository::default();
    let mut connection = repository
        .initialization_connection(&path_target, None)
        .unwrap();
    connection
        .batch_execute(
            "PRAGMA journal_mode=WAL;
            CREATE TABLE Writer (value INTEGER);
            BEGIN IMMEDIATE; INSERT INTO Writer VALUES (1);",
        )
        .unwrap();
    assert!(path.with_file_name("database.db3-wal").exists());
    assert!(path.with_file_name("database.db3-shm").exists());
    assert!(
        matches!(repository.initialization_connection(&alias_target, None),
            Err(Error::Conflict(message)) if message == "database is open through another name"
        ),
        "WAL alias must be refused before opening SQLite"
    );
    connection
        .batch_execute("INSERT INTO Writer VALUES (2);")
        .unwrap();
    let count: TestText = sql_query("SELECT CAST(COUNT(*) AS TEXT) AS value FROM Writer")
        .get_result(&mut *connection)
        .unwrap();
    assert_eq!(
        count.value, "2",
        "the original WAL writer must remain usable after refusal"
    );
    connection.batch_execute("COMMIT;").unwrap();
    assert!(
        !alias.with_file_name("alias.db3-wal").exists(),
        "refusal must not create alias WAL"
    );
    assert!(
        !alias.with_file_name("alias.db3-shm").exists(),
        "refusal must not create alias SHM"
    );
    assert!(!super::super::bound_sqlite::has_binding_for_test(
        &alias_target
    ));
}

#[test]
fn revision_read_refuses_same_parent_alias_before_pool_timeout() {
    const PROMPT_REFUSAL_BOUND: Duration = Duration::from_secs(1);
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let alias = directory.path().join("alias.db3");
    std::fs::File::create(&path).unwrap();
    std::fs::hard_link(&path, &alias).unwrap();
    let path_target = test_target(&path);
    let alias_target = test_target(&alias);
    let repository = Arc::new(DatabaseRepository::default());
    let _connection = repository
        .initialization_connection(&path_target, None)
        .unwrap();
    let worker_repository = Arc::clone(&repository);
    let (result_tx, result_rx) = mpsc::channel();
    let worker = std::thread::spawn(move || {
        result_tx
            .send(worker_repository.read_revision(&alias_target, &CancellationToken::new()))
            .unwrap();
    });
    let result = result_rx
        .recv_timeout(PROMPT_REFUSAL_BOUND)
        .expect("revision alias refusal must complete before the r2d2 connection timeout");
    worker.join().unwrap();
    assert!(
        matches!(result,
            Err(Error::Conflict(message)) if message == "database is open through another name"
        ),
        "revision reads must fail closed at binding admission"
    );
}

#[test]
fn construction_does_not_hold_the_repository_mutex() {
    let directory = tempfile::tempdir().unwrap();
    let first_path = directory.path().join("first.db3");
    let second_path = directory.path().join("second.db3");
    let first_target = test_target(&first_path);
    let second_target = test_target(&second_path);
    let repository = Arc::new(DatabaseRepository::default());
    let (entered, entered_rx) = mpsc::channel();
    let (release, release_rx) = mpsc::channel();
    let first_build = Arc::new(std::sync::atomic::AtomicBool::new(true));
    let first_build_callback = Arc::clone(&first_build);
    let expected_thread = Arc::new(std::sync::Mutex::new(None));
    let expected_thread_callback = Arc::clone(&expected_thread);
    let _hooks = configure_test_hooks(&first_path, |hooks| {
        hooks.pre_build = Some(Box::new(move || {
            let is_expected_thread = expected_thread_callback.lock().ok().is_some_and(|thread| {
                thread
                    .as_ref()
                    .is_some_and(|expected| *expected == std::thread::current().id())
            });
            if is_expected_thread
                && first_build_callback.swap(false, std::sync::atomic::Ordering::SeqCst)
            {
                entered.send(()).unwrap();
                release_rx.recv().unwrap();
            }
        }));
    });

    let worker_repository = Arc::clone(&repository);
    let worker_expected_thread = Arc::clone(&expected_thread);
    let worker = std::thread::spawn(move || {
        *worker_expected_thread.lock().unwrap() = Some(std::thread::current().id());
        worker_repository.initialization_connection(&first_target, None)
    });
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    let second_started = Instant::now();
    repository
        .initialization_connection(&second_target, None)
        .unwrap();
    assert!(second_started.elapsed() < Duration::from_secs(1));
    release.send(()).unwrap();
    worker.join().unwrap().unwrap();
}

#[cfg(unix)]
#[test]
fn test_hooks_are_scoped_to_the_database_path() {
    let directory = tempfile::tempdir().unwrap();
    let real_parent = directory.path().join("real");
    std::fs::create_dir(&real_parent).unwrap();
    let linked_parent = directory.path().join("linked");
    std::os::unix::fs::symlink(&real_parent, &linked_parent).unwrap();
    let path_a = linked_parent.join("database-a.db3");
    let path_b = linked_parent.join("database-b.db3");
    let target_a = test_target(&path_a);
    let repository = Arc::new(DatabaseRepository::default());
    let probes = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_probes = Arc::clone(&probes);
    let _hooks = configure_test_hooks(&path_a, move |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| {
            observed_probes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
    });

    repository
        .initialization_connection(&target_a, None)
        .unwrap();
    let a_probes_before_b = probes.load(std::sync::atomic::Ordering::SeqCst);
    assert!(a_probes_before_b > 0, "database A's hook must fire");

    let worker_repository = Arc::clone(&repository);
    let worker = std::thread::spawn(move || {
        worker_repository.initialization_connection(&test_target(&path_b), None)
    });
    worker.join().unwrap().unwrap();

    assert_eq!(
        probes.load(std::sync::atomic::Ordering::SeqCst),
        a_probes_before_b,
        "probing an unrelated database must not run or count database A's hook"
    );
}

struct StaleHookCallback {
    entered: mpsc::Sender<()>,
    release: mpsc::Receiver<()>,
    first_call: Arc<std::sync::atomic::AtomicBool>,
    calls: Arc<std::sync::atomic::AtomicUsize>,
}

impl StaleHookCallback {
    fn invoke(&self) {
        self.calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if self
            .first_call
            .swap(false, std::sync::atomic::Ordering::SeqCst)
        {
            self.entered.send(()).unwrap();
            self.release.recv().unwrap();
        }
    }
}

fn install_stale_hook(hooks: &mut TestHooks, hook: TestHook, callback: StaleHookCallback) {
    match hook {
        TestHook::AfterProbeCurrent => {
            hooks.after_probe_current = Some(Box::new(move |_| callback.invoke()));
        }
        TestHook::AfterReadRevision => {
            hooks.after_read_revision = Some(Box::new(move || callback.invoke()));
        }
        _ => unreachable!("stale hook test only supports callback forms"),
    }
}

fn install_counting_hook(
    hooks: &mut TestHooks,
    hook: TestHook,
    calls: Arc<std::sync::atomic::AtomicUsize>,
) {
    match hook {
        TestHook::AfterProbeCurrent => {
            hooks.after_probe_current = Some(Box::new(move |_| {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }));
        }
        TestHook::AfterReadRevision => {
            hooks.after_read_revision = Some(Box::new(move || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }));
        }
        _ => unreachable!("stale hook test only supports callback forms"),
    }
}

fn stale_hook_writeback_case(hook: TestHook) {
    let directory = tempfile::tempdir().unwrap();
    let path_a = directory.path().join("database-a.db3");
    let path_b = directory.path().join("database-b.db3");
    let (entered, entered_rx) = mpsc::channel();
    let (release, release_rx) = mpsc::channel();
    let a_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_a_calls = Arc::clone(&a_calls);
    let _a_hooks = configure_test_hooks(&path_a, move |hooks| {
        install_stale_hook(
            hooks,
            hook,
            StaleHookCallback {
                entered,
                release: release_rx,
                first_call: Arc::new(std::sync::atomic::AtomicBool::new(true)),
                calls: observed_a_calls,
            },
        );
    });

    let worker_path = path_a.clone();
    let worker = std::thread::spawn(move || {
        run_test_hook(hook, &worker_path);
    });
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    drop(_a_hooks);

    let b_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_b_calls = Arc::clone(&b_calls);
    let _b_hooks = configure_test_hooks(&path_b, move |hooks| {
        install_counting_hook(hooks, hook, observed_b_calls);
    });

    release.send(()).unwrap();
    worker.join().unwrap();
    run_test_hook(hook, &path_b);

    assert_eq!(
        b_calls.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "database B's callback must run after its configuration"
    );
    assert_eq!(
        a_calls.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "database A's callback must not run during database B's dispatch"
    );
}

#[test]
fn stale_hook_callback_cannot_overwrite_new_configuration() {
    stale_hook_writeback_case(TestHook::AfterProbeCurrent);
}

#[test]
fn stale_noarg_hook_callback_cannot_overwrite_new_configuration() {
    stale_hook_writeback_case(TestHook::AfterReadRevision);
}

#[test]
fn panicking_hook_configuration_does_not_poison_following_configuration() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database-a.db3");
    let fresh_path = directory.path().join("database-b.db3");
    let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_calls = Arc::clone(&calls);
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _hooks = configure_test_hooks(&path, move |hooks| {
            hooks.after_probe_current = Some(Box::new(move |_| {
                observed_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }));
            panic!("injected hook configuration panic");
        });
    }));
    assert!(result.is_err());
    let repository = DatabaseRepository::default();
    repository
        .initialization_connection(&test_target(&path), None)
        .unwrap();
    assert_eq!(
        calls.load(std::sync::atomic::Ordering::SeqCst),
        0,
        "a hook from a panicking configuration must not remain installed"
    );

    let fresh_calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_fresh_calls = Arc::clone(&fresh_calls);
    let _hooks = configure_test_hooks(&fresh_path, move |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| {
            observed_fresh_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
    });
    run_test_hook(TestHook::AfterProbeCurrent, &fresh_path);
    assert_eq!(
        fresh_calls.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "a fresh hook must dispatch after mutex poisoning"
    );
}

#[test]
fn cancelled_build_is_not_published() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let target = test_target(&path);
    // Ordinary empty reads refuse before pool construction. Seed a valid database
    // so this test still reaches cancellation at the pool-publication checkpoint.
    {
        let mut seed = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
        migrations::prepare_database(&mut seed, "Cancellation fixture", "").unwrap();
    }
    let repository = Arc::new(DatabaseRepository::default());
    let cancellation = CancellationToken::new();
    let (entered, entered_rx) = mpsc::channel();
    let (release, release_rx) = mpsc::channel();
    let expected_thread = Arc::new(std::sync::Mutex::new(None));
    let expected_thread_callback = Arc::clone(&expected_thread);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.pre_insert = Some(Box::new(move || {
            let is_expected_thread = expected_thread_callback.lock().ok().is_some_and(|thread| {
                thread
                    .as_ref()
                    .is_some_and(|expected| *expected == std::thread::current().id())
            });
            if is_expected_thread {
                entered.send(()).unwrap();
                release_rx.recv().unwrap();
            }
        }));
    });

    let worker_repository = Arc::clone(&repository);
    let worker_token = cancellation.clone();
    let worker_expected_thread = Arc::clone(&expected_thread);
    let worker = std::thread::spawn(move || {
        *worker_expected_thread.lock().unwrap() = Some(std::thread::current().id());
        worker_repository.connection(&target, Some(&worker_token))
    });
    entered_rx.recv_timeout(Duration::from_secs(1)).unwrap();
    cancellation.cancel();
    release.send(()).unwrap();
    assert!(matches!(worker.join().unwrap(), Err(Error::Cancellation)));
    assert!(repository.state.lock().unwrap().entries.is_empty());
    assert!(!repository.is_building(&test_target(&path)).unwrap());
    drop(_hooks);
    repository
        .initialization_connection(&test_target(&path), None)
        .expect("an uncancelled retry must build a fresh pool");
}

#[test]
fn unlinked_before_get_is_rejected_by_the_prompt_probe() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    repository.initialization_connection(&target, None).unwrap();
    let expected_thread = Arc::new(std::sync::Mutex::new(None));
    let expected_thread_callback = Arc::clone(&expected_thread);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.pre_get = Some(Box::new({
            let path = path.clone();
            move || {
                let is_expected_thread =
                    expected_thread_callback.lock().ok().is_some_and(|thread| {
                        thread
                            .as_ref()
                            .is_some_and(|expected| *expected == std::thread::current().id())
                    });
                if is_expected_thread {
                    std::fs::remove_file(&path).unwrap();
                }
            }
        }));
    });

    let started = Instant::now();
    *expected_thread.lock().unwrap() = Some(std::thread::current().id());
    let result = repository.initialization_connection(&target, None);
    assert!(matches!(
        result,
        Err(Error::Conflict(message))
            if message == "database changed after capability resolution"
    ));
    assert!(started.elapsed() < Duration::from_secs(1));
    assert!(!path.exists());
    assert!(!repository.is_building(&target).unwrap());
}

#[cfg(unix)]
#[test]
fn swap_after_get_is_rejected_without_retiring_an_outer_lease() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let saved = directory.path().join("saved.db3");
    let replacement = directory.path().join("replacement.db3");
    std::fs::File::create(&path).unwrap();
    std::fs::hard_link(&path, &saved).unwrap();
    std::fs::File::create(&replacement).unwrap();
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    drop(repository.initialization_connection(&target, None).unwrap());
    let old_entry = repository.entry(&target, None).unwrap().1;
    let expected_thread = Arc::new(std::sync::Mutex::new(None));
    let expected_thread_callback = Arc::clone(&expected_thread);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.post_get = Some(Box::new({
            let path = path.clone();
            let replacement = replacement.clone();
            move || {
                let is_expected_thread =
                    expected_thread_callback.lock().ok().is_some_and(|thread| {
                        thread
                            .as_ref()
                            .is_some_and(|expected| *expected == std::thread::current().id())
                    });
                if is_expected_thread {
                    std::fs::remove_file(&path).unwrap();
                    std::fs::rename(&replacement, &path).unwrap();
                }
            }
        }));
    });

    *expected_thread.lock().unwrap() = Some(std::thread::current().id());
    let result = repository.with_write_lock(&target, || {
        repository
            .initialization_connection(&target, None)
            .map(|_| ())
    });
    assert!(matches!(
        result,
        Err(Error::Conflict(message))
            if message == "database changed after capability resolution"
    ));
    let key = entry_key(&target).unwrap();
    let current_entry = repository
        .state
        .lock()
        .unwrap()
        .entries
        .get(&key)
        .cloned()
        .unwrap();
    assert!(Arc::ptr_eq(&old_entry, &current_entry));
    assert!(!old_entry.leases.snapshot().closed);

    drop(_hooks);
    std::fs::remove_file(&path).unwrap();
    std::fs::hard_link(&saved, &path).unwrap();
    repository.close_and_invalidate(&target).unwrap();
}

#[test]
fn stale_probe_confirms_once_then_retires_an_idle_entry() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let replacement = directory.path().join("replacement.db3");
    std::fs::File::create(&path).unwrap();
    std::fs::File::create(&replacement).unwrap();
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    drop(repository.initialization_connection(&target, None).unwrap());
    std::fs::remove_file(&path).unwrap();
    std::fs::rename(&replacement, &path).unwrap();
    let probe_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let probe_count_callback = Arc::clone(&probe_count);
    let expected_thread = Arc::new(std::sync::Mutex::new(None));
    let expected_thread_callback = Arc::clone(&expected_thread);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| {
            let is_expected_thread = expected_thread_callback.lock().ok().is_some_and(|thread| {
                thread
                    .as_ref()
                    .is_some_and(|expected| *expected == std::thread::current().id())
            });
            if is_expected_thread {
                probe_count_callback.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }
        }));
    });

    *expected_thread.lock().unwrap() = Some(std::thread::current().id());
    let result = repository.initialization_connection(&target, None);
    assert!(matches!(
        result,
        Err(Error::Conflict(message))
            if message == "database changed after capability resolution"
    ));
    assert_eq!(
        probe_count.load(std::sync::atomic::Ordering::SeqCst),
        2,
        "a conflict gets exactly one confirm probe"
    );
    assert!(repository.state.lock().unwrap().entries.is_empty());
}

#[test]
fn unlinked_before_pool_build_is_a_prompt_conflict_and_clears_building() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let expected_thread = Arc::new(std::sync::Mutex::new(None));
    let expected_thread_callback = Arc::clone(&expected_thread);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.pre_build = Some(Box::new({
            let path = path.clone();
            move || {
                let is_expected_thread =
                    expected_thread_callback.lock().ok().is_some_and(|thread| {
                        thread
                            .as_ref()
                            .is_some_and(|expected| *expected == std::thread::current().id())
                    });
                if is_expected_thread {
                    std::fs::remove_file(&path).unwrap();
                }
            }
        }));
    });

    let started = Instant::now();
    *expected_thread.lock().unwrap() = Some(std::thread::current().id());
    let result = repository.initialization_connection(&target, None);
    assert!(matches!(
        result,
        Err(Error::Conflict(message))
            if message == "database changed after capability resolution"
    ));
    assert!(started.elapsed() < Duration::from_secs(1));
    assert!(!path.exists());
    assert!(!repository.is_building(&target).unwrap());
}

#[test]
fn close_evicts_a_database_so_a_replacement_is_revalidated() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::default();
    let mut connection = repository
        .initialization_connection(&test_target(&path), None)
        .unwrap();
    migrations::prepare_database(&mut connection, "title", "description").unwrap();
    drop(connection);
    repository
        .mark_schema_validated(&test_target(&path))
        .unwrap();
    repository
        .close_and_invalidate(&test_target(&path))
        .unwrap();

    assert!(repository.state.lock().unwrap().entries.is_empty());
    repository.connection(&test_target(&path), None).unwrap();
}

#[test]
fn deletion_tombstone_blocks_reacquisition_until_the_terminal_result() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::default();
    let target = test_target(&path);
    let mut connection = repository.initialization_connection(&target, None).unwrap();
    migrations::prepare_database(&mut connection, "title", "description").unwrap();
    drop(connection);
    repository.mark_schema_validated(&target).unwrap();

    repository
        .delete_exclusive(&target, || {
            assert!(matches!(
                repository.connection(&target, None),
                Err(Error::Conflict(message)) if message.contains("being deleted")
            ));
            Ok(())
        })
        .unwrap();
    repository.connection(&test_target(&path), None).unwrap();
}

#[test]
fn replacement_at_the_same_path_never_reuses_an_old_pooled_connection() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let replacement = directory.path().join("replacement.db3");
    let repository = DatabaseRepository::default();
    let mut connection = repository
        .initialization_connection(&test_target(&path), None)
        .unwrap();
    migrations::prepare_database(&mut connection, "old", "description").unwrap();
    drop(connection);
    let old_target = test_target(&path);
    repository.mark_schema_validated(&old_target).unwrap();
    let old_entry = repository.entry(&old_target, None).unwrap().1;
    let old_object = old_target.identity();

    let replacement_target = test_target(&replacement);
    let mut replacement_connection = repository
        .initialization_connection(&replacement_target, None)
        .unwrap();
    migrations::prepare_database(&mut replacement_connection, "new", "description").unwrap();
    diesel::connection::SimpleConnection::batch_execute(
        &mut *replacement_connection,
        "PRAGMA wal_checkpoint(TRUNCATE);",
    )
    .unwrap();
    drop(replacement_connection);
    // Release the setup name before admitting this inode under its renamed leaf.
    repository
        .close_and_invalidate(&replacement_target)
        .unwrap();
    for suffix in ["-wal", "-shm"] {
        let stale = PathBuf::from(format!("{}{}", path.display(), suffix));
        let _ = std::fs::remove_file(stale);
    }
    std::fs::rename(&replacement, &path).unwrap();
    let new_object =
        crate::infra::path_authority::opened_file_identity(&std::fs::File::open(&path).unwrap())
            .unwrap();
    assert_ne!(old_object, new_object);

    let new_target = test_target(&path);
    let mut connection = repository.connection(&new_target, None).unwrap();
    let new_entry = repository.entry(&new_target, None).unwrap().1;
    assert!(!Arc::ptr_eq(&old_entry, &new_entry));
    let title = diesel::sql_query("SELECT Value AS value FROM Info WHERE Name = 'Title'")
        .get_result::<TestText>(&mut *connection)
        .unwrap();
    assert_eq!(title.value, "new");
}

#[test]
fn active_connection_blocks_delete_until_its_lease_is_released() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = Arc::new(DatabaseRepository::default());
    let target = test_target(&path);
    let mut setup = repository.initialization_connection(&target, None).unwrap();
    migrations::prepare_database(&mut setup, "title", "description").unwrap();
    drop(setup);
    repository.mark_schema_validated(&target).unwrap();
    let active_read = repository.connection(&target, None).unwrap();
    let (started, started_rx) = mpsc::channel();
    let (done, done_rx) = mpsc::channel();
    let repo = repository.clone();
    let delete_path = path.clone();
    std::thread::spawn(move || {
        started.send(()).unwrap();
        let result = repo.delete_exclusive(&test_target(&delete_path), || Ok(()));
        done.send(result.is_ok()).unwrap();
    });
    started_rx.recv().unwrap();
    assert!(done_rx.recv_timeout(Duration::from_millis(100)).is_err());
    drop(active_read);
    assert!(done_rx.recv_timeout(Duration::from_secs(2)).unwrap());
}

#[test]
fn active_connection_delete_wait_cancels_and_restores_admission() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = Arc::new(DatabaseRepository::default());
    let target = test_target(&path);
    let mut setup = repository.initialization_connection(&target, None).unwrap();
    migrations::prepare_database(&mut setup, "title", "description").unwrap();
    drop(setup);
    repository.mark_schema_validated(&target).unwrap();
    let active_read = repository.connection(&target, None).unwrap();
    let cancellation = CancellationToken::new();
    let worker_token = cancellation.clone();
    let worker_repository = Arc::clone(&repository);
    let worker_path = path.clone();
    let (done, done_rx) = mpsc::channel();
    let operation_ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let worker_operation_ran = Arc::clone(&operation_ran);
    let worker = std::thread::spawn(move || {
        let result = worker_repository.delete_exclusive_cancellable(
            &test_target(&worker_path),
            &worker_token,
            || {
                worker_operation_ran.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            },
        );
        done.send(result).unwrap();
    });

    let deadline = Instant::now() + DRAIN_START_TIMEOUT;
    while !repository.deletion_is_waiting(&target).unwrap() {
        assert!(
            Instant::now() < deadline,
            "delete never entered retirement wait"
        );
        std::thread::yield_now();
    }
    cancellation.cancel();
    assert!(matches!(
        done_rx.recv_timeout(Duration::from_secs(1)).unwrap(),
        Err(Error::Cancellation)
    ));
    worker.join().unwrap();
    assert!(!operation_ran.load(std::sync::atomic::Ordering::SeqCst));

    drop(active_read);
    repository.connection(&test_target(&path), None).unwrap();
    repository
        .delete_exclusive(&test_target(&path), || Ok(()))
        .unwrap();
}

#[test]
fn delete_cancellation_during_connection_drain_unwinds() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::default();
    let (target, key, entry) = initialized_target_entry(&repository, &path);
    let held = entry.get_connection().unwrap();
    let cancellation = CancellationToken::new();
    let operation_ran = std::sync::atomic::AtomicBool::new(false);

    std::thread::scope(|scope| {
        let release_token = cancellation.clone();
        let release_connections = Arc::clone(&entry.connections);
        let started = spawn_after_release_delay(scope, move || {
            // Cancel only after deletion has begun draining connections.
            let deadline = Instant::now() + DRAIN_START_TIMEOUT;
            while !release_connections.snapshot().closed {
                assert!(
                    Instant::now() < deadline,
                    "delete never entered connection drain"
                );
                std::thread::yield_now();
            }
            release_token.cancel();
        });

        let result = repository.delete_exclusive_cancellable(
            &target,
            &cancellation,
            || -> Result<(), Error> {
                operation_ran.store(true, std::sync::atomic::Ordering::SeqCst);
                Ok(())
            },
        );
        assert!(matches!(result, Err(Error::Cancellation)));
        assert!(started.elapsed() >= RELEASE_DELAY);
    });

    assert!(!operation_ran.load(std::sync::atomic::Ordering::SeqCst));
    assert!(!repository
        .state
        .lock()
        .unwrap()
        .tombstones
        .contains(target.path()));
    assert!(!repository.state.lock().unwrap().entries.contains_key(&key));
    assert!(entry.leases.snapshot().closed);

    drop(held);
    assert!(repository.connection(&test_target(&path), None).is_ok());
}

#[test]
fn retire_wait_timeout_unwinds_tombstone_and_retiring_flag() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::with_retire_wait(Duration::from_millis(200));
    let (target, key, _entry) = initialized_target_entry(&repository, &path);
    let held_lease = repository.connection(&target, None).unwrap();

    let result = repository.delete_exclusive(&target, || Ok(()));
    assert!(
        matches!(result, Err(Error::Conflict(ref message)) if message.contains("timed out")),
        "held lease must expire retire_and_wait: {result:?}"
    );

    let state = repository.state.lock().unwrap();
    assert!(
        !state.tombstones.contains(target.path()),
        "timeout must remove the deletion tombstone"
    );
    let entry = state
        .entries
        .get(&key)
        .expect("timeout must leave the entry in the repository")
        .clone();
    drop(state);
    assert!(
        !entry.leases.snapshot().closed,
        "timeout must clear the retiring flag"
    );

    drop(held_lease);
    repository.connection(&test_target(&path), None).unwrap();
    repository
        .delete_exclusive(&test_target(&path), || Ok(()))
        .unwrap();
}

fn initialized_target_entry(
    repository: &DatabaseRepository,
    path: &Path,
) -> (
    crate::infra::path_authority::DatabaseFileTarget,
    EntryKey,
    Arc<DatabaseEntry>,
) {
    let target = test_target(path);
    let mut setup = repository.initialization_connection(&target, None).unwrap();
    migrations::prepare_database(&mut setup, "title", "description").unwrap();
    drop(setup);
    repository.mark_schema_validated(&target).unwrap();
    drop(repository.connection(&target, None).unwrap());

    let key = entry_key(&target).unwrap();
    let entry = repository
        .state
        .lock()
        .unwrap()
        .entries
        .get(&key)
        .expect("initialized database entry")
        .clone();
    (target, key, entry)
}

#[test]
fn retire_replaced_waits_until_every_pooled_connection_has_closed() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::default();
    let (_target, key, entry) = initialized_target_entry(&repository, &path);
    let first = entry.get_connection().unwrap();
    let second = entry.get_connection().unwrap();
    // The open count may include an idle setup connection that r2d2 inserts
    // after its acquire event.
    let pool_state = entry.pool.read().as_ref().expect("live pool").state();
    assert_eq!(
        pool_state.connections - pool_state.idle_connections,
        2,
        "both held connections are checked out"
    );
    assert!(entry.connections.snapshot().outstanding >= 2);

    std::thread::scope(|scope| {
        let started = spawn_after_release_delay(scope, move || {
            drop(first);
            std::thread::sleep(RELEASE_DELAY);
            drop(second);
        });

        assert!(repository.retire_replaced(&key, &entry, None).is_ok());
        assert!(started.elapsed() >= RELEASE_DELAY * 2);
    });

    assert_eq!(entry.connections.snapshot().outstanding, 0);
    assert!(!repository.state.lock().unwrap().entries.contains_key(&key));
}

#[test]
fn delete_waits_for_pooled_connections_before_unlinking() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::default();
    let (target, _key, entry) = initialized_target_entry(&repository, &path);
    let held = entry.get_connection().unwrap();

    std::thread::scope(|scope| {
        let started = spawn_after_release_delay(scope, move || drop(held));

        let result =
            repository.delete_exclusive(&target, || Ok(entry.connections.snapshot().outstanding));
        assert!(matches!(result, Ok(0)));
        assert!(started.elapsed() >= RELEASE_DELAY);
    });
}

#[test]
fn delete_connection_drain_timeout_unwinds_and_drops_the_entry() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = DatabaseRepository::with_retire_wait(Duration::from_millis(200));
    let (target, key, entry) = initialized_target_entry(&repository, &path);
    let held = entry.get_connection().unwrap();

    let result = repository.delete_exclusive(&target, || Ok(()));
    assert!(matches!(
        result,
        Err(Error::Conflict(message)) if message.contains("did not close")
    ));
    assert!(!repository
        .state
        .lock()
        .unwrap()
        .tombstones
        .contains(target.path()));
    assert!(!repository.state.lock().unwrap().entries.contains_key(&key));
    assert!(entry.leases.snapshot().closed);

    drop(held);
    let fresh = repository.connection(&test_target(&path), None);
    assert!(fresh.is_ok());
}

#[test]
fn lru_evicts_the_least_recently_used_idle_entry() {
    let directory = tempfile::tempdir().unwrap();
    let repository = DatabaseRepository::default();

    for index in 0..=MAX_OPEN_DATABASES {
        let path = directory.path().join(format!("{index}.db3"));
        drop(
            repository
                .initialization_connection(&test_target(&path), None)
                .unwrap(),
        );
    }

    let state = repository.state.lock().unwrap();
    assert_eq!(state.entries.len(), MAX_OPEN_DATABASES);
    assert!(!state
        .entries
        .contains_key(&entry_key(&test_target(&directory.path().join("0.db3"))).unwrap()));
    assert!(state.entries.contains_key(
        &entry_key(&test_target(
            &directory.path().join(format!("{}.db3", MAX_OPEN_DATABASES))
        ))
        .unwrap()
    ));
}

#[test]
fn acquire_refuses_a_retired_entry() {
    let directory = tempfile::tempdir().unwrap();
    let repository = DatabaseRepository::default();
    let (_target, _key, entry) =
        initialized_target_entry(&repository, &directory.path().join("database.db3"));

    entry.retire_and_wait(Duration::from_secs(1)).unwrap();

    assert!(matches!(
        entry.acquire(),
        Err(Error::Conflict(message)) if message == "database is being replaced or deleted"
    ));
}

#[test]
fn production_generation_write_and_index_lock_waits_cancel_while_contended() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("database.db3");
    let repository = Arc::new(DatabaseRepository::default());
    let connection = repository
        .initialization_connection(&test_target(&path), None)
        .unwrap();
    drop(connection);
    let target = test_target(&path);
    let entry = repository.entry(&target, None).unwrap().1;

    for (name, held) in [
        ("write", entry.write_lock.lock()),
        ("index", entry.index_lock.lock()),
    ] {
        let cancellation = CancellationToken::new();
        let worker_token = cancellation.clone();
        let worker_repository = Arc::clone(&repository);
        let worker_path = path.clone();
        let (done_tx, done_rx) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let result = if name == "write" {
                worker_repository.with_write_lock_cancellable(
                    &test_target(&worker_path),
                    &worker_token,
                    || Ok(()),
                )
            } else {
                worker_repository.with_index_lock_cancellable(
                    &test_target(&worker_path),
                    &worker_token,
                    || Ok(()),
                )
            };
            let _ = done_tx.send(result);
        });
        cancellation.cancel();
        assert!(matches!(
            done_rx.recv_timeout(Duration::from_secs(1)).unwrap(),
            Err(Error::Cancellation)
        ));
        worker.join().unwrap();
        drop(held);
    }
}

fn revision_fixture(initial: i64) -> (tempfile::TempDir, PathBuf, DatabaseRepository) {
    use diesel::connection::SimpleConnection;

    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("revision.db3");
    let mut connection = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    connection
        .batch_execute("CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);")
        .unwrap();
    connection
        .batch_execute(&format!(
            "INSERT INTO Info (Name, Value) VALUES ('DataRevision', '{initial}');"
        ))
        .unwrap();
    drop(connection);
    (directory, path, DatabaseRepository::default())
}

#[cfg(unix)]
#[test]
fn identity_sandwich_rejects_object_swap() {
    let (directory, path, repository) = revision_fixture(0);
    let replacement = directory.path().join("replacement.db3");
    std::fs::write(&replacement, std::fs::read(&path).unwrap()).unwrap();
    let target = test_target(&path);
    let _hooks = configure_test_hooks(&path, {
        let path = path.clone();
        let replacement = replacement.clone();
        move |hooks| {
            hooks.after_probe_current = Some(Box::new(move |count| {
                if count == 1 {
                    std::fs::rename(&replacement, &path).unwrap();
                }
            }));
        }
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(_))
    ));
}

fn bump_file_revision(path: &Path) {
    let mut connection = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
    connection
        .transaction::<_, Error, _>(|db| {
            crate::db::bump_revision_in_transaction(db, path, &CancellationToken::new(), |_| Ok(()))
        })
        .unwrap();
}

#[cfg(unix)]
#[test]
fn identity_sandwich_rejects_wal_revision_after_r1() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let changed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let changed_callback = std::sync::Arc::clone(&changed);
    let _hooks = configure_test_hooks(path.clone(), move |hooks| {
        hooks.after_read_revision = Some(Box::new(move || {
            if !changed_callback.swap(true, std::sync::atomic::Ordering::SeqCst) {
                bump_file_revision(&path);
            }
        }));
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(_))
    ));
}

#[cfg(unix)]
#[test]
fn identity_sandwich_rejects_wal_revision_after_r2() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let reads_callback = std::sync::Arc::clone(&reads);
    let _hooks = configure_test_hooks(path.clone(), move |hooks| {
        hooks.after_read_revision = Some(Box::new(move || {
            if reads_callback.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 1 {
                bump_file_revision(&path);
            }
        }));
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(_))
    ));
}

#[cfg(unix)]
#[test]
fn identity_sandwich_rejects_object_swap_after_r3() {
    let (directory, path, repository) = revision_fixture(0);
    let replacement = directory.path().join("replacement.db3");
    std::fs::write(&replacement, std::fs::read(&path).unwrap()).unwrap();
    let target = test_target(&path);
    let _hooks = configure_test_hooks(&path, {
        let path = path.clone();
        move |hooks| {
            hooks.after_probe_current = Some(Box::new(move |count| {
                if count == 3 {
                    std::fs::rename(&replacement, &path).unwrap();
                }
            }));
        }
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(_))
    ));
}

#[cfg(unix)]
#[test]
fn identity_sandwich_rejects_wal_revision_after_r3() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let reads_callback = std::sync::Arc::clone(&reads);
    let _hooks = configure_test_hooks(path.clone(), move |hooks| {
        hooks.after_read_revision = Some(Box::new(move || {
            if reads_callback.fetch_add(1, std::sync::atomic::Ordering::SeqCst) == 2 {
                bump_file_revision(&path);
            }
        }));
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(_))
    ));
}

#[cfg(unix)]
#[test]
fn identity_from_probe_observes_cancellation() {
    {
        let (_directory, path, repository) = revision_fixture(0);
        let target = test_target(&path);
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        let probes = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let observed_probes = std::sync::Arc::clone(&probes);
        let _hooks = configure_test_hooks(&path, |hooks| {
            hooks.after_probe_current = Some(Box::new(move |_| {
                observed_probes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }));
        });
        assert!(matches!(
            repository.identity_from_probe(&target, &cancellation, true),
            Err(Error::Cancellation)
        ));
        assert_eq!(probes.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    {
        let (_directory, path, repository) = revision_fixture(0);
        let target = test_target(&path);
        let cancellation = CancellationToken::new();
        let callback_token = cancellation.clone();
        let probes = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let observed_probes = std::sync::Arc::clone(&probes);
        let observed_reads = std::sync::Arc::clone(&reads);
        let _hooks = configure_test_hooks(&path, move |hooks| {
            hooks.after_probe_current = Some(Box::new(move |_| {
                observed_probes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            }));
            hooks.after_read_revision = Some(Box::new(move || {
                observed_reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                callback_token.cancel();
            }));
        });
        assert!(matches!(
            repository.identity_from_probe(&target, &cancellation, true),
            Err(Error::Cancellation)
        ));
        assert_eq!(probes.load(std::sync::atomic::Ordering::SeqCst), 1);
        assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    {
        let (_directory, path, repository) = revision_fixture(0);
        let target = test_target(&path);
        let cancellation = CancellationToken::new();
        let reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let observed_reads = std::sync::Arc::clone(&reads);
        let callback_token = cancellation.clone();
        let _hooks = configure_test_hooks(&path, move |hooks| {
            hooks.after_read_revision = Some(Box::new(move || {
                if observed_reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1 == 4 {
                    callback_token.cancel();
                }
            }));
        });
        assert!(matches!(
            repository.identity_from_probe(&target, &cancellation, true),
            Err(Error::Cancellation)
        ));
        assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 4);
    }
}

#[cfg(unix)]
#[test]
fn identity_from_probe_cancels_during_read_data_revision() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let cancellation = CancellationToken::new();
    let revisions = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed = std::sync::Arc::clone(&revisions);
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.after_read_revision = Some(Box::new(move || {
            observed.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
    });
    let checkpoints = crate::db::sqlite_cancellation::cancel_on_callback(cancellation.clone(), 1);
    let _identity = repository.identity_from_probe(&target, &cancellation, true);
    assert!(checkpoints.load(std::sync::atomic::Ordering::SeqCst) > 0);
    assert!(matches!(_identity, Err(Error::Cancellation)));
    assert_eq!(revisions.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[cfg(unix)]
#[test]
fn identity_from_probe_hydrate_false_rejects_mid_probe_tombstone() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let repository = std::sync::Arc::new(repository);
    let callback_repository = std::sync::Arc::clone(&repository);
    let callback_path = path.clone();
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.after_probe_current = Some(Box::new(move |count| {
            if count == 1 {
                callback_repository
                    .state
                    .lock()
                    .unwrap()
                    .tombstones
                    .insert(callback_path.clone());
            }
        }));
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), false),
        Err(Error::Conflict(message)) if message == "database is being deleted"
    ));
}

#[cfg(unix)]
#[test]
fn identity_from_probe_hydrate_true_rejects_terminal_tombstone() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let repository = std::sync::Arc::new(repository);
    let callback_repository = std::sync::Arc::clone(&repository);
    let callback_path = path.clone();
    let reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_reads = std::sync::Arc::clone(&reads);
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.after_read_revision = Some(Box::new(move || {
            if observed_reads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1 == 4 {
                let mut state = callback_repository.state.lock().unwrap();
                state.tombstones.insert(callback_path.clone());
            }
        }));
    });
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(message)) if message == "database is being deleted"
    ));
    assert_eq!(reads.load(std::sync::atomic::Ordering::SeqCst), 4);
}

#[test]
fn read_data_revision_malformed_is_error() {
    for value in [None, Some("bad"), Some("-1"), Some("9223372036854775808")] {
        let mut connection = SqliteConnection::establish(":memory:").unwrap();
        diesel::connection::SimpleConnection::batch_execute(
            &mut connection,
            "CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);",
        )
        .unwrap();
        match value {
            Some(value) => diesel::sql_query(format!(
                "INSERT INTO Info (Name, Value) VALUES ('DataRevision', '{value}');"
            ))
            .execute(&mut connection)
            .unwrap(),
            None => {
                diesel::sql_query("INSERT INTO Info (Name, Value) VALUES ('DataRevision', NULL);")
                    .execute(&mut connection)
                    .unwrap()
            }
        };
        assert!(matches!(
            read_data_revision(&mut connection),
            Err(Error::InvalidInput(message))
                if message == "DataRevision is not a non-negative i64"
        ));
    }
}

#[test]
fn read_data_revision_missing_table_is_zero() {
    let mut connection = SqliteConnection::establish(":memory:").unwrap();
    assert_eq!(read_data_revision(&mut connection).unwrap(), 0);
}

#[test]
fn read_data_revision_missing_row_is_zero() {
    let mut connection = SqliteConnection::establish(":memory:").unwrap();
    diesel::connection::SimpleConnection::batch_execute(
        &mut connection,
        "CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);",
    )
    .unwrap();
    assert_eq!(read_data_revision(&mut connection).unwrap(), 0);
}

#[test]
fn read_data_revision_puzzle_schema_without_info_is_zero() {
    let mut connection = SqliteConnection::establish(":memory:").unwrap();
    diesel::connection::SimpleConnection::batch_execute(
            &mut connection,
            "CREATE TABLE puzzles (id INTEGER PRIMARY KEY, fen TEXT, moves TEXT, rating INTEGER, rating_deviation INTEGER, popularity INTEGER, nb_plays INTEGER);",
        )
        .unwrap();
    assert_eq!(read_data_revision(&mut connection).unwrap(), 0);
}

#[cfg(unix)]
#[test]
fn identity_from_probe_tombstone() {
    let (_directory, path, repository) = revision_fixture(0);
    let target = test_target(&path);
    let probes = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
    let observed_probes = std::sync::Arc::clone(&probes);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| {
            observed_probes.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        }));
    });
    repository
        .state
        .lock()
        .unwrap()
        .tombstones
        .insert(path.clone());
    assert!(matches!(
        repository.identity_from_probe(&target, &CancellationToken::new(), true),
        Err(Error::Conflict(message)) if message == "database is being deleted"
    ));
    assert_eq!(probes.load(std::sync::atomic::Ordering::SeqCst), 0);
}

#[test]
fn data_changed_overflow_is_error() {
    let (_directory, _path, repository) = revision_fixture(i64::MAX);
    let target = test_target(&_path);
    let mut connection = repository.initialization_connection(&target, None).unwrap();
    let result = connection.transaction::<_, Error, _>(|db| {
        crate::db::bump_revision_in_transaction(db, &_path, &CancellationToken::new(), |_| Ok(()))
    });
    assert!(matches!(
        result,
        Err(Error::InvalidInput(message)) if message == "DataRevision overflow"
    ));
    let mut check = SqliteConnection::establish(_path.to_str().unwrap()).unwrap();
    assert_eq!(read_data_revision(&mut check).unwrap(), i64::MAX as u64);
}

#[test]
fn identity_from_probe_source_has_no_pool() {
    let source = include_str!("../repository.rs");
    let body = source
        .split("pub(crate) fn identity_from_probe")
        .nth(1)
        .unwrap()
        .split("fn tombstone_conflict")
        .next()
        .unwrap();
    assert!(!body.contains("Pool::builder"));
    assert!(!body.contains("entry("));
    assert!(!body.contains("repository.connection("));
}
