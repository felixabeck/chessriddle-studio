use super::*;
use crate::{
    db::bound_sqlite::{BoundDatabase, SqliteMode},
    infra::path_authority::database_test_support::replace_parent_with_same_inode_hard_link,
};
use diesel::Connection as _;
use rusqlite::Connection;
use std::{
    collections::BTreeSet,
    ffi::OsStr,
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};

#[derive(Clone, Debug, Default, Eq, PartialEq)]
struct SidecarListing {
    held: BTreeSet<String>,
    replacement: BTreeSet<String>,
}

struct ParentSwapGuard {
    path: PathBuf,
    held_parent: PathBuf,
}

impl ParentSwapGuard {
    fn replace(path: &Path) -> Self {
        let held_parent = replace_parent_with_same_inode_hard_link(path);
        Self {
            path: path.to_path_buf(),
            held_parent,
        }
    }

    fn listing(&self, leaf: &str) -> SidecarListing {
        SidecarListing {
            held: sidecar_listing(&self.held_parent, leaf),
            replacement: sidecar_listing(self.path.parent().expect("database parent"), leaf),
        }
    }

    fn restore(&mut self) {
        self.try_restore().expect("restore authorized parent");
    }

    fn try_restore(&mut self) -> std::io::Result<()> {
        let parent = self.path.parent().expect("database parent");
        if self.held_parent.exists() {
            let _ = fs::remove_dir_all(parent);
            fs::rename(&self.held_parent, parent)?;
        }
        Ok(())
    }
}

impl Drop for ParentSwapGuard {
    // Never panics: a panic here while a failing test unwinds aborts the whole test binary
    // and hides every result (Windows refuses to rename a directory with open files in it).
    fn drop(&mut self) {
        if let Err(error) = self.try_restore() {
            eprintln!("could not restore the authorized parent: {error}");
        }
    }
}

struct LeafSwapGuard {
    path: PathBuf,
    backup: PathBuf,
    replacement: PathBuf,
}

impl LeafSwapGuard {
    fn new(path: &Path, replacement: &Path) -> Self {
        let backup = path.with_file_name(format!(
            "{}.leaf-swap-original",
            path.file_name().expect("database leaf").to_string_lossy()
        ));
        Self {
            path: path.to_path_buf(),
            backup,
            replacement: replacement.to_path_buf(),
        }
    }

    fn swap_to_replacement(&mut self) {
        if self.backup.exists() {
            return;
        }
        fs::rename(&self.path, &self.backup).expect("move authorized database aside");
        fs::hard_link(&self.replacement, &self.path).expect("link replacement database");
    }

    fn restore(&mut self) {
        self.try_restore()
            .expect("restore authorized database leaf");
    }

    fn try_restore(&mut self) -> std::io::Result<()> {
        if self.backup.exists() {
            let _ = fs::remove_file(&self.path);
            fs::rename(&self.backup, &self.path)?;
        }
        Ok(())
    }
}

impl Drop for LeafSwapGuard {
    // Never panics, for the same reason as `ParentSwapGuard`.
    fn drop(&mut self) {
        if let Err(error) = self.try_restore() {
            eprintln!("could not restore the authorized database leaf: {error}");
        }
    }
}

fn sidecar_listing(parent: &Path, leaf: &str) -> BTreeSet<String> {
    let names = [
        format!("{leaf}-wal"),
        format!("{leaf}-shm"),
        format!("{leaf}-journal"),
    ];
    fs::read_dir(parent)
        .expect("list database parent")
        .filter_map(Result::ok)
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|entry| names.iter().any(|name| name == entry))
        .collect()
}

fn seed_database(path: &Path, revision: i64, journal_mode: &str) {
    let connection = Connection::open(path).expect("open database fixture");
    connection
        .execute_batch(&format!(
            "PRAGMA journal_mode = {journal_mode};\
                 CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);\
                 INSERT INTO Info (Name, Value) VALUES ('DataRevision', '{revision}');"
        ))
        .expect("seed database fixture");
}

fn read_revision_from_plain_path(path: &Path) -> u64 {
    let connection = Connection::open(path).expect("open fixture to inspect revision");
    connection
        .query_row(
            "SELECT CAST(Value AS INTEGER) FROM Info WHERE Name = 'DataRevision'",
            [],
            |row| row.get(0),
        )
        .expect("read fixture revision")
}

fn journal_mode(path: &Path) -> String {
    let connection = Connection::open(path).expect("open fixture to inspect journal mode");
    connection
        .query_row("PRAGMA journal_mode", [], |row| row.get(0))
        .expect("read fixture journal mode")
}

fn new_database_parent(root: &Path) -> PathBuf {
    let parent = root.join("authorized");
    fs::create_dir(&parent).expect("create database parent");
    parent
}

// SQLite's WALINDEX_LOCK_OFFSET and SQLITE_SHM_NLOCK.
#[cfg(unix)]
const WAL_INDEX_LOCK_OFFSET: i64 = 120;
#[cfg(unix)]
const WAL_INDEX_LOCK_SLOTS: i64 = 8;

#[cfg(unix)]
fn sqlite_shared_read_lock_query() -> libc::flock {
    const PENDING_BYTE: libc::off_t = 0x4000_0000;
    const SHARED_FIRST: libc::off_t = PENDING_BYTE + 2;
    const SHARED_SIZE: libc::off_t = 510;

    let mut query: libc::flock = unsafe { std::mem::zeroed() };
    query.l_type = libc::F_WRLCK as _;
    query.l_whence = libc::SEEK_SET as _;
    query.l_start = SHARED_FIRST;
    query.l_len = SHARED_SIZE;
    query.l_pid = 0;
    query
}

#[cfg(unix)]
pub(super) fn assert_sqlite_shared_read_lock_is_held(probe: &fs::File) {
    assert!(
        sqlite_shared_read_lock_is_held(probe),
        "SQLite shared read lock absent"
    );
}

#[cfg(unix)]
fn sqlite_shared_read_lock_is_held(probe: &fs::File) -> bool {
    native_lock_is_held(probe, sqlite_shared_read_lock_query())
}

#[cfg(unix)]
fn native_lock_is_held(probe: &impl std::os::fd::AsRawFd, mut lock: libc::flock) -> bool {
    let probe_fd = probe.as_raw_fd();
    let child = unsafe { libc::fork() };
    assert!(child >= 0, "fork lock observer");
    if child == 0 {
        let result = unsafe { libc::fcntl(probe_fd, libc::F_GETLK, &mut lock) };
        let status = if result != 0 {
            2
        } else if lock.l_type != libc::F_UNLCK as libc::c_short {
            0
        } else {
            1
        };
        unsafe { libc::_exit(status) };
    }

    let mut status = 0;
    let waited = unsafe { libc::waitpid(child, &mut status, 0) };
    assert_eq!(waited, child, "wait for lock observer");
    assert!(
        libc::WIFEXITED(status),
        "lock observer did not exit normally"
    );
    assert!(libc::WEXITSTATUS(status) <= 1, "F_GETLK observer failed");
    libc::WEXITSTATUS(status) == 0
}

#[cfg(target_os = "linux")]
use crate::infra::inode_ownership::open_descriptor_count;

#[cfg(target_os = "linux")]
fn assert_final_release_closed_descriptors(identity: (u64, u64), diagnostic: &str) {
    crate::infra::inode_ownership::FINAL_RELEASE_COUNTS.with(|counts| {
        let counts = counts.borrow();
        let final_count = counts
            .iter()
            .rev()
            .find(|(released, _)| *released == identity)
            .expect("final release observation");
        assert_eq!(final_count.1, 0, "{diagnostic}");
    });
}

#[cfg(unix)]
fn sqlite_shm_lock_query() -> libc::flock {
    let mut query: libc::flock = unsafe { std::mem::zeroed() };
    query.l_type = libc::F_WRLCK as _;
    query.l_whence = libc::SEEK_SET as _;
    query.l_start = WAL_INDEX_LOCK_OFFSET as _;
    query.l_len = WAL_INDEX_LOCK_SLOTS as _;
    query
}

#[cfg(unix)]
fn bound_wal_reader(
    bound: &BoundDatabase,
) -> rusqlite::Result<crate::db::bound_sqlite::BoundConnection<Connection>> {
    let lifetime = bound.connection_lifetime().unwrap();
    Connection::open_with_flags(
        bound.uri(SqliteMode::ReadWrite).unwrap(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )
    .map(|reader| lifetime.wrap(reader))
    .and_then(|reader| {
        reader.execute_batch("BEGIN; SELECT Value FROM Info;")?;
        Ok(reader)
    })
}

#[cfg(unix)]
fn assert_descriptors_have_identity(fds: &[libc::c_int], identity: (u64, u64)) {
    use crate::infra::fs::raw_libc_stat_identity;

    assert!(!fds.is_empty(), "expected retained descriptors");
    for fd in fds {
        let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
        assert_eq!(unsafe { libc::fstat(*fd, stat.as_mut_ptr()) }, 0);
        assert_eq!(
            raw_libc_stat_identity(unsafe { &stat.assume_init() }),
            identity,
            "retained descriptor names another inode"
        );
    }
}

#[cfg(unix)]
fn lock_plain_database(path: &Path) -> (fs::File, Connection) {
    let probe = fs::File::open(path).expect("open database inode for lock probe");
    let reader = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .expect("open database reader");
    reader
        .execute_batch("BEGIN;")
        .expect("begin read transaction");
    reader
        .query_row(
            "SELECT Value FROM Info WHERE Name='DataRevision'",
            [],
            |row| row.get::<_, String>(0),
        )
        .expect("take SQLite shared read lock");
    (probe, reader)
}

#[cfg(unix)]
fn ownership_repository(
    path: &Path,
) -> (
    DatabaseRepository,
    crate::infra::path_authority::DatabaseFileTarget,
    fs::File,
    DatabaseConnection,
) {
    let repository = DatabaseRepository::default();
    let target = test_target(path);
    let mut connection = repository.initialization_connection(&target, None).unwrap();
    migrations::prepare_database(&mut connection, "ownership witness", "").unwrap();
    let probe = fs::File::open(path).unwrap();
    connection
        .batch_execute("BEGIN; SELECT Value FROM Info WHERE Name='DataRevision';")
        .unwrap();
    assert_sqlite_shared_read_lock_is_held(&probe);
    (repository, target, probe, connection)
}

#[cfg(unix)]
#[test]
fn cross_capability_expired_registration_uses_the_same_admission_liveness() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("expired.db3");
    let (repository, target, probe, connection) = ownership_repository(&path);
    let (entered, entry) = std::sync::mpsc::channel();
    let (resume, resumed) = std::sync::mpsc::channel();
    crate::db::bound_sqlite::set_registration_drop_hook(&target, move || {
        entered.send(()).unwrap();
        let _ = resumed.recv_timeout(Duration::from_secs(10));
    });
    drop(connection);
    std::thread::scope(|scope| {
        scope.spawn(move || drop(repository));
        entry.recv_timeout(Duration::from_secs(10)).unwrap();
        assert!(
            !sqlite_shared_read_lock_is_held(&probe),
            "all SQLite connections must be closed before registration removal"
        );
        let ordinary = crate::infra::fs::open_regular_at(
            target.parent(),
            target.leaf(),
            crate::infra::fs::RegularFileAccess::ReadOnly,
        );
        assert!(
            matches!(ordinary, Err(Error::Conflict(_))),
            "a retiring primary must exclude ordinary opens until its pin closes"
        );
        resume.send(()).unwrap();
    });
    drop(probe);
    drop(BoundDatabase::acquire(&target).unwrap());
}

#[cfg(unix)]
#[test]
fn primary_pin_final_close_serializes_successor_and_preserves_its_runtime_lock() {
    let name = "db::repository::bound_sqlite_witnesses::primary_pin_final_close_serializes_successor_and_preserves_its_runtime_lock";
    crate::db::test_support::run_isolated(name, || {
        use crate::infra::inode_ownership::{PRIMARY_CLOSE_BARRIERS, REGISTRY};
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("primary-successor.db3");
        seed_database(&path, 1, "DELETE");
        let target = test_target(&path);
        let probe = fs::File::open(&path).unwrap();
        let predecessor = BoundDatabase::acquire(&target).unwrap();
        let entered = Arc::new(std::sync::Barrier::new(2));
        let resume = Arc::new(std::sync::Barrier::new(2));
        let (started, start) = std::sync::mpsc::channel();
        let (locked, lock) = std::sync::mpsc::channel();
        let (release, released) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            let entered_close = Arc::clone(&entered);
            let resume_close = Arc::clone(&resume);
            let closer = scope.spawn(move || {
                PRIMARY_CLOSE_BARRIERS
                    .with(|slot| *slot.borrow_mut() = Some((entered_close, resume_close)));
                drop(predecessor);
            });
            entered.wait();
            // Exercise both schedules. A faulty unlocked close lets the successor take locks
            // before we release the predecessor, so the final runtime lock assertion detects it.
            let serialized = matches!(
                REGISTRY.get().unwrap().try_lock(),
                Err(std::sync::TryLockError::WouldBlock)
            );
            let target = &target;
            scope.spawn(move || {
                started.send(()).unwrap();
                let successor = BoundDatabase::acquire(target).unwrap();
                let reader = bound_wal_reader(&successor).unwrap();
                locked.send(()).unwrap();
                released.recv_timeout(Duration::from_secs(10)).unwrap();
                drop(reader);
                drop(successor);
            });
            start.recv_timeout(Duration::from_secs(10)).unwrap();
            if serialized {
                resume.wait();
                closer.join().unwrap();
                lock.recv_timeout(Duration::from_secs(10)).unwrap();
            } else {
                let result = lock.recv_timeout(Duration::from_secs(10));
                resume.wait();
                closer.join().unwrap();
                result.unwrap();
            }
            let held = sqlite_shared_read_lock_is_held(&probe);
            release.send(()).unwrap();
            assert!(
                held,
                "predecessor primary pin close released the successor SQLite lock"
            );
            assert!(
                serialized,
                "primary pin close must exclude successor admission"
            );
        });
    });
}

#[cfg(unix)]
#[test]
fn primary_pin_reuse_and_rejected_candidates_preserve_live_sqlite_locks() {
    let name = "db::repository::bound_sqlite_witnesses::primary_pin_reuse_and_rejected_candidates_preserve_live_sqlite_locks";
    crate::db::test_support::run_isolated(name, || {
        use crate::infra::inode_ownership::{PRIMARY_PIN_TEST_CONTROLS, REGISTRY};
        let root = tempfile::tempdir().unwrap();
        let live_path = root.path().join("locked-primary.db3");
        seed_database(&live_path, 1, "DELETE");
        let live_target = test_target(&live_path);
        let probe = fs::File::open(&live_path).unwrap();
        let bound = BoundDatabase::acquire(&live_target).unwrap();
        let reader = bound_wal_reader(&bound).unwrap();
        for _ in 0..3 {
            let reused = BoundDatabase::acquire(&live_target).unwrap();
            assert_eq!(bound.token(), reused.token());
            drop(reused);
            assert_sqlite_shared_read_lock_is_held(&probe);
        }
        let path = root.path().join("candidate.db3");
        fs::write(&path, b"candidate").unwrap();
        let candidate = test_target(&path);
        let swap = path.clone();
        let live = live_path.clone();
        PRIMARY_PIN_TEST_CONTROLS.with(|controls| {
            controls.borrow_mut().after_identify = Some(Box::new(move || {
                fs::remove_file(&swap).unwrap();
                fs::hard_link(live, swap).unwrap();
            }))
        });
        assert!(matches!(
            BoundDatabase::acquire(&candidate),
            Err(Error::Conflict(_))
        ));
        assert!(!crate::db::bound_sqlite::has_binding_for_test(&candidate));
        assert_sqlite_shared_read_lock_is_held(&probe);
        #[cfg(not(target_os = "linux"))]
        {
            let registry = REGISTRY.get().unwrap().lock().unwrap();
            assert_eq!(
                registry.quarantined_descriptors[&live_target.identity()].len(),
                1
            );
        }
        fs::remove_file(&path).unwrap();
        fs::write(&path, b"unclassified candidate").unwrap();
        let candidate = test_target(&path);
        PRIMARY_PIN_TEST_CONTROLS
            .with(|controls| controls.borrow_mut().inspect_error = Some(libc::EIO));
        assert!(
            matches!(BoundDatabase::acquire(&candidate), Err(Error::Io(error)) if error.raw_os_error() == Some(libc::EIO))
        );
        assert!(!crate::db::bound_sqlite::has_binding_for_test(&candidate));
        assert_sqlite_shared_read_lock_is_held(&probe);
        #[cfg(not(target_os = "linux"))]
        {
            let registry = REGISTRY.get().unwrap().lock().unwrap();
            assert_eq!(registry.unclassified_descriptors.len(), 1);
        }
        drop(reader);
        drop(bound);
        let registry = REGISTRY.get().unwrap().lock().unwrap();
        assert!(registry.quarantined_descriptors.is_empty());
        assert!(registry.unclassified_descriptors.is_empty());
    });
}

