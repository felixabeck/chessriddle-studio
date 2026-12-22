use super::*;
use diesel::connection::{AnsiTransactionManager, SimpleConnection, TransactionManager};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    mpsc,
};

const WAIT: Duration = Duration::from_secs(10);

fn sidecar(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_os_string();
    name.push(suffix);
    PathBuf::from(name)
}

fn committed_fixture(repository: &DatabaseRepository, path: &Path) -> Result<EntryKey, Error> {
    let target = test_target(path);
    let mut connection = repository.initialization_connection(&target, None)?;
    migrations::prepare_database(&mut connection, "before rename", "fixture")?;
    connection.batch_execute(
        "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA wal_autocheckpoint=0;
            BEGIN IMMEDIATE;
            UPDATE Info SET Value='committed renamed row' WHERE Name='Title';
            INSERT OR REPLACE INTO Info(Name, Value) VALUES ('DataRevision', '23');
            COMMIT;",
    )?;
    drop(connection);
    assert!(std::fs::metadata(sidecar(path, "-wal"))?.len() > 0);
    entry_key(&target)
}

// An unfinished transaction makes r2d2 discard each checked-out connection. The BEGIN
// writes nothing, and the vanished leaf prevents final-close checkpointing. No reaper tick.
fn close_idle_connections(repository: &DatabaseRepository, key: &EntryKey) -> Result<(), Error> {
    let pool = repository
        .state
        .lock()
        .map_err(repository_state_poisoned)?
        .entries
        .get(key)
        .and_then(|entry| entry.pool.read().clone())
        .ok_or_else(|| Error::Conflict("fixture pool missing".into()))?;
    while let Some(mut connection) = pool.try_get() {
        AnsiTransactionManager::begin_transaction(&mut **connection)?;
        drop(connection);
    }
    assert_eq!(pool.state().connections, 0);
    Ok(())
}

fn assert_committed(repository: &DatabaseRepository, path: &Path) -> Result<(), Error> {
    let target = test_target(path);
    let mut connection = repository.connection(&target, None)?;
    let row: RevisionRow = sql_query("SELECT Value AS value FROM Info WHERE Name='Title'")
        .get_result(&mut *connection)?;
    assert_eq!(row.value.as_deref(), Some("committed renamed row"));
    assert_eq!(repository.database_identity(&target)?.data_revision, 23);
    Ok(())
}

fn assert_admission_refusal<T>(result: Result<T, Error>, directory: bool) {
    let expected = if directory {
        DATABASE_OPEN_THROUGH_ANOTHER_DIRECTORY
    } else {
        DATABASE_OPEN_THROUGH_ANOTHER_NAME
    };
    assert!(matches!(result, Err(Error::Conflict(message)) if message == expected));
}

#[test]
fn vanished_renamed_idle_cache_opens_under_the_new_name() -> Result<(), Error> {
    for cross_directory in [false, true] {
        let root = tempfile::tempdir()?;
        let old = root.path().join("old.db3");
        let parent = root.path().join("moved");
        std::fs::create_dir(&parent)?;
        let new = if cross_directory {
            parent.join("new.db3")
        } else {
            root.path().join("new.db3")
        };
        let repository = DatabaseRepository::default();
        let old_key = committed_fixture(&repository, &old)?;
        std::fs::hard_link(&old, &new)?;
        // A live alias, even with no lease or extra entry owner, must remain refused.
        assert_admission_refusal(
            repository.connection(&test_target(&new), None),
            cross_directory,
        );
        assert!(repository
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .entries
            .contains_key(&old_key));
        std::fs::remove_file(&new)?;
        let lease = repository.connection(&test_target(&old), None)?;
        std::fs::rename(&old, &new)?;
        assert_admission_refusal(
            repository.connection(&test_target(&new), None),
            cross_directory,
        );
        drop(lease);
        let extra_owner = repository
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .entries
            .get(&old_key)
            .cloned();
        assert_admission_refusal(
            repository.connection(&test_target(&new), None),
            cross_directory,
        );
        drop(extra_owner);
        assert_admission_refusal(BoundDatabase::acquire(&test_target(&new)), cross_directory);
        assert_committed(&repository, &new)?;
        let state = repository.state.lock().map_err(repository_state_poisoned)?;
        assert!(!state.entries.contains_key(&old_key));
        assert!(state.entries.keys().all(|key| key.path != old));
        assert_eq!(state.entries.len(), 1);
        drop(state);
        drop(BoundDatabase::acquire(&test_target(&new))?);
    }
    Ok(())
}

