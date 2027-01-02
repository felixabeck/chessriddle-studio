#[cfg(windows)]
#[test]
fn windows_created_failure_removes_leaf_and_allows_retry_through_public_wrappers() {
    for failure in ["identity", "admission", "reopen"] {
        for open_or_create in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let parent = windows_test_parent(root.path());
            win::CREATED_TEST_CONTROLS.with(|slot| {
                *slot.borrow_mut() = win::CreatedTestControls {
                    identity_failure: failure == "identity",
                    reopen_failure: failure == "reopen",
                    ..Default::default()
                }
            });
            crate::infra::inode_ownership::WINDOWS_CREATED_ADMISSION_FAILURE
                .with(|slot| slot.set(failure == "admission"));
            let result = if open_or_create {
                open_or_create_regular_at(&parent, OsStr::new("retry"))
            } else {
                create_regular_at(&parent, OsStr::new("retry"), NewEntryAccess::Private)
                    .map(|(file, _)| file)
            };
            let expected = format!("injected created-file {failure} failure");
            assert!(result.unwrap_err().diagnostic().contains(&expected));
            assert!(
                !root.path().join("retry").exists(),
                "failed exclusive create left its leaf behind"
            );
            let (file, identity) = if open_or_create {
                let file = open_or_create_regular_at(&parent, OsStr::new("retry")).unwrap();
                let identity = file.identity();
                (file, identity)
            } else {
                create_regular_at(&parent, OsStr::new("retry"), NewEntryAccess::Private).unwrap()
            };
            assert_eq!(file.identity(), identity);
            assert_eq!(
                identity,
                crate::infra::path_authority::opened_file_identity(&file).unwrap()
            );
        }
    }
}

#[cfg(windows)]
#[test]
fn windows_created_owner_permits_strict_sharing_and_synchronous_read_write() {
    use std::io::{Seek, SeekFrom};
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};

    for open_or_create in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let parent = windows_test_parent(root.path());
        let (mut owner, identity) = if open_or_create {
            let owner = open_or_create_regular_at(&parent, OsStr::new("ordinary")).unwrap();
            let identity = owner.identity();
            (owner, identity)
        } else {
            create_regular_at(&parent, OsStr::new("ordinary"), NewEntryAccess::Private).unwrap()
        };
        // The owner stays live through this strict open and both directions of I/O.
        // Returning the DELETE-capable creator makes this open fail with sharing violation.
        let mut strict = File::options()
            .read(true)
            .write(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE)
            .open(root.path().join("ordinary"))
            .expect("live ordinary owner must permit strict sharing");
        assert_eq!(owner.identity(), identity);
        assert_eq!(
            crate::infra::path_authority::opened_file_identity(&strict).unwrap(),
            identity
        );
        owner.write_all(b"owner").unwrap();
        let mut bytes = [0; 5];
        strict.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"owner");
        strict.seek(SeekFrom::Start(0)).unwrap();
        strict.write_all(b"probe").unwrap();
        owner.seek(SeekFrom::Start(0)).unwrap();
        owner.read_exact(&mut bytes).unwrap();
        assert_eq!(&bytes, b"probe");
    }
}

#[cfg(windows)]
#[test]
fn windows_created_reopen_keeps_moved_original_and_preserves_replacement() {
    use std::io::{Seek, SeekFrom};

    for open_or_create in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let parent = windows_test_parent(root.path());
        let path = root.path().join("leaf");
        let moved = root.path().join("moved");
        win::CREATED_TEST_CONTROLS.with(|slot| {
            *slot.borrow_mut() = win::CreatedTestControls {
                after_create: Some(Box::new(move || {
                    std::fs::rename(&path, moved).unwrap();
                    std::fs::write(path, b"sentinel").unwrap();
                })),
                ..Default::default()
            }
        });
        let (mut owner, identity) = if open_or_create {
            let owner = open_or_create_regular_at(&parent, OsStr::new("leaf")).unwrap();
            let identity = owner.identity();
            (owner, identity)
        } else {
            create_regular_at(&parent, OsStr::new("leaf"), NewEntryAccess::Private).unwrap()
        };
        let moved = File::open(root.path().join("moved")).unwrap();
        assert_eq!(
            crate::infra::path_authority::opened_file_identity(&moved).unwrap(),
            identity
        );
        owner.write_all(b"original").unwrap();
        owner.seek(SeekFrom::Start(0)).unwrap();
        let mut bytes = Vec::new();
        owner.read_to_end(&mut bytes).unwrap();
        assert_eq!(bytes, b"original");
        assert_eq!(
            std::fs::read(root.path().join("moved")).unwrap(),
            b"original"
        );
        assert_eq!(
            std::fs::read(root.path().join("leaf")).unwrap(),
            b"sentinel"
        );
    }
}

#[cfg(windows)]
#[test]
fn windows_created_cleanup_deletes_the_held_object_and_preserves_replacement() {
    let root = tempfile::tempdir().unwrap();
    let parent = windows_test_parent(root.path());
    let path = root.path().join("leaf");
    let moved = root.path().join("moved");
    win::CREATED_TEST_CONTROLS.with(|slot| {
        *slot.borrow_mut() = win::CreatedTestControls {
            identity_failure: true,
            after_create: Some(Box::new(move || {
                std::fs::rename(&path, moved).unwrap();
                std::fs::write(path, b"sentinel").unwrap();
            })),
            ..Default::default()
        }
    });
    assert!(create_regular_at(&parent, OsStr::new("leaf"), NewEntryAccess::Private).is_err());
    assert!(!root.path().join("moved").exists());
    assert_eq!(
        std::fs::read(root.path().join("leaf")).unwrap(),
        b"sentinel"
    );
}

#[cfg(windows)]
#[test]
fn windows_open_or_create_bounds_competing_changes_without_deleting_the_winner() {
    let root = tempfile::tempdir().unwrap();
    let parent = windows_test_parent(root.path());
    let path = root.path().join("racing");
    let remove = path.clone();
    let count = std::rc::Rc::new(std::cell::Cell::new(0));
    let attempts = count.clone();
    win::CREATED_TEST_CONTROLS.with(|slot| {
        *slot.borrow_mut() = win::CreatedTestControls {
            before_existing_open: Some(Box::new(move || {
                if remove.exists() {
                    std::fs::remove_file(&remove).unwrap();
                }
            })),
            before_create: Some(Box::new(move || {
                attempts.set(attempts.get() + 1);
                std::fs::write(&path, b"sentinel").unwrap();
            })),
            ..Default::default()
        }
    });
    let error = open_or_create_regular_at(&parent, OsStr::new("racing")).unwrap_err();
    assert!(error.diagnostic().contains("kept changing"));
    assert_eq!(count.get(), win::OPEN_OR_CREATE_RETRIES);
    assert_eq!(
        std::fs::read(root.path().join("racing")).unwrap(),
        b"sentinel"
    );
    win::CREATED_TEST_CONTROLS.with(|slot| *slot.borrow_mut() = Default::default());
}

#[cfg(windows)]
#[test]
fn windows_private_temp_handoff_failure_compensates_before_return() {
    for admission in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let parent = windows_test_parent(root.path());
        win::CREATED_TEST_CONTROLS.with(|slot| {
            *slot.borrow_mut() = win::CreatedTestControls {
                identity_failure: !admission,
                ..Default::default()
            }
        });
        crate::infra::inode_ownership::WINDOWS_CREATED_ADMISSION_FAILURE
            .with(|slot| slot.set(admission));
        let expected = if admission {
            "injected created-file admission failure"
        } else {
            "injected created-file identity failure"
        };
        assert!(win::create_temp(&parent, None, NewEntryAccess::Private)
            .unwrap_err()
            .diagnostic()
            .contains(expected));
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
        let (_, file, _) = win::create_temp(&parent, None, NewEntryAccess::Private).unwrap();
        drop(file);
    }
}

#[cfg(windows)]
#[test]
fn windows_created_cleanup_failure_preserves_sentinel_and_safe_error() {
    let root = tempfile::tempdir().unwrap();
    let parent = windows_test_parent(root.path());
    let path = root.path().join("sentinel");
    win::CREATED_TEST_CONTROLS.with(|slot| {
        *slot.borrow_mut() = win::CreatedTestControls {
            identity_failure: true,
            cleanup_failure: true,
            after_create: Some(Box::new(move || std::fs::write(path, b"sentinel").unwrap())),
            ..Default::default()
        }
    });
    let error =
        create_regular_at(&parent, OsStr::new("sentinel"), NewEntryAccess::Private).unwrap_err();
    let Error::OperationAndCleanup { primary, cleanup } = &error else {
        panic!("{error:?}")
    };
    assert!(primary.contains("identity failure"));
    assert!(cleanup.contains("disposition failure"));
    assert_eq!(
        std::fs::read(root.path().join("sentinel")).unwrap(),
        b"sentinel"
    );
    let wire = serde_json::to_value(&error).unwrap();
    assert_eq!(wire["category"], "operation-and-cleanup");
    assert_eq!(
        wire["message"],
        "Operation failed; temporary cleanup also failed"
    );
    assert!(!wire.to_string().contains("injected"));
}

#[cfg(windows)]
#[test]
fn windows_open_or_create_preserves_existing_and_appearing_file_bytes() {
    for appearing in [false, true] {
        let root = tempfile::tempdir().unwrap();
        let parent = windows_test_parent(root.path());
        let path = root.path().join("existing");
        if !appearing {
            std::fs::write(&path, b"sentinel").unwrap();
        }
        win::CREATED_TEST_CONTROLS.with(|slot| {
            *slot.borrow_mut() = win::CreatedTestControls {
                identity_failure: true,
                before_create: appearing.then(|| {
                    Box::new(move || std::fs::write(&path, b"sentinel").unwrap())
                        as Box<dyn FnMut()>
                }),
                ..Default::default()
            }
        });
        let file = open_or_create_regular_at(&parent, OsStr::new("existing")).unwrap();
        assert_eq!(
            file.identity(),
            crate::infra::path_authority::opened_file_identity(&file).unwrap()
        );
        assert_eq!(
            std::fs::read(root.path().join("existing")).unwrap(),
            b"sentinel"
        );
        win::CREATED_TEST_CONTROLS.with(|slot| *slot.borrow_mut() = Default::default());
    }
}

#[cfg(windows)]
use super::windows_test_parent;
use super::*;
use crate::infra::blocking::source_scan::{body_at_indent, braced_body, normalise, Literals};
use std::{
    io::{Read, Write},
    path::PathBuf,
    sync::{Arc, Mutex},
};

#[test]
fn advisory_lock_contends_then_acquires_after_holder_drops() -> std::io::Result<()> {
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("advisory.lock");
    let first = File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&path)?;
    let second = File::options().read(true).write(true).open(&path)?;
    lock_advisory_file(&first, AdvisoryLockMode::NonBlocking)
        .map_err(AdvisoryLockError::into_io_error)?;
    assert!(matches!(
        lock_advisory_file(&second, AdvisoryLockMode::NonBlocking),
        Err(AdvisoryLockError::HeldElsewhere(_))
    ));
    drop(first);
    retry_until_lock_released(|| {
        match lock_advisory_file(&second, AdvisoryLockMode::NonBlocking) {
            Ok(()) => Some(Ok(())),
            Err(AdvisoryLockError::HeldElsewhere(_)) => None,
            Err(AdvisoryLockError::Io(error)) => Some(Err(error)),
        }
    })
    .expect("advisory lock was not released within the deadline after the holder dropped")?;
    Ok(())
}

#[test]
fn advisory_lock_blocking_acquires_unheld_file() -> std::io::Result<()> {
    let directory = tempfile::tempdir()?;
    let file = File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .open(directory.path().join("advisory.lock"))?;
    lock_advisory_file(&file, AdvisoryLockMode::Blocking)
        .map_err(AdvisoryLockError::into_io_error)?;
    Ok(())
}

#[test]
fn advisory_lock_blocking_waits_for_holder_to_drop() -> std::io::Result<()> {
    use std::sync::mpsc;
    use std::time::Duration;
    let directory = tempfile::tempdir()?;
    let path = directory.path().join("advisory.lock");
    let first = File::options()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&path)?;
    let second = File::options().read(true).write(true).open(&path)?;
    lock_advisory_file(&first, AdvisoryLockMode::NonBlocking)
        .map_err(AdvisoryLockError::into_io_error)?;
    let (ready_tx, ready_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let thread = std::thread::spawn(move || {
        ready_tx.send(()).unwrap();
        let result = lock_advisory_file(&second, AdvisoryLockMode::Blocking);
        done_tx.send(result).unwrap();
    });
    ready_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    let pending = done_rx.recv_timeout(Duration::from_millis(200));
    drop(first);
    assert!(matches!(pending, Err(mpsc::RecvTimeoutError::Timeout)));
    done_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("blocking lock must complete after release")
        .map_err(AdvisoryLockError::into_io_error)?;
    thread.join().unwrap();
    Ok(())
}

#[test]
fn advisory_lock_unsupported_errors_are_platform_specific() {
    use AdvisoryLockPlatform::{Linux, MacOs, Windows};
    for (platform, unsupported, ordinary) in [
        (Linux, &[95, 38][..], &[37, 13][..]),
        (MacOs, &[102, 45, 78][..], &[77, 13][..]),
        (Windows, &[50, 1][..], &[33, 5][..]),
    ] {
        for &code in unsupported {
            assert!(
                advisory_lock_is_unsupported(code, platform),
                "{platform:?}: {code}"
            );
        }
        for &code in ordinary {
            assert!(
                !advisory_lock_is_unsupported(code, platform),
                "{platform:?}: {code}"
            );
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "macos"))]
#[test]
fn advisory_lock_literal_table_matches_native_errno() {
    use rustix::io::Errno;
    #[cfg(target_os = "linux")]
    let platform = AdvisoryLockPlatform::Linux;
    #[cfg(target_os = "macos")]
    let platform = AdvisoryLockPlatform::MacOs;
    for error in [Errno::OPNOTSUPP, Errno::NOTSUP, Errno::NOSYS] {
        assert!(advisory_lock_is_unsupported(error.raw_os_error(), platform));
    }
    assert!(!advisory_lock_is_unsupported(
        Errno::NOLCK.raw_os_error(),
        platform
    ));
}

#[cfg(windows)]
#[test]
fn advisory_lock_literal_table_matches_native_windows_errors() {
    use windows_sys::Win32::Foundation::{
        ERROR_INVALID_FUNCTION, ERROR_LOCK_VIOLATION, ERROR_NOT_SUPPORTED,
    };
    for code in [ERROR_NOT_SUPPORTED, ERROR_INVALID_FUNCTION] {
        assert!(advisory_lock_is_unsupported(
            code as i32,
            AdvisoryLockPlatform::Windows
        ));
    }
    assert!(!advisory_lock_is_unsupported(
        ERROR_LOCK_VIOLATION as i32,
        AdvisoryLockPlatform::Windows
    ));
}

#[test]
fn write_if_changed_leaves_identical_bytes_untouched() {
    let directory = tempfile::tempdir().expect("binding directory");
    let path = directory.path().join("generated.ts");

    write_if_changed(&path, "first").expect("create");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "first");

    let pinned = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000);
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(pinned)
        .unwrap();
    write_if_changed(&path, "first").expect("identical");
    assert_eq!(
        std::fs::metadata(&path).unwrap().modified().unwrap(),
        pinned
    );

    write_if_changed(&path, "second").expect("changed");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "second");
    assert_ne!(
        std::fs::metadata(&path).unwrap().modified().unwrap(),
        pinned
    );

    set_test_atomic_file_injector(Some(Arc::new(ParentSyncFault("uncertain"))));
    let uncertain = write_if_changed(&path, "third");
    set_test_atomic_file_injector(None);
    let message = format!("{:?}", uncertain.expect_err("uncertain commit"));
    assert!(message.contains("durability is uncertain"), "{message}");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "third");

    assert!(write_if_changed(directory.path(), "unreadable").is_err());
}

#[test]
fn write_if_changed_missing_entry_preserves_native_durability_classification() {
    use crate::error::ErrorCategory;

    struct RawParentSyncFault(i32);
    impl AtomicWriterInjector for RawParentSyncFault {
        fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == AtomicFileFaultPoint::ParentSync {
                Err(std::io::Error::from_raw_os_error(self.0))
            } else {
                Ok(())
            }
        }
    }

    #[cfg(unix)]
    let cases = [
        (libc::ENOENT, true, ErrorCategory::MissingResource),
        (libc::EACCES, false, ErrorCategory::Permission),
    ];
    #[cfg(windows)]
    let cases = [(
        windows_sys::Win32::Foundation::ERROR_BAD_NETPATH as i32,
        false,
        ErrorCategory::Io,
    )];
    for (code, missing, category) in cases {
        let directory = tempfile::tempdir().expect("binding directory");
        let path = directory.path().join("generated.ts");
        set_test_atomic_file_injector(Some(Arc::new(RawParentSyncFault(code))));
        let result = write_if_changed(&path, "committed bytes");
        set_test_atomic_file_injector(None);

        let error = result.expect_err("parent sync fault must report an uncertain commit");
        assert_eq!(error.is_missing_entry(), missing);
        assert_eq!(error.category(), category);
        assert!(error
            .diagnostic()
            .contains("replaced, but durability is uncertain"));
        assert!(matches!(error, Error::Io(error) if error.raw_os_error().is_none()));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "committed bytes");
    }
}

/// The module's dual-cfg parent pair, so a test that needs only `std::fs` plus a retained
/// parent handle runs on both targets instead of being gated to unix by its fixture.
fn test_parent(path: &std::path::Path) -> File {
    #[cfg(unix)]
    {
        File::open(path).expect("open parent")
    }
    #[cfg(windows)]
    {
        windows_test_parent(path)
    }
}

fn enumerated_entry(parent: &File, leaf: &OsStr) -> DirectoryEntry {
    enumerated_directory_entry_for_test(parent, leaf)
}

fn opened_modified_seconds(file: &impl crate::infra::inode_ownership::FileMetadata) -> i64 {
    let metadata = file.metadata().expect("retained metadata");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        metadata.mtime()
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        win::filetime_to_unix_seconds(metadata.last_write_time() as i64)
    }
}

#[test]
fn installed_file_seconds_match_pre_epoch_enumeration() {
    let directory = tempfile::tempdir().expect("directory");
    let parent = test_parent(directory.path());
    let leaf = OsStr::new("old.pgn");
    let installed = atomic_replace_at_identified(&parent, leaf, NewEntryAccess::Private, |file| {
        file.write_all(b"*").map_err(io)?;
        file.set_modified(SystemTime::UNIX_EPOCH - std::time::Duration::from_secs(1))
            .map_err(io)
    })
    .expect("install");
    installed.outcome.expect_durable();
    let listed = enumerated_entry(&parent, leaf);
    assert!(installed.modified_seconds < 0);
    assert_eq!(installed.modified_seconds, listed.modified_seconds);
    assert_eq!(installed.identity, listed.identity);
}

#[test]
fn post_rename_metadata_failure_keeps_pre_rename_seconds() {
    for modified in [
        SystemTime::UNIX_EPOCH - std::time::Duration::from_secs(1),
        SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000),
    ] {
        let directory = tempfile::tempdir().expect("directory");
        let parent = test_parent(directory.path());
        let leaf = OsStr::new("target");
        let mut fallback_seconds = None;
        set_test_atomic_file_injector(Some(Arc::new(Fault(
            Some(AtomicFileFaultPoint::PostRenameMetadata),
            None,
            Arc::new(Mutex::new(Vec::new())),
        ))));
        let result = atomic_replace_at_identified(&parent, leaf, NewEntryAccess::Private, |file| {
            file.write_all(b"new").map_err(io)?;
            file.set_modified(modified).map_err(io)?;
            fallback_seconds = Some(opened_modified_seconds(file));
            Ok(())
        });
        set_test_atomic_file_injector(None);
        let installed = result.expect("committed install retains fallback metadata");
        assert!(matches!(
            installed.outcome,
            AtomicFileOutcome::CommittedDurabilityUncertain(_)
        ));
        assert_eq!(Some(installed.modified_seconds), fallback_seconds);
        assert_eq!(installed.identity, enumerated_entry(&parent, leaf).identity);
    }
}

#[cfg(unix)]
#[test]
fn post_rename_seconds_follow_the_retained_descriptor_across_a_swap() {
    struct SwapInstalledFile(PathBuf);
    impl AtomicWriterInjector for SwapInstalledFile {
        fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == AtomicFileFaultPoint::PostRenameMetadata {
                std::fs::rename(&self.0, self.0.with_extension("saved"))?;
                std::fs::write(&self.0, b"replacement")?;
                File::options()
                    .write(true)
                    .open(&self.0)?
                    .set_modified(SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(777))?;
            }
            Ok(())
        }
    }
    let directory = tempfile::tempdir().expect("directory");
    let parent = test_parent(directory.path());
    let leaf = OsStr::new("target");
    set_test_atomic_file_injector(Some(Arc::new(SwapInstalledFile(
        directory.path().join(leaf),
    ))));
    let result = atomic_replace_at_identified(&parent, leaf, NewEntryAccess::Private, |file| {
        file.write_all(b"installed").map_err(io)?;
        file.set_modified(SystemTime::UNIX_EPOCH - std::time::Duration::from_secs(1))
            .map_err(io)
    });
    set_test_atomic_file_injector(None);
    let installed = result.expect("install");
    installed.outcome.expect_durable();
    let saved = enumerated_entry(&parent, OsStr::new("target.saved"));
    let replacement = enumerated_entry(&parent, leaf);
    assert_eq!(installed.modified_seconds, saved.modified_seconds);
    assert_eq!(installed.identity, saved.identity);
    assert_ne!(installed.modified_seconds, replacement.modified_seconds);
    assert_ne!(installed.identity, replacement.identity);
}

#[cfg(unix)]
fn inode(path: &std::path::Path) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    let metadata = std::fs::symlink_metadata(path).expect("metadata");
    (metadata.dev(), metadata.ino())
}

#[test]
fn bounded_reader_accepts_zero_and_exact_limits_and_detects_one_excess_byte() {
    let mut empty = std::io::Cursor::new(Vec::<u8>::new());
    assert_eq!(
        read_bounded_bytes(&mut empty, 0, 0, "too large", || Ok(())).unwrap(),
        b""
    );
    let mut exact = std::io::Cursor::new(b"exact".to_vec());
    assert_eq!(
        read_bounded_bytes(&mut exact, u64::MAX, 5, "too large", || Ok(())).unwrap(),
        b"exact"
    );
    let mut excess = std::io::Cursor::new(b"excess".to_vec());
    assert!(matches!(
        read_bounded_bytes(&mut excess, 0, 5, "too large", || Ok(())),
        Err(Error::ResourceLimit(_))
    ));
    assert_eq!(excess.position(), 6, "reader consumes only cap plus one");
}

#[test]
fn bounded_reader_retries_interrupted_and_propagates_io_and_checkpoint_errors() {
    struct InterruptedOnce {
        interrupted: bool,
        bytes: std::io::Cursor<Vec<u8>>,
    }
    impl Read for InterruptedOnce {
        fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
            if !self.interrupted {
                self.interrupted = true;
                return Err(std::io::Error::from(std::io::ErrorKind::Interrupted));
            }
            self.bytes.read(output)
        }
    }
    let mut interrupted = InterruptedOnce {
        interrupted: false,
        bytes: std::io::Cursor::new(b"ok".to_vec()),
    };
    assert_eq!(
        read_bounded_bytes(&mut interrupted, 2, 2, "too large", || Ok(())).unwrap(),
        b"ok"
    );

    let mut interrupted_then_cancelled = InterruptedOnce {
        interrupted: false,
        bytes: std::io::Cursor::new(b"unread".to_vec()),
    };
    let mut checkpoints = 0;
    let error = read_bounded_bytes(&mut interrupted_then_cancelled, 6, 6, "too large", || {
        checkpoints += 1;
        if checkpoints == 3 {
            Err(Error::Cancellation)
        } else {
            Ok(())
        }
    })
    .unwrap_err();
    assert!(matches!(error, Error::Cancellation));
    assert_eq!(interrupted_then_cancelled.bytes.position(), 0);

    let mut failed = std::io::repeat(0).take(1);
    let error = read_bounded_bytes(&mut failed, 1, 1, "too large", || Err(Error::Cancellation))
        .unwrap_err();
    assert!(matches!(error, Error::Cancellation));

    struct FailedReader;
    impl Read for FailedReader {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            Err(std::io::Error::other("read failed"))
        }
    }
    assert!(matches!(
        read_bounded_bytes(&mut FailedReader, 0, 1, "too large", || Ok(())),
        Err(Error::Io(_))
    ));
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_classifies_without_following() {
    use std::os::unix::fs::symlink;
    use std::os::unix::net::UnixListener;
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    std::fs::create_dir(&directory).unwrap();
    let regular = root.path().join("regular");
    std::fs::write(&regular, b"regular").unwrap();
    symlink(&directory, root.path().join("outside-link")).unwrap();
    symlink(&regular, root.path().join("file-link")).unwrap();
    let handle = File::open(root.path()).unwrap();
    let _socket = UnixListener::bind(root.path().join("socket")).unwrap();
    let entries =
        read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true).unwrap();
    assert_eq!(entries.len(), 5);
    assert_eq!(
        entries
            .iter()
            .find(|entry| entry.name == "regular")
            .unwrap()
            .kind,
        DirectoryEntryKind::RegularFile
    );
    assert_eq!(
        entries
            .iter()
            .find(|entry| entry.name == "directory")
            .unwrap()
            .kind,
        DirectoryEntryKind::Directory
    );
    assert_eq!(
        entries
            .iter()
            .filter(|entry| entry.kind == DirectoryEntryKind::Other)
            .count(),
        3
    );
    for entry in entries {
        assert_ne!(entry.name, ".");
        assert_ne!(entry.name, "..");
        assert_eq!(entry.identity, inode(&root.path().join(&entry.name)));
    }
}

#[test]
fn directory_listing_bound_counts_names_before_filtering_and_preserves_none() -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    #[cfg(unix)]
    let dir = File::open(root.path())?;
    #[cfg(windows)]
    let dir = win::open_directory_path(root.path(), false)?;
    let token = CancellationToken::new();
    for index in 0..MAX_DIRECTORY_LISTING_ENTRIES {
        std::fs::write(root.path().join(format!("{index}.txt")), b"")?;
    }
    let exact = read_directory_entries_at(
        &dir,
        &token,
        Some(MAX_DIRECTORY_LISTING_ENTRIES),
        &mut |_| true,
    )?;
    assert_eq!(exact.len(), MAX_DIRECTORY_LISTING_ENTRIES);
    std::fs::write(root.path().join("overflow.txt"), b"")?;
    for keep_all in [true, false] {
        assert!(matches!(
            read_directory_entries_at(
                &dir,
                &token,
                Some(MAX_DIRECTORY_LISTING_ENTRIES),
                &mut |_| keep_all
            ),
            Err(ref error) if matches!(error.unlabelled(), Error::ResourceLimit(_))
        ));
    }
    let unbounded = read_directory_entries_at(&dir, &token, None, &mut |_| true)?;
    assert_eq!(unbounded.len(), MAX_DIRECTORY_LISTING_ENTRIES + 1);
    token.cancel();
    assert!(matches!(
        read_directory_entries_at(
            &dir,
            &token,
            Some(MAX_DIRECTORY_LISTING_ENTRIES),
            &mut |_| true
        ),
        Err(Error::Cancellation)
    ));
    Ok(())
}

#[cfg(unix)]
#[test]
fn directory_listing_bound_cancellation_precedes_next_name() -> Result<(), Error> {
    let root = tempfile::tempdir()?;
    std::fs::write(root.path().join("a"), b"")?;
    std::fs::write(root.path().join("b"), b"")?;
    let dir = File::open(root.path())?;
    let token = CancellationToken::new();
    let result = read_directory_entries_at(&dir, &token, Some(1), &mut |_| {
        token.cancel();
        false
    });
    assert!(matches!(result, Err(Error::Cancellation)));
    Ok(())
}