#[cfg(unix)]
#[test]
fn cross_capability_sidecar_handoff_keeps_shm_locks_and_releases_at_last_connection() {
    use crate::infra::path_authority::{DatabaseHandle, PathAuthority, PathOperation};
    use std::os::fd::FromRawFd;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("owner.db3");
    seed_database(&path, 1, "DELETE");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let first = bound.connection_lifetime().unwrap().wrap(
        Connection::open_with_flags(
            bound.uri(SqliteMode::ReadWrite).unwrap(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_URI,
        )
        .unwrap(),
    );
    first.execute_batch("PRAGMA journal_mode=WAL; UPDATE Info SET Value='2' WHERE Name='DataRevision'; BEGIN; SELECT Value FROM Info;").unwrap();
    let shm = root.path().join("owner.db3-shm");
    let alias = root.path().join("shm-alias.db3");
    fs::hard_link(&shm, &alias).unwrap();
    let mut authority = PathAuthority::open(root.path().join("authority.json"), vec![]).unwrap();
    let handle = DatabaseHandle::new(
        authority
            .grant_persistent_file_for_test(
                &alias,
                "sidecar alias",
                vec![PathOperation::DatabaseRead],
            )
            .id,
    );
    let sidecar_target = authority
        .database_file_target(&handle, PathOperation::DatabaseRead)
        .unwrap();
    let query = sqlite_shm_lock_query();
    let native =
        crate::db::bound_sqlite::open_bound_sidecar_for_test(&bound, "-shm", libc::O_RDONLY)
            .unwrap();
    let probe = unsafe { fs::File::from_raw_fd(native) };
    assert!(
        native_lock_is_held(&probe, query),
        "handoff must not close a fresh descriptor of SQLite's locked SHM inode"
    );
    let second = bound.connection_lifetime().unwrap().wrap(
        Connection::open_with_flags(
            bound.uri(SqliteMode::ReadWrite).unwrap(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE | rusqlite::OpenFlags::SQLITE_OPEN_URI,
        )
        .unwrap(),
    );
    second
        .execute_batch("BEGIN; SELECT Value FROM Info;")
        .unwrap();
    assert!(matches!(
        BoundDatabase::acquire(&sidecar_target),
        Err(Error::Conflict(_))
    ));
    drop(first);
    assert!(
        native_lock_is_held(&probe, query),
        "one surviving connection retains SHM locks"
    );
    assert!(matches!(
        BoundDatabase::acquire(&sidecar_target),
        Err(Error::Conflict(_))
    ));
    #[cfg(target_os = "linux")]
    let shm_identity = crate::infra::path_authority::opened_file_identity(&probe).unwrap();
    drop(probe);
    drop(second);
    #[cfg(target_os = "linux")]
    assert_final_release_closed_descriptors(
        shm_identity,
        "sidecar descriptor must close before final release",
    );
    drop(BoundDatabase::acquire(&sidecar_target).unwrap());
    assert!(
        matches!(
            crate::infra::fs::open_regular_at(
                target.parent(),
                target.leaf(),
                crate::infra::fs::RegularFileAccess::ReadOnly
            ),
            Err(Error::Conflict(_))
        ),
        "the idle primary binding remains an incompatible holder"
    );
    drop(bound);
}

#[cfg(unix)]
#[test]
fn cross_capability_shm_alias_refuses_capability_after_wal_reader() {
    use crate::infra::fs::{open_regular_at, RegularFileAccess};
    use std::os::fd::FromRawFd;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("shm-owner.db3");
    seed_database(&path, 1, "WAL");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let mut reader = repository.initialization_connection(&target, None).unwrap();
    reader
        .batch_execute("BEGIN; SELECT Value FROM Info;")
        .unwrap();
    let shm = root.path().join("shm-owner.db3-shm");
    let alias = root.path().join("alias.pgn");
    fs::hard_link(&shm, &alias).unwrap();
    let bound = BoundDatabase::acquire(&target).unwrap();
    let native =
        crate::db::bound_sqlite::open_bound_sidecar_for_test(&bound, "-shm", libc::O_RDONLY)
            .unwrap();
    let probe = unsafe { fs::File::from_raw_fd(native) };
    assert!(native_lock_is_held(&probe, sqlite_shm_lock_query()));
    let attempt = open_regular_at(
        target.parent(),
        alias.file_name().unwrap(),
        RegularFileAccess::ReadOnly,
    );
    assert!(
        matches!(attempt, Err(Error::Conflict(_))),
        "capability alias of live SHM must be refused"
    );
    assert!(native_lock_is_held(&probe, sqlite_shm_lock_query()));
    drop(attempt);
    assert!(
        native_lock_is_held(&probe, sqlite_shm_lock_query()),
        "refusal cleanup must preserve SHM locks"
    );
    drop(probe);
    drop(reader);
    drop(repository);
    drop(bound);
}

#[cfg(unix)]
#[test]
fn cross_capability_shm_alias_refuses_wal_after_capability_owner() {
    use crate::infra::fs::{open_regular_at, RegularFileAccess};
    use std::os::fd::AsRawFd;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("shm-successor.db3");
    seed_database(&path, 1, "WAL");
    let target = test_target(&path);
    let alias = root.path().join("alias.pgn");
    fs::write(&alias, b"").unwrap();
    let capability = open_regular_at(
        target.parent(),
        alias.file_name().unwrap(),
        RegularFileAccess::ReadOnly,
    )
    .unwrap();
    let fd = capability.as_raw_fd();
    fs::hard_link(&alias, root.path().join("shm-successor.db3-shm")).unwrap();
    let bound = BoundDatabase::acquire(&target).unwrap();
    let attempt = bound_wal_reader(&bound);
    assert!(
        attempt.is_err(),
        "WAL open must refuse an existing capability owner of SHM"
    );
    assert!(
        bound.refusal_count() > 0,
        "SHM sidecar admission must record the refusal"
    );
    assert!(
        unsafe { libc::fcntl(fd, libc::F_GETFD) } >= 0,
        "refused sidecar must leave capability descriptor open"
    );
    drop(attempt);
    drop(capability);
    let retry = bound_wal_reader(&bound).unwrap();
    drop(retry);
    drop(bound);
}

#[cfg(unix)]
#[test]
fn cross_capability_shm_alias_refuses_another_registration_and_preserves_locks() {
    use std::os::fd::FromRawFd;
    let root = tempfile::tempdir().unwrap();
    let first_path = root.path().join("first-domain.db3");
    let second_path = root.path().join("second-domain.db3");
    seed_database(&first_path, 1, "WAL");
    seed_database(&second_path, 2, "WAL");
    let first_target = test_target(&first_path);
    let second_target = test_target(&second_path);
    assert_ne!(first_target.identity(), second_target.identity());
    let first = BoundDatabase::acquire(&first_target).unwrap();
    let first_reader = bound_wal_reader(&first).unwrap();
    let first_shm = root.path().join("first-domain.db3-shm");
    fs::hard_link(&first_shm, root.path().join("second-domain.db3-shm")).unwrap();
    let native =
        crate::db::bound_sqlite::open_bound_sidecar_for_test(&first, "-shm", libc::O_RDONLY)
            .unwrap();
    let probe = unsafe { fs::File::from_raw_fd(native) };
    assert!(native_lock_is_held(&probe, sqlite_shm_lock_query()));
    let second = BoundDatabase::acquire(&second_target).unwrap();
    assert_ne!(first.token(), second.token());
    let attempt = bound_wal_reader(&second);
    assert!(
        attempt.is_err(),
        "another registration must not share the locked SHM inode"
    );
    assert!(
        second.refusal_count() > 0,
        "SHM domain conflict must record a refusal"
    );
    assert!(
        native_lock_is_held(&probe, sqlite_shm_lock_query()),
        "refused WAL open must preserve the first registration's SHM locks"
    );
    drop(attempt);
    drop(second);
    assert!(
        native_lock_is_held(&probe, sqlite_shm_lock_query()),
        "refusal cleanup must preserve the first registration's SHM locks"
    );
    drop(probe);
    drop(first_reader);
    drop(first);
    let retry = BoundDatabase::acquire(&second_target).unwrap();
    drop(bound_wal_reader(&retry).unwrap());
    drop(retry);
}

#[cfg(unix)]
#[test]
fn cross_capability_resolved_consumers_preserve_repository_locks_in_both_orders() {
    use crate::infra::path_authority::{
        EngineHandle, EngineImageHandle, EngineResourceHandle, EngineResourceHandleKind,
        OpeningBookHandle, PathAuthority, PathOperation as Op, SharedPathAuthority,
    };
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("locked.db3");
    let alias = root.path().join("hard-link.db3");
    let (repository, target, probe, connection) = ownership_repository(&path);
    fs::hard_link(&path, &alias).unwrap();
    let independent = root.path().join("independent");
    fs::write(&independent, b"[Event \"independent\"]\n\n1. e4 *\n").unwrap();
    for operation in [
        Op::PuzzleRead,
        Op::PuzzleDelete,
        Op::ReadPgn,
        Op::WritePgn,
        Op::EngineExecute,
        Op::EngineResourceRead,
        Op::OpeningBookRead,
        Op::ImageRead,
        Op::DownloadFile,
    ] {
        for selected in [&path, &alias, &independent] {
            let mut authority =
                PathAuthority::open(root.path().join("authority.json"), vec![]).unwrap();
            let grant = authority
                .grant_persistent_file_for_test(selected, "picked file", vec![operation])
                .id;
            let result = match operation {
                Op::PuzzleRead | Op::PuzzleDelete => {
                    let shared = SharedPathAuthority::installed(authority);
                    crate::puzzle::resolve_puzzle_with_authority(&shared, &grant, operation)
                        .map(|_| ())
                }
                Op::EngineExecute => authority
                    .engine_executable(&EngineHandle::new(grant), operation)
                    .map(|_| ()),
                Op::EngineResourceRead => authority
                    .engine_resource(&EngineResourceHandle::new(
                        grant,
                        EngineResourceHandleKind::File,
                        "resource".into(),
                    ))
                    .map(|_| ()),
                Op::OpeningBookRead => authority
                    .opening_book_descriptor(&OpeningBookHandle::new(grant))
                    .map(|_| ()),
                Op::ImageRead => {
                    let shared = SharedPathAuthority::uninitialized();
                    shared.install(authority).unwrap();
                    crate::infra::path_authority::engine_image_reader_for(
                        &shared,
                        &EngineImageHandle::new(grant),
                        usize::MAX,
                    )
                    .map(|_| ())
                }
                _ => authority.resolve(&grant, operation, &[]).map(|_| ()),
            };
            assert_sqlite_shared_read_lock_is_held(&probe);
            // A puzzle capability opens no descriptor whose close could release these locks.
            let opens_nothing = matches!(operation, Op::PuzzleRead | Op::PuzzleDelete);
            if selected == &independent || opens_nothing {
                assert!(result.is_ok(), "compatible {operation:?}: {result:?}");
            } else {
                assert!(
                    matches!(result, Err(Error::Conflict(_))),
                    "alias {operation:?}: {result:?}"
                );
            }
        }
    }
    drop(connection);
    drop(repository);
    drop(probe);
    for operation in [
        Op::ReadPgn,
        Op::WritePgn,
        Op::EngineExecute,
        Op::EngineResourceRead,
        Op::OpeningBookRead,
        Op::ImageRead,
        Op::DownloadFile,
    ] {
        for selected in [&path, &alias] {
            let mut authority =
                PathAuthority::open(root.path().join("reverse-authority.json"), vec![]).unwrap();
            let grant = authority
                .grant_persistent_file_for_test(selected, "picked alias", vec![operation])
                .id;
            let ordinary = authority.resolve(&grant, operation, &[]).unwrap();
            assert!(
                matches!(BoundDatabase::acquire(&target), Err(Error::Conflict(_))),
                "reverse {operation:?}"
            );
            drop(ordinary);
            drop(BoundDatabase::acquire(&target).unwrap());
        }
    }
}

#[cfg(unix)]
#[test]
fn cross_capability_sidecar_consumers_preserve_repository_locks() {
    use crate::db::search_index::{integrity_stamp_leaf, preferred_sidecar_leaf, IndexSource};
    use crate::infra::path_authority::{PathAuthority, PathClass, PathOperation};
    for hard_link in [false, true] {
        for family in [
            "preferred",
            "integrity",
            "metadata",
            "workspace-file",
            "sqlite-wal",
            "sqlite-shm",
            "sqlite-journal",
        ] {
            let root = tempfile::tempdir().unwrap();
            let owner = root.path().join("owner.db3");
            let owner_target = test_target(&owner);
            let leaf = match family {
                "preferred" => preferred_sidecar_leaf(owner_target.leaf()),
                "integrity" => integrity_stamp_leaf(owner_target.leaf()),
                "metadata" => crate::infra::path_authority::workspace_sidecar_leaf(OsStr::new(
                    "workspace.pgn",
                ))
                .unwrap(),
                "workspace-file" => "workspace.pgn".into(),
                suffix => format!("owner.db3-{}", suffix.trim_start_matches("sqlite-")).into(),
            };
            let sidecar = root.path().join(&leaf);
            let locked = if hard_link {
                root.path().join("locked.db3")
            } else {
                sidecar.clone()
            };
            let (repository, locked_target, probe, connection) = ownership_repository(&locked);
            if hard_link {
                fs::hard_link(&locked, &sidecar).unwrap();
            }
            let source = IndexSource::from_database_identity(
                &repository.database_identity(&locked_target).unwrap(),
            )
            .unwrap();
            let result = match family {
                "preferred" => crate::db::search::ownership_preferred_probe(&owner_target, &source),
                "integrity" => crate::db::content_validation::ownership_stamp_probe(&owner_target),
                "workspace-file" => crate::file_workspace::count_installed_workspace_pgn(
                    owner_target.parent(),
                    &leaf,
                    locked_target.identity(),
                    &crate::pgn::PgnRepository::default(),
                    &CancellationToken::new(),
                )
                .map(|_| ()),
                "metadata" => {
                    fs::write(
                        root.path().join("workspace.pgn"),
                        b"[Event \"workspace\"]\n\n*\n",
                    )
                    .unwrap();
                    let mut authority =
                        PathAuthority::open(root.path().join("authority.json"), vec![]).unwrap();
                    let grant = authority
                        .grant_dialog(
                            root.path(),
                            "workspace",
                            PathClass::SingleDialogGrant,
                            PathOperation::ReadPgn,
                            Duration::from_secs(30),
                            1,
                        )
                        .unwrap();
                    let directory = authority
                        .capability_directory(&grant, PathOperation::ReadPgn)
                        .unwrap();
                    let entry = directory
                        .entries(&CancellationToken::new(), &mut |name| {
                            name == OsStr::new("workspace.pgn")
                        })
                        .unwrap()
                        .pop()
                        .unwrap();
                    crate::file_workspace::metadata_from(&directory, &entry).map(|_| ())
                }
                suffix => {
                    let owner_binding = BoundDatabase::acquire(&owner_target).unwrap();
                    let suffix = format!("-{}", suffix.trim_start_matches("sqlite-"));
                    let result = crate::db::bound_sqlite::open_bound_sidecar_for_test(
                        &owner_binding,
                        &suffix,
                        libc::O_RDONLY,
                    );
                    assert_eq!(result, Err(libc::ESTALE));
                    Err(Error::Conflict("sidecar ownership refused".into()))
                }
            };
            assert!(
                matches!(result, Err(Error::Conflict(_))),
                "{family}, hard link={hard_link}: {result:?}"
            );
            assert_sqlite_shared_read_lock_is_held(&probe);
            drop(connection);
            drop(repository);
            drop(probe);
            let ordinary = crate::infra::fs::open_regular_at(
                owner_target.parent(),
                &leaf,
                crate::infra::fs::RegularFileAccess::ReadOnly,
            )
            .unwrap();
            assert!(matches!(
                BoundDatabase::acquire(&locked_target),
                Err(Error::Conflict(_))
            ));
            drop(ordinary);
            drop(BoundDatabase::acquire(&locked_target).unwrap());
        }
    }
}

#[cfg(unix)]
#[test]
fn cross_capability_pgn_import_export_entry_points_preserve_repository_locks() {
    use crate::infra::path_authority::{
        DatabaseHandle, FileWorkspaceHandle, PathAuthority, PathOperation as Op,
        SharedPathAuthority,
    };
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("locked.db3");
    let (repository, _target, probe, connection) = ownership_repository(&path);
    let alias = root.path().join("alias.pgn");
    fs::hard_link(&path, &alias).unwrap();
    let independent = root.path().join("independent.pgn");
    fs::write(&independent, b"[Event \"independent\"]\n\n1. e4 *\n").unwrap();
    let other_database = root.path().join("import.db3");
    drop(test_target(&other_database));
    let app = tauri::test::mock_app();
    tauri_specta::Builder::<tauri::test::MockRuntime>::new()
        .events(tauri_specta::collect_events![crate::db::ConvertProgress])
        .mount_events(&app);
    let cache = Arc::new(crate::SearchCache::default());
    let mut authority = PathAuthority::open(root.path().join("authority.json"), vec![]).unwrap();
    let protected = DatabaseHandle::new(
        authority
            .grant_persistent_file_for_test(&path, "locked database", vec![Op::DatabaseExport])
            .id,
    );
    let destination = DatabaseHandle::new(
        authority
            .grant_persistent_file_for_test(
                &other_database,
                "import database",
                vec![Op::DatabaseCreate],
            )
            .id,
    );
    let mut cases = Vec::new();
    for selected in [&path, &alias, &independent] {
        let input = FileWorkspaceHandle::new(
            authority
                .grant_persistent_file_for_test(selected, "source.pgn", vec![Op::ReadPgn])
                .id,
        );
        let output = FileWorkspaceHandle::new(
            authority
                .grant_persistent_file_for_test(selected, "output.pgn", vec![Op::WritePgn])
                .id,
        );
        cases.push((selected == &independent, input, output));
    }
    let shared = SharedPathAuthority::installed(authority);
    for (independent, input, output) in cases {
        let imported = crate::db::convert_pgn_blocking(
            &shared,
            &repository,
            &cache,
            vec![input],
            destination.clone(),
            None,
            app.handle().clone(),
            "import".into(),
            None,
            "ownership-import".into(),
            &CancellationToken::new(),
        );
        assert_sqlite_shared_read_lock_is_held(&probe);
        let exported = crate::db::export_to_pgn_blocking(
            &shared,
            &repository,
            protected.clone(),
            output,
            None,
            &CancellationToken::new(),
        );
        assert_sqlite_shared_read_lock_is_held(&probe);
        if independent {
            assert!(imported.is_ok(), "independent import: {imported:?}");
            assert!(exported.is_ok(), "independent export: {exported:?}");
        } else {
            assert!(
                matches!(imported, Err(Error::Conflict(_))),
                "import alias: {imported:?}"
            );
            assert!(
                matches!(exported, Err(Error::Conflict(_))),
                "export alias: {exported:?}"
            );
        }
    }
    drop(connection);
    drop(repository);
    drop(probe);
}

#[cfg(unix)]
#[test]
fn cross_capability_independent_index_sidecars_and_exclusive_creation_succeed() {
    use crate::db::search_index::{preferred_sidecar_leaf, write_entries_to_at, IndexSource};
    use crate::infra::fs::{create_regular_at, open_regular_at, RegularFileAccess};
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("locked.db3");
    let (repository, target, probe, connection) = ownership_repository(&path);
    let source =
        IndexSource::from_database_identity(&repository.database_identity(&target).unwrap())
            .unwrap();
    let token = CancellationToken::new();
    crate::infra::fs::require_durable(
        write_entries_to_at(
            target.parent(),
            &preferred_sidecar_leaf(target.leaf()),
            crate::infra::fs::NewEntryAccess::Private,
            source.clone(),
            std::iter::empty(),
            &token,
        )
        .unwrap(),
        crate::error::DurabilityStage::SearchIndexReplacement,
    )
    .unwrap();
    crate::db::search::ownership_preferred_probe(&target, &source).unwrap();
    assert_sqlite_shared_read_lock_is_held(&probe);
    let leaf = OsStr::new("created.pgn");
    let (mut created, _) = create_regular_at(
        target.parent(),
        leaf,
        crate::infra::fs::NewEntryAccess::Private,
    )
    .unwrap();
    std::io::Write::write_all(&mut created, b"newly reachable").unwrap();
    created.sync_all().unwrap();
    let created_target = test_target(&root.path().join(leaf));
    assert!(matches!(
        BoundDatabase::acquire(&created_target),
        Err(Error::Conflict(_))
    ));
    drop(created);
    drop(BoundDatabase::acquire(&created_target).unwrap());
    drop(open_regular_at(target.parent(), leaf, RegularFileAccess::ReadOnly).unwrap());
    assert_sqlite_shared_read_lock_is_held(&probe);
    drop(connection);
    drop(repository);
    drop(probe);
}

#[cfg(unix)]
#[test]
fn cross_capability_clone_transfer_cancellation_malformed_and_last_release() {
    use crate::infra::fs::{open_regular_at, RegularFileAccess};
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("source.db3");
    seed_database(&path, 1, "DELETE");
    let target = test_target(&path);
    let original =
        open_regular_at(target.parent(), target.leaf(), RegularFileAccess::ReadOnly).unwrap();
    let duplicate = original.try_clone().unwrap();
    drop(original);
    assert!(matches!(
        BoundDatabase::acquire(&target),
        Err(Error::Conflict(_))
    ));
    let transferred = std::thread::spawn(move || duplicate).join().unwrap();
    assert!(matches!(
        BoundDatabase::acquire(&target),
        Err(Error::Conflict(_))
    ));
    drop(transferred);
    drop(BoundDatabase::acquire(&target).unwrap());
    for cancelled in [false, true] {
        let file =
            open_regular_at(target.parent(), target.leaf(), RegularFileAccess::ReadOnly).unwrap();
        let token = CancellationToken::new();
        if cancelled {
            token.cancel();
        }
        assert!(
            crate::db::search_index::MmapSearchIndex::open_file_cancellable(file, &token).is_err()
        );
        drop(BoundDatabase::acquire(&target).unwrap());
    }
    let pgn_path = root.path().join("malformed.pgn");
    fs::write(&pgn_path, b"[Event \"broken\"]\n\n1. e4 { never closes").unwrap();
    let pgn_target = test_target(&pgn_path);
    for cancelled in [false, true] {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let mut authority =
            PathAuthority::open(root.path().join("pgn-authority.json"), vec![]).unwrap();
        let grant = authority
            .grant_persistent_file_for_test(&pgn_path, "PGN", vec![PathOperation::ReadPgn])
            .id;
        let resolved = authority
            .resolve(&grant, PathOperation::ReadPgn, &[])
            .unwrap();
        let snapshot = resolved.pgn_snapshot().unwrap();
        let token = CancellationToken::new();
        if cancelled {
            token.cancel();
        }
        let result = crate::pgn::count_pgn_games_core_blocking(
            snapshot,
            &token,
            &crate::pgn::PgnRepository::default(),
        );
        assert!(result.is_err(), "malformed/canceled PGN must fail");
        drop(resolved);
        drop(BoundDatabase::acquire(&pgn_target).unwrap());
    }
}

#[cfg(unix)]
#[test]
fn cross_capability_open_boundary_substitution_and_errno_preserve_locks() {
    crate::db::test_support::run_isolated("db::repository::bound_sqlite_witnesses::cross_capability_open_boundary_substitution_and_errno_preserve_locks", || {
            use crate::infra::{fs::{open_regular_at, RegularFileAccess}, inode_ownership::OPEN_TEST_CONTROLS};
            let root = tempfile::tempdir().unwrap();
            let locked = root.path().join("locked.db3");
            let (repository, target, probe, connection) = ownership_repository(&locked);
            let selected = root.path().join("selected.pgn");
            fs::write(&selected, b"independent PGN bytes").unwrap();
            let held_name = root.path().join("selected-backup.pgn");
            let swapped_name = selected.clone();
            let locked_name = locked.clone();
            let backup = held_name.clone();
            OPEN_TEST_CONTROLS.with(|controls| controls.borrow_mut().after_identify = Some(Box::new(move || {
                fs::rename(&swapped_name, backup).unwrap();
                fs::hard_link(locked_name, swapped_name).unwrap();
            })));
            let opened = open_regular_at(target.parent(), selected.file_name().unwrap(), RegularFileAccess::ReadOnly);
            #[cfg(target_os = "linux")]
            {
                let mut file = opened.unwrap();
                let mut bytes = Vec::new();
                std::io::Read::read_to_end(&mut file, &mut bytes).unwrap();
                assert_eq!(bytes, b"independent PGN bytes", "reopen must follow the O_PATH descriptor");
                drop(file);
            }
            #[cfg(not(target_os = "linux"))]
            assert!(matches!(opened, Err(Error::Conflict(_))), "foreign descriptor must be quarantined");
            assert_sqlite_shared_read_lock_is_held(&probe);
            fs::remove_file(&selected).unwrap();
            fs::rename(&held_name, &selected).unwrap();
            OPEN_TEST_CONTROLS.with(|controls| controls.borrow_mut().inspect_error = Some(libc::EIO));
            let error = open_regular_at(target.parent(), selected.file_name().unwrap(), RegularFileAccess::ReadOnly).unwrap_err();
            assert!(matches!(error, Error::Io(error) if error.raw_os_error() == Some(libc::EIO)));
            assert_sqlite_shared_read_lock_is_held(&probe);
            #[cfg(not(target_os = "linux"))]
            {
                use crate::infra::inode_ownership::{lock, QUARANTINE_ADMISSION_LIMIT};
                let initial = lock().unwrap().unclassified_descriptors.len();
                for count in initial..QUARANTINE_ADMISSION_LIMIT {
                    let swapped = selected.clone();
                    let backup = held_name.clone();
                    let foreign = locked.clone();
                    OPEN_TEST_CONTROLS.with(|controls| {
                        let mut controls = controls.borrow_mut();
                        controls.inspect_error = Some(libc::EIO);
                        controls.after_identify = Some(Box::new(move || {
                            fs::rename(&swapped, backup).unwrap();
                            fs::hard_link(foreign, swapped).unwrap();
                        }));
                    });
                    let error = open_regular_at(target.parent(), selected.file_name().unwrap(), RegularFileAccess::ReadOnly).unwrap_err();
                    assert!(matches!(error, Error::Io(error) if error.raw_os_error() == Some(libc::EIO)));
                    assert_eq!(lock().unwrap().unclassified_descriptors.len(), count + 1);
                    assert_sqlite_shared_read_lock_is_held(&probe);
                    fs::remove_file(&selected).unwrap();
                    fs::rename(&held_name, &selected).unwrap();
                }
                let error = open_regular_at(target.parent(), selected.file_name().unwrap(), RegularFileAccess::ReadOnly).unwrap_err();
                assert!(matches!(error, Error::Io(error) if error.raw_os_error() == Some(libc::EMFILE)));
                assert_eq!(lock().unwrap().unclassified_descriptors.len(), QUARANTINE_ADMISSION_LIMIT);
                assert_sqlite_shared_read_lock_is_held(&probe);
            }
            #[cfg(target_os = "linux")]
            {
                OPEN_TEST_CONTROLS.with(|controls| controls.borrow_mut().reopen_error = Some(libc::ENOENT));
                let error = open_regular_at(target.parent(), selected.file_name().unwrap(), RegularFileAccess::ReadOnly).unwrap_err();
                assert!(matches!(error, Error::Io(error) if error.raw_os_error() == Some(libc::ENOENT)));
                let independent_target = test_target(&selected);
                drop(BoundDatabase::acquire(&independent_target).unwrap());
                assert_sqlite_shared_read_lock_is_held(&probe);
            }
            drop(connection);
            drop(repository);
            drop(probe);
            #[cfg(not(target_os = "linux"))]
            {
                let registry = crate::infra::inode_ownership::lock().unwrap();
                assert!(registry.quarantined_descriptors.is_empty());
                assert!(registry.unclassified_descriptors.is_empty());
            }
        });
}

#[cfg(unix)]
#[test]
fn cross_capability_final_close_and_sqlite_admission_share_arbitration() {
    use crate::infra::{
        fs::{open_regular_at, RegularFileAccess},
        inode_ownership,
    };
    use std::os::fd::AsRawFd;
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("concurrent.db3");
    seed_database(&path, 1, "DELETE");
    let target = test_target(&path);
    let ordinary =
        open_regular_at(target.parent(), target.leaf(), RegularFileAccess::ReadOnly).unwrap();
    let fd = ordinary.as_raw_fd();
    #[cfg(target_os = "linux")]
    let identity = target.identity();
    let entered = Arc::new(std::sync::Barrier::new(2));
    let resume = Arc::new(std::sync::Barrier::new(2));
    let (release_reader, reader_release) = std::sync::mpsc::channel();
    let (started, start) = std::sync::mpsc::channel();
    let (locked, lock) = std::sync::mpsc::channel();
    let repository = DatabaseRepository::default();
    std::thread::scope(|scope| {
        let entered_in_close = Arc::clone(&entered);
        let resume_in_close = Arc::clone(&resume);
        let closer = scope.spawn(move || {
            inode_ownership::FINAL_CLOSE_BARRIERS
                .with(|slot| *slot.borrow_mut() = Some((entered_in_close, resume_in_close)));
            drop(ordinary);
            #[cfg(target_os = "linux")]
            assert_final_release_closed_descriptors(
                identity,
                "capability descriptor must close before final release",
            );
        });
        entered.wait();
        let descriptor_live = unsafe { libc::fcntl(fd, libc::F_GETFD) } >= 0;
        let close_arbitration = matches!(
            inode_ownership::REGISTRY.get().unwrap().try_lock(),
            Err(std::sync::TryLockError::WouldBlock)
        );
        let target = &target;
        let repository = &repository;
        scope.spawn(move || {
            started.send(()).unwrap();
            let mut connection = repository.initialization_connection(target, None).unwrap();
            connection
                .batch_execute("BEGIN; SELECT Value FROM Info WHERE Name='DataRevision';")
                .unwrap();
            locked.send(()).unwrap();
            let _ = reader_release.recv_timeout(Duration::from_secs(10));
            drop(connection);
        });
        let started = start.recv_timeout(Duration::from_secs(10));
        let admission_excluded = lock.try_recv().is_err();
        resume.wait();
        started.unwrap();
        assert!(
            descriptor_live,
            "ordinary descriptor is still live at the close barrier"
        );
        assert!(
            close_arbitration,
            "final close must hold SQLite admission arbitration"
        );
        assert!(
            admission_excluded,
            "SQLite cannot pass the paused final close"
        );
        lock.recv_timeout(Duration::from_secs(10)).unwrap();
        let probe = fs::File::open(&path).unwrap();
        assert_sqlite_shared_read_lock_is_held(&probe);
        release_reader.send(()).unwrap();
        closer.join().unwrap();
    });
    drop(repository);
}

#[cfg(unix)]
#[test]
fn cross_capability_poison_preserves_live_lock_and_closes_owned_files_safely() {
    crate::db::test_support::run_isolated("db::repository::bound_sqlite_witnesses::cross_capability_poison_preserves_live_lock_and_closes_owned_files_safely", || {
            use crate::infra::{fs::{open_regular_at, RegularFileAccess}, inode_ownership};
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("locked.db3");
            let independent = root.path().join("independent.pgn");
            fs::write(&independent, b"ordinary").unwrap();
            let (repository, target, probe, connection) = ownership_repository(&path);
            let ordinary = open_regular_at(target.parent(), independent.file_name().unwrap(), RegularFileAccess::ReadOnly).unwrap();
            let _ = std::panic::catch_unwind(|| {
                let _guard = inode_ownership::lock().unwrap();
                panic!("ownership poison witness");
            });
            assert!(matches!(BoundDatabase::acquire(&target), Err(Error::Conflict(_))));
            assert!(matches!(open_regular_at(target.parent(), target.leaf(), RegularFileAccess::ReadOnly), Err(Error::Conflict(_))));
            drop(ordinary);
            assert_sqlite_shared_read_lock_is_held(&probe);
            drop(connection);
            drop(repository);
            drop(probe);
        });
}

#[cfg(unix)]
#[test]
fn database_listing_keeps_pooled_sqlite_shared_read_lock_without_leaf_descriptors() {
    use crate::infra::path_authority::{database_test_support, PathAuthority, PathOperation};
    use tokio_util::sync::CancellationToken;

    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("held.db3");
    let mut authority = PathAuthority::open(root.path().join("registry.json"), vec![]).unwrap();
    let database_root = authority
        .get_or_create_database_root(&parent, "Databases", None)
        .unwrap();
    let (repository, target, probe, connection) = ownership_repository(&path);
    repository.mark_schema_validated(&target).unwrap();
    let probe = Arc::new(probe);
    #[cfg(target_os = "linux")]
    let before = open_descriptor_count(target.identity());
    let observed = Arc::new(AtomicBool::new(false));
    let hook_observed = observed.clone();
    let hook_probe = probe.clone();
    #[cfg(target_os = "linux")]
    let identity = target.identity();
    database_test_support::set_database_child_post_resolve_hook(move || {
        assert_sqlite_shared_read_lock_is_held(&hook_probe);
        #[cfg(target_os = "linux")]
        assert_eq!(open_descriptor_count(identity), before);
        hook_observed.store(true, Ordering::SeqCst);
    });

    let children = authority
        .list_database_children_cancellable(&database_root, &CancellationToken::new())
        .expect("listing a pooled database must not open its leaf");
    assert!(observed.load(Ordering::SeqCst));
    assert_eq!(children.entries.len(), 1);
    assert_eq!(children.entries[0].filename, "held.db3");
    assert_sqlite_shared_read_lock_is_held(&probe);
    #[cfg(target_os = "linux")]
    assert_eq!(open_descriptor_count(target.identity()), before);

    let listed_target = authority
        .database_file_target(&children.entries[0].handle, PathOperation::DatabaseRead)
        .unwrap();
    assert_eq!(listed_target.identity(), target.identity());
    let usable = repository.connection(&listed_target, None).unwrap();
    assert_sqlite_shared_read_lock_is_held(&probe);
    drop(usable);
    drop(connection);
}

#[cfg(unix)]
#[test]
fn database_probe_current_keeps_pooled_sqlite_shared_read_lock_held() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("probe-lock.db3");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let mut setup = repository.initialization_connection(&target, None).unwrap();
    migrations::prepare_database(&mut setup, "title", "description").unwrap();
    drop(setup);
    repository.mark_schema_validated(&target).unwrap();

    let probe = fs::File::open(&path).expect("open persistent probe descriptor");
    let key = entry_key(&target).unwrap();
    let bound = repository
        .state
        .lock()
        .unwrap()
        .entries
        .get(&key)
        .expect("repository database entry")
        .bound
        .clone();
    let refusal_count = bound.refusal_count();

    let mut held_connection = repository.connection(&target, None).unwrap();
    held_connection
        .batch_execute("BEGIN; SELECT Value FROM Info WHERE Name='DataRevision';")
        .unwrap();
    assert_sqlite_shared_read_lock_is_held(&probe);

    let second_connection = repository.connection(&target, None).unwrap();
    assert_sqlite_shared_read_lock_is_held(&probe);
    drop(second_connection);

    repository.database_identity(&target).unwrap();
    assert_sqlite_shared_read_lock_is_held(&probe);

    let classified = repository.classify_bound_open_error(
        &target,
        &bound,
        refusal_count,
        Error::InvalidInput("simulated SQLite open failure".into()),
    );
    assert!(matches!(
        classified,
        Error::InvalidInput(message) if message == "simulated SQLite open failure"
    ));
    assert_sqlite_shared_read_lock_is_held(&probe);
}

#[cfg(unix)]
fn open_bound_connection(
    bound: &BoundDatabase,
) -> rusqlite::Result<crate::db::bound_sqlite::BoundConnection<Connection>> {
    let lifetime = bound.connection_lifetime().map_err(|error| {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
            Some(error.diagnostic()),
        )
    })?;
    let connection = Connection::open_with_flags(
        bound
            .uri(SqliteMode::ReadOnly)
            .expect("bound read-only URI"),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    )?;
    Ok(lifetime.wrap(connection))
}