#[test]
fn vanished_renamed_idle_cache_keeps_committed_row() -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    let old = root.path().join("old.db3");
    let new = root.path().join("new.db3");
    let repository = DatabaseRepository::default();
    let key = committed_fixture(&repository, &old)?;
    let old_wal = sidecar(&old, "-wal");
    let old_wal_identity = test_target(&old_wal).identity();
    std::fs::rename(&old, &new)?;
    // A pending leaf-open hook must remain unused by the checkpoint and retirement.
    let bound = repository
        .state
        .lock()
        .map_err(repository_state_poisoned)?
        .entries
        .get(&key)
        .map(|entry| entry.bound.clone())
        .ok_or_else(|| Error::Conflict("fixture binding missing".into()))?;
    let opens = Arc::new(AtomicUsize::new(0));
    let observed = Arc::clone(&opens);
    bound.set_before_openat_hook(move || {
        observed.fetch_add(1, Ordering::SeqCst);
    })?;
    drop(bound);
    assert_committed(&repository, &new)?;
    assert_eq!(opens.load(Ordering::SeqCst), 0);
    assert_eq!(test_target(&old_wal).identity(), old_wal_identity);
    assert_eq!(std::fs::metadata(&old_wal)?.len(), 0);
    std::fs::remove_file(old_wal)?;
    assert_committed(&repository, &new)?;
    Ok(())
}

#[test]
fn vanished_renamed_idle_cache_keeps_row_after_idle_close() -> Result<(), Error> {
    for cross_directory in [false, true] {
        let root = tempfile::tempdir()?;
        let old = root.path().join("old.db3");
        std::fs::create_dir(root.path().join("moved"))?;
        let new = if cross_directory {
            root.path().join("moved/new.db3")
        } else {
            root.path().join("new.db3")
        };
        let repository = DatabaseRepository::default();
        let key = committed_fixture(&repository, &old)?;
        std::fs::rename(&old, &new)?;
        close_idle_connections(&repository, &key)?;
        assert!(std::fs::metadata(sidecar(&old, "-wal"))?.len() > 0);
        assert_committed(&repository, &new)?;
        assert!(!sidecar(&old, "-wal").exists());
        assert!(!sidecar(&old, "-shm").exists());
    }
    Ok(())
}

#[test]
fn vanished_rename_with_directory_at_old_name() -> Result<(), Error> {
    for empty_pool in [false, true] {
        let root = tempfile::tempdir()?;
        let old = root.path().join("old.db3");
        let new = root.path().join("new.db3");
        let repository = DatabaseRepository::default();
        let key = committed_fixture(&repository, &old)?;
        std::fs::rename(&old, &new)?;
        std::fs::create_dir(&old)?;
        if empty_pool {
            close_idle_connections(&repository, &key)?;
        }
        assert_committed(&repository, &new)?;
        let state = repository.state.lock().map_err(repository_state_poisoned)?;
        assert!(!state.entries.contains_key(&key));
        assert!(state.entries.contains_key(&entry_key(&test_target(&new))?));
        assert!(old.is_dir());
    }
    Ok(())
}

#[test]
fn vanished_rename_with_absent_or_empty_wal() -> Result<(), Error> {
    for empty_wal in [false, true] {
        let root = tempfile::tempdir()?;
        let old = root.path().join("old.db3");
        let new = root.path().join("new.db3");
        let repository = DatabaseRepository::default();
        let key = committed_fixture(&repository, &old)?;
        let mut connection = repository.connection(&test_target(&old), None)?;
        connection.batch_execute("PRAGMA wal_checkpoint(TRUNCATE)")?;
        drop(connection);
        close_idle_connections(&repository, &key)?;
        let wal = sidecar(&old, "-wal");
        if empty_wal {
            std::fs::File::create(&wal)?;
            assert_eq!(std::fs::metadata(&wal)?.len(), 0);
        } else {
            match std::fs::remove_file(&wal) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
                Err(error) => return Err(error.into()),
            }
            assert!(!wal.exists());
        }
        {
            let state = repository.state.lock().map_err(repository_state_poisoned)?;
            assert!(state.entries.get(&key).is_some_and(|entry| entry.is_idle()));
        }
        std::fs::rename(&old, &new)?;
        assert_committed(&repository, &new)?;
        if empty_wal {
            assert_eq!(std::fs::metadata(&wal)?.len(), 0);
        } else {
            assert!(!wal.exists());
        }
        let state = repository.state.lock().map_err(repository_state_poisoned)?;
        assert!(!state.entries.contains_key(&key));
        assert!(state.entries.contains_key(&entry_key(&test_target(&new))?));
        drop(state);
        drop(BoundDatabase::acquire(&test_target(&new))?);
    }
    Ok(())
}