#[test]
fn directory_listing_bound_resource_limit_serializes_command_category(
) -> Result<(), serde_json::Error> {
    let error = Error::ResourceLimit("directory listing exceeded 4096 entries".into());
    let payload = serde_json::to_value(&error)?;
    assert_eq!(payload["category"], "resource-limit");
    assert_eq!(payload["tag"], "backend-error");
    Ok(())
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_stats_only_after_keep() {
    let root = tempfile::tempdir().unwrap();
    for name in ["a", "b", "c"] {
        std::fs::write(root.path().join(name), name).unwrap();
    }
    let events = Arc::new(Mutex::new(Vec::<String>::new()));
    let hook_events = Arc::clone(&events);
    set_read_directory_pre_stat_hook(Some(Box::new(move |name| {
        hook_events
            .lock()
            .unwrap()
            .push(format!("stat:{}", name.to_string_lossy()));
    })));
    let keep_events = Arc::clone(&events);
    let root_path = root.path().to_path_buf();
    let mut keep = move |name: &OsStr| {
        keep_events
            .lock()
            .unwrap()
            .push(format!("keep:{}", name.to_string_lossy()));
        if name != OsStr::new("b") {
            std::fs::remove_file(root_path.join(name)).unwrap();
            false
        } else {
            true
        }
    };
    let handle = File::open(root.path()).unwrap();
    let result = read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut keep);
    set_read_directory_pre_stat_hook(None);
    assert!(result.is_ok());
    let log = events.lock().unwrap().clone();
    assert_eq!(
        log.iter()
            .filter(|event| event.starts_with("stat:"))
            .count(),
        1
    );
    let stat_index = log.iter().position(|event| event == "stat:b").unwrap();
    let keep_index = log.iter().position(|event| event == "keep:b").unwrap();
    assert!(keep_index < stat_index);
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_checks_cancellation_before_opening() {
    let root = tempfile::tempdir().unwrap();
    let file = root.path().join("file");
    std::fs::write(&file, b"file").unwrap();
    let descriptor = File::open(file).unwrap();
    let token = CancellationToken::new();
    token.cancel();
    assert!(matches!(
        read_directory_entries_at(&descriptor, &token, None, &mut |_| true),
        Err(Error::Cancellation)
    ));
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_skips_the_stat_once_keep_cancels() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("a"), b"a").unwrap();
    std::fs::write(root.path().join("b"), b"b").unwrap();
    let token = CancellationToken::new();
    let worker = token.clone();
    let fired = Arc::new(Mutex::new(false));
    let observed = Arc::clone(&fired);
    set_read_directory_pre_stat_hook(Some(Box::new(move |_| {
        *observed.lock().unwrap() = true;
    })));
    let handle = File::open(root.path()).unwrap();
    let result = read_directory_entries_at(&handle, &token, None, &mut |_| {
        worker.cancel();
        true
    });
    set_read_directory_pre_stat_hook(None);
    assert!(matches!(result, Err(Error::Cancellation)));
    assert!(!*fired.lock().unwrap());
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_checks_cancellation_at_end_of_stream() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("a"), b"a").unwrap();
    let token = CancellationToken::new();
    let worker = token.clone();
    set_read_directory_pre_stat_hook(Some(Box::new(move |_| worker.cancel())));
    let handle = File::open(root.path()).unwrap();
    let result = read_directory_entries_at(&handle, &token, None, &mut |_| true);
    set_read_directory_pre_stat_hook(None);
    assert!(matches!(result, Err(Error::Cancellation)));
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_fails_for_an_entry_removed_before_stat() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("a");
    std::fs::write(&path, b"a").unwrap();
    let remove = path.clone();
    set_read_directory_pre_stat_hook(Some(Box::new(move |_| {
        std::fs::remove_file(&remove).unwrap();
    })));
    let handle = File::open(root.path()).unwrap();
    let result = read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true);
    set_read_directory_pre_stat_hook(None);
    assert!(
        matches!(result, Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound)
    );
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_refuses_a_removed_directory() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    std::fs::create_dir(&directory).unwrap();
    let handle = File::open(&directory).unwrap();
    std::fs::remove_dir(&directory).unwrap();
    assert!(matches!(
        read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true),
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::NotFound
    ));
}

#[cfg(unix)]
#[test]
fn held_matches_path_compares_the_held_and_named_identities() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    std::fs::create_dir(&directory).unwrap();
    let handle = File::open(&directory).unwrap();

    assert!(held_matches_path(&handle, &directory).unwrap());
    std::fs::remove_dir(&directory).unwrap();
    assert!(!held_matches_path(&handle, &directory).unwrap());
    std::fs::create_dir(&directory).unwrap();
    assert!(!held_matches_path(&handle, &directory).unwrap());
}

#[cfg(unix)]
fn assert_directory_removed_during_enumeration(error: &Error) {
    assert!(matches!(
        error,
        Error::Io(error)
            if error.kind() == std::io::ErrorKind::NotFound
                && error.to_string() == "directory was removed during enumeration"
    ));
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_refuses_a_directory_removed_after_the_walk() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join("entry"), b"entry").unwrap();
    let handle = File::open(&directory).unwrap();
    let injector = Arc::new(PostWalkMutation::new(
        directory.clone(),
        PostWalkAction::Remove,
    ));

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true)
    };

    let error = result.expect_err("post-walk removal must be refused");
    assert_directory_removed_during_enumeration(&error);
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_rejects_a_same_name_directory_replacement() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join("entry"), b"entry").unwrap();
    let handle = File::open(&directory).unwrap();
    let injector = Arc::new(PostWalkMutation::new(
        directory.clone(),
        PostWalkAction::ReplaceWithSentinel,
    ));

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true)
    };

    let error = result.expect_err("same-name replacement must be refused");
    assert_directory_removed_during_enumeration(&error);
    assert_eq!(
        std::fs::read(directory.join("sentinel")).unwrap(),
        b"sentinel"
    );
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_accepts_a_directory_renamed_after_the_walk() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    let moved = root.path().join("moved");
    std::fs::create_dir(&directory).unwrap();
    std::fs::write(directory.join("entry"), b"entry").unwrap();
    let handle = File::open(&directory).unwrap();
    let injector = Arc::new(PostWalkMutation::new(
        directory,
        PostWalkAction::RenameAway {
            destination: moved.clone(),
        },
    ));

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true)
    };

    assert!(
        result.is_ok(),
        "rename-away must preserve the held directory"
    );
    assert!(moved.join("entry").is_file());
}

#[cfg(unix)]
#[test]
fn read_directory_entries_at_keeps_cancellation_precedence_at_the_post_walk_point() {
    let root = tempfile::tempdir().unwrap();
    let directory = root.path().join("directory");
    std::fs::create_dir(&directory).unwrap();
    let handle = File::open(&directory).unwrap();
    let token = CancellationToken::new();
    let injector = Arc::new(
        PostWalkMutation::new(directory, PostWalkAction::Remove).with_cancellation(token.clone()),
    );

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        read_directory_entries_at(&handle, &token, None, &mut |_| true)
    };

    assert!(matches!(result, Err(Error::Cancellation)));
}

#[cfg(target_os = "macos")]
#[test]
fn read_directory_entries_at_maps_getpath_enotdir_to_removed_directory() {
    let root = tempfile::tempdir().unwrap();
    let parent = root.path().join("parent");
    let directory = parent.join("directory");
    std::fs::create_dir_all(&directory).unwrap();
    let handle = File::open(&directory).unwrap();
    let injector = Arc::new(PostWalkMutation::new(
        directory,
        PostWalkAction::RemoveParentAndCreateFile {
            parent: parent.clone(),
        },
    ));

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        read_directory_entries_at(&handle, &CancellationToken::new(), None, &mut |_| true)
    };

    let error = result.expect_err("parent replacement must be refused");
    assert_directory_removed_during_enumeration(&error);
    assert!(std::fs::metadata(parent).unwrap().is_file());
}

#[test]
fn directory_types_carry_no_pathname() {
    // Both types cross from an enumeration to a later identity check, so what must stay true
    // is the field set: a leaf name, a kind, an identity and a timestamp — never a pathname a
    // caller could feed back, and never one the OS would re-walk. The fields are
    // platform-neutral since the Windows listing arm landed, so the assertion is on the
    // declared fields rather than on a `#[cfg(unix)]` shape; an added `Path`, `PathBuf`,
    // `OsString` path or `String` path field reddens it on every target.
    fn declared_fields(body: &str) -> Vec<(String, String)> {
        body.lines()
            .skip(1)
            .map(str::trim)
            .filter(|line| {
                !line.is_empty()
                    && !line.starts_with("//")
                    && !line.starts_with("#[")
                    && !line.starts_with('}')
            })
            .map(|line| {
                let line = line.trim_end_matches(',');
                let (name, kind) = line.split_once(": ").unwrap_or((line, ""));
                (
                    name.rsplit(' ').next().unwrap_or(name).to_owned(),
                    kind.to_owned(),
                )
            })
            .collect()
    }

    let source = include_str!("../fs.rs");
    let directory = body_at_indent(source, "pub struct DirectoryEntry {");
    assert_eq!(
        declared_fields(directory),
        vec![
            ("name".to_owned(), "OsString".to_owned()),
            ("kind".to_owned(), "DirectoryEntryKind".to_owned()),
            ("identity".to_owned(), "(u64, u64)".to_owned()),
            ("modified_seconds".to_owned(), "i64".to_owned()),
        ],
        "DirectoryEntry field set changed: {directory}"
    );
    let capability_source = crate::infra::path_authority::test_source_files::production_source();
    let capability = body_at_indent(capability_source, "pub(crate) struct CapabilityDirectory {");
    assert_eq!(
        declared_fields(capability),
        vec![("directory".to_owned(), "fs::File".to_owned())],
        "CapabilityDirectory field set changed: {capability}"
    );
    for (name, kind) in declared_fields(directory)
        .into_iter()
        .chain(declared_fields(capability))
    {
        let lowercase = format!("{name} {kind}").to_lowercase();
        assert!(
            !lowercase.contains("path"),
            "directory types must carry identity, never a pathname: {name}: {kind}"
        );
    }
}

#[test]
fn mark_engine_executable_uses_checked_raw_mode() {
    let source = include_str!("../path_authority/resolved.rs");
    let body = braced_body(source, "pub(crate) fn mark_engine_executable(");
    let compact: String = normalise(&source[body.clone()], Literals::Blank)
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    assert!(compact.contains("Mode::from_raw_mode(crate::infra::fs::raw_mode_from(mode)?)"));
    assert_eq!(compact.matches("from_raw_mode(").count(), 1);
    assert!(!normalise(&source[body], Literals::Blank).contains(" as "));
}

#[test]
fn bounded_reader_checks_cancellation_between_reads_and_after_eof() {
    struct OneByteReader(std::io::Cursor<Vec<u8>>);
    impl Read for OneByteReader {
        fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
            self.0.read(&mut output[..1])
        }
    }
    let mut between = OneByteReader(std::io::Cursor::new(b"two".to_vec()));
    let mut checkpoints = 0;
    let error = read_bounded_bytes(&mut between, 3, 3, "too large", || {
        checkpoints += 1;
        if checkpoints == 3 {
            Err(Error::Cancellation)
        } else {
            Ok(())
        }
    })
    .unwrap_err();
    assert!(matches!(error, Error::Cancellation));
    assert_eq!(between.0.position(), 1);

    use std::{cell::Cell, rc::Rc};
    struct EofSignallingReader {
        bytes: std::io::Cursor<Vec<u8>>,
        saw_eof: Rc<Cell<bool>>,
    }
    impl Read for EofSignallingReader {
        fn read(&mut self, output: &mut [u8]) -> std::io::Result<usize> {
            let read = self.bytes.read(output)?;
            if read == 0 {
                self.saw_eof.set(true);
            }
            Ok(read)
        }
    }
    let saw_eof = Rc::new(Cell::new(false));
    let checkpoint_eof = Rc::clone(&saw_eof);
    let mut after_eof = EofSignallingReader {
        bytes: std::io::Cursor::new(b"done".to_vec()),
        saw_eof,
    };
    let error = read_bounded_bytes(&mut after_eof, 4, 4, "too large", || {
        if checkpoint_eof.get() {
            Err(Error::Cancellation)
        } else {
            Ok(())
        }
    })
    .unwrap_err();
    assert!(matches!(error, Error::Cancellation));
    assert_eq!(after_eof.bytes.position(), 4);
}

#[cfg(unix)]
#[test]
fn verified_parent_rejects_an_intermediate_symlink_swap() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let nested = root.join("nested");
    let outside = temp.path().join("outside");
    std::fs::create_dir(&root).expect("root");
    std::fs::create_dir(&nested).expect("nested");
    std::fs::create_dir(&outside).expect("outside");
    let entry = nested.join("game.pgn");
    std::fs::write(&entry, b"trusted").expect("entry");
    std::fs::write(outside.join("game.pgn"), b"outside").expect("outside entry");
    let expected = inode(&entry);
    std::fs::rename(&nested, root.join("nested-old")).expect("move nested");
    std::os::unix::fs::symlink(&outside, &nested).expect("swap link");

    assert!(matches!(
        open_verified_parent(&entry, expected, false, ParentAccess::Readable),
        Err(Error::Io(_))
    ));
    assert_eq!(
        std::fs::read(outside.join("game.pgn")).expect("outside intact"),
        b"outside"
    );
}

#[cfg(unix)]
#[test]
fn verified_directory_refuses_a_mismatched_identity() {
    let temp = tempfile::tempdir().expect("tempdir");
    let opened_path = temp.path().join("opened");
    let expected_path = temp.path().join("expected");
    std::fs::create_dir(&opened_path).expect("opened directory");
    std::fs::create_dir(&expected_path).expect("expected directory");
    let opened = File::open(&opened_path).expect("opened descriptor");

    assert!(matches!(
        VerifiedDir::new(opened, inode(&expected_path)),
        Err(Error::Conflict(_))
    ));
}

#[cfg(unix)]
#[test]
fn open_verified_directory_contains_exactly_one_openat() {
    let source = include_str!("../fs.rs");
    let body = body_at_indent(source, "fn open_verified_directory(");
    assert_eq!(body.matches("openat").count(), 1, "{body}");
}

#[cfg(unix)]
#[test]
fn open_regular_at_opens_exact_regular_file_bytes() {
    let temp = tempfile::tempdir().expect("tempdir");
    std::fs::write(temp.path().join("track.mp3"), b"exact bytes").expect("write file");
    let parent = File::open(temp.path()).expect("open parent");
    let mut opened = open_regular_at(
        &parent,
        OsStr::new("track.mp3"),
        RegularFileAccess::ReadOnly,
    )
    .expect("open leaf");
    let mut bytes = Vec::new();
    opened.read_to_end(&mut bytes).expect("read leaf");
    assert_eq!(bytes, b"exact bytes");
}

#[cfg(unix)]
#[test]
fn open_regular_at_supports_explicit_read_write_access() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("game.pgn");
    std::fs::write(&path, b"old").expect("write file");
    let parent = File::open(temp.path()).expect("open parent");
    let mut opened = open_regular_at(
        &parent,
        OsStr::new("game.pgn"),
        RegularFileAccess::ReadWrite,
    )
    .expect("open read/write");
    opened.write_all(b"!").expect("write descriptor");
    drop(opened);
    assert_eq!(std::fs::read(path).unwrap(), b"!ld");
}

#[cfg(unix)]
#[test]
fn open_regular_at_refuses_a_symlink_leaf() {
    let temp = tempfile::tempdir().expect("tempdir");
    std::fs::write(temp.path().join("target"), b"target").expect("write target");
    std::os::unix::fs::symlink("target", temp.path().join("link")).expect("link");
    let parent = File::open(temp.path()).expect("open parent");
    assert!(open_regular_at(&parent, OsStr::new("link"), RegularFileAccess::ReadOnly).is_err());
}

#[test]
fn native_export_dest_refuses_wrong_extension() {
    let temp = tempfile::tempdir().expect("tempdir");
    let path = temp.path().join("missing").join("board.jpg");
    let error = NativeExportDest::from_save_path(path.clone(), "png")
        .expect_err("wrong extension must be refused");
    assert!(
        matches!(&error, Error::InvalidInput(message) if message == "export must use .png extension"),
        "extension must be checked before the parent is opened: {error:?}"
    );
    assert!(!path.exists());
    assert!(!temp.path().join("missing").exists());
}

#[cfg(unix)]
#[test]
fn native_export_dest_refuses_symlink_leaf() {
    let temp = tempfile::tempdir().expect("tempdir");
    std::fs::write(temp.path().join("target.png"), b"target").expect("write target");
    let link = temp.path().join("board.png");
    std::os::unix::fs::symlink("target.png", &link).expect("link");
    let dest = NativeExportDest::from_save_path(link.clone(), "png").expect("dest");
    let error = dest
        .replace(|file| file.write_all(b"png").map_err(Error::from))
        .expect_err("symlink leaf must be refused");
    assert!(
        matches!(error, Error::InvalidInput(_)),
        "unexpected error: {error:?}"
    );
    assert!(std::fs::symlink_metadata(&link)
        .expect("link remains")
        .file_type()
        .is_symlink());
    assert_eq!(
        std::fs::read(temp.path().join("target.png")).unwrap(),
        b"target"
    );
}

#[cfg(unix)]
#[test]
fn native_export_dest_write_follows_held_parent_after_rename() {
    let temp = tempfile::tempdir().expect("tempdir");
    let original = temp.path().join("original");
    let moved = temp.path().join("moved");
    std::fs::create_dir(&original).expect("original");
    let dest = NativeExportDest::from_save_path(original.join("board.png"), "png").expect("dest");
    std::fs::rename(&original, &moved).expect("rename parent");
    std::fs::create_dir(&original).expect("replacement parent");
    let outcome = dest
        .replace(|file| file.write_all(b"png").map_err(Error::from))
        .expect("replace");
    assert!(matches!(outcome, AtomicFileOutcome::DurableCommit));
    assert_eq!(std::fs::read(moved.join("board.png")).unwrap(), b"png");
    assert!(!original.join("board.png").exists());
}

#[cfg(unix)]
#[test]
fn open_regular_at_refuses_a_directory_leaf() {
    let temp = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir(temp.path().join("directory")).expect("directory");
    let parent = File::open(temp.path()).expect("open parent");
    assert!(open_regular_at(
        &parent,
        OsStr::new("directory"),
        RegularFileAccess::ReadOnly
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn open_regular_at_refuses_a_fifo_leaf() {
    let temp = tempfile::tempdir().expect("tempdir");
    let fifo = temp.path().join("fifo");
    let status = std::process::Command::new("mkfifo")
        .arg(&fifo)
        .status()
        .expect("run mkfifo");
    assert!(status.success(), "mkfifo failed with {status}");
    let parent = File::open(temp.path()).expect("open parent");
    assert!(open_regular_at(&parent, OsStr::new("fifo"), RegularFileAccess::ReadOnly).is_err());
}

#[cfg(unix)]
#[test]
fn open_regular_at_refuses_a_multicomponent_leaf() {
    let temp = tempfile::tempdir().expect("tempdir");
    let parent = File::open(temp.path()).expect("open parent");
    assert!(open_regular_at(
        &parent,
        OsStr::new("nested/file"),
        RegularFileAccess::ReadOnly
    )
    .is_err());
}

#[cfg(unix)]
#[test]
fn open_regular_at_refuses_an_empty_leaf() {
    let temp = tempfile::tempdir().expect("tempdir");
    let parent = File::open(temp.path()).expect("open parent");
    assert!(open_regular_at(&parent, OsStr::new(""), RegularFileAccess::ReadOnly).is_err());
}

#[test]
fn create_regular_at_is_exclusive_and_returns_the_created_identity() {
    let temp = tempfile::tempdir().expect("tempdir");
    #[cfg(unix)]
    let parent = File::open(temp.path()).expect("open parent");
    #[cfg(windows)]
    let parent = windows_test_parent(temp.path());
    let (created, identity) =
        create_regular_at(&parent, OsStr::new("database.db3"), NewEntryAccess::Private)
            .expect("create regular leaf");
    assert_eq!(created.metadata().expect("created metadata").len(), 0);
    assert_eq!(
        entry_identity_at(&parent, OsStr::new("database.db3"), false).unwrap(),
        identity
    );
    match create_regular_at(&parent, OsStr::new("database.db3"), NewEntryAccess::Private) {
        Err(Error::Io(error)) => {
            assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists)
        }
        other => panic!("expected AlreadyExists, got {other:?}"),
    }
}

#[test]
fn create_dir_at_is_exclusive_and_reports_already_exists() {
    let temp = tempfile::tempdir().expect("tempdir");
    #[cfg(unix)]
    let parent = File::open(temp.path()).expect("open parent");
    #[cfg(windows)]
    let parent = windows_test_parent(temp.path());
    create_dir_at(&parent, OsStr::new("folder"), NewEntryAccess::Private)
        .expect("create directory");
    match create_dir_at(&parent, OsStr::new("folder"), NewEntryAccess::Private) {
        Err(Error::Io(error)) => {
            assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists)
        }
        other => panic!("expected AlreadyExists, got {other:?}"),
    }
}

#[test]
fn archive_staging_authority_exclusive_collision_and_bounded_retries() {
    let root = tempfile::tempdir().unwrap();
    let parent = test_parent(root.path());
    std::fs::create_dir(root.path().join("collision")).unwrap();
    std::fs::write(root.path().join("collision/foreign"), b"keep").unwrap();
    STAGING_DIRECTORY_NAMES
        .with(|slot| *slot.borrow_mut() = vec!["owned".into(), "collision".into()]);
    let staging = OwnedStagingDir::create_in(&parent, ".archive", NewEntryAccess::Private).unwrap();
    assert_eq!(staging.binding().1, OsStr::new("owned"));
    assert_eq!(
        std::fs::read(root.path().join("collision/foreign")).unwrap(),
        b"keep"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            root.path()
                .join("owned")
                .metadata()
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o700
        );
    }
    drop(staging);
    assert!(!root.path().join("owned").exists());
    STAGING_DIRECTORY_NAMES.with(|slot| {
        *slot.borrow_mut() = vec!["collision".into(); STAGING_DIRECTORY_CREATE_ATTEMPTS]
    });
    let error = OwnedStagingDir::create_in(&parent, ".archive", NewEntryAccess::Private)
        .err()
        .unwrap();
    assert!(
        matches!(error, Error::Io(ref error) if error.kind() == std::io::ErrorKind::AlreadyExists),
        "{error}"
    );
    assert!(STAGING_DIRECTORY_NAMES.with(|slot| slot.borrow().is_empty()));
    assert_eq!(
        std::fs::read(root.path().join("collision/foreign")).unwrap(),
        b"keep"
    );
}

#[test]
fn archive_staging_authority_post_create_failure_cleans_and_preserves_original_error() {
    let root = tempfile::tempdir().unwrap();
    let parent = test_parent(root.path());
    STAGING_DIRECTORY_NAMES.with(|slot| *slot.borrow_mut() = vec!["owned".into()]);
    let _reset = install_test_atomic_file_injector(Arc::new(ParentSyncFault(
        "archive initialization failure",
    )));
    let error = OwnedStagingDir::create_in(&parent, ".archive", NewEntryAccess::Private)
        .err()
        .unwrap();
    assert!(
        matches!(&error, Error::Io(error) if error.to_string() == "archive initialization failure"),
        "{error}"
    );
    assert!(
        !root.path().join("owned").exists(),
        "initialized owner must clean on parent sync failure"
    );
}

#[test]
fn archive_staging_authority_post_create_substitution_keeps_foreign_entry() {
    let root = tempfile::tempdir().unwrap();
    let parent = test_parent(root.path());
    STAGING_DIRECTORY_NAMES.with(|slot| *slot.borrow_mut() = vec!["owned".into()]);
    let path = root.path().to_path_buf();
    STAGING_DIRECTORY_INITIALIZED_HOOK.with(|slot| {
        *slot.borrow_mut() = Some(Box::new(move |_| {
            std::fs::rename(path.join("owned"), path.join("moved")).unwrap();
            std::fs::create_dir(path.join("owned")).unwrap();
            std::fs::write(path.join("owned/foreign"), b"keep").unwrap();
        }))
    });
    let _reset = install_test_atomic_file_injector(Arc::new(ParentSyncFault(
        "archive initialization failure",
    )));
    let error = OwnedStagingDir::create_in(&parent, ".archive", NewEntryAccess::Private)
        .err()
        .unwrap();
    assert!(
        matches!(&error, Error::Io(error) if error.to_string() == "archive initialization failure"),
        "{error}"
    );
    assert_eq!(
        std::fs::read(root.path().join("owned/foreign")).unwrap(),
        b"keep",
        "cleanup must preserve substituted staging entry"
    );
    assert!(root.path().join("moved").is_dir());
}

#[test]
fn create_dir_at_parent_sync_failure_is_io_for_adapter() {
    let temp = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(temp.path());
    set_test_atomic_file_injector(Some(Arc::new(ParentSyncFault("uncertain"))));
    let adapter = create_dir_at(&parent, OsStr::new("folder"), NewEntryAccess::Private);
    let committed = create_dir_at_committed(&parent, OsStr::new("other"), NewEntryAccess::Private);
    set_test_atomic_file_injector(None);
    assert!(
        matches!(adapter, Err(Error::Io(_))),
        "adapter must keep Error::Io: {adapter:?}"
    );
    assert!(temp.path().join("folder").is_dir());
    assert!(
        matches!(
            committed,
            Ok(AtomicFileOutcome::CommittedDurabilityUncertain(_))
        ),
        "committed path reports uncertainty: {committed:?}"
    );
    assert!(temp.path().join("other").is_dir());
}

#[test]
fn remove_empty_directory_at_removes_only_the_observed_empty_directory() {
    let temp = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(temp.path());
    create_dir_at(&parent, OsStr::new("empty"), NewEntryAccess::Private).expect("create empty");
    let identity = entry_identity_at(&parent, OsStr::new("empty"), true).expect("identity");
    remove_empty_directory_at(&parent, OsStr::new("empty"), identity).expect("remove empty");
    assert!(!temp.path().join("empty").exists());

    create_dir_at(&parent, OsStr::new("filled"), NewEntryAccess::Private).expect("create filled");
    std::fs::write(temp.path().join("filled/child.txt"), b"keep").expect("child");
    let filled = entry_identity_at(&parent, OsStr::new("filled"), true).expect("filled");
    let filled_error = remove_empty_directory_at(&parent, OsStr::new("filled"), filled)
        .expect_err("non-empty directory is not removed");
    assert!(
        filled_error.to_string().contains("not empty") || matches!(filled_error, Error::Io(_)),
        "{filled_error:?}"
    );
    assert_eq!(
        std::fs::read(temp.path().join("filled/child.txt")).expect("child intact"),
        b"keep"
    );

    std::fs::write(temp.path().join("file"), b"bytes").expect("file");
    let file_identity = entry_identity_at(&parent, OsStr::new("file"), false).expect("file");
    let file_error = remove_empty_directory_at(&parent, OsStr::new("file"), file_identity)
        .expect_err("a file is not removed as a directory");
    assert!(matches!(file_error, Error::Conflict(_)), "{file_error:?}");
    assert_eq!(
        std::fs::read(temp.path().join("file")).expect("file intact"),
        b"bytes"
    );
}

#[test]
fn ensure_directory_at_creates_a_missing_name_and_reopens_an_existing_one() {
    let temp = tempfile::tempdir().expect("tempdir");
    #[cfg(unix)]
    let parent = File::open(temp.path()).expect("open parent");
    #[cfg(windows)]
    let parent = windows_test_parent(temp.path());
    let created = ensure_directory_at(&parent, OsStr::new("folder"), NewEntryAccess::Private)
        .expect("create");
    let reopened = ensure_directory_at(&parent, OsStr::new("folder"), NewEntryAccess::Private)
        .expect("reopen");
    assert!(temp.path().join("folder").is_dir());
    assert_eq!(
        crate::infra::path_authority::opened_file_identity(&created).unwrap(),
        crate::infra::path_authority::opened_file_identity(&reopened).unwrap()
    );
}

/// Test 3: a symlink planted at the name after the exclusive create collided is refused by the
/// no-follow open, not followed.
#[cfg(unix)]
#[test]
fn ensure_directory_at_refuses_a_symlink_planted_after_the_collision() {
    let temp = tempfile::tempdir().expect("tempdir");
    let outside = temp.path().join("outside");
    let parent_path = temp.path().join("parent");
    std::fs::create_dir(&outside).unwrap();
    std::fs::create_dir_all(parent_path.join("child")).unwrap();
    let parent = File::open(&parent_path).expect("open parent");
    let child = parent_path.join("child");
    let target = outside.clone();
    set_ensure_directory_post_collision_hook(Some(Box::new(move || {
        std::fs::remove_dir(&child).unwrap();
        std::os::unix::fs::symlink(&target, &child).unwrap();
    })));
    let result = ensure_directory_at(&parent, OsStr::new("child"), NewEntryAccess::Private);
    set_ensure_directory_post_collision_hook(None);
    assert!(
        matches!(result, Err(Error::Io(_))),
        "a racing symlink must fail the open: {result:?}"
    );
    assert!(std::fs::symlink_metadata(parent_path.join("child"))
        .unwrap()
        .file_type()
        .is_symlink());
    assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
}

/// Test 2 at the helper: a symlink swapped in at the name before the create is not followed
/// either — the exclusive `mkdirat` collides with it and the no-follow open refuses it.
#[cfg(unix)]
#[test]
fn ensure_directory_at_refuses_a_symlink_planted_before_the_create() {
    let temp = tempfile::tempdir().expect("tempdir");
    let outside = temp.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    let parent = File::open(temp.path()).expect("open parent");
    let child = temp.path().join("child");
    let target = outside.clone();
    set_ensure_directory_pre_create_hook(Some(Box::new(move || {
        std::os::unix::fs::symlink(&target, &child).unwrap();
    })));
    let result = ensure_directory_at(&parent, OsStr::new("child"), NewEntryAccess::Private);
    set_ensure_directory_pre_create_hook(None);
    assert!(matches!(result, Err(Error::Io(_))), "{result:?}");
    assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
}

#[test]
fn ensure_directory_at_and_create_dir_at_refuse_non_single_leaves() {
    let temp = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir(temp.path().join("parent")).expect("parent");
    let parent = test_parent(&temp.path().join("parent"));
    for leaf in ["..", ".", "", "a/b"] {
        assert!(
            matches!(
                ensure_directory_at(&parent, OsStr::new(leaf), NewEntryAccess::Private),
                Err(Error::InvalidInput(_))
            ),
            "{leaf:?}"
        );
        assert!(
            matches!(
                create_dir_at(&parent, OsStr::new(leaf), NewEntryAccess::Private),
                Err(Error::InvalidInput(_))
            ),
            "{leaf:?}"
        );
    }
    assert!(!temp.path().join("a").exists());
}

#[test]
fn optional_regular_missing_leaf_is_success() {
    let temp = tempfile::tempdir().expect("tempdir");
    #[cfg(unix)]
    let parent = File::open(temp.path()).expect("open parent");
    #[cfg(windows)]
    let parent = windows_test_parent(temp.path());
    let missing = OsStr::new("sidecar.info");
    assert!(
        rename_optional_regular_at(&parent, missing, &parent, OsStr::new("other.info"))
            .expect("missing sidecar rename")
            .is_none()
    );
    remove_optional_regular_at(&parent, missing).expect("missing sidecar removal");
}