#[cfg(all(unix, not(target_os = "linux")))]
fn assert_full_quarantine_refuses_leaf_opens_without_closing_retained_descriptors(
    retained_path: &Path,
    retained_identity: (u64, u64),
    bound_open: &BoundDatabase,
    mut retain_descriptor: impl FnMut(libc::c_int),
    inspect_descriptors: impl Fn() -> Vec<libc::c_int>,
) -> (fs::File, Connection, Arc<AtomicBool>) {
    use crate::db::bound_sqlite::open_bound_leaf_for_test;
    use std::os::fd::IntoRawFd;

    let admission_limit = crate::db::bound_sqlite::quarantine_admission_limit();
    for _ in 0..admission_limit {
        let fd = fs::File::open(retained_path)
            .expect("open descriptor to retain")
            .into_raw_fd();
        retain_descriptor(fd);
    }
    let (probe, reader) = lock_plain_database(retained_path);

    let hook_ran = Arc::new(AtomicBool::new(false));
    let hook_ran_callback = Arc::clone(&hook_ran);
    bound_open
        .set_before_openat_hook(move || {
            hook_ran_callback.store(true, Ordering::SeqCst);
        })
        .unwrap();
    let refusal_count = bound_open.refusal_count();
    assert_eq!(open_bound_leaf_for_test(bound_open), Err(libc::EMFILE));
    assert_eq!(bound_open.refusal_count(), refusal_count);
    assert!(!hook_ran.load(Ordering::SeqCst));
    assert!(bound_open.has_pending_before_openat_hook());
    let retained = inspect_descriptors();
    assert_eq!(retained.len(), admission_limit);
    assert_descriptors_have_identity(&retained, retained_identity);
    assert_sqlite_shared_read_lock_is_held(&probe);

    let overflow_fd = fs::File::open(retained_path)
        .expect("open descriptor beyond admission limit")
        .into_raw_fd();
    retain_descriptor(overflow_fd);
    let over_limit = inspect_descriptors();
    assert_eq!(over_limit.len(), admission_limit + 1);
    assert_descriptors_have_identity(&over_limit, retained_identity);
    assert_sqlite_shared_read_lock_is_held(&probe);

    (probe, reader, hook_ran)
}