fn shm_rename_failure_case(fail_restore: bool) -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    let old = root.path().join("old.db3");
    let new = root.path().join("new.db3");
    let repository = DatabaseRepository::default();
    let key = committed_fixture(&repository, &old)?;
    std::fs::rename(&old, &new)?;
    close_idle_connections(&repository, &key)?;
    let old_wal = sidecar(&old, "-wal");
    let new_wal = sidecar(&new, "-wal");
    let new_shm = sidecar(&new, "-shm");
    let saved_wal = root.path().join("saved-wal");
    let wal_bytes = std::fs::read(&old_wal)?;
    let wal_identity = test_target(&old_wal).identity();
    assert!(!wal_bytes.is_empty());
    assert!(sidecar(&old, "-shm").is_file());
    let hooks = configure_test_hooks(root.path(), |hooks| {
        let new_wal = new_wal.clone();
        let new_shm = new_shm.clone();
        let saved_wal = saved_wal.clone();
        hooks.by_path.insert(
            (
                TestHook::BeforeVanishedShmRename,
                normalize_test_hook_path(&new),
            ),
            Box::new(move || {
                assert_eq!(test_target(&new_wal).identity(), wal_identity);
                assert!(!new_shm.exists());
                assert!(std::fs::write(&new_shm, b"destination shm").is_ok());
                if fail_restore {
                    assert!(std::fs::rename(&new_wal, &saved_wal).is_ok());
                    assert!(std::fs::write(&new_wal, b"replacement wal").is_ok());
                    assert_ne!(test_target(&new_wal).identity(), wal_identity);
                }
            }),
        );
    });
    let error = repository
        .connection(&test_target(&new), None)
        .err()
        .ok_or_else(|| Error::Conflict("SHM rename unexpectedly succeeded".into()))?;
    if fail_restore {
        let Error::OperationAndCleanup { primary, cleanup } = error else {
            return Err(Error::Conflict(format!(
                "expected operation and cleanup failures, got {error:?}"
            )));
        };
        assert_eq!(
            primary,
            Error::from(std::io::Error::from_raw_os_error(libc::EEXIST)).diagnostic()
        );
        assert_eq!(
            cleanup,
            Error::Conflict("workspace entry changed concurrently".into()).diagnostic()
        );
        assert!(!old_wal.exists());
        assert_eq!(std::fs::read(&new_wal)?, b"replacement wal");
        assert_eq!(test_target(&saved_wal).identity(), wal_identity);
        assert_eq!(std::fs::read(&saved_wal)?, wal_bytes);
    } else {
        assert!(matches!(error, Error::Io(error)
                if error.kind() == std::io::ErrorKind::AlreadyExists));
        assert_eq!(std::fs::read(&old_wal)?, wal_bytes);
        assert_eq!(test_target(&old_wal).identity(), wal_identity);
        assert!(!new_wal.exists());
    }
    assert_eq!(std::fs::read(&new_shm)?, b"destination shm");
    assert_admission_refusal(BoundDatabase::acquire(&test_target(&new)), false);
    {
        let state = repository.state.lock().map_err(repository_state_poisoned)?;
        let entry = state
            .entries
            .get(&key)
            .ok_or_else(|| Error::Conflict("old entry was retired".into()))?;
        assert!(entry.is_idle());
        assert!(!entry.leases.snapshot().closed);
        assert!(!state.entries.contains_key(&entry_key(&test_target(&new))?));
    }
    drop(hooks);
    if !fail_restore {
        std::fs::remove_file(&new_shm)?;
        assert_committed(&repository, &new)?;
        let state = repository.state.lock().map_err(repository_state_poisoned)?;
        assert!(!state.entries.contains_key(&key));
        assert!(state.entries.contains_key(&entry_key(&test_target(&new))?));
    }
    Ok(())
}

#[test]
fn vanished_shm_rename_failure_restores_wal() -> Result<(), Error> {
    shm_rename_failure_case(false)
}

#[test]
fn vanished_shm_rename_and_restore_failures_are_preserved() -> Result<(), Error> {
    shm_rename_failure_case(true)
}