#[test]
fn rename_parent_sync_failures_preserve_commit_and_offer_every_parent() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct SyncFault(Arc<AtomicUsize>, usize);
    impl AtomicWriterInjector for SyncFault {
        fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == AtomicFileFaultPoint::ParentSync {
                let call = self.0.fetch_add(1, Ordering::SeqCst);
                if call >= self.1 {
                    return Err(std::io::Error::other(format!("rename sync {call}")));
                }
            }
            Ok(())
        }
    }
    for optional in [false, true] {
        for distinct in [false, true] {
            for fail_from in 0..=usize::from(distinct) {
                let temp = tempfile::tempdir().unwrap();
                let target_dir = if distinct {
                    let path = temp.path().join("target");
                    std::fs::create_dir(&path).unwrap();
                    path
                } else {
                    temp.path().to_path_buf()
                };
                let source = test_parent(temp.path());
                let target = test_parent(&target_dir);
                std::fs::write(temp.path().join("before"), b"identity and contents").unwrap();
                let expected = entry_identity_at(&source, OsStr::new("before"), false).unwrap();
                let calls = Arc::new(AtomicUsize::new(0));
                let _reset = install_test_atomic_file_injector(Arc::new(SyncFault(
                    calls.clone(),
                    fail_from,
                )));
                let capture = crate::error::LogCaptureScope::start();
                let outcome = if optional {
                    rename_optional_regular_at(
                        &source,
                        OsStr::new("before"),
                        &target,
                        OsStr::new("after"),
                    )
                    .unwrap()
                    .expect("present sidecar")
                } else {
                    rename_entry_at(
                        &source,
                        OsStr::new("before"),
                        expected,
                        false,
                        &target,
                        OsStr::new("after"),
                    )
                    .unwrap()
                };
                assert!(
                    matches!(outcome, AtomicFileOutcome::CommittedDurabilityUncertain(ref error) if error.to_string() == format!("rename sync {fail_from}"))
                );
                assert_eq!(calls.load(Ordering::SeqCst), if distinct { 2 } else { 1 });
                assert!(!temp.path().join("before").exists());
                assert_eq!(
                    std::fs::read(target_dir.join("after")).unwrap(),
                    b"identity and contents"
                );
                assert_eq!(
                    entry_identity_at(&target, OsStr::new("after"), false).unwrap(),
                    expected
                );
                if distinct && fail_from == 0 {
                    assert!(capture
                        .messages()
                        .iter()
                        .any(|line| line.contains("rename sync 1")));
                }
            }
        }
    }
}

#[test]
fn rename_refusals_do_not_commit_or_sync() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    struct CountSync(Arc<AtomicUsize>);
    impl AtomicWriterInjector for CountSync {
        fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
            if point == AtomicFileFaultPoint::ParentSync {
                self.0.fetch_add(1, Ordering::SeqCst);
            }
            Ok(())
        }
    }
    let temp = tempfile::tempdir().unwrap();
    let parent = test_parent(temp.path());
    std::fs::write(temp.path().join("source"), b"source").unwrap();
    std::fs::write(temp.path().join("occupied"), b"occupied").unwrap();
    let identity = entry_identity_at(&parent, OsStr::new("source"), false).unwrap();
    let calls = Arc::new(AtomicUsize::new(0));
    let _reset = install_test_atomic_file_injector(Arc::new(CountSync(calls.clone())));
    assert!(rename_entry_at(
        &parent,
        OsStr::new("source"),
        identity,
        false,
        &parent,
        OsStr::new("occupied")
    )
    .is_err());
    assert!(rename_optional_regular_at(
        &parent,
        OsStr::new("source"),
        &parent,
        OsStr::new("occupied")
    )
    .is_err());
    assert!(rename_entry_at(
        &parent,
        OsStr::new("source"),
        (identity.0, identity.1.wrapping_add(1)),
        false,
        &parent,
        OsStr::new("free")
    )
    .is_err());
    std::fs::create_dir(temp.path().join("directory")).unwrap();
    assert!(rename_optional_regular_at(
        &parent,
        OsStr::new("directory"),
        &parent,
        OsStr::new("free")
    )
    .is_err());
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink("source", temp.path().join("link")).unwrap();
        assert!(rename_optional_regular_at(
            &parent,
            OsStr::new("link"),
            &parent,
            OsStr::new("free")
        )
        .is_err());
        assert!(rename_entry_at(
            &parent,
            OsStr::new("link"),
            identity,
            false,
            &parent,
            OsStr::new("free")
        )
        .is_err());
    }
    assert!(rename_optional_regular_at(
        &parent,
        OsStr::new("missing"),
        &parent,
        OsStr::new("free")
    )
    .unwrap()
    .is_none());
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    assert_eq!(
        std::fs::read(temp.path().join("source")).unwrap(),
        b"source"
    );
    assert_eq!(
        std::fs::read(temp.path().join("occupied")).unwrap(),
        b"occupied"
    );
    assert!(!temp.path().join("free").exists());
}

#[test]
fn workspace_rename_collision_payload_is_opt_in_and_identity_conflicts_stay_distinct() {
    let temp = tempfile::tempdir().unwrap();
    let parent = test_parent(temp.path());
    std::fs::write(temp.path().join("source"), b"source").unwrap();
    std::fs::write(temp.path().join("occupied"), b"occupied").unwrap();
    let identity = entry_identity_at(&parent, OsStr::new("source"), false).unwrap();
    for optional in [false, true] {
        let error = if optional {
            rename_workspace_sidecar_at(
                &parent,
                OsStr::new("source"),
                &parent,
                OsStr::new("occupied"),
            )
            .unwrap_err()
        } else {
            rename_workspace_entry_at(
                &parent,
                OsStr::new("source"),
                identity,
                false,
                &parent,
                OsStr::new("occupied"),
            )
            .unwrap_err()
        };
        let payload = serde_json::to_value(error).unwrap();
        assert_eq!(payload["category"], "conflict");
        assert_eq!(payload["nameTaken"], true);
        let generic = if optional {
            rename_optional_regular_at(
                &parent,
                OsStr::new("source"),
                &parent,
                OsStr::new("occupied"),
            )
            .unwrap_err()
        } else {
            rename_entry_at(
                &parent,
                OsStr::new("source"),
                identity,
                false,
                &parent,
                OsStr::new("occupied"),
            )
            .unwrap_err()
        };
        assert!(serde_json::to_value(generic)
            .unwrap()
            .get("nameTaken")
            .is_none());
    }
    let stale = rename_workspace_entry_at(
        &parent,
        OsStr::new("source"),
        (identity.0, identity.1.wrapping_add(1)),
        false,
        &parent,
        OsStr::new("occupied"),
    )
    .unwrap_err();
    let payload = serde_json::to_value(stale).unwrap();
    assert_eq!(payload["category"], "conflict");
    assert!(payload.get("nameTaken").is_none());
    assert_eq!(
        std::fs::read(temp.path().join("source")).unwrap(),
        b"source"
    );
    assert_eq!(
        std::fs::read(temp.path().join("occupied")).unwrap(),
        b"occupied"
    );
    let permission = workspace_collision(Error::from(std::io::Error::from(
        std::io::ErrorKind::PermissionDenied,
    )));
    let payload = serde_json::to_value(permission).unwrap();
    assert_eq!(payload["category"], "permission");
    assert!(payload.get("nameTaken").is_none());
}

#[test]
fn forward_sidecar_publication_refuses_occupied_objects_without_following_them() {
    for kind in ["file", "directory", "link"] {
        #[cfg(not(unix))]
        if kind == "link" {
            continue;
        }
        let temp = tempfile::tempdir().unwrap();
        let parent = test_parent(temp.path());
        let target = temp.path().join("destination.info");
        let preserved = if kind == "directory" {
            std::fs::create_dir(&target).unwrap();
            target.join("child")
        } else if kind == "link" {
            let outside = temp.path().join("outside");
            #[cfg(unix)]
            std::os::unix::fs::symlink(&outside, &target).unwrap();
            outside
        } else {
            target.clone()
        };
        std::fs::write(&preserved, b"unrelated bytes").unwrap();
        let error = atomic_create_workspace_sidecar_at(
            &parent,
            OsStr::new("destination.info"),
            NewEntryAccess::Private,
            || Ok(()),
            |file| file.write_all(b"new metadata").map_err(io),
        )
        .unwrap_err();
        assert_eq!(std::fs::read(&preserved).unwrap(), b"unrelated bytes");
        let payload = serde_json::to_value(error).unwrap();
        assert_eq!(payload["category"], "conflict");
        assert_eq!(payload["nameTaken"], true);
        if kind == "link" {
            assert!(std::fs::symlink_metadata(&target)
                .unwrap()
                .file_type()
                .is_symlink());
        }
        assert!(std::fs::read_dir(temp.path()).unwrap().all(|entry| !entry
            .unwrap()
            .file_name()
            .to_string_lossy()
            .starts_with(".atomic-")));
    }
}

#[cfg(unix)]
#[test]
fn create_regular_at_refuses_symlinks_and_invalid_leaves() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().expect("tempdir");
    let outside = temp.path().join("outside");
    std::fs::write(&outside, b"outside").expect("outside");
    let parent = File::open(temp.path()).expect("open parent");
    symlink(&outside, temp.path().join("link.db3")).expect("link");
    assert!(matches!(
        create_regular_at(&parent, OsStr::new("link.db3"), NewEntryAccess::Private),
        Err(Error::Io(_))
    ));
    for leaf in [OsStr::new(""), OsStr::new("nested/database.db3")] {
        assert!(matches!(
            create_regular_at(&parent, leaf, NewEntryAccess::Private),
            Err(Error::InvalidInput(_))
        ));
    }
    assert_eq!(std::fs::read(outside).expect("outside intact"), b"outside");
}

#[cfg(unix)]
#[test]
fn create_regular_at_uses_retained_parent_after_pathname_swap() {
    use std::os::unix::fs::symlink;

    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let moved = temp.path().join("moved");
    let outside = temp.path().join("outside");
    std::fs::create_dir(&root).expect("root");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::write(outside.join("sentinel.db3"), b"outside").expect("sentinel");
    let parent = File::open(&root).expect("open retained parent");
    std::fs::rename(&root, &moved).expect("move root");
    symlink(&outside, &root).expect("install pathname substitute");

    let (_created, _) =
        create_regular_at(&parent, OsStr::new("created.db3"), NewEntryAccess::Private)
            .expect("retained parent create");
    assert!(moved.join("created.db3").is_file());
    assert!(!outside.join("created.db3").exists());
    assert_eq!(
        std::fs::read(outside.join("sentinel.db3")).expect("outside intact"),
        b"outside"
    );
}

#[test]
fn counted_removal_owns_physical_file_and_tree_counts() {
    for is_dir in [false, true] {
        let temp = tempfile::tempdir().expect("tempdir");
        let target = temp.path().join("victim");
        if is_dir {
            std::fs::create_dir_all(target.join("nested")).expect("nested directory");
            std::fs::write(target.join("first"), b"first").expect("first file");
            std::fs::write(target.join("nested/second"), b"second").expect("second file");
        } else {
            std::fs::write(&target, b"file").expect("file");
        }
        let parent = test_parent(temp.path());
        let identity = entry_identity_at(&parent, OsStr::new("victim"), is_dir).expect("identity");
        let removal = remove_entry_at_counted(&parent, OsStr::new("victim"), identity, is_dir)
            .expect("completed removal");
        assert!(!target.exists());
        let (count, failure) = removal.into_parts();
        assert_eq!(count, if is_dir { 4 } else { 1 });
        assert!(failure.is_none());
    }
}

#[cfg(unix)]
#[test]
fn counted_removal_keeps_count_at_parent_sync_and_legacy_category() {
    for counted in [false, true] {
        let temp = tempfile::tempdir().expect("tempdir");
        std::fs::create_dir(temp.path().join("victim")).expect("directory");
        std::fs::write(temp.path().join("victim/file"), b"file").expect("file");
        let parent = test_parent(temp.path());
        let identity = entry_identity_at(&parent, OsStr::new("victim"), true).expect("identity");
        let _guard = unix::scoped_test_removal_injector(Arc::new(RemovalFault(
            RemovalFaultPoint::ParentSync,
        )));
        let error = if counted {
            let (count, failure) =
                remove_entry_at_counted(&parent, OsStr::new("victim"), identity, true)
                    .expect("primary completed before sync")
                    .into_parts();
            assert_eq!(count, 2);
            failure.expect("sync uncertainty")
        } else {
            remove_entry_at(&parent, OsStr::new("victim"), identity, true)
                .expect_err("legacy sync uncertainty")
        };
        assert!(matches!(
            error,
            Error::CommittedDurabilityUncertain(crate::error::DurabilityStage::WorkspaceRemoval)
        ));
        assert!(!temp.path().join("victim").exists());
    }
}

#[test]
fn remove_entry_at_refuses_invalid_leaf_names() {
    let temp = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(temp.path());
    for name in ["", "nested/file"] {
        assert!(matches!(
            remove_entry_at(&parent, OsStr::new(name), (0, 0), false),
            Err(Error::InvalidInput(_))
        ));
    }
}

#[test]
fn remove_entry_at_does_not_unlink_outside_parent() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let outside = temp.path().join("outside");
    std::fs::create_dir(&root).expect("root");
    std::fs::write(&outside, b"outside").expect("outside");
    let parent = test_parent(&root);
    let expected = entry_identity_at(&test_parent(temp.path()), OsStr::new("outside"), false)
        .expect("outside identity");

    for name in [OsStr::new("../outside"), outside.as_os_str()] {
        assert!(matches!(
            remove_entry_at(&parent, name, expected, false),
            Err(Error::InvalidInput(_))
        ));
        assert_eq!(std::fs::read(&outside).expect("outside intact"), b"outside");
    }
}

#[cfg(unix)]
#[test]
fn retained_parent_rename_cannot_follow_a_post_open_target_swap() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let nested = root.join("nested");
    let outside = temp.path().join("outside");
    let destination = root.join("destination");
    std::fs::create_dir(&root).expect("root");
    std::fs::create_dir(&nested).expect("nested");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::create_dir(&destination).expect("destination");
    let entry = nested.join("game.pgn");
    std::fs::write(&entry, b"trusted").expect("entry");
    std::fs::write(outside.join("game.pgn"), b"outside").expect("outside entry");
    let expected = inode(&entry);
    let (parent, leaf) = open_verified_parent(&entry, expected, false, ParentAccess::Readable)
        .expect("retain parent");
    let target_parent = std::fs::File::open(&destination).expect("destination FD");
    std::fs::rename(&nested, root.join("nested-old")).expect("move nested");
    std::os::unix::fs::symlink(&outside, &nested).expect("swap link");

    rename_entry_at(&parent, &leaf, expected, false, &target_parent, &leaf)
        .expect("rename through retained parent")
        .expect_durable();
    assert_eq!(
        std::fs::read(destination.join("game.pgn")).expect("moved"),
        b"trusted"
    );
    assert_eq!(
        std::fs::read(outside.join("game.pgn")).expect("outside intact"),
        b"outside"
    );
}

#[cfg(unix)]
#[test]
fn recursive_delete_rejects_symlink_children_without_traversing_them() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let outside = temp.path().join("outside");
    let victim = root.join("victim");
    std::fs::create_dir(&root).expect("root");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::create_dir(&victim).expect("victim");
    std::fs::write(outside.join("keep"), b"outside").expect("outside file");
    std::os::unix::fs::symlink(&outside, victim.join("link")).expect("link");
    let parent = std::fs::File::open(&root).expect("parent FD");

    assert!(matches!(
        remove_entry_at(
            &parent,
            std::ffi::OsStr::new("victim"),
            inode(&victim),
            true
        ),
        Err(Error::InvalidInput(_))
    ));
    assert_eq!(
        std::fs::read(outside.join("keep")).expect("outside intact"),
        b"outside"
    );
}

#[test]
fn directory_enumeration_returns_every_entry_across_several_pages() {
    // F4. The Windows read pulls `FILE_ID_BOTH_DIR_INFORMATION` records out of an
    // 8192-byte buffer one `NtQueryDirectoryFile` page at a time and continues until
    // `STATUS_NO_MORE_FILES`. A record is ~104 bytes plus the UTF-16 name, so a real
    // workspace of a few dozen PGNs with sidecars already needs a second call — yet every
    // Windows-executing listing test used at most six entries, which fits the first page.
    // Replacing the continuation with a `break` after page one reddened nothing, and the
    // product symptom would be a silently truncated Files page. The fixture needs only
    // `std::fs` plus a parent handle, so it runs on both targets.
    const ENTRIES: usize = 256;
    let temp = tempfile::tempdir().expect("tempdir");
    let mut expected = Vec::with_capacity(ENTRIES);
    for index in 0..ENTRIES {
        let name = format!("multi-page-enumeration-fixture-{index:04}.pgn");
        std::fs::write(temp.path().join(&name), b"pgn").expect("fixture entry");
        expected.push(name);
    }
    let parent = test_parent(temp.path());

    let listed = read_directory_entries_at(&parent, &CancellationToken::new(), None, &mut |_| true)
        .expect("listing");

    let mut names = listed
        .iter()
        .map(|entry| entry.name.to_string_lossy().into_owned())
        .collect::<Vec<_>>();
    names.sort();
    expected.sort();
    assert_eq!(
        names, expected,
        "every entry must survive the page continuation"
    );
    assert!(
        listed
            .iter()
            .all(|entry| entry.kind == DirectoryEntryKind::RegularFile),
        "a page boundary must not corrupt the entry classification"
    );
    let mut identities = listed
        .iter()
        .map(|entry| entry.identity)
        .collect::<Vec<_>>();
    identities.sort_unstable();
    identities.dedup();
    assert_eq!(
        identities.len(),
        ENTRIES,
        "a page boundary must not corrupt or duplicate the composed identity"
    );
}

#[test]
fn recursive_delete_descends_through_nested_directories() {
    // `recursive_delete_rejects_symlink_children_without_traversing_them` does reach the
    // recursive call, but only to have it fail: the child is a symlink, so `?` propagates out
    // of the walk and the loop never reaches a second entry, the `.`/`..` skip, or the
    // closing `unlinkat(REMOVEDIR)`. Nothing deliberately drives the *successful* descent.
    // What actually reached it was other tests' workspace cleanup, and only where that
    // cleanup happens to take the permanent-delete path — on GitHub's runner the directory
    // arm runs exactly once (from the test above) against 21 times here, which is the whole
    // of the cross-machine coverage gap in `f-20260829-01`. Three levels, because two would
    // still pass if the recursion only ever unwound once.
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let victim = root.join("victim");
    let middle = victim.join("middle");
    let deepest = middle.join("deepest");
    std::fs::create_dir_all(&deepest).expect("tree");
    std::fs::write(victim.join("top.pgn"), b"top").expect("top file");
    std::fs::write(middle.join("middle.pgn"), b"middle").expect("middle file");
    std::fs::write(deepest.join("deepest.pgn"), b"deepest").expect("deepest file");
    std::fs::write(root.join("sibling.pgn"), b"sibling").expect("sibling file");
    let parent = test_parent(&root);
    // Un-gated since F5: the Windows walk (`remove_windows_tree_at` / `remove_regular_child`)
    // executed in no test on any platform, so reverting its child-before-parent unlink order
    // or its depth bound reddened only a source-text pin.
    let expected =
        entry_identity_at(&parent, std::ffi::OsStr::new("victim"), true).expect("identity");

    remove_entry_at(&parent, std::ffi::OsStr::new("victim"), expected, true)
        .expect("recursive delete");

    assert!(!victim.exists(), "the whole subtree is gone");
    assert_eq!(
        std::fs::read(root.join("sibling.pgn")).expect("sibling intact"),
        b"sibling",
        "the descent stays inside the named entry"
    );
}

#[cfg(unix)]
#[test]
fn recursive_delete_reports_a_held_directory_removed_after_the_walk() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("removed"), b"content").unwrap();
    let injector = Arc::new(PostWalkMutation::new(
        victim.clone(),
        PostWalkAction::Remove,
    ));

    let error = remove_entry_with_injector(&parent, OsStr::new("victim"), expected, injector)
        .expect_err("removed held directory must be reported");

    let Error::PartialRemoval {
        removed_entries,
        cause,
    } = &error
    else {
        panic!("expected partial removal, got {error:?}");
    };
    assert!(*removed_entries >= 1);
    assert_directory_removed_during_enumeration(cause);
}

#[cfg(unix)]
#[test]
fn recursive_delete_rejects_a_same_name_directory_replacement_after_the_walk() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("removed"), b"content").unwrap();
    let injector = Arc::new(PostWalkMutation::new(
        victim.clone(),
        PostWalkAction::ReplaceWithSentinel,
    ));

    let error = remove_entry_with_injector(&parent, OsStr::new("victim"), expected, injector)
        .expect_err("same-name replacement must be reported");

    let Error::PartialRemoval { cause, .. } = &error else {
        panic!("expected partial removal, got {error:?}");
    };
    assert_directory_removed_during_enumeration(cause);
    assert_eq!(std::fs::read(victim.join("sentinel")).unwrap(), b"sentinel");
}

#[cfg(unix)]
#[test]
fn recursive_delete_rejects_a_symlink_planted_below_the_top_level() {
    // The test above refuses a symlink that is a direct child of the removed entry, so the
    // walk rejects it before descending into any directory. The property that matters is that
    // the refusal survives a real descent: the `statat`/`NOFOLLOW` check is per entry, so a
    // symlink reached only after two directory levels must hit the same arm rather than be
    // followed out of the tree.
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let outside = temp.path().join("outside");
    let victim = root.join("victim");
    let deepest = victim.join("middle").join("deepest");
    std::fs::create_dir_all(&deepest).expect("tree");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::write(outside.join("keep"), b"outside").expect("outside file");
    std::os::unix::fs::symlink(&outside, deepest.join("link")).expect("link");
    let parent = std::fs::File::open(&root).expect("parent FD");

    assert!(matches!(
        remove_entry_at(
            &parent,
            std::ffi::OsStr::new("victim"),
            inode(&victim),
            true
        ),
        Err(Error::InvalidInput(_))
    ));
    assert_eq!(
        std::fs::read(outside.join("keep")).expect("outside intact"),
        b"outside",
        "the descent never followed the link"
    );
}

#[cfg(unix)]
struct RemovalSwap {
    point: unix::RemovalFaultPoint,
    target: PathBuf,
    replacement: PathBuf,
}

#[cfg(unix)]
impl unix::RemovalInjector for RemovalSwap {
    fn inject(&self, point: unix::RemovalFaultPoint) -> std::io::Result<Option<u64>> {
        if point == self.point && self.replacement.exists() {
            std::fs::remove_dir_all(&self.target)?;
            std::fs::rename(&self.replacement, &self.target)?;
        }
        Ok(None)
    }
}

#[cfg(unix)]
enum PostWalkAction {
    Remove,
    ReplaceWithSentinel,
    RenameAway {
        destination: PathBuf,
    },
    #[cfg(target_os = "macos")]
    RemoveParentAndCreateFile {
        parent: PathBuf,
    },
}

#[cfg(unix)]
struct PostWalkMutation {
    target: PathBuf,
    action: PostWalkAction,
    cancellation: Option<CancellationToken>,
    fired: std::sync::atomic::AtomicBool,
}

#[cfg(unix)]
impl PostWalkMutation {
    fn new(target: PathBuf, action: PostWalkAction) -> Self {
        Self {
            target,
            action,
            cancellation: None,
            fired: std::sync::atomic::AtomicBool::new(false),
        }
    }

    fn with_cancellation(mut self, cancellation: CancellationToken) -> Self {
        self.cancellation = Some(cancellation);
        self
    }
}

#[cfg(unix)]
impl unix::RemovalInjector for PostWalkMutation {
    fn inject(&self, point: unix::RemovalFaultPoint) -> std::io::Result<Option<u64>> {
        if point != unix::RemovalFaultPoint::AfterDirectoryWalk
            || self.fired.swap(true, std::sync::atomic::Ordering::SeqCst)
        {
            return Ok(None);
        }
        match &self.action {
            PostWalkAction::Remove => std::fs::remove_dir_all(&self.target)?,
            PostWalkAction::ReplaceWithSentinel => {
                std::fs::remove_dir_all(&self.target)?;
                std::fs::create_dir(&self.target)?;
                std::fs::write(self.target.join("sentinel"), b"sentinel")?;
            }
            PostWalkAction::RenameAway { destination } => {
                std::fs::rename(&self.target, destination)?;
            }
            #[cfg(target_os = "macos")]
            PostWalkAction::RemoveParentAndCreateFile { parent } => {
                std::fs::remove_dir_all(&self.target)?;
                std::fs::remove_dir_all(parent)?;
                std::fs::write(parent, b"parent replacement")?;
            }
        }
        if let Some(cancellation) = &self.cancellation {
            cancellation.cancel();
        }
        Ok(None)
    }
}

#[cfg(unix)]
struct ParentDeviceOverride(u64);

#[cfg(unix)]
impl unix::RemovalInjector for ParentDeviceOverride {
    fn inject(&self, point: unix::RemovalFaultPoint) -> std::io::Result<Option<u64>> {
        if point == unix::RemovalFaultPoint::BeforeChildOpen {
            return Ok(Some(self.0));
        }
        Ok(None)
    }
}

#[cfg(target_os = "linux")]
#[derive(Clone, Copy)]
enum InjectedStatx {
    Nosys,
    MissingMountRootMask,
    MountRoot(bool),
    Error(i32),
}

#[cfg(target_os = "linux")]
enum InjectedFdinfo {
    Real,
    Unreadable,
    ByDescriptor(Mutex<std::collections::HashMap<std::os::fd::RawFd, Vec<u8>>>),
}

#[cfg(target_os = "linux")]
struct MountEvidenceInjector {
    statx: InjectedStatx,
    fdinfo: InjectedFdinfo,
    child_fdinfo_record: Option<Vec<u8>>,
}

#[cfg(target_os = "linux")]
impl MountEvidenceInjector {
    fn real_fdinfo(statx: InjectedStatx) -> Self {
        Self {
            statx,
            fdinfo: InjectedFdinfo::Real,
            child_fdinfo_record: None,
        }
    }

    fn unreadable_fdinfo(statx: InjectedStatx) -> Self {
        Self {
            statx,
            fdinfo: InjectedFdinfo::Unreadable,
            child_fdinfo_record: None,
        }
    }

    fn records(
        statx: InjectedStatx,
        parent: std::os::fd::RawFd,
        parent_record: &[u8],
        child_record: &[u8],
    ) -> Self {
        Self {
            statx,
            fdinfo: InjectedFdinfo::ByDescriptor(Mutex::new(
                [(parent, parent_record.to_vec())].into_iter().collect(),
            )),
            child_fdinfo_record: Some(child_record.to_vec()),
        }
    }
}

#[cfg(target_os = "linux")]
impl unix::RemovalInjector for MountEvidenceInjector {
    fn statx_mount_attributes(
        &self,
        descriptor: std::os::fd::RawFd,
    ) -> Option<std::io::Result<(u64, u64)>> {
        use rustix::{fs::StatxAttributes, io::Errno};
        if let (InjectedFdinfo::ByDescriptor(records), Some(child_record)) =
            (&self.fdinfo, &self.child_fdinfo_record)
        {
            records
                .lock()
                .expect("fdinfo records")
                .insert(descriptor, child_record.clone());
        }
        let mount_root = StatxAttributes::MOUNT_ROOT.bits();
        Some(match self.statx {
            InjectedStatx::Nosys => Err(std::io::Error::from_raw_os_error(
                Errno::NOSYS.raw_os_error(),
            )),
            InjectedStatx::MissingMountRootMask => Ok((0, 0)),
            InjectedStatx::MountRoot(is_mount) => {
                Ok((mount_root, if is_mount { mount_root } else { 0 }))
            }
            InjectedStatx::Error(code) => Err(std::io::Error::from_raw_os_error(code)),
        })
    }

    fn fdinfo_record(&self, descriptor: std::os::fd::RawFd) -> Option<std::io::Result<Vec<u8>>> {
        match &self.fdinfo {
            InjectedFdinfo::Real => None,
            InjectedFdinfo::Unreadable => Some(Err(std::io::Error::new(
                std::io::ErrorKind::PermissionDenied,
                "injected unreadable fdinfo",
            ))),
            InjectedFdinfo::ByDescriptor(records) => Some(
                match records.lock().expect("fdinfo records").get(&descriptor) {
                    Some(record) => Ok(record.clone()),
                    None => Err(std::io::Error::new(
                        std::io::ErrorKind::NotFound,
                        format!("no injected fdinfo record for descriptor {descriptor}"),
                    )),
                },
            ),
        }
    }
}

#[cfg(target_os = "macos")]
struct MacMountInjector {
    paths: Mutex<Vec<std::io::Result<Vec<libc::c_char>>>>,
    flags: Mutex<Vec<std::io::Result<u32>>>,
    events: Mutex<Vec<&'static str>>,
}

#[cfg(target_os = "macos")]
impl MacMountInjector {
    fn new(
        paths: Vec<std::io::Result<Vec<libc::c_char>>>,
        flags: Vec<std::io::Result<u32>>,
    ) -> Arc<Self> {
        Arc::new(Self {
            paths: Mutex::new(paths),
            flags: Mutex::new(flags),
            events: Mutex::new(Vec::new()),
        })
    }

    fn path(bytes: &[u8]) -> std::io::Result<Vec<libc::c_char>> {
        Ok(bytes.iter().map(|byte| *byte as libc::c_char).collect())
    }

    fn events(&self) -> Vec<&'static str> {
        self.events.lock().expect("mount events").clone()
    }
}