#[test]
fn pool_parent_swap_keeps_wal_and_shm_in_held_parent_and_unlinks_them_there() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("pool.db3");
    seed_database(&path, 3, "WAL");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let repository = DatabaseRepository::default();
    let swap = Arc::new(Mutex::new(None));
    let observed = Arc::new(Mutex::new(None));
    let swap_path = path.clone();
    let swap_before = Arc::clone(&swap);
    let swap_after = Arc::clone(&swap);
    let observed_after = Arc::clone(&observed);
    let leaf = "pool.db3".to_owned();
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.before_pool_get = Some(Box::new(move || {
            *swap_before.lock().unwrap() = Some(ParentSwapGuard::replace(&swap_path));
        }));
        hooks.post_get = Some(Box::new(move || {
            if let Some(swap) = swap_after.lock().unwrap().as_ref() {
                *observed_after.lock().unwrap() = Some(swap.listing(&leaf));
            }
        }));
    });

    assert!(matches!(
        repository.initialization_connection(&target, None),
        Err(Error::Conflict(_))
    ));
    let during = observed
        .lock()
        .unwrap()
        .clone()
        .expect("post-get observation");
    assert!(during.held.contains("pool.db3-wal"), "{during:?}");
    assert!(during.held.contains("pool.db3-shm"), "{during:?}");
    assert!(during.replacement.is_empty(), "{during:?}");
    assert!(bound
        .opened_names()
        .iter()
        .any(|name| name == OsStr::new("pool.db3-wal")));

    let mut swap = swap.lock().unwrap().take().expect("parent swap");
    assert!(!sidecar_listing(&swap.held_parent, "pool.db3")
        .iter()
        .any(|name| name.ends_with("-wal") || name.ends_with("-shm")));
    assert!(sidecar_listing(path.parent().unwrap(), "pool.db3").is_empty());
    drop(bound);
    swap.restore();
}

// Unix only: these fixtures hold a writer or journal handle without `FILE_SHARE_DELETE`
// inside the authorized parent, and Windows refuses to rename a directory with such a
// child open (`ERROR_ACCESS_DENIED`, CI run 36590198609), so the swap cannot happen there.
#[cfg(unix)]
#[test]
fn revision_parent_swap_reads_the_existing_wal_from_the_held_parent() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("revision.db3");
    seed_database(&path, 1, "WAL");
    let writer = Connection::open(&path).unwrap();
    writer
        .execute_batch("PRAGMA wal_autocheckpoint = 0;")
        .unwrap();
    writer
        .execute(
            "UPDATE Info SET Value = '23' WHERE Name = 'DataRevision'",
            [],
        )
        .unwrap();
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let repository = DatabaseRepository::default();
    let swap = Arc::new(Mutex::new(None));
    let observed = Arc::new(Mutex::new(None));
    let swap_path = path.clone();
    let swap_after_probe = Arc::clone(&swap);
    let swap_after_read = Arc::clone(&swap);
    let observed_after_read = Arc::clone(&observed);
    let leaf = "revision.db3".to_owned();
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.after_probe_current = Some(Box::new(move |count| {
            if count == 1 {
                *swap_after_probe.lock().unwrap() = Some(ParentSwapGuard::replace(&swap_path));
            }
        }));
        hooks.after_read_revision = Some(Box::new(move || {
            if let Some(swap) = swap_after_read.lock().unwrap().as_ref() {
                *observed_after_read.lock().unwrap() = Some(swap.listing(&leaf));
            }
        }));
    });

    repository.probe_current(&target).unwrap();
    assert_eq!(
        repository
            .read_revision(&target, &CancellationToken::new())
            .unwrap(),
        23
    );
    assert!(matches!(
        repository.database_identity(&target),
        Err(Error::Conflict(_))
    ));
    let during = observed
        .lock()
        .unwrap()
        .clone()
        .expect("revision observation");
    assert!(during.held.contains("revision.db3-wal"), "{during:?}");
    assert!(during.held.contains("revision.db3-shm"), "{during:?}");
    assert!(during.replacement.is_empty(), "{during:?}");
    assert!(bound
        .opened_names()
        .iter()
        .any(|name| name == OsStr::new("revision.db3-wal")));

    let mut swap = swap.lock().unwrap().take().expect("parent swap");
    assert!(sidecar_listing(path.parent().unwrap(), "revision.db3").is_empty());
    drop(writer);
    drop(bound);
    swap.restore();
}

#[test]
fn zero_length_rollback_journal_is_absent_for_revision_read() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("empty-journal.db3");
    seed_database(&path, 17, "DELETE");
    let journal = PathBuf::from(format!("{}-journal", path.to_string_lossy()));
    fs::File::create(&journal).expect("create empty rollback journal");

    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let repository = DatabaseRepository::default();
    assert_eq!(
        repository
            .read_revision(&target, &CancellationToken::new())
            .unwrap(),
        17
    );
    assert!(!bound
        .opened_names()
        .iter()
        .any(|name| name == OsStr::new("empty-journal.db3-journal")));
}

// Unix only: these fixtures hold a writer or journal handle without `FILE_SHARE_DELETE`
// inside the authorized parent, and Windows refuses to rename a directory with such a
// child open (`ERROR_ACCESS_DENIED`, CI run 36590198609), so the swap cannot happen there.
#[cfg(unix)]
#[test]
fn rollback_mode_pool_conversion_opens_journal_only_in_the_held_parent() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("rollback.db3");
    seed_database(&path, 4, "DELETE");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let repository = DatabaseRepository::default();
    let swap = Arc::new(Mutex::new(None));
    let observed = Arc::new(Mutex::new(None));
    let swap_path = path.clone();
    let swap_before = Arc::clone(&swap);
    let swap_after = Arc::clone(&swap);
    let observed_after = Arc::clone(&observed);
    let leaf = "rollback.db3".to_owned();
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.before_pool_get = Some(Box::new(move || {
            *swap_before.lock().unwrap() = Some(ParentSwapGuard::replace(&swap_path));
        }));
        hooks.post_get = Some(Box::new(move || {
            if let Some(swap) = swap_after.lock().unwrap().as_ref() {
                *observed_after.lock().unwrap() = Some(swap.listing(&leaf));
            }
        }));
    });

    assert!(matches!(
        repository.initialization_connection(&target, None),
        Err(Error::Conflict(_))
    ));
    let during = observed
        .lock()
        .unwrap()
        .clone()
        .expect("post-get observation");
    assert!(!during.held.contains("rollback.db3-journal"), "{during:?}");
    assert!(during.replacement.is_empty(), "{during:?}");
    assert!(bound
        .opened_names()
        .iter()
        .any(|name| name == OsStr::new("rollback.db3-journal")));
    assert_eq!(journal_mode(&path), "wal");

    let mut swap = swap.lock().unwrap().take().expect("parent swap");
    assert!(sidecar_listing(&swap.held_parent, "rollback.db3").is_empty());
    assert!(sidecar_listing(path.parent().unwrap(), "rollback.db3").is_empty());
    drop(bound);
    swap.restore();
}

#[cfg(unix)]
struct HotJournalFixture {
    root: tempfile::TempDir,
    path: PathBuf,
    _writer: Connection,
}

#[cfg(unix)]
fn hot_journal_fixture(name: &str) -> HotJournalFixture {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join(format!("{name}.db3"));
    let source = root.path().join(format!("{name}-source.db3"));
    let writer = Connection::open(&source).unwrap();
    writer
        .execute_batch(
            "PRAGMA journal_mode = DELETE;\
                 PRAGMA synchronous = FULL;\
                 PRAGMA cache_size = 1;\
                 PRAGMA cache_spill = ON;\
                 CREATE TABLE Payload (Id INTEGER PRIMARY KEY, Data BLOB);\
                 INSERT INTO Payload (Data) VALUES (zeroblob(8192));",
        )
        .unwrap();
    for _ in 0..80 {
        writer
            .execute("INSERT INTO Payload (Data) VALUES (zeroblob(8192))", [])
            .unwrap();
    }
    writer
        .execute_batch(
            "CREATE TABLE Info (Name TEXT PRIMARY KEY, Value TEXT);\
                 INSERT INTO Info (Name, Value) VALUES ('DataRevision', '1');\
                 BEGIN IMMEDIATE;\
                 UPDATE Info SET Value = '2' WHERE Name = 'DataRevision';\
                 UPDATE Payload SET Data = randomblob(8192);",
        )
        .unwrap();
    let source_journal = PathBuf::from(format!("{}-journal", source.to_string_lossy()));
    assert!(fs::metadata(&source_journal).unwrap().len() > 512);
    fs::copy(&source, &path).unwrap();
    let destination_journal = PathBuf::from(format!("{}-journal", path.to_string_lossy()));
    fs::copy(source_journal, destination_journal).unwrap();
    HotJournalFixture {
        root,
        path,
        _writer: writer,
    }
}

// Unix only: these fixtures hold a writer or journal handle without `FILE_SHARE_DELETE`
// inside the authorized parent, and Windows refuses to rename a directory with such a
// child open (`ERROR_ACCESS_DENIED`, CI run 36590198609), so the swap cannot happen there.
#[cfg(unix)]
#[test]
fn revision_read_does_not_skip_a_held_hot_journal_after_parent_swap() {
    let fixture = hot_journal_fixture("revision-hot");
    let target = test_target(&fixture.path);
    let repository = DatabaseRepository::default();
    let swap = Arc::new(Mutex::new(None));
    let hot_path = fixture.path.clone();
    let swap_after_probe = Arc::clone(&swap);
    let _hooks = configure_test_hooks(&fixture.path, move |hooks| {
        hooks.after_probe_current = Some(Box::new(move |count| {
            if count == 1 {
                *swap_after_probe.lock().unwrap() = Some(ParentSwapGuard::replace(&hot_path));
            }
        }));
    });
    repository.probe_current(&target).unwrap();
    let result = repository.read_revision(&target, &CancellationToken::new());
    assert!(
        !matches!(result, Ok(2)),
        "hot journal returned spilled revision: {result:?}"
    );
    let mut swap = swap.lock().unwrap().take().expect("parent swap");
    let held = sidecar_listing(&swap.held_parent, "revision-hot.db3");
    let replacement = sidecar_listing(fixture.path.parent().unwrap(), "revision-hot.db3");
    assert!(held.contains("revision-hot.db3-journal"), "{held:?}");
    assert!(replacement.is_empty(), "{replacement:?}");
    drop(target);
    swap.restore();
    let _ = fixture.root.path();
}