fn replacement_wal_case(after_selection: bool) -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    let old = root.path().join("old.db3");
    let new = root.path().join("new.db3");
    let repository = DatabaseRepository::default();
    let key = committed_fixture(&repository, &old)?;
    std::fs::rename(&old, &new)?;
    let distinctive = b"replacement wal must stay at its own name";
    if !after_selection {
        std::fs::write(&old, b"different regular database file")?;
    }
    close_idle_connections(&repository, &key)?;
    let _hooks = if after_selection {
        let old = old.clone();
        Some(configure_test_hooks(root.path(), |hooks| {
            hooks.by_path.insert(
                (
                    TestHook::VanishedHolderSelected,
                    normalize_test_hook_path(&old),
                ),
                Box::new(move || {
                    assert!(!old.exists());
                    assert!(std::fs::write(&old, b"replacement installed after selection").is_ok());
                    assert!(std::fs::write(sidecar(&old, "-wal"), distinctive).is_ok());
                }),
            );
        }))
    } else {
        std::fs::write(sidecar(&old, "-wal"), distinctive)?;
        None
    };
    assert_admission_refusal(repository.connection(&test_target(&new), None), false);
    let state = repository.state.lock().map_err(repository_state_poisoned)?;
    let entry = state
        .entries
        .get(&key)
        .ok_or_else(|| Error::Conflict("old entry was retired".into()))?;
    assert!(entry.is_idle());
    assert_eq!(std::fs::read(sidecar(&old, "-wal"))?, distinctive);
    assert!(!sidecar(&new, "-wal").exists());
    assert!(!sidecar(&new, "-shm").exists());
    Ok(())
}

#[test]
fn vanished_rename_refuses_unproven_replacement_wal() -> Result<(), Error> {
    replacement_wal_case(false)
}

#[test]
fn vanished_rename_refuses_wal_replaced_after_selection() -> Result<(), Error> {
    replacement_wal_case(true)
}

#[test]
fn vanished_renamed_idle_cache_waits_for_drain() -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    let old = root.path().join("old.db3");
    let new = root.path().join("new.db3");
    let repository = DatabaseRepository::default();
    let key = committed_fixture(&repository, &old)?;
    let gate = repository
        .state
        .lock()
        .map_err(repository_state_poisoned)?
        .entries
        .get(&key)
        .map(|entry| Arc::clone(&entry.connections))
        .ok_or_else(|| Error::Conflict("fixture gate missing".into()))?;
    let ticket = gate
        .enter()
        .ok_or_else(|| Error::Conflict("fixture gate closed".into()))?;
    std::fs::rename(&old, &new)?;
    let acquires = Arc::new(AtomicUsize::new(0));
    let observed = Arc::clone(&acquires);
    let (published, published_rx) = mpsc::channel();
    let (resume, resume_rx) = mpsc::channel();
    let _hooks = configure_test_hooks(root.path(), |hooks| {
        hooks.by_path.insert(
            (TestHook::BeforeAcquireBound, normalize_test_hook_path(&new)),
            Box::new(move || {
                observed.fetch_add(1, Ordering::SeqCst);
            }),
        );
        hooks.retirement_published = Some(Box::new(move || {
            assert!(published.send(()).is_ok());
            assert!(resume_rx.recv_timeout(WAIT).is_ok());
        }));
    });
    std::thread::scope(|scope| -> Result<(), Error> {
        let worker = scope.spawn(|| repository.connection(&test_target(&new), None).map(|_| ()));
        assert!(published_rx.recv_timeout(WAIT).is_ok());
        assert_eq!(acquires.load(Ordering::SeqCst), 1);
        assert!(resume.send(()).is_ok());
        let deadline = Instant::now() + WAIT;
        while gate.snapshot().waiting == 0
            && acquires.load(Ordering::SeqCst) == 1
            && Instant::now() < deadline
        {
            std::thread::yield_now();
        }
        assert!(
            gate.snapshot().waiting > 0,
            "connection gate must hold the retry back"
        );
        assert_eq!(acquires.load(Ordering::SeqCst), 1);
        drop(ticket);
        worker
            .join()
            .map_err(|_| Error::Conflict("open worker panicked".into()))??;
        assert_eq!(acquires.load(Ordering::SeqCst), 2);
        assert!(gate.snapshot().closed);
        assert_eq!(gate.snapshot().outstanding, 0);
        Ok(())
    })
}