#[cfg(target_os = "macos")]
impl unix::RemovalInjector for MacMountInjector {
    fn inject(&self, point: unix::RemovalFaultPoint) -> std::io::Result<Option<u64>> {
        if point == unix::RemovalFaultPoint::BeforeDirOpen {
            self.events
                .lock()
                .expect("mount events")
                .push("before_dir_open");
        }
        Ok(None)
    }

    fn mount_path_buffer(
        &self,
        _: std::os::fd::RawFd,
    ) -> Option<std::io::Result<Vec<libc::c_char>>> {
        self.events.lock().expect("mount events").push("mount_path");
        let mut paths = self.paths.lock().expect("mount paths");
        (!paths.is_empty()).then(|| paths.remove(0))
    }

    fn mount_flags(&self, _: std::os::fd::RawFd) -> Option<std::io::Result<u32>> {
        self.events
            .lock()
            .expect("mount events")
            .push("mount_flags");
        let mut flags = self.flags.lock().expect("mount flags");
        (!flags.is_empty()).then(|| flags.remove(0))
    }
}

#[cfg(unix)]
#[test]
fn mount_path_buffer_parser_accepts_only_terminated_non_empty_paths() {
    let path = |bytes: &[u8]| {
        bytes
            .iter()
            .map(|byte| *byte as libc::c_char)
            .collect::<Vec<_>>()
    };
    assert_eq!(
        unix::mount_path_from_buffer(&path(b"/private/tmp\0trailing"))
            .expect("terminated mount path"),
        b"/private/tmp"
    );
    for buffer in [path(b"/private/tmp"), path(b"\0")].iter() {
        assert!(matches!(
            unix::mount_path_from_buffer(buffer),
            Err(Error::InvalidInput(_))
        ));
    }
}

#[cfg(unix)]
#[test]
fn mount_decision_compares_paths_and_propagates_either_error() {
    assert!(!unix::mount_crossing_from(Ok(b"/tmp".to_vec()), Ok(b"/tmp".to_vec())).unwrap());
    assert!(unix::mount_crossing_from(Ok(b"/".to_vec()), Ok(b"/dev".to_vec())).unwrap());
    let parent_error = Error::InvalidInput("parent evidence".into());
    assert!(matches!(
        unix::mount_crossing_from(Err(parent_error), Ok(Vec::new())),
        Err(Error::InvalidInput(message)) if message == "parent evidence"
    ));
    let child_error = Error::InvalidInput("child evidence".into());
    assert!(matches!(
        unix::mount_crossing_from(Ok(Vec::new()), Err(child_error)),
        Err(Error::InvalidInput(message)) if message == "child evidence"
    ));
}

#[cfg(unix)]
#[test]
fn union_mount_refusal_rejects_the_union_flag() {
    assert!(unix::union_mount_refusal(0, 0x20).is_ok());
    for flags in [0x20, 0x21] {
        assert!(unix::union_mount_refusal(flags, 0x20).is_err());
    }
    assert!(matches!(
        unix::union_mount_refusal(0x20, 0x20),
        Err(Error::InvalidInput(message)) if message == "directory walks refuse union mounts"
    ));
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_mnt_union_is_the_expected_flag() {
    assert_eq!(libc::MNT_UNION as u32, 0x20);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_real_tempdir_walk_passes_union_check() {
    let temp = tempfile::tempdir().expect("tempdir");
    std::fs::write(temp.path().join("file"), b"file").expect("file");
    let directory = File::open(temp.path()).expect("directory");
    unix::walk_directory(&directory, |_, _, _| Ok(())).expect("ordinary tempdir walk");
}

#[cfg(target_os = "macos")]
fn macos_mount_fixture() -> (tempfile::TempDir, PathBuf, (u64, u64), File) {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let victim = root.join("victim");
    std::fs::create_dir_all(victim.join("child")).expect("tree");
    std::fs::write(victim.join("child/file"), b"file").expect("file");
    let parent = File::open(&root).expect("parent");
    (temp, victim.clone(), inode(&victim), parent)
}

#[cfg(target_os = "macos")]
fn assert_macos_mount_error(
    paths: Vec<std::io::Result<Vec<libc::c_char>>>,
) -> (Error, tempfile::TempDir, PathBuf, Arc<MacMountInjector>) {
    let (temp, victim, expected, parent) = macos_mount_fixture();
    let injector = MacMountInjector::new(paths, Vec::new());
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::clone(&injector) as Arc<dyn unix::RemovalInjector + Send + Sync>,
    )
    .expect_err("injected mount evidence must refuse deletion");
    (error, temp, victim, injector)
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_mount_crossing_refuses_different_mount_paths() {
    let paths = vec![
        MacMountInjector::path(b"/parent\0"),
        MacMountInjector::path(b"/child\0"),
    ];
    let (error, _temp, victim, _injector) = assert_macos_mount_error(paths);
    assert!(matches!(
        error,
        Error::InvalidInput(message) if message == "directory cleanup refuses to cross a mount"
    ));
    assert!(victim.join("child/file").is_file());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_mount_crossing_rejects_unterminated_path() {
    let paths = vec![
        MacMountInjector::path(b"/parent\0"),
        MacMountInjector::path(b"/child"),
    ];
    let (error, _temp, victim, _injector) = assert_macos_mount_error(paths);
    assert!(matches!(error, Error::InvalidInput(_)));
    assert!(victim.join("child/file").is_file());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_mount_crossing_rejects_empty_paths() {
    let paths = vec![MacMountInjector::path(b"\0"), MacMountInjector::path(b"\0")];
    let (error, _temp, victim, _injector) = assert_macos_mount_error(paths);
    assert!(matches!(error, Error::InvalidInput(_)));
    assert!(victim.join("child/file").is_file());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_mount_crossing_propagates_child_error() {
    let paths = vec![
        MacMountInjector::path(b"/parent\0"),
        Err(std::io::Error::from_raw_os_error(libc::EIO)),
    ];
    let (error, _temp, victim, _injector) = assert_macos_mount_error(paths);
    assert!(matches!(error, Error::Io(io_error) if io_error.raw_os_error() == Some(libc::EIO)));
    assert!(victim.join("child/file").is_file());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_mount_crossing_propagates_parent_error() {
    let paths = vec![
        Err(std::io::Error::from_raw_os_error(libc::EIO)),
        MacMountInjector::path(b"/child\0"),
    ];
    let (error, _temp, victim, _injector) = assert_macos_mount_error(paths);
    assert!(matches!(error, Error::Io(io_error) if io_error.raw_os_error() == Some(libc::EIO)));
    assert!(victim.join("child/file").is_file());
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_union_mount_refusal_happens_before_child_dir_open() {
    let (temp, victim, expected, parent) = macos_mount_fixture();
    let injector = MacMountInjector::new(Vec::new(), vec![Ok(0), Ok(libc::MNT_UNION as u32)]);
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::clone(&injector) as Arc<dyn unix::RemovalInjector + Send + Sync>,
    )
    .expect_err("union mount must refuse deletion");
    assert!(matches!(
        error,
        Error::InvalidInput(message) if message == "directory walks refuse union mounts"
    ));
    assert!(victim.join("child/file").is_file());
    let events = injector.events();
    assert_eq!(
        events
            .iter()
            .filter(|event| **event == "mount_flags")
            .count(),
        2
    );
    assert_eq!(
        events
            .iter()
            .filter(|event| **event == "before_dir_open")
            .count(),
        1
    );
    assert_eq!(events.last(), Some(&"mount_flags"));
    drop(temp);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_union_mount_refusal_happens_before_install_dir_open() {
    let mut fixture = DirectoryInstallFixture::new();
    let nested = fixture.source.join("nested");
    std::fs::create_dir(&nested).expect("nested");
    std::fs::write(nested.join("file"), b"file").expect("file");
    let injector = MacMountInjector::new(Vec::new(), vec![Ok(0), Ok(libc::MNT_UNION as u32)]);
    let _guard = unix::scoped_test_removal_injector(
        Arc::clone(&injector) as Arc<dyn unix::RemovalInjector + Send + Sync>
    );
    let error = fixture
        .install()
        .expect_err("union mount must refuse install");
    assert!(matches!(
        error,
        Error::InvalidInput(message) if message == "directory walks refuse union mounts"
    ));
    assert!(fixture.source.join("new").is_file());
    assert!(nested.join("file").is_file());
    assert!(!fixture.target.exists());
    assert_eq!(
        injector.events(),
        vec!["mount_flags", "before_dir_open", "mount_flags"]
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_port_real_mount_evidence_distinguishes_devfs() {
    let temp = tempfile::tempdir().expect("tempdir");
    let first = File::open(temp.path()).expect("tempdir descriptor");
    let second = File::open(temp.path()).expect("second descriptor");
    assert!(!unix::mount_crossing(&first, &second).expect("same mount evidence"));
    let root = File::open("/").expect("root descriptor");
    let dev = File::open("/dev").expect("devfs descriptor");
    assert!(unix::mount_crossing(&root, &dev).expect("devfs mount evidence"));
}

fn removal_fixture() -> (tempfile::TempDir, PathBuf, PathBuf, (u64, u64), File) {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let victim = root.join("victim");
    std::fs::create_dir_all(&victim).expect("victim");
    let parent = test_parent(&root);
    let expected = entry_identity_at(&parent, OsStr::new("victim"), true).expect("victim identity");
    (temp, root, victim, expected, parent)
}

#[cfg(unix)]
fn remove_entry_with_injector(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    injector: Arc<dyn unix::RemovalInjector + Send + Sync>,
) -> Result<(), Error> {
    let _guard = unix::scoped_test_removal_injector(injector);
    remove_entry_at(parent, name, expected, true)
}

#[cfg(target_os = "linux")]
#[test]
fn fdinfo_mount_id_parser_accepts_one_decimal_field() {
    assert_eq!(
        unix::parse_fdinfo_mount_id(b"pos:\t0\nflags:\t0100000\nmnt_id:\t4294967297\n")
            .expect("valid mount id"),
        4_294_967_297
    );
}

#[cfg(target_os = "linux")]
#[test]
fn fdinfo_mount_id_parser_rejects_missing_duplicate_malformed_and_boundedness_failures() {
    let oversized = vec![b'x'; 4097];
    for record in [
        b"pos:\t0\n".as_slice(),
        b"mnt_id:\t1\nmnt_id:\t1\n".as_slice(),
        b"mnt_id: 12x\n".as_slice(),
        b"mnt_id:\t18446744073709551616\n".as_slice(),
        oversized.as_slice(),
    ] {
        assert!(matches!(
            unix::parse_fdinfo_mount_id(record),
            Err(Error::InvalidInput(_))
        ));
    }
}

#[cfg(target_os = "linux")]
#[test]
fn fdinfo_mount_id_reads_real_descriptor_records() {
    let temp = tempfile::tempdir().expect("tempdir");
    let left = File::open(temp.path()).expect("left descriptor");
    let right = File::open(temp.path()).expect("right descriptor");
    assert_eq!(
        unix::read_fdinfo_mount_id(&left).expect("left mount id"),
        unix::read_fdinfo_mount_id(&right).expect("right mount id")
    );
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_succeeds_with_same_mount_fdinfo_for_both_statx_unavailable_forms() {
    for statx in [InjectedStatx::Nosys, InjectedStatx::MissingMountRootMask] {
        let (_temp, _root, victim, expected, parent) = removal_fixture();
        std::fs::create_dir(victim.join("child")).expect("child");
        std::fs::write(victim.join("child/removed"), b"content").expect("content");
        remove_entry_with_injector(
            &parent,
            OsStr::new("victim"),
            expected,
            Arc::new(MountEvidenceInjector::real_fdinfo(statx)),
        )
        .expect("same-mount recursive deletion");
        assert!(!victim.exists());
    }
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_propagates_non_nosys_statx_errors_before_deletion() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("keep"), b"content").expect("content");
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::real_fdinfo(InjectedStatx::Error(
            rustix::io::Errno::ACCESS.raw_os_error(),
        ))),
    )
    .expect_err("statx error must propagate");
    assert!(matches!(error, Error::Io(_)));
    assert_eq!(
        std::fs::read(victim.join("keep")).expect("intact"),
        b"content"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_refuses_unreadable_fdinfo_before_deletion() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("keep"), b"content").expect("content");
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::unreadable_fdinfo(
            InjectedStatx::Nosys,
        )),
    )
    .expect_err("unreadable fdinfo must refuse descent");
    assert!(matches!(error, Error::Io(_)));
    assert_eq!(
        std::fs::read(victim.join("keep")).expect("intact"),
        b"content"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_refuses_invalid_fdinfo_before_deletion() {
    use std::os::fd::AsRawFd;

    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("keep"), b"content").expect("content");
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::records(
            InjectedStatx::Nosys,
            parent.as_raw_fd(),
            b"pos:\t0\n",
            b"mnt_id:\t42\n",
        )),
    )
    .expect_err("invalid fdinfo must refuse descent");
    assert!(matches!(error, Error::InvalidInput(_)));
    assert_eq!(
        std::fs::read(victim.join("keep")).expect("intact"),
        b"content"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_refuses_unequal_mount_ids_even_when_devices_match() {
    use std::os::fd::AsRawFd;

    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("keep"), b"content").expect("content");
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::records(
            InjectedStatx::MissingMountRootMask,
            parent.as_raw_fd(),
            b"mnt_id:\t41\n",
            b"mnt_id:\t42\n",
        )),
    )
    .expect_err("different descriptor mount ids must refuse descent");
    assert!(matches!(error, Error::InvalidInput(_)));
    assert_eq!(
        std::fs::read(victim.join("keep")).expect("intact"),
        b"content"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_accepts_equal_descriptor_addressed_mount_ids() {
    use std::os::fd::AsRawFd;

    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("removed"), b"content").expect("content");
    remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::records(
            InjectedStatx::MissingMountRootMask,
            parent.as_raw_fd(),
            b"mnt_id:\t42\n",
            b"mnt_id:\t42\n",
        )),
    )
    .expect("equal descriptor mount ids permit deletion");
    assert!(!victim.exists());
}

#[cfg(target_os = "linux")]
#[test]
fn recursive_delete_uses_supported_statx_mount_root_without_fdinfo() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("keep"), b"content").expect("content");
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::unreadable_fdinfo(
            InjectedStatx::MountRoot(true),
        )),
    )
    .expect_err("mount root must refuse descent");
    assert!(matches!(error, Error::InvalidInput(_)));
    assert_eq!(
        std::fs::read(victim.join("keep")).expect("intact"),
        b"content"
    );

    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("removed"), b"content").expect("content");
    remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(MountEvidenceInjector::unreadable_fdinfo(
            InjectedStatx::MountRoot(false),
        )),
    )
    .expect("clear supported mount-root attribute permits deletion");
    assert!(!victim.exists());
}

#[cfg(target_os = "linux")]
struct BindMountFixture {
    temp: Option<tempfile::TempDir>,
    root: PathBuf,
    victim: PathBuf,
    source: PathBuf,
    mounted: Option<PathBuf>,
}

#[cfg(target_os = "linux")]
impl BindMountFixture {
    fn new(mount_below_target: bool) -> std::io::Result<Self> {
        let temp = tempfile::tempdir()?;
        let root = temp.path().join("root");
        let victim = root.join("victim");
        let source = temp.path().join("source");
        std::fs::create_dir_all(&victim)?;
        std::fs::create_dir(&source)?;
        std::fs::write(source.join("keep"), b"mounted content")?;
        let target = if mount_below_target {
            let target = victim.join("mounted");
            std::fs::create_dir(&target)?;
            target
        } else {
            victim.clone()
        };
        // Own and disarm cleanup before starting `mount`: even a command error is uncertain
        // until an explicit unmount attempt proves the target is clear.
        let mut fixture = Self {
            temp: Some(temp),
            root,
            victim,
            source,
            mounted: Some(target.clone()),
        };
        let output = std::process::Command::new("mount")
            .args(["--bind"])
            .arg(&fixture.source)
            .arg(&target)
            .output();
        match output {
            Ok(output) if output.status.success() => Ok(fixture),
            Ok(output) => {
                let primary = format!(
                    "bind mount failed with {}: {}",
                    output.status,
                    String::from_utf8_lossy(&output.stderr)
                );
                if let Err(cleanup) = fixture.cleanup() {
                    return Err(std::io::Error::other(format!(
                        "{primary}; cleanup also failed: {cleanup}"
                    )));
                }
                Err(std::io::Error::other(primary))
            }
            Err(primary) => {
                if let Err(cleanup) = fixture.cleanup() {
                    return Err(std::io::Error::other(format!(
                        "bind mount command failed: {primary}; cleanup also failed: {cleanup}"
                    )));
                }
                Err(primary)
            }
        }
    }

    fn cleanup(&mut self) -> std::io::Result<()> {
        let Some(target) = self.mounted.as_ref() else {
            drop(self.temp.take());
            return Ok(());
        };
        let failure = match std::process::Command::new("umount").arg(target).output() {
            Ok(output) if output.status.success() => None,
            Ok(output) => Some(format!(
                "{}: {}",
                output.status,
                String::from_utf8_lossy(&output.stderr)
            )),
            Err(error) => Some(error.to_string()),
        };
        if let Some(failure) = failure {
            let retained = self
                .temp
                .take()
                .expect("mounted fixture owns its temporary directory")
                .keep();
            return Err(std::io::Error::other(format!(
                "failed to unmount bind fixture; retained {}: {failure}",
                retained.display()
            )));
        }
        self.mounted.take();
        drop(self.temp.take());
        Ok(())
    }
}

#[cfg(target_os = "linux")]
impl Drop for BindMountFixture {
    fn drop(&mut self) {
        if self.mounted.is_none() || self.temp.is_none() {
            return;
        }
        if let Err(error) = self.cleanup() {
            eprintln!("bind-mount fixture cleanup failed during unwind: {error}");
        }
    }
}

#[cfg(target_os = "linux")]
#[test]
fn bind_mount_fixture_retains_tempdir_when_unmount_fails() {
    let temp = tempfile::tempdir().expect("tempdir");
    let retained = temp.path().to_path_buf();
    let nonexistent_target = retained.join("not-mounted");
    let mut fixture = BindMountFixture {
        temp: Some(temp),
        root: retained.join("root"),
        victim: retained.join("victim"),
        source: retained.join("source"),
        mounted: Some(nonexistent_target),
    };
    fixture.cleanup().expect_err("unmount must fail");
    assert!(retained.exists(), "failed cleanup retains the fixture");
    drop(fixture);
    std::fs::remove_dir_all(retained).expect("remove known-unmounted retained test fixture");
}

#[cfg(target_os = "linux")]
#[test]
#[ignore = "requires an isolated user and mount namespace"]
fn recursive_delete_refuses_bind_mount_without_mount_root() {
    for mount_below_target in [false, true] {
        for statx in [InjectedStatx::Nosys, InjectedStatx::MissingMountRootMask] {
            let mut fixture = BindMountFixture::new(mount_below_target)
                .expect("create real same-filesystem bind mount fixture");
            let parent = File::open(&fixture.root).expect("parent descriptor");
            let expected = inode(&fixture.victim);
            let error = remove_entry_with_injector(
                &parent,
                OsStr::new("victim"),
                expected,
                Arc::new(MountEvidenceInjector::real_fdinfo(statx)),
            )
            .expect_err("descriptor mount-id mismatch must refuse recursive deletion");
            assert_eq!(
                std::fs::read(fixture.source.join("keep")).expect("source content survives"),
                b"mounted content"
            );
            assert!(matches!(
                error,
                Error::InvalidInput(message)
                    if message == "directory cleanup refuses to cross a mount"
            ));
            fixture
                .cleanup()
                .expect("unmount bind fixture before temporary-directory cleanup");
        }
    }
}

#[cfg(unix)]
#[test]
fn recursive_delete_rejects_top_level_substitution() {
    let (_temp, root, victim, expected, parent) = removal_fixture();
    let replacement = root.join("replacement");
    std::fs::create_dir(&replacement).expect("replacement");
    std::fs::write(replacement.join("keep"), b"replacement").expect("replacement content");

    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(RemovalSwap {
            point: unix::RemovalFaultPoint::BeforeTopOpen,
            target: victim.clone(),
            replacement,
        }),
    )
    .expect_err("substitution must be rejected");

    assert!(matches!(error, Error::Conflict(_)));
    assert_eq!(
        std::fs::read(victim.join("keep")).expect("substituted tree survives"),
        b"replacement"
    );
}

#[cfg(unix)]
#[test]
fn recursive_delete_rejects_child_substitution() {
    let (_temp, root, victim, expected, parent) = removal_fixture();
    let child = victim.join("child");
    let replacement = root.join("replacement");
    std::fs::create_dir_all(&child).expect("child");
    std::fs::create_dir(&replacement).expect("replacement");
    std::fs::write(replacement.join("keep"), b"replacement").expect("replacement content");
    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(RemovalSwap {
            point: unix::RemovalFaultPoint::BeforeChildOpen,
            target: child.clone(),
            replacement,
        }),
    )
    .expect_err("substitution must be rejected");

    assert!(matches!(error, Error::Conflict(_)));
    assert_eq!(
        std::fs::read(child.join("keep")).expect("substituted tree survives"),
        b"replacement"
    );
}

#[cfg(unix)]
#[test]
fn recursive_delete_rejects_child_substitution_before_stat() {
    let (_temp, root, victim, expected, parent) = removal_fixture();
    let child = victim.join("child");
    let replacement = root.join("replacement");
    std::fs::create_dir_all(&child).expect("child");
    std::fs::create_dir(&replacement).expect("replacement");
    std::fs::write(replacement.join("keep"), b"replacement").expect("replacement content");

    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(RemovalSwap {
            point: unix::RemovalFaultPoint::BeforeChildStat,
            target: child.clone(),
            replacement,
        }),
    )
    .expect_err("substitution must be rejected");

    assert!(matches!(error, Error::Conflict(_)));
    assert_eq!(
        std::fs::read(child.join("keep")).expect("substituted tree survives"),
        b"replacement"
    );
}

/// Errors with which volumes refuse an exclusive rename: NFS, sshfs and ntfs-3g answer
/// `EINVAL`, macOS SMB and FAT `ENOTSUP`, old kernels `ENOSYS`.
#[cfg(unix)]
const RENAME_REFUSALS: [rustix::io::Errno; 4] = [
    rustix::io::Errno::INVAL,
    rustix::io::Errno::NOTSUP,
    rustix::io::Errno::OPNOTSUPP,
    rustix::io::Errno::NOSYS,
];

#[cfg(unix)]
fn with_volume_faults<T>(faults: VolumeFaults, run: impl FnOnce() -> T) -> T {
    struct Restore(VolumeFaults);
    impl Drop for Restore {
        fn drop(&mut self) {
            VOLUME_FAULTS.with(|current| current.set(self.0));
        }
    }
    VOLUME_FAULT_COUNT.with(|count| count.set(0));
    let _restore = Restore(VOLUME_FAULTS.with(|current| current.replace(faults)));
    run()
}

#[cfg(unix)]
fn injected_volume_faults() -> usize {
    VOLUME_FAULT_COUNT.with(std::cell::Cell::get)
}

#[cfg(unix)]
fn without_exclusive_rename<T>(error: rustix::io::Errno, run: impl FnOnce() -> T) -> T {
    with_volume_faults(
        VolumeFaults {
            exclusive_rename: Some(error),
            ..VolumeFaults::default()
        },
        run,
    )
}

#[cfg(unix)]
fn assert_durable(outcome: Result<AtomicFileOutcome, Error>) {
    assert!(
        matches!(outcome, Ok(AtomicFileOutcome::DurableCommit)),
        "{outcome:?}"
    );
}

#[cfg(unix)]
fn publish(parent: &File, name: &str, content: &'static [u8]) -> Result<(), Error> {
    atomic_create_at_identified(
        parent,
        OsStr::new(name),
        NewEntryAccess::Private,
        move |file| file.write_all(content).map_err(io),
    )
    .map(|_| ())
}

#[cfg(unix)]
#[test]
fn volumes_without_exclusive_rename_still_create_move_and_install() {
    for refusal in RENAME_REFUSALS {
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir(root.path().join("trash")).unwrap();
        let parent = test_parent(root.path());
        let trash = test_parent(&root.path().join("trash"));
        without_exclusive_rename(refusal, || {
            publish(&parent, "new.pgn", b"game").unwrap();
            let identity = entry_identity_at(&parent, OsStr::new("new.pgn"), false).unwrap();
            let renamed = OsStr::new("renamed.pgn");
            assert_durable(rename_workspace_entry_at(
                &parent,
                OsStr::new("new.pgn"),
                identity,
                false,
                &parent,
                renamed,
            ));
            assert_durable(rename_entry_at(
                &parent, renamed, identity, false, &trash, renamed,
            ));
            std::fs::write(root.path().join("a.info"), b"info").unwrap();
            assert_durable(
                rename_workspace_sidecar_at(
                    &parent,
                    OsStr::new("a.info"),
                    &trash,
                    OsStr::new("a.info"),
                )
                .map(|outcome| outcome.expect("sidecar was present")),
            );

            let staged = tempfile::tempdir_in(root.path()).unwrap();
            std::fs::write(staged.path().join("engine"), b"engine").unwrap();
            let mut source = OwnedStagingDir::adopt(&staged).unwrap();
            let _ = staged.keep();
            install_staging_dir_at(&mut source, &parent, OsStr::new("installed")).unwrap();
        });
        assert_eq!(
            injected_volume_faults(),
            5,
            "each of the five moves must reach the shared rename"
        );
        let read = |path: &str| std::fs::read(root.path().join(path)).unwrap();
        assert_eq!(read("trash/renamed.pgn"), b"game", "{refusal}");
        assert_eq!(read("trash/a.info"), b"info", "{refusal}");
        assert_eq!(read("installed/engine"), b"engine", "{refusal}");
        assert!(!root.path().join("new.pgn").exists());
        assert!(!root.path().join("renamed.pgn").exists());
    }
}

#[cfg(unix)]
#[test]
fn volumes_without_exclusive_rename_still_refuse_an_existing_target() {
    for refusal in RENAME_REFUSALS {
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("source"), b"source").unwrap();
        std::fs::write(root.path().join("taken"), b"taken").unwrap();
        std::os::unix::fs::symlink("nowhere", root.path().join("dangling")).unwrap();
        let parent = test_parent(root.path());
        let identity = entry_identity_at(&parent, OsStr::new("source"), false).unwrap();
        for target in ["taken", "dangling"] {
            let error = without_exclusive_rename(refusal, || {
                rename_entry_at(
                    &parent,
                    OsStr::new("source"),
                    identity,
                    false,
                    &parent,
                    OsStr::new(target),
                )
            })
            .expect_err("an occupied name must be refused");
            assert!(
                matches!(&error, Error::Io(io) if io.kind() == std::io::ErrorKind::AlreadyExists),
                "{refusal}: {error:?}"
            );
        }
        let sidecar = without_exclusive_rename(refusal, || {
            rename_workspace_sidecar_at(&parent, OsStr::new("source"), &parent, OsStr::new("taken"))
        });
        assert!(matches!(sidecar, Err(Error::Conflict(_))), "{sidecar:?}");
        assert_eq!(
            std::fs::read(root.path().join("source")).unwrap(),
            b"source"
        );
        assert_eq!(std::fs::read(root.path().join("taken")).unwrap(), b"taken");
        assert!(root.path().join("dangling").is_symlink());
    }
}

#[cfg(unix)]
#[test]
fn an_ordinary_rename_failure_never_reaches_the_plain_rename() {
    for refusal in [rustix::io::Errno::ACCESS, rustix::io::Errno::IO] {
        let root = tempfile::tempdir().unwrap();
        let parent = test_parent(root.path());
        let error = without_exclusive_rename(refusal, || publish(&parent, "new.pgn", b"game"))
            .expect_err("the failure must be reported");
        assert!(
            matches!(&error, Error::Io(io) if io.raw_os_error() == Some(refusal.raw_os_error())),
            "{error:?}"
        );
        assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
    }
}

#[cfg(unix)]
#[test]
fn a_volume_without_permission_bits_still_accepts_atomic_writes() {
    let root = tempfile::tempdir().unwrap();
    let parent = test_parent(root.path());
    let write = |error, name| {
        with_volume_faults(
            VolumeFaults {
                set_mode: Some(error),
                ..VolumeFaults::default()
            },
            || publish(&parent, name, b"game"),
        )
    };
    write(rustix::io::Errno::NOTSUP, "new.pgn").unwrap();
    assert_eq!(std::fs::read(root.path().join("new.pgn")).unwrap(), b"game");
    assert!(matches!(
        write(rustix::io::Errno::PERM, "refused.pgn"),
        Err(Error::Io(_))
    ));
    assert!(!root.path().join("refused.pgn").exists());
}

#[cfg(unix)]
#[test]
fn only_a_refusal_by_a_foreign_owner_means_the_volume_assigns_the_mode() {
    use rustix::io::Errno;
    for (error, owner, expected) in [
        (Errno::PERM, Some(0), true),
        (Errno::PERM, Some(1000), false),
        (Errno::PERM, None, false),
        (Errno::IO, Some(0), false),
        (Errno::NOTSUP, Some(1000), true),
    ] {
        assert_eq!(
            volume_assigns_mode(error, || owner, 1000),
            expected,
            "{error} on a file of user {owner:?}"
        );
    }
}