// Unix only: these fixtures hold a writer or journal handle without `FILE_SHARE_DELETE`
// inside the authorized parent, and Windows refuses to rename a directory with such a
// child open (`ERROR_ACCESS_DENIED`, CI run 36590198609), so the swap cannot happen there.
#[cfg(unix)]
#[test]
fn read_write_pool_rolls_back_held_hot_journal_and_removes_it_from_held_parent() {
    let fixture = hot_journal_fixture("pool-hot");
    let target = test_target(&fixture.path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let repository = DatabaseRepository::default();
    let swap = Arc::new(Mutex::new(None));
    let observed = Arc::new(Mutex::new(None));
    let hot_path = fixture.path.clone();
    let swap_before = Arc::clone(&swap);
    let swap_after = Arc::clone(&swap);
    let observed_after = Arc::clone(&observed);
    let leaf = "pool-hot.db3".to_owned();
    let _hooks = configure_test_hooks(&fixture.path, move |hooks| {
        hooks.before_pool_get = Some(Box::new(move || {
            *swap_before.lock().unwrap() = Some(ParentSwapGuard::replace(&hot_path));
        }));
        hooks.post_get = Some(Box::new(move || {
            if let Some(swap) = swap_after.lock().unwrap().as_ref() {
                *observed_after.lock().unwrap() = Some(swap.listing(&leaf));
            }
        }));
    });

    assert!(matches!(
        repository.initialization_connection(&target, None),
        Err(Error::Conflict(_))
    ));
    let during = observed
        .lock()
        .unwrap()
        .clone()
        .expect("post-get observation");
    assert!(!during.held.contains("pool-hot.db3-journal"), "{during:?}");
    assert!(during.replacement.is_empty(), "{during:?}");
    let mut swap = swap.lock().unwrap().take().expect("parent swap");
    assert!(sidecar_listing(&swap.held_parent, "pool-hot.db3").is_empty());
    assert!(sidecar_listing(fixture.path.parent().unwrap(), "pool-hot.db3").is_empty());
    drop(bound);
    swap.restore();
    assert_eq!(read_revision_from_plain_path(&fixture.path), 1);
    let _ = fixture.root.path();
}

#[test]
fn leaf_a_to_b_to_a_refusal_is_conflict_and_restores_the_authorized_leaf() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("leaf.db3");
    let b_path = parent.join("replacement.db3");
    seed_database(&path, 11, "WAL");
    seed_database(&b_path, 22, "WAL");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let leaf_swap = Arc::new(Mutex::new(LeafSwapGuard::new(&path, &b_path)));
    let after_probe = Arc::clone(&leaf_swap);
    let after_read = Arc::clone(&leaf_swap);
    let on_refusal = Arc::clone(&leaf_swap);
    let refusal_seen = Arc::new(AtomicBool::new(false));
    let refusal_seen_hook = Arc::clone(&refusal_seen);
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.after_probe_current = Some(Box::new(move |_| {
            after_probe.lock().unwrap().swap_to_replacement();
        }));
        hooks.after_read_revision = Some(Box::new(move || {
            #[cfg(unix)]
            after_read.lock().unwrap().restore();
            #[cfg(windows)]
            let _ = &after_read;
        }));
        hooks.bound_refusal = Some(Box::new(move || {
            refusal_seen_hook.store(true, Ordering::SeqCst);
            on_refusal.lock().unwrap().restore();
        }));
    });

    assert!(matches!(
        repository.database_identity(&target),
        Err(Error::Conflict(_))
    ));
    assert!(refusal_seen.load(Ordering::SeqCst));
    assert_eq!(read_revision_from_plain_path(&path), 11);
    leaf_swap.lock().unwrap().restore();
}

#[test]
fn pool_refusal_counter_maps_r2d2_failure_to_conflict_and_retires_entry() {
    const PROMPT_OPEN_COMPLETION_BOUND: Duration = Duration::from_secs(10);

    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("pool-refusal.db3");
    let b_path = parent.join("replacement.db3");
    seed_database(&path, 1, "WAL");
    seed_database(&b_path, 9, "DELETE");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    assert_eq!(repository.pool_connection_timeout, Duration::from_secs(30));
    let leaf_swap = Arc::new(Mutex::new(LeafSwapGuard::new(&path, &b_path)));
    let before_pool = Arc::clone(&leaf_swap);
    let after_failure = Arc::clone(&leaf_swap);
    let failed_hook_seen = Arc::new(AtomicBool::new(false));
    let failed_hook = Arc::clone(&failed_hook_seen);
    let refusal_hook_seen = Arc::new(AtomicBool::new(false));
    let refusal_hook = Arc::clone(&refusal_hook_seen);
    let _hooks = configure_test_hooks(&path, move |hooks| {
        hooks.before_pool_get = Some(Box::new(move || {
            before_pool.lock().unwrap().swap_to_replacement();
        }));
        hooks.pool_get_failed = Some(Box::new(move || {
            failed_hook.store(true, Ordering::SeqCst);
            after_failure.lock().unwrap().restore();
        }));
        hooks.bound_refusal = Some(Box::new(move || {
            refusal_hook.store(true, Ordering::SeqCst);
        }));
    });

    let started = Instant::now();
    let result = repository.initialization_connection(&target, None);
    let elapsed = started.elapsed();
    assert!(
            elapsed < PROMPT_OPEN_COMPLETION_BOUND,
            "IDENTITY_NATIVE_OPEN_NOT_PROMPT: acquisition took {elapsed:?}, exceeding {PROMPT_OPEN_COMPLETION_BOUND:?} under the production budget"
        );
    eprintln!(
        "identity native open returned in {elapsed:?} with {:?} pool budget",
        repository.pool_connection_timeout
    );
    assert!(matches!(
        result,
        Err(Error::Conflict(message)) if message == "database changed after capability resolution"
    ));
    assert!(failed_hook_seen.load(Ordering::SeqCst));
    assert!(refusal_hook_seen.load(Ordering::SeqCst));
    let key = entry_key(&target).unwrap();
    assert!(!repository.state.lock().unwrap().entries.contains_key(&key));
    assert_eq!(journal_mode(&b_path), "delete");
    leaf_swap.lock().unwrap().restore();
}

// Unix permissions give a real native open failure without changing the bound identity.
// The fixture requires the unprivileged test user, as do the permission witnesses below.
#[cfg(unix)]
#[test]
fn non_identity_native_open_is_prompt_and_pool_recovers() {
    use std::os::unix::fs::PermissionsExt;
    const PROMPT_OPEN_COMPLETION_BOUND: Duration = Duration::from_secs(10);

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("native-permission.db3");
    seed_database(&path, 17, "WAL");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let (key, entry, _) = repository.entry(&target, None).unwrap();
    assert_eq!(repository.pool_connection_timeout, Duration::from_secs(30));
    let deny_path = path.clone();
    let restore_path = path.clone();
    let observed_failure = Arc::new(Mutex::new(None));
    let capture_failure = Arc::clone(&observed_failure);
    let failed_entry = Arc::clone(&entry);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.before_pool_get = Some(Box::new(move || {
            fs::set_permissions(&deny_path, fs::Permissions::from_mode(0o000)).unwrap();
        }));
        hooks.pool_get_failed = Some(Box::new(move || {
            *capture_failure.lock().unwrap() = failed_entry.pool_wake.failure.lock().latest.clone();
            fs::set_permissions(&restore_path, fs::Permissions::from_mode(0o600)).unwrap();
        }));
    });
    let started = Instant::now();
    let result = repository.initialization_connection(&target, None);
    let elapsed = started.elapsed();
    // Restore even if the boundary is broken, before any assertion or worker cleanup.
    fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    eprintln!(
        "non-identity native acquisition outcome: {:?}",
        result.as_ref().map(|_| ())
    );
    assert!(
            elapsed < PROMPT_OPEN_COMPLETION_BOUND,
            "NON_IDENTITY_NATIVE_OPEN_NOT_PROMPT: acquisition took {elapsed:?} under the production budget"
        );
    assert!(
        matches!(&result, Err(error) if matches!(error.unlabelled(),
            Error::Diesel(source) if matches!(source.as_ref(), diesel::result::Error::DatabaseError(
                diesel::result::DatabaseErrorKind::Unknown, info
            ) if info.message() == "Unable to open the database file")
        )),
        "native open retains concrete pooled SQLite diagnostic"
    );
    let failure = observed_failure.lock().unwrap().take().unwrap();
    assert!(
        failure.native_open,
        "real failure must originate in native establishment"
    );
    assert_eq!(
        entry.bound.refusal_count(),
        0,
        "permission is not identity refusal"
    );
    assert_eq!(target.probe_current().unwrap().identity, target.identity());
    assert!(Arc::ptr_eq(
        &repository.state.lock().unwrap().entries[&key],
        &entry
    ));
    drop(_hooks);

    // The existing r2d2 retry recovers this very pool without another controller.
    let deadline = Instant::now() + PROMPT_OPEN_COMPLETION_BOUND;
    while entry.pool.read().as_ref().unwrap().state().idle_connections == 0 {
        let generation = *entry.pool_wake.generation.lock();
        assert!(
            Instant::now() < deadline,
            "native-open pool did not recover"
        );
        entry
            .pool_wake
            .wait_since(generation, RETIRE_CANCELLATION_POLL);
    }
    assert!(
        entry.pool_wake.failure.lock().latest.is_none(),
        "success clears stale native failure"
    );
    let mut recovered = repository.initialization_connection(&target, None).unwrap();
    assert_eq!(read_data_revision(&mut recovered).unwrap(), 17);
    eprintln!(
        "non-identity native open returned in {elapsed:?} with {:?} pool budget and recovered",
        repository.pool_connection_timeout
    );
}

#[test]
fn writer_customization_failure_retries_for_the_same_waiting_caller() {
    use std::sync::mpsc;
    const COMPLETION_BOUND: Duration = Duration::from_secs(10);
    const FAILURE_OBSERVATION_WAIT: Duration = Duration::from_millis(200);

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("writer-customization.db3");
    seed_database(&path, 23, "DELETE");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let (_, entry, _) = repository.entry(&target, None).unwrap();
    assert_eq!(repository.pool_connection_timeout, Duration::from_secs(30));
    let writer = Connection::open(&path).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE;").unwrap();
    let (done, result) = mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            done.send(
                repository
                    .initialization_connection(&target, None)
                    .map(|_| ()),
            )
            .unwrap();
        });
        let deadline = Instant::now() + COMPLETION_BOUND;
        let observed = loop {
            let generation = *entry.pool_wake.generation.lock();
            if let Some(failure) = entry.pool_wake.failure.lock().latest.clone() {
                break Some(failure);
            }
            if Instant::now() >= deadline {
                break None;
            }
            entry
                .pool_wake
                .wait_since(generation, RETIRE_CANCELLATION_POLL);
        };
        let early = result.recv_timeout(FAILURE_OBSERVATION_WAIT);
        // Release before asserting, including the deliberately terminal-customization control.
        writer.execute_batch("ROLLBACK;").unwrap();
        let failure = observed.expect("writer must cause a real pool setup failure");
        assert!(
            !failure.native_open,
            "writer error is customization, not establishment"
        );
        assert!(
            matches!(failure.error.unlabelled(), Error::Diesel(source) if matches!(
                source.as_ref(), diesel::result::Error::DatabaseError(
                    diesel::result::DatabaseErrorKind::Unknown, info
                ) if info.message() == "database is locked"
            )),
            "writer must exercise the actual WAL customization error: {:?}",
            failure.error
        );
        assert_eq!(entry.bound.refusal_count(), 0);
        assert!(matches!(early, Err(mpsc::RecvTimeoutError::Timeout)),
                "CUSTOMIZATION_RETRY_LOST: same caller returned while valid writer held the lock: {early:?}");
        let outcome = result.recv_timeout(COMPLETION_BOUND).unwrap();
        assert!(outcome.is_ok(), "CUSTOMIZATION_RETRY_LOST: same waiting caller failed after writer release: {outcome:?}");
    });
    assert_eq!(journal_mode(&path), "wal");
    assert!(entry.pool_wake.failure.lock().latest.is_none());
}

fn report_test_native_failure(events: &PoolEvents) {
    diesel::r2d2::HandleError::handle_error(
        events,
        BoundPoolError::Establish(diesel::ConnectionError::BadConnection(
            "native-open test diagnostic".into(),
        )),
    );
}

#[test]
fn pool_failure_diagnostics_are_deduplicated() {
    let capture = crate::error::LogCaptureScope::start();
    let events = PoolEvents {
        wake: Arc::new(PoolWake::default()),
        path: PathBuf::from("/diagnostic/one/database.db3"),
    };
    for _ in 0..3 {
        report_test_native_failure(&events);
    }
    let records = capture.records();
    assert_eq!(
        records.len(),
        1,
        "POOL_DIAGNOSTIC_DUPLICATED: one diagnostic per episode"
    );
    assert_eq!(records[0].level, log::Level::Error);
    assert!(records[0].message.contains("native-open test diagnostic"));
}

#[test]
fn pool_failure_diagnostics_distinguish_equal_leaf_names() {
    let root = tempfile::tempdir().unwrap();
    let capture = crate::error::LogCaptureScope::start();
    let paths = [
        root.path().join("one/database.db3"),
        root.path().join("two/database.db3"),
    ];
    for path in &paths {
        report_test_native_failure(&PoolEvents {
            wake: Arc::new(PoolWake::default()),
            path: path.clone(),
        });
    }
    let records = capture.records();
    assert_eq!(records.len(), 2);
    for (record, path) in records.iter().zip(&paths) {
        assert!(
            record.message.contains(&format!("{path:?}")),
            "POOL_DIAGNOSTIC_CONTEXT_LOST: equal leaf names need bound directory context: {}",
            record.message
        );
    }
}

#[test]
fn built_pool_validation_diagnostics_distinguish_equal_leaf_names() {
    let root = tempfile::tempdir().unwrap();
    let paths = [
        root.path().join("one/database.db3"),
        root.path().join("two/database.db3"),
    ];
    let mut diagnostic_paths = Vec::new();
    let capture = crate::error::LogCaptureScope::start();
    for path in &paths {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        seed_database(path, 37, "WAL");
        let target = test_target(path);
        diagnostic_paths.push(target.path().to_path_buf());
        let repository = DatabaseRepository::default();
        let (_, entry, _) = repository.entry(&target, None).unwrap();
        let pool = entry.pool.read().as_ref().unwrap().clone();
        // Establish outside the fault scope so checkout validates an actual idle connection.
        drop(entry.get_connection().unwrap());
        assert_eq!(pool.state().idle_connections, 1);
        let cancellation = CancellationToken::new();
        cancellation.cancel();
        // Deliberate test fault only. r2d2 validates and invokes its configured error
        // handler synchronously here, on the thread observed by LogCaptureScope.
        let result =
            crate::db::sqlite_cancellation::with_sqlite_cancellation(&cancellation, || {
                pool.try_get().ok_or_else(|| {
                    Error::Conflict("test checkout validation refused the connection".into())
                })
            });
        let failure = entry.pool_wake.failure.lock().latest.clone();
        // The cancellation scope has exited before healthy recovery and teardown.
        let mut recovered = entry.get_connection().unwrap();
        assert_eq!(read_data_revision(&mut recovered).unwrap(), 37);
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "{:?}",
            result.as_ref().map(|_| ())
        );
        let failure = failure.expect("BUILT_POOL_VALIDATION_FAILURE_NOT_OBSERVED");
        assert!(
            !failure.native_open,
            "checkout must fail validation, not opening"
        );
        assert!(
            matches!(failure.error.unlabelled(), Error::Diesel(source) if matches!(
                source.as_ref(), diesel::result::Error::DatabaseError(
                    diesel::result::DatabaseErrorKind::Unknown, info
                ) if info.message() == "interrupted"
            )),
            "BUILT_POOL_VALIDATION_FAILURE_NOT_OBSERVED: {:?}",
            failure.error
        );
    }
    let records = capture.records();
    assert_eq!(
        records.len(),
        2,
        "BUILT_POOL_DIAGNOSTIC_CALLBACK_NOT_OBSERVED"
    );
    for (record, path) in records.iter().zip(&diagnostic_paths) {
        assert_eq!(record.level, log::Level::Error);
        assert!(record.message.contains("interrupted"), "{}", record.message);
        assert!(
                record.message.contains(&format!("{path:?}")),
                "BUILT_POOL_DIAGNOSTIC_CONTEXT_LOST: actual builder callback needs full directory context: {}",
                record.message
            );
    }
}

const POOL_TEST_BOUND: Duration = Duration::from_secs(10);