#[test]
fn revision_read_retires_vanished_idle_cache() -> Result<(), Error> {
    for empty_pool in [false, true] {
        let root = tempfile::tempdir()?;
        let old = root.path().join("old.db3");
        let new = root.path().join("new.db3");
        let repository = DatabaseRepository::default();
        let key = committed_fixture(&repository, &old)?;
        std::fs::rename(&old, &new)?;
        if empty_pool {
            close_idle_connections(&repository, &key)?;
        }
        let target = test_target(&new);
        let reads = Arc::new(AtomicUsize::new(0));
        let observed = Arc::clone(&reads);
        let _hooks = configure_test_hooks(&new, |hooks| {
            hooks.after_read_revision = Some(Box::new(move || {
                observed.fetch_add(1, Ordering::SeqCst);
            }));
        });
        assert_eq!(repository.database_identity(&target)?.data_revision, 23);
        let count = reads.load(Ordering::SeqCst);
        if !empty_pool {
            assert_eq!(
                count, 8,
                "checkpoint requires exactly one identity resample"
            );
        } else {
            assert!(count == 4 || count == 8);
        }
        assert!(repository
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .entries
            .is_empty());
        assert_committed(&repository, &new)?;
        drop(_hooks);

        // Without a write by this identity call, metadata disagreement remains a conflict.
        let changed = new.clone();
        let mut changed_once = false;
        let _hooks = configure_test_hooks(&new, |hooks| {
            hooks.after_read_revision = Some(Box::new(move || {
                if !changed_once {
                    changed_once = true;
                    let metadata = std::fs::metadata(&changed);
                    assert!(metadata.is_ok());
                    if let Ok(metadata) = metadata {
                        let file = std::fs::OpenOptions::new().write(true).open(&changed);
                        assert!(file.is_ok());
                        if let Ok(file) = file {
                            assert!(file.set_len(metadata.len() + 4096).is_ok());
                        }
                    }
                }
            }));
        });
        assert!(matches!(repository.database_identity(&target),
                Err(Error::Conflict(message)) if message == "database changed while reading its identity"));
    }
    Ok(())
}

#[test]
fn vanished_rename_retry_conflict_runs_helper_once() -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    let old = root.path().join("old.db3");
    let new = root.path().join("new.db3");
    let link = root.path().join("live.db3");
    let repository = DatabaseRepository::default();
    committed_fixture(&repository, &old)?;
    std::fs::hard_link(&old, &link)?;
    std::fs::rename(&old, &new)?;
    let holder = Arc::new(Mutex::new(None));
    let held = Arc::clone(&holder);
    let _hooks = configure_test_hooks(&new, |hooks| {
        hooks.by_path.insert(
            (
                TestHook::VanishedHoldersRetired,
                normalize_test_hook_path(&new),
            ),
            Box::new(move || {
                let bound = BoundDatabase::acquire(&test_target(&link));
                assert!(bound.is_ok());
                *held
                    .lock()
                    .unwrap_or_else(std::sync::PoisonError::into_inner) = bound.ok();
            }),
        );
    });
    assert_admission_refusal(repository.connection(&test_target(&new), None), false);
    assert_eq!(
        repository
            .vanished_retirement_attempts
            .load(Ordering::SeqCst),
        1
    );
    assert!(repository
        .state
        .lock()
        .map_err(repository_state_poisoned)?
        .entries
        .is_empty());
    drop(holder.lock().map_err(repository_state_poisoned)?.take());
    Ok(())
}

#[test]
fn vanished_rename_admits_with_fifteen_incomplete_retirements() -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    let repository = DatabaseRepository::with_retire_wait(Duration::from_secs(2));
    let mut tickets = Vec::new();
    for index in 0..15 {
        let parent = root.path().join(format!("retired-{index}"));
        std::fs::create_dir(&parent)?;
        let target = test_target(&parent.join("held.db3"));
        let (key, entry, _) = repository.entry(&target, None)?;
        tickets.push(
            entry
                .connections
                .enter()
                .ok_or_else(|| Error::Conflict("fixture gate closed".into()))?,
        );
        entry.leases.close();
        let mut capacity = repository.reserve_retirement_capacity(Instant::now() + WAIT, None)?;
        let mut state = repository.state.lock().map_err(repository_state_poisoned)?;
        let disposal = state.publish_retirement(&key, &entry)?;
        capacity.publish(&mut state);
        let removed = state.entries.remove(&key);
        drop(state);
        drop(entry.pool.write().take());
        drop(removed);
        drop(disposal);
    }
    assert_eq!(
        repository
            .state
            .lock()
            .map_err(repository_state_poisoned)?
            .retired
            .len(),
        15
    );
    let old = root.path().join("old.db3");
    let new = root.path().join("new.db3");
    let key = committed_fixture(&repository, &old)?;
    std::fs::rename(&old, &new)?;
    assert_committed(&repository, &new)?;
    let state = repository.state.lock().map_err(repository_state_poisoned)?;
    assert!(!state.entries.contains_key(&key));
    assert_eq!(state.retired.len(), 15);
    assert_eq!(state.retirement_reservations, 0);
    drop(state);
    drop(tickets);
    Ok(())
}