/// A mount without `uid=` gives every file to root and refuses every change of a mode.
#[cfg(unix)]
#[test]
fn a_volume_whose_files_belong_to_another_user_accepts_creates_and_replaces() {
    let user = unsafe { libc::geteuid() };
    let root = tempfile::tempdir().unwrap();
    let parent = test_parent(root.path());
    let save = |owner, name: &str, content: &'static [u8]| {
        with_volume_faults(
            VolumeFaults {
                set_mode: Some(rustix::io::Errno::PERM),
                owner: Some(owner),
                ..VolumeFaults::default()
            },
            || {
                atomic_replace_at(
                    &parent,
                    OsStr::new(name),
                    NewEntryAccess::FolderDefault,
                    |file| file.write_all(content).map_err(io),
                )
            },
        )
    };
    for content in [b"first".as_slice(), b"second"] {
        save(user + 1, "games.pgn", content)
            .unwrap()
            .expect_durable();
        assert!(injected_volume_faults() > 0);
        assert_eq!(
            std::fs::read(root.path().join("games.pgn")).unwrap(),
            content
        );
        assert!(matches!(
            save(user, "games.pgn", b"refused"),
            Err(Error::Io(_))
        ));
        assert_eq!(
            std::fs::read(root.path().join("games.pgn")).unwrap(),
            content
        );
    }
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 1);
}

#[cfg(unix)]
#[test]
fn a_replace_syncs_the_file_once_after_its_metadata_is_final() {
    let root = tempfile::tempdir().unwrap();
    std::fs::write(root.path().join("games.pgn"), b"old").unwrap();
    let parent = test_parent(root.path());
    clear_durability_log();
    replace_games(&parent);
    assert_eq!(
        durability_log(),
        [
            "target_stat:initial",
            "temp.flush",
            "temp.finalize_metadata",
            "temp.sync_all",
            "target_stat:revalidation",
            "temp.metadata",
            "temp.metadata",
            "dir.sync_all",
        ]
    );
    with_volume_faults(
        VolumeFaults {
            full_sync: Some(rustix::io::Errno::NOTSUP),
            ..VolumeFaults::default()
        },
        || replace_games(&parent),
    );
    assert_eq!(injected_volume_faults(), 2, "one file and one folder sync");
}

#[cfg(unix)]
fn replace_games(parent: &File) {
    atomic_replace_at(
        parent,
        OsStr::new("games.pgn"),
        NewEntryAccess::FolderDefault,
        |file| file.write_all(b"new").map_err(io),
    )
    .unwrap()
    .expect_durable();
}

#[cfg(unix)]
#[test]
fn an_attribute_is_read_whole_or_refused() {
    use rustix::io::Errno;
    use unix::{read_attribute_bytes, MAX_ATTRIBUTE_BYTES};
    for length in [0, 1, 4095, 4096, 4097, 70_000, MAX_ATTRIBUTE_BYTES - 1] {
        let value: Vec<u8> = (0..length).map(|index| index as u8).collect();
        // Linux answers a small buffer with an error, a resource fork on macOS with its start.
        let refusing = read_attribute_bytes(|buffer| {
            let target = buffer.get_mut(..length).ok_or(Errno::RANGE)?;
            target.copy_from_slice(&value);
            Ok(length)
        });
        let truncating = read_attribute_bytes(|buffer| {
            let read = length.min(buffer.len());
            buffer[..read].copy_from_slice(&value[..read]);
            Ok(read)
        });
        assert!(refusing.unwrap() == value, "{length}");
        assert!(truncating.unwrap() == value, "{length}");
    }
    assert_eq!(
        read_attribute_bytes(|buffer| Ok(buffer.len())),
        Err(Errno::RANGE)
    );
    assert_eq!(
        read_attribute_bytes(|_| Err(Errno::RANGE)),
        Err(Errno::RANGE)
    );
    assert_eq!(
        read_attribute_bytes(|_| Err(Errno::NOTSUP)),
        Err(Errno::NOTSUP)
    );
}

#[cfg(target_os = "linux")]
#[test]
fn linux_only_the_users_own_attributes_are_kept() {
    assert!(unix::is_kept_attribute(b"user.xdg.tags"));
    for name in [
        "security.capability",
        "security.selinux",
        "trusted.overlay.opaque",
        "system.posix_acl_access",
        "username",
    ] {
        assert!(!unix::is_kept_attribute(name.as_bytes()), "{name}");
    }
}

/// The attributes of a file its user may not read cannot be copied. The save still succeeds.
#[cfg(unix)]
#[test]
fn a_replaced_file_whose_attributes_cannot_be_read_is_still_saved() {
    use std::os::unix::fs::PermissionsExt;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("games.pgn");
    std::fs::write(&path, b"old").unwrap();
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o200)).unwrap();
    replace_games(&test_parent(root.path()));
    assert_eq!(mode_of(&path), 0o200);
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"new");
}

/// Sets an attribute, or answers `false` where the test's volume has none.
#[cfg(unix)]
fn set_test_attribute(path: &Path, name: &str, value: &[u8]) -> bool {
    match rustix::fs::setxattr(path, name, value, rustix::fs::XattrFlags::empty()) {
        Ok(()) => true,
        Err(rustix::io::Errno::NOTSUP) => false,
        Err(error) => panic!("{name}: {error}"),
    }
}

#[cfg(unix)]
fn test_attribute(path: &Path, name: &str) -> Option<Vec<u8>> {
    let mut value = vec![0; 256 * 1024];
    let length = rustix::fs::getxattr(path, name, value.as_mut_slice()).ok()?;
    value.truncate(length);
    Some(value)
}

/// The kernel's attribute form of an access list. `named` is the right of one named user.
#[cfg(target_os = "linux")]
fn test_access_list(named: u16) -> Vec<u8> {
    const NO_ID: u32 = u32::MAX;
    const VERSION: u32 = 2;
    let mut list = VERSION.to_le_bytes().to_vec();
    for (tag, right, id) in [
        (0x01_u16, 6, NO_ID), // the owner
        (0x02, named, 12345), // the named user
        (0x04, 0, NO_ID),     // the group
        (0x10, named, NO_ID), // the mask
        (0x20, 0, NO_ID),     // everybody else
    ] {
        list.extend(tag.to_le_bytes());
        list.extend(right.to_le_bytes());
        list.extend(id.to_le_bytes());
    }
    list
}

#[cfg(target_os = "linux")]
#[test]
fn linux_a_replaced_file_keeps_its_attributes_and_access_list() {
    use std::os::unix::fs::PermissionsExt;
    const ACCESS: &str = "system.posix_acl_access";
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("games.pgn");
    std::fs::write(&path, b"old").unwrap();
    let supported = set_test_attribute(&path, "user.xdg.tags", b"Openings")
        && set_test_attribute(&path, "user.empty", b"");
    let listed = set_test_attribute(&path, ACCESS, &test_access_list(6));
    let before =
        ["user.xdg.tags", "user.empty", ACCESS].map(|name| (name, test_attribute(&path, name)));
    let mode = mode_of(&path);
    let parent = test_parent(root.path());
    replace_games(&parent);
    for (name, value) in before {
        assert_eq!(test_attribute(&path, name), value, "{name}");
    }
    assert_eq!(mode_of(&path), mode);
    if supported {
        assert_eq!(
            test_attribute(&path, "user.xdg.tags").as_deref(),
            Some(b"Openings".as_slice())
        );
        // The attributes must be set before the mode takes the right to write away.
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o440)).unwrap();
        replace_games(&parent);
        assert_eq!(mode_of(&path), 0o440);
        assert_eq!(
            test_attribute(&path, "user.xdg.tags").as_deref(),
            Some(b"Openings".as_slice())
        );
    }
    if listed {
        // The folder's default list must not admit a user the replaced file did not admit.
        rustix::fs::removexattr(&path, ACCESS).unwrap();
        assert!(set_test_attribute(
            root.path(),
            "system.posix_acl_default",
            &test_access_list(6)
        ));
        replace_games(&parent);
        assert_eq!(test_attribute(&path, ACCESS), None);
        replace_new_file_inherits_the_default_list(&parent, root.path());
    }
}

/// Control for the case above: a new file in the same folder does take the folder's list.
#[cfg(target_os = "linux")]
fn replace_new_file_inherits_the_default_list(parent: &File, root: &Path) {
    publish(parent, "new.pgn", b"game").unwrap();
    assert!(test_attribute(&root.join("new.pgn"), "system.posix_acl_access").is_some());
}

#[cfg(unix)]
#[test]
fn a_replaced_file_keeps_a_group_its_user_belongs_to() {
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("games.pgn");
    std::fs::write(&path, b"old").unwrap();
    let own = std::fs::metadata(&path).unwrap().gid();
    let mut groups = [0; 256];
    // SAFETY: the count and the pointer describe the same live array.
    let count = unsafe { libc::getgroups(groups.len() as libc::c_int, groups.as_mut_ptr()) };
    let Some(second) = groups[..usize::try_from(count).unwrap()]
        .iter()
        .copied()
        .find(|group| *group != own && std::os::unix::fs::chown(&path, None, Some(*group)).is_ok())
    else {
        return;
    };
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o660)).unwrap();
    replace_games(&test_parent(root.path()));
    assert_eq!(std::fs::metadata(&path).unwrap().gid(), second);
    assert_eq!(mode_of(&path), 0o660);
}

#[cfg(target_os = "macos")]
#[test]
fn macos_a_replaced_file_keeps_its_tags_and_creation_date() {
    use std::os::macos::fs::FileTimesExt;
    const TAGS: &str = "com.apple.metadata:_kMDItemUserTags";
    const QUARANTINE: &str = "com.apple.quarantine";
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("games.pgn");
    std::fs::write(&path, b"old").unwrap();
    assert!(set_test_attribute(&path, TAGS, b"tags"));
    assert!(set_test_attribute(
        &path,
        QUARANTINE,
        b"0081;00000000;Test;"
    ));
    let created = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_000_000_000);
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(std::fs::FileTimes::new().set_created(created))
        .unwrap();
    replace_games(&test_parent(root.path()));
    assert_eq!(
        test_attribute(&path, TAGS).as_deref(),
        Some(b"tags".as_slice())
    );
    assert_eq!(test_attribute(&path, QUARANTINE), None);
    assert_eq!(
        std::fs::metadata(&path).unwrap().created().unwrap(),
        created
    );
}

#[cfg(unix)]
#[test]
fn only_an_unsupported_full_sync_falls_back_to_plain_fsync() {
    let root = tempfile::tempdir().unwrap();
    let parent = test_parent(root.path());
    let save = |error, name| {
        with_volume_faults(
            VolumeFaults {
                full_sync: Some(error),
                ..VolumeFaults::default()
            },
            || {
                atomic_create_at_identified(
                    &parent,
                    OsStr::new(name),
                    NewEntryAccess::Private,
                    |file| file.write_all(b"game").map_err(io),
                )
            },
        )
    };
    let plain_syncs = || {
        durability_log()
            .iter()
            .filter(|label| **label == "sync_file:fsync")
            .count()
    };
    clear_durability_log();
    let saved = save(rustix::io::Errno::NOTSUP, "new.pgn").unwrap();
    assert_eq!(plain_syncs(), 2, "each refused full sync needs a plain one");
    assert!(matches!(saved.outcome, AtomicFileOutcome::DurableCommit));
    assert_eq!(
        injected_volume_faults(),
        2,
        "file and folder syncs must both use the shared helper"
    );
    clear_durability_log();
    assert_eq!(std::fs::read(root.path().join("new.pgn")).unwrap(), b"game");
    let error = save(rustix::io::Errno::IO, "refused.pgn").expect_err("EIO stays an error");
    assert_eq!(plain_syncs(), 0);
    assert!(
        matches!(&error, Error::Io(io) if io.raw_os_error() == Some(libc::EIO)),
        "{error:?}"
    );
    assert!(!root.path().join("refused.pgn").exists());
}

/// The real volume behind the injected cases: macOS FAT has no exclusive rename.
#[cfg(target_os = "macos")]
#[test]
fn macos_fat_volume_creates_renames_and_trashes() {
    struct Mounted(PathBuf);
    impl Drop for Mounted {
        fn drop(&mut self) {
            let _ = std::process::Command::new("hdiutil")
                .args(["detach", "-force"])
                .arg(&self.0)
                .status();
        }
    }
    let hdiutil = |args: &[&OsStr]| {
        let output = std::process::Command::new("hdiutil")
            .args(args)
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
    };
    let temp = tempfile::tempdir().unwrap();
    let base = temp.path().canonicalize().unwrap();
    let (image, mount) = (base.join("fat.dmg"), base.join("volume"));
    std::fs::create_dir(&mount).unwrap();
    hdiutil(&[
        "create".as_ref(),
        "-size".as_ref(),
        "16m".as_ref(),
        "-fs".as_ref(),
        "MS-DOS FAT16".as_ref(),
        "-volname".as_ref(),
        "STUDIO".as_ref(),
        image.as_ref(),
    ]);
    hdiutil(&[
        "attach".as_ref(),
        "-nobrowse".as_ref(),
        "-mountpoint".as_ref(),
        mount.as_ref(),
        image.as_ref(),
    ]);
    let _mounted = Mounted(mount.clone());
    let parent = test_parent(&mount);
    assert_durable(create_workspace_directory_at(&parent, OsStr::new("trash")));
    let trash = test_parent(&mount.join("trash"));
    publish(&parent, "new.pgn", b"game").unwrap();
    let identity = entry_identity_at(&parent, OsStr::new("new.pgn"), false).unwrap();
    let renamed = OsStr::new("renamed.pgn");
    assert_durable(rename_workspace_entry_at(
        &parent,
        OsStr::new("new.pgn"),
        identity,
        false,
        &parent,
        renamed,
    ));
    let identity = entry_identity_at(&parent, renamed, false).unwrap();
    assert_durable(rename_entry_at(
        &parent, renamed, identity, false, &trash, renamed,
    ));
    assert_eq!(
        std::fs::read(mount.join("trash/renamed.pgn")).unwrap(),
        b"game"
    );
    assert!(!mount.join("new.pgn").exists() && !mount.join("renamed.pgn").exists());
}

#[cfg(unix)]
#[test]
fn recursive_delete_ignores_the_inode_number_of_the_directory_entry() {
    struct ConstantIno;
    impl unix::RemovalInjector for ConstantIno {
        fn directory_entry_ino(&self, _: u64) -> u64 {
            0xffff_ffff
        }
    }
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::create_dir_all(victim.join("child/nested")).unwrap();
    std::fs::write(victim.join("child/nested/game.pgn"), b"game").unwrap();
    std::fs::write(victim.join("top.pgn"), b"game").unwrap();
    remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(ConstantIno),
    )
    .unwrap();
    assert!(!victim.exists());
}

#[cfg(unix)]
#[test]
fn recursive_delete_refuses_a_forced_parent_device() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    let child = victim.join("child");
    std::fs::create_dir_all(&child).expect("child");
    std::fs::write(child.join("keep"), b"content").expect("child content");

    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(ParentDeviceOverride(expected.0.wrapping_add(1))),
    )
    .expect_err("mount must be rejected");

    assert!(matches!(error, Error::InvalidInput(_)));
    assert_eq!(
        std::fs::read(child.join("keep")).expect("mounted child survives"),
        b"content"
    );
}

#[test]
fn recursive_delete_refuses_more_than_the_maximum_depth() {
    // Un-gated since F5. It also drives the `removed_entries == 0` arm of the partial-removal
    // split on both platforms: the bound is hit before anything has been unlinked, so the
    // caller must see the plain `ResourceLimit`, not an `Error::PartialRemoval`.
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    let mut current = victim.clone();
    for level in 1..MAX_REMOVE_TREE_DEPTH {
        current = current.join(format!("level-{level}"));
        std::fs::create_dir(&current).expect("nested directory");
    }
    let boundary = current.join("boundary");
    std::fs::write(&boundary, b"content").expect("boundary entry");
    let error = remove_entry_at(&parent, OsStr::new("victim"), expected, true)
        .expect_err("depth must be bounded");

    assert!(matches!(error, Error::ResourceLimit(_)), "{error:?}");
    assert!(boundary.is_file(), "the refused entry survives");
}

#[cfg(unix)]
#[test]
fn recursive_delete_reports_partial_progress() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("removed"), b"content").expect("child content");

    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(unix::RemovalFault(
            unix::RemovalFaultPoint::AfterEntryRemoved,
        )),
    )
    .expect_err("post-removal failure must be reported");

    let serialized = serde_json::to_string(&error).expect("serialize partial removal");
    let payload: serde_json::Value =
        serde_json::from_str(&serialized).expect("serialized error is a JSON object");
    assert_eq!(payload["category"], "partial-removal");
    assert_eq!(payload["message"], error.to_string());
    assert!(!serialized.contains("/private/removal"));
    assert!(!serialized.contains(r"C:\private\removal"));
    assert!(!serialized.contains("injected removal failure"));

    assert!(matches!(
        error,
        Error::PartialRemoval {
            removed_entries,
            ..
        } if removed_entries >= 1
    ));
    assert!(error.to_string().starts_with("Partially removed:"));
}

#[cfg(unix)]
#[test]
fn recursive_delete_maps_parent_sync_failure_after_complete_removal() {
    let (_temp, _root, victim, expected, parent) = removal_fixture();
    std::fs::write(victim.join("removed"), b"content").expect("child content");

    let error = remove_entry_with_injector(
        &parent,
        OsStr::new("victim"),
        expected,
        Arc::new(unix::RemovalFault(unix::RemovalFaultPoint::ParentSync)),
    )
    .expect_err("parent sync failure must preserve commit status");

    let serialized = serde_json::to_string(&error).expect("serialize removal error");
    let payload: serde_json::Value =
        serde_json::from_str(&serialized).expect("serialized error is a JSON object");
    assert_eq!(payload["category"], "durability");
    assert_eq!(
        payload["message"],
        "Committed but durability uncertain: workspace removal"
    );

    assert!(matches!(error, Error::CommittedDurabilityUncertain(_)));
    assert!(!victim.exists(), "the tree was completely removed");
}

struct Fault(
    Option<AtomicFileFaultPoint>,
    Option<AtomicFileFaultPoint>,
    Arc<Mutex<Vec<AtomicFileFaultPoint>>>,
);
impl AtomicWriterInjector for Fault {
    fn inject(&self, p: AtomicFileFaultPoint) -> std::io::Result<()> {
        self.2.lock().expect("lock").push(p);
        if self.0 == Some(p) || self.1 == Some(p) {
            Err(std::io::Error::other("injected"))
        } else {
            Ok(())
        }
    }
}

struct Mutation {
    point: AtomicFileFaultPoint,
    target: PathBuf,
    // Unix uses the pathname to perform the real parent-directory substitution; Windows
    // injects the distinct identity through the retained-handle test seam below.
    #[cfg(not(windows))]
    parent: PathBuf,
    action: &'static str,
}
impl AtomicWriterInjector for Mutation {
    fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
        if point != self.point {
            return Ok(());
        }
        match self.action {
            "create" => std::fs::write(&self.target, b"racer"),
            "directory" => std::fs::create_dir(&self.target),
            #[cfg(unix)]
            "symlink" => std::os::unix::fs::symlink("replacement", &self.target),
            "replace" => {
                std::fs::remove_file(&self.target)?;
                #[cfg(unix)]
                {
                    std::os::unix::fs::symlink("replacement", &self.target)
                }
                #[cfg(not(unix))]
                {
                    std::fs::write(&self.target, b"racer")
                }
            }
            "parent" => {
                #[cfg(windows)]
                {
                    // The private temporary deliberately omits FILE_SHARE_DELETE, so moving
                    // its containing directory cannot faithfully stage this race on Windows.
                    Ok(())
                }
                #[cfg(not(windows))]
                {
                    let moved = self.parent.with_extension("moved");
                    std::fs::rename(&self.parent, &moved)?;
                    std::fs::create_dir(&self.parent)
                }
            }
            _ => unreachable!("test action"),
        }
    }

    #[cfg(windows)]
    fn parent_revalidation_identity(&self, actual: (u64, u64)) -> (u64, u64) {
        if self.action == "parent" {
            (actual.0, actual.1 ^ 1)
        } else {
            actual
        }
    }
}

struct PrivateTemp {
    parent: PathBuf,
}

struct BreakCleanup {
    parent: PathBuf,
}

struct PrecommitOrder {
    complete: std::sync::Arc<std::sync::atomic::AtomicBool>,
    observed_at_rename: std::sync::Arc<std::sync::atomic::AtomicBool>,
}
impl AtomicWriterInjector for PrecommitOrder {
    fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
        if point == AtomicFileFaultPoint::Rename {
            self.observed_at_rename.store(
                self.complete.load(std::sync::atomic::Ordering::SeqCst),
                std::sync::atomic::Ordering::SeqCst,
            );
        }
        Ok(())
    }
}
impl AtomicWriterInjector for BreakCleanup {
    fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
        if point == AtomicFileFaultPoint::Write {
            return Err(std::io::Error::other("primary"));
        }
        if point == AtomicFileFaultPoint::Cleanup {
            let temp = std::fs::read_dir(&self.parent)?
                .find_map(|entry| {
                    let entry = entry.ok()?;
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".atomic-")
                        .then_some(entry.path())
                })
                .expect("temp");
            #[cfg(windows)]
            {
                // The creator SID repair makes this process pass the temporary's DACL. Its
                // FILE_SHARE_PRIVATE_TEMP mask still refuses a read opener, which is the
                // cleanup failure this precedence test needs and does not rename the held
                // private object just to manufacture an error.
                return match std::fs::File::open(temp) {
                    Ok(_) => Err(std::io::Error::other(
                        "private temporary unexpectedly allowed a read opener",
                    )),
                    Err(error) => Err(error),
                };
            }
            #[cfg(not(windows))]
            {
                let moved = self.parent.join("moved-temp");
                std::fs::rename(&temp, &moved)?;
                std::fs::create_dir(&temp)?;
                std::fs::write(temp.join("blocker"), b"x")?;
            }
        }
        Ok(())
    }
}
impl AtomicWriterInjector for PrivateTemp {
    fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
        #[cfg(windows)]
        if point == AtomicFileFaultPoint::Write {
            let temp = std::fs::read_dir(&self.parent)?
                .find_map(|entry| {
                    let entry = entry.ok()?;
                    entry
                        .file_name()
                        .to_string_lossy()
                        .starts_with(".atomic-")
                        .then_some(entry.path())
                })
                .expect("private temporary file exists");
            assert!(
                std::fs::File::open(temp).is_err(),
                "temporary must not share reads before its DACL is final"
            );
        }
        #[cfg(not(unix))]
        let _ = point;
        #[cfg(unix)]
        if matches!(
            point,
            AtomicFileFaultPoint::Write
                | AtomicFileFaultPoint::Flush
                | AtomicFileFaultPoint::FileSync
                | AtomicFileFaultPoint::PermissionCopy
        ) {
            use std::os::unix::fs::PermissionsExt;
            let temp = std::fs::read_dir(&self.parent)?
                .find_map(|entry| entry.ok().map(|entry| entry.path()))
                .expect("private temporary file exists");
            assert_eq!(std::fs::metadata(temp)?.permissions().mode() & 0o777, 0o600);
        }
        Ok(())
    }

    #[cfg(windows)]
    fn inspect_temp(&self, temp: &OwnedFile) -> std::io::Result<()> {
        assert!(
            win::test_security_descriptor_is_creator_only(temp)
                .map_err(|error| std::io::Error::other(error.to_string()))?,
            "temporary DACL must grant access only to its creator"
        );
        Ok(())
    }
}

/// Fails at one point.
struct DirFault {
    point: AtomicDirFaultPoint,
}

#[cfg(unix)]
struct SourceSwap {
    source: PathBuf,
}
#[cfg(unix)]
impl AtomicDirInjector for SourceSwap {
    fn inject(&self, point: AtomicDirFaultPoint) -> std::io::Result<()> {
        if point == AtomicDirFaultPoint::PreCommit {
            std::fs::remove_dir_all(&self.source)?;
            std::os::unix::fs::symlink("elsewhere", &self.source)?;
        }
        Ok(())
    }
}
/// Takes the free name at one point of the install.
struct TargetCreation {
    point: AtomicDirFaultPoint,
    target: PathBuf,
}
impl AtomicDirInjector for TargetCreation {
    fn inject(&self, point: AtomicDirFaultPoint) -> std::io::Result<()> {
        if point == self.point {
            std::fs::create_dir(&self.target)?;
        }
        Ok(())
    }
}
impl AtomicDirInjector for DirFault {
    fn inject(&self, point: AtomicDirFaultPoint) -> std::io::Result<()> {
        if point == self.point {
            return Err(std::io::Error::other("injected"));
        }
        Ok(())
    }
}

/// A staged tree with the file `new`, and the name it installs to. Fields drop in order: the
/// staging owner before the folder it lives in.
struct DirectoryInstallFixture {
    staging: OwnedStagingDir,
    parent: File,
    source: PathBuf,
    target: PathBuf,
    root: tempfile::TempDir,
}

impl DirectoryInstallFixture {
    fn new() -> Self {
        let root = tempfile::tempdir().expect("tempdir");
        let parent = open_parent_no_follow(&root.path().join("target")).expect("parent");
        let staging = OwnedStagingDir::create_in(&parent, ".archive", NewEntryAccess::Private)
            .expect("staging");
        let source = root.path().join(staging.binding().1);
        std::fs::write(source.join("new"), b"new").expect("new");
        Self {
            target: root.path().join("target"),
            staging,
            parent,
            source,
            root,
        }
    }

    fn install(&mut self) -> Result<(), Error> {
        install_staging_dir_at(&mut self.staging, &self.parent, OsStr::new("target"))
    }

    fn install_with(&mut self, injector: Box<dyn AtomicDirInjector>) -> Result<(), Error> {
        set_test_atomic_dir_injector(Some(injector));
        let result = self.install();
        set_test_atomic_dir_injector(None);
        result
    }
}

#[test]
fn directory_install_leaves_an_existing_target_untouched() {
    let mut folder = DirectoryInstallFixture::new();
    std::fs::create_dir(&folder.target).expect("target");
    std::fs::write(folder.target.join("old"), b"old").expect("old");
    let mut empty = DirectoryInstallFixture::new();
    std::fs::create_dir(&empty.target).expect("target");
    let mut file = DirectoryInstallFixture::new();
    std::fs::write(&file.target, b"old").expect("old");

    for fixture in [&mut folder, &mut empty, &mut file] {
        assert_fixed_conflict(
            fixture.install().expect_err("a taken name must be refused"),
            "directory target was created concurrently",
        );
        assert_eq!(std::fs::read(fixture.source.join("new")).unwrap(), b"new");
    }
    assert_eq!(std::fs::read(folder.target.join("old")).unwrap(), b"old");
    assert!(!folder.target.join("new").exists());
    assert_eq!(std::fs::read_dir(&empty.target).unwrap().count(), 0);
    assert_eq!(std::fs::read(&file.target).unwrap(), b"old");
}

#[test]
fn directory_install_refuses_a_target_outside_the_staging_parent() {
    let mut fixture = DirectoryInstallFixture::new();
    let other = tempfile::tempdir().expect("other");
    let other_parent = open_parent_no_follow(&other.path().join("target")).expect("parent");
    let error = install_staging_dir_at(&mut fixture.staging, &other_parent, OsStr::new("target"))
        .expect_err("another parent must be refused");
    assert!(matches!(error, Error::InvalidInput(_)), "{error:?}");
    assert!(!other.path().join("target").exists());
    assert!(!fixture.target.exists());
}

#[cfg(unix)]
#[test]
fn directory_install_refuses_a_source_removed_after_the_walk() {
    let mut fixture = DirectoryInstallFixture::new();
    let injector = Arc::new(PostWalkMutation::new(
        fixture.source.clone(),
        PostWalkAction::Remove,
    ));

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        fixture.install()
    };

    let error = result.expect_err("source removal must be refused");
    assert_directory_removed_during_enumeration(&error);
    assert!(!fixture.target.exists());
}

#[cfg(unix)]
#[test]
fn directory_install_refuses_a_same_name_source_replacement_after_the_walk() {
    let mut fixture = DirectoryInstallFixture::new();
    let injector = Arc::new(PostWalkMutation::new(
        fixture.source.clone(),
        PostWalkAction::ReplaceWithSentinel,
    ));

    let result = {
        let _guard = unix::scoped_test_removal_injector(injector);
        fixture.install()
    };

    let error = result.expect_err("same-name source replacement must be refused");
    assert_directory_removed_during_enumeration(&error);
    assert!(!fixture.target.exists());
    assert_eq!(
        std::fs::read(fixture.source.join("sentinel")).unwrap(),
        b"sentinel"
    );
}

#[cfg(unix)]
#[test]
fn directory_install_refuses_more_than_the_maximum_depth() {
    let mut fixture = DirectoryInstallFixture::new();
    let mut current = fixture.source.clone();
    for level in 0..MAX_REMOVE_TREE_DEPTH {
        current = current.join(format!("level-{level}"));
        std::fs::create_dir(&current).expect("nested directory");
    }
    std::fs::write(current.join("boundary"), b"boundary").expect("boundary");

    let error = fixture.install().expect_err("depth must be bounded");
    assert!(matches!(error, Error::ResourceLimit(_)));
    assert!(!fixture.target.exists());
    assert!(current.join("boundary").is_file());
}