#[test]
fn pool_failure_selection_preserves_diagnostics_across_empty_rearm_errors() {
    #[derive(Debug)]
    struct FailingManager {
        failures: ParkingMutex<std::sync::mpsc::Receiver<&'static str>>,
    }

    impl ManageConnection for FailingManager {
        type Connection = ();
        type Error = std::io::Error;

        fn connect(&self) -> Result<(), Self::Error> {
            // Gate every attempt so an empty timeout cannot race a worker failure.
            let message = self
                .failures
                .lock()
                .recv_timeout(POOL_TEST_BOUND)
                .unwrap_or("test failure gate closed");
            Err(std::io::Error::other(message))
        }

        fn is_valid(&self, _: &mut ()) -> Result<(), Self::Error> {
            Ok(())
        }

        fn has_broken(&self, _: &mut ()) -> bool {
            false
        }
    }

    #[derive(Debug)]
    struct FailureRecorded(std::sync::mpsc::Sender<()>);

    impl diesel::r2d2::HandleError<std::io::Error> for FailureRecorded {
        fn handle_error(&self, _: std::io::Error) {
            // r2d2 records last_error before invoking this handler.
            let _ = self.0.send(());
        }
    }

    let (fail, failures) = std::sync::mpsc::channel();
    let (recorded, observed) = std::sync::mpsc::channel();
    let pool = Pool::builder()
        .thread_pool(pool_worker_threads())
        .max_size(1)
        .min_idle(Some(0))
        .error_handler(Box::new(FailureRecorded(recorded)))
        .build(FailingManager {
            failures: ParkingMutex::new(failures),
        })
        .unwrap();
    let empty_message = "timed out waiting for connection";
    let first_message = "timed out waiting for connection: first establishment failed";
    let second_message = "timed out waiting for connection: second establishment failed";
    let mut failure = None;

    record_pool_failure(&mut failure, pool.get_timeout(Duration::ZERO).unwrap_err());
    assert_eq!(failure.as_ref().unwrap().to_string(), empty_message);

    fail.send("first establishment failed").unwrap();
    observed.recv_timeout(POOL_TEST_BOUND).unwrap();
    record_pool_failure(&mut failure, pool.get_timeout(Duration::ZERO).unwrap_err());
    assert_eq!(failure.as_ref().unwrap().to_string(), first_message);

    let empty = pool.get_timeout(Duration::ZERO).unwrap_err();
    assert_eq!(empty.to_string(), empty_message);
    record_pool_failure(&mut failure, empty);
    assert_eq!(
        failure.as_ref().unwrap().to_string(),
        first_message,
        "EMPTY_REARM_ERROR_REPLACED_RECORDED_DIAGNOSTIC"
    );

    fail.send("second establishment failed").unwrap();
    observed.recv_timeout(POOL_TEST_BOUND).unwrap();
    record_pool_failure(&mut failure, pool.get_timeout(Duration::ZERO).unwrap_err());
    assert_eq!(failure.as_ref().unwrap().to_string(), second_message);

    failure = None;
    fail.send("third establishment failed").unwrap();
    observed.recv_timeout(POOL_TEST_BOUND).unwrap();
    record_pool_failure(&mut failure, pool.get_timeout(Duration::ZERO).unwrap_err());
    assert_eq!(
        failure.as_ref().unwrap().to_string(),
        "timed out waiting for connection: third establishment failed"
    );
}

struct PoolLoopObserver {
    entry: Arc<DatabaseEntry>,
    completed: std::sync::mpsc::Receiver<u64>,
    resume: Option<std::sync::mpsc::Sender<()>>,
}

impl PoolLoopObserver {
    fn install(entry: &Arc<DatabaseEntry>) -> Self {
        let (completed, observed) = std::sync::mpsc::channel();
        let (resume, resumed) = std::sync::mpsc::channel();
        let resumed = ParkingMutex::new(resumed);
        *entry.pool_loop_observer.lock() = Some(Arc::new(move |generation| {
            if completed.send(generation).is_ok() {
                // Disconnection also releases the caller when a test fails.
                let _ = resumed.lock().recv_timeout(POOL_TEST_BOUND);
            }
        }));
        Self {
            entry: Arc::clone(entry),
            completed: observed,
            resume: Some(resume),
        }
    }

    fn observe_requests(&self, expected: usize) -> u64 {
        let generation = self
            .completed
            .recv_timeout(POOL_TEST_BOUND)
            .expect("POOL_WAIT_ITERATION_NOT_OBSERVED");
        assert_eq!(
            self.entry.pool_request_count.load(Ordering::SeqCst),
            expected,
            "UNEXPECTED_REPLENISHMENT_REQUEST_COUNT"
        );
        generation
    }

    fn resume(&self) {
        self.resume.as_ref().unwrap().send(()).unwrap();
    }

    fn assert_quiet_wakes(&self, events: &PoolEvents, expected: usize) {
        for _ in 0..3 {
            diesel::r2d2::HandleError::handle_error(
                events,
                BoundPoolError::Validate(diesel::result::Error::NotFound),
            );
            let published = *events.wake.generation.lock();
            self.resume();
            assert_eq!(self.observe_requests(expected), published);
        }
        // With establishment held and no event published, these iterations follow
        // timeout-only waits. Each observation pauses before the next wait begins.
        for _ in 0..2 {
            let generation = *events.wake.generation.lock();
            self.resume();
            assert_eq!(self.observe_requests(expected), generation);
        }
    }
}

impl Drop for PoolLoopObserver {
    fn drop(&mut self) {
        self.entry.pool_loop_observer.lock().take();
        self.resume.take();
    }
}

fn hold_next_pool_establishment(
    path: &Path,
) -> (std::sync::mpsc::Receiver<()>, std::sync::mpsc::Sender<()>) {
    let (entered, observed) = std::sync::mpsc::channel();
    let (release, released) = std::sync::mpsc::channel();
    TEST_HOOKS.get().unwrap().lock().unwrap().by_path.insert(
        (
            TestHook::WorkerBeforeEstablish,
            normalize_test_hook_path(path),
        ),
        Box::new(move || {
            let _ = entered.send(());
            let _ = released.recv_timeout(POOL_TEST_BOUND);
        }),
    );
    (observed, release)
}

#[test]
fn pooled_acquire_rearms_after_a_sibling_steals_its_establishment() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("stolen-establishment.db3");
    seed_database(&path, 41, "WAL");
    let repository =
        DatabaseRepository::with_pool_connection_timeout(SHORT_POOL_CONNECTION_TIMEOUT);
    let (key, entry, _) = repository.entry(&test_target(&path), None).unwrap();
    let first_sibling = entry.get_connection().unwrap();
    let pool = entry.pool.read().as_ref().unwrap().clone();
    let (stolen, stolen_by_hook) = std::sync::mpsc::channel();
    let (resume_first, resumed_first) = std::sync::mpsc::channel();
    let stealing_entry = Arc::clone(&entry);
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.by_path.insert(
            (
                TestHook::PoolAfterFirstRequest,
                normalize_test_hook_path(&path),
            ),
            Box::new(move || {
                let deadline = Instant::now() + POOL_TEST_BOUND;
                while pool.state().idle_connections == 0 {
                    assert!(Instant::now() < deadline, "REQUESTED_CONNECTION_NOT_IDLE");
                    std::thread::yield_now();
                }
                let _ = stolen.send(stealing_entry.get_connection().unwrap());
                let _ = resumed_first.recv_timeout(POOL_TEST_BOUND);
            }),
        );
    });
    std::thread::scope(|scope| {
        let observer = PoolLoopObserver::install(&entry);
        let caller = scope.spawn(|| {
            entry.get_connection_cancellable(
                &repository.state,
                &key,
                Instant::now() + POOL_TEST_BOUND,
                None,
            )
        });
        let stolen = stolen_by_hook.recv_timeout(POOL_TEST_BOUND).unwrap();
        // Register only after the stolen connection is idle and then checked out.
        let (replacement_entered, release_replacement) = hold_next_pool_establishment(&path);
        resume_first.send(()).unwrap();
        observer.observe_requests(1);
        observer.resume();
        replacement_entered.recv_timeout(POOL_TEST_BOUND).unwrap();
        observer.observe_requests(2);
        let events = PoolEvents {
            wake: Arc::clone(&entry.pool_wake),
            path: path.clone(),
        };
        observer.assert_quiet_wakes(&events, 2);

        // The observer holds the waiting caller while a sibling checks in and immediately retakes.
        drop(first_sibling);
        let first_sibling = entry.get_connection().unwrap();
        let checkin_generation = *entry.pool_wake.generation.lock();
        observer.resume();
        assert_eq!(observer.observe_requests(2), checkin_generation);

        release_replacement.send(()).unwrap();
        drop(observer);
        let result = caller.join().unwrap();
        assert!(
            result.is_ok(),
            "STOLEN_ESTABLISHMENT_STRANDED_WAITER: {:?}",
            result.as_ref().err()
        );
        drop((first_sibling, stolen));
    });
}

#[test]
fn pooled_acquire_does_not_replenish_without_a_new_establishment() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("no-surplus-establishment.db3");
    seed_database(&path, 41, "WAL");
    let repository =
        DatabaseRepository::with_pool_connection_timeout(SHORT_POOL_CONNECTION_TIMEOUT);
    let (key, entry, _) = repository.entry(&test_target(&path), None).unwrap();
    let _hooks = configure_test_hooks(&path, |_| {});
    std::thread::scope(|scope| {
        let (worker_entered, release_worker) = hold_next_pool_establishment(&path);
        let observer = PoolLoopObserver::install(&entry);
        let caller = scope.spawn(|| {
            entry.get_connection_cancellable(
                &repository.state,
                &key,
                Instant::now() + POOL_TEST_BOUND,
                None,
            )
        });
        worker_entered.recv_timeout(POOL_TEST_BOUND).unwrap();
        observer.observe_requests(1);
        observer.assert_quiet_wakes(
            &PoolEvents {
                wake: Arc::clone(&entry.pool_wake),
                path: path.clone(),
            },
            1,
        );
        release_worker.send(()).unwrap();
        drop(observer);
        assert!(
            caller.join().unwrap().is_ok(),
            "HELD_ESTABLISHMENT_NOT_ACQUIRED"
        );
    });
}

#[test]
fn pool_recovery_between_sample_and_arbitration_serves_the_same_acquisition() {
    use std::sync::mpsc;
    const COMPLETION_BOUND: Duration = Duration::from_secs(10);

    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("arbitration-recovery.db3");
    seed_database(&path, 41, "WAL");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let (key, entry, _) = repository.entry(&target, None).unwrap();
    let pool = entry.pool.read().as_ref().unwrap().clone();
    let (entered, worker_entered) = mpsc::channel();
    let (release, released) = mpsc::channel();
    let boundary_seen = Arc::new(AtomicBool::new(false));
    let observed_boundary = Arc::clone(&boundary_seen);
    let recovering_entry = Arc::clone(&entry);
    let recovering_pool = pool.clone();
    let _hooks = configure_test_hooks(&path, |hooks| {
        hooks.by_path.insert(
            (
                TestHook::WorkerBeforeEstablish,
                normalize_test_hook_path(&path),
            ),
            Box::new(move || {
                entered.send(()).unwrap();
                // Disconnection or the bound also releases this fixture on a failed test.
                let _ = released.recv_timeout(COMPLETION_BOUND);
            }),
        );
        hooks.by_path.insert(
            (
                TestHook::PoolBeforeFailureArbitration,
                normalize_test_hook_path(&path),
            ),
            Box::new(move || {
                observed_boundary.store(true, Ordering::SeqCst);
                let entered = worker_entered.recv_timeout(COMPLETION_BOUND);
                // Release before assertions even if the worker signal is missing.
                let released = release.send(());
                entered.expect("ARBITRATION_WORKER_NOT_HELD_BEFORE_ESTABLISHMENT");
                released.unwrap();
                let deadline = Instant::now() + COMPLETION_BOUND;
                loop {
                    let generation = *recovering_entry.pool_wake.generation.lock();
                    // AcquireEvent precedes publication. Observe both real success/reset
                    // and an idle connection before resuming terminal arbitration.
                    if recovering_pool.state().idle_connections > 0
                        && recovering_entry.pool_wake.failure.lock().latest.is_none()
                    {
                        break;
                    }
                    assert!(
                        Instant::now() < deadline,
                        "ARBITRATION_WORKER_RECOVERY_NOT_OBSERVED"
                    );
                    recovering_entry
                        .pool_wake
                        .wait_since(generation, RETIRE_CANCELLATION_POLL);
                }
            }),
        );
    });
    // The acquisition makes the sole replenishment request. Its worker is held before
    // native establishment so it cannot reset this injected sample before the boundary.
    report_test_native_failure(&PoolEvents {
        wake: Arc::clone(&entry.pool_wake),
        path: path.clone(),
    });
    let result = entry.get_connection_cancellable(
        &repository.state,
        &key,
        Instant::now() + COMPLETION_BOUND,
        None,
    );
    // The boundary releases the worker before the deliberate stale-return assertion.
    drop(_hooks);
    assert!(
        boundary_seen.load(Ordering::SeqCst),
        "ARBITRATION_BOUNDARY_NOT_OBSERVED"
    );
    let mut recovered = result.expect("STALE_SAMPLED_FAILURE_RETURNED_AFTER_REAL_RECOVERY");
    assert_eq!(read_data_revision(&mut recovered).unwrap(), 41);
    assert!(entry.pool_wake.failure.lock().latest.is_none());
}

#[test]
fn pool_failure_success_resets_suppression_and_available_connection_wins() {
    const COMPLETION_BOUND: Duration = Duration::from_secs(10);
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("episode.db3");
    seed_database(&path, 31, "WAL");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let (key, entry, _) = repository.entry(&target, None).unwrap();
    let events = PoolEvents {
        wake: Arc::clone(&entry.pool_wake),
        path: path.clone(),
    };
    let capture = crate::error::LogCaptureScope::start();
    report_test_native_failure(&events);
    report_test_native_failure(&events);
    // A real establishment drives the production success event on its worker thread.
    drop(entry.get_connection().unwrap());
    assert!(
        entry.pool_wake.failure.lock().latest.is_none(),
        "POOL_STALE_FAILURE_NOT_RESET"
    );
    report_test_native_failure(&events);
    report_test_native_failure(&events);
    assert_eq!(
        capture.records().len(),
        2,
        "POOL_DIAGNOSTIC_RESET_LOST: recovery permits one new diagnostic"
    );
    let cancellation = CancellationToken::new();
    cancellation.cancel();
    assert!(
        matches!(
            entry.get_connection_cancellable(
                &repository.state,
                &key,
                Instant::now() + COMPLETION_BOUND,
                Some(&cancellation)
            ),
            Err(Error::Cancellation)
        ),
        "cached native failure cannot replace caller cancellation"
    );
    let mut available = entry
        .get_connection_cancellable(
            &repository.state,
            &key,
            Instant::now() + COMPLETION_BOUND,
            None,
        )
        .expect("AVAILABLE_CONNECTION_LOST_TO_CACHED_FAILURE");
    assert_eq!(read_data_revision(&mut available).unwrap(), 31);
    diesel::r2d2::HandleError::handle_error(
        &events,
        BoundPoolError::Admission(Error::Cancellation),
    );
    assert!(
        entry
            .pool_wake
            .failure
            .lock()
            .latest
            .as_ref()
            .unwrap()
            .native_open,
        "worker admission cannot replace the pool's native failure"
    );
}

#[test]
fn bound_refusal_keeps_an_unchanged_permission_failure_non_conflict() {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;

        let root = tempfile::tempdir().unwrap();
        let parent = new_database_parent(root.path());
        let path = parent.join("unreadable.db3");
        seed_database(&path, 1, "WAL");
        let target = test_target(&path);
        let bound = BoundDatabase::acquire(&target).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o0)).unwrap();
        let repository = DatabaseRepository::default();
        let result = repository.initialization_connection(&target, None);
        let refusal_count = bound.refusal_count();
        let permission_error = Error::Io(Box::new(std::io::Error::from(
            std::io::ErrorKind::PermissionDenied,
        )));
        let classified =
            repository.classify_bound_open_error(&target, &bound, refusal_count, permission_error);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        assert_eq!(target.probe_current().unwrap().identity, target.identity());
        assert!(matches!(
            result,
            Err(Error::Io(source))
                if source.kind() == std::io::ErrorKind::PermissionDenied
        ));
        assert!(matches!(
            classified,
            Error::Io(source) if source.kind() == std::io::ErrorKind::PermissionDenied
        ));

        let probed_io_error = classify_bound_open_error_result(
            false,
            || {
                Err(Error::Io(Box::new(std::io::Error::from(
                    std::io::ErrorKind::PermissionDenied,
                ))))
            },
            crate::error::map_sqlite_establish(
                SqliteConnection::establish(root.path().to_str().unwrap())
                    .err()
                    .expect("SQLite must refuse a directory"),
            ),
        );
        assert!(matches!(
            probed_io_error,
            Error::Io(source) if source.kind() == std::io::ErrorKind::PermissionDenied
        ));
    }
}

#[test]
fn bound_open_error_checks_the_probe_when_refusal_count_is_unchanged() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("authorized.db3");
    let replacement = parent.join("replacement.db3");
    let original = parent.join("authorized.db3.original");
    seed_database(&path, 1, "DELETE");
    seed_database(&replacement, 2, "DELETE");
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    let bound = BoundDatabase::acquire(&target).unwrap();
    let refusal_count = bound.refusal_count();

    let host_error = || {
        crate::error::map_sqlite_establish(
            SqliteConnection::establish(root.path().to_str().unwrap())
                .err()
                .expect("SQLite must refuse a directory"),
        )
    };
    let native_cause = host_error().diagnostic();
    let refused = classify_bound_open_error_result(
        true,
        || panic!("an identity refusal must take precedence over probing"),
        host_error(),
    );
    assert!(matches!(
        refused,
        Error::Conflict(message) if message == "database changed after capability resolution"
    ));

    fs::rename(&path, &original).unwrap();
    fs::rename(&replacement, &path).unwrap();
    let changed =
        repository.classify_bound_open_error(&target, &bound, refusal_count, host_error());
    assert!(matches!(
        changed,
        Error::Conflict(message) if message == "database changed after capability resolution"
    ));

    fs::remove_file(&path).unwrap();
    fs::rename(&original, &path).unwrap();
    let unchanged =
        repository.classify_bound_open_error(&target, &bound, refusal_count, host_error());
    assert!(matches!(
        &unchanged,
        Error::Io(source) if source.kind() == std::io::ErrorKind::Other
    ));
    assert_eq!(unchanged.diagnostic(), native_cause);
}

#[cfg(unix)]
#[test]
fn leaf_identity_stat_refuses_a_parked_descriptor_for_another_inode() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("cached.db3");
    let b_path = parent.join("replacement.db3");
    seed_database(&path, 1, "DELETE");
    seed_database(&b_path, 2, "DELETE");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let mut leaf_swap = LeafSwapGuard::new(&path, &b_path);
    leaf_swap.swap_to_replacement();
    let b_probe = fs::File::open(&b_path).unwrap();

    let first =
        Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    let second =
        Connection::open_with_flags(&path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
    second.execute_batch("BEGIN;").unwrap();
    second
        .query_row(
            "SELECT Value FROM Info WHERE Name='DataRevision'",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap();
    first
        .query_row(
            "SELECT Value FROM Info WHERE Name='DataRevision'",
            [],
            |row| row.get::<_, String>(0),
        )
        .unwrap();
    drop(first);

    let result = Connection::open_with_flags(
        bound.uri(SqliteMode::ReadOnly).unwrap(),
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_URI,
    );
    assert!(result.is_err());
    assert!(bound.refusal_count() > 0);
    assert_sqlite_shared_read_lock_is_held(&b_probe);
    drop(second);
    drop(b_probe);
    drop(bound);
    leaf_swap.restore();
}

#[cfg(target_os = "linux")]
#[test]
fn bound_sqlite_leaf_swap_before_verification_never_opens_foreign_inode_lockably() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path_a = parent.join("race-a.db3");
    let path_b = parent.join("race-b.db3");
    seed_database(&path_a, 1, "DELETE");
    seed_database(&path_b, 2, "DELETE");
    let target_a = test_target(&path_a);
    let target_b = test_target(&path_b);
    let bound_a = BoundDatabase::acquire(&target_a).unwrap();
    let bound_b = BoundDatabase::acquire(&target_b).unwrap();
    let b_identity = target_b.identity();
    let (b_probe, b_reader) = lock_plain_database(&path_b);

    let swap = Arc::new(Mutex::new(LeafSwapGuard::new(&path_a, &path_b)));
    let swap_in_hook = Arc::clone(&swap);
    let swapped = Arc::new(AtomicBool::new(false));
    let swapped_in_hook = Arc::clone(&swapped);
    bound_a
        .set_before_openat_hook(move || {
            swap_in_hook.lock().unwrap().swap_to_replacement();
            swapped_in_hook.store(true, Ordering::SeqCst);
        })
        .unwrap();

    let before = open_descriptor_count(b_identity);
    let result = DatabaseRepository::default().read_revision(&target_a, &CancellationToken::new());
    assert!(matches!(result, Err(Error::Conflict(_))), "{result:?}");
    assert!(bound_a.refusal_count() > 0);
    assert!(
        swapped.load(Ordering::SeqCst),
        "the pre-open swap seam did not run"
    );
    assert_sqlite_shared_read_lock_is_held(&b_probe);
    assert_eq!(open_descriptor_count(b_identity), before);

    drop(b_reader);
    drop(b_probe);
    drop(bound_a);
    drop(bound_b);
    swap.lock().unwrap().restore();
}

#[cfg(target_os = "linux")]
#[test]
fn bound_sqlite_leaf_reopen_uses_the_verified_inode_after_a_name_swap() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path_a = parent.join("reopen-a.db3");
    let path_b = parent.join("reopen-b.db3");
    seed_database(&path_a, 1, "DELETE");
    seed_database(&path_b, 2, "DELETE");
    let target_a = test_target(&path_a);
    let target_b = test_target(&path_b);
    let bound_a = BoundDatabase::acquire(&target_a).unwrap();
    let bound_b = BoundDatabase::acquire(&target_b).unwrap();
    let a_identity = target_a.identity();
    let (b_probe, b_reader) = lock_plain_database(&path_b);

    let swap = Arc::new(Mutex::new(LeafSwapGuard::new(&path_a, &path_b)));
    let swap_in_hook = Arc::clone(&swap);
    let swapped = Arc::new(AtomicBool::new(false));
    let swapped_in_hook = Arc::clone(&swapped);
    bound_a
        .set_before_proc_reopen_hook(move || {
            swap_in_hook.lock().unwrap().swap_to_replacement();
            swapped_in_hook.store(true, Ordering::SeqCst);
        })
        .unwrap();

    let before = open_descriptor_count(a_identity);
    let revision = DatabaseRepository::default()
        .read_revision(&target_a, &CancellationToken::new())
        .unwrap();
    assert_eq!(revision, 1);
    assert!(
        swapped.load(Ordering::SeqCst),
        "the pre-reopen swap seam did not run"
    );
    assert_sqlite_shared_read_lock_is_held(&b_probe);
    assert_eq!(open_descriptor_count(a_identity), before);

    drop(b_reader);
    drop(b_probe);
    drop(bound_a);
    drop(bound_b);
    swap.lock().unwrap().restore();
}

#[cfg(target_os = "linux")]
#[test]
fn bound_sqlite_leaf_fstat_failure_closes_only_the_path_descriptor() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("fstat-error.db3");
    seed_database(&path, 7, "DELETE");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let identity = target.identity();
    let (probe, reader) = lock_plain_database(&path);
    let before = open_descriptor_count(identity);
    bound.fail_next_leaf_fstat_with(libc::EIO).unwrap();

    assert!(open_bound_connection(&bound).is_err());
    assert_sqlite_shared_read_lock_is_held(&probe);
    assert_eq!(open_descriptor_count(identity), before);

    drop(reader);
    drop(probe);
    drop(bound);
}

#[cfg(target_os = "linux")]
#[test]
fn bound_sqlite_leaf_reopen_failure_closes_the_path_descriptor() {
    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("reopen-error.db3");
    seed_database(&path, 8, "DELETE");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let identity = target.identity();
    let (probe, reader) = lock_plain_database(&path);
    let before = open_descriptor_count(identity);
    bound.fail_next_proc_reopen_with(libc::ENOENT).unwrap();

    assert!(open_bound_connection(&bound).is_err());
    assert_sqlite_shared_read_lock_is_held(&probe);
    assert_eq!(open_descriptor_count(identity), before);

    drop(reader);
    drop(probe);
    drop(bound);
}

#[cfg(all(unix, not(target_os = "linux")))]
#[test]
fn bound_sqlite_fifo_leaf_swap_finishes_without_a_writer() {
    crate::db::test_support::run_isolated(
            "db::repository::bound_sqlite_witnesses::bound_sqlite_fifo_leaf_swap_finishes_without_a_writer",
            || {
                use std::os::unix::ffi::OsStrExt;
                let root = tempfile::tempdir().unwrap();
                let path = root.path().join("fifo-leaf.db3");
                seed_database(&path, 7, "DELETE");
                let target = test_target(&path);
                let bound = BoundDatabase::acquire(&target).unwrap();
                let fifo_path = path.clone();
                bound.set_before_openat_hook(move || {
                    fs::rename(&fifo_path, fifo_path.with_extension("backup")).unwrap();
                    let name = std::ffi::CString::new(fifo_path.as_os_str().as_bytes()).unwrap();
                    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
                }).unwrap();
                let result = DatabaseRepository::default().read_revision(&target, &CancellationToken::new());
                assert!(matches!(result, Err(Error::Conflict(_))), "FIFO leaf swap must return Conflict: {result:?}");
                assert!(bound.refusal_count() > 0, "FIFO leaf refusal increments identity counter");
                fs::remove_file(&path).unwrap();
                fs::rename(path.with_extension("backup"), &path).unwrap();
                let fd = crate::db::bound_sqlite::open_bound_leaf_for_test(&bound).unwrap();
                assert_ne!(unsafe { libc::fcntl(fd, libc::F_GETFL) } & libc::O_NONBLOCK, 0, "regular non-Linux leaf retains O_NONBLOCK");
                assert_eq!(unsafe { libc::close(fd) }, 0);
                assert_eq!(DatabaseRepository::default().read_revision(&target, &CancellationToken::new()).unwrap(), 7);
            },
        );
}

#[cfg(unix)]
#[test]
fn bound_sqlite_sidecar_metadata_failure_preserves_locks_errno_admission_and_cleanup() {
    crate::db::test_support::run_isolated(
            "db::repository::bound_sqlite_witnesses::bound_sqlite_sidecar_metadata_failure_preserves_locks_errno_admission_and_cleanup",
            || {
                use crate::db::bound_sqlite::{open_bound_sidecar_for_test, quarantine_admission_limit, unclassified_descriptor_fds};
                let root = tempfile::tempdir().unwrap();
                let path_a = root.path().join("owner-a.db3");
                let path_b = root.path().join("locked-b.db3");
                seed_database(&path_a, 1, "DELETE");
                seed_database(&path_b, 2, "DELETE");
                let target_a = test_target(&path_a);
                let target_b = test_target(&path_b);
                let bound_a = BoundDatabase::acquire(&target_a).unwrap();
                let bound_b = BoundDatabase::acquire(&target_b).unwrap();
                // This hard link injects an unknown lockable database inode at a sidecar name.
                // It is not an acceptance policy for ordinary hard-linked WAL sidecars.
                fs::hard_link(&path_b, root.path().join("owner-a.db3-shm")).unwrap();
                let probe = fs::File::open(&path_b).unwrap();
                let reader = open_bound_connection(&bound_b).unwrap();
                reader.execute_batch("BEGIN; SELECT Value FROM Info WHERE Name='DataRevision';").unwrap();
                assert_sqlite_shared_read_lock_is_held(&probe);
                for count in 1..=quarantine_admission_limit() {
                    bound_a.fail_next_sidecar_fstat_with(libc::EIO);
                    assert_eq!(open_bound_sidecar_for_test(&bound_a, "-shm", libc::O_RDONLY), Err(libc::EIO), "metadata failure preserves inspection errno");
                    let retained = unclassified_descriptor_fds();
                    assert_eq!(retained.len(), count, "unknown descriptor remains registry-owned");
                    assert_descriptors_have_identity(&retained, target_b.identity());
                    assert_sqlite_shared_read_lock_is_held(&probe);
                }
                let retained = unclassified_descriptor_fds();
                for bound in [&bound_a, &bound_b] {
                    for suffix in ["-wal", "-shm", "-journal"] {
                        assert_eq!(open_bound_sidecar_for_test(bound, suffix, libc::O_RDWR | libc::O_CREAT), Err(libc::EMFILE), "full unknown bucket refuses sidecar admission");
                    }
                }
                assert_eq!(bound_a.refusal_count(), 0, "metadata and admission failures leave identity counter unchanged");
                assert_eq!(bound_b.refusal_count(), 0);
                assert_eq!(unclassified_descriptor_fds(), retained, "full bucket never closes retained descriptors");
                assert_sqlite_shared_read_lock_is_held(&probe);
                drop(bound_a);
                assert_eq!(unclassified_descriptor_fds(), retained, "another live registration retains unknown descriptors");
                assert_sqlite_shared_read_lock_is_held(&probe);
                drop(reader);
                drop(probe);
                drop(bound_b);
                assert!(unclassified_descriptor_fds().is_empty(), "last registration drains unknown bucket");
                for fd in retained {
                    assert_eq!(unsafe { libc::fcntl(fd, libc::F_GETFD) }, -1, "cleanup closes the retained descriptor");
                    assert_eq!(std::io::Error::last_os_error().raw_os_error(), Some(libc::EBADF));
                }
                let reopened = BoundDatabase::acquire(&target_a).unwrap();
                let fd = open_bound_sidecar_for_test(&reopened, "-journal", libc::O_RDWR | libc::O_CREAT).unwrap();
                assert_eq!(unsafe { libc::close(fd) }, 0);
            },
        );
}

#[cfg(unix)]
fn assert_fifo_shm_query_error(result: Result<u64, Error>) {
    assert!(
        matches!(&result, Err(Error::Diesel(error)) if matches!(
            error.as_ref(),
            diesel::result::Error::DatabaseError(diesel::result::DatabaseErrorKind::Unknown, info)
                if info.message() == "unable to open database file"
        )),
        "query-time SHM refusal retains concrete Diesel/SQLite error: {result:?}"
    );
}

#[cfg(unix)]
#[test]
fn bound_sqlite_fifo_shm_repository_failures_and_regular_fallback_recovery() {
    crate::db::test_support::run_isolated(
            "db::repository::bound_sqlite_witnesses::bound_sqlite_fifo_shm_repository_failures_and_regular_fallback_recovery",
            || {
                use std::os::unix::{ffi::OsStrExt, fs::PermissionsExt};
                let root = tempfile::tempdir().unwrap();
                let source = root.path().join("source.db3");
                seed_database(&source, 9, "WAL");
                let writer = Connection::open(&source).unwrap();
                writer.execute_batch("PRAGMA wal_autocheckpoint=0; UPDATE Info SET Value='10' WHERE Name='DataRevision';").unwrap();
                let path = root.path().join("fallback.db3");
                fs::copy(&source, &path).unwrap();
                fs::copy(root.path().join("source.db3-wal"), root.path().join("fallback.db3-wal")).unwrap();
                let shm = root.path().join("fallback.db3-shm");
                let good_shm = root.path().join("good-shm");
                fs::copy(root.path().join("source.db3-shm"), &good_shm).unwrap();
                let name = std::ffi::CString::new(shm.as_os_str().as_bytes()).unwrap();
                assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o400) }, 0);
                let target = test_target(&path);
                let bound = BoundDatabase::acquire(&target).unwrap();
                // Prove the real read-only fallback is reachable, rather than merely arranging
                // a FIFO that a privileged process could open read-write.
                assert_eq!(crate::db::bound_sqlite::open_bound_sidecar_for_test(&bound, "-shm", libc::O_RDWR), Err(libc::EACCES), "fixture must force SQLite's read-only SHM fallback");
                let repository = DatabaseRepository::with_pool_connection_timeout(SHORT_POOL_CONNECTION_TIMEOUT);
                let mut established = SqliteConnection::establish(&bound.uri(SqliteMode::ReadOnly).unwrap()).expect("establish succeeds before SHM query");
                let query = read_data_revision(&mut established);
                eprintln!("FIFO SHM after establish: {query:?}");
                assert_fifo_shm_query_error(query);
                drop(established);
                let revision = repository.read_revision(&target, &CancellationToken::new());
                eprintln!("FIFO SHM revision boundary: {revision:?}");
                assert_fifo_shm_query_error(revision);
                assert!(matches!(repository.database_identity(&target), Err(Error::Diesel(_))), "FIFO SHM must not hydrate a successful identity");
                let pool = repository.initialization_connection(&target, None);
                match &pool {
                    Err(error) => eprintln!("FIFO SHM pool boundary: {error:?}"),
                    Ok(_) => panic!("FIFO SHM pool unexpectedly succeeded"),
                }
                assert!(matches!(pool, Err(ref error) if error.category() == crate::error::ErrorCategory::Database && error.diagnostic().contains("unable to open database file")), "pool retains concrete bounded acquisition error");
                assert_eq!(bound.refusal_count(), 0, "FIFO sidecar failure is not Conflict");
                // The failed pool's r2d2 retry would otherwise open the database during the
                // read-only -shm window and park a connection on SQLite's read-only shared-memory node.
                let (key, entry, _) = repository.entry(&target, None).unwrap();
                repository.retire_replaced(&key, &entry, None).unwrap();
                assert!(
                    !repository.state.lock().unwrap().entries.contains_key(&key),
                    "retired failed FIFO pool is gone before -shm replacement"
                );
                fs::remove_file(&shm).unwrap();
                fs::copy(&good_shm, &shm).unwrap();
                fs::set_permissions(&shm, fs::Permissions::from_mode(0o400)).unwrap();
                assert_eq!(repository.read_revision(&target, &CancellationToken::new()).unwrap(), 10, "read-only regular SHM fallback reads WAL revision");
                assert!(
                    !repository.state.lock().unwrap().entries.contains_key(&key),
                    "no entry is built during the read-only -shm window"
                );
                fs::set_permissions(&shm, fs::Permissions::from_mode(0o600)).unwrap();
                let mut connection = repository.initialization_connection(&target, None).unwrap();
                connection.batch_execute("UPDATE Info SET Value='11' WHERE Name='DataRevision'; PRAGMA wal_checkpoint(TRUNCATE);").unwrap();
                assert_eq!(read_data_revision(&mut connection).unwrap(), 11, "regular WAL write and checkpoint succeed after replacement");
                drop(writer);
            },
        );
}