#[cfg(unix)]
#[test]
fn directory_install_refuses_a_regular_file_beyond_the_maximum_depth() {
    let mut fixture = DirectoryInstallFixture::new();
    std::fs::remove_file(fixture.source.join("new")).expect("fixture file");
    let mut current = fixture.source.clone();
    for level in 0..(MAX_REMOVE_TREE_DEPTH - 1) {
        current = current.join(format!("level-{level}"));
        std::fs::create_dir(&current).expect("nested directory");
    }
    std::fs::write(current.join("boundary"), b"boundary").expect("boundary");

    let error = fixture.install().expect_err("file depth must be bounded");
    assert!(matches!(error, Error::ResourceLimit(_)));
    assert!(!fixture.target.exists());

    let mut fixture = DirectoryInstallFixture::new();
    std::fs::remove_file(fixture.source.join("new")).expect("fixture file");
    let mut current = fixture.source.clone();
    for level in 0..(MAX_REMOVE_TREE_DEPTH - 2) {
        current = current.join(format!("level-{level}"));
        std::fs::create_dir(&current).expect("nested directory");
    }
    std::fs::write(current.join("boundary"), b"boundary").expect("boundary");
    let boundary = current
        .strip_prefix(&fixture.source)
        .expect("boundary below source")
        .join("boundary");

    fixture
        .install()
        .expect("shallower file depth must install");
    assert_eq!(
        std::fs::read(fixture.target.join(boundary)).expect("installed boundary"),
        b"boundary"
    );
}

#[cfg(unix)]
#[test]
fn directory_install_rejects_links_and_special_files_without_following() {
    use std::os::unix::{fs::symlink, net::UnixListener};

    let mut fixture = DirectoryInstallFixture::new();
    let outside = fixture.root.path().join("outside");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::write(outside.join("sentinel"), b"untouched").expect("sentinel");
    symlink(&outside, fixture.source.join("outside-link")).expect("link");
    let error = fixture.install().expect_err("link must be rejected");
    assert!(matches!(
        error,
        Error::InvalidInput(message) if message == "directory install rejects links and special files"
    ));
    assert!(!fixture.target.exists());
    assert_eq!(
        std::fs::read(outside.join("sentinel")).expect("sentinel"),
        b"untouched"
    );

    let mut fixture = DirectoryInstallFixture::new();
    let _socket = UnixListener::bind(fixture.source.join("socket")).expect("socket");
    let error = fixture.install().expect_err("socket must be rejected");
    assert!(matches!(
        error,
        Error::InvalidInput(message) if message == "directory install rejects links and special files"
    ));
    assert!(!fixture.target.exists());
}

fn run_atomic_file_fault<F>(
    target: &Path,
    injector: Arc<dyn AtomicWriterInjector + Send + Sync>,
    write_fn: F,
) -> Result<AtomicFileOutcome, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
{
    set_test_atomic_file_injector(Some(injector));
    let result = atomic_replace(target, write_fn);
    set_test_atomic_file_injector(None);
    result
}

#[test]
fn fresh_target_is_private_then_durable() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("new");
    #[cfg(windows)]
    {
        let parent = windows_test_parent(dir.path());
        win::set_test_parent_inheritable_dacl(&parent).expect("inheritable parent DACL");
    }
    let outcome = run_atomic_file_fault(
        &target,
        Arc::new(PrivateTemp {
            parent: dir.path().to_path_buf(),
        }),
        |f| f.write_all(b"new").map_err(io),
    )
    .expect("replace");
    assert!(matches!(outcome, AtomicFileOutcome::DurableCommit));
    assert_eq!(std::fs::read(&target).expect("read"), b"new");
    #[cfg(windows)]
    assert!(
        win::test_security_descriptor_is_creator_only(
            &File::open(&target).expect("installed target")
        )
        .expect("installed target DACL"),
        "installed target DACL must grant access only to its creator"
    );
}

#[cfg(unix)]
fn mode_of(path: &Path) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    std::fs::symlink_metadata(path)
        .unwrap()
        .permissions()
        .mode()
        & 0o777
}

#[cfg(unix)]
#[test]
fn new_entries_get_the_folders_permissions_only_where_asked() {
    for (umask, shared_file, shared_dir) in [
        (0o022, 0o644, 0o755),
        (0o002, 0o664, 0o775),
        (0o077, 0o600, 0o700),
    ] {
        let _umask = crate::infra::test_hooks::UmaskGuard::set(umask);
        for (access, file_mode, dir_mode) in [
            (NewEntryAccess::Private, 0o600, 0o700),
            (NewEntryAccess::FolderDefault, shared_file, shared_dir),
        ] {
            let root = tempfile::tempdir().unwrap();
            let parent = File::open(root.path()).unwrap();
            let private_while_written = |file: &mut OwnedFile| {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(file.metadata()?.permissions().mode() & 0o777, 0o600);
                file.write_all(b"new").map_err(io)
            };
            atomic_replace_at(
                &parent,
                OsStr::new("replaced"),
                access,
                private_while_written,
            )
            .unwrap()
            .expect_durable();
            atomic_create_at_identified(
                &parent,
                OsStr::new("created"),
                access,
                private_while_written,
            )
            .unwrap();
            drop(create_regular_at(&parent, OsStr::new("in-place"), access).unwrap());
            drop(ensure_directory_at(&parent, OsStr::new("folder"), access).unwrap());
            for file in ["replaced", "created", "in-place"] {
                assert_eq!(
                    mode_of(&root.path().join(file)),
                    file_mode,
                    "{file} {access:?}"
                );
            }
            assert_eq!(mode_of(&root.path().join("folder")), dir_mode, "{access:?}");
        }
    }
}

#[cfg(unix)]
#[test]
fn a_derived_file_is_never_more_readable_than_its_sibling() {
    use std::os::unix::fs::PermissionsExt;
    let _umask = crate::infra::test_hooks::UmaskGuard::set(0o022);
    let root = tempfile::tempdir().unwrap();
    let parent = File::open(root.path()).unwrap();
    for (sibling_mode, expected) in [
        (0o600, 0o600),
        (0o640, 0o640),
        (0o664, 0o664),
        (0o444, 0o644),
    ] {
        let sibling = format!("games-{sibling_mode:o}.db3");
        let path = root.path().join(&sibling);
        std::fs::write(&path, b"games").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(sibling_mode)).unwrap();
        let derived = format!("{sibling}.index");
        atomic_replace_at(
            &parent,
            OsStr::new(&derived),
            NewEntryAccess::LikeSibling(OsStr::new(&sibling)),
            |file| file.write_all(b"index").map_err(io),
        )
        .unwrap()
        .expect_durable();
        assert_eq!(mode_of(&root.path().join(derived)), expected);
    }
    atomic_replace_at(
        &parent,
        OsStr::new("orphan.index"),
        NewEntryAccess::LikeSibling(OsStr::new("absent")),
        |_| Ok(()),
    )
    .unwrap()
    .expect_durable();
    assert_eq!(mode_of(&root.path().join("orphan.index")), 0o600);
    // Only a missing sibling means private; a failed lookup is reported.
    let overlong_name = "x".repeat(300);
    let result = atomic_replace_at(
        &parent,
        OsStr::new("failed.index"),
        NewEntryAccess::LikeSibling(OsStr::new(&overlong_name)),
        |_| Ok(()),
    );
    assert!(matches!(result, Err(Error::Io(_))), "{result:?}");
    assert!(!root.path().join("failed.index").exists());
}

#[cfg(unix)]
#[test]
fn a_staged_tree_is_private_until_it_is_installed() {
    let _umask = crate::infra::test_hooks::UmaskGuard::set(0o022);
    for (access, file_mode, dir_mode) in [
        (NewEntryAccess::Private, 0o600, 0o700),
        (NewEntryAccess::FolderDefault, 0o644, 0o755),
    ] {
        let root = tempfile::tempdir().unwrap();
        let parent = File::open(root.path()).unwrap();
        let mut staging = OwnedStagingDir::create_in(&parent, ".archive", access).unwrap();
        let staged = root.path().join(staging.binding().1);
        drop(
            staging
                .create_relative_regular(Path::new("bin/engine"))
                .unwrap(),
        );
        assert_eq!(mode_of(&staged), 0o700, "{access:?}");
        install_staging_dir_at(&mut staging, &parent, OsStr::new("installed")).unwrap();
        let installed = root.path().join("installed");
        assert_eq!(mode_of(&installed), dir_mode, "{access:?}");
        assert_eq!(mode_of(&installed.join("bin")), dir_mode, "{access:?}");
        assert_eq!(
            mode_of(&installed.join("bin/engine")),
            file_mode,
            "{access:?}"
        );
    }
}

#[cfg(unix)]
#[test]
fn a_temporary_that_cannot_be_made_private_is_removed() {
    let root = tempfile::tempdir().unwrap();
    let parent = File::open(root.path()).unwrap();
    let result = with_volume_faults(
        VolumeFaults {
            set_mode: Some(rustix::io::Errno::PERM),
            ..VolumeFaults::default()
        },
        || {
            atomic_replace_at(
                &parent,
                OsStr::new("export.pgn"),
                NewEntryAccess::FolderDefault,
                |_| panic!("content must not reach a file others may read"),
            )
        },
    );
    assert!(matches!(result, Err(Error::Io(_))), "{result:?}");
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
}

#[cfg(windows)]
#[test]
fn windows_exported_file_carries_the_folders_inheritable_entries() {
    let root = tempfile::tempdir().unwrap();
    let parent = windows_test_parent(root.path());
    win::set_test_parent_inheritable_dacl(&parent).unwrap();
    // What any other application's new file gets in this folder.
    let ordinary = root.path().join("ordinary");
    std::fs::write(&ordinary, b"").unwrap();
    atomic_replace_at(
        &parent,
        OsStr::new("export.pgn"),
        NewEntryAccess::FolderDefault,
        |file| {
            assert!(win::test_security_descriptor_is_creator_only(file)?);
            file.write_all(b"new").map_err(io)
        },
    )
    .unwrap()
    .expect_durable();
    let exported = File::open(root.path().join("export.pgn")).unwrap();
    assert!(!win::test_security_descriptor_is_creator_only(&exported).unwrap());
    assert_eq!(
        win::test_security_descriptor(&exported).unwrap(),
        win::test_security_descriptor(&File::open(&ordinary).unwrap()).unwrap()
    );
}

#[test]
fn retained_parent_descriptor_installs_without_reopening_a_target_path() {
    let dir = tempfile::tempdir().expect("tempdir");
    #[cfg(unix)]
    let parent = std::fs::File::open(dir.path()).expect("open parent");
    #[cfg(windows)]
    let parent = windows_test_parent(dir.path());
    let moved = dir.path().with_extension("moved");
    std::fs::rename(dir.path(), &moved).expect("rename parent");
    atomic_replace_at(
        &parent,
        std::ffi::OsStr::new("artifact.pgn"),
        NewEntryAccess::Private,
        |file| file.write_all(b"exact").map_err(io),
    )
    .expect("fd-relative replace")
    .expect_durable();
    assert_eq!(
        std::fs::read(moved.join("artifact.pgn")).expect("read"),
        b"exact"
    );
    assert!(atomic_replace_at(
        &parent,
        std::ffi::OsStr::new("nested/name"),
        NewEntryAccess::Private,
        |_| Ok(())
    )
    .is_err());
}

fn assert_atomic_entry_point_refuses_an_empty_or_multicomponent_leaf<T>(
    entry_point: impl Fn(&File, &OsStr) -> Result<T, Error>,
) {
    let temp = tempfile::tempdir().expect("tempdir");
    let parent_path = temp.path().join("parent");
    std::fs::write(&parent_path, b"parent").expect("write parent");
    let parent = File::open(parent_path).expect("open parent");
    for leaf in [OsStr::new(""), OsStr::new("nested/file")] {
        assert!(matches!(
            entry_point(&parent, leaf),
            Err(Error::InvalidInput(_))
        ));
    }
}

#[test]
fn atomic_replace_at_refuses_an_empty_or_multicomponent_leaf() {
    assert_atomic_entry_point_refuses_an_empty_or_multicomponent_leaf(|parent, leaf| {
        atomic_replace_at(parent, leaf, NewEntryAccess::Private, |_| Ok(()))
    });
}

#[test]
fn atomic_replace_at_with_precommit_refuses_an_empty_or_multicomponent_leaf() {
    assert_atomic_entry_point_refuses_an_empty_or_multicomponent_leaf(|parent, leaf| {
        atomic_replace_at_with_precommit(
            parent,
            leaf,
            NewEntryAccess::Private,
            || Ok(()),
            |_| Ok(()),
        )
    });
}

#[test]
fn atomic_replace_at_identified_refuses_an_empty_or_multicomponent_leaf() {
    assert_atomic_entry_point_refuses_an_empty_or_multicomponent_leaf(|parent, leaf| {
        atomic_replace_at_identified(parent, leaf, NewEntryAccess::Private, |_| Ok(()))
    });
}

#[test]
fn atomic_replace_at_identified_with_precommit_refuses_an_empty_or_multicomponent_leaf() {
    assert_atomic_entry_point_refuses_an_empty_or_multicomponent_leaf(|parent, leaf| {
        atomic_replace_at_identified_with_precommit(
            parent,
            leaf,
            NewEntryAccess::Private,
            || Ok(()),
            |_| Ok(()),
        )
    });
}
#[cfg(unix)]
fn assert_logical_parent_unchanged(parent: &File, logical: &Path) -> Result<(), Error> {
    use std::os::unix::fs::MetadataExt;
    let expected = parent.metadata()?;
    let current = std::fs::symlink_metadata(logical)?;
    if current.file_type().is_symlink()
        || current.dev() != expected.dev()
        || current.ino() != expected.ino()
    {
        return Err(Error::Conflict(
            "logical parent changed after resolution".into(),
        ));
    }
    Ok(())
}
#[cfg(unix)]
#[test]
fn fd_replace_rejects_real_logical_parent_swap_without_touching_either_target() {
    let root = tempfile::tempdir().unwrap();
    let logical = root.path().join("logical");
    let old = root.path().join("old");
    std::fs::create_dir(&logical).unwrap();
    std::fs::write(logical.join("artifact"), b"old").unwrap();
    let parent = std::fs::File::open(&logical).unwrap();
    std::fs::rename(&logical, &old).unwrap();
    std::fs::create_dir(&logical).unwrap();
    std::fs::write(logical.join("artifact"), b"outside").unwrap();
    let result = atomic_replace_at_with_precommit(
        &parent,
        std::ffi::OsStr::new("artifact"),
        NewEntryAccess::Private,
        || assert_logical_parent_unchanged(&parent, &logical),
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(matches!(result, Err(Error::Conflict(_))));
    assert_eq!(std::fs::read(old.join("artifact")).unwrap(), b"old");
    assert_eq!(std::fs::read(logical.join("artifact")).unwrap(), b"outside");
}
#[cfg(unix)]
#[test]
fn fd_replace_rejects_symlink_logical_parent_swap_without_touching_either_target() {
    let root = tempfile::tempdir().unwrap();
    let logical = root.path().join("logical");
    let replacement = root.path().join("replacement");
    let old = root.path().join("old");
    std::fs::create_dir(&logical).unwrap();
    std::fs::create_dir(&replacement).unwrap();
    std::fs::write(logical.join("artifact"), b"old").unwrap();
    std::fs::write(replacement.join("artifact"), b"outside").unwrap();
    let parent = std::fs::File::open(&logical).unwrap();
    std::fs::rename(&logical, &old).unwrap();
    std::os::unix::fs::symlink(&replacement, &logical).unwrap();
    let result = atomic_replace_at_with_precommit(
        &parent,
        std::ffi::OsStr::new("artifact"),
        NewEntryAccess::Private,
        || assert_logical_parent_unchanged(&parent, &logical),
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(matches!(result, Err(Error::Conflict(_))));
    assert_eq!(std::fs::read(old.join("artifact")).unwrap(), b"old");
    assert_eq!(
        std::fs::read(replacement.join("artifact")).unwrap(),
        b"outside"
    );
}
#[test]
fn replacement_preserves_existing_target_and_mode() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("old");
    std::fs::write(&target, b"old").expect("write");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o640)).expect("mode");
    }
    atomic_replace(&target, |file| file.write_all(b"new").map_err(io))
        .expect("replace")
        .expect_durable();
    assert_eq!(std::fs::read(&target).expect("read"), b"new");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(
            std::fs::metadata(&target)
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777,
            0o640
        );
    }
}

#[test]
fn caller_precommit_runs_after_revalidation_before_rename_and_preserves_target_on_conflict() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let complete = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let observed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let injector = PrecommitOrder {
        complete: complete.clone(),
        observed_at_rename: observed.clone(),
    };
    set_test_atomic_file_injector(Some(Arc::new(injector)));
    atomic_replace_with_precommit(
        &target,
        || {
            complete.store(true, std::sync::atomic::Ordering::SeqCst);
            Ok(())
        },
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replace")
    .expect_durable();
    set_test_atomic_file_injector(None);
    assert!(observed.load(std::sync::atomic::Ordering::SeqCst));
    assert_eq!(std::fs::read(&target).expect("target"), b"new");
    let rejected = dir.path().join("rejected");
    std::fs::write(&rejected, b"old").expect("old");
    assert!(matches!(
        atomic_replace_with_precommit(
            &rejected,
            || Err(Error::Conflict("caller validation failed".into())),
            |file| file.write_all(b"new").map_err(io)
        ),
        Err(Error::Conflict(_))
    ));
    assert_eq!(std::fs::read(&rejected).expect("target"), b"old");
    assert_eq!(std::fs::read_dir(dir.path()).expect("entries").count(), 2);
}
#[test]
fn file_fault_matrix_preserves_old_or_absent_target() {
    for point in [
        AtomicFileFaultPoint::ParentOpen,
        AtomicFileFaultPoint::TempfileCreate,
        AtomicFileFaultPoint::Write,
        AtomicFileFaultPoint::Flush,
        AtomicFileFaultPoint::FileSync,
        AtomicFileFaultPoint::PermissionCopy,
        AtomicFileFaultPoint::PreCommitRevalidate,
        AtomicFileFaultPoint::Rename,
    ] {
        let dir = tempfile::tempdir().expect("tempdir");
        let target = dir.path().join("new");
        let fault = Fault(Some(point), None, Arc::new(Mutex::new(Vec::new())));
        assert!(run_atomic_file_fault(&target, Arc::new(fault), |f| f
            .write_all(b"new")
            .map_err(io))
        .is_err());
        assert!(!target.exists());
    }
}

#[test]
fn file_post_commit_and_cleanup_precedence_are_explicit() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("new");
    let sync_fault = Fault(
        Some(AtomicFileFaultPoint::ParentSync),
        None,
        Arc::new(Mutex::new(Vec::new())),
    );
    assert!(matches!(
        run_atomic_file_fault(&target, Arc::new(sync_fault), |f| f
            .write_all(b"new")
            .map_err(io)),
        Ok(AtomicFileOutcome::CommittedDurabilityUncertain(_))
    ));
    assert_eq!(std::fs::read(&target).expect("read"), b"new");
    let second = dir.path().join("second");
    let cleanup_points = Arc::new(Mutex::new(Vec::new()));
    let cleanup_fault = Fault(
        Some(AtomicFileFaultPoint::Write),
        Some(AtomicFileFaultPoint::Cleanup),
        cleanup_points.clone(),
    );
    assert!(run_atomic_file_fault(&second, Arc::new(cleanup_fault), |_| Ok(())).is_err());
    assert!(cleanup_points
        .lock()
        .expect("lock")
        .contains(&AtomicFileFaultPoint::Cleanup));
    assert!(!second.exists());
    let third = dir.path().join("third");
    let real_cleanup_fault = BreakCleanup {
        parent: dir.path().to_path_buf(),
    };
    match run_atomic_file_fault(&third, Arc::new(real_cleanup_fault), |_| Ok(())) {
        Err(error @ Error::OperationAndCleanup { .. }) => {
            let Error::OperationAndCleanup { primary, cleanup } = &error else {
                unreachable!();
            };
            assert!(primary.contains("I/O failure: primary"), "{primary}");
            assert!(!cleanup.is_empty());
            let serialized = serde_json::to_string(&error).expect("serialize cleanup error");
            let payload: serde_json::Value =
                serde_json::from_str(&serialized).expect("serialized error is a JSON object");
            assert_eq!(payload["category"], "operation-and-cleanup");
            assert_eq!(
                payload["message"],
                "Operation failed; temporary cleanup also failed"
            );
        }
        other => panic!("expected structured cleanup error, got {other:?}"),
    }
}

#[test]
fn workspace_file_name_taken_at_revalidation_and_at_rename_cleans_temporary_file() {
    for point in [
        AtomicFileFaultPoint::PreCommitRevalidate,
        AtomicFileFaultPoint::Rename,
    ] {
        let root = tempfile::tempdir().expect("tempdir");
        let target = root.path().join("target");
        let parent = open_parent_no_follow(&target).expect("parent");
        let _injector = install_test_atomic_file_injector(Arc::new(Mutation {
            point,
            target: target.clone(),
            #[cfg(not(windows))]
            parent: root.path().to_path_buf(),
            action: "create",
        }));
        clear_durability_log();
        let error = atomic_create_at_identified(
            &parent,
            OsStr::new("target"),
            NewEntryAccess::Private,
            |file| file.write_all(b"new").map_err(io),
        )
        .expect_err("competing creator wins");
        let payload = serde_json::to_value(&error).expect("error payload");
        assert_eq!(payload["category"], "conflict");
        assert_eq!(payload["nameTaken"], true);
        assert!(durability_log().contains(&"target_stat:revalidation"));
        assert_eq!(std::fs::read(&target).expect("winner"), b"racer");
        assert_eq!(std::fs::read_dir(root.path()).expect("entries").count(), 1);
    }
}

#[test]
fn workspace_file_name_taken_initial_refusal_precedes_temporary_file_creation() {
    let root = tempfile::tempdir().expect("tempdir");
    let target = root.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let parent = open_parent_no_follow(&target).expect("parent");
    let calls = Arc::new(std::sync::Mutex::new(Vec::new()));
    let _injector = install_test_atomic_file_injector(Arc::new(Fault(
        Some(AtomicFileFaultPoint::TempfileCreate),
        None,
        calls.clone(),
    )));
    let error = atomic_create_at_identified(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |_| panic!("existing target must be refused before writing"),
    )
    .expect_err("name taken");
    assert_eq!(serde_json::to_value(error).unwrap()["nameTaken"], true);
    assert!(calls.lock().expect("calls").is_empty());
    assert_eq!(std::fs::read(target).expect("old bytes"), b"old");
}