#[cfg(all(unix, not(target_os = "linux")))]
#[test]
fn post_open_leaf_swap_quarantines_foreign_descriptor_without_dropping_locks() {
    use crate::db::bound_sqlite::quarantined_descriptor_fds;

    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path_a = parent.join("race-a.db3");
    let path_b = parent.join("race-b.db3");
    seed_database(&path_a, 1, "DELETE");
    seed_database(&path_b, 2, "DELETE");
    let target_a = test_target(&path_a);
    let target_b = test_target(&path_b);
    let bound_a = BoundDatabase::acquire(&target_a).unwrap();
    let bound_b = BoundDatabase::acquire(&target_b).unwrap();
    let b_identity = target_b.identity();
    let (b_probe, b_reader) = lock_plain_database(&path_b);

    let swap = Arc::new(Mutex::new(LeafSwapGuard::new(&path_a, &path_b)));
    let swap_in_hook = Arc::clone(&swap);
    let swapped = Arc::new(AtomicBool::new(false));
    let swapped_in_hook = Arc::clone(&swapped);
    bound_a
        .set_before_openat_hook(move || {
            swap_in_hook.lock().unwrap().swap_to_replacement();
            swapped_in_hook.store(true, Ordering::SeqCst);
        })
        .unwrap();

    let result = DatabaseRepository::default().read_revision(&target_a, &CancellationToken::new());
    assert!(matches!(result, Err(Error::Conflict(_))), "{result:?}");
    assert!(bound_a.refusal_count() > 0);
    assert!(
        swapped.load(Ordering::SeqCst),
        "the pre-open swap seam did not run"
    );
    assert_sqlite_shared_read_lock_is_held(&b_probe);

    let quarantined = quarantined_descriptor_fds(b_identity);
    assert_descriptors_have_identity(&quarantined, b_identity);
    drop(bound_a);
    let retained_after_a_drops = quarantined_descriptor_fds(b_identity);
    assert_descriptors_have_identity(&retained_after_a_drops, b_identity);
    assert_sqlite_shared_read_lock_is_held(&b_probe);

    drop(b_reader);
    drop(b_probe);
    drop(bound_b);
    assert!(quarantined_descriptor_fds(b_identity).is_empty());
    swap.lock().unwrap().restore();
}

#[cfg(all(unix, not(target_os = "linux")))]
#[test]
fn bound_sqlite_fstat_failure_retains_unclassified_descriptor_until_all_bindings_drop() {
    crate::db::test_support::run_isolated(
            "db::repository::bound_sqlite_witnesses::bound_sqlite_fstat_failure_retains_unclassified_descriptor_until_all_bindings_drop",
            || {
                use crate::db::bound_sqlite::unclassified_descriptor_fds;

                let root = tempfile::tempdir().unwrap();
                let parent = new_database_parent(root.path());
                let path_a = parent.join("unclassified-a.db3");
                let path_b = parent.join("unclassified-b.db3");
                seed_database(&path_a, 1, "DELETE");
                seed_database(&path_b, 2, "DELETE");
                let target_a = test_target(&path_a);
                let target_b = test_target(&path_b);
                let bound_a = BoundDatabase::acquire(&target_a).unwrap();
                let bound_b = BoundDatabase::acquire(&target_b).unwrap();
                let b_identity = target_b.identity();
                let (b_probe, b_reader) = lock_plain_database(&path_b);

                let swap = Arc::new(Mutex::new(LeafSwapGuard::new(&path_a, &path_b)));
                let swap_in_hook = Arc::clone(&swap);
                let swapped = Arc::new(AtomicBool::new(false));
                let swapped_in_hook = Arc::clone(&swapped);
                bound_a
                    .set_before_openat_hook(move || {
                        swap_in_hook.lock().unwrap().swap_to_replacement();
                        swapped_in_hook.store(true, Ordering::SeqCst);
                    })
                    .unwrap();
                bound_a.fail_next_leaf_fstat_with(libc::EIO).unwrap();

                assert!(open_bound_connection(&bound_a).is_err());
                assert!(
                    swapped.load(Ordering::SeqCst),
                    "the pre-open swap seam did not run"
                );
                let retained = unclassified_descriptor_fds();
                assert_descriptors_have_identity(&retained, b_identity);
                assert_sqlite_shared_read_lock_is_held(&b_probe);

                drop(bound_a);
                let retained_after_a_drops = unclassified_descriptor_fds();
                assert_descriptors_have_identity(&retained_after_a_drops, b_identity);
                assert_sqlite_shared_read_lock_is_held(&b_probe);

                drop(b_reader);
                drop(b_probe);
                drop(bound_b);
                assert!(unclassified_descriptor_fds().is_empty());
                swap.lock().unwrap().restore();
            },
        );
}

#[cfg(all(unix, not(target_os = "linux")))]
#[test]
fn full_identity_quarantine_refuses_leaf_opens_without_closing_retained_descriptors() {
    crate::db::test_support::run_isolated(
            "db::repository::bound_sqlite_witnesses::full_identity_quarantine_refuses_leaf_opens_without_closing_retained_descriptors",
            || {
                use crate::db::bound_sqlite::{
                    open_bound_leaf_for_test, quarantined_descriptor_fds,
                    retain_mismatched_descriptor_for_test,
                };

                let root = tempfile::tempdir().unwrap();
                let parent = new_database_parent(root.path());
                let filled_path = parent.join("filled.db3");
                let foreign_path = parent.join("foreign.db3");
                let open_path = parent.join("open.db3");
                seed_database(&filled_path, 1, "DELETE");
                seed_database(&foreign_path, 2, "DELETE");
                seed_database(&open_path, 3, "DELETE");

                let filled_target = test_target(&filled_path);
                let open_target = test_target(&open_path);
                let bound_filled = BoundDatabase::acquire(&filled_target).unwrap();
                let bound_open = BoundDatabase::acquire(&open_target).unwrap();
                let filled_identity = filled_target.identity();
                let mut leaf_swap = LeafSwapGuard::new(&open_path, &foreign_path);
                leaf_swap.swap_to_replacement();

                let (probe, reader, hook_ran) =
                    assert_full_quarantine_refuses_leaf_opens_without_closing_retained_descriptors(
                        &filled_path,
                        filled_identity,
                        &bound_open,
                        |fd| retain_mismatched_descriptor_for_test(fd, filled_identity),
                        || quarantined_descriptor_fds(filled_identity),
                    );

                leaf_swap.restore();
                drop(reader);
                drop(probe);
                drop(bound_filled);
                assert!(quarantined_descriptor_fds(filled_identity).is_empty());
                let reopened_fd = open_bound_leaf_for_test(&bound_open).unwrap();
                assert!(hook_ran.load(Ordering::SeqCst));
                assert_eq!(unsafe { libc::close(reopened_fd) }, 0);
                drop(bound_open);
            },
        );
}

#[cfg(all(unix, not(target_os = "linux")))]
#[test]
fn full_unclassified_bucket_refuses_leaf_opens_without_closing_retained_descriptors() {
    crate::db::test_support::run_isolated(
            "db::repository::bound_sqlite_witnesses::full_unclassified_bucket_refuses_leaf_opens_without_closing_retained_descriptors",
            || {
                use crate::db::bound_sqlite::{
                    open_bound_leaf_for_test, retain_unclassified_descriptor_for_test,
                    unclassified_descriptor_fds,
                };

                let root = tempfile::tempdir().unwrap();
                let parent = new_database_parent(root.path());
                let unknown_path = parent.join("unknown.db3");
                let unclassified_open_path = parent.join("unclassified-open.db3");
                seed_database(&unknown_path, 4, "DELETE");
                seed_database(&unclassified_open_path, 5, "DELETE");

                let unknown_target = test_target(&unknown_path);
                let unclassified_open_target = test_target(&unclassified_open_path);
                let bound_unknown = BoundDatabase::acquire(&unknown_target).unwrap();
                let bound_unclassified_open =
                    BoundDatabase::acquire(&unclassified_open_target).unwrap();
                let unknown_identity = unknown_target.identity();
                let (probe, reader, hook_ran) =
                    assert_full_quarantine_refuses_leaf_opens_without_closing_retained_descriptors(
                        &unknown_path,
                        unknown_identity,
                        &bound_unclassified_open,
                        retain_unclassified_descriptor_for_test,
                        unclassified_descriptor_fds,
                    );

                drop(reader);
                drop(probe);
                drop(bound_unknown);
                let retained = unclassified_descriptor_fds();
                assert_eq!(
                    retained.len(),
                    crate::db::bound_sqlite::quarantine_admission_limit() + 1
                );
                assert_descriptors_have_identity(&retained, unknown_identity);
                drop(bound_unclassified_open);
                assert!(unclassified_descriptor_fds().is_empty());

                let reopened_bound = BoundDatabase::acquire(&unclassified_open_target).unwrap();
                let hook_ran_callback = Arc::clone(&hook_ran);
                reopened_bound
                    .set_before_openat_hook(move || {
                        hook_ran_callback.store(true, Ordering::SeqCst);
                    })
                    .unwrap();
                let reopened_fd = open_bound_leaf_for_test(&reopened_bound).unwrap();
                assert!(hook_ran.load(Ordering::SeqCst));
                assert_eq!(unsafe { libc::close(reopened_fd) }, 0);
                drop(reopened_bound);
            },
        );
}

#[cfg(windows)]
#[test]
fn windows_reparse_sidecar_is_reported_as_present_but_never_followed() {
    use std::os::windows::fs::symlink_file;

    let root = tempfile::tempdir().unwrap();
    let parent = new_database_parent(root.path());
    let path = parent.join("reparse.db3");
    let baseline = parent.join("baseline.db3");
    let wal_copy = parent.join("external-wal");
    seed_database(&path, 1, "WAL");
    fs::copy(&path, &baseline).unwrap();
    let writer = Connection::open(&path).unwrap();
    writer
        .execute_batch("PRAGMA wal_autocheckpoint=0;")
        .unwrap();
    writer
        .execute("UPDATE Info SET Value='2' WHERE Name='DataRevision'", [])
        .unwrap();
    fs::copy(
        PathBuf::from(format!("{}-wal", path.to_string_lossy())),
        &wal_copy,
    )
    .unwrap();
    drop(writer);
    fs::copy(&baseline, &path).unwrap();
    let wal_path = PathBuf::from(format!("{}-wal", path.to_string_lossy()));
    let _ = fs::remove_file(&wal_path);
    symlink_file(&wal_copy, &wal_path).unwrap();
    let target = test_target(&path);
    let repository = DatabaseRepository::default();
    assert!(repository
        .read_revision(&target, &CancellationToken::new())
        .is_err());
}

#[test]
fn bound_uri_mode_is_read_only_for_revision_and_plain_connections_are_unbound() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("uri-check.db3");
    seed_database(&path, 5, "WAL");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    assert!(bound.uri(SqliteMode::ReadOnly).unwrap().contains("mode=ro"));
    assert!(bound
        .uri(SqliteMode::ReadWrite)
        .unwrap()
        .contains("mode=rw"));
    let plain = Connection::open(&path).unwrap();
    plain.execute_batch("SELECT 1;").unwrap();
}

#[test]
fn failed_bound_connect_releases_its_ticket_and_closed_gate_refuses_connects() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("bound-existing.db3");
    seed_database(&path, 1, "DELETE");
    let target = test_target(&path);
    let database = BoundDatabase::acquire(&target).unwrap();
    let missing_path = root.path().join("missing.db3");
    assert!(!missing_path.exists());
    let connections = Arc::new(DrainGate::default());
    let manager = BoundConnectionManager {
        database,
        uri: format!("file:{}?mode=ro", missing_path.to_string_lossy()),
        connections: Arc::clone(&connections),
        barrier: None,
        _owner: Arc::new(Arc::new(DrainGate::default()).enter().unwrap()),
    };

    assert!(<BoundConnectionManager as ManageConnection>::connect(&manager).is_err());
    assert_eq!(connections.snapshot().outstanding, 0);

    connections.close();
    assert!(matches!(
        <BoundConnectionManager as ManageConnection>::connect(&manager),
        Err(BoundPoolError::Admission(Error::Conflict(message)))
            if message == "database pool is retiring"
    ));
    assert_eq!(connections.snapshot().outstanding, 0);
}

#[test]
fn pool_and_revision_reader_share_one_binding_while_wal_is_open() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("shared-wal.db3");
    seed_database(&path, 7, "WAL");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let repository = DatabaseRepository::default();
    let pool_connection = repository.initialization_connection(&target, None).unwrap();
    assert_eq!(
        repository
            .read_revision(&target, &CancellationToken::new())
            .unwrap(),
        7
    );
    let same_binding = BoundDatabase::acquire(&target).unwrap();
    assert_eq!(bound.token(), same_binding.token());
    assert!(bound
        .opened_names()
        .iter()
        .any(|name| name == OsStr::new("shared-wal.db3-wal")));
    drop(pool_connection);
}

#[test]
fn pooled_connection_keeps_the_vfs_registered_until_connection_close() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("binding-lifetime.db3");
    seed_database(&path, 3, "WAL");
    let target = test_target(&path);
    let bound = BoundDatabase::acquire(&target).unwrap();
    let token = bound.token();
    let uri = bound.uri(SqliteMode::ReadWrite).unwrap();
    let connections = Arc::new(DrainGate::default());
    let owners = Arc::new(DrainGate::default());
    let pool = Pool::builder()
        .max_size(MAX_CONNECTIONS_PER_DATABASE)
        .min_idle(Some(0))
        .connection_timeout(POOL_CONNECTION_TIMEOUT)
        .connection_customizer(Box::new(ConnectionOptions))
        .build(BoundConnectionManager {
            database: bound.clone(),
            uri,
            connections: Arc::clone(&connections),
            barrier: None,
            _owner: Arc::new(owners.enter().unwrap()),
        })
        .unwrap();
    let mut pooled = pool.get().unwrap();
    drop(bound);
    drop(pool);
    pooled
        .batch_execute(
            "PRAGMA wal_autocheckpoint = 0;\
                 CREATE TABLE Lifetime (Value INTEGER);\
                 INSERT INTO Lifetime VALUES (1);\
                 INSERT INTO Lifetime VALUES (2);",
        )
        .unwrap();
    assert!(
        sidecar_listing(path.parent().unwrap(), "binding-lifetime.db3")
            .contains("binding-lifetime.db3-wal")
    );
    // Refuse late worker admission before observing either drain.
    connections.close();
    owners.close();
    drop(pooled);
    let deadline = Instant::now() + Duration::from_secs(10);
    // Managers can outlive checkout, and idle connections can outlive their manager.
    owners
        .wait_drained_until(deadline, None, "pool owners did not release the binding")
        .unwrap();
    connections
        .wait_drained_until(deadline, None, "pooled SQLite connections did not close")
        .unwrap();
    let name = std::ffi::CString::new(format!("chessfable-bound-{token}")).unwrap();
    assert!(unsafe { rusqlite::ffi::sqlite3_vfs_find(name.as_ptr()) }.is_null());
    assert!(sidecar_listing(path.parent().unwrap(), "binding-lifetime.db3").is_empty());
}