fn assert_create_rejects_nonregular_race(point: AtomicFileFaultPoint, action: &'static str) {
    let root = tempfile::tempdir().expect("tempdir");
    let target = root.path().join("target");
    let parent = open_parent_no_follow(&target).expect("parent");
    let _injector = install_test_atomic_file_injector(Arc::new(Mutation {
        point,
        target: target.clone(),
        #[cfg(not(windows))]
        parent: root.path().to_path_buf(),
        action,
    }));
    let error = atomic_create_at_identified(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect_err("non-regular competing node must be rejected");
    assert!(
        matches!(&error, Error::InvalidInput(message)
            if message == "target must be a regular file, not a link or special file"),
        "{error:?}"
    );
    let payload = serde_json::to_value(&error).expect("error payload");
    assert_eq!(payload["category"], "invalid-input");
    assert!(payload.get("nameTaken").is_none(), "{payload}");
    let metadata = std::fs::symlink_metadata(&target).expect("preserved target");
    match action {
        "directory" => {
            assert!(metadata.is_dir());
            assert_eq!(std::fs::read_dir(&target).expect("directory").count(), 0);
        }
        #[cfg(unix)]
        "symlink" => {
            assert!(metadata.file_type().is_symlink());
            assert_eq!(
                std::fs::read_link(&target).expect("link"),
                Path::new("replacement")
            );
        }
        _ => unreachable!("test action"),
    }
    let entries: Vec<_> = std::fs::read_dir(root.path())
        .expect("entries")
        .map(|entry| entry.expect("entry").file_name())
        .collect();
    assert_eq!(entries, vec![OsString::from("target")]);
}

#[test]
fn workspace_file_name_taken_rejects_directories_at_revalidation_and_at_rename() {
    for point in [
        AtomicFileFaultPoint::PreCommitRevalidate,
        AtomicFileFaultPoint::Rename,
    ] {
        assert_create_rejects_nonregular_race(point, "directory");
    }
}

#[cfg(unix)]
#[test]
fn workspace_file_name_taken_rejects_symlinks_at_revalidation() {
    assert_create_rejects_nonregular_race(AtomicFileFaultPoint::PreCommitRevalidate, "symlink");
}

#[test]
fn workspace_file_name_taken_keeps_other_rename_failures_as_io() {
    let root = tempfile::tempdir().expect("tempdir");
    let parent = open_parent_no_follow(&root.path().join("target")).expect("parent");
    let _injector = install_test_atomic_file_injector(Arc::new(Fault(
        Some(AtomicFileFaultPoint::Rename),
        None,
        Arc::new(std::sync::Mutex::new(Vec::new())),
    )));
    let error = atomic_create_at_identified(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect_err("injected I/O error");
    assert!(matches!(error, Error::Io(_)), "{error:?}");
    assert_eq!(std::fs::read_dir(root.path()).expect("entries").count(), 0);
}

#[test]
fn file_revalidation_races_are_conflicts_and_actual_rename_failure_is_preserved() {
    for (existing, action) in [(false, "create"), (true, "replace")] {
        let root = tempfile::tempdir().expect("tempdir");
        let parent = root.path().join("parent");
        std::fs::create_dir(&parent).expect("parent");
        let target = parent.join("target");
        if existing {
            std::fs::write(&target, b"old").expect("old");
        }
        let injector = Mutation {
            point: AtomicFileFaultPoint::PreCommitRevalidate,
            target: target.clone(),
            #[cfg(not(windows))]
            parent: parent.clone(),
            action,
        };
        match run_atomic_file_fault(&target, Arc::new(injector), |f| {
            f.write_all(b"new").map_err(io)
        }) {
            Err(Error::Conflict(_)) => {}
            other => panic!("{action} revalidation race: {other:?}"),
        }
        if action == "create" {
            assert_eq!(std::fs::read(&target).expect("read"), b"racer");
        }
        #[cfg(unix)]
        if action == "replace" {
            assert!(std::fs::symlink_metadata(&target)
                .expect("metadata")
                .file_type()
                .is_symlink());
        }
    }
    let root = tempfile::tempdir().expect("tempdir");
    let parent = root.path().join("parent");
    std::fs::create_dir(&parent).expect("parent");
    let target = parent.join("target");
    let injector = Mutation {
        point: AtomicFileFaultPoint::PreCommitRevalidate,
        target: target.clone(),
        #[cfg(not(windows))]
        parent: parent.clone(),
        action: "parent",
    };
    match run_atomic_file_fault(&target, Arc::new(injector), |f| {
        f.write_all(b"new").map_err(io)
    }) {
        Err(Error::Conflict(_)) => {}
        other => panic!("parent revalidation race: {other:?}"),
    }
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    let injector = Mutation {
        point: AtomicFileFaultPoint::Rename,
        target: target.clone(),
        #[cfg(not(windows))]
        parent: dir.path().to_path_buf(),
        action: "create",
    };
    let result = run_atomic_file_fault(&target, Arc::new(injector), |f| {
        f.write_all(b"new").map_err(io)
    });
    #[cfg(unix)]
    match result {
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
        other => panic!("rename collision: {other:?}"),
    }
    #[cfg(windows)]
    match result {
        Err(Error::Conflict(message)) if message == "Windows object name collision" => {}
        other => panic!("rename collision: {other:?}"),
    }
    assert_eq!(std::fs::read(target).expect("read"), b"racer");
}

#[test]
fn nofollow_rejects_ancestor_and_final_parent_symlinks_and_temp_collision_retries() {
    #[cfg(unix)]
    {
        let root = tempfile::tempdir().expect("root");
        let real = root.path().join("real");
        std::fs::create_dir(&real).expect("real");
        let ancestor = root.path().join("ancestor");
        std::os::unix::fs::symlink(&real, &ancestor).expect("symlink");
        assert!(atomic_replace(&ancestor.join("target"), |_| Ok(())).is_err());
        let final_parent = root.path().join("final");
        std::os::unix::fs::symlink(&real, &final_parent).expect("symlink");
        assert!(atomic_replace(&final_parent.join("target"), |_| Ok(())).is_err());
        let _temp_names =
            unix::scoped_test_temp_names(vec!["available".into(), "collision".into()]);
        std::fs::write(root.path().join("collision"), b"collision").expect("collision");
        atomic_replace(&root.path().join("target"), |f| {
            f.write_all(b"new").map_err(io)
        })
        .expect("retry")
        .expect_durable();
        assert_eq!(
            std::fs::read(root.path().join("target")).expect("target"),
            b"new"
        );
    }
}

#[cfg(unix)]
#[test]
fn temporary_name_overrides_are_thread_owned_and_scoped() {
    use std::sync::mpsc;
    use std::time::Duration;

    let (first_ready_tx, first_ready_rx) = mpsc::channel();
    let (second_ready_tx, second_ready_rx) = mpsc::channel();
    let (run_first_tx, run_first_rx) = mpsc::channel();
    let (first_done_tx, first_done_rx) = mpsc::channel();

    let first = std::thread::spawn(move || {
        let root = tempfile::tempdir().expect("first tempdir");
        std::fs::write(root.path().join(".atomic-first-collision"), b"collision")
            .expect("first collision");
        let observed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        {
            let _names = unix::scoped_test_temp_names(vec![
                ".atomic-first-unused".into(),
                ".atomic-first-available".into(),
                ".atomic-first-collision".into(),
            ]);
            first_ready_tx.send(()).expect("first ready");
            run_first_rx
                .recv_timeout(Duration::from_secs(5))
                .expect("run first");
            let observed_in_write = observed.clone();
            atomic_replace(&root.path().join("target"), |_| {
                observed_in_write.store(
                    root.path().join(".atomic-first-available").exists(),
                    std::sync::atomic::Ordering::SeqCst,
                );
                Ok(())
            })
            .expect("first replacement")
            .expect_durable();
        }
        first_done_tx.send(()).expect("first done");
        atomic_replace(&root.path().join("after-scope"), |_| {
            assert!(!root.path().join(".atomic-first-unused").exists());
            Ok(())
        })
        .expect("first replacement after scope")
        .expect_durable();
        let unwind = std::panic::catch_unwind(|| {
            let _names = unix::scoped_test_temp_names(vec![".atomic-first-panic-unused".into()]);
            panic!("exercise temporary-name guard cleanup");
        });
        assert!(unwind.is_err());
        atomic_replace(&root.path().join("after-unwind"), |_| {
            assert!(!root.path().join(".atomic-first-panic-unused").exists());
            Ok(())
        })
        .expect("first replacement after unwind")
        .expect_durable();
        observed.load(std::sync::atomic::Ordering::SeqCst)
    });

    first_ready_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("first installed names");
    let second = std::thread::spawn(move || {
        let root = tempfile::tempdir().expect("second tempdir");
        std::fs::write(root.path().join(".atomic-second-collision"), b"collision")
            .expect("second collision");
        let observed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let _names = unix::scoped_test_temp_names(vec![
            ".atomic-second-available".into(),
            ".atomic-second-collision".into(),
        ]);
        second_ready_tx.send(()).expect("second ready");
        first_done_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("first finished replacement");
        let observed_in_write = observed.clone();
        atomic_replace(&root.path().join("target"), |_| {
            observed_in_write.store(
                root.path().join(".atomic-second-available").exists(),
                std::sync::atomic::Ordering::SeqCst,
            );
            Ok(())
        })
        .expect("second replacement")
        .expect_durable();
        observed.load(std::sync::atomic::Ordering::SeqCst)
    });

    second_ready_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("second installed names");
    run_first_tx.send(()).expect("run first replacement");
    let first_observed_own_name = first.join().expect("first thread");
    let second_observed_own_name = second.join().expect("second thread");
    assert!(first_observed_own_name);
    assert!(second_observed_own_name);
}

#[test]
fn directory_install_faults_leave_the_name_free_until_the_commit() {
    for point in [
        AtomicDirFaultPoint::PreCommit,
        AtomicDirFaultPoint::InstallRename,
    ] {
        let mut fixture = DirectoryInstallFixture::new();
        assert!(fixture.install_with(Box::new(DirFault { point })).is_err());
        assert!(!fixture.target.exists(), "{point:?}");
        assert_eq!(std::fs::read(fixture.source.join("new")).unwrap(), b"new");
    }

    // The last check sees the first one, only the rename itself sees the second. There
    // Windows words its own conflict.
    for point in [
        AtomicDirFaultPoint::PreCommit,
        AtomicDirFaultPoint::InstallRename,
    ] {
        let mut fixture = DirectoryInstallFixture::new();
        let created = Box::new(TargetCreation {
            point,
            target: fixture.target.clone(),
        });
        let error = fixture
            .install_with(created)
            .expect_err("a name taken meanwhile must be refused");
        assert!(matches!(error, Error::Conflict(_)), "{point:?}: {error:?}");
        assert_eq!(std::fs::read_dir(&fixture.target).unwrap().count(), 0);
    }
}

#[cfg(unix)]
#[test]
fn directory_install_refuses_a_source_swapped_for_a_link_before_the_commit() {
    let mut fixture = DirectoryInstallFixture::new();
    let swap = Box::new(SourceSwap {
        source: fixture.source.clone(),
    });
    assert_fixed_conflict(
        fixture
            .install_with(swap)
            .expect_err("a swapped source must be refused"),
        "directory staging source changed concurrently",
    );
    assert!(!fixture.target.exists());
    assert!(std::fs::symlink_metadata(&fixture.source)
        .expect("source")
        .file_type()
        .is_symlink());
}

#[cfg(windows)]
fn run_atomic_at_fault<F>(
    parent: &File,
    leaf: &OsStr,
    injector: Arc<dyn AtomicWriterInjector + Send + Sync>,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
{
    set_test_atomic_file_injector(Some(injector));
    let result = atomic_replace_at_identified(parent, leaf, NewEntryAccess::Private, write_fn);
    set_test_atomic_file_injector(None);
    result
}

#[cfg(windows)]
fn assert_no_windows_temporary_files(path: &Path) {
    assert!(
        std::fs::read_dir(path)
            .expect("temporary directory")
            .filter_map(Result::ok)
            .all(|entry| !entry.file_name().to_string_lossy().starts_with(".atomic-")),
        "temporary file survived cleanup"
    );
}

#[cfg(windows)]
#[test]
fn windows_filetime_ticks_become_unix_seconds() {
    // 1970-01-01T00:00:00Z expressed as a FILETIME.
    assert_eq!(win::filetime_to_unix_seconds(116_444_736_000_000_000), 0);
    // 2001-09-09T01:46:40Z, i.e. Unix second 1_000_000_000.
    assert_eq!(
        win::filetime_to_unix_seconds(126_444_736_000_000_000),
        1_000_000_000
    );
    // Sub-second ticks truncate downwards rather than rounding into the next second.
    assert_eq!(win::filetime_to_unix_seconds(116_444_736_009_999_999), 0);
    // A zero or negative FILETIME is a pre-1970 instant, not a panic.
    assert_eq!(win::filetime_to_unix_seconds(0), -11_644_473_600);
    assert_eq!(win::filetime_to_unix_seconds(-1), -11_644_473_601);
    for bits in [116_444_735_990_000_000_u64, u64::MAX] {
        assert_eq!(
            win::filetime_bits_to_unix_seconds(bits),
            win::filetime_to_unix_seconds(bits as i64)
        );
    }
}

#[cfg(windows)]
#[test]
fn windows_enumerated_identity_equals_the_opened_child_identity() {
    // A raw `FileId` carries no volume serial and would fail every later confirmation, which
    // opens the child and compares `opened_file_identity`. No Linux run can observe this.
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("game.pgn"), b"pgn").expect("child file");
    std::fs::create_dir(dir.path().join("folder")).expect("child directory");
    let parent = windows_test_parent(dir.path());
    let listed = read_directory_entries_at(&parent, &CancellationToken::new(), None, &mut |_| true)
        .expect("listing");
    for (name, is_dir) in [("game.pgn", false), ("folder", true)] {
        let entry = listed
            .iter()
            .find(|entry| entry.name == OsStr::new(name))
            .unwrap_or_else(|| panic!("{name} must be listed"));
        assert_eq!(
            entry.identity,
            entry_identity_at(&parent, &entry.name, is_dir).expect("identity"),
            "{name} enumeration identity must equal the opened-handle identity"
        );
    }
}

#[cfg(windows)]
#[test]
fn windows_listing_reports_a_junction_as_other() {
    // A junction is FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT. Classified on
    // the directory bit it would be descended, `open_child_directory` would refuse it, and
    // the whole listing would fail where unix returns the tree minus the link.
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::create_dir(dir.path().join("real")).expect("target directory");
    windows_test_junction(&dir.path().join("link"), &dir.path().join("real"));
    let parent = windows_test_parent(dir.path());
    let listed = read_directory_entries_at(&parent, &CancellationToken::new(), None, &mut |_| true)
        .expect("listing");
    let link = listed
        .iter()
        .find(|entry| entry.name == OsStr::new("link"))
        .expect("the junction must be listed");
    assert_eq!(link.kind, DirectoryEntryKind::Other);
    let real = listed
        .iter()
        .find(|entry| entry.name == OsStr::new("real"))
        .expect("the real directory must be listed");
    assert_eq!(real.kind, DirectoryEntryKind::Directory);
}

#[cfg(windows)]
#[test]
fn windows_recursive_delete_refuses_a_junction_child_without_traversing_it() {
    // The Windows counterpart of `recursive_delete_rejects_symlink_children_without_
    // traversing_them`, which has to stay `#[cfg(unix)]` because it creates a symlink.
    // A junction is FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT: classified on
    // the directory bit the walk would descend it and delete another directory's contents,
    // so `enumerated_kind` reports `Other` and the removal fails closed exactly as unix does.
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join("root");
    let outside = temp.path().join("outside");
    let victim = root.join("victim");
    std::fs::create_dir(&root).expect("root");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::create_dir(&victim).expect("victim");
    std::fs::write(outside.join("keep"), b"outside").expect("outside file");
    windows_test_junction(&victim.join("link"), &outside);
    let parent = test_parent(&root);
    let expected = entry_identity_at(&parent, OsStr::new("victim"), true).expect("identity");

    let error = remove_entry_at(&parent, OsStr::new("victim"), expected, true)
        .expect_err("a junction child must be refused");

    assert!(matches!(error, Error::InvalidInput(_)), "{error:?}");
    assert_eq!(
        std::fs::read(outside.join("keep")).expect("outside intact"),
        b"outside",
        "the descent never followed the junction"
    );
    assert!(victim.exists(), "the refusal removes nothing");
}

#[cfg(windows)]
#[test]
fn directory_install_refuses_a_junction_as_the_staged_folder() {
    let root = tempfile::tempdir().expect("tempdir");
    let outside = root.path().join("outside");
    std::fs::create_dir(&outside).expect("outside");
    windows_test_junction(&root.path().join("staging"), &outside);
    let parent = open_parent_no_follow(&root.path().join("target")).expect("parent");

    let mut committed = false;
    let error = win::install_dir_at(
        &parent,
        OsStr::new("staging"),
        // Never compared: the junction is refused when it is opened.
        (0, 0),
        OsStr::new("target"),
        &mut committed,
    )
    .expect_err("a junction must be refused");

    assert!(matches!(error, Error::InvalidInput(_)), "{error:?}");
    assert!(!committed);
    assert!(!root.path().join("target").exists());
}

#[cfg(windows)]
#[test]
fn directory_install_refuses_a_junction_in_the_staged_tree() {
    let mut fixture = DirectoryInstallFixture::new();
    let outside = fixture.root.path().join("outside");
    std::fs::create_dir(&outside).expect("outside");
    std::fs::write(outside.join("sentinel"), b"untouched").expect("sentinel");
    windows_test_junction(&fixture.source.join("link"), &outside);

    let error = fixture
        .install()
        .expect_err("a junction in the staged tree must be refused");

    assert!(matches!(error, Error::InvalidInput(_)), "{error:?}");
    assert!(!fixture.target.exists(), "the refusal installs nothing");
    assert_eq!(
        std::fs::read(outside.join("sentinel")).unwrap(),
        b"untouched"
    );
}

#[cfg(windows)]
#[test]
fn windows_replace_at_installs_durably() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = windows_test_parent(dir.path());
    atomic_replace_at(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replace")
    .expect_durable();
    assert_eq!(
        std::fs::read(dir.path().join("target")).expect("target"),
        b"new"
    );
}

#[cfg(windows)]
#[test]
fn windows_replace_at_records_real_durability_sequence() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = windows_test_parent(dir.path());
    clear_durability_log();
    atomic_replace_at(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replace")
    .expect_durable();
    let log = durability_log();
    assert!(
        log.iter().position(|entry| *entry == "temp.flush")
            < log.iter().position(|entry| *entry == "temp.sync_all")
    );
    assert!(
        log.iter().position(|entry| *entry == "temp.metadata")
            < log.iter().position(|entry| *entry == "dir.sync_all")
    );
}

#[cfg(windows)]
#[test]
fn windows_precommit_logs_after_revalidation() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = windows_test_parent(dir.path());
    clear_durability_log();
    let observed = Arc::new(Mutex::new(Vec::new()));
    let observed_by_precommit = Arc::clone(&observed);
    atomic_replace_at_with_precommit(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        move || {
            observed_by_precommit
                .lock()
                .expect("log")
                .extend(durability_log());
            Ok(())
        },
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replace")
    .expect_durable();
    assert_eq!(
        observed.lock().expect("log").last().copied(),
        Some("target_stat:revalidation")
    );
}

#[cfg(windows)]
#[test]
fn windows_post_rename_identity_query_is_performed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    let parent = windows_test_parent(dir.path());
    clear_durability_log();
    let result = run_atomic_at_fault(
        &parent,
        OsStr::new("target"),
        Arc::new(Fault(None, None, Arc::new(Mutex::new(Vec::new())))),
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replace");
    result.outcome.expect_durable();
    let durability = durability_log();
    assert!(
        durability.contains(&"temp.metadata"),
        "durability log: {durability:?}"
    );
    assert_eq!(
        result.identity,
        crate::infra::path_authority::opened_file_identity(&File::open(&target).expect("target"))
            .expect("identity")
    );
    assert_eq!(std::fs::read(&target).expect("target"), b"new");
    // A live pathname swap cannot be staged while the private temporary is retained: the
    // exact sharing mask under test rejects the second opener, which is `f-20260916-12`. The
    // invariant it used to prove at runtime — that the post-rename identity comes from the
    // retained handle and never from re-opening the pathname — is pinned against the source
    // instead, beside this repository's other source pins in `infra/platform_support/tests.rs`,
    // so that rewriting the query to reopen the target fails a test rather than passing
    // silently.
}

#[cfg(windows)]
#[test]
fn windows_post_rename_metadata_failure_reports_uncertain_with_target_values() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = windows_test_parent(dir.path());
    let result = run_atomic_at_fault(
        &parent,
        OsStr::new("target"),
        Arc::new(Fault(
            Some(AtomicFileFaultPoint::PostRenameMetadata),
            None,
            Arc::new(Mutex::new(Vec::new())),
        )),
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("committed replacement retains its marker");
    assert!(matches!(
        result.outcome,
        AtomicFileOutcome::CommittedDurabilityUncertain(_)
    ));
    let target = File::open(dir.path().join("target")).expect("target");
    assert_eq!(
        result.identity,
        crate::infra::path_authority::opened_file_identity(&target).expect("identity")
    );
    assert_eq!(
        std::fs::read(dir.path().join("target")).expect("read"),
        b"new"
    );
}

#[cfg(windows)]
#[test]
fn windows_dacl_is_preserved_across_replacement() {
    for access in [
        NewEntryAccess::Private,
        NewEntryAccess::FolderDefault,
        NewEntryAccess::LikeSibling(OsStr::new("sibling")),
    ] {
        let dir = tempfile::tempdir().expect("tempdir");
        let target_path = dir.path().join("target");
        std::fs::write(&target_path, b"old").expect("old");
        std::fs::write(dir.path().join("sibling"), b"sibling").expect("sibling");
        win::set_test_target_security_descriptor(&target_path, win::TARGET_ACCESS)
            .expect("distinct target DACL");
        let parent = windows_test_parent(dir.path());
        let parent_dacl = win::test_security_descriptor(&parent).expect("parent DACL");
        let before = win::test_security_descriptor(&File::open(&target_path).expect("target"))
            .expect("target DACL");
        assert_ne!(before, parent_dacl);
        atomic_replace_at(&parent, OsStr::new("target"), access, |file| {
            file.write_all(b"new").map_err(io)
        })
        .expect("replace")
        .expect_durable();
        let after = win::test_security_descriptor(&File::open(&target_path).expect("target"))
            .expect("installed DACL");
        assert_eq!(before, after, "{access:?}");
    }
}

#[cfg(windows)]
#[test]
fn windows_derived_file_takes_its_siblings_dacl() {
    let root = tempfile::tempdir().unwrap();
    let parent = windows_test_parent(root.path());
    win::set_test_parent_inheritable_dacl(&parent).unwrap();
    let publish = |leaf: &str, access: NewEntryAccess<'_>| {
        atomic_replace_at(&parent, OsStr::new(leaf), access, |file| {
            file.write_all(b"new").map_err(io)
        })
        .unwrap()
        .expect_durable();
        win::test_security_descriptor(&File::open(root.path().join(leaf)).unwrap()).unwrap()
    };
    let private = publish("private.db3", NewEntryAccess::Private);
    let shared = publish("shared.db3", NewEntryAccess::FolderDefault);
    assert_ne!(private, shared);
    for (derived, sibling, expected) in [
        ("private.index", "private.db3", &private),
        ("shared.index", "shared.db3", &shared),
        ("orphan.index", "absent.db3", &private),
    ] {
        let access = NewEntryAccess::LikeSibling(OsStr::new(sibling));
        assert_eq!(&publish(derived, access), expected, "{derived}");
    }
}

#[cfg(windows)]
#[test]
fn windows_dacl_capture_failure_fails_closed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let result = run_atomic_file_fault(
        &target,
        Arc::new(Fault(
            Some(AtomicFileFaultPoint::DaclCapture),
            None,
            Arc::new(Mutex::new(Vec::new())),
        )),
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(result.is_err());
    assert_eq!(std::fs::read(&target).expect("target"), b"old");
    assert_no_windows_temporary_files(dir.path());
}

#[cfg(windows)]
#[test]
fn windows_dacl_apply_failure_fails_closed() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let result = run_atomic_file_fault(
        &target,
        Arc::new(Fault(
            Some(AtomicFileFaultPoint::DaclApply),
            None,
            Arc::new(Mutex::new(Vec::new())),
        )),
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(result.is_err());
    assert_eq!(std::fs::read(&target).expect("target"), b"old");
    assert_no_windows_temporary_files(dir.path());
}

#[cfg(windows)]
#[test]
fn windows_target_stat_failure_cleans_up() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let result = run_atomic_file_fault(
        &target,
        Arc::new(Fault(
            Some(AtomicFileFaultPoint::TargetStat),
            None,
            Arc::new(Mutex::new(Vec::new())),
        )),
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(result.is_err());
    assert_eq!(std::fs::read(&target).expect("target"), b"old");
    assert_no_windows_temporary_files(dir.path());
}

#[cfg(windows)]
#[test]
fn windows_temp_metadata_failure_cleans_up() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let result = run_atomic_file_fault(
        &target,
        Arc::new(Fault(
            Some(AtomicFileFaultPoint::TempMetadata),
            None,
            Arc::new(Mutex::new(Vec::new())),
        )),
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(result.is_err());
    assert_eq!(std::fs::read(&target).expect("target"), b"old");
    assert_no_windows_temporary_files(dir.path());
}

#[cfg(windows)]
#[test]
fn windows_workspace_entry_rename_to_one_character_preserves_typed_collisions() {
    for directory in [false, true] {
        let root = tempfile::tempdir().expect("root");
        let parent = windows_test_parent(root.path());
        for name in ["source", "second"] {
            let path = root.path().join(name);
            if directory {
                std::fs::create_dir(&path).expect("directory");
                std::fs::write(path.join("child"), name).expect("child");
            } else {
                std::fs::write(path, name).expect("file");
            }
        }
        let identity =
            entry_identity_at(&parent, OsStr::new("source"), directory).expect("source identity");
        let outcome = rename_workspace_entry_at(
            &parent,
            OsStr::new("source"),
            identity,
            directory,
            &parent,
            OsStr::new("X"),
        )
        .expect("rename to one-character leaf");
        assert!(matches!(outcome, AtomicFileOutcome::DurableCommit));
        assert!(!root.path().join("source").exists());
        assert_eq!(
            entry_identity_at(&parent, OsStr::new("X"), directory).expect("renamed identity"),
            identity
        );
        let second_identity =
            entry_identity_at(&parent, OsStr::new("second"), directory).expect("second identity");
        let error = rename_workspace_entry_at(
            &parent,
            OsStr::new("second"),
            second_identity,
            directory,
            &parent,
            OsStr::new("X"),
        )
        .expect_err("occupied one-character leaf");
        let payload = serde_json::to_value(error).expect("collision payload");
        assert_eq!(payload["category"], "conflict");
        assert_eq!(payload["nameTaken"], true);
        assert_eq!(
            entry_identity_at(&parent, OsStr::new("second"), directory)
                .expect("preserved source identity"),
            second_identity
        );
        for (name, contents) in [
            ("X", b"source".as_slice()),
            ("second", b"second".as_slice()),
        ] {
            let path = root.path().join(name);
            let path = if directory { path.join("child") } else { path };
            assert_eq!(std::fs::read(path).expect("preserved contents"), contents);
        }
    }
}

#[cfg(windows)]
#[test]
fn windows_rename_collision_is_conflict_not_io() {
    let root = tempfile::tempdir().expect("root");
    let parent = root.path().join("parent");
    std::fs::create_dir(&parent).expect("parent");
    let target = parent.join("target");
    let injector = Mutation {
        point: AtomicFileFaultPoint::Rename,
        target: target.clone(),
        #[cfg(not(windows))]
        parent: parent.clone(),
        action: "create",
    };
    let result = run_atomic_file_fault(&target, Arc::new(injector), |file| {
        file.write_all(b"new").map_err(io)
    });
    assert!(matches!(result, Err(Error::Conflict(_))));
    assert_eq!(std::fs::read(target).expect("racer"), b"racer");
    assert_no_windows_temporary_files(&parent);
}

#[cfg(windows)]
#[test]
fn windows_sharing_violation_is_conflict_not_io() {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE};
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let mut options = std::fs::OpenOptions::new();
    options
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE);
    let _holder = options.open(&target).expect("sharing holder");
    let parent = windows_test_parent(dir.path());
    let result = atomic_replace_at(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    );
    assert!(matches!(result, Err(Error::Conflict(_))));
    assert_eq!(std::fs::read(&target).expect("target"), b"old");
}

#[cfg(windows)]
#[test]
fn windows_private_temp_refuses_read_and_rename_while_held() {
    use std::io::{Seek, SeekFrom};
    use windows_sys::Win32::Foundation::ERROR_SHARING_VIOLATION;

    let dir = tempfile::tempdir().expect("tempdir");
    let parent = windows_test_parent(dir.path());
    let (name, mut file, _) =
        win::create_temp(&parent, None, NewEntryAccess::Private).expect("private temporary");
    let path = dir.path().join(&name);
    assert_eq!(
        File::open(&path)
            .expect_err("held temporary refuses readers")
            .raw_os_error(),
        Some(ERROR_SHARING_VIOLATION as i32)
    );
    assert_eq!(
        std::fs::rename(&path, dir.path().join("renamed"))
            .expect_err("held temporary refuses renames")
            .raw_os_error(),
        Some(ERROR_SHARING_VIOLATION as i32)
    );
    file.write_all(b"private bytes").expect("synchronous write");
    file.seek(SeekFrom::Start(0)).expect("rewind");
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).expect("synchronous read");
    assert_eq!(bytes, b"private bytes");
    drop(file);
    std::fs::remove_file(path).expect("remove temporary");
    assert_eq!(std::fs::read_dir(dir.path()).expect("directory").count(), 0);
}

#[cfg(windows)]
#[test]
fn windows_private_temp_refuses_a_non_single_leaf_name() {
    let dir = tempfile::tempdir().expect("tempdir");
    let _names = win::scoped_test_temp_names(vec!["a\\b".into()]);
    let parent = windows_test_parent(dir.path());
    let error = win::create_temp(&parent, None, NewEntryAccess::Private)
        .expect_err("non-leaf temporary name");
    assert!(matches!(error, Error::InvalidInput(_)), "{error:?}");
    assert_eq!(std::fs::read_dir(dir.path()).expect("directory").count(), 0);
}

#[cfg(windows)]
#[test]
fn windows_temp_name_collision_drives_the_retry() {
    let dir = tempfile::tempdir().expect("tempdir");
    std::fs::write(dir.path().join("collision"), b"existing").expect("collision");
    let _names = win::scoped_test_temp_names(vec!["available".into(), "collision".into()]);
    let parent = windows_test_parent(dir.path());
    atomic_replace_at(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("retry")
    .expect_durable();
    assert_eq!(
        std::fs::read(dir.path().join("target")).expect("target"),
        b"new"
    );
    assert_eq!(
        std::fs::read(dir.path().join("collision")).expect("collision"),
        b"existing"
    );
}

#[cfg(windows)]
#[test]
fn windows_readonly_target_is_replaced() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    let mut permissions = std::fs::metadata(&target).expect("metadata").permissions();
    permissions.set_readonly(true);
    std::fs::set_permissions(&target, permissions).expect("readonly");
    let parent = windows_test_parent(dir.path());
    atomic_replace_at(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replace readonly target")
    .expect_durable();
    assert_eq!(std::fs::read(&target).expect("target"), b"new");
}

#[cfg(windows)]
#[test]
fn windows_replace_succeeds_on_target_denying_generic_write() {
    let dir = tempfile::tempdir().expect("tempdir");
    let target = dir.path().join("target");
    std::fs::write(&target, b"old").expect("old");
    win::set_test_target_security_descriptor(&target, win::TARGET_ACCESS)
        .expect("target DACL without generic write");
    let parent = windows_test_parent(dir.path());
    atomic_replace_at(
        &parent,
        OsStr::new("target"),
        NewEntryAccess::Private,
        |file| file.write_all(b"new").map_err(io),
    )
    .expect("replacement only needs delete/read-control access to target")
    .expect_durable();
    assert_eq!(std::fs::read(&target).expect("target"), b"new");
}

#[cfg(windows)]
#[test]
fn windows_replace_under_a_read_only_ancestor_succeeds() {
    // Regression guard for the read-only walk: open_directory_path honours `writable` on its
    // base open but once demanded DIRECTORY_ACCESS (which carries GENERIC_WRITE) for every
    // child component, so the pre-commit revalidation — which opens the parent chain with
    // `writable = false` — failed on any path whose ancestor denies write. The source pin in
    // infra/platform_support/tests.rs proves the two-predicate split is still written; this
    // proves the behaviour it exists for. Nothing local executes it: it first runs on a
    // Windows runner.
    let dir = tempfile::tempdir().expect("tempdir");
    let ancestor = dir.path().join("ancestor");
    std::fs::create_dir(&ancestor).expect("ancestor");
    let writable_parent = ancestor.join("parent");
    std::fs::create_dir(&writable_parent).expect("writable parent");
    let target = writable_parent.join("target");
    std::fs::write(&target, b"old").expect("old");
    // Deny GENERIC_WRITE on the ancestor itself; traversal and revalidation need only
    // read access to it, and the replacement happens inside it via a retained descriptor.
    win::set_test_target_security_descriptor(&ancestor, win::TARGET_ACCESS)
        .expect("ancestor DACL without generic write");
    atomic_replace(&target, |file| file.write_all(b"new").map_err(io))
        .expect("a read-only ancestor must not block replacement")
        .expect_durable();
    assert_eq!(std::fs::read(&target).expect("target"), b"new");
}

fn owned_staging_fixture(parent: &Path) -> tempfile::TempDir {
    let inner = tempfile::Builder::new()
        .prefix(".zip")
        .tempdir_in(parent)
        .expect("inner staging");
    std::fs::create_dir(inner.path().join("nested")).expect("nested");
    std::fs::write(inner.path().join("nested").join("a.txt"), b"staged").expect("member");
    inner
}

fn assert_fixed_conflict(error: Error, expected: &str) {
    match error {
        Error::Conflict(message) => {
            assert_eq!(message, expected);
            assert!(!message.contains('/') && !message.contains('\\'));
        }
        other => panic!("expected Conflict, got {other:?}"),
    }
}

/// Installs `source` as `extracted` through its held parent and drops it, as a caller does.
fn install_owned(mut source: OwnedStagingDir) -> Result<(), Error> {
    let parent = source.binding().0.try_clone().expect("held parent");
    install_staging_dir_at(&mut source, &parent, OsStr::new("extracted"))
}

fn owned_staging_drop_removals() -> usize {
    OWNED_STAGING_DROP_REMOVALS.with(std::cell::Cell::get)
}

#[test]
fn owned_staging_dir_adopt_and_install_onto_an_absent_leaf() {
    let outer = tempfile::tempdir().expect("outer");
    let inner = owned_staging_fixture(outer.path());
    let before = owned_staging_drop_removals();
    let source = OwnedStagingDir::adopt(&inner).expect("adopt");
    install_owned(source).expect("install");
    assert_eq!(owned_staging_drop_removals(), before);
    assert_eq!(
        std::fs::read(outer.path().join("extracted/nested/a.txt")).expect("installed"),
        b"staged"
    );
    assert!(!inner.path().exists());
}

#[test]
fn owned_staging_dir_source_identity_substitution_before_commit_is_conflict() {
    let outer = tempfile::tempdir().expect("outer");
    let inner = owned_staging_fixture(outer.path());
    let source = OwnedStagingDir::adopt(&inner).expect("adopt");
    std::fs::remove_dir_all(inner.path()).expect("remove adopted leaf");
    std::fs::create_dir(inner.path()).expect("substitute leaf");
    std::fs::write(inner.path().join("planted.txt"), b"planted").expect("planted");
    let before = owned_staging_drop_removals();
    let error = install_owned(source).expect_err("substituted source must be refused");
    assert_fixed_conflict(error, "directory staging source changed concurrently");
    // A pre-commit refusal leaves Drop armed; its identity check spares the substitute.
    assert_eq!(owned_staging_drop_removals(), before + 1);
    assert!(!outer.path().join("extracted").exists());
    assert!(inner.path().join("planted.txt").exists());
}

#[test]
fn owned_staging_dir_drop_removes_unconsumed_leaf() {
    let outer = tempfile::tempdir().expect("outer");
    let inner = owned_staging_fixture(outer.path());
    let before = owned_staging_drop_removals();
    drop(OwnedStagingDir::adopt(&inner).expect("adopt"));
    assert_eq!(owned_staging_drop_removals(), before + 1);
    assert!(!inner.path().exists());
}

#[cfg(unix)]
#[test]
fn owned_staging_dir_parent_path_swap_cannot_redirect_install() {
    let root = tempfile::tempdir().expect("root");
    let parent = root.path().join("parent");
    let moved = root.path().join("moved");
    std::fs::create_dir(&parent).expect("parent");
    let inner = owned_staging_fixture(&parent);
    let source = OwnedStagingDir::adopt(&inner).expect("adopt");
    std::fs::rename(&parent, &moved).expect("move parent");
    std::fs::create_dir(&parent).expect("swap in a new parent");
    install_owned(source).expect("install");
    assert_eq!(
        std::fs::read(moved.join("extracted/nested/a.txt")).expect("held parent"),
        b"staged"
    );
    assert_eq!(std::fs::read_dir(&parent).expect("swapped").count(), 0);
}

/// The unix swap cannot be staged on Windows: while the staging handles are held the OS
/// refuses to rename their parent (measured on `windows-latest`, run 35424078540: os error 5),
/// so the held parent is still the named one when the install lands.
#[cfg(windows)]
#[test]
fn owned_staging_dir_held_parent_cannot_be_renamed_away_before_install() {
    let root = tempfile::tempdir().expect("root");
    let parent = root.path().join("parent");
    std::fs::create_dir(&parent).expect("parent");
    let inner = owned_staging_fixture(&parent);
    let source = OwnedStagingDir::adopt(&inner).expect("adopt");
    let refused = std::fs::rename(&parent, root.path().join("moved"))
        .expect_err("a held staging parent cannot be renamed");
    assert_eq!(refused.kind(), std::io::ErrorKind::PermissionDenied);
    install_owned(source).expect("install");
    assert_eq!(
        std::fs::read(parent.join("extracted").join("nested").join("a.txt")).expect("install"),
        b"staged"
    );
}

#[cfg(windows)]
#[test]
fn owned_staging_dir_verified_parent_refuses_when_child_identity_does_not_match() {
    let outer = tempfile::tempdir().expect("outer");
    let path = outer.path().join("child");
    std::fs::create_dir(&path).expect("child");
    let child = win::open_directory_path(&path, false).expect("open child");
    let identity = opened_identity(&child).expect("identity");
    let (reopened, leaf) = win::open_verified_parent(&path, identity, true, ParentAccess::Writable)
        .expect("genuine parent");
    assert_eq!(leaf, OsStr::new("child"));
    assert_eq!(
        entry_identity_at(&reopened, &leaf, true).expect("leaf under the held parent"),
        identity
    );
    for substituted in [
        (identity.0, identity.1.wrapping_add(1)),
        (identity.0.wrapping_add(1), identity.1),
    ] {
        assert_fixed_conflict(
            win::open_verified_parent(&path, substituted, true, ParentAccess::Writable)
                .expect_err("mismatched child identity must be refused"),
            "workspace entry changed concurrently",
        );
    }
}

#[cfg(unix)]
#[test]
fn owned_staging_dir_open_parent_refuses_when_child_identity_does_not_match() {
    let outer = tempfile::tempdir().expect("outer");
    std::fs::create_dir(outer.path().join("child")).expect("child");
    let parent = test_parent(outer.path());
    let child = open_directory_at(&parent, OsStr::new("child"), false).expect("open child");
    let identity = opened_identity(&child).expect("identity");
    let reopened = open_parent_directory(&child).expect("genuine parent");
    assert_eq!(
        opened_identity(&reopened).expect("parent identity"),
        opened_identity(&parent).expect("held identity")
    );
    for substituted in [
        (identity.0, identity.1.wrapping_add(1)),
        (identity.0.wrapping_add(1), identity.1),
    ] {
        set_open_parent_child_identity_hook(Some(substituted));
        let result = open_parent_directory(&child);
        set_open_parent_child_identity_hook(None);
        assert_fixed_conflict(
            result.expect_err("mismatched child identity must be refused"),
            "directory is not a child of its opened parent",
        );
    }
}

#[cfg(target_os = "linux")]
#[test]
fn the_parent_of_a_folder_on_fat_is_found_by_the_raw_inode() {
    use crate::infra::volume_numbers::test_support::start_on_fat;
    use std::os::unix::fs::MetadataExt;

    let outer = tempfile::tempdir().expect("outer");
    std::fs::create_dir(outer.path().join("child")).expect("child");
    let raw = std::fs::metadata(outer.path().join("child")).expect("metadata");
    let _numbers = start_on_fat(outer.path(), raw.dev(), "uuid:A258-B308", "start");
    let parent = test_parent(outer.path());
    let child = open_directory_at(&parent, OsStr::new("child"), false).expect("open child");
    assert_ne!(opened_identity(&child).expect("identity").1, raw.ino());
    let reopened = open_parent_directory(&child).expect("genuine parent");
    assert_eq!(
        opened_identity(&reopened).expect("parent identity"),
        opened_identity(&parent).expect("held identity")
    );
}

#[cfg(unix)]
struct SourceSubstitution {
    result: Result<(), Error>,
    swaps: usize,
    parent_sync: bool,
    preserved: bool,
}

#[cfg(unix)]
fn observe_source_substitution(fail_parent_sync: bool) -> SourceSubstitution {
    use std::os::unix::fs::MetadataExt;

    #[derive(Debug, Default)]
    struct Observation {
        swaps: usize,
        substitute: Option<(u64, u64)>,
        post_commit_parent_sync: bool,
    }
    struct Substitute {
        source: PathBuf,
        moved: PathBuf,
        observation: Arc<Mutex<Observation>>,
        fail_parent_sync: bool,
    }
    impl AtomicDirInjector for Substitute {
        fn inject(&self, point: AtomicDirFaultPoint) -> std::io::Result<()> {
            if point == AtomicDirFaultPoint::InstallRename {
                std::fs::rename(&self.source, &self.moved)?;
                std::fs::create_dir(&self.source)?;
                std::fs::write(self.source.join("engine"), b"UNVERIFIED-SUBSTITUTE")?;
                let metadata = std::fs::metadata(&self.source)?;
                let mut observation = self.observation.lock().unwrap();
                observation.swaps += 1;
                observation.substitute = Some((metadata.dev(), metadata.ino()));
            }
            if point == AtomicDirFaultPoint::ParentSync {
                self.observation.lock().unwrap().post_commit_parent_sync = true;
                if self.fail_parent_sync {
                    return Err(std::io::Error::other(
                        "parent sync must not precede confirmation",
                    ));
                }
            }
            Ok(())
        }
    }

    let root = tempfile::tempdir().unwrap();
    let temp = tempfile::Builder::new()
        .prefix(".source-probe-")
        .tempdir_in(root.path())
        .unwrap();
    std::fs::write(temp.path().join("engine"), b"VERIFIED-ORIGINAL").unwrap();
    let mut owner = OwnedStagingDir::adopt(&temp).unwrap();
    let source = temp.keep();
    let parent = owner.binding().0.try_clone().unwrap();
    let accepted_identity = owner.binding().2;
    let original_pin = owner.directory().unwrap().try_clone().unwrap();
    let moved = root.path().join("moved-original");
    let target = root.path().join("installed");
    let observation = Arc::new(Mutex::new(Observation::default()));
    let removals_before = OWNED_STAGING_DROP_REMOVALS.with(|count| count.get());
    set_test_atomic_dir_injector(Some(Box::new(Substitute {
        source: source.clone(),
        moved: moved.clone(),
        observation: observation.clone(),
        fail_parent_sync,
    })));
    let result = install_staging_dir_at(&mut owner, &parent, OsStr::new("installed"));
    set_test_atomic_dir_injector(None);

    // These fields belong to the real facade. It disarms only when its local committed
    // flag is true, so the observed disarm proves that flag without a production hook.
    let owner_armed = owner.armed;
    let owner_child_present = owner.child.is_some();
    let committed_from_facade_disarm = !owner_armed;
    let parent_identity = opened_identity(&parent).unwrap();
    let pin_identity = opened_identity(&original_pin).unwrap();
    let mut pin_bytes = Vec::new();
    open_regular_at(
        &original_pin,
        OsStr::new("engine"),
        RegularFileAccess::ReadOnly,
    )
    .unwrap()
    .read_to_end(&mut pin_bytes)
    .unwrap();
    let directory_identity = |path: &Path| {
        std::fs::symlink_metadata(path)
            .ok()
            .map(|metadata| (metadata.dev(), metadata.ino()))
    };
    let source_identity = directory_identity(&source);
    let target_identity = directory_identity(&target);
    let moved_identity = directory_identity(&moved);
    let source_bytes = std::fs::read(source.join("engine")).ok();
    let target_bytes = std::fs::read(target.join("engine")).ok();
    let moved_bytes = std::fs::read(moved.join("engine")).ok();
    drop(owner);
    let removals_after = OWNED_STAGING_DROP_REMOVALS.with(|count| count.get());
    let target_after_drop = directory_identity(&target);
    let moved_after_drop = directory_identity(&moved);
    let source_after_drop = directory_identity(&source);
    let observed = observation.lock().unwrap();
    eprintln!("NATIVE_SOURCE_COMMIT_PROBE source={source:?} target={target:?} moved={moved:?}");
    eprintln!("NATIVE_SOURCE_COMMIT_PROBE result={result:?} parent={parent_identity:?} accepted={accepted_identity:?} pin={pin_identity:?} pin_bytes={pin_bytes:?}");
    eprintln!("NATIVE_SOURCE_COMMIT_PROBE observation={observed:?} source={source_identity:?} target={target_identity:?} moved={moved_identity:?}");
    eprintln!("NATIVE_SOURCE_COMMIT_PROBE source_bytes={source_bytes:?} target_bytes={target_bytes:?} moved_bytes={moved_bytes:?}");
    eprintln!("NATIVE_SOURCE_COMMIT_PROBE committed_from_facade_disarm={committed_from_facade_disarm} owner_armed={owner_armed} owner_child_present={owner_child_present} drop_removal_delta={} after_drop_source={source_after_drop:?} after_drop_target={target_after_drop:?} after_drop_moved={moved_after_drop:?}", removals_after - removals_before);
    let swaps = observed.swaps;
    let substitute_identity = observed.substitute;
    let parent_sync = observed.post_commit_parent_sync;
    drop(observed);
    let refused_without_trusted_publication = matches!(&result, Err(Error::Conflict(_)))
        && target_identity == substitute_identity
        && target_bytes.as_deref() == Some(b"UNVERIFIED-SUBSTITUTE".as_slice())
        && moved_after_drop == Some(accepted_identity)
        && moved_bytes.as_deref() == Some(b"VERIFIED-ORIGINAL".as_slice())
        && source_after_drop.is_none()
        && committed_from_facade_disarm
        && removals_after == removals_before;
    drop(original_pin);
    drop(parent);
    root.close().unwrap();
    eprintln!("NATIVE_SOURCE_COMMIT_PROBE all native handles closed and disposable root removed before assertion");
    SourceSubstitution {
        result,
        swaps,
        parent_sync,
        preserved: refused_without_trusted_publication,
    }
}

#[cfg(unix)]
#[test]
fn catalog_install_publication_confirmation_completed_source_substitution() {
    let observed = observe_source_substitution(false);
    assert!(!observed.parent_sync,
        "SOURCE_MISMATCH_BEFORE_PARENT_SYNC: native mismatch must be refused before parent sync: {:?}", observed.result);
    assert_eq!(
        observed.swaps, 1,
        "the probe must complete exactly one substitution"
    );
    assert!(
        observed.preserved,
        "NATIVE_SOURCE_COMMIT_UNVERIFIED_PUBLICATION: {:?}",
        observed.result
    );
}

#[cfg(unix)]
#[test]
fn catalog_install_r12_source_mismatch_precedes_sync_failure() {
    let observed = observe_source_substitution(true);
    assert!(matches!(observed.result, Err(Error::Conflict(_))),
        "SOURCE_MISMATCH_SYNC_FAILURE_IS_HARD: native mismatch must precede applied sync uncertainty: {:?}", observed.result);
    assert!(!observed.parent_sync);
    assert_eq!(observed.swaps, 1);
    assert!(observed.preserved);
}

#[cfg(windows)]
#[test]
fn catalog_install_publication_confirmation_windows_renames_accepted_entry() {
    struct Swap {
        source: PathBuf,
        moved: PathBuf,
        refusal: Arc<Mutex<Option<i32>>>,
    }
    impl AtomicDirInjector for Swap {
        fn inject(&self, point: AtomicDirFaultPoint) -> std::io::Result<()> {
            if point == AtomicDirFaultPoint::InstallRename {
                match std::fs::rename(&self.source, &self.moved) {
                    Ok(()) => {
                        std::fs::create_dir(&self.source)?;
                        std::fs::write(self.source.join("foreign"), b"preserve substitute")?;
                    }
                    Err(error) if matches!(error.raw_os_error(), Some(5 | 32)) => {
                        *self.refusal.lock().unwrap() = error.raw_os_error();
                    }
                    Err(error) => return Err(error),
                }
            }
            Ok(())
        }
    }
    let root = tempfile::tempdir().unwrap();
    let temp = tempfile::tempdir_in(root.path()).unwrap();
    std::fs::write(temp.path().join("engine"), b"accepted original").unwrap();
    let mut source = OwnedStagingDir::adopt(&temp).unwrap();
    let source_path = temp.keep();
    let parent = source.binding().0.try_clone().unwrap();
    let expected = source.binding().2;
    let moved = root.path().join("moved-original");
    let refusal = Arc::new(Mutex::new(None));
    set_test_atomic_dir_injector(Some(Box::new(Swap {
        source: source_path.clone(),
        moved: moved.clone(),
        refusal: refusal.clone(),
    })));
    let result = install_staging_dir_at(&mut source, &parent, OsStr::new("installed"));
    set_test_atomic_dir_injector(None);
    let disarmed = !source.armed;
    drop(source);
    let installed = entry_identity_at(&parent, OsStr::new("installed"), true);
    let bytes = std::fs::read(root.path().join("installed/engine"));
    let substitute = std::fs::read(source_path.join("foreign")).ok();
    let original_moved = moved.exists();
    let refusal = *refusal.lock().unwrap();
    drop(parent);
    root.close().unwrap();
    assert!(result.is_ok(), "WINDOWS_ACCEPTED_SOURCE_ENTRY: {result:?}");
    assert!(disarmed);
    assert_eq!(installed.unwrap(), expected);
    assert_eq!(bytes.unwrap(), b"accepted original");
    assert!(
        !original_moved,
        "the exact accepted handle must reach the destination"
    );
    if refusal.is_some() {
        assert!(matches!(refusal, Some(5 | 32)));
        assert!(substitute.is_none());
    } else {
        assert_eq!(
            substitute.as_deref(),
            Some(b"preserve substitute".as_slice())
        );
    }
}

#[test]
fn joiner_absent_install_disarms_owned_cleanup_after_durability_uncertainty() {
    let root = tempfile::tempdir().unwrap();
    let temp = tempfile::tempdir_in(root.path()).unwrap();
    std::fs::write(temp.path().join("engine"), b"committed").unwrap();
    let mut source = OwnedStagingDir::adopt(&temp).unwrap();
    let _ = temp.keep();
    let parent = source.binding().0.try_clone().unwrap();
    let before = OWNED_STAGING_DROP_REMOVALS.with(|count| count.get());
    set_test_atomic_dir_injector(Some(Box::new(DirFault {
        point: AtomicDirFaultPoint::ParentSync,
    })));
    let result = install_staging_dir_at(&mut source, &parent, OsStr::new("installed"));
    set_test_atomic_dir_injector(None);
    assert!(matches!(
        result,
        Err(Error::CommittedDurabilityUncertain(_))
    ));
    drop(source);
    assert_eq!(
        OWNED_STAGING_DROP_REMOVALS.with(|count| count.get()),
        before
    );
    assert_eq!(
        std::fs::read(root.path().join("installed/engine")).unwrap(),
        b"committed"
    );
}

#[cfg(unix)]
#[test]
fn owned_staging_dir_relative_walk_refuses_a_planted_symlink_component() {
    let outer = tempfile::tempdir().expect("outer");
    let outside = outer.path().join("outside");
    std::fs::create_dir(&outside).expect("outside");
    let inner = owned_staging_fixture(outer.path());
    let staging = OwnedStagingDir::adopt(&inner).expect("adopt");
    let planted = inner.path().join("members");
    for create_file in [false, true] {
        let (target, link) = (outside.clone(), planted.clone());
        set_ensure_directory_pre_create_hook(Some(Box::new(move || {
            std::os::unix::fs::symlink(&target, &link).unwrap();
        })));
        let result = if create_file {
            staging
                .create_relative_regular(Path::new("members/a.txt"))
                .map(drop)
        } else {
            staging.ensure_relative_directory(Path::new("members/sub"))
        };
        set_ensure_directory_pre_create_hook(None);
        assert!(matches!(result, Err(Error::Io(_))), "{result:?}");
        assert_eq!(std::fs::read_dir(&outside).unwrap().count(), 0);
        std::fs::remove_file(&planted).expect("remove planted link");
    }
}

#[test]
fn owned_staging_dir_relative_walk_refuses_non_plain_components() {
    let outer = tempfile::tempdir().expect("outer");
    let inner = owned_staging_fixture(outer.path());
    let staging = OwnedStagingDir::adopt(&inner).expect("adopt");
    let absolute = outer.path().join("escaped");
    let mut refused = vec![
        Path::new(".."),
        Path::new("nested/../escaped"),
        Path::new("./nested"),
        Path::new("nested/./a"),
        Path::new("nested//a"),
        Path::new("nested/"),
        absolute.as_path(),
    ];
    if cfg!(windows) {
        refused.push(Path::new("C:escaped"));
    }
    for relative in refused {
        for result in [
            staging.ensure_relative_directory(relative),
            staging.create_relative_regular(relative).map(drop),
        ] {
            match result {
                Err(Error::InvalidInput(message)) => {
                    assert!(
                        !message.contains('/') && !message.contains("escaped"),
                        "{message}"
                    )
                }
                other => panic!("{relative:?} must be InvalidInput, got {other:?}"),
            }
        }
    }
    assert!(!outer.path().join("escaped").exists());
    staging
        .ensure_relative_directory(Path::new(""))
        .expect("empty relative is the staging root");
    assert!(matches!(
        staging.create_relative_regular(Path::new("")),
        Err(Error::InvalidInput(_))
    ));
}

#[test]
fn owned_staging_dir_create_relative_regular_is_exclusive() {
    let outer = tempfile::tempdir().expect("outer");
    let inner = owned_staging_fixture(outer.path());
    let staging = OwnedStagingDir::adopt(&inner).expect("adopt");
    let mut created = staging
        .create_relative_regular(Path::new("deep/er/b.txt"))
        .expect("create");
    created.write_all(b"member").expect("write");
    drop(created);
    assert!(staging
        .create_relative_regular(Path::new("deep/er/b.txt"))
        .is_err());
    staging
        .ensure_relative_directory(Path::new("deep/er"))
        .expect("existing directories are reopened");
    assert_eq!(
        std::fs::read(inner.path().join("deep/er/b.txt")).expect("member"),
        b"member"
    );
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = std::fs::metadata(inner.path().join("deep/er/b.txt"))
            .expect("metadata")
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}

#[test]
fn owned_staging_dir_drop_removes_unconsumed_leaf_after_keep() {
    let outer = tempfile::tempdir().expect("outer");
    let inner = owned_staging_fixture(outer.path());
    let staging = OwnedStagingDir::adopt(&inner).expect("adopt");
    let leaf = inner.keep();
    staging
        .create_relative_regular(Path::new("nested/b.txt"))
        .expect("create");
    let before = owned_staging_drop_removals();
    drop(staging);
    assert_eq!(owned_staging_drop_removals(), before + 1);
    assert!(!leaf.exists());
}

fn system_time_from_unix_secs(secs: i64) -> SystemTime {
    if secs >= 0 {
        SystemTime::UNIX_EPOCH + Duration::from_secs(secs as u64)
    } else {
        SystemTime::UNIX_EPOCH - Duration::from_secs(secs.unsigned_abs())
    }
}

#[test]
fn remove_atomic_temp_orphan_removes_aged_regular_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    std::fs::write(dir.path().join(&name), b"partial index").expect("write orphan");
    let entry = enumerated_entry(&parent, &name);
    let now = system_time_from_unix_secs(entry.modified_seconds + 60);

    let outcome = remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::from_secs(60));

    assert_eq!(outcome, AtomicTempSweepOutcome::Removed);
    assert!(!dir.path().join(&name).exists());
}

#[test]
fn remove_atomic_temp_orphan_keeps_young_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    std::fs::write(dir.path().join(&name), b"young temp").expect("write temp");
    let entry = enumerated_entry(&parent, &name);
    let now = system_time_from_unix_secs(entry.modified_seconds + 59);

    let outcome = remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::from_secs(60));

    assert_eq!(outcome, AtomicTempSweepOutcome::Kept);
    assert!(dir.path().join(&name).is_file());
}

#[test]
fn remove_atomic_temp_orphan_keeps_future_mtime_and_unrepresentable_now() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    std::fs::write(dir.path().join(&name), b"future temp").expect("write temp");
    let entry = enumerated_entry(&parent, &name);

    let future_now = system_time_from_unix_secs(entry.modified_seconds - 5);
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &entry, future_now, Duration::ZERO),
        AtomicTempSweepOutcome::Kept
    );
    assert!(dir.path().join(&name).is_file());

    let pre_epoch_now = SystemTime::UNIX_EPOCH - Duration::from_secs(1);
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &entry, pre_epoch_now, Duration::ZERO),
        AtomicTempSweepOutcome::Kept
    );
    assert!(dir.path().join(&name).is_file());
}

#[test]
fn remove_atomic_temp_orphan_keeps_non_candidates_and_non_regular_entries() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let dir_name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    std::fs::create_dir(dir.path().join(&dir_name)).expect("create dir");
    let bad_uuid = OsString::from(format!("{ATOMIC_TEMP_PREFIX}not-a-uuid"));
    std::fs::write(dir.path().join(&bad_uuid), b"not uuid").expect("write bad uuid");
    let bare_uuid: OsString = uuid::Uuid::new_v4().to_string().into();
    std::fs::write(dir.path().join(&bare_uuid), b"bare uuid").expect("write bare uuid");

    for leaf in [&dir_name, &bad_uuid, &bare_uuid] {
        let entry = enumerated_entry(&parent, leaf);
        let now = system_time_from_unix_secs(entry.modified_seconds + 120);
        assert_eq!(
            remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::ZERO),
            AtomicTempSweepOutcome::Kept
        );
    }
    assert!(dir.path().join(&dir_name).is_dir());
    assert!(dir.path().join(&bad_uuid).is_file());
    assert!(dir.path().join(&bare_uuid).is_file());

    #[cfg(unix)]
    {
        let target = dir.path().join("symlink-target");
        std::fs::write(&target, b"keep target").expect("write target");
        let link_name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
        std::os::unix::fs::symlink(&target, dir.path().join(&link_name)).expect("symlink");
        let entry = enumerated_entry(&parent, &link_name);
        let now = system_time_from_unix_secs(entry.modified_seconds + 120);
        assert_eq!(
            remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::ZERO),
            AtomicTempSweepOutcome::Kept
        );
        assert!(std::fs::symlink_metadata(dir.path().join(&link_name)).is_ok());
        assert_eq!(std::fs::read(&target).expect("read target"), b"keep target");
    }
}

#[test]
fn remove_atomic_temp_orphan_keeps_replaced_entry_on_identity_mismatch() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    let path = dir.path().join(&name);
    std::fs::write(&path, b"original").expect("write original");
    let listed = enumerated_entry(&parent, &name);

    std::fs::rename(&path, dir.path().join("original-aside")).expect("rename aside");
    std::fs::write(&path, b"replacement").expect("write replacement");
    let replaced = enumerated_entry(&parent, &name);
    assert_ne!(listed.identity, replaced.identity);

    let now = system_time_from_unix_secs(listed.modified_seconds + 120);
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &listed, now, Duration::ZERO),
        AtomicTempSweepOutcome::Kept
    );
    assert_eq!(
        std::fs::read(&path).expect("read replacement"),
        b"replacement"
    );
}

#[test]
fn remove_atomic_temp_orphan_keeps_live_atomic_replace_writer_temp() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let target = OsStr::new("published.ecsi");
    let mut saw_live_temp = false;

    let outcome = atomic_replace_at(&parent, target, NewEntryAccess::Private, |temp| {
        let temps = read_directory_entries_at(
            &parent,
            &CancellationToken::new(),
            None,
            &mut is_atomic_temp_name,
        )?;
        assert_eq!(temps.len(), 1, "expected one live atomic temporary");
        let temp_entry = &temps[0];
        let now = system_time_from_unix_secs(temp_entry.modified_seconds + 120);
        assert_eq!(
            remove_atomic_temp_orphan_at(&parent, temp_entry, now, Duration::ZERO),
            AtomicTempSweepOutcome::Kept
        );
        assert!(
            dir.path().join(&temp_entry.name).is_file(),
            "live writer temporary must remain on disk"
        );
        saw_live_temp = true;
        temp.write_all(b"published payload").map_err(Error::from)
    })
    .expect("atomic_replace_at must succeed");

    assert!(matches!(outcome, AtomicFileOutcome::DurableCommit));

    assert!(saw_live_temp);
    assert_eq!(
        std::fs::read(dir.path().join(target)).expect("read published"),
        b"published payload"
    );
    let remaining = read_directory_entries_at(
        &parent,
        &CancellationToken::new(),
        None,
        &mut is_atomic_temp_name,
    )
    .expect("list remaining");
    assert!(
        remaining.is_empty(),
        "no atomic temp should remain: {remaining:?}"
    );
}

#[cfg(unix)]
#[test]
fn remove_atomic_temp_orphan_keeps_separately_locked_temp_on_unix() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    std::fs::write(dir.path().join(&name), b"locked temp").expect("write temp");
    let entry = enumerated_entry(&parent, &name);
    let now = system_time_from_unix_secs(entry.modified_seconds + 120);

    let holder = open_regular_at(&parent, &name, RegularFileAccess::ReadOnly).expect("open holder");
    lock_advisory_file(&holder, AdvisoryLockMode::NonBlocking).expect("lock holder");

    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::from_secs(60)),
        AtomicTempSweepOutcome::Kept
    );
    assert!(dir.path().join(&name).is_file());

    drop(holder);
    // Another test's fork can hold the dropped holder's descriptor until its exec, so the
    // sweep keeps the temporary until that transient copy of the lock is gone.
    let after_release = retry_until_lock_released(|| {
        match remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::from_secs(60)) {
            AtomicTempSweepOutcome::Kept => None,
            other => Some(other),
        }
    });
    assert_eq!(after_release, Some(AtomicTempSweepOutcome::Removed));
    assert!(!dir.path().join(&name).exists());
}

#[cfg(unix)]
#[test]
fn remove_atomic_temp_orphan_reports_unsupported_lock_on_unix() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    std::fs::write(dir.path().join(&name), b"orphan").expect("write orphan");
    let entry = enumerated_entry(&parent, &name);
    let now = system_time_from_unix_secs(entry.modified_seconds + 120);

    let _guard = scoped_test_atomic_temp_lock_unsupported();
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &entry, now, Duration::from_secs(60)),
        AtomicTempSweepOutcome::LockUnsupported
    );
    assert!(dir.path().join(&name).is_file());
}

#[cfg(unix)]
#[test]
fn atomic_replace_at_succeeds_when_unix_temp_lock_fails() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let target = OsStr::new("published.ecsi");
    let _guard = scoped_test_writer_temp_lock_failure();

    let outcome = atomic_replace_at(&parent, target, NewEntryAccess::Private, |temp| {
        temp.write_all(b"unlocked publish").map_err(Error::from)
    })
    .expect("atomic_replace_at must succeed when writer lock fails");

    assert!(matches!(outcome, AtomicFileOutcome::DurableCommit));
    assert_eq!(
        std::fs::read(dir.path().join(target)).expect("read published"),
        b"unlocked publish"
    );
}

#[test]
fn remove_atomic_temp_orphan_keeps_missing_entry_after_listing() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());
    let name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    let path = dir.path().join(&name);
    std::fs::write(&path, b"vanishing orphan").expect("write orphan");
    let listed = enumerated_entry(&parent, &name);
    std::fs::remove_file(&path).expect("unlink before sweep");

    let now = system_time_from_unix_secs(listed.modified_seconds + 120);
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &listed, now, Duration::ZERO),
        AtomicTempSweepOutcome::Kept
    );
    assert!(!path.exists());
}

#[cfg(unix)]
#[test]
fn remove_atomic_temp_orphan_keeps_entry_replaced_by_symlink_or_directory_on_unix() {
    let dir = tempfile::tempdir().expect("tempdir");
    let parent = test_parent(dir.path());

    let symlink_name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    let symlink_path = dir.path().join(&symlink_name);
    std::fs::write(&symlink_path, b"original").expect("write original");
    let listed_for_symlink = enumerated_entry(&parent, &symlink_name);
    std::fs::remove_file(&symlink_path).expect("remove original");
    let target = dir.path().join("symlink-target");
    std::fs::write(&target, b"keep target").expect("write target");
    std::os::unix::fs::symlink(&target, &symlink_path).expect("replace with symlink");

    let now = system_time_from_unix_secs(listed_for_symlink.modified_seconds + 120);
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &listed_for_symlink, now, Duration::ZERO),
        AtomicTempSweepOutcome::Kept
    );
    assert!(std::fs::symlink_metadata(&symlink_path).is_ok());
    assert_eq!(std::fs::read(&target).expect("read target"), b"keep target");

    let dir_name: OsString = format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into();
    let dir_path = dir.path().join(&dir_name);
    std::fs::write(&dir_path, b"original").expect("write original");
    let listed_for_dir = enumerated_entry(&parent, &dir_name);
    std::fs::remove_file(&dir_path).expect("remove original");
    std::fs::create_dir(&dir_path).expect("replace with dir");

    let now = system_time_from_unix_secs(listed_for_dir.modified_seconds + 120);
    assert_eq!(
        remove_atomic_temp_orphan_at(&parent, &listed_for_dir, now, Duration::ZERO),
        AtomicTempSweepOutcome::Kept
    );
    assert!(dir_path.is_dir());
}
