//! Crash consistency note: a successful `DurableCommit` means the replacement and its parent
//! directory entry were synced. A process or power failure before that point may leave either
//! version present. Existing file replacement and recursive removal are optimistic: on Linux, no
//! available syscall conditionally renames or unlinks only a previously checked inode, so an
//! uncooperative writer can still win the final revalidation-to-syscall window.
//! Parent-descriptor-relative operations keep pathname resolution confined, but neither identity
//! guards nor private rename staging revoke already-open writer descriptors. Staging and target
//! parents must not be externally mutated through commit and cleanup. The injected tests prove
//! detection before that window, not compare-and-swap semantics. Commits never follow a target
//! link or leave the opened parent directory.

use crate::{
    error::{Error, WORKSPACE_FILE_NAME_TAKEN},
    infra::{inode_ownership::OwnedFile, staging_folders::LiveStagingName},
};
// `temp.flush()` in replace_at_driver is platform-neutral, so this trait must be in scope on
// every target, not only unix.
use std::io::Write;
#[cfg(any(test, feature = "test-support"))]
use std::sync::Arc;
use std::{
    ffi::{OsStr, OsString},
    fs::File,
    io::Read,
    path::Path,
    time::{Duration, SystemTime},
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug)]
pub(crate) enum AdvisoryLockMode {
    Blocking,
    NonBlocking,
}

#[derive(Debug)]
pub(crate) enum AdvisoryLockError {
    HeldElsewhere(std::io::Error),
    Io(std::io::Error),
}

impl AdvisoryLockError {
    pub(crate) fn into_io_error(self) -> std::io::Error {
        match self {
            Self::HeldElsewhere(error) | Self::Io(error) => error,
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub(crate) enum AdvisoryLockPlatform {
    #[cfg(any(test, target_os = "linux"))]
    Linux,
    #[cfg(any(test, target_os = "macos"))]
    MacOs,
    #[cfg(any(test, windows))]
    Windows,
}

impl AdvisoryLockPlatform {
    pub(crate) fn current() -> Self {
        #[cfg(target_os = "linux")]
        {
            Self::Linux
        }
        #[cfg(target_os = "macos")]
        {
            Self::MacOs
        }
        #[cfg(windows)]
        {
            Self::Windows
        }
    }
}

pub(crate) fn advisory_lock_is_unsupported(
    raw_os_error: i32,
    platform: AdvisoryLockPlatform,
) -> bool {
    // Native errno values differ between Linux and Darwin. Literal tables keep every platform
    // testable on every host, including Windows errors without a windows-sys dependency on unix.
    match platform {
        #[cfg(any(test, target_os = "linux"))]
        AdvisoryLockPlatform::Linux => matches!(raw_os_error, 95 | 38), // EOPNOTSUPP/ENOTSUP, ENOSYS
        #[cfg(any(test, target_os = "macos"))]
        AdvisoryLockPlatform::MacOs => matches!(raw_os_error, 102 | 45 | 78), // EOPNOTSUPP, ENOTSUP, ENOSYS
        #[cfg(any(test, windows))]
        AdvisoryLockPlatform::Windows => matches!(raw_os_error, 50 | 1), // ERROR_NOT_SUPPORTED, ERROR_INVALID_FUNCTION
    }
}

/// Exclusively locks an already open regular file until its handle is dropped.
pub(crate) fn lock_advisory_file(
    file: &impl crate::infra::inode_ownership::NativeFile,
    mode: AdvisoryLockMode,
) -> Result<(), AdvisoryLockError> {
    #[cfg(unix)]
    {
        use rustix::{fs::FlockOperation, io::Errno};
        let operation = match mode {
            AdvisoryLockMode::Blocking => FlockOperation::LockExclusive,
            AdvisoryLockMode::NonBlocking => FlockOperation::NonBlockingLockExclusive,
        };
        rustix::fs::flock(file, operation).map_err(|error| {
            if error == Errno::AGAIN || error == Errno::WOULDBLOCK {
                AdvisoryLockError::HeldElsewhere(error.into())
            } else {
                AdvisoryLockError::Io(error.into())
            }
        })
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::{
            Foundation::{ERROR_LOCK_VIOLATION, HANDLE},
            Storage::FileSystem::{LockFileEx, LOCKFILE_EXCLUSIVE_LOCK, LOCKFILE_FAIL_IMMEDIATELY},
            System::IO::OVERLAPPED,
        };
        let flags = LOCKFILE_EXCLUSIVE_LOCK
            | match mode {
                AdvisoryLockMode::Blocking => 0,
                AdvisoryLockMode::NonBlocking => LOCKFILE_FAIL_IMMEDIATELY,
            };
        // SAFETY: an all-zero OVERLAPPED is valid and specifies file offset zero.
        let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
        let result = unsafe {
            // SAFETY: the handle is a live regular file and the OVERLAPPED value is exclusively owned.
            LockFileEx(
                file.as_raw_handle() as HANDLE,
                flags,
                0,
                u32::MAX,
                u32::MAX,
                &mut overlapped,
            )
        };
        if result == 0 {
            let error = std::io::Error::last_os_error();
            return Err(
                if error.raw_os_error() == Some(ERROR_LOCK_VIOLATION as i32) {
                    AdvisoryLockError::HeldElsewhere(error)
                } else {
                    AdvisoryLockError::Io(error)
                },
            );
        }
        Ok(())
    }
}

/// A forked child can retain a dropped holder's flock until exec closes its inherited descriptor.
/// Allow that transient retention while bounding the wait for release in tests.
#[cfg(test)]
pub(crate) fn retry_until_lock_released<T>(mut attempt: impl FnMut() -> Option<T>) -> Option<T> {
    use std::time::{Duration, Instant};

    const RELEASE_DEADLINE: Duration = Duration::from_secs(5);
    const RETRY_INTERVAL: Duration = Duration::from_millis(5);
    let started = Instant::now();
    while started.elapsed() < RELEASE_DEADLINE {
        if let Some(value) = attempt() {
            return Some(value);
        }
        let remaining = RELEASE_DEADLINE.saturating_sub(started.elapsed());
        std::thread::sleep(RETRY_INTERVAL.min(remaining));
    }
    None
}

pub(crate) const MAX_DIRECTORY_LISTING_ENTRIES: usize = 4_096;

/// Check before materialising the next name or staged workspace node.
pub(crate) fn check_directory_listing_bound(count: usize, limit: usize) -> Result<(), Error> {
    if count >= limit {
        return Err(
            Error::ResourceLimit(format!("directory listing exceeded {limit} entries"))
                .with_root_failure(crate::error::RootFailure::TooLarge),
        );
    }
    Ok(())
}

#[cfg(all(test, windows))]
pub(crate) fn windows_test_parent(path: &Path) -> File {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE,
        FILE_SHARE_READ, FILE_SHARE_WRITE, WRITE_DAC,
    };

    let mut options = std::fs::OpenOptions::new();
    options
        .read(true)
        .write(true)
        // The fixture changes the parent DACL itself, so its handle must carry WRITE_DAC rather
        // than relying on the generic write right used for ordinary directory contents.
        .access_mode(GENERIC_READ | GENERIC_WRITE | WRITE_DAC)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
    options.open(path).expect("writable parent descriptor")
}

/// A directory junction, not a symlink: `mklink /J` needs neither elevation nor Developer
/// Mode, so the fixture runs on a stock `windows-latest` runner. A failure to create it fails
/// the test rather than skipping the assertion the fixture exists to drive.
#[cfg(all(test, windows))]
pub(crate) fn windows_test_junction(link: &Path, target: &Path) {
    let status = std::process::Command::new("cmd")
        .args(["/C", "mklink", "/J"])
        .arg(link)
        .arg(target)
        .status()
        .expect("mklink must run");
    assert!(status.success(), "mklink /J failed with {status}");
}

/// The file kind observed by descriptor-relative directory enumeration.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum DirectoryEntryKind {
    Directory,
    RegularFile,
    Other,
}

/// Metadata for a verified regular file without retaining a readable leaf descriptor.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RegularFileMetadata {
    pub identity: (u64, u64),
    pub length: u64,
    pub modified: SystemTime,
}

#[cfg(all(test, unix))]
std::thread_local! {
    static REGULAR_FILE_PROBE_AFTER_ACCESS_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(all(test, unix))]
pub(crate) fn set_regular_file_probe_after_access_hook(hook: Option<Box<dyn FnOnce()>>) {
    REGULAR_FILE_PROBE_AFTER_ACCESS_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(all(test, unix))]
fn run_regular_file_probe_after_access_hook() {
    REGULAR_FILE_PROBE_AFTER_ACCESS_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
}

/// A directory entry snapshot carrying no pathname.
#[derive(Clone, Debug)]
pub struct DirectoryEntry {
    pub name: OsString,
    pub kind: DirectoryEntryKind,
    pub identity: (u64, u64),
    /// Seconds since the Unix epoch. On Windows the enumerated `LastWriteTime` is a FILETIME —
    /// 100-nanosecond ticks since 1601-01-01 — and is converted here, because the renderer reads
    /// `WorkspaceEntry.lastModified` as Unix seconds.
    pub(crate) modified_seconds: i64,
}

#[cfg(test)]
pub(crate) fn enumerated_directory_entry_for_test(parent: &File, leaf: &OsStr) -> DirectoryEntry {
    read_directory_entries_at(parent, &CancellationToken::new(), None, &mut |name| {
        name == leaf
    })
    .expect("enumeration")
    .into_iter()
    .find(|entry| entry.name == leaf)
    .expect("installed entry")
}

#[cfg(all(test, unix))]
type ReadDirectoryPreStatHook = Box<dyn FnMut(&OsStr)>;

#[cfg(all(test, unix))]
type ListingChildStatHook = Box<
    dyn FnMut(
        &OsStr,
        Option<DirectoryEntryKind>,
    ) -> Option<(Option<DirectoryEntryKind>, std::io::Error)>,
>;

#[cfg(all(test, unix))]
std::thread_local! {
    static READ_DIRECTORY_PRE_STAT_HOOK: std::cell::RefCell<Option<ReadDirectoryPreStatHook>> =
        const { std::cell::RefCell::new(None) };
    static LISTING_CHILD_STAT_HOOK: std::cell::RefCell<Option<ListingChildStatHook>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(all(test, unix))]
pub(crate) fn set_read_directory_pre_stat_hook(hook: Option<ReadDirectoryPreStatHook>) {
    READ_DIRECTORY_PRE_STAT_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(all(test, unix))]
pub(crate) fn set_listing_child_stat_hook(hook: Option<ListingChildStatHook>) {
    LISTING_CHILD_STAT_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(unix)]
pub fn read_directory_entries_at(
    dir: &File,
    cancellation: &CancellationToken,
    limit: Option<usize>,
    keep: &mut dyn FnMut(&OsStr) -> bool,
) -> Result<Vec<DirectoryEntry>, Error> {
    read_directory_entries_with_stat_errors(
        dir,
        cancellation,
        limit,
        keep,
        None,
        &mut |_, _, error| Err(error),
    )
}

/// Named stat failures belong to children. Stream, bound and cancellation failures remain fatal.
#[derive(Debug, Default)]
pub(crate) struct ListingDirectoryEntries {
    pub(crate) entries: Vec<DirectoryEntry>,
    pub(crate) unread: Vec<(OsString, Option<DirectoryEntryKind>, Error)>,
}

#[cfg(unix)]
pub(crate) fn read_listing_directory_entries_at(
    dir: &File,
    cancellation: &CancellationToken,
    limit: Option<usize>,
    keep: &mut dyn FnMut(&OsStr) -> bool,
) -> Result<ListingDirectoryEntries, Error> {
    let mut unread = Vec::new();
    let entries = read_directory_entries_with_stat_errors(
        dir,
        cancellation,
        limit,
        keep,
        None,
        &mut |name, kind, error| {
            unread.push((name, kind, error));
            Ok(())
        },
    )?;
    Ok(ListingDirectoryEntries { entries, unread })
}

#[cfg(unix)]
fn read_directory_entries_with_stat_errors(
    dir: &File,
    cancellation: &CancellationToken,
    limit: Option<usize>,
    keep: &mut dyn FnMut(&OsStr) -> bool,
    mut visit: Option<&mut dyn FnMut(DirectoryEntry) -> Result<(), Error>>,
    stat_error: &mut dyn FnMut(OsString, Option<DirectoryEntryKind>, Error) -> Result<(), Error>,
) -> Result<Vec<DirectoryEntry>, Error> {
    use rustix::fs::{self as rfs, AtFlags, FileType};
    use std::os::unix::ffi::OsStringExt;

    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let mut result = Vec::new();
    let mut observed = 0;
    unix::walk_directory(dir, |bytes, _ino, file_type| {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        if let Some(limit) = limit {
            check_directory_listing_bound(observed, limit)?;
            observed += 1;
        }
        let name = OsString::from_vec(bytes.to_vec());
        if !keep(&name) {
            return Ok(());
        }
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        #[cfg(all(test, unix))]
        READ_DIRECTORY_PRE_STAT_HOOK.with(|slot| {
            if let Some(hook) = slot.borrow_mut().as_mut() {
                hook(&name);
            }
        });
        let listed_kind = match file_type {
            FileType::Directory => Some(DirectoryEntryKind::Directory),
            FileType::RegularFile => Some(DirectoryEntryKind::RegularFile),
            FileType::Unknown => None,
            _ => Some(DirectoryEntryKind::Other),
        };
        #[cfg(all(test, unix))]
        if let Some((kind, error)) = LISTING_CHILD_STAT_HOOK.with(|slot| {
            slot.borrow_mut()
                .as_mut()
                .and_then(|hook| hook(&name, listed_kind))
        }) {
            return stat_error(name, kind, error.into());
        }
        let stat = match rfs::statat(dir, &name, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => stat,
            Err(error) => return stat_error(name, listed_kind, Error::Io(Box::new(error.into()))),
        };
        let kind = match FileType::from_raw_mode(stat.st_mode) {
            FileType::Directory => DirectoryEntryKind::Directory,
            FileType::RegularFile => DirectoryEntryKind::RegularFile,
            _ => DirectoryEntryKind::Other,
        };
        let entry = DirectoryEntry {
            name,
            kind,
            identity: unix::raw_stat_identity(&stat),
            modified_seconds: stat.st_mtime,
        };
        if let Some(visit) = visit.as_mut() {
            visit(entry)?;
        } else {
            result.push(entry);
        }
        Ok(())
    })?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    unix::ensure_directory_not_removed(dir)?;
    Ok(result)
}

/// Visits a directory without retaining its contents or imposing a total-entry bound.
pub(crate) fn visit_directory_entries_at(
    dir: &File,
    cancellation: &CancellationToken,
    visit: &mut dyn FnMut(DirectoryEntry) -> Result<(), Error>,
) -> Result<(), Error> {
    #[cfg(unix)]
    {
        read_directory_entries_with_stat_errors(
            dir,
            cancellation,
            None,
            &mut |_| true,
            Some(visit),
            &mut |_, _, error| {
                if error.is_missing_entry() {
                    Ok(())
                } else {
                    Err(error)
                }
            },
        )?;
        Ok(())
    }
    #[cfg(windows)]
    {
        win::visit_directory(dir, cancellation, &mut |entry| {
            let entry = entry.into_owned();
            visit(DirectoryEntry {
                name: entry.name,
                kind: entry.kind,
                identity: entry.identity,
                modified_seconds: win::filetime_to_unix_seconds(entry.last_write_time),
            })
        })
    }
}

/// Windows counterpart of the unix descriptor-relative read.
#[cfg(windows)]
pub fn read_directory_entries_at(
    dir: &File,
    cancellation: &CancellationToken,
    limit: Option<usize>,
    keep: &mut dyn FnMut(&OsStr) -> bool,
) -> Result<Vec<DirectoryEntry>, Error> {
    win::read_directory_entries(dir, cancellation, limit, keep)
}

#[cfg(windows)]
pub(crate) fn read_listing_directory_entries_at(
    dir: &File,
    cancellation: &CancellationToken,
    limit: Option<usize>,
    keep: &mut dyn FnMut(&OsStr) -> bool,
) -> Result<ListingDirectoryEntries, Error> {
    Ok(ListingDirectoryEntries {
        entries: win::read_directory_entries(dir, cancellation, limit, keep)?,
        unread: Vec::new(),
    })
}

#[cfg(any(target_os = "macos", all(test, unix)))]
pub(crate) fn held_matches_path(held: &impl std::os::fd::AsFd, path: &Path) -> Result<bool, Error> {
    use rustix::{fs, io::Errno};

    let held_stat = match fs::fstat(held) {
        Ok(stat) => stat,
        Err(Errno::NOENT | Errno::NOTDIR) => return Ok(false),
        Err(error) => return Err(Error::Io(Box::new(error.into()))),
    };
    let path_stat = match fs::lstat(path) {
        Ok(stat) => stat,
        Err(Errno::NOENT | Errno::NOTDIR) => return Ok(false),
        Err(error) => return Err(Error::Io(Box::new(error.into()))),
    };
    Ok(unix::raw_stat_identity(&held_stat) == unix::raw_stat_identity(&path_stat))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RegularFileAccess {
    ReadOnly,
    ReadWrite,
}

/// Access required for a retained parent directory. Read-only probes need no write permission;
/// namespace mutations and missing-leaf operations need `GENERIC_WRITE` on Windows so their
/// parent can be flushed after the mutation.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum ParentAccess {
    Readable,
    Writable,
}

pub fn read_bounded_bytes<R: Read>(
    reader: &mut R,
    declared: u64,
    max_bytes: usize,
    limit_message: &'static str,
    mut checkpoint: impl FnMut() -> Result<(), Error>,
) -> Result<Vec<u8>, Error> {
    checkpoint()?;
    let capacity = usize::try_from(declared)
        .unwrap_or(max_bytes)
        .min(max_bytes);
    let mut bytes = Vec::with_capacity(capacity);
    let mut chunk = [0_u8; 16 * 1024];
    loop {
        checkpoint()?;
        let remaining = max_bytes - bytes.len();
        let requested = chunk.len().min(remaining.saturating_add(1));
        let read = loop {
            match reader.read(&mut chunk[..requested]) {
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {
                    checkpoint()?;
                    continue;
                }
                result => break result?,
            }
        };
        if read == 0 {
            checkpoint()?;
            return Ok(bytes);
        }
        if read > remaining {
            return Err(Error::ResourceLimit(limit_message.into()));
        }
        bytes.extend_from_slice(&chunk[..read]);
    }
}

mod verified_directory {
    use crate::error::Error;
    use std::fs::File;

    #[derive(Debug)]
    pub(crate) struct VerifiedDir(File);

    impl VerifiedDir {
        #[cfg(unix)]
        pub(crate) fn new(opened: File, expected: (u64, u64)) -> Result<Self, Error> {
            let verified = Self(opened);
            if super::metadata_identity(&verified.as_file().metadata()?) != expected {
                return Err(Error::Conflict(
                    "workspace directory changed concurrently".into(),
                ));
            }
            Ok(verified)
        }

        #[cfg(windows)]
        pub(crate) fn new(opened: File, expected: (u64, u64)) -> Result<Self, Error> {
            let verified = Self(opened);
            if crate::infra::path_authority::opened_file_identity(verified.as_file())? != expected {
                return Err(Error::Conflict(
                    "workspace directory changed concurrently".into(),
                ));
            }
            Ok(verified)
        }

        pub(crate) fn as_file(&self) -> &File {
            &self.0
        }

        pub(crate) fn into_file(self) -> File {
            self.0
        }
    }
}

pub(crate) use verified_directory::VerifiedDir;

#[derive(Debug)]
#[must_use = "the rename may have landed without a durable parent; decide what CommittedDurabilityUncertain means at this site"]
pub enum AtomicFileOutcome {
    DurableCommit,
    CommittedDurabilityUncertain(std::io::Error),
}

/// Both retained parents must be offered a sync after a namespace commit. Identity
/// comparison is supplied by the caller before the rename, while failure is still precommit.
fn sync_rename_parents(
    source_parent: &File,
    target_parent: &File,
    distinct_parents: bool,
) -> AtomicFileOutcome {
    let mut first = None;
    for parent in std::iter::once(source_parent).chain(distinct_parents.then_some(target_parent)) {
        if let AtomicFileOutcome::CommittedDurabilityUncertain(error) =
            parent_sync_as_atomic_outcome(parent)
        {
            if first.is_some() {
                log::warn!("additional workspace rename parent sync failed: {error}");
            } else {
                first = Some(error);
            }
        }
    }
    match first {
        Some(error) => AtomicFileOutcome::CommittedDurabilityUncertain(error),
        None => AtomicFileOutcome::DurableCommit,
    }
}

impl AtomicFileOutcome {
    /// Test assertion: a replacement inside a fresh temporary directory has no reason to lose
    /// its parent sync, so a test that only needs the file placed asserts that rather than
    /// discarding the outcome.
    #[cfg(test)]
    #[track_caller]
    pub(crate) fn expect_durable(self) {
        if let Self::CommittedDurabilityUncertain(error) = self {
            panic!("atomic replacement lost its parent sync: {error}");
        }
    }
}

pub(crate) fn map_atomic_file_outcome(
    outcome: AtomicFileOutcome,
    stage: crate::error::DurabilityStage,
    on_uncertain: impl FnOnce(&std::io::Error),
) -> Option<crate::error::DurabilityStage> {
    match outcome {
        AtomicFileOutcome::DurableCommit => None,
        AtomicFileOutcome::CommittedDurabilityUncertain(error) => {
            on_uncertain(&error);
            Some(stage)
        }
    }
}

/// Maps a committed outcome to a result, logging the cause and reporting uncertain durability
/// as `Error::CommittedDurabilityUncertain(stage)`. A terminal caller propagates the result.
/// An intermediate caller must retain uncertainty and complete dependent work before reporting it.
pub fn require_durable(
    outcome: AtomicFileOutcome,
    stage: crate::error::DurabilityStage,
) -> Result<(), Error> {
    match map_atomic_file_outcome(outcome, stage, |error| {
        log::warn!("{stage} parent sync failed: {error}");
    }) {
        None => Ok(()),
        Some(stage) => Err(Error::CommittedDurabilityUncertain(stage)),
    }
}

#[derive(Debug)]
pub struct AtomicInstalledFile {
    pub outcome: AtomicFileOutcome,
    pub identity: (u64, u64),
    pub ctime_nanos: i128,
    pub modified_seconds: i64,
}

#[cfg(any(test, feature = "test-support"))]
// The fault points are one cross-platform vocabulary, but no single target constructs all of
// them: `DaclCapture` and `DaclApply` are injected only inside `mod win`, so a unix test build
// never constructs them, and the Windows adapter likewise skips the unix-only permission path.
// The allow covers that platform asymmetry; it is not a licence for a fault point nothing injects.
#[allow(dead_code)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AtomicFileFaultPoint {
    ParentOpen,
    TempfileCreate,
    Write,
    Flush,
    FileSync,
    PermissionCopy,
    PreCommitRevalidate,
    Rename,
    PostRenameMetadata,
    TargetStat,
    TempMetadata,
    DaclCapture,
    DaclApply,
    ParentSync,
    Cleanup,
}

#[cfg(any(test, feature = "test-support"))]
pub trait AtomicWriterInjector {
    fn inject(&self, _: AtomicFileFaultPoint) -> std::io::Result<()> {
        Ok(())
    }

    #[cfg(windows)]
    fn inspect_temp(&self, _: &OwnedFile) -> std::io::Result<()> {
        Ok(())
    }

    #[cfg(windows)]
    fn parent_revalidation_identity(&self, actual: (u64, u64)) -> (u64, u64) {
        actual
    }
}

/// Test injector that fails only the parent-directory sync, producing
/// `AtomicFileOutcome::CommittedDurabilityUncertain` with the given cause.
#[cfg(any(test, feature = "test-support"))]
pub struct ParentSyncFault(pub &'static str);

#[cfg(any(test, feature = "test-support"))]
impl AtomicWriterInjector for ParentSyncFault {
    fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
        if point == AtomicFileFaultPoint::ParentSync {
            Err(std::io::Error::other(self.0))
        } else {
            Ok(())
        }
    }
}

#[cfg(any(test, feature = "test-support"))]
std::thread_local! {
    static TEST_ATOMIC_FILE_INJECTOR: std::cell::RefCell<
        Option<Arc<dyn AtomicWriterInjector + Send + Sync>>,
    > = const { std::cell::RefCell::new(None) };
}

#[cfg(any(test, feature = "test-support"))]
pub(crate) fn set_test_atomic_file_injector(
    injector: Option<Arc<dyn AtomicWriterInjector + Send + Sync>>,
) {
    TEST_ATOMIC_FILE_INJECTOR.with(|current| *current.borrow_mut() = injector);
}

#[cfg(any(test, feature = "test-support"))]
pub struct AtomicInjectorReset;

#[cfg(any(test, feature = "test-support"))]
impl Drop for AtomicInjectorReset {
    fn drop(&mut self) {
        set_test_atomic_file_injector(None);
    }
}

#[cfg(any(test, feature = "test-support"))]
pub fn install_test_atomic_file_injector(
    injector: Arc<dyn AtomicWriterInjector + Send + Sync>,
) -> AtomicInjectorReset {
    set_test_atomic_file_injector(Some(injector));
    AtomicInjectorReset
}

#[cfg(all(test, unix))]
pub(crate) struct CancelAtomicFileAt {
    pub(crate) cancel_at: AtomicFileFaultPoint,
    pub(crate) fail_at: Option<AtomicFileFaultPoint>,
    pub(crate) cancellation: CancellationToken,
}

#[cfg(all(test, unix))]
impl AtomicWriterInjector for CancelAtomicFileAt {
    fn inject(&self, point: AtomicFileFaultPoint) -> std::io::Result<()> {
        if point == self.cancel_at {
            self.cancellation.cancel();
        }
        if Some(point) == self.fail_at {
            Err(std::io::Error::other(format!("injected {point:?} failure")))
        } else {
            Ok(())
        }
    }
}

#[cfg(any(test, feature = "test-support"))]
pub(crate) fn current_test_atomic_file_injector(
) -> Option<Arc<dyn AtomicWriterInjector + Send + Sync>> {
    TEST_ATOMIC_FILE_INJECTOR.with(|current| current.borrow().clone())
}

#[cfg(any(test, unix, windows))]
fn io(err: std::io::Error) -> Error {
    Error::Io(Box::new(err))
}

#[cfg(any(unix, windows))]
fn operation_and_cleanup_error(temp_name: &OsStr, primary: Error, cleanup: Error) -> Error {
    log::error!(
        "atomic replacement failed: {}; temporary {temp_name:?} cleanup failed: {}",
        primary.diagnostic(),
        cleanup.diagnostic()
    );
    Error::with_cleanup(primary, Err(cleanup))
}

#[cfg(any(test, feature = "test-support"))]
pub(crate) fn inject_atomic_file(point: AtomicFileFaultPoint) -> Result<(), Error> {
    current_test_atomic_file_injector()
        .map_or(Ok(()), |injector| injector.inject(point).map_err(io))
}

#[cfg(test)]
std::thread_local! {
    static DURABILITY_LOG: std::cell::RefCell<Vec<&'static str>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
fn record_durability(label: &'static str) {
    DURABILITY_LOG.with(|log| log.borrow_mut().push(label));
}

#[cfg(not(test))]
fn record_durability(_: &'static str) {}

#[cfg(all(any(test, feature = "test-support"), windows))]
fn inspect_test_atomic_temp(temp: &OwnedFile) -> Result<(), Error> {
    current_test_atomic_file_injector()
        .map_or(Ok(()), |injector| injector.inspect_temp(temp).map_err(io))
}

#[cfg(test)]
#[allow(dead_code)]
fn durability_log() -> Vec<&'static str> {
    DURABILITY_LOG.with(|log| log.borrow().clone())
}

#[cfg(test)]
#[allow(dead_code)]
fn clear_durability_log() {
    DURABILITY_LOG.with(|log| log.borrow_mut().clear());
}

#[derive(Debug, Clone, Copy)]
struct TempMetadata {
    identity: (u64, u64),
    ctime_nanos: i128,
    modified_seconds: i64,
}

/// Who may open an entry this process creates. An entry that already exists keeps its access.
///
/// Files and folders in places the user chose get the folder's normal permissions, as other
/// applications give them. Application data, credentials and temporaries stay private
/// (f-20261222-14). On Windows this governs atomically published files: an entry created in
/// place there inherits the folder's entries whatever the value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NewEntryAccess<'a> {
    /// Only the current user.
    Private,
    /// Whatever the folder gives a new entry: its default ACL or the umask on Unix, its
    /// inheritable entries on Windows.
    FolderDefault,
    /// The access of the file with this name in the same folder, for an atomically published file
    /// derived from it (a search index, a metadata file): a private file must not get a readable
    /// copy of its content. Private when that file is missing. Entries created in place have no
    /// such source; on Unix this value makes them private.
    LikeSibling(&'a OsStr),
}

#[cfg(unix)]
impl NewEntryAccess<'_> {
    /// The mode passed to an exclusive create, before the umask or a default ACL narrows it.
    fn file_mode(self) -> rustix::fs::RawMode {
        match self {
            Self::Private | Self::LikeSibling(_) => 0o600,
            Self::FolderDefault => 0o666,
        }
    }

    fn directory_mode(self) -> rustix::fs::RawMode {
        match self {
            Self::Private | Self::LikeSibling(_) => 0o700,
            Self::FolderDefault => 0o777,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum AtomicFileMode {
    Replace,
    Create,
    CreateWorkspaceSidecar,
}

#[cfg_attr(not(windows), allow(dead_code))]
enum RenameOutcome {
    Committed,
    RetryWithoutDestinationPin,
}

#[cfg_attr(not(any(windows, test)), allow(dead_code))]
fn dos_error_means_ex_unsupported(error: u32) -> bool {
    matches!(error, 87 | 50 | 1) // ERROR_INVALID_PARAMETER, ERROR_NOT_SUPPORTED, ERROR_INVALID_FUNCTION
}

#[test]
fn windows_ex_fallback_dos_predicate() {
    for error in [87, 50, 1] {
        assert!(dos_error_means_ex_unsupported(error), "{error}");
    }
    for error in [0, 5, 32, 183, 1224] {
        assert!(!dos_error_means_ex_unsupported(error), "{error}");
    }
}

trait AtomicReplaceAdapter {
    type Target;
    /// The access a newly published file gets, in the platform's own form.
    type Access;

    fn target_stat(
        &self,
        dir: &File,
        target: &OsStr,
        mode: AtomicFileMode,
    ) -> Result<Option<Self::Target>, Error>;
    fn is_regular(&self, target: &Self::Target) -> bool;
    fn target_identity(&self, target: &Self::Target) -> (u64, u64);
    /// Creates the private temporary. The third value is the access `finalize_metadata` gives
    /// the finished file; `None` when it stays private or takes the replaced file's access.
    fn create_temp(
        &self,
        dir: &File,
        original: Option<&Self::Target>,
        access: NewEntryAccess,
    ) -> Result<(OsString, OwnedFile, Option<Self::Access>), Error>;
    fn before_write(
        &self,
        dir: &File,
        temp: &OwnedFile,
        original: Option<&Self::Target>,
    ) -> Result<(), Error>;
    /// Gives the written temporary the access and attributes it is published with. The driver
    /// syncs the file afterwards, so that one sync covers the content and the metadata.
    fn finalize_metadata(
        &self,
        dir: &File,
        target: &OsStr,
        temp: &mut OwnedFile,
        original: Option<&Self::Target>,
        access: Option<&Self::Access>,
    ) -> Result<(), Error>;
    fn rename(
        &self,
        dir: &File,
        temp: &mut OwnedFile,
        temp_name: &OsStr,
        target: &OsStr,
        replace: bool,
        mode: AtomicFileMode,
    ) -> Result<RenameOutcome, Error>;
    fn rename_classic(
        &self,
        dir: &File,
        temp: &mut OwnedFile,
        temp_name: &OsStr,
        target: &OsStr,
        mode: AtomicFileMode,
    ) -> Result<(), Error>;
    fn metadata(&self, temp: &OwnedFile) -> Result<TempMetadata, std::io::Error>;
    fn cleanup(&self, dir: &File, temp_name: &OsStr, temp: &mut OwnedFile, primary: Error)
        -> Error;
}

fn cleanup_with_adapter<A: AtomicReplaceAdapter>(
    adapter: &A,
    dir: &File,
    temp_name: &OsStr,
    temp: &mut OwnedFile,
    primary: Error,
) -> Error {
    adapter.cleanup(dir, temp_name, temp, primary)
}

/// Platform seam for `install_dir_at_driver`, matching `AtomicReplaceAdapter`. Every method is
/// relative to the one parent the driver was given. `Entry` is the platform's directory-entry observation (unix `Stat`, the
/// Windows retained-handle target).
trait DirInstallAdapter {
    type Entry;

    /// Observe one child leaf without following it. `None` means absent.
    fn target_stat(&self, dir: &File, name: &OsStr) -> Result<Option<Self::Entry>, Error>;
    fn is_directory(&self, entry: &Self::Entry) -> bool;
    fn entry_identity(&self, entry: &Self::Entry) -> (u64, u64);
    /// No-follow open of a leaf as a real directory; refuses reparse points/special files.
    fn open_source_directory(&self, parent: &File, name: &OsStr) -> Result<File, Error>;
    /// Durably flush the staged tree rooted at `dir`, bounded and reparse-refusing.
    fn flush_tree(&self, dir: &File) -> Result<(), Error>;
    /// Commit: one rename onto a name that must be free.
    fn commit(
        &self,
        parent: &File,
        source_name: &OsStr,
        target_name: &OsStr,
        source: &mut Self::Entry,
    ) -> Result<(), Error>;
}

/// The one directory-install body for every OS. Both leaves are names under the one open `parent`,
/// so same-parent is structural. It owns the no-follow source kind check, the durable flush, the
/// immediate pre-commit revalidation, the platform commit and the durable parent sync. An existing
/// target, whatever its kind, is refused: nothing the user already has is replaced.
/// `expected_source` pins the staged leaf to an identity captured earlier. `committed` records
/// actual physical mutation independently of trusted acceptance. It can remain true for a hard
/// postcommit `Conflict`, and drives disarming of source-owner cleanup.
fn install_dir_at_driver<A: DirInstallAdapter>(
    adapter: &A,
    parent: &File,
    source_name: &OsStr,
    expected_source: (u64, u64),
    target_name: &OsStr,
    committed: &mut bool,
) -> Result<(), Error> {
    let target_taken = || Error::Conflict("directory target was created concurrently".into());
    let source_changed = || Error::Conflict("directory staging source changed concurrently".into());
    let mut source_entry = adapter
        .target_stat(parent, source_name)?
        .ok_or_else(|| Error::InvalidInput("directory staging source does not exist".into()))?;
    if adapter.entry_identity(&source_entry) != expected_source {
        return Err(source_changed());
    }
    if !adapter.is_directory(&source_entry) {
        return Err(Error::InvalidInput(
            "directory staging source must be a real directory".into(),
        ));
    }
    let source_dir = adapter.open_source_directory(parent, source_name)?;
    adapter.flush_tree(&source_dir)?;
    #[cfg(test)]
    inject_atomic_dir(AtomicDirFaultPoint::PreCommit)?;
    match adapter.target_stat(parent, source_name)? {
        Some(entry) if adapter.entry_identity(&entry) == expected_source => {}
        _ => return Err(source_changed()),
    }
    if adapter.target_stat(parent, target_name)?.is_some() {
        return Err(target_taken());
    }
    #[cfg(test)]
    inject_atomic_dir(AtomicDirFaultPoint::InstallRename)?;
    adapter
        .commit(parent, source_name, target_name, &mut source_entry)
        .map_err(|error| match error {
            Error::Io(ref cause) if cause.kind() == std::io::ErrorKind::AlreadyExists => {
                target_taken()
            }
            other => other,
        })?;
    *committed = true;
    if !matches!(entry_identity_at(parent, target_name, true),
        Ok(actual) if actual == expected_source)
    {
        return Err(Error::Conflict(
            "directory publication could not be confirmed".into(),
        ));
    }
    #[cfg(test)]
    if let Err(error) = inject_atomic_dir(AtomicDirFaultPoint::ParentSync) {
        log::warn!("directory installation parent sync failed: {error}");
        return Err(Error::CommittedDurabilityUncertain(
            crate::error::DurabilityStage::DirectoryInstall,
        ));
    }
    if let Err(error) = sync_file(parent) {
        log::warn!("directory installation parent sync failed: {error}");
        return Err(Error::CommittedDurabilityUncertain(
            crate::error::DurabilityStage::DirectoryInstall,
        ));
    }
    Ok(())
}

fn atomic_create_collision_error(is_regular: bool) -> Error {
    if is_regular {
        Error::Conflict(WORKSPACE_FILE_NAME_TAKEN.into())
    } else {
        Error::InvalidInput("target must be a regular file, not a link or special file".into())
    }
}

/// Only the forward workspace mutation boundary opts into name-taken guidance.
fn workspace_collision(error: Error) -> Error {
    match error {
        Error::Io(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            Error::Conflict(WORKSPACE_FILE_NAME_TAKEN.into())
        }
        other => other,
    }
}

pub(crate) fn create_workspace_directory_at(
    parent: &File,
    name: &OsStr,
) -> Result<AtomicFileOutcome, Error> {
    create_dir_at_committed(parent, name, NewEntryAccess::FolderDefault)
        .map_err(workspace_collision)
}

fn initial_atomic_target<A: AtomicReplaceAdapter>(
    adapter: &A,
    dir: &File,
    target: &OsStr,
    mode: AtomicFileMode,
) -> Result<Option<A::Target>, Error> {
    // Forward pairs refuse every occupied sidecar name through the no-replace publication.
    // Never open an unrelated destination object, including a directory or reparse point.
    if mode == AtomicFileMode::CreateWorkspaceSidecar {
        return Ok(None);
    }
    let result = adapter.target_stat(dir, target, mode);
    record_durability("target_stat:initial");
    match result? {
        Some(target) if !adapter.is_regular(&target) => Err(Error::InvalidInput(
            "target must be a regular file, not a link or special file".into(),
        )),
        Some(_) if mode == AtomicFileMode::Create => {
            Err(Error::Conflict(WORKSPACE_FILE_NAME_TAKEN.into()))
        }
        target => Ok(target),
    }
}

/// Early refusal only. The create driver's no-replace rename is the publication boundary.
pub(crate) fn ensure_atomic_create_available_at(parent: &File, leaf: &OsStr) -> Result<(), Error> {
    single_leaf(leaf)?;
    #[cfg(unix)]
    let adapter = unix::UnixAdapter;
    #[cfg(windows)]
    let adapter = win::WindowsAdapter;
    initial_atomic_target(&adapter, parent, leaf, AtomicFileMode::Create).map(|_| ())
}

fn replace_at_driver<A, F, P>(
    adapter: A,
    dir: File,
    target_name: OsString,
    mode: AtomicFileMode,
    access: NewEntryAccess,
    precommit: P,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    A: AtomicReplaceAdapter,
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    let target_name_ref = target_name.as_os_str();
    let original = initial_atomic_target(&adapter, &dir, target_name_ref, mode)?;

    #[cfg(any(test, feature = "test-support"))]
    inject_atomic_file(AtomicFileFaultPoint::TempfileCreate)?;
    let (temp_name, mut temp, final_access) =
        adapter.create_temp(&dir, original.as_ref(), access)?;

    if let Err(error) = adapter.before_write(&dir, &temp, original.as_ref()) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::Write) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    #[cfg(all(any(test, feature = "test-support"), windows))]
    if let Err(error) = inspect_test_atomic_temp(&temp) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    if let Err(error) = write_fn(&mut temp) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::Flush) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    let result = temp.flush().map_err(io);
    record_durability("temp.flush");
    if let Err(error) = result {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::PermissionCopy) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    let result = adapter.finalize_metadata(
        &dir,
        target_name_ref,
        &mut temp,
        original.as_ref(),
        final_access.as_ref(),
    );
    record_durability("temp.finalize_metadata");
    if let Err(error) = result {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::FileSync) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    let result = temp.sync_all().map_err(io);
    record_durability("temp.sync_all");
    if let Err(error) = result {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }

    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::PreCommitRevalidate) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::TargetStat) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    let current = if mode == AtomicFileMode::CreateWorkspaceSidecar {
        Ok(None)
    } else {
        adapter.target_stat(&dir, target_name_ref, mode)
    };
    record_durability("target_stat:revalidation");
    let current = match current {
        Ok(current) => current,
        Err(error) => {
            return Err(cleanup_with_adapter(
                &adapter, &dir, &temp_name, &mut temp, error,
            ))
        }
    };
    match (original.as_ref(), current) {
        (None, None) => {}
        (None, Some(actual)) => {
            return Err(cleanup_with_adapter(
                &adapter,
                &dir,
                &temp_name,
                &mut temp,
                if mode == AtomicFileMode::Create {
                    atomic_create_collision_error(adapter.is_regular(&actual))
                } else {
                    Error::Conflict("target was created concurrently".into())
                },
            ))
        }
        (Some(_), None) => {
            return Err(cleanup_with_adapter(
                &adapter,
                &dir,
                &temp_name,
                &mut temp,
                Error::Conflict("target was deleted concurrently".into()),
            ))
        }
        (Some(expected), Some(actual))
            if adapter.is_regular(&actual)
                && target_identity(&adapter, expected) == target_identity(&adapter, &actual) => {}
        (Some(_), Some(_)) => {
            return Err(cleanup_with_adapter(
                &adapter,
                &dir,
                &temp_name,
                &mut temp,
                Error::Conflict("target changed concurrently".into()),
            ))
        }
    }
    if let Err(error) = precommit() {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }

    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::TempMetadata) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    let fallback_metadata = match adapter.metadata(&temp) {
        Ok(metadata) => metadata,
        Err(error) => {
            return Err(cleanup_with_adapter(
                &adapter,
                &dir,
                &temp_name,
                &mut temp,
                io(error),
            ))
        }
    };
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::Rename) {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }
    let replacing = mode == AtomicFileMode::Replace && original.is_some();
    let rename = adapter.rename(
        &dir,
        &mut temp,
        &temp_name,
        target_name_ref,
        replacing,
        mode,
    );
    let rename = match rename {
        Ok(RenameOutcome::Committed) => Ok(()),
        Ok(RenameOutcome::RetryWithoutDestinationPin) => {
            if replacing {
                drop(original);
                adapter.rename_classic(&dir, &mut temp, &temp_name, target_name_ref, mode)
            } else {
                Err(Error::Conflict(
                    "rename retry requires a destination pin".into(),
                ))
            }
        }
        Err(error) => Err(error),
    };
    if let Err(error) = rename {
        return Err(cleanup_with_adapter(
            &adapter, &dir, &temp_name, &mut temp, error,
        ));
    }

    #[cfg(any(test, feature = "test-support"))]
    let metadata = match inject_atomic_file(AtomicFileFaultPoint::PostRenameMetadata) {
        Ok(()) => adapter.metadata(&temp),
        Err(Error::Io(error)) => Err(*error),
        Err(_) => unreachable!("atomic file injectors only produce I/O errors"),
    };
    #[cfg(not(any(test, feature = "test-support")))]
    let metadata = adapter.metadata(&temp);
    let metadata = match metadata {
        Ok(metadata) => metadata,
        Err(error) => {
            drop(temp);
            return Ok(AtomicInstalledFile {
                outcome: AtomicFileOutcome::CommittedDurabilityUncertain(error),
                identity: fallback_metadata.identity,
                ctime_nanos: fallback_metadata.ctime_nanos,
                modified_seconds: fallback_metadata.modified_seconds,
            });
        }
    };
    drop(temp);
    #[cfg(any(test, feature = "test-support"))]
    if let Err(error) = inject_atomic_file(AtomicFileFaultPoint::ParentSync) {
        let Error::Io(error) = error else {
            unreachable!("atomic file injectors only produce I/O errors")
        };
        return Ok(AtomicInstalledFile {
            outcome: AtomicFileOutcome::CommittedDurabilityUncertain(*error),
            identity: metadata.identity,
            ctime_nanos: metadata.ctime_nanos,
            modified_seconds: metadata.modified_seconds,
        });
    }
    let parent_sync = sync_file(&dir);
    record_durability("dir.sync_all");
    let outcome = match parent_sync {
        Ok(()) => AtomicFileOutcome::DurableCommit,
        Err(error) => AtomicFileOutcome::CommittedDurabilityUncertain(error),
    };
    Ok(AtomicInstalledFile {
        outcome,
        identity: metadata.identity,
        ctime_nanos: metadata.ctime_nanos,
        modified_seconds: metadata.modified_seconds,
    })
}

fn target_identity<A: AtomicReplaceAdapter>(adapter: &A, target: &A::Target) -> (u64, u64) {
    adapter.target_identity(target)
}

fn ensure_remove_tree_depth(depth: usize, maximum: usize) -> Result<(), Error> {
    if depth >= maximum {
        return Err(Error::ResourceLimit(format!(
            "directory cleanup exceeded {maximum} levels"
        )));
    }
    Ok(())
}

#[cfg(unix)]
mod unix {
    use super::*;
    use rustix::{
        fs::{self, AtFlags, Dir, FileType, Mode, OFlags},
        io::Errno,
    };
    #[cfg(target_os = "linux")]
    use std::io::Read;
    #[cfg(any(test, feature = "test-support", target_os = "linux"))]
    use std::os::unix::io::AsRawFd;
    use std::{
        ffi::OsStr,
        os::unix::{
            ffi::{OsStrExt, OsStringExt},
            fs::MetadataExt,
        },
        path::Component,
    };
    /// Directory levels `remove_tree_at` and `sync_tree` will descend before refusing.
    ///
    /// Each open level holds two descriptors (the level's `File` and the one `Dir` owns), so one
    /// walk keeps at most `2 * MAX_REMOVE_TREE_DEPTH + 1` descriptors. Directory buffers are
    /// heap-owned by `Dir`: rustix caps its Linux `getdents` buffer growth, and macOS libc grows
    /// its `DIR` buffer once to 8 KiB, except on union mounts, which the walker refuses.
    pub(crate) const MAX_REMOVE_TREE_DEPTH: usize = 64;
    /// Maximum accepted size of one `/proc/self/fdinfo` record.
    #[cfg(target_os = "linux")]
    const MAX_FDINFO_RECORD_BYTES: u64 = 4096;

    #[cfg(any(test, feature = "test-support"))]
    #[derive(Debug, Clone, Copy, PartialEq, Eq)]
    pub(crate) enum RemovalFaultPoint {
        BeforeTopOpen,
        BeforeChildStat,
        BeforeChildOpen,
        BeforeDirOpen,
        AfterDirectoryWalk,
        AfterEntryRemoved,
        ParentSync,
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) trait RemovalInjector {
        fn inject(&self, _: RemovalFaultPoint) -> std::io::Result<Option<u64>> {
            Ok(None)
        }

        /// Supplies the inode number a directory read reports for one entry.
        fn directory_entry_ino(&self, actual: u64) -> u64 {
            actual
        }

        /// Supplies raw `statx` attribute-mask and attribute bits to the production decision.
        #[cfg(target_os = "linux")]
        fn statx_mount_attributes(
            &self,
            _: std::os::fd::RawFd,
        ) -> Option<std::io::Result<(u64, u64)>> {
            None
        }

        /// Supplies a raw fdinfo record to the production bounded parser.
        #[cfg(target_os = "linux")]
        fn fdinfo_record(&self, _: std::os::fd::RawFd) -> Option<std::io::Result<Vec<u8>>> {
            None
        }

        /// Supplies the raw mount-point buffer used by non-Linux mount evidence.
        #[cfg(not(target_os = "linux"))]
        fn mount_path_buffer(
            &self,
            _: std::os::fd::RawFd,
        ) -> Option<std::io::Result<Vec<libc::c_char>>> {
            None
        }

        /// Supplies the filesystem flags used by the non-Linux directory-walk bound.
        #[cfg(not(target_os = "linux"))]
        fn mount_flags(&self, _: std::os::fd::RawFd) -> Option<std::io::Result<u32>> {
            None
        }
    }

    #[cfg(test)]
    pub(crate) struct RemovalFault(pub(crate) RemovalFaultPoint);

    #[cfg(test)]
    impl RemovalInjector for RemovalFault {
        fn inject(&self, point: RemovalFaultPoint) -> std::io::Result<Option<u64>> {
            if point == self.0 {
                return Err(std::io::Error::other(
                    r"/private/removal C:\private\removal: injected removal failure",
                ));
            }
            Ok(None)
        }
    }

    #[cfg(any(test, feature = "test-support"))]
    std::thread_local! {
        static TEST_REMOVAL_INJECTOR: std::cell::RefCell<
            Option<Arc<dyn RemovalInjector + Send + Sync>>,
        > = const { std::cell::RefCell::new(None) };
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn set_test_removal_injector(
        injector: Option<Arc<dyn RemovalInjector + Send + Sync>>,
    ) {
        TEST_REMOVAL_INJECTOR.with(|current| *current.borrow_mut() = injector);
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(crate) fn current_test_removal_injector() -> Option<Arc<dyn RemovalInjector + Send + Sync>>
    {
        TEST_REMOVAL_INJECTOR.with(|current| current.borrow().clone())
    }

    #[cfg(test)]
    pub(crate) struct TestRemovalInjectorGuard(Option<Arc<dyn RemovalInjector + Send + Sync>>);

    #[cfg(test)]
    impl Drop for TestRemovalInjectorGuard {
        fn drop(&mut self) {
            let previous = self.0.take();
            set_test_removal_injector(previous);
        }
    }

    #[cfg(test)]
    pub(crate) fn scoped_test_removal_injector(
        injector: Arc<dyn RemovalInjector + Send + Sync>,
    ) -> TestRemovalInjectorGuard {
        let previous = current_test_removal_injector();
        set_test_removal_injector(Some(injector));
        TestRemovalInjectorGuard(previous)
    }

    #[cfg(any(test, feature = "test-support"))]
    pub(super) fn inject_removal(point: RemovalFaultPoint) -> Result<Option<u64>, Error> {
        current_test_removal_injector()
            .map_or(Ok(None), |injector| injector.inject(point).map_err(io))
    }

    trait RawDevice {
        fn canonical(self) -> u64;
    }

    impl RawDevice for i32 {
        fn canonical(self) -> u64 {
            self as u64
        }
    }

    impl RawDevice for u64 {
        fn canonical(self) -> u64 {
            self
        }
    }

    fn identity_from_parts<D: RawDevice>(dev: D, ino: u64) -> (u64, u64) {
        crate::infra::volume_numbers::stable_identity(dev.canonical(), ino)
    }

    pub(crate) fn metadata_identity(metadata: &std::fs::Metadata) -> (u64, u64) {
        use std::os::unix::fs::MetadataExt;
        identity_from_parts(metadata.dev(), metadata.ino())
    }

    pub(crate) fn raw_stat_identity(stat: &rustix::fs::Stat) -> (u64, u64) {
        identity_from_parts(stat.st_dev, stat.st_ino)
    }

    pub(crate) fn raw_libc_stat_identity(stat: &libc::stat) -> (u64, u64) {
        identity_from_parts(stat.st_dev, stat.st_ino)
    }

    fn directory_removed_error() -> Error {
        Error::Io(Box::new(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "directory was removed during enumeration",
        )))
    }

    pub(super) fn ensure_directory_not_removed(dir: &File) -> Result<(), Error> {
        #[cfg(not(target_os = "macos"))]
        {
            let directory_stat = fs::fstat(dir).map_err(|error| io(error.into()))?;
            if directory_stat.st_nlink == 0 {
                return Err(directory_removed_error());
            }
        }
        #[cfg(target_os = "macos")]
        {
            use std::os::unix::ffi::OsStrExt;

            let path = fs::getpath(dir).map_err(|error| {
                if matches!(error, Errno::NOENT | Errno::NOTDIR) {
                    directory_removed_error()
                } else {
                    io(error.into())
                }
            })?;
            if !super::held_matches_path(dir, Path::new(OsStr::from_bytes(path.as_bytes())))? {
                return Err(directory_removed_error());
            }
        }
        Ok(())
    }

    pub(crate) fn raw_mode_from(mode: u32) -> Result<rustix::fs::RawMode, Error> {
        rustix::fs::RawMode::try_from(mode)
            .map_err(|_| Error::InvalidInput("file mode does not fit this platform".into()))
    }

    #[cfg(any(test, not(target_os = "linux")))]
    pub(super) fn mount_path_from_buffer(buffer: &[libc::c_char]) -> Result<Vec<u8>, Error> {
        let end = buffer.iter().position(|byte| *byte == 0).ok_or_else(|| {
            Error::InvalidInput("directory cleanup cannot establish mount path".into())
        })?;
        if end == 0 {
            return Err(Error::InvalidInput(
                "directory cleanup cannot establish mount path".into(),
            ));
        }
        Ok(buffer[..end].iter().map(|byte| *byte as u8).collect())
    }

    #[cfg(any(test, not(target_os = "linux")))]
    pub(super) fn mount_crossing_from(
        parent: Result<Vec<u8>, Error>,
        child: Result<Vec<u8>, Error>,
    ) -> Result<bool, Error> {
        let parent = parent?;
        let child = child?;
        Ok(parent != child)
    }

    #[cfg(any(test, not(target_os = "linux")))]
    pub(super) fn union_mount_refusal(f_flags: u32, union_flag: u32) -> Result<(), Error> {
        if f_flags & union_flag != 0 {
            return Err(Error::InvalidInput(
                "directory walks refuse union mounts".into(),
            ));
        }
        Ok(())
    }

    #[cfg(not(target_os = "linux"))]
    fn mount_path_evidence(file: &File) -> Result<Vec<u8>, Error> {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(buffer) = current_test_removal_injector()
            .and_then(|injector| injector.mount_path_buffer(file.as_raw_fd()))
        {
            return mount_path_from_buffer(&buffer.map_err(io)?);
        }
        let stat = fs::fstatfs(file).map_err(|error| io(error.into()))?;
        mount_path_from_buffer(&stat.f_mntonname)
    }

    #[cfg(not(target_os = "linux"))]
    fn mount_flags(file: &File) -> Result<u32, Error> {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(flags) = current_test_removal_injector()
            .and_then(|injector| injector.mount_flags(file.as_raw_fd()))
        {
            return flags.map_err(io);
        }
        let stat = fs::fstatfs(file).map_err(|error| io(error.into()))?;
        Ok(stat.f_flags)
    }

    #[cfg(not(target_os = "linux"))]
    fn refuse_union_mount(file: &File) -> Result<(), Error> {
        union_mount_refusal(mount_flags(file)?, libc::MNT_UNION as u32)
    }

    pub(super) fn walk_directory(
        dir: &File,
        mut visit: impl FnMut(&[u8], u64, fs::FileType) -> Result<(), Error>,
    ) -> Result<(), Error> {
        #[cfg(not(target_os = "linux"))]
        refuse_union_mount(dir)?;
        #[cfg(any(test, feature = "test-support"))]
        inject_removal(RemovalFaultPoint::BeforeDirOpen)?;
        let opened = fs::openat(
            dir,
            ".",
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|error| io(error.into()))?;
        let mut entries = Dir::new(opened).map_err(|error| io(error.into()))?;
        while let Some(entry) = entries.read() {
            let entry = entry.map_err(|error| io(error.into()))?;
            let bytes = entry.file_name().to_bytes();
            if bytes != b"." && bytes != b".." {
                let ino = entry.ino();
                #[cfg(any(test, feature = "test-support"))]
                let ino = current_test_removal_injector()
                    .map_or(ino, |injector| injector.directory_entry_ino(ino));
                visit(bytes, ino, entry.file_type())?;
            }
        }
        #[cfg(any(test, feature = "test-support"))]
        inject_removal(RemovalFaultPoint::AfterDirectoryWalk)?;
        Ok(())
    }

    #[cfg(test)]
    mod identity_tests {
        use super::{
            identity_from_parts, raw_libc_stat_identity, raw_mode_from, raw_stat_identity,
        };
        use crate::infra::blocking::source_scan::{
            braced_body, normalise, rust_source_paths, Literals,
        };

        #[cfg(target_os = "macos")]
        use crate::error::Error;
        use rustix::fs::fstat;

        #[test]
        fn identity_from_parts_canonicalises_signed_and_unsigned_devices() {
            assert_eq!(identity_from_parts(-1_i32, 7), (u64::MAX, 7));
            assert_eq!(identity_from_parts(i32::MIN, 7), (i32::MIN as u64, 7));
            assert_eq!(identity_from_parts(u64::MAX, 7), (u64::MAX, 7));
        }

        #[test]
        fn raw_stat_identity_matches_file_metadata() {
            use std::os::unix::fs::MetadataExt;
            let temp = tempfile::tempdir().expect("tempdir");
            let path = temp.path().join("file");
            std::fs::write(&path, b"file").expect("file");
            let file = std::fs::File::open(&path).expect("open file");
            let stat = fstat(&file).expect("fstat");
            let metadata = file.metadata().expect("metadata");
            assert_eq!(raw_stat_identity(&stat), (metadata.dev(), metadata.ino()));
        }

        #[test]
        fn raw_libc_stat_identity_matches_file_metadata() {
            use std::os::fd::AsRawFd;
            use std::os::unix::fs::MetadataExt;

            let temp = tempfile::tempdir().expect("tempdir");
            let path = temp.path().join("libc-stat-file");
            std::fs::write(&path, b"file").expect("file");
            let file = std::fs::File::open(&path).expect("open file");
            let mut stat = std::mem::MaybeUninit::<libc::stat>::uninit();
            assert_eq!(
                unsafe { libc::fstat(file.as_raw_fd(), stat.as_mut_ptr()) },
                0
            );
            let stat = unsafe { stat.assume_init() };
            let metadata = file.metadata().expect("metadata");
            assert_eq!(
                raw_libc_stat_identity(&stat),
                (metadata.dev(), metadata.ino())
            );
        }

        #[test]
        fn raw_stat_identity_body_is_the_plain_call() {
            let source = include_str!("fs.rs");
            let body = braced_body(source, "pub(crate) fn raw_stat_identity(");
            let compact: String = normalise(&source[body], Literals::Blank)
                .chars()
                .filter(|character| !character.is_whitespace())
                .collect();
            let expected = ["{identity_from_parts(stat.st", "_dev,stat.st_ino)}"].concat();
            assert_eq!(compact, expected);
        }

        #[test]
        fn raw_libc_stat_identity_body_is_the_plain_call() {
            let source = include_str!("fs.rs");
            let body = braced_body(source, "pub(crate) fn raw_libc_stat_identity(");
            let compact: String = normalise(&source[body], Literals::Blank)
                .chars()
                .filter(|character| !character.is_whitespace())
                .collect();
            let expected = ["{identity_from_parts(stat.st", "_dev,stat.st_ino)}"].concat();
            assert_eq!(compact, expected);
        }

        #[test]
        fn raw_mode_from_accepts_platform_mode() {
            assert_eq!(raw_mode_from(0o100_644).expect("mode"), 0o100_644);
        }

        #[cfg(target_os = "macos")]
        #[test]
        fn macos_port_raw_mode_rejects_wide_mode() {
            for mode in [0x1_0000, u32::MAX] {
                assert!(matches!(raw_mode_from(mode), Err(Error::InvalidInput(_))));
            }
        }

        #[test]
        fn raw_device_is_read_once() {
            let files = rust_source_paths();
            let needle = ["st", "_dev"].concat();
            let mut occurrences = Vec::new();
            for file in files {
                let source = std::fs::read_to_string(&file).expect("Rust source");
                let normalised = normalise(&source, Literals::Blank);
                for (offset, _) in normalised.match_indices(&needle) {
                    let line = source[..offset]
                        .bytes()
                        .filter(|byte| *byte == b'\n')
                        .count()
                        + 1;
                    occurrences.push(format!("{}:{line}", file.display()));
                }
            }
            assert_eq!(
                occurrences.len(),
                2,
                "raw device occurrences: {occurrences:?}"
            );
            let fs_source = include_str!("fs.rs");
            let normalised = normalise(fs_source, Literals::Blank);
            let offsets: Vec<_> = normalised
                .match_indices(&needle)
                .map(|(offset, _)| offset)
                .collect();
            for helper in ["raw_stat_identity", "raw_libc_stat_identity"] {
                let body = braced_body(fs_source, &format!("pub(crate) fn {helper}("));
                let in_body: Vec<_> = offsets
                    .iter()
                    .copied()
                    .filter(|offset| body.contains(offset))
                    .collect();
                assert_eq!(
                    in_body.len(),
                    1,
                    "raw device access must occur exactly once inside {helper}"
                );
            }
            assert_eq!(
                offsets.len(),
                offsets
                    .iter()
                    .filter(|offset| {
                        ["raw_stat_identity", "raw_libc_stat_identity"]
                            .iter()
                            .any(|helper| {
                                braced_body(fs_source, &format!("pub(crate) fn {helper}("))
                                    .contains(offset)
                            })
                    })
                    .count(),
                "raw device access is outside the identity helpers"
            );
        }

        /// An identity built beside `metadata_identity` would carry the raw device number and
        /// differ from every other identity of a volume that was renumbered.
        #[test]
        fn metadata_device_numbers_become_identities_in_one_place() {
            use crate::infra::blocking::source_scan::production_region;

            let source_root = std::path::PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/src"));
            let files = rust_source_paths();
            let needle = [".d", "ev()"].concat();
            let mut found = std::collections::BTreeMap::new();
            for file in files {
                let relative = file.strip_prefix(&source_root).expect("source path");
                let relative = relative.to_string_lossy().replace('\\', "/");
                if relative.ends_with("tests.rs") {
                    continue;
                }
                let source = std::fs::read_to_string(&file).expect("Rust source");
                let source = normalise(&production_region(&source), Literals::Blank);
                let count = source.matches(&needle).count();
                if count > 0 {
                    found.insert(relative, count);
                }
            }
            // `infra/fs.rs`: the helper, and a comparison of two raw numbers inside one call.
            // `infra/volume_numbers/linux.rs`: the raw number of a btrfs mount point, a key to translate.
            // `infra/path_authority/creation.rs`: the key to ask what filesystem a file is on.
            assert_eq!(
                found,
                std::collections::BTreeMap::from([
                    ("infra/fs.rs".to_owned(), 3),
                    ("infra/path_authority/creation.rs".to_owned(), 1),
                    ("infra/volume_numbers/linux.rs".to_owned(), 1),
                ])
            );
        }
    }

    #[cfg(target_os = "linux")]
    pub(super) fn parse_fdinfo_mount_id(record: &[u8]) -> Result<u64, Error> {
        if record.len() > MAX_FDINFO_RECORD_BYTES as usize {
            return Err(Error::InvalidInput(
                "directory cleanup cannot establish mount identity: fdinfo record is oversized"
                    .into(),
            ));
        }
        let mut mount_id = None;
        for line in record.split(|byte| *byte == b'\n') {
            let Some(value) = line.strip_prefix(b"mnt_id:") else {
                continue;
            };
            if mount_id.is_some() {
                return Err(Error::InvalidInput(
                    "directory cleanup cannot establish mount identity: duplicate fdinfo mnt_id"
                        .into(),
                ));
            }
            let value = value
                .strip_prefix(b"\t")
                .or_else(|| value.strip_prefix(b" "))
                .ok_or_else(|| {
                    Error::InvalidInput(
                        "directory cleanup cannot establish mount identity: malformed fdinfo mnt_id"
                            .into(),
                    )
                })?;
            if value.is_empty() || !value.iter().all(u8::is_ascii_digit) {
                return Err(Error::InvalidInput(
                    "directory cleanup cannot establish mount identity: malformed fdinfo mnt_id"
                        .into(),
                ));
            }
            let parsed = std::str::from_utf8(value)
                .ok()
                .and_then(|digits| digits.parse::<u64>().ok())
                .ok_or_else(|| {
                    Error::InvalidInput(
                        "directory cleanup cannot establish mount identity: malformed fdinfo mnt_id"
                            .into(),
                    )
                })?;
            mount_id = Some(parsed);
        }
        mount_id.ok_or_else(|| {
            Error::InvalidInput(
                "directory cleanup cannot establish mount identity: fdinfo mnt_id is missing"
                    .into(),
            )
        })
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn read_fdinfo_mount_id(file: &File) -> Result<u64, Error> {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(record) = current_test_removal_injector()
            .and_then(|injector| injector.fdinfo_record(file.as_raw_fd()))
        {
            return parse_fdinfo_mount_id(&record.map_err(io)?);
        }
        let path = format!("/proc/self/fdinfo/{}", file.as_raw_fd());
        let mut record = Vec::with_capacity(MAX_FDINFO_RECORD_BYTES as usize + 1);
        File::open(path)
            .map_err(io)?
            .take(MAX_FDINFO_RECORD_BYTES + 1)
            .read_to_end(&mut record)
            .map_err(io)?;
        parse_fdinfo_mount_id(&record)
    }

    #[cfg(target_os = "linux")]
    fn statx_mount_attributes(file: &File) -> Result<(u64, u64), Error> {
        #[cfg(any(test, feature = "test-support"))]
        if let Some(attributes) = current_test_removal_injector()
            .and_then(|injector| injector.statx_mount_attributes(file.as_raw_fd()))
        {
            return attributes.map_err(io);
        }
        fs::statx(
            file,
            "",
            AtFlags::EMPTY_PATH | AtFlags::NO_AUTOMOUNT,
            fs::StatxFlags::empty(),
        )
        .map(|statx| {
            (
                statx.stx_attributes_mask.bits(),
                statx.stx_attributes.bits(),
            )
        })
        .map_err(|error| io(error.into()))
    }

    #[cfg(target_os = "linux")]
    pub(super) fn mount_crossing(parent: &File, child: &File) -> Result<bool, Error> {
        let mount_root = fs::StatxAttributes::MOUNT_ROOT.bits();
        match statx_mount_attributes(child) {
            Ok((mask, attributes)) if mask & mount_root != 0 => {
                return Ok(attributes & mount_root != 0);
            }
            Ok(_) => {}
            Err(Error::Io(error)) if error.raw_os_error() == Some(Errno::NOSYS.raw_os_error()) => {}
            Err(error) => return Err(error),
        }
        Ok(read_fdinfo_mount_id(parent)? != read_fdinfo_mount_id(child)?)
    }

    #[cfg(not(target_os = "linux"))]
    pub(super) fn mount_crossing(parent: &File, child: &File) -> Result<bool, Error> {
        mount_crossing_from(mount_path_evidence(parent), mount_path_evidence(child))
    }

    fn name(path: &Path) -> Result<&OsStr, Error> {
        path.file_name()
            .filter(|n| !n.as_bytes().is_empty())
            .ok_or_else(|| Error::InvalidInput("target must name a file".into()))
    }
    fn parent(path: &Path) -> &Path {
        path.parent().unwrap_or_else(|| Path::new("."))
    }
    pub(super) fn open_dir_no_follow(path: &Path) -> Result<File, Error> {
        let initial = if path.is_absolute() {
            Path::new("/")
        } else {
            Path::new(".")
        };
        let mut dir = fs::openat(
            fs::CWD,
            initial,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map(File::from)
        .map_err(|e| io(e.into()))?;
        for component in path.components() {
            match component {
                Component::RootDir | Component::CurDir => {}
                Component::Normal(component) => {
                    dir = fs::openat(
                        &dir,
                        component,
                        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                        Mode::empty(),
                    )
                    .map(File::from)
                    .map_err(|e| io(e.into()))?
                }
                Component::ParentDir | Component::Prefix(_) => {
                    return Err(Error::InvalidInput(
                        "parent path may not contain traversal components".into(),
                    ))
                }
            }
        }
        Ok(dir)
    }
    pub(super) fn open_parent(path: &Path) -> Result<File, Error> {
        open_dir_no_follow(parent(path))
    }
    fn missing(error: &rustix::io::Errno) -> bool {
        *error == Errno::NOENT
    }
    fn target_stat(dir: &File, target: &OsStr) -> Result<Option<fs::Stat>, Error> {
        match fs::statat(dir, target, AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => Ok(Some(stat)),
            Err(error) if missing(&error) => Ok(None),
            Err(error) => Err(io(error.into())),
        }
    }
    fn regular(stat: &fs::Stat) -> bool {
        FileType::from_raw_mode(stat.st_mode) == FileType::RegularFile
    }
    fn same_inode(left: &fs::Stat, right: &fs::Stat) -> bool {
        raw_stat_identity(left) == raw_stat_identity(right)
    }
    fn temp_name() -> std::ffi::OsString {
        #[cfg(test)]
        if let Some(name) = TEST_TEMP_NAMES.with(|names| names.borrow_mut().pop()) {
            return name;
        }
        format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into()
    }
    #[cfg(test)]
    std::thread_local! {
        static TEST_TEMP_NAMES: std::cell::RefCell<Vec<std::ffi::OsString>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }
    #[cfg(test)]
    pub(super) struct TestTempNamesGuard(Vec<std::ffi::OsString>);
    #[cfg(test)]
    impl Drop for TestTempNamesGuard {
        fn drop(&mut self) {
            let previous = std::mem::take(&mut self.0);
            TEST_TEMP_NAMES.with(|names| *names.borrow_mut() = previous);
        }
    }
    #[cfg(test)]
    pub(super) fn scoped_test_temp_names(names: Vec<std::ffi::OsString>) -> TestTempNamesGuard {
        let previous = TEST_TEMP_NAMES.with(|current| current.replace(names));
        TestTempNamesGuard(previous)
    }
    fn cleanup(dir: &File, temp: &OsStr, primary: Error) -> Error {
        #[cfg(any(test, feature = "test-support"))]
        let injected = inject_atomic_file(AtomicFileFaultPoint::Cleanup).err();
        #[cfg(not(any(test, feature = "test-support")))]
        let injected: Option<Error> = None;
        let unlink = fs::unlinkat(dir, temp, AtFlags::empty())
            .err()
            .map(|error| io(error.into()));
        match injected.or(unlink) {
            None => primary,
            Some(cleanup) => operation_and_cleanup_error(temp, primary, cleanup),
        }
    }

    /// Returns the mode a new entry was created with, after taking its group and other
    /// permissions away until it is published. The kernel derives that mode from the umask, or from the
    /// folder's default ACL, whose entries a later `fchmod` to the same mode restores. The entry
    /// is still empty here, so a reader that opened it before the change has seen nothing.
    pub(super) fn take_created_mode(entry: impl std::os::fd::AsFd) -> Result<fs::RawMode, Error> {
        let created = fs::fstat(&entry).map_err(|error| io(error.into()))?.st_mode & 0o7777;
        super::set_mode_where_supported(entry, created & !0o077)?;
        Ok(created)
    }

    /// The POSIX access list, which Linux exposes as an attribute. Its mask is the group part of
    /// the mode, so the `fchmod` that follows leaves a copied list unchanged.
    #[cfg(target_os = "linux")]
    const ACCESS_LIST_ATTRIBUTE: &[u8] = b"system.posix_acl_access";
    const ATTRIBUTE_BUFFER_BYTES: usize = 4 * 1024;
    /// Linux allows 64 KiB for one attribute. macOS has no small limit, so a larger one is left.
    pub(super) const MAX_ATTRIBUTE_BYTES: usize = 1024 * 1024;

    /// Gives the temporary what the file it replaces carries beside content and mode: the group,
    /// the user's attributes (file tags), on Linux the access list and on macOS the creation
    /// date. A volume or a missing right can refuse each of them. That never fails the save.
    fn keep_replaced_metadata(dir: &File, target: &OsStr, original: &fs::Stat, temp: &OwnedFile) {
        if let Err(error) = keep_group(original, temp) {
            log::debug!("a saved file could not keep its group: {error}");
        }
        let replaced = match super::open_regular_at(dir, target, RegularFileAccess::ReadOnly) {
            Ok(replaced) if replaced.identity() == raw_stat_identity(original) => replaced,
            // The revalidation before the rename reports the changed target.
            Ok(_) => return,
            Err(error) => {
                log::debug!("a saved file could not keep its attributes: {error}");
                return;
            }
        };
        keep_attributes(&replaced, temp);
        #[cfg(target_os = "linux")]
        if let Err(error) = keep_access_list(&replaced, temp) {
            log::debug!("a saved file could not keep its access list: {error}");
        }
        #[cfg(target_os = "macos")]
        if let Err(error) = keep_creation_date(&replaced, temp) {
            log::debug!("a saved file could not keep its creation date: {error}");
        }
    }

    fn keep_group(original: &fs::Stat, temp: &OwnedFile) -> Result<(), rustix::io::Errno> {
        if fs::fstat(temp)?.st_gid == original.st_gid {
            return Ok(());
        }
        fs::fchown(temp, None, Some(fs::Gid::from_raw(original.st_gid)))
    }

    pub(super) fn is_kept_attribute(name: &[u8]) -> bool {
        #[cfg(target_os = "linux")]
        return name.starts_with(b"user.");
        // Studio wrote the new content itself, so the mark of a downloaded file ends here.
        #[cfg(target_os = "macos")]
        return name != b"com.apple.quarantine";
    }

    fn keep_attributes(replaced: &OwnedFile, temp: &OwnedFile) {
        let names = match read_attribute_bytes(|buffer| fs::flistxattr(replaced, buffer)) {
            Ok(names) => names,
            Err(error) => {
                log::debug!("the attributes of a replaced file could not be listed: {error}");
                return;
            }
        };
        for name in names
            .split(|byte| *byte == 0)
            .filter(|name| !name.is_empty() && is_kept_attribute(name))
        {
            let copied = read_attribute_bytes(|buffer| fs::fgetxattr(replaced, name, buffer))
                .and_then(|value| fs::fsetxattr(temp, name, &value, fs::XattrFlags::empty()));
            if let Err(error) = copied {
                log::debug!("a saved file could not keep one attribute: {error}");
            }
        }
    }

    /// A replaced file without a list must not get the one the temporary inherited from the
    /// folder's default list: it would admit users the file did not admit.
    #[cfg(target_os = "linux")]
    fn keep_access_list(replaced: &OwnedFile, temp: &OwnedFile) -> Result<(), rustix::io::Errno> {
        use rustix::io::Errno;
        match read_attribute_bytes(|buffer| fs::fgetxattr(replaced, ACCESS_LIST_ATTRIBUTE, buffer))
        {
            Ok(list) => fs::fsetxattr(temp, ACCESS_LIST_ATTRIBUTE, &list, fs::XattrFlags::empty()),
            Err(Errno::NODATA) => match fs::fremovexattr(temp, ACCESS_LIST_ATTRIBUTE) {
                Err(Errno::NODATA) => Ok(()),
                removed => removed,
            },
            Err(error) => Err(error),
        }
    }

    #[cfg(target_os = "macos")]
    fn keep_creation_date(replaced: &OwnedFile, temp: &OwnedFile) -> std::io::Result<()> {
        use std::os::macos::fs::FileTimesExt;
        let created = replaced.metadata()?.created()?;
        temp.set_times(std::fs::FileTimes::new().set_created(created))
    }

    /// Reads one attribute, or the list of names, into a buffer that grows up to
    /// [`MAX_ATTRIBUTE_BYTES`]. A full buffer counts as too small, because macOS returns the
    /// first part of a resource fork instead of an error.
    pub(super) fn read_attribute_bytes(
        read: impl Fn(&mut [u8]) -> Result<usize, rustix::io::Errno>,
    ) -> Result<Vec<u8>, rustix::io::Errno> {
        let mut buffer = vec![0; ATTRIBUTE_BUFFER_BYTES];
        loop {
            match read(&mut buffer) {
                Ok(length) if length < buffer.len() => {
                    buffer.truncate(length);
                    return Ok(buffer);
                }
                Ok(_) | Err(rustix::io::Errno::RANGE) if buffer.len() < MAX_ATTRIBUTE_BYTES => {
                    buffer.resize(buffer.len() * 4, 0);
                }
                Ok(_) => return Err(rustix::io::Errno::RANGE),
                Err(error) => return Err(error),
            }
        }
    }

    pub(super) struct UnixAdapter;

    impl AtomicReplaceAdapter for UnixAdapter {
        type Target = fs::Stat;
        type Access = fs::RawMode;

        fn target_stat(
            &self,
            dir: &File,
            target: &OsStr,
            _mode: AtomicFileMode,
        ) -> Result<Option<Self::Target>, Error> {
            target_stat(dir, target)
        }

        fn is_regular(&self, target: &Self::Target) -> bool {
            regular(target)
        }

        fn target_identity(&self, target: &Self::Target) -> (u64, u64) {
            raw_stat_identity(target)
        }

        fn create_temp(
            &self,
            dir: &File,
            original: Option<&Self::Target>,
            access: NewEntryAccess,
        ) -> Result<(OsString, OwnedFile, Option<Self::Access>), Error> {
            // Only a new file takes `access`; a replacement takes the original's mode.
            let access = if original.is_some() {
                NewEntryAccess::Private
            } else {
                access
            };
            let sibling_mode = match access {
                NewEntryAccess::LikeSibling(sibling) => target_stat(dir, sibling)?
                    .map(|stat| (stat.st_mode & 0o666) | NewEntryAccess::Private.file_mode()),
                NewEntryAccess::Private | NewEntryAccess::FolderDefault => None,
            };
            let (candidate, file) = (0..16)
                .find_map(|_| {
                    let candidate = temp_name();
                    match crate::infra::inode_ownership::create_temp_at_mode(
                        dir,
                        &candidate,
                        OFlags::WRONLY,
                        Mode::from_raw_mode(access.file_mode()),
                    ) {
                        Ok(file) => Some(Ok((candidate, file))),
                        Err(Error::Io(error)) if error.raw_os_error() == Some(libc::EEXIST) => None,
                        Err(error) => Some(Err(error)),
                    }
                })
                .transpose()?
                .ok_or_else(|| {
                    Error::Conflict(
                        "could not allocate a unique private temporary file after 16 attempts"
                            .into(),
                    )
                })?;
            let final_access = match access {
                NewEntryAccess::Private | NewEntryAccess::LikeSibling(_) => sibling_mode,
                NewEntryAccess::FolderDefault => match take_created_mode(&file) {
                    Ok(folder_mode) => Some(folder_mode),
                    Err(error) => return Err(cleanup(dir, &candidate, error)),
                },
            };
            // Hold a non-blocking exclusive advisory lock on the writer's descriptor so a
            // concurrent crash-orphan sweep recognises live writers across processes. Any lock
            // failure proceeds unlocked because the sweep never removes a temp it cannot lock.
            #[cfg(test)]
            let lock_result = if WRITER_TEMP_LOCK_FAILURE_INJECTED.with(std::cell::Cell::get) {
                Err(AdvisoryLockError::Io(std::io::Error::from_raw_os_error(
                    libc::EOPNOTSUPP,
                )))
            } else {
                lock_advisory_file(&file, AdvisoryLockMode::NonBlocking)
            };
            #[cfg(not(test))]
            let lock_result = lock_advisory_file(&file, AdvisoryLockMode::NonBlocking);
            if let Err(error) = lock_result {
                log::debug!(
                    "atomic temp advisory lock skipped on unix writer: {}",
                    error.into_io_error()
                );
            }
            Ok((candidate, file, final_access))
        }

        fn before_write(
            &self,
            _dir: &File,
            _temp: &OwnedFile,
            _original: Option<&Self::Target>,
        ) -> Result<(), Error> {
            Ok(())
        }

        fn finalize_metadata(
            &self,
            dir: &File,
            target: &OsStr,
            temp: &mut OwnedFile,
            original: Option<&Self::Target>,
            access: Option<&Self::Access>,
        ) -> Result<(), Error> {
            let final_mode = match original {
                Some(original) => {
                    keep_replaced_metadata(dir, target, original, temp);
                    original.st_mode & 0o7777
                }
                None => access
                    .copied()
                    .unwrap_or(NewEntryAccess::Private.file_mode()),
            };
            // Last: a change of group clears bits of the mode, and the mode may take away the
            // write access that setting an attribute needs.
            set_mode_where_supported(&*temp, final_mode)
        }

        fn rename(
            &self,
            dir: &File,
            _temp: &mut OwnedFile,
            temp_name: &OsStr,
            target: &OsStr,
            replace: bool,
            mode: AtomicFileMode,
        ) -> Result<RenameOutcome, Error> {
            if replace {
                fs::renameat(dir, temp_name, dir, target).map_err(|error| io(error.into()))
            } else {
                rename_noreplace_at(dir, temp_name, dir, target).map_err(|error| {
                    if mode == AtomicFileMode::CreateWorkspaceSidecar {
                        return workspace_collision(io(error.into()));
                    }
                    if mode == AtomicFileMode::Create && error == rustix::io::Errno::EXIST {
                        match self.target_stat(dir, target, mode) {
                            Ok(Some(actual)) => {
                                atomic_create_collision_error(self.is_regular(&actual))
                            }
                            Ok(None) => io(error.into()),
                            Err(error) => error,
                        }
                    } else {
                        io(error.into())
                    }
                })
            }
            .map(|()| RenameOutcome::Committed)
        }

        fn rename_classic(
            &self,
            dir: &File,
            temp: &mut OwnedFile,
            temp_name: &OsStr,
            target: &OsStr,
            mode: AtomicFileMode,
        ) -> Result<(), Error> {
            self.rename(dir, temp, temp_name, target, true, mode)
                .map(|_| ())
        }

        fn metadata(&self, temp: &OwnedFile) -> Result<TempMetadata, std::io::Error> {
            let stat = fs::fstat(temp)
                .map_err(|error| std::io::Error::from_raw_os_error(error.raw_os_error()))?;
            record_durability("temp.metadata");
            Ok(TempMetadata {
                identity: raw_stat_identity(&stat),
                ctime_nanos: i128::from(stat.st_ctime) * 1_000_000_000
                    + i128::from(stat.st_ctime_nsec),
                modified_seconds: stat.st_mtime,
            })
        }

        fn cleanup(
            &self,
            dir: &File,
            temp_name: &OsStr,
            _temp: &mut OwnedFile,
            primary: Error,
        ) -> Error {
            cleanup(dir, temp_name, primary)
        }
    }

    pub(super) fn replace<F, P>(
        target: &Path,
        precommit: P,
        write_fn: F,
    ) -> Result<AtomicInstalledFile, Error>
    where
        F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
        P: FnOnce() -> Result<(), Error>,
    {
        #[cfg(any(test, feature = "test-support"))]
        inject_atomic_file(AtomicFileFaultPoint::ParentOpen)?;
        let dir = open_parent(target)?;
        let dir_identity = dir.metadata().map_err(io)?;
        let logical_parent = parent(target).to_path_buf();
        let target_name = name(target)?.to_os_string();
        replace_at_driver(
            UnixAdapter,
            dir,
            target_name,
            AtomicFileMode::Replace,
            NewEntryAccess::Private,
            move || {
                let current = open_dir_no_follow(&logical_parent)?;
                let metadata = current.metadata().map_err(io)?;
                if metadata.dev() != dir_identity.dev() || metadata.ino() != dir_identity.ino() {
                    return Err(Error::Conflict(
                        "parent directory changed concurrently".into(),
                    ));
                }
                precommit()
            },
            write_fn,
        )
    }

    pub(super) fn replace_at<F, P>(
        dir: File,
        target_name: OsString,
        mode: AtomicFileMode,
        access: NewEntryAccess,
        precommit: P,
        write_fn: F,
    ) -> Result<AtomicInstalledFile, Error>
    where
        F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
        P: FnOnce() -> Result<(), Error>,
    {
        replace_at_driver(
            UnixAdapter,
            dir,
            target_name,
            mode,
            access,
            precommit,
            write_fn,
        )
    }

    pub(super) fn sync_tree(dir: &File, depth: usize) -> Result<(), Error> {
        walk_directory(dir, |bytes, _ino, _kind| {
            let name = std::ffi::OsString::from_vec(bytes.to_vec());
            let stat =
                fs::statat(dir, &name, AtFlags::SYMLINK_NOFOLLOW).map_err(|e| io(e.into()))?;
            if depth.saturating_add(1) >= MAX_REMOVE_TREE_DEPTH {
                return Err(Error::ResourceLimit(format!(
                    "directory install exceeded {MAX_REMOVE_TREE_DEPTH} levels"
                )));
            }
            match FileType::from_raw_mode(stat.st_mode) {
                FileType::RegularFile => {
                    super::open_regular_at(dir, &name, RegularFileAccess::ReadOnly)?
                        .sync_all()
                        .map_err(io)?
                }
                FileType::Directory => {
                    let child = File::from(
                        fs::openat(
                            dir,
                            &name,
                            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                            Mode::empty(),
                        )
                        .map_err(|e| io(e.into()))?,
                    );
                    sync_tree(&child, depth + 1)?;
                }
                _ => {
                    return Err(Error::InvalidInput(
                        "directory install rejects links and special files".into(),
                    ))
                }
            }
            Ok(())
        })?;
        ensure_directory_not_removed(dir)?;
        sync_file(dir).map_err(io)
    }

    pub(super) fn remove_tree_at(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
        depth: usize,
        parent_dev: u64,
        removed_entries: &mut usize,
    ) -> Result<(), Error> {
        ensure_remove_tree_depth(depth, MAX_REMOVE_TREE_DEPTH)?;
        let stat = fs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW).map_err(|e| io(e.into()))?;
        // The identity check lives in each arm rather than here, because the directory arm must
        // let the mount check answer first: a cross-device mount differs from `expected` in
        // `st_dev`, and "refuses to cross a mount" is the true reason, not "changed concurrently".
        match FileType::from_raw_mode(stat.st_mode) {
            FileType::RegularFile => {
                if raw_stat_identity(&stat) != expected {
                    return Err(Error::Conflict(
                        "directory cleanup entry changed concurrently".into(),
                    ));
                }
                // There is no inode-conditional unlink here: a final name substitution can only
                // reach the kernel's type-confined `unlinkat` behavior, never an outside target.
                fs::unlinkat(parent, name, AtFlags::empty()).map_err(|e| io(e.into()))?;
                *removed_entries += 1;
                #[cfg(any(test, feature = "test-support"))]
                inject_removal(RemovalFaultPoint::AfterEntryRemoved)?;
                Ok(())
            }
            FileType::Directory => {
                #[cfg(any(test, feature = "test-support"))]
                let compared_parent_dev = if depth == 0 {
                    parent_dev
                } else {
                    inject_removal(RemovalFaultPoint::BeforeChildOpen)?.unwrap_or(parent_dev)
                };
                #[cfg(not(any(test, feature = "test-support")))]
                let compared_parent_dev = parent_dev;
                let child = File::from(
                    fs::openat(
                        parent,
                        name,
                        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                        Mode::empty(),
                    )
                    .map_err(|e| io(e.into()))?,
                );
                let opened = fs::fstat(&child).map_err(|e| io(e.into()))?;
                if !same_inode(&opened, &stat) {
                    return Err(Error::Conflict(
                        "directory cleanup entry changed concurrently".into(),
                    ));
                }
                // `MOUNT_ROOT` requires Linux 5.8. When the bit is unavailable, or `statx`
                // returns `NOSYS`, descriptor mount IDs provide the required evidence. Failure to
                // read or strictly parse either bounded fdinfo record refuses destructive descent.
                let opened_identity = raw_stat_identity(&opened);
                let is_mount = if opened_identity.0 != compared_parent_dev {
                    true
                } else {
                    match mount_crossing(parent, &child) {
                        Ok(is_mount) => is_mount,
                        Err(error) => {
                            log::warn!("recursive delete cannot establish mount identity: {error}");
                            return Err(error);
                        }
                    }
                };
                if is_mount {
                    log::warn!("recursive delete stopped at a mount point");
                    return Err(Error::InvalidInput(
                        "directory cleanup refuses to cross a mount".into(),
                    ));
                }
                if raw_stat_identity(&stat) != expected {
                    return Err(Error::Conflict(
                        "directory cleanup entry changed concurrently".into(),
                    ));
                }
                walk_directory(&child, |bytes, _ino, _kind| {
                    let name = OsStr::from_bytes(bytes);
                    // sshfs and gvfs report one constant inode number for every directory entry,
                    // so only a no-follow stat identifies the child (d-20260914-01). The device
                    // stays the parent's: a file mounted from another device is still refused.
                    let listed = fs::statat(&child, name, AtFlags::SYMLINK_NOFOLLOW)
                        .map_err(|e| io(e.into()))?;
                    #[cfg(any(test, feature = "test-support"))]
                    inject_removal(RemovalFaultPoint::BeforeChildStat)?;
                    remove_tree_at(
                        &child,
                        name,
                        (opened_identity.0, raw_stat_identity(&listed).1),
                        depth + 1,
                        opened_identity.0,
                        removed_entries,
                    )
                })?;
                ensure_directory_not_removed(&child)?;
                // The descriptor pins the traversed directory, but this walk has no
                // inode-conditional unlink. The parent-relative terminal lookup remains
                // type-confined by `REMOVEDIR`; it can still name a concurrently substituted
                // directory.
                fs::unlinkat(parent, name, AtFlags::REMOVEDIR).map_err(|e| io(e.into()))?;
                *removed_entries += 1;
                #[cfg(any(test, feature = "test-support"))]
                inject_removal(RemovalFaultPoint::AfterEntryRemoved)?;
                Ok(())
            }
            _ => Err(Error::InvalidInput(
                "directory cleanup rejects links and special files".into(),
            )),
        }
    }

    struct UnixDirInstallAdapter;

    impl DirInstallAdapter for UnixDirInstallAdapter {
        type Entry = fs::Stat;

        fn target_stat(&self, dir: &File, name: &OsStr) -> Result<Option<Self::Entry>, Error> {
            target_stat(dir, name)
        }

        fn is_directory(&self, entry: &Self::Entry) -> bool {
            FileType::from_raw_mode(entry.st_mode) == FileType::Directory
        }

        fn entry_identity(&self, entry: &Self::Entry) -> (u64, u64) {
            raw_stat_identity(entry)
        }

        fn open_source_directory(&self, parent: &File, name: &OsStr) -> Result<File, Error> {
            Ok(File::from(
                fs::openat(
                    parent,
                    name,
                    OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                    Mode::empty(),
                )
                .map_err(|e| io(e.into()))?,
            ))
        }

        fn flush_tree(&self, dir: &File) -> Result<(), Error> {
            sync_tree(dir, 0)
        }

        fn commit(
            &self,
            parent: &File,
            source_name: &OsStr,
            target_name: &OsStr,
            _source: &mut Self::Entry,
        ) -> Result<(), Error> {
            rename_noreplace_at(parent, source_name, parent, target_name).map_err(|e| io(e.into()))
        }
    }

    pub(super) fn install_dir_at(
        parent: &File,
        source_name: &OsStr,
        expected_source: (u64, u64),
        target_name: &OsStr,
        committed: &mut bool,
    ) -> Result<(), Error> {
        install_dir_at_driver(
            &UnixDirInstallAdapter,
            parent,
            source_name,
            expected_source,
            target_name,
            committed,
        )
    }
}

#[cfg(windows)]
mod win {
    use super::*;
    use crate::infra::path_authority::{
        is_reparse_point, nt_create_windows_child, open_windows_child, opened_file_identity,
        windows_open_status_error, WindowsChildKind, WindowsChildRequest,
    };
    use std::{
        ffi::OsStr,
        fs::{File, OpenOptions},
        os::windows::{
            ffi::{OsStrExt, OsStringExt},
            fs::OpenOptionsExt,
            io::{AsRawHandle, FromRawHandle, OwnedHandle, RawHandle},
        },
        path::{Component, Path, PathBuf},
        ptr::{null, null_mut},
    };
    use windows_sys::{
        Wdk::Storage::FileSystem::{
            FileDispositionInformation, FileDispositionInformationEx,
            FileIdBothDirectoryInformation, FileRenameInformation, FileRenameInformationEx,
            NtQueryDirectoryFile, NtSetInformationFile, FILE_CREATE, FILE_DISPOSITION_DELETE,
            FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE, FILE_DISPOSITION_INFORMATION,
            FILE_DISPOSITION_INFORMATION_EX, FILE_DISPOSITION_POSIX_SEMANTICS,
            FILE_ID_BOTH_DIR_INFORMATION, FILE_OPEN, FILE_RENAME_IGNORE_READONLY_ATTRIBUTE,
            FILE_RENAME_INFORMATION, FILE_RENAME_POSIX_SEMANTICS, FILE_RENAME_REPLACE_IF_EXISTS,
        },
        Win32::{
            Foundation::{
                RtlNtStatusToDosError, ERROR_DIRECTORY, HANDLE, INVALID_HANDLE_VALUE,
                STATUS_BUFFER_OVERFLOW, STATUS_NO_MORE_FILES,
            },
            Security::{
                AddAccessAllowedAce, CopySid, GetAce, GetKernelObjectSecurity, GetLengthSid,
                GetTokenInformation, InitializeAcl, InitializeSecurityDescriptor,
                SetKernelObjectSecurity, SetSecurityDescriptorControl, SetSecurityDescriptorDacl,
                TokenUser, ACCESS_ALLOWED_ACE, ACL, ACL_REVISION, DACL_SECURITY_INFORMATION,
                PSECURITY_DESCRIPTOR, PSID, SECURITY_DESCRIPTOR, SE_DACL_PROTECTED, TOKEN_QUERY,
                TOKEN_USER,
            },
            Storage::FileSystem::{
                GetFileType, ReOpenFile, DELETE, FILE_ALL_ACCESS, FILE_ATTRIBUTE_DIRECTORY,
                FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_BACKUP_SEMANTICS,
                FILE_FLAG_OPEN_REPARSE_POINT, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
                FILE_TYPE_DISK, READ_CONTROL, SYNCHRONIZE, WRITE_DAC,
            },
            System::{
                SystemServices::SECURITY_DESCRIPTOR_REVISION,
                Threading::{GetCurrentProcess, OpenProcessToken},
                IO::IO_STATUS_BLOCK,
            },
        },
    };
    // Only `test_security_descriptor_is_creator_only` reads a DACL back, so importing these
    // unconditionally makes them unused imports in a release build.
    #[cfg(test)]
    use windows_sys::Win32::Security::{
        CreateWellKnownSid, EqualSid, GetSecurityDescriptorControl, GetSecurityDescriptorDacl,
        WinAuthenticatedUserSid, WinBuiltinAdministratorsSid, WinCreatorOwnerSid, WinWorldSid,
        CONTAINER_INHERIT_ACE, OBJECT_INHERIT_ACE,
    };
    // `ACE_HEADER::AceType` is a `u8` while the crate declares the constant as `u32`, so the
    // comparison casts rather than re-declaring the value here: a local copy of a crate constant
    // is a value that can silently drift away from the one the API actually uses.
    #[cfg(test)]
    use windows_sys::Win32::System::SystemServices::ACCESS_ALLOWED_ACE_TYPE;

    #[cfg(test)]
    std::thread_local! {
        static TEST_EX_STATUS: std::cell::Cell<(u64, i32)> = const { std::cell::Cell::new((0, 0)) };
        static TEST_NT_SET_INFORMATION_STATUS: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
        static TEST_CLASSIC_NT_STATUS: std::cell::Cell<Option<i32>> = const { std::cell::Cell::new(None) };
        static TEST_POSIX_EX_FALLBACK_COUNT: std::cell::Cell<u64> = const { std::cell::Cell::new(0) };
    }

    #[cfg(test)]
    fn set_test_nt_set_information_status(status: Option<i32>) {
        TEST_NT_SET_INFORMATION_STATUS.with(|slot| slot.set(status));
    }

    #[cfg(test)]
    fn set_test_classic_nt_status(status: Option<i32>) {
        TEST_CLASSIC_NT_STATUS.with(|slot| slot.set(status));
    }

    #[cfg(test)]
    struct NtStatusReset;

    #[cfg(test)]
    impl Drop for NtStatusReset {
        fn drop(&mut self) {
            set_test_nt_set_information_status(None);
            set_test_classic_nt_status(None);
        }
    }

    #[cfg(test)]
    fn posix_ex_fallback_count() -> u64 {
        TEST_POSIX_EX_FALLBACK_COUNT.with(|slot| slot.get())
    }

    fn ex_nt_status(call: impl FnOnce() -> i32) -> i32 {
        #[cfg(test)]
        if let Some(status) = TEST_NT_SET_INFORMATION_STATUS.with(|slot| slot.take()) {
            return status;
        }
        call()
    }

    fn classic_nt_status(call: impl FnOnce() -> i32) -> i32 {
        #[cfg(test)]
        {
            TEST_POSIX_EX_FALLBACK_COUNT.with(|slot| slot.set(slot.get() + 1));
            if let Some(status) = TEST_CLASSIC_NT_STATUS.with(|slot| slot.take()) {
                return status;
            }
        }
        call()
    }

    fn ex_status_is_unsupported(status: i32) -> bool {
        dos_error_means_ex_unsupported(unsafe { RtlNtStatusToDosError(status) })
    }

    #[cfg(test)]
    mod ex_fallback_tests {
        use super::*;
        use windows_sys::Win32::Foundation::{
            STATUS_ACCESS_DENIED, STATUS_INVALID_DEVICE_REQUEST, STATUS_INVALID_PARAMETER,
            STATUS_NOT_SUPPORTED, STATUS_OBJECT_NAME_COLLISION, STATUS_SHARING_VIOLATION,
        };

        const OLD: &[u8] = b"previous generation";
        const NEW: &[u8] = b"replacement generation";

        fn fixture() -> (NtStatusReset, tempfile::TempDir, File) {
            let reset = NtStatusReset;
            TEST_POSIX_EX_FALLBACK_COUNT.with(|slot| slot.set(0));
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join("target"), OLD).unwrap();
            let parent = super::super::windows_test_parent(dir.path());
            (reset, dir, parent)
        }

        fn replace(parent: &File) -> Result<AtomicFileOutcome, Error> {
            super::super::atomic_replace_at(
                parent,
                OsStr::new("target"),
                NewEntryAccess::FolderDefault,
                |temp| temp.write_all(NEW).map_err(io),
            )
        }

        fn identity(dir: &Path) -> (u64, u64) {
            let file = File::open(dir.join("target")).unwrap();
            opened_file_identity(&file).unwrap()
        }

        fn unlink(parent: &File, expected: (u64, u64)) -> Result<(), Error> {
            super::super::remove_entry_at(parent, OsStr::new("target"), expected, false)
        }

        fn rename(parent: &File, expected: (u64, u64)) -> Result<AtomicFileOutcome, Error> {
            super::super::rename_entry_at(
                parent,
                OsStr::new("target"),
                expected,
                false,
                parent,
                OsStr::new("renamed"),
            )
        }

        fn assert_unlinked(result: Result<(), Error>, path: &Path) {
            assert!(
                matches!(result, Ok(()) | Err(Error::CommittedDurabilityUncertain(_))),
                "{result:?}"
            );
            assert_eq!(
                std::fs::symlink_metadata(path).unwrap_err().kind(),
                std::io::ErrorKind::NotFound
            );
        }

        #[test]
        fn windows_ex_fallback_ntfs_replace_does_not_fall_back() {
            let (_reset, dir, parent) = fixture();
            replace(&parent).unwrap().expect_durable();
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), NEW);
            assert_eq!(posix_ex_fallback_count(), 0);
        }

        #[test]
        fn windows_ex_fallback_injected_invalid_parameter_replace_commits() {
            let (_reset, dir, parent) = fixture();
            set_test_nt_set_information_status(Some(STATUS_INVALID_PARAMETER));
            replace(&parent).unwrap().expect_durable();
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), NEW);
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_not_supported_replace_commits() {
            let (_reset, dir, parent) = fixture();
            set_test_nt_set_information_status(Some(STATUS_NOT_SUPPORTED));
            replace(&parent).unwrap().expect_durable();
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), NEW);
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_invalid_device_request_replace_commits() {
            let (_reset, dir, parent) = fixture();
            set_test_nt_set_information_status(Some(STATUS_INVALID_DEVICE_REQUEST));
            replace(&parent).unwrap().expect_durable();
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), NEW);
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_collision_does_not_fall_back() {
            let (_reset, dir, parent) = fixture();
            set_test_nt_set_information_status(Some(STATUS_OBJECT_NAME_COLLISION));
            assert!(
                matches!(replace(&parent), Err(Error::Conflict(message)) if message == "Windows object name collision")
            );
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), OLD);
            assert_eq!(posix_ex_fallback_count(), 0);
        }

        #[test]
        fn windows_ex_fallback_injected_invalid_parameter_unlink_commits() {
            let (_reset, dir, parent) = fixture();
            let expected = identity(dir.path());
            set_test_nt_set_information_status(Some(STATUS_INVALID_PARAMETER));
            assert_unlinked(unlink(&parent, expected), &dir.path().join("target"));
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_sharing_unlink_keeps_name() {
            let (_reset, dir, parent) = fixture();
            let expected = identity(dir.path());
            set_test_nt_set_information_status(Some(STATUS_SHARING_VIOLATION));
            assert!(
                matches!(unlink(&parent, expected), Err(Error::Conflict(message)) if message == "Windows sharing violation")
            );
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), OLD);
            assert_eq!(posix_ex_fallback_count(), 0);
        }

        #[test]
        fn windows_ex_fallback_injected_invalid_parameter_noreplace_commits() {
            let (_reset, dir, parent) = fixture();
            let expected = identity(dir.path());
            set_test_nt_set_information_status(Some(STATUS_INVALID_PARAMETER));
            rename(&parent, expected).unwrap().expect_durable();
            assert_eq!(std::fs::read(dir.path().join("renamed")).unwrap(), OLD);
            assert_eq!(
                std::fs::symlink_metadata(dir.path().join("target"))
                    .unwrap_err()
                    .kind(),
                std::io::ErrorKind::NotFound
            );
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_invalid_parameter_noreplace_keeps_occupied() {
            let (_reset, dir, parent) = fixture();
            std::fs::write(dir.path().join("renamed"), NEW).unwrap();
            let expected = identity(dir.path());
            set_test_nt_set_information_status(Some(STATUS_INVALID_PARAMETER));
            assert!(
                matches!(rename(&parent, expected), Err(Error::Conflict(message)) if message == "Windows object name collision")
            );
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), OLD);
            assert_eq!(std::fs::read(dir.path().join("renamed")).unwrap(), NEW);
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_classic_replace_failure_cleans_up() {
            let (_reset, dir, parent) = fixture();
            set_test_nt_set_information_status(Some(STATUS_INVALID_PARAMETER));
            set_test_classic_nt_status(Some(STATUS_SHARING_VIOLATION));
            assert!(
                matches!(replace(&parent), Err(Error::Conflict(message)) if message == "Windows sharing violation")
            );
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), OLD);
            let entries: Vec<_> = std::fs::read_dir(dir.path())
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect();
            assert_eq!(entries, vec![OsString::from("target")]);
            assert_eq!(posix_ex_fallback_count(), 1);
        }

        #[test]
        fn windows_ex_fallback_injected_classic_unlink_failure_keeps_name() {
            let (_reset, dir, parent) = fixture();
            let expected = identity(dir.path());
            set_test_nt_set_information_status(Some(STATUS_INVALID_PARAMETER));
            set_test_classic_nt_status(Some(STATUS_ACCESS_DENIED));
            assert!(
                matches!(unlink(&parent, expected), Err(Error::Io(error)) if error.raw_os_error() == Some(5))
            );
            assert_eq!(std::fs::read(dir.path().join("target")).unwrap(), OLD);
            assert_eq!(posix_ex_fallback_count(), 1);
        }
    }

    #[cfg(test)]
    fn note_test_ex_status(status: i32) {
        TEST_EX_STATUS.with(|slot| slot.set((slot.get().0 + 1, status)));
    }

    #[cfg(test)]
    fn test_ex_generation() -> u64 {
        TEST_EX_STATUS.with(|slot| slot.get().0)
    }

    #[cfg(test)]
    fn last_ex_ntstatus() -> i32 {
        TEST_EX_STATUS.with(|slot| slot.get().1)
    }

    #[cfg(all(test, windows))]
    #[test]
    fn windows_non_ntfs_volume_records_ex_status() {
        const OLD: &[u8] = b"previous volume generation";
        const NEW: &[u8] = b"replacement volume generation";

        fn measured_status(before: u64) -> i32 {
            assert_eq!(
                test_ex_generation(),
                before + 1,
                "measured operation must reach exactly one Ex call"
            );
            last_ex_ntstatus()
        }

        fn measure_replace(
            parent: &File,
            path: &Path,
            mapped: Option<&memmap2::Mmap>,
        ) -> (i32, &'static str, Option<AtomicFileOutcome>) {
            let before = test_ex_generation();
            let result = super::atomic_replace_at(
                parent,
                path.file_name().unwrap(),
                NewEntryAccess::Private,
                |temp| temp.write_all(NEW).map_err(io),
            );
            let status = measured_status(before);
            let (outcome, committed) = match result {
                Ok(committed) => {
                    assert_eq!(std::fs::read(path).unwrap(), NEW);
                    ("committed", Some(committed))
                }
                Err(_) => {
                    assert_eq!(std::fs::read(path).unwrap(), OLD);
                    ("error", None)
                }
            };
            if let Some(mapped) = mapped {
                assert_eq!(&mapped[..], OLD);
            }
            (status, outcome, committed)
        }

        let roots = [
            ("fat32", std::env::var_os("CHESSFABLE_FAT32_ROOT")),
            ("exfat", std::env::var_os("CHESSFABLE_EXFAT_ROOT")),
        ];
        let missing_root = roots
            .iter()
            .any(|(_, root)| root.as_ref().is_none_or(|root| root.is_empty()));
        if std::env::var_os("GITHUB_ACTIONS").is_none() && missing_root {
            return;
        }
        assert!(!missing_root, "both volume roots are required in CI");
        let measurement = std::env::var_os("CHESSFABLE_VOLUME_MEASUREMENT")
            .filter(|path| !path.is_empty())
            .expect("volume measurement path is required");
        let mut record = OpenOptions::new()
            .create(true)
            .append(true)
            .open(measurement)
            .expect("writable volume measurement file");

        for (filesystem, root) in roots {
            let root = PathBuf::from(root.unwrap());
            let metadata = std::fs::symlink_metadata(&root).expect("usable volume root");
            assert!(metadata.is_dir() && !is_reparse_point(&metadata));
            let dir = tempfile::tempdir_in(root).expect("writable directory on volume");
            let parent = super::windows_test_parent(dir.path());

            let replace = dir.path().join("replace");
            std::fs::write(&replace, OLD).unwrap();
            let (status, outcome, committed) = measure_replace(&parent, &replace, None);
            writeln!(record, "{filesystem} replace {status} {outcome}").unwrap();
            assert_eq!(outcome, "committed");
            // Whether the folder flush after the rename works here decides if a save counts as
            // confirmed. The line is the measurement; no result is required yet (f-20270102-73).
            let folder_flush = match committed.unwrap() {
                AtomicFileOutcome::DurableCommit => "durable".to_owned(),
                AtomicFileOutcome::CommittedDurabilityUncertain(error) => {
                    format!("uncertain {}", error.raw_os_error().unwrap_or(-1))
                }
            };
            writeln!(record, "{filesystem} folder-flush {folder_flush}").unwrap();

            let unlink = dir.path().join("unlink");
            std::fs::write(&unlink, OLD).unwrap();
            let identity = {
                let file = File::open(&unlink).unwrap();
                opened_file_identity(&file).unwrap()
            };
            let before = test_ex_generation();
            let result =
                super::remove_entry_at(&parent, unlink.file_name().unwrap(), identity, false);
            let status = measured_status(before);
            let outcome = match result {
                Ok(()) | Err(Error::CommittedDurabilityUncertain(_)) => {
                    assert_eq!(
                        std::fs::symlink_metadata(&unlink).unwrap_err().kind(),
                        std::io::ErrorKind::NotFound
                    );
                    "committed"
                }
                Err(_) => {
                    assert!(std::fs::symlink_metadata(&unlink).unwrap().is_file());
                    "error"
                }
            };
            writeln!(record, "{filesystem} unlink {status} {outcome}").unwrap();
            assert_eq!(outcome, "committed");

            let mapped_path = dir.path().join("mapped-replace");
            std::fs::write(&mapped_path, OLD).unwrap();
            let external = File::open(&mapped_path).unwrap();
            // The fixture never writes through the mapped file. Replacement changes only its name.
            match unsafe { memmap2::Mmap::map(&external) } {
                Ok(mapped) => {
                    let (status, outcome, _) =
                        measure_replace(&parent, &mapped_path, Some(&mapped));
                    writeln!(record, "{filesystem} mapped-replace {status} {outcome}").unwrap();
                }
                Err(_) => {
                    writeln!(record, "{filesystem} mapped-replace - unavailable").unwrap();
                }
            }
        }
    }

    const FILE_SHARE_PRIVATE_TEMP: u32 = FILE_SHARE_WRITE;
    const TEMP_ACCESS: u32 = DELETE
        | SYNCHRONIZE
        | windows_sys::Win32::Foundation::GENERIC_READ
        | windows_sys::Win32::Foundation::GENERIC_WRITE
        | READ_CONTROL
        | WRITE_DAC;
    pub(super) const TARGET_ACCESS: u32 =
        DELETE | SYNCHRONIZE | windows_sys::Win32::Foundation::GENERIC_READ | READ_CONTROL;
    /// Read-only access to an already-existing object of either kind. `SYNCHRONIZE` is what
    /// `FILE_SYNCHRONOUS_IO_NONALERT` requires of every mask this module opens with.
    const READ_ONLY_ACCESS: u32 =
        SYNCHRONIZE | windows_sys::Win32::Foundation::GENERIC_READ | READ_CONTROL;
    const DIRECTORY_ACCESS: u32 = READ_ONLY_ACCESS | windows_sys::Win32::Foundation::GENERIC_WRITE;
    pub(crate) const MAX_REMOVE_TREE_DEPTH: usize = 64;
    const DIRECTORY_ENUMERATION_START_BYTES: usize = 8192;
    const DIRECTORY_ENUMERATION_MAX_BYTES: usize = 1024 * 1024;
    const DIRECTORY_ENUMERATION_OVERFLOW_RETRIES: u8 = 8;
    const PRIVATE_TEMP_RETRIES: u8 = 16;
    pub(super) const OPEN_OR_CREATE_RETRIES: usize = 16;

    // Exposed through `type Target = Target` in the pub(super) AtomicReplaceAdapter impl below,
    // so it may not be more private than that impl (E0446 on the Windows target).
    pub(super) struct Target {
        handle: File,
        identity: (u64, u64),
        regular: bool,
    }

    struct PrivateSecurityDescriptor {
        descriptor: SECURITY_DESCRIPTOR,
        _acl: AlignedBuffer,
    }

    // Exposed through `type Access = AlignedBuffer` like `Target` above.
    #[derive(Debug)]
    pub(super) struct AlignedBuffer {
        storage: Vec<u64>,
        length: usize,
    }

    impl AlignedBuffer {
        fn new<const ALIGNMENT: usize>(length: usize) -> Self {
            const {
                assert!(ALIGNMENT <= std::mem::align_of::<u64>());
            }
            Self {
                storage: vec![0; length.div_ceil(std::mem::size_of::<u64>())],
                length,
            }
        }

        fn as_ptr(&self) -> *const u8 {
            self.storage.as_ptr().cast()
        }

        fn as_mut_ptr(&mut self) -> *mut u8 {
            self.storage.as_mut_ptr().cast()
        }

        fn len(&self) -> usize {
            self.length
        }
    }

    fn open_current_process_token() -> Result<OwnedHandle, Error> {
        let mut token: HANDLE = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(token as RawHandle) })
    }

    // Keep these typed buffer boundaries: `AlignedBuffer` is the compile-time anchor for the
    // alignment required by each API, so unsafe code never accepts a caller-owned `*mut u8`.
    fn get_token_information(token: &OwnedHandle, buffer: &mut AlignedBuffer) -> Result<(), Error> {
        let mut returned = 0_u32;
        if unsafe {
            GetTokenInformation(
                token.as_raw_handle() as HANDLE,
                TokenUser,
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                &mut returned,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    fn process_user_sid_uncached() -> Result<Vec<u8>, Error> {
        let token = open_current_process_token()?;
        let mut required = 0_u32;
        let _ = unsafe {
            GetTokenInformation(
                token.as_raw_handle() as HANDLE,
                TokenUser,
                null_mut(),
                0,
                &mut required,
            )
        };
        let error = std::io::Error::last_os_error();
        if required == 0 {
            return Err(error.into());
        }
        let mut token_user =
            AlignedBuffer::new::<{ std::mem::align_of::<TOKEN_USER>() }>(required as usize);
        get_token_information(&token, &mut token_user)?;
        let token_user = unsafe { &*token_user.as_ptr().cast::<TOKEN_USER>() };
        if token_user.User.Sid.is_null() {
            return Err(std::io::Error::other("process token has no user SID").into());
        }
        let sid_length = unsafe { GetLengthSid(token_user.User.Sid) };
        if sid_length == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        let mut sid = vec![0_u8; sid_length as usize];
        if unsafe { CopySid(sid_length, sid.as_mut_ptr() as PSID, token_user.User.Sid) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(sid)
    }

    fn process_user_sid() -> Result<&'static [u8], Error> {
        static PROCESS_USER_SID: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
        if let Some(sid) = PROCESS_USER_SID.get() {
            return Ok(sid);
        }
        let sid = process_user_sid_uncached()?;
        Ok(PROCESS_USER_SID.get_or_init(|| sid).as_slice())
    }

    fn get_kernel_object_security(
        file: &impl crate::infra::inode_ownership::NativeFile,
        descriptor: &mut AlignedBuffer,
    ) -> Result<(), Error> {
        let mut returned = 0_u32;
        if unsafe {
            GetKernelObjectSecurity(
                file.as_raw_handle() as HANDLE,
                DACL_SECURITY_INFORMATION,
                descriptor.as_mut_ptr().cast(),
                descriptor.len() as u32,
                &mut returned,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    trait AsSecurityDescriptor {
        fn as_security_descriptor(&self) -> PSECURITY_DESCRIPTOR;
    }

    impl AsSecurityDescriptor for AlignedBuffer {
        fn as_security_descriptor(&self) -> PSECURITY_DESCRIPTOR {
            self.as_ptr().cast_mut().cast()
        }
    }

    impl AsSecurityDescriptor for SECURITY_DESCRIPTOR {
        fn as_security_descriptor(&self) -> PSECURITY_DESCRIPTOR {
            (self as *const SECURITY_DESCRIPTOR).cast_mut().cast()
        }
    }

    fn set_kernel_object_security(
        file: &impl crate::infra::inode_ownership::NativeFile,
        descriptor: &impl AsSecurityDescriptor,
    ) -> Result<(), Error> {
        if unsafe {
            SetKernelObjectSecurity(
                file.as_raw_handle() as HANDLE,
                DACL_SECURITY_INFORMATION,
                descriptor.as_security_descriptor(),
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    fn initialize_acl(acl: &mut AlignedBuffer, length: u32) -> Result<(), Error> {
        if unsafe { InitializeAcl(acl.as_mut_ptr().cast(), length, ACL_REVISION) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    fn add_access_allowed_ace(
        acl: &mut AlignedBuffer,
        access: u32,
        sid: &[u8],
    ) -> Result<(), Error> {
        if unsafe {
            AddAccessAllowedAce(
                acl.as_mut_ptr().cast(),
                ACL_REVISION,
                access,
                sid.as_ptr().cast_mut().cast(),
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    fn set_security_descriptor_dacl(
        descriptor: &mut SECURITY_DESCRIPTOR,
        acl: &AlignedBuffer,
    ) -> Result<(), Error> {
        if unsafe {
            SetSecurityDescriptorDacl(
                (descriptor as *mut SECURITY_DESCRIPTOR).cast(),
                1,
                acl.as_ptr().cast(),
                0,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        Ok(())
    }

    impl PrivateSecurityDescriptor {
        fn new(access: u32) -> Result<Self, Error> {
            Self::new_with_options(access, 0, true)
        }

        fn new_with_options(access: u32, ace_flags: u8, protect_dacl: bool) -> Result<Self, Error> {
            let sid = process_user_sid()?;

            let acl_length = std::mem::size_of::<ACL>() + std::mem::size_of::<ACCESS_ALLOWED_ACE>()
                - std::mem::size_of::<u32>()
                + sid.len();
            let mut acl = AlignedBuffer::new::<{ std::mem::align_of::<ACL>() }>(acl_length);
            initialize_acl(&mut acl, acl_length as u32)?;
            add_access_allowed_ace(&mut acl, access, sid)?;
            set_acl_ace_flags(&mut acl, ace_flags)?;

            let mut descriptor = SECURITY_DESCRIPTOR::default();
            // PSECURITY_DESCRIPTOR is `*mut c_void`, so `&mut SECURITY_DESCRIPTOR` does not
            // coerce; every descriptor argument in this module is cast explicitly.
            let descriptor_ptr =
                (&mut descriptor as *mut SECURITY_DESCRIPTOR) as PSECURITY_DESCRIPTOR;
            if unsafe { InitializeSecurityDescriptor(descriptor_ptr, SECURITY_DESCRIPTOR_REVISION) }
                == 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            set_security_descriptor_dacl(&mut descriptor, &acl)?;
            // A supplied DACL does not keep the parent directory's inheritable ACEs out of a new
            // object: Windows merges them in unless the descriptor is marked protected. Production
            // temporaries therefore pass `protect_dacl = true`; the inheritable test fixture
            // deliberately passes false so it can exercise that Windows behaviour.
            if protect_dacl
                && unsafe {
                    SetSecurityDescriptorControl(
                        descriptor_ptr,
                        SE_DACL_PROTECTED,
                        SE_DACL_PROTECTED,
                    )
                } == 0
            {
                return Err(std::io::Error::last_os_error().into());
            }
            Ok(Self {
                descriptor,
                _acl: acl,
            })
        }

        fn as_ptr(&self) -> *const SECURITY_DESCRIPTOR {
            &self.descriptor
        }
    }

    pub(super) struct WindowsAdapter;

    fn as_io(error: Error) -> std::io::Error {
        match error {
            Error::Io(error) => *error,
            other => std::io::Error::other(other.to_string()),
        }
    }

    fn target_stat(
        dir: &File,
        name: &OsStr,
        mode: AtomicFileMode,
    ) -> Result<Option<Target>, Error> {
        // Exclusive create observes directories too, so the driver's regular-file guard can
        // reject them as InvalidInput before allocating a temporary. Replacement keeps its
        // existing non-directory open and access requirements.
        let handle = match crate::infra::path_authority::open_windows_child_with_kind(
            dir,
            name,
            FILE_OPEN,
            if mode == AtomicFileMode::Create {
                READ_ONLY_ACCESS
            } else {
                TARGET_ACCESS
            },
            null(),
            if mode == AtomicFileMode::Create {
                WindowsChildKind::FileOrDirectory
            } else {
                WindowsChildKind::NonDirectory
            },
            true,
        ) {
            Ok(handle) => handle,
            Err(error) if error.is_missing_entry() => return Ok(None),
            Err(error) => return Err(error),
        };
        let identity = opened_file_identity(&handle)?;
        let regular = unsafe { GetFileType(handle.as_raw_handle() as HANDLE) == FILE_TYPE_DISK }
            && (mode == AtomicFileMode::Replace || handle.metadata().map_err(io)?.is_file());
        Ok(Some(Target {
            handle,
            identity,
            regular,
        }))
    }

    fn target_regular(target: &Target) -> bool {
        // FILE_NON_DIRECTORY_FILE only excludes directories: devices, volumes, pipes and mailslots
        // are all "non-directory" objects and were accepted here, so the driver's "target must be
        // a regular file, not a link or special file" guard was vacuous on Windows while the unix
        // arm really checked. FILE_TYPE_DISK is what separates a file on disk from those.
        // Create-mode opens may be directories. `target.regular` is false for those, so a
        // directory stays InvalidInput rather than a name-taken conflict.
        target.regular
            && unsafe { GetFileType(target.handle.as_raw_handle() as HANDLE) == FILE_TYPE_DISK }
    }

    fn temp_name() -> OsString {
        #[cfg(test)]
        if let Some(name) = TEST_TEMP_NAMES.with(|names| names.borrow_mut().pop()) {
            return name;
        }
        format!("{ATOMIC_TEMP_PREFIX}{}", uuid::Uuid::new_v4()).into()
    }

    #[cfg(test)]
    std::thread_local! {
        static TEST_TEMP_NAMES: std::cell::RefCell<Vec<OsString>> =
            const { std::cell::RefCell::new(Vec::new()) };
    }

    #[cfg(test)]
    pub(super) struct TestTempNamesGuard(Vec<OsString>);

    #[cfg(test)]
    impl Drop for TestTempNamesGuard {
        fn drop(&mut self) {
            let previous = std::mem::take(&mut self.0);
            TEST_TEMP_NAMES.with(|names| *names.borrow_mut() = previous);
        }
    }

    #[cfg(test)]
    pub(super) fn scoped_test_temp_names(names: Vec<OsString>) -> TestTempNamesGuard {
        let previous = TEST_TEMP_NAMES.with(|current| current.replace(names));
        TestTempNamesGuard(previous)
    }

    fn capture_security_descriptor(
        file: &impl crate::infra::inode_ownership::NativeFile,
    ) -> Result<AlignedBuffer, Error> {
        let mut required = 0_u32;
        let _ = unsafe {
            GetKernelObjectSecurity(
                file.as_raw_handle() as HANDLE,
                DACL_SECURITY_INFORMATION,
                null_mut(),
                0,
                &mut required,
            )
        };
        let error = std::io::Error::last_os_error();
        if required == 0 {
            return Err(error.into());
        }
        let mut descriptor = AlignedBuffer::new::<
            { std::mem::align_of::<windows_sys::Win32::Security::SECURITY_DESCRIPTOR_RELATIVE>() },
        >(required as usize);
        get_kernel_object_security(file, &mut descriptor)?;
        Ok(descriptor)
    }

    fn open_temp_child(
        dir: &File,
        name: &OsStr,
        security_descriptor: Option<&PrivateSecurityDescriptor>,
    ) -> Result<File, Error> {
        nt_create_windows_child(
            dir,
            name,
            WindowsChildRequest {
                disposition: FILE_CREATE,
                access: TEMP_ACCESS,
                security_descriptor: security_descriptor
                    .map_or(null(), PrivateSecurityDescriptor::as_ptr),
                kind: WindowsChildKind::NonDirectory,
                share_access: FILE_SHARE_PRIVATE_TEMP,
            },
        )
    }

    pub(super) fn create_temp(
        dir: &File,
        original: Option<&Target>,
        access: NewEntryAccess,
    ) -> Result<(OsString, OwnedFile, Option<AlignedBuffer>), Error> {
        let private = PrivateSecurityDescriptor::new(FILE_ALL_ACCESS)?;
        // Without a descriptor, NTFS derives the file's DACL from the folder's inheritable
        // entries. It is recorded and replaced by the private one before any content is written;
        // the temporary's share mask refuses every other reader for as long as it is open.
        let inherits_first = original.is_none() && access == NewEntryAccess::FolderDefault;
        let at_creation = (!inherits_first).then_some(&private);
        // Only a new file takes `access`; a replacement takes the original's DACL.
        let sibling_dacl = match access {
            NewEntryAccess::LikeSibling(sibling) if original.is_none() => {
                target_stat(dir, sibling, AtomicFileMode::Create)?
                    .map(|sibling| capture_security_descriptor(&sibling.handle))
                    .transpose()?
            }
            _ => None,
        };
        let (name, mut file) = (0..PRIVATE_TEMP_RETRIES)
            .find_map(|_| {
                let candidate = temp_name();
                match open_temp_child(dir, &candidate, at_creation) {
                    Ok(file) => Some(
                        admit_created(file, &candidate, CreatedFileMode::PrivateTemp)
                            .map(|file| (candidate, file)),
                    ),
                    Err(Error::Conflict(message)) if message == "Windows object name collision" => {
                        None
                    }
                    Err(error) => Some(Err(error)),
                }
            })
            .transpose()?
            .ok_or_else(|| {
                Error::Conflict(
                    format!(
                        "could not allocate a unique private temporary file after {PRIVATE_TEMP_RETRIES} attempts"
                    ),
                )
            })?;
        if !inherits_first {
            return Ok((name, file, sibling_dacl));
        }
        let restricted = capture_security_descriptor(&file).and_then(|folder| {
            set_kernel_object_security(&file, &private.descriptor)?;
            Ok(folder)
        });
        match restricted {
            Ok(folder) => Ok((name, file, Some(folder))),
            Err(error) => Err(cleanup(&mut file, &name, error)),
        }
    }

    pub(super) fn rename_child(
        dir: &File,
        temp: &mut impl crate::infra::inode_ownership::NativeFile,
        _temp_name: &OsStr,
        target: &OsStr,
        replace: bool,
    ) -> Result<(), Error> {
        rename_child_with_mode(
            dir,
            temp,
            _temp_name,
            target,
            replace,
            AtomicFileMode::Replace,
            false,
        )
        .map(|_| ())
    }

    fn rename_child_with_mode(
        dir: &File,
        temp: &mut impl crate::infra::inode_ownership::NativeFile,
        _temp_name: &OsStr,
        target: &OsStr,
        replace: bool,
        mode: AtomicFileMode,
        workspace_name: bool,
    ) -> Result<RenameOutcome, Error> {
        super::single_leaf(target)?;
        let flags = if replace {
            FILE_RENAME_REPLACE_IF_EXISTS
                | FILE_RENAME_POSIX_SEMANTICS
                | FILE_RENAME_IGNORE_READONLY_ATTRIBUTE
        } else {
            FILE_RENAME_POSIX_SEMANTICS
        };
        let buffer = rename_information_buffer(dir, target, flags);
        let status =
            ex_nt_status(|| set_rename_information(temp, &buffer, FileRenameInformationEx));
        #[cfg(test)]
        note_test_ex_status(status);
        classify_rename_status(status, dir, target, mode, workspace_name).or_else(|error| {
            if ex_status_is_unsupported(status) {
                Ok(())
            } else {
                Err(error)
            }
        })?;
        if status == 0 {
            return Ok(RenameOutcome::Committed);
        }
        if replace {
            return Ok(RenameOutcome::RetryWithoutDestinationPin);
        }
        let buffer = classic_rename_information_buffer(dir, target, replace);
        let status =
            classic_nt_status(|| set_rename_information(temp, &buffer, FileRenameInformation));
        classify_rename_status(status, dir, target, mode, workspace_name)?;
        Ok(RenameOutcome::Committed)
    }

    fn classic_rename_information_buffer(dir: &File, target: &OsStr, replace: bool) -> Vec<u8> {
        let replace_if_exists = if replace { 1_u32 } else { 0_u32 };
        rename_information_buffer(dir, target, replace_if_exists)
    }

    fn rename_information_buffer(dir: &File, target: &OsStr, flags: u32) -> Vec<u8> {
        // FILE_RENAME_INFORMATION is a variable-length structure: FileName is declared [u16; 1]
        // but carries the whole leaf, so it cannot be written as a plain value and the buffer is
        // laid out by hand. The offsets are taken from the crate's own struct rather than spelled
        // as literals, so the compiler derives them and a layout change cannot silently desync.
        // NtSetInformationFile requires at least the padded struct size, even when a short leaf
        // ends before its trailing padding.
        const ROOT_DIRECTORY_OFFSET: usize =
            std::mem::offset_of!(FILE_RENAME_INFORMATION, RootDirectory);
        const FILE_NAME_LENGTH_OFFSET: usize =
            std::mem::offset_of!(FILE_RENAME_INFORMATION, FileNameLength);
        const FILE_NAME_OFFSET: usize = std::mem::offset_of!(FILE_RENAME_INFORMATION, FileName);

        let wide: Vec<u16> = target.encode_wide().collect();
        let name_bytes = wide.len() * std::mem::size_of::<u16>();
        let buffer_len =
            (FILE_NAME_OFFSET + name_bytes).max(std::mem::size_of::<FILE_RENAME_INFORMATION>());
        let mut buffer = vec![0_u8; buffer_len];
        unsafe {
            std::ptr::write_unaligned(buffer.as_mut_ptr().cast::<u32>(), flags);
            std::ptr::write_unaligned(
                buffer
                    .as_mut_ptr()
                    .add(ROOT_DIRECTORY_OFFSET)
                    .cast::<HANDLE>(),
                dir.as_raw_handle() as HANDLE,
            );
            std::ptr::write_unaligned(
                buffer
                    .as_mut_ptr()
                    .add(FILE_NAME_LENGTH_OFFSET)
                    .cast::<u32>(),
                name_bytes as u32,
            );
            std::ptr::copy_nonoverlapping(
                wide.as_ptr().cast::<u8>(),
                buffer.as_mut_ptr().add(FILE_NAME_OFFSET),
                name_bytes,
            );
        }
        buffer
    }

    fn set_rename_information(
        temp: &impl crate::infra::inode_ownership::NativeFile,
        buffer: &[u8],
        information_class: windows_sys::Wdk::Storage::FileSystem::FILE_INFORMATION_CLASS,
    ) -> i32 {
        let mut status_block: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        unsafe {
            NtSetInformationFile(
                temp.as_raw_handle() as HANDLE,
                &mut status_block,
                buffer.as_ptr().cast(),
                buffer.len() as u32,
                information_class,
            )
        }
    }

    fn classify_rename_status(
        status: i32,
        dir: &File,
        target: &OsStr,
        mode: AtomicFileMode,
        workspace_name: bool,
    ) -> Result<(), Error> {
        if status != 0 {
            if (workspace_name || mode == AtomicFileMode::CreateWorkspaceSidecar)
                && status == windows_sys::Win32::Foundation::STATUS_OBJECT_NAME_COLLISION
            {
                return Err(Error::Conflict(WORKSPACE_FILE_NAME_TAKEN.into()));
            }
            if mode == AtomicFileMode::Create
                && status == windows_sys::Win32::Foundation::STATUS_OBJECT_NAME_COLLISION
            {
                if let Some(actual) = target_stat(dir, target, mode)? {
                    return Err(atomic_create_collision_error(target_regular(&actual)));
                }
            }
            return Err(windows_open_status_error(status));
        }
        Ok(())
    }

    fn delete_temp(temp: &impl std::os::windows::io::AsRawHandle) -> Result<(), Error> {
        #[cfg(test)]
        if CREATED_TEST_CONTROLS.with(|slot| std::mem::take(&mut slot.borrow_mut().cleanup_failure))
        {
            return Err(Error::Io(Box::new(std::io::Error::other(
                "injected created-file disposition failure",
            ))));
        }
        let status = classic_disposition(temp);
        if status != 0 {
            return Err(windows_open_status_error(status));
        }
        Ok(())
    }

    fn classic_disposition(temp: &impl std::os::windows::io::AsRawHandle) -> i32 {
        // FILE_DISPOSITION_INFORMATION is a single BOOLEAN DeleteFile; the struct says that,
        // where a bare [1_u8] left the reader to infer both the layout and the meaning.
        let disposition = FILE_DISPOSITION_INFORMATION { DeleteFile: true };
        let mut status_block: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        unsafe {
            NtSetInformationFile(
                temp.as_raw_handle() as HANDLE,
                &mut status_block,
                std::ptr::addr_of!(disposition).cast(),
                std::mem::size_of::<FILE_DISPOSITION_INFORMATION>() as u32,
                FileDispositionInformation,
            )
        }
    }

    fn map_create_collision(error: Error) -> Error {
        match error {
            Error::Conflict(message) if message == "Windows object name collision" => Error::Io(
                Box::new(std::io::Error::from(std::io::ErrorKind::AlreadyExists)),
            ),
            other => other,
        }
    }

    fn is_reparse_refusal(error: &Error) -> bool {
        matches!(
            error,
            Error::InvalidInput(message) if message == "reparse points cannot be authorized"
        )
    }

    fn child_delete_access(directory: bool) -> u32 {
        if directory {
            DIRECTORY_ACCESS | DELETE
        } else {
            TARGET_ACCESS
        }
    }

    fn directory_open_access(writable: bool) -> u32 {
        if writable {
            DIRECTORY_ACCESS
        } else {
            READ_ONLY_ACCESS
        }
    }

    fn regular_file_access(access: RegularFileAccess) -> u32 {
        match access {
            RegularFileAccess::ReadOnly => READ_ONLY_ACCESS,
            RegularFileAccess::ReadWrite => {
                READ_ONLY_ACCESS | windows_sys::Win32::Foundation::GENERIC_WRITE
            }
        }
    }

    fn type_mismatch(conflict: bool) -> Error {
        if conflict {
            Error::Conflict("workspace entry changed concurrently".into())
        } else {
            Error::InvalidInput("workspace entry has an unexpected file type".into())
        }
    }

    fn opened_is_disk(file: &File) -> bool {
        unsafe { GetFileType(file.as_raw_handle() as HANDLE) == FILE_TYPE_DISK }
    }

    fn open_expected_child(
        parent: &File,
        name: &OsStr,
        directory: bool,
        conflict: bool,
    ) -> Result<File, Error> {
        // `NtCreateFile` takes the expected object kind from `CreateOptions`
        // (`FILE_DIRECTORY_FILE` / `FILE_NON_DIRECTORY_FILE`), never from the access mask, so
        // both kinds are probed with the identical read-only mask.
        match open_windows_child(
            parent,
            name,
            FILE_OPEN,
            READ_ONLY_ACCESS,
            null(),
            directory,
            true,
        ) {
            Ok(file) => {
                if !directory && !opened_is_disk(&file) {
                    return Err(type_mismatch(conflict));
                }
                Ok(file)
            }
            // A directory that was identity-checked at capability issue and is a junction by the
            // time the mutation opens it is a concurrent swap, not a bad argument: callers that
            // asked for the conflict form (`open_verified_parent`, `assert_entry_identity`) get a
            // retryable `Conflict`, matching the unix arm's non-directory leaf mapping. Identity
            // probing keeps the `InvalidInput` form, as unix `entry_identity_at` does for a symlink.
            Err(error) if is_reparse_refusal(&error) => {
                if conflict {
                    Err(type_mismatch(true))
                } else {
                    Err(error)
                }
            }
            // Re-probe with the opposite `CreateOptions` kind: succeeding there means the leaf
            // exists but is the other kind, which is a type mismatch rather than the open error.
            Err(error) => match open_windows_child(
                parent,
                name,
                FILE_OPEN,
                READ_ONLY_ACCESS,
                null(),
                !directory,
                true,
            ) {
                Ok(_) => Err(type_mismatch(conflict)),
                Err(_) => Err(error),
            },
        }
    }

    fn unlink_posix(file: &File) -> Result<(), Error> {
        let disposition = FILE_DISPOSITION_INFORMATION_EX {
            Flags: FILE_DISPOSITION_DELETE
                | FILE_DISPOSITION_POSIX_SEMANTICS
                | FILE_DISPOSITION_IGNORE_READONLY_ATTRIBUTE,
        };
        let mut status_block: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let status = ex_nt_status(|| unsafe {
            NtSetInformationFile(
                file.as_raw_handle() as HANDLE,
                &mut status_block,
                std::ptr::addr_of!(disposition).cast(),
                std::mem::size_of::<FILE_DISPOSITION_INFORMATION_EX>() as u32,
                FileDispositionInformationEx,
            )
        });
        #[cfg(test)]
        note_test_ex_status(status);
        let status = if status != 0 && ex_status_is_unsupported(status) {
            classic_nt_status(|| classic_disposition(file))
        } else {
            status
        };
        if status != 0 {
            return Err(windows_open_status_error(status));
        }
        Ok(())
    }

    pub(super) struct EnumeratedEntry<N = OsString> {
        pub name: N,
        pub identity: (u64, u64),
        /// The one kind enum: the enumerator and the platform-neutral `DirectoryEntry` classify
        /// exactly the same three cases, so there is no second type to keep in step.
        pub kind: DirectoryEntryKind,
        /// Raw `FILE_ID_BOTH_DIR_INFORMATION.LastWriteTime`: a FILETIME, i.e. 100-nanosecond
        /// ticks since 1601-01-01 UTC. Converted by `filetime_to_unix_seconds` before it
        /// reaches a `DirectoryEntry`; the renderer reads that value as Unix seconds.
        pub last_write_time: i64,
    }

    type BorrowedEnumeratedEntry<'a> = EnumeratedEntry<&'a [u16]>;

    impl EnumeratedEntry<&[u16]> {
        pub(super) fn into_owned(self) -> EnumeratedEntry {
            EnumeratedEntry {
                name: OsString::from_wide(self.name),
                identity: self.identity,
                kind: self.kind,
                last_write_time: self.last_write_time,
            }
        }
    }

    /// Seconds between the FILETIME epoch (1601-01-01) and the Unix epoch (1970-01-01).
    const FILETIME_EPOCH_OFFSET_SECONDS: i64 = 11_644_473_600;
    const FILETIME_TICKS_PER_SECOND: i64 = 10_000_000;

    /// Converts a FILETIME tick count to Unix epoch seconds. A tick count handed to the
    /// renderer unconverted renders as a date centuries in the future, so this is the only
    /// path from `LastWriteTime` into `DirectoryEntry::modified_seconds`. Nothing here can
    /// panic: NT may report any `i64`, including a zero or negative timestamp.
    pub(super) fn filetime_to_unix_seconds(ticks: i64) -> i64 {
        ticks
            .div_euclid(FILETIME_TICKS_PER_SECOND)
            .saturating_sub(FILETIME_EPOCH_OFFSET_SECONDS)
    }

    pub(super) fn filetime_bits_to_unix_seconds(ticks: u64) -> i64 {
        filetime_to_unix_seconds(ticks as i64)
    }

    fn enumerated_kind(attributes: u32) -> DirectoryEntryKind {
        if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            DirectoryEntryKind::Other
        } else if attributes & FILE_ATTRIBUTE_DIRECTORY != 0 {
            DirectoryEntryKind::Directory
        } else {
            DirectoryEntryKind::RegularFile
        }
    }

    fn nt_query_directory_file(
        dir: &File,
        status_block: &mut IO_STATUS_BLOCK,
        buffer: &mut AlignedBuffer,
        restart_scan: bool,
    ) -> i32 {
        unsafe {
            NtQueryDirectoryFile(
                dir.as_raw_handle() as HANDLE,
                null_mut(),
                None,
                null(),
                status_block,
                buffer.as_mut_ptr().cast(),
                buffer.len() as u32,
                FileIdBothDirectoryInformation,
                false,
                null(),
                restart_scan,
            )
        }
    }

    /// Parses one `NtQueryDirectoryFile` page. `AlignedBuffer` carries the alignment required by
    /// the headers, which are read as references to `FILE_ID_BOTH_DIR_INFORMATION`. Names stay
    /// borrowed until the callback accepts the entry, so a bound refusal allocates no name.
    fn parse_directory_page<'a>(
        buffer: &'a AlignedBuffer,
        used: usize,
        volume: u64,
        visit: &mut dyn FnMut(BorrowedEnumeratedEntry<'a>) -> Result<(), Error>,
    ) -> Result<(), Error> {
        const FILE_NAME_OFFSET: usize =
            std::mem::offset_of!(FILE_ID_BOTH_DIR_INFORMATION, FileName);
        let buffer_ptr = buffer.as_ptr();
        let mut offset = 0usize;
        if used == 0 {
            return Ok(());
        }
        loop {
            if offset
                .checked_add(FILE_NAME_OFFSET)
                .is_none_or(|end| end > used)
            {
                return Err(Error::Io(Box::new(std::io::Error::other(
                    "directory enumeration entry is truncated",
                ))));
            }
            let header =
                unsafe { &*(buffer_ptr.add(offset) as *const FILE_ID_BOTH_DIR_INFORMATION) };
            let name_bytes = header.FileNameLength as usize;
            if !name_bytes.is_multiple_of(2)
                || offset
                    .checked_add(FILE_NAME_OFFSET)
                    .and_then(|start| start.checked_add(name_bytes))
                    .is_none_or(|end| end > used)
            {
                return Err(Error::Io(Box::new(std::io::Error::other(
                    "directory enumeration file name is truncated",
                ))));
            }
            let name_units = name_bytes / 2;
            let name = unsafe {
                std::slice::from_raw_parts(
                    buffer_ptr.add(offset + FILE_NAME_OFFSET).cast::<u16>(),
                    name_units,
                )
            };
            if name != [b'.' as u16] && name != [b'.' as u16, b'.' as u16] {
                visit(EnumeratedEntry {
                    name,
                    identity: (volume, header.FileId as u64),
                    kind: enumerated_kind(header.FileAttributes),
                    last_write_time: header.LastWriteTime,
                })?;
            }
            if header.NextEntryOffset == 0 {
                return Ok(());
            }
            let next = match offset.checked_add(header.NextEntryOffset as usize) {
                Some(next)
                    if next > offset
                        && next <= used
                        && next.is_multiple_of(std::mem::align_of::<
                            FILE_ID_BOTH_DIR_INFORMATION,
                        >()) =>
                {
                    next
                }
                _ => {
                    return Err(Error::Io(Box::new(std::io::Error::other(
                        "directory enumeration next-entry offset is invalid",
                    ))));
                }
            };
            offset = next;
        }
    }

    /// Reads one directory to exhaustion through `NtQueryDirectoryFile`. `cancellation` is
    /// observed once per page, before the kernel is asked for the next one, so a cancelled
    /// listing stops after at most one outstanding page instead of after the whole directory.
    /// User listings pass an entry limit; removal and install sync pass no limit.
    /// This never recurses; the caller owns the depth bound.
    pub(super) fn enumerate_directory(
        dir: &File,
        cancellation: &CancellationToken,
        limit: Option<usize>,
    ) -> Result<Vec<EnumeratedEntry>, Error> {
        let mut entries = Vec::new();
        visit_directory(dir, cancellation, &mut |entry| {
            if let Some(limit) = limit {
                super::check_directory_listing_bound(entries.len(), limit)?;
            }
            entries.push(entry.into_owned());
            Ok(())
        })?;
        Ok(entries)
    }

    pub(super) fn visit_directory(
        dir: &File,
        cancellation: &CancellationToken,
        visit: &mut dyn FnMut(BorrowedEnumeratedEntry<'_>) -> Result<(), Error>,
    ) -> Result<(), Error> {
        let volume = opened_file_identity(dir)?.0;
        let mut restart_scan = true;
        let mut buffer_len = DIRECTORY_ENUMERATION_START_BYTES;
        let mut overflow_retries = 0_u8;
        loop {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            // `FILE_ID_BOTH_DIR_INFORMATION` has 8-byte alignment and NT lays every entry out
            // 8-aligned relative to the buffer start, which `AlignedBuffer` guarantees.
            let mut buffer = AlignedBuffer::new::<
                { std::mem::align_of::<FILE_ID_BOTH_DIR_INFORMATION>() },
            >(buffer_len);
            let buffer_bytes = buffer.len();
            let mut status_block: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
            let status = nt_query_directory_file(dir, &mut status_block, &mut buffer, restart_scan);
            if status == STATUS_NO_MORE_FILES {
                break;
            }
            if status == STATUS_BUFFER_OVERFLOW {
                overflow_retries = overflow_retries.saturating_add(1);
                if overflow_retries > DIRECTORY_ENUMERATION_OVERFLOW_RETRIES
                    || buffer_len >= DIRECTORY_ENUMERATION_MAX_BYTES
                {
                    return Err(Error::Io(Box::new(std::io::Error::other(
                        "directory enumeration buffer was exhausted",
                    ))));
                }
                buffer_len = buffer_len
                    .saturating_mul(2)
                    .min(DIRECTORY_ENUMERATION_MAX_BYTES);
                continue;
            }
            if status != 0 {
                return Err(windows_open_status_error(status));
            }
            overflow_retries = 0;
            let used = status_block.Information.min(buffer_bytes);
            parse_directory_page(&buffer, used, volume, &mut |entry| {
                if cancellation.is_cancelled() {
                    return Err(Error::Cancellation);
                }
                visit(entry)
            })?;
            restart_scan = false;
        }
        Ok(())
    }

    /// One directory read against a retained handle. The NT enumeration itself is
    /// `enumerate_directory`, which recursive removal shares; this only applies `keep`,
    /// observes cancellation between entries, and converts each entry into the
    /// platform-neutral snapshot. The recursive depth bound belongs to the caller.
    pub(super) fn read_directory_entries(
        dir: &File,
        cancellation: &CancellationToken,
        limit: Option<usize>,
        keep: &mut dyn FnMut(&OsStr) -> bool,
    ) -> Result<Vec<DirectoryEntry>, Error> {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let enumerated = enumerate_directory(dir, cancellation, limit)?;
        let mut result = Vec::with_capacity(enumerated.len());
        for entry in enumerated {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if !keep(&entry.name) {
                continue;
            }
            result.push(DirectoryEntry {
                name: entry.name,
                // A junction carries FILE_ATTRIBUTE_DIRECTORY as well; `enumerated_kind`
                // reads the reparse bit first, so it arrives here as `Other` and the listing
                // skips it exactly as unix skips a symlink.
                kind: entry.kind,
                // The composed (volume serial, FileId) tuple, not a raw FileId: it has to equal
                // `opened_file_identity` on the same child or every later confirmation fails.
                identity: entry.identity,
                modified_seconds: filetime_to_unix_seconds(entry.last_write_time),
            });
        }
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        Ok(result)
    }

    pub(super) fn open_writable_parent(path: &Path) -> Result<File, Error> {
        open_directory_path(path.parent().unwrap_or_else(|| Path::new(".")), true)
    }

    pub(super) fn open_writable_leaf_directory(parent: &File, name: &OsStr) -> Result<File, Error> {
        open_windows_child(
            parent,
            name,
            FILE_OPEN,
            DIRECTORY_ACCESS,
            null(),
            true,
            true,
        )
    }

    pub(super) fn open_directory_child(
        parent: &File,
        name: &OsStr,
        writable: bool,
    ) -> Result<File, Error> {
        open_windows_child(
            parent,
            name,
            FILE_OPEN,
            directory_open_access(writable),
            null(),
            true,
            true,
        )
    }

    pub(super) fn create_dir_at_committed(
        parent: &File,
        name: &OsStr,
    ) -> Result<AtomicFileOutcome, Error> {
        drop(create_directory_child(parent, name)?);
        Ok(super::parent_sync_as_atomic_outcome(parent))
    }

    pub(super) fn create_directory_child(parent: &File, name: &OsStr) -> Result<File, Error> {
        open_windows_child(
            parent,
            name,
            FILE_CREATE,
            DIRECTORY_ACCESS,
            null(),
            true,
            true,
        )
        .map_err(map_create_collision)
    }

    fn unlink_windows_child_at(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
        is_dir: bool,
        access: u32,
        before_unlink: impl FnOnce(&File) -> Result<(), Error>,
    ) -> Result<(), Error> {
        let opened = open_windows_child(parent, name, FILE_OPEN, access, null(), is_dir, true)?;
        if opened_file_identity(&opened)? != expected {
            return Err(Error::Conflict(
                "workspace entry changed concurrently".into(),
            ));
        }
        before_unlink(&opened)?;
        unlink_posix(&opened)
    }

    pub(super) fn remove_empty_directory_at(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
    ) -> Result<(), Error> {
        super::single_leaf(name)?;
        assert_entry_identity(parent, name, expected, true)?;
        unlink_windows_child_at(
            parent,
            name,
            expected,
            true,
            child_delete_access(true),
            |opened| {
                if !enumerate_directory(opened, &CancellationToken::new(), None)?.is_empty() {
                    return Err(Error::Conflict("workspace directory is not empty".into()));
                }
                Ok(())
            },
        )?;
        super::sync_parent_after_workspace_removal(parent)
    }

    pub(super) fn entry_observation_at(
        parent: &File,
        name: &OsStr,
        dir: bool,
    ) -> Result<((u64, u64), i64), Error> {
        use std::os::windows::fs::MetadataExt;
        let opened = open_expected_child(parent, name, dir, false)?;
        let identity = opened_file_identity(&opened)?;
        let modified_seconds = filetime_bits_to_unix_seconds(opened.metadata()?.last_write_time());
        Ok((identity, modified_seconds))
    }

    pub(super) fn assert_entry_identity(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
        dir: bool,
    ) -> Result<(), Error> {
        let opened = open_expected_child(parent, name, dir, true)?;
        if opened_file_identity(&opened)? != expected {
            return Err(Error::Conflict(
                "workspace entry changed concurrently".into(),
            ));
        }
        Ok(())
    }

    pub(super) fn open_regular_at(
        parent: &File,
        name: &OsStr,
        access: RegularFileAccess,
    ) -> Result<File, Error> {
        let opened = open_windows_child(
            parent,
            name,
            FILE_OPEN,
            regular_file_access(access),
            null(),
            false,
            true,
        )?;
        if !opened_is_disk(&opened) {
            return Err(Error::InvalidInput("target must be a regular file".into()));
        }
        Ok(opened)
    }

    pub(super) fn open_or_create_regular_at(
        parent: &File,
        name: &OsStr,
    ) -> Result<OwnedFile, Error> {
        for _ in 0..OPEN_OR_CREATE_RETRIES {
            #[cfg(test)]
            CREATED_TEST_CONTROLS.with(|slot| {
                if let Some(hook) = slot.borrow_mut().before_existing_open.as_mut() {
                    hook();
                }
            });
            match open_regular_at(parent, name, RegularFileAccess::ReadWrite) {
                Ok(file) => return crate::infra::inode_ownership::own_windows(file),
                Err(error) if error.is_missing_entry() => {}
                Err(error) => return Err(error),
            }
            #[cfg(test)]
            run_created_hook(true);
            match create_regular_at(parent, name) {
                Ok((file, _)) => return Ok(file),
                Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(error),
            }
        }
        Err(Error::Conflict("file kept changing while opening".into()))
    }

    pub(super) fn create_regular_at(
        parent: &File,
        name: &OsStr,
    ) -> Result<(OwnedFile, (u64, u64)), Error> {
        let created = open_windows_child(
            parent,
            name,
            FILE_CREATE,
            regular_file_access(RegularFileAccess::ReadWrite) | DELETE,
            null(),
            false,
            true,
        )
        .map_err(map_create_collision)?;
        let created = admit_created(created, name, CreatedFileMode::Regular)?;
        let identity = created.identity();
        Ok((created, identity))
    }

    enum CreatedFileMode {
        Regular,
        PrivateTemp,
    }

    fn reopen_created_regular(created: &File) -> Result<File, Error> {
        #[cfg(test)]
        if CREATED_TEST_CONTROLS.with(|slot| std::mem::take(&mut slot.borrow_mut().reopen_failure))
        {
            return Err(Error::Conflict(
                "injected created-file reopen failure".into(),
            ));
        }
        // Reopen the held object without a pathname lookup. Share DELETE while its cleanup
        // owner is live, but omit DELETE access so the returned owner permits strict probes.
        // Omitting FILE_FLAG_OVERLAPPED preserves ordinary synchronous reads and writes.
        let handle = unsafe {
            ReOpenFile(
                created.as_raw_handle() as HANDLE,
                regular_file_access(RegularFileAccess::ReadWrite),
                FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                FILE_FLAG_OPEN_REPARSE_POINT,
            )
        };
        if handle == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error().into());
        }
        // SAFETY: ReOpenFile returned a new owned handle, distinct from the cleanup owner.
        Ok(unsafe { File::from_raw_handle(handle as RawHandle) })
    }

    fn admit_created(
        mut created: File,
        name: &OsStr,
        mode: CreatedFileMode,
    ) -> Result<OwnedFile, Error> {
        let mut cleanup_owner = None;
        let validation = (|| {
            #[cfg(test)]
            run_created_hook(false);
            if let CreatedFileMode::Regular = mode {
                let ordinary = reopen_created_regular(&created)?;
                cleanup_owner = Some(std::mem::replace(&mut created, ordinary));
            }
            if !opened_is_disk(&created) {
                return Err(Error::InvalidInput(
                    "created file must be a regular file".into(),
                ));
            }
            #[cfg(test)]
            created_identity_fault()?;
            let identity = opened_file_identity(&created)?;
            Ok(identity)
        })();
        let (primary, created) = match validation {
            Ok(identity) => {
                match crate::infra::inode_ownership::own_windows_created(created, identity) {
                    Ok(owner) => {
                        // Admission succeeded. Release the DELETE-capable creator before handoff.
                        drop(cleanup_owner);
                        return Ok(owner);
                    }
                    Err(failure) => failure,
                }
            }
            Err(error) => (error, created),
        };
        let created = if let Some(original) = cleanup_owner {
            // Close the secondary handle before disposing the original created object.
            drop(created);
            original
        } else {
            created
        };
        let removal = delete_temp(&created);
        drop(created);
        Err(super::created_leaf_error_after_cleanup(
            primary,
            removal,
            "exclusive create",
            name,
        ))
    }

    #[cfg(test)]
    #[derive(Default)]
    pub(super) struct CreatedTestControls {
        pub(super) reopen_failure: bool,
        pub(super) identity_failure: bool,
        pub(super) cleanup_failure: bool,
        pub(super) after_create: Option<Box<dyn FnOnce()>>,
        pub(super) before_create: Option<Box<dyn FnMut()>>,
        pub(super) before_existing_open: Option<Box<dyn FnMut()>>,
    }
    #[cfg(test)]
    thread_local! {
        pub(super) static CREATED_TEST_CONTROLS: std::cell::RefCell<CreatedTestControls> = std::cell::RefCell::new(CreatedTestControls::default());
    }
    #[cfg(test)]
    fn run_created_hook(before: bool) {
        if before {
            CREATED_TEST_CONTROLS.with(|slot| {
                if let Some(hook) = slot.borrow_mut().before_create.as_mut() {
                    hook();
                }
            });
            return;
        }
        let hook = CREATED_TEST_CONTROLS.with(|slot| slot.borrow_mut().after_create.take());
        if let Some(hook) = hook {
            hook();
        }
    }
    #[cfg(test)]
    fn created_identity_fault() -> Result<(), Error> {
        let fail = CREATED_TEST_CONTROLS
            .with(|slot| std::mem::take(&mut slot.borrow_mut().identity_failure));
        if fail {
            Err(Error::Conflict(
                "injected created-file identity failure".into(),
            ))
        } else {
            Ok(())
        }
    }

    pub(super) fn open_verified_parent(
        path: &Path,
        expected: (u64, u64),
        directory: bool,
        access: ParentAccess,
    ) -> Result<(File, OsString), Error> {
        let writable = match access {
            ParentAccess::Readable => false,
            ParentAccess::Writable => true,
        };
        let parent =
            open_directory_path(path.parent().unwrap_or_else(|| Path::new(".")), writable)?;
        let leaf = path
            .file_name()
            .filter(|name| !name.is_empty())
            .ok_or_else(|| Error::InvalidInput("workspace entry needs a leaf name".into()))?
            .to_os_string();
        let opened = open_expected_child(&parent, &leaf, directory, true)?;
        if opened_file_identity(&opened)? != expected {
            return Err(Error::Conflict(
                "workspace entry changed concurrently".into(),
            ));
        }
        Ok((parent, leaf))
    }

    /// The parent is opened read-only: it only proves the leaf's identity and is dropped, and
    /// demanding `GENERIC_WRITE` on it refused every home directory, because a standard user
    /// may not write `C:\Users` (f-20261207-03). Write access is requested on the leaf only.
    pub(super) fn open_writable_verified_directory(
        path: &Path,
        expected: (u64, u64),
    ) -> Result<VerifiedDir, Error> {
        let (parent, leaf) = open_verified_parent(path, expected, true, ParentAccess::Readable)?;
        let opened = open_writable_leaf_directory(&parent, &leaf)?;
        VerifiedDir::new(opened, expected)
    }

    pub(super) fn rename_entry_at(
        source_parent: &File,
        source: &OsStr,
        expected: (u64, u64),
        source_is_dir: bool,
        target_parent: &File,
        target: &OsStr,
        workspace_name: bool,
    ) -> Result<AtomicFileOutcome, Error> {
        let distinct_parents =
            opened_file_identity(source_parent)? != opened_file_identity(target_parent)?;
        assert_entry_identity(source_parent, source, expected, source_is_dir)?;
        let mut opened = open_windows_child(
            source_parent,
            source,
            FILE_OPEN,
            child_delete_access(source_is_dir),
            null(),
            source_is_dir,
            true,
        )?;
        if opened_file_identity(&opened)? != expected {
            return Err(Error::Conflict(
                "workspace entry changed concurrently".into(),
            ));
        }
        rename_child_with_mode(
            target_parent,
            &mut opened,
            source,
            target,
            false,
            AtomicFileMode::Replace,
            workspace_name,
        )?;
        Ok(super::sync_rename_parents(
            source_parent,
            target_parent,
            distinct_parents,
        ))
    }

    pub(super) fn rename_optional_regular_at(
        source_parent: &File,
        source: &OsStr,
        target_parent: &File,
        target: &OsStr,
        workspace_name: bool,
    ) -> Result<Option<AtomicFileOutcome>, Error> {
        let mut opened = match open_windows_child(
            source_parent,
            source,
            FILE_OPEN,
            child_delete_access(false),
            null(),
            false,
            true,
        ) {
            Ok(opened) => opened,
            Err(error) if error.is_missing_entry() => return Ok(None),
            Err(error) => return Err(error),
        };
        if !opened_is_disk(&opened) {
            return Err(Error::InvalidInput(
                "workspace sidecar must be a regular file".into(),
            ));
        }
        let distinct_parents =
            opened_file_identity(source_parent)? != opened_file_identity(target_parent)?;
        rename_child_with_mode(
            target_parent,
            &mut opened,
            source,
            target,
            false,
            AtomicFileMode::Replace,
            workspace_name,
        )?;
        Ok(Some(super::sync_rename_parents(
            source_parent,
            target_parent,
            distinct_parents,
        )))
    }

    fn remove_regular_child(
        parent: &File,
        entry: &EnumeratedEntry,
        removed_entries: &mut usize,
    ) -> Result<(), Error> {
        let opened = open_windows_child(
            parent,
            &entry.name,
            FILE_OPEN,
            child_delete_access(false),
            null(),
            false,
            true,
        )?;
        if opened_file_identity(&opened)? != entry.identity {
            return Err(Error::Conflict(
                "directory cleanup entry changed concurrently".into(),
            ));
        }
        if !opened_is_disk(&opened) {
            return Err(Error::InvalidInput(
                "directory cleanup rejects links and special files".into(),
            ));
        }
        unlink_posix(&opened)?;
        *removed_entries += 1;
        Ok(())
    }

    fn remove_windows_tree_at(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
        depth: usize,
        parent_volume: u64,
        removed_entries: &mut usize,
    ) -> Result<(), Error> {
        ensure_remove_tree_depth(depth, MAX_REMOVE_TREE_DEPTH)?;
        let child = open_windows_child(
            parent,
            name,
            FILE_OPEN,
            child_delete_access(true),
            null(),
            true,
            true,
        )?;
        let opened_identity = opened_file_identity(&child)?;
        if opened_identity.0 != parent_volume {
            log::warn!("recursive delete stopped at a mount point");
            return Err(Error::InvalidInput(
                "directory cleanup refuses to cross a mount".into(),
            ));
        }
        if opened_identity != expected {
            return Err(Error::Conflict(
                "directory cleanup entry changed concurrently".into(),
            ));
        }
        // B4 scopes cancellation to the single-directory listing read: a half-cancelled
        // recursive unlink would leave a partially removed tree behind, so the removal walk
        // enumerates with a token that is never cancelled.
        for entry in enumerate_directory(&child, &CancellationToken::new(), None)? {
            // Unix checks this at the recursive entry point for both files and directories. A
            // Windows file was previously removed directly from this loop, allowing a file at
            // the boundary depth to evade the shared traversal bound.
            ensure_remove_tree_depth(depth.saturating_add(1), MAX_REMOVE_TREE_DEPTH)?;
            match entry.kind {
                DirectoryEntryKind::Other => {
                    return Err(Error::InvalidInput(
                        "directory cleanup rejects links and special files".into(),
                    ));
                }
                DirectoryEntryKind::RegularFile => {
                    remove_regular_child(&child, &entry, removed_entries)?;
                }
                DirectoryEntryKind::Directory => {
                    remove_windows_tree_at(
                        &child,
                        &entry.name,
                        entry.identity,
                        depth + 1,
                        opened_identity.0,
                        removed_entries,
                    )?;
                }
            }
        }
        unlink_posix(&child)?;
        *removed_entries += 1;
        Ok(())
    }

    /// A directory-entry observation the install driver keeps alive: the retained handle pins the
    /// observed object so its identity cannot be recycled between the observation and the commit.
    /// A non-directory leaf is observed only so the driver can refuse it, so its identity is
    /// carried but never read.
    pub(super) struct WindowsDirEntry {
        _pin: File,
        identity: (u64, u64),
        is_directory: bool,
    }

    /// `NtCreateFile` reports a non-directory at a directory-only leaf as
    /// `STATUS_NOT_A_DIRECTORY`, which the single classifier maps to `ERROR_DIRECTORY`.
    fn not_a_directory(error: &Error) -> bool {
        matches!(
            error,
            Error::Io(error) if error.raw_os_error() == Some(ERROR_DIRECTORY as i32)
        )
    }

    /// Observe one leaf for the install driver. A directory opens with delete access so the
    /// commit can rename it; any other kind opens non-directory just far enough to confirm it is
    /// not a directory, which is what the driver refuses; an absent leaf is `None`. A reparse
    /// point is refused in place, like every other no-follow walk in this module.
    fn directory_entry_at(dir: &File, name: &OsStr) -> Result<Option<WindowsDirEntry>, Error> {
        match open_windows_child(
            dir,
            name,
            FILE_OPEN,
            child_delete_access(true),
            null(),
            true,
            true,
        ) {
            Ok(handle) => {
                if is_reparse_point(&handle.metadata().map_err(io)?) {
                    return Err(Error::InvalidInput(
                        "reparse points cannot be authorized".into(),
                    ));
                }
                Ok(Some(WindowsDirEntry {
                    identity: opened_file_identity(&handle)?,
                    _pin: handle,
                    is_directory: true,
                }))
            }
            Err(error) if error.is_missing_entry() => Ok(None),
            Err(error) if not_a_directory(&error) => {
                let handle =
                    open_windows_child(dir, name, FILE_OPEN, TARGET_ACCESS, null(), false, true)?;
                Ok(Some(WindowsDirEntry {
                    identity: opened_file_identity(&handle)?,
                    _pin: handle,
                    is_directory: false,
                }))
            }
            Err(error) => Err(error),
        }
    }

    /// Durably flush a staged tree before it becomes the live destination. The walk refuses links
    /// and special files and is depth-bounded exactly like the cleanup walk, so a planted reparse
    /// point cannot smuggle in a tree the later cleanup would then have to remove.
    pub(super) fn sync_windows_tree(dir: &File, depth: usize) -> Result<(), Error> {
        for entry in enumerate_directory(dir, &CancellationToken::new(), None)? {
            ensure_remove_tree_depth(depth.saturating_add(1), MAX_REMOVE_TREE_DEPTH)?;
            match entry.kind {
                DirectoryEntryKind::Other => {
                    return Err(Error::InvalidInput(
                        "directory install rejects links and special files".into(),
                    ));
                }
                DirectoryEntryKind::RegularFile => {
                    let file = open_windows_child(
                        dir,
                        &entry.name,
                        FILE_OPEN,
                        regular_file_access(RegularFileAccess::ReadWrite),
                        null(),
                        false,
                        true,
                    )?;
                    if opened_file_identity(&file)? != entry.identity {
                        return Err(Error::Conflict(
                            "directory install entry changed concurrently".into(),
                        ));
                    }
                    file.sync_all().map_err(io)?;
                }
                DirectoryEntryKind::Directory => {
                    let child = open_windows_child(
                        dir,
                        &entry.name,
                        FILE_OPEN,
                        DIRECTORY_ACCESS,
                        null(),
                        true,
                        true,
                    )?;
                    if opened_file_identity(&child)? != entry.identity {
                        return Err(Error::Conflict(
                            "directory install entry changed concurrently".into(),
                        ));
                    }
                    sync_windows_tree(&child, depth + 1)?;
                    sync_file(&child).map_err(io)?;
                }
            }
        }
        sync_file(dir).map_err(io)
    }

    struct WindowsDirInstallAdapter;

    impl DirInstallAdapter for WindowsDirInstallAdapter {
        type Entry = WindowsDirEntry;

        fn target_stat(&self, dir: &File, name: &OsStr) -> Result<Option<Self::Entry>, Error> {
            directory_entry_at(dir, name)
        }

        fn is_directory(&self, entry: &Self::Entry) -> bool {
            entry.is_directory
        }

        fn entry_identity(&self, entry: &Self::Entry) -> (u64, u64) {
            entry.identity
        }

        fn open_source_directory(&self, parent: &File, name: &OsStr) -> Result<File, Error> {
            open_windows_child(
                parent,
                name,
                FILE_OPEN,
                DIRECTORY_ACCESS,
                null(),
                true,
                true,
            )
        }

        fn flush_tree(&self, dir: &File) -> Result<(), Error> {
            sync_windows_tree(dir, 0)
        }

        fn commit(
            &self,
            parent: &File,
            source_name: &OsStr,
            target_name: &OsStr,
            source: &mut Self::Entry,
        ) -> Result<(), Error> {
            rename_child(parent, &mut source._pin, source_name, target_name, false)
        }
    }

    pub(super) fn install_dir_at(
        parent: &File,
        source_name: &OsStr,
        expected_source: (u64, u64),
        target_name: &OsStr,
        committed: &mut bool,
    ) -> Result<(), Error> {
        install_dir_at_driver(
            &WindowsDirInstallAdapter,
            parent,
            source_name,
            expected_source,
            target_name,
            committed,
        )
    }

    pub(super) fn remove_entry_at_counted(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
        is_dir: bool,
    ) -> Result<crate::error::CommittedRemoval, Error> {
        assert_entry_identity(parent, name, expected, is_dir)?;
        let mut removed_entries = 0;
        if is_dir {
            let parent_volume = opened_file_identity(parent)?.0;
            if let Err(cause) = remove_windows_tree_at(
                parent,
                name,
                expected,
                0,
                parent_volume,
                &mut removed_entries,
            ) {
                return if removed_entries == 0 {
                    Err(cause)
                } else {
                    Err(Error::PartialRemoval {
                        removed_entries,
                        cause: Box::new(cause),
                    })
                };
            }
        } else {
            remove_file_unflushed_at(parent, name, expected)?;
            removed_entries = 1;
        }
        Ok(crate::error::CommittedRemoval::new(
            removed_entries,
            super::sync_parent_after_workspace_removal(parent).err(),
        ))
    }

    pub(super) fn remove_file_unflushed_at(
        parent: &File,
        name: &OsStr,
        expected: (u64, u64),
    ) -> Result<(), Error> {
        super::single_leaf(name)?;
        unlink_windows_child_at(
            parent,
            name,
            expected,
            false,
            child_delete_access(false),
            |_| Ok(()),
        )
    }

    pub(super) fn remove_optional_regular_at(parent: &File, name: &OsStr) -> Result<(), Error> {
        let opened = match open_windows_child(
            parent,
            name,
            FILE_OPEN,
            child_delete_access(false),
            null(),
            false,
            true,
        ) {
            Ok(opened) => opened,
            Err(error) if error.is_missing_entry() => return Ok(()),
            Err(error) => return Err(error),
        };
        if !opened_is_disk(&opened) {
            return Err(Error::InvalidInput(
                "workspace sidecar must be a regular file".into(),
            ));
        }
        unlink_posix(&opened)
    }

    fn cleanup(temp: &mut OwnedFile, temp_name: &OsStr, primary: Error) -> Error {
        #[cfg(any(test, feature = "test-support"))]
        let injected = inject_atomic_file(AtomicFileFaultPoint::Cleanup).err();
        #[cfg(not(any(test, feature = "test-support")))]
        let injected: Option<Error> = None;
        let removal = injected.or_else(|| delete_temp(temp).err());
        match removal {
            None => primary,
            Some(cleanup) => operation_and_cleanup_error(temp_name, primary, cleanup),
        }
    }

    fn metadata(temp: &OwnedFile) -> Result<TempMetadata, std::io::Error> {
        use std::os::windows::fs::MetadataExt;
        let identity = opened_file_identity(temp).map_err(as_io)?;
        let stamp = temp.metadata()?.last_write_time();
        record_durability("temp.metadata");
        Ok(TempMetadata {
            identity,
            ctime_nanos: i128::from(stamp),
            modified_seconds: filetime_bits_to_unix_seconds(stamp),
        })
    }

    #[cfg(test)]
    pub(super) fn test_security_descriptor(
        file: &impl crate::infra::inode_ownership::NativeFile,
    ) -> Result<Vec<u8>, Error> {
        let descriptor = capture_security_descriptor(file)?;
        Ok(unsafe { std::slice::from_raw_parts(descriptor.as_ptr(), descriptor.len()).to_vec() })
    }

    #[cfg(test)]
    fn get_security_descriptor_dacl(
        descriptor: &AlignedBuffer,
        dacl_present: &mut windows_sys::core::BOOL,
        dacl: &mut *mut ACL,
        dacl_defaulted: &mut windows_sys::core::BOOL,
    ) -> windows_sys::core::BOOL {
        unsafe {
            GetSecurityDescriptorDacl(
                descriptor.as_ptr().cast_mut().cast(),
                dacl_present,
                dacl,
                dacl_defaulted,
            )
        }
    }

    #[cfg(test)]
    fn get_security_descriptor_control(
        descriptor: &AlignedBuffer,
        control: &mut u16,
        revision: &mut u32,
    ) -> windows_sys::core::BOOL {
        unsafe {
            GetSecurityDescriptorControl(descriptor.as_ptr().cast_mut().cast(), control, revision)
        }
    }

    fn get_aligned_acl_ace(acl: &mut AlignedBuffer) -> Result<*mut std::ffi::c_void, Error> {
        let mut ace: *mut std::ffi::c_void = null_mut();
        if unsafe { GetAce(acl.as_mut_ptr().cast(), 0, &mut ace) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if ace.is_null() {
            return Err(std::io::Error::other("ACL has no ACE").into());
        }
        Ok(ace)
    }

    fn set_acl_ace_flags(acl: &mut AlignedBuffer, flags: u8) -> Result<(), Error> {
        if flags == 0 {
            return Ok(());
        }
        let ace = get_aligned_acl_ace(acl)?;
        unsafe {
            (*(ace as *mut windows_sys::Win32::Security::ACCESS_ALLOWED_ACE))
                .Header
                .AceFlags = flags;
        }
        Ok(())
    }

    /// The oracle the DACL assertion compares against. It deliberately goes around
    /// `process_user_sid`'s `OnceLock` rather than reading it, so a wrong cache, a wrong lifetime
    /// or a wrong hand-off between the cache and the ACE is caught; a byte-for-byte copy of the
    /// derivation would add no independence over this and would be a second copy of one concept.
    /// What neither form can catch is a defect *inside* the derivation itself — that is what the
    /// by-name refusal of the well-known wide SIDs below is for.
    #[cfg(test)]
    fn test_process_user_sid() -> Result<Vec<u8>, Error> {
        process_user_sid_uncached()
    }

    #[cfg(test)]
    fn test_well_known_sid(
        sid_type: windows_sys::Win32::Security::WELL_KNOWN_SID_TYPE,
    ) -> Result<Vec<u8>, Error> {
        let mut sid = vec![0_u8; windows_sys::Win32::Security::SECURITY_MAX_SID_SIZE as usize];
        let mut sid_length = sid.len() as u32;
        if unsafe {
            CreateWellKnownSid(
                sid_type,
                null_mut(),
                sid.as_mut_ptr() as PSID,
                &mut sid_length,
            )
        } == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        sid.truncate(sid_length as usize);
        Ok(sid)
    }

    #[cfg(test)]
    pub(super) fn test_security_descriptor_is_creator_only(
        file: &impl crate::infra::inode_ownership::NativeFile,
    ) -> Result<bool, Error> {
        let descriptor = capture_security_descriptor(file)?;
        let mut control = 0_u16;
        let mut revision = 0_u32;
        if get_security_descriptor_control(&descriptor, &mut control, &mut revision) == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if control & SE_DACL_PROTECTED == 0 {
            return Ok(false);
        }
        let mut dacl_present = 0;
        let mut dacl: *mut ACL = null_mut();
        let mut dacl_defaulted = 0;
        let mut ace: *mut std::ffi::c_void = null_mut();
        if get_security_descriptor_dacl(
            &descriptor,
            &mut dacl_present,
            &mut dacl,
            &mut dacl_defaulted,
        ) == 0
        {
            return Err(std::io::Error::last_os_error().into());
        }
        if dacl_present == 0 || dacl.is_null() || unsafe { (*dacl).AceCount } != 1 {
            return Ok(false);
        }
        if unsafe { GetAce(dacl, 0, &mut ace) } == 0 {
            return Err(std::io::Error::last_os_error().into());
        }
        if ace.is_null() {
            return Ok(false);
        }
        let ace_header = unsafe { &*(ace as *const windows_sys::Win32::Security::ACE_HEADER) };
        if u32::from(ace_header.AceType) != ACCESS_ALLOWED_ACE_TYPE {
            return Ok(false);
        }
        let ace = unsafe { &*(ace as *const ACCESS_ALLOWED_ACE) };
        let ace_sid = &ace.SidStart as *const u32 as *mut std::ffi::c_void;
        let expected_sid = test_process_user_sid()?;
        if ace.Mask != FILE_ALL_ACCESS
            || unsafe { EqualSid(ace_sid, expected_sid.as_ptr() as PSID) } == 0
        {
            return Ok(false);
        }
        for (name, sid_type) in [
            ("CREATOR OWNER", WinCreatorOwnerSid),
            ("World", WinWorldSid),
            ("Authenticated Users", WinAuthenticatedUserSid),
            ("Builtin Administrators", WinBuiltinAdministratorsSid),
        ] {
            let sid = test_well_known_sid(sid_type)?;
            if unsafe { EqualSid(ace_sid, sid.as_ptr() as PSID) } != 0 {
                return Err(std::io::Error::other(format!(
                    "private DACL unexpectedly grants {name}"
                ))
                .into());
            }
        }
        Ok(true)
    }

    #[cfg(test)]
    pub(super) fn set_test_parent_inheritable_dacl(parent: &File) -> Result<(), Error> {
        let descriptor = PrivateSecurityDescriptor::new_with_options(
            FILE_ALL_ACCESS,
            (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8,
            false,
        )?;
        set_kernel_object_security(parent, &descriptor.descriptor)
    }

    #[cfg(test)]
    fn open_test_security_target(path: &Path) -> Result<File, Error> {
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(true)
            .access_mode(
                windows_sys::Win32::Foundation::GENERIC_READ
                    | windows_sys::Win32::Foundation::GENERIC_WRITE
                    | READ_CONTROL
                    | WRITE_DAC,
            )
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        options.open(path).map_err(io)
    }

    #[cfg(test)]
    fn apply_test_target_security(file: &File, access: u32) -> Result<(), Error> {
        let descriptor = PrivateSecurityDescriptor::new(access)?;
        set_kernel_object_security(file, &descriptor.descriptor)
    }

    #[cfg(test)]
    pub(super) fn set_test_target_security_descriptor(
        path: &Path,
        access: u32,
    ) -> Result<(), Error> {
        apply_test_target_security(&open_test_security_target(path)?, access)
    }

    /// Holds WRITE_DAC before restricting access so restoration never needs to reopen the target.
    #[cfg(test)]
    pub(crate) struct TestTargetSecurityGuard {
        file: File,
        original: Option<AlignedBuffer>,
    }

    #[cfg(test)]
    impl TestTargetSecurityGuard {
        pub(crate) fn restrict(path: &Path, access: u32) -> Result<Self, Error> {
            let file = open_test_security_target(path)?;
            let original = Some(capture_security_descriptor(&file)?);
            let guard = Self { file, original };
            apply_test_target_security(&guard.file, access)?;
            Ok(guard)
        }

        pub(crate) fn restore(&mut self) -> Result<(), Error> {
            if let Some(original) = &self.original {
                set_kernel_object_security(&self.file, original)?;
                self.original = None;
            }
            Ok(())
        }
    }

    #[cfg(test)]
    impl Drop for TestTargetSecurityGuard {
        fn drop(&mut self) {
            let _ = self.restore();
        }
    }

    impl AtomicReplaceAdapter for WindowsAdapter {
        type Target = Target;
        type Access = AlignedBuffer;

        fn target_stat(
            &self,
            dir: &File,
            target: &OsStr,
            mode: AtomicFileMode,
        ) -> Result<Option<Self::Target>, Error> {
            target_stat(dir, target, mode)
        }

        fn is_regular(&self, target: &Self::Target) -> bool {
            target_regular(target)
        }

        fn target_identity(&self, target: &Self::Target) -> (u64, u64) {
            target.identity
        }

        fn create_temp(
            &self,
            dir: &File,
            original: Option<&Self::Target>,
            access: NewEntryAccess,
        ) -> Result<(OsString, OwnedFile, Option<Self::Access>), Error> {
            create_temp(dir, original, access)
        }

        fn before_write(
            &self,
            _dir: &File,
            temp: &OwnedFile,
            original: Option<&Self::Target>,
        ) -> Result<(), Error> {
            let Some(original) = original else {
                return Ok(());
            };
            #[cfg(any(test, feature = "test-support"))]
            inject_atomic_file(AtomicFileFaultPoint::DaclCapture)?;
            let descriptor = capture_security_descriptor(&original.handle)?;
            #[cfg(any(test, feature = "test-support"))]
            inject_atomic_file(AtomicFileFaultPoint::DaclApply)?;
            set_kernel_object_security(temp, &descriptor)
        }

        fn finalize_metadata(
            &self,
            _dir: &File,
            _target: &OsStr,
            temp: &mut OwnedFile,
            _original: Option<&Self::Target>,
            access: Option<&Self::Access>,
        ) -> Result<(), Error> {
            // A replaced file's DACL was already applied in `before_write`.
            access.map_or(Ok(()), |dacl| set_kernel_object_security(temp, dacl))
        }

        fn rename(
            &self,
            dir: &File,
            temp: &mut OwnedFile,
            temp_name: &OsStr,
            target: &OsStr,
            replace: bool,
            mode: AtomicFileMode,
        ) -> Result<RenameOutcome, Error> {
            rename_child_with_mode(dir, temp, temp_name, target, replace, mode, false)
        }

        fn rename_classic(
            &self,
            dir: &File,
            temp: &mut OwnedFile,
            _temp_name: &OsStr,
            target: &OsStr,
            mode: AtomicFileMode,
        ) -> Result<(), Error> {
            super::single_leaf(target)?;
            let buffer = classic_rename_information_buffer(dir, target, true);
            let status =
                classic_nt_status(|| set_rename_information(temp, &buffer, FileRenameInformation));
            classify_rename_status(status, dir, target, mode, false)
        }

        fn metadata(&self, temp: &OwnedFile) -> Result<TempMetadata, std::io::Error> {
            metadata(temp)
        }

        fn cleanup(
            &self,
            _dir: &File,
            temp_name: &OsStr,
            temp: &mut OwnedFile,
            primary: Error,
        ) -> Error {
            cleanup(temp, temp_name, primary)
        }
    }

    pub(super) fn open_directory_path(path: &Path, writable: bool) -> Result<File, Error> {
        let mut base = PathBuf::new();
        let mut components = path.components().peekable();
        if path.is_absolute() {
            while let Some(component) = components.peek().copied() {
                match component {
                    Component::Prefix(_) | Component::RootDir => {
                        base.push(component.as_os_str());
                        components.next();
                    }
                    _ => break,
                }
            }
        } else {
            base.push(".");
            while matches!(components.peek(), Some(Component::CurDir)) {
                components.next();
            }
        }
        let base_is_final = components.peek().is_none();
        let mut options = OpenOptions::new();
        options
            .read(true)
            .write(writable && base_is_final)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
        let mut dir = options.open(&base).map_err(io)?;
        // FILE_FLAG_OPEN_REPARSE_POINT yields a handle to the link itself instead of following
        // it, but opening a reparse point is not the same as refusing one. open_windows_nofollow
        // refuses it at exactly this step; without the same refusal here a reparse point planted
        // at the base prefix is traversed rather than rejected.
        if is_reparse_point(&dir.metadata().map_err(io)?) {
            return Err(Error::InvalidInput(
                "reparse points cannot be authorized".into(),
            ));
        }
        // DIRECTORY_ACCESS carries GENERIC_WRITE, so a read-only walk must not use it for the
        // intermediate components: demanding write on every ancestor fails under a directory the
        // caller may only read. Only the LAST component is the directory the caller writes into,
        // and the decision is therefore per component -- computing it once before the loop makes
        // every component read-only as soon as the path has any, which denies the final parent the
        // write access its `sync_all` needs. The base open uses the same two-predicate split;
        // this is the same policy as resolve_windows in path_authority/resolved.rs.
        while let Some(component) = components.next() {
            let Component::Normal(name) = component else {
                return Err(Error::InvalidInput(
                    "parent path may not contain traversal components".into(),
                ));
            };
            let last = components.peek().is_none();
            let child_access = if writable && last {
                DIRECTORY_ACCESS
            } else {
                READ_ONLY_ACCESS
            };
            dir = open_windows_child(&dir, name, FILE_OPEN, child_access, null(), true, true)?;
        }
        Ok(dir)
    }

    pub(super) fn replace<F, P>(
        target: &Path,
        precommit: P,
        write_fn: F,
    ) -> Result<AtomicInstalledFile, Error>
    where
        F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
        P: FnOnce() -> Result<(), Error>,
    {
        #[cfg(any(test, feature = "test-support"))]
        inject_atomic_file(AtomicFileFaultPoint::ParentOpen)?;
        let logical_parent = target.parent().unwrap_or_else(|| Path::new("."));
        let dir = open_directory_path(logical_parent, true)?;
        let parent_identity = opened_file_identity(&dir)?;
        let target_name = target
            .file_name()
            .filter(|name| !name.is_empty())
            .ok_or_else(|| Error::InvalidInput("target must name a file".into()))?
            .to_os_string();
        replace_at_driver(
            WindowsAdapter,
            dir,
            target_name,
            AtomicFileMode::Replace,
            NewEntryAccess::Private,
            move || {
                let current = open_directory_path(logical_parent, false)?;
                let current_identity = opened_file_identity(&current)?;
                #[cfg(any(test, feature = "test-support"))]
                let current_identity = current_test_atomic_file_injector()
                    .map(|injector| injector.parent_revalidation_identity(current_identity))
                    .unwrap_or(current_identity);
                if current_identity != parent_identity {
                    return Err(Error::Conflict(
                        "parent directory changed concurrently".into(),
                    ));
                }
                precommit()
            },
            write_fn,
        )
    }

    pub(super) fn replace_at<F, P>(
        dir: File,
        target_name: OsString,
        mode: AtomicFileMode,
        access: NewEntryAccess,
        precommit: P,
        write_fn: F,
    ) -> Result<AtomicInstalledFile, Error>
    where
        F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
        P: FnOnce() -> Result<(), Error>,
    {
        replace_at_driver(
            WindowsAdapter,
            dir,
            target_name,
            mode,
            access,
            precommit,
            write_fn,
        )
    }
}

#[cfg(target_os = "linux")]
pub(crate) use unix::read_fdinfo_mount_id;
#[cfg(all(test, unix))]
pub(crate) use unix::scoped_test_removal_injector;
#[cfg(all(any(test, feature = "test-support"), unix))]
pub(crate) use unix::{current_test_removal_injector, set_test_removal_injector, RemovalInjector};
#[cfg(unix)]
pub(crate) use unix::{
    metadata_identity, raw_libc_stat_identity, raw_mode_from, raw_stat_identity,
    MAX_REMOVE_TREE_DEPTH,
};
#[cfg(all(test, unix))]
pub(crate) use unix::{RemovalFault, RemovalFaultPoint};
#[cfg(all(test, windows))]
pub(crate) use win::TestTargetSecurityGuard;
#[cfg(windows)]
pub(crate) use win::MAX_REMOVE_TREE_DEPTH;

pub fn atomic_replace_with_precommit<F, P>(
    target: &Path,
    precommit: P,
    write_fn: F,
) -> Result<AtomicFileOutcome, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    #[cfg(unix)]
    {
        unix::replace(target, precommit, write_fn).map(|installed| installed.outcome)
    }
    #[cfg(windows)]
    {
        win::replace(target, precommit, write_fn).map(|installed| installed.outcome)
    }
}
pub fn atomic_replace<F>(target: &Path, write_fn: F) -> Result<AtomicFileOutcome, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
{
    atomic_replace_with_precommit(target, || Ok(()), write_fn)
}

/// Replaces `target` with `contents` only when the bytes on disk differ. The Specta binding
/// export runs on every debug start and inside `pnpm bindings:check`; an unconditional rewrite
/// gives the tracked file a new mtime, which refuses any gate receipt measured beside it
/// (`f-20260906-06`). An uncertain commit is an error that says the file may already be
/// replaced: the caller is a check that must not pass on an uncertain write.
/// Rebuilt durability errors preserve missing-entry classification and other I/O kinds.
#[cfg(any(debug_assertions, test))]
pub fn write_if_changed(target: &Path, contents: &str) -> Result<(), Error> {
    match std::fs::read(target) {
        Ok(existing) if existing == contents.as_bytes() => return Ok(()),
        Ok(_) => {}
        Err(error) if crate::error::is_missing_entry_io(&error) => {}
        Err(error) => return Err(error.into()),
    }
    match atomic_replace(target, |file| {
        file.write_all(contents.as_bytes()).map_err(Error::from)
    })? {
        AtomicFileOutcome::DurableCommit => Ok(()),
        AtomicFileOutcome::CommittedDurabilityUncertain(error) => {
            Err(crate::error::sanitized_io_error(
                &error,
                format!("replaced, but durability is uncertain: {error}"),
            )
            .into())
        }
    }
}

pub(crate) fn single_leaf(leaf: &OsStr) -> Result<(), Error> {
    if cfg!(windows) {
        if let Some(reason) = crate::infra::path_authority::windows_component_refusal(leaf) {
            return Err(Error::InvalidInput(reason.into()));
        }
    }
    if leaf.is_empty() || Path::new(leaf).file_name() != Some(leaf) {
        return Err(Error::InvalidInput(
            "leaf name must be one component".into(),
        ));
    }
    Ok(())
}

/// One-shot native save-dialog destination: the no-follow parent descriptor opened when the
/// dialog choice arrived, plus its single-component leaf. No pathname is retained for the write,
/// so a later swap of the parent spelling cannot redirect it.
#[derive(Debug)]
pub(crate) struct NativeExportDest {
    parent: File,
    leaf: OsString,
}

impl NativeExportDest {
    /// Checks the extension before opening anything, then pins the parent without following a
    /// final link.
    pub(crate) fn from_save_path(
        path: std::path::PathBuf,
        expected_extension: &str,
    ) -> Result<Self, Error> {
        if path.extension().and_then(|value| value.to_str()) != Some(expected_extension) {
            return Err(Error::InvalidInput(format!(
                "export must use .{expected_extension} extension"
            )));
        }
        let leaf = path
            .file_name()
            .ok_or_else(|| Error::InvalidInput("leaf name must be one component".into()))?
            .to_os_string();
        single_leaf(&leaf)?;
        let parent = open_parent_no_follow(&path)?;
        Ok(Self { parent, leaf })
    }

    pub(crate) fn replace<F>(&self, write_fn: F) -> Result<AtomicFileOutcome, Error>
    where
        F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    {
        atomic_replace_at(
            &self.parent,
            &self.leaf,
            NewEntryAccess::FolderDefault,
            write_fn,
        )
    }
}

/// Replaces one leaf below a directory descriptor the caller already opened (authority-validated,
/// or a one-shot native-dialog parent). No mutable parent pathname is reopened between that open
/// and the final `renameat`.
pub fn atomic_replace_at<F>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    write_fn: F,
) -> Result<AtomicFileOutcome, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
{
    atomic_replace_at_with_precommit(parent, leaf, access, || Ok(()), write_fn)
}

/// Mutating workspace primitives.  Each one accepts an already-opened parent directory and
/// performs the final lookup relative to that descriptor with `NOFOLLOW`.  `expected`, when
/// supplied, is checked immediately before the namespace mutation; it is the identity captured
/// by the path authority when the opaque workspace capability was issued.
#[cfg(windows)]
pub(crate) fn open_verified_parent(
    path: &Path,
    expected: (u64, u64),
    directory: bool,
    access: ParentAccess,
) -> Result<(File, std::ffi::OsString), Error> {
    win::open_verified_parent(path, expected, directory, access)
}

#[cfg(unix)]
pub(crate) fn open_verified_parent(
    path: &Path,
    expected: (u64, u64),
    directory: bool,
    _access: ParentAccess,
) -> Result<(File, std::ffi::OsString), Error> {
    use rustix::fs::{self as rfs, AtFlags, FileType, Mode, OFlags};
    use std::os::unix::ffi::OsStrExt;
    let parent = open_parent_no_follow(path)?;
    let leaf = path
        .file_name()
        .filter(|name| !name.as_bytes().is_empty())
        .ok_or_else(|| Error::InvalidInput("workspace entry needs a leaf name".into()))?
        .to_os_string();
    let stat = rfs::statat(&parent, &leaf, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| Error::Io(Box::new(error.into())))?;
    let kind = FileType::from_raw_mode(stat.st_mode);
    if unix::raw_stat_identity(&stat) != expected
        || (directory && kind != FileType::Directory)
        || (!directory && kind != FileType::RegularFile)
    {
        return Err(Error::Conflict(
            "workspace entry changed concurrently".into(),
        ));
    }
    // Opening a directory here pins the destination parent before its children are mutated.
    if directory {
        let opened = File::from(
            rfs::openat(
                &parent,
                &leaf,
                OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
                Mode::empty(),
            )
            .map_err(|error| Error::Io(Box::new(error.into())))?,
        );
        if unix::raw_stat_identity(
            &rfs::fstat(&opened).map_err(|error| Error::Io(Box::new(error.into())))?,
        ) != expected
        {
            return Err(Error::Conflict(
                "workspace directory changed concurrently".into(),
            ));
        }
    }
    Ok((parent, leaf))
}

#[cfg(unix)]
pub(crate) fn open_parent_no_follow(path: &Path) -> Result<File, Error> {
    unix::open_parent(path)
}

#[cfg(windows)]
pub(crate) fn open_parent_no_follow(path: &Path) -> Result<File, Error> {
    win::open_writable_parent(path)
}

/// Like [`open_parent_no_follow`], for a caller that only looks: Windows then asks for no right to
/// write, which a player lacks for `C:\`.
pub(crate) fn open_parent_to_read(path: &Path) -> Result<File, Error> {
    #[cfg(unix)]
    return unix::open_parent(path);
    #[cfg(windows)]
    win::open_directory_path(path.parent().unwrap_or_else(|| Path::new(".")), false)
}

#[cfg(unix)]
pub(crate) fn open_verified_directory(
    path: &Path,
    expected: (u64, u64),
) -> Result<VerifiedDir, Error> {
    use rustix::fs::{self as rfs, Mode, OFlags};
    // Readable like the Windows arm: the parent only locates and verifies the leaf.
    let (parent, leaf) = open_verified_parent(path, expected, true, ParentAccess::Readable)?;
    let opened = File::from(
        rfs::openat(
            &parent,
            &leaf,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|error| Error::Io(Box::new(error.into())))?,
    );
    VerifiedDir::new(opened, expected)
}

#[cfg(windows)]
pub(crate) fn open_verified_directory(
    path: &Path,
    expected: (u64, u64),
) -> Result<VerifiedDir, Error> {
    win::open_writable_verified_directory(path, expected)
}

#[cfg(unix)]
pub(crate) fn assert_entry_identity(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    dir: bool,
) -> Result<(), Error> {
    use rustix::fs::{self as rfs, AtFlags, FileType};
    let stat = rfs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| Error::Io(Box::new(error.into())))?;
    let kind = FileType::from_raw_mode(stat.st_mode);
    if unix::raw_stat_identity(&stat) != expected
        || (dir && kind != FileType::Directory)
        || (!dir && kind != FileType::RegularFile)
    {
        return Err(Error::Conflict(
            "workspace entry changed concurrently".into(),
        ));
    }
    Ok(())
}

#[cfg(windows)]
pub(crate) fn assert_entry_identity(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    dir: bool,
) -> Result<(), Error> {
    win::assert_entry_identity(parent, name, expected, dir)
}

#[cfg(unix)]
pub(crate) fn entry_observation_at(
    parent: &File,
    name: &OsStr,
    dir: bool,
) -> Result<((u64, u64), i64), Error> {
    #[cfg(test)]
    take_entry_observation_fault()?;
    use rustix::fs::{self as rfs, AtFlags, FileType};
    let stat = rfs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| Error::Io(Box::new(error.into())))?;
    #[cfg(all(test, unix))]
    ENTRY_OBSERVATION_POST_STAT_HOOK.with(|slot| {
        if let Some(hook) = slot.borrow_mut().take() {
            hook();
        }
    });
    let kind = FileType::from_raw_mode(stat.st_mode);
    if (dir && kind != FileType::Directory) || (!dir && kind != FileType::RegularFile) {
        return Err(Error::InvalidInput(
            "workspace entry has an unexpected file type".into(),
        ));
    }
    Ok((unix::raw_stat_identity(&stat), stat.st_mtime))
}

#[cfg(windows)]
pub(crate) fn entry_observation_at(
    parent: &File,
    name: &OsStr,
    dir: bool,
) -> Result<((u64, u64), i64), Error> {
    #[cfg(test)]
    take_entry_observation_fault()?;
    win::entry_observation_at(parent, name, dir)
}

#[cfg(any(unix, windows))]
pub fn entry_identity_at(parent: &File, name: &OsStr, dir: bool) -> Result<(u64, u64), Error> {
    entry_observation_at(parent, name, dir).map(|(identity, _)| identity)
}

#[cfg(all(test, unix))]
std::thread_local! {
    static ENTRY_OBSERVATION_POST_STAT_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(all(test, unix))]
pub(crate) fn set_entry_observation_post_stat_hook(hook: Option<Box<dyn FnOnce()>>) {
    ENTRY_OBSERVATION_POST_STAT_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

#[cfg(test)]
std::thread_local! {
    static ENTRY_OBSERVATION_FAULT: std::cell::RefCell<Option<Error>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn set_entry_observation_fault(error: Option<Error>) {
    ENTRY_OBSERVATION_FAULT.with(|slot| *slot.borrow_mut() = error);
}

#[cfg(test)]
fn take_entry_observation_fault() -> Result<(), Error> {
    match ENTRY_OBSERVATION_FAULT.with(|slot| slot.borrow_mut().take()) {
        Some(error) => Err(error),
        None => Ok(()),
    }
}

/// Flushes a file or directory to its volume. Every sync of a user-chosen location goes through
/// here: on macOS `File::sync_all` issues only `F_FULLFSYNC`, which SMB shares answer with
/// `ENOTSUP`, and plain `fsync` is then the strongest flush the volume offers.
pub fn sync_file(file: &File) -> std::io::Result<()> {
    let full = file.sync_all();
    #[cfg(all(test, unix))]
    let full = volume_fault(|faults| faults.full_sync).map_or(full, |error| Err(error.into()));
    // Unix test builds compile the fallback everywhere, so its choice is proven off macOS too.
    #[cfg(any(target_os = "macos", all(test, unix)))]
    let full = match full {
        Err(error) if error.raw_os_error() == Some(rustix::io::Errno::NOTSUP.raw_os_error()) => {
            let plain = rustix::fs::fsync(file).map_err(Into::into);
            record_durability("sync_file:fsync");
            plain
        }
        result => result,
    };
    full
}

#[cfg(unix)]
fn volume_lacks_operation(error: rustix::io::Errno) -> bool {
    use rustix::io::Errno;
    error == Errno::NOTSUP || error == Errno::OPNOTSUPP || error == Errno::NOSYS
}

/// Whether the volume, not the user, decides the mode of an entry Studio has just created. Such
/// an entry belongs to `user` unless the mount gives every entry one owner and mode (exFAT, NTFS,
/// FAT and CIFS mounts without `uid=`), and only the owner may change a mode. `owner` is asked
/// only for that refusal; `None` means that the volume did not name one.
#[cfg(unix)]
fn volume_assigns_mode(
    error: rustix::io::Errno,
    owner: impl FnOnce() -> Option<u32>,
    user: u32,
) -> bool {
    volume_lacks_operation(error)
        || (error == rustix::io::Errno::PERM && owner().is_some_and(|owner| owner != user))
}

/// Applies `mode` to an entry Studio has just created, or keeps the mode the volume assigned when
/// it has no permission bits to set (an SMB share opened through gvfs, see
/// [`volume_assigns_mode`]). Every other failure is reported.
#[cfg(unix)]
pub(crate) fn set_mode_where_supported(
    file: impl std::os::fd::AsFd,
    mode: rustix::fs::RawMode,
) -> Result<(), Error> {
    let result = rustix::fs::fchmod(&file, rustix::fs::Mode::from_raw_mode(mode));
    #[cfg(test)]
    let result = volume_fault(|faults| faults.set_mode).map_or(result, Err);
    let owner = || {
        #[cfg(test)]
        if let Some(owner) = VOLUME_FAULTS.with(std::cell::Cell::get).owner {
            return Some(owner);
        }
        rustix::fs::fstat(&file).ok().map(|stat| stat.st_uid)
    };
    match result {
        // SAFETY: `geteuid` has no arguments and cannot fail.
        Err(error) if volume_assigns_mode(error, owner, unsafe { libc::geteuid() }) => {
            log::debug!("the volume assigns file permissions itself: {error}");
            Ok(())
        }
        result => result.map_err(|error| Error::Io(Box::new(error.into()))),
    }
}

/// Errors a volume without a feature reports for it, injected at the real syscall sites.
#[cfg(all(test, unix))]
#[derive(Clone, Copy, Default)]
struct VolumeFaults {
    exclusive_rename: Option<rustix::io::Errno>,
    set_mode: Option<rustix::io::Errno>,
    /// The owner the volume reports for a new entry whose mode was refused.
    owner: Option<u32>,
    full_sync: Option<rustix::io::Errno>,
}

#[cfg(all(test, unix))]
std::thread_local! {
    static VOLUME_FAULTS: std::cell::Cell<VolumeFaults> =
        std::cell::Cell::new(VolumeFaults::default());
    /// Injected refusals so far, so a test can prove that each site reached the shared helper.
    static VOLUME_FAULT_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(all(test, unix))]
fn volume_fault(
    select: impl FnOnce(VolumeFaults) -> Option<rustix::io::Errno>,
) -> Option<rustix::io::Errno> {
    let fault = select(VOLUME_FAULTS.with(std::cell::Cell::get));
    if fault.is_some() {
        VOLUME_FAULT_COUNT.with(|count| count.set(count.get() + 1));
    }
    fault
}

/// The one no-replace rename on Unix. NFS, sshfs, ntfs-3g, and SMB or FAT on macOS have no
/// exclusive rename and refuse the flag; there the target is checked without following links and
/// a plain rename follows. Another program that creates the same name between those two calls
/// loses its file. A hard link would close that window, but FAT has none and FUSE
/// volumes give the link a new inode number, which breaks identity checks after the move.
#[cfg(unix)]
fn rename_noreplace_at(
    source_parent: &File,
    source: &OsStr,
    target_parent: &File,
    target: &OsStr,
) -> Result<(), rustix::io::Errno> {
    use rustix::{
        fs::{self as rfs, AtFlags, RenameFlags},
        io::Errno,
    };
    let flagged = || {
        #[cfg(test)]
        if let Some(error) = volume_fault(|faults| faults.exclusive_rename) {
            return Err(error);
        }
        rfs::renameat_with(
            source_parent,
            source,
            target_parent,
            target,
            RenameFlags::NOREPLACE,
        )
    };
    match flagged() {
        // `EINVAL` also reports a folder moved into itself; the plain rename repeats that refusal.
        Err(error) if error == Errno::INVAL || volume_lacks_operation(error) => {}
        result => return result,
    }
    match rfs::statat(target_parent, target, AtFlags::SYMLINK_NOFOLLOW) {
        Ok(_) => return Err(Errno::EXIST),
        Err(error) if error == Errno::NOENT => {}
        Err(error) => return Err(error),
    }
    rfs::renameat(source_parent, source, target_parent, target)
}

fn parent_sync_as_atomic_outcome(parent: &File) -> AtomicFileOutcome {
    #[cfg(any(test, feature = "test-support"))]
    let sync_result = match inject_atomic_file(AtomicFileFaultPoint::ParentSync) {
        Ok(()) => sync_file(parent),
        Err(Error::Io(error)) => Err(*error),
        Err(_) => unreachable!("atomic file injectors only produce I/O errors"),
    };
    #[cfg(not(any(test, feature = "test-support")))]
    let sync_result = sync_file(parent);
    match sync_result {
        Ok(()) => AtomicFileOutcome::DurableCommit,
        Err(error) => AtomicFileOutcome::CommittedDurabilityUncertain(error),
    }
}

/// Exclusive create-then-parent-sync. A successful create whose parent sync fails is a
/// committed-uncertain outcome; a failed create is an ordinary error.
#[must_use = "the directory may exist without a durable parent; decide what CommittedDurabilityUncertain means at this site"]
pub(crate) fn create_dir_at_committed(
    parent: &File,
    name: &OsStr,
    access: NewEntryAccess,
) -> Result<AtomicFileOutcome, Error> {
    single_leaf(name)?;
    #[cfg(unix)]
    {
        use rustix::fs::{self as rfs, Mode};
        rfs::mkdirat(parent, name, Mode::from_raw_mode(access.directory_mode()))
            .map_err(|error| Error::Io(Box::new(error.into())))?;
        Ok(parent_sync_as_atomic_outcome(parent))
    }
    #[cfg(windows)]
    {
        // A Windows folder always inherits its parent's entries.
        let _ = access;
        win::create_dir_at_committed(parent, name)
    }
}

pub(crate) fn create_dir_at(
    parent: &File,
    name: &OsStr,
    access: NewEntryAccess,
) -> Result<(), Error> {
    match create_dir_at_committed(parent, name, access) {
        Ok(AtomicFileOutcome::DurableCommit) => Ok(()),
        Ok(AtomicFileOutcome::CommittedDurabilityUncertain(error)) => {
            Err(Error::Io(Box::new(error)))
        }
        Err(error) => Err(error),
    }
}

#[cfg(all(test, unix))]
std::thread_local! {
    static ENSURE_DIRECTORY_PRE_CREATE_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
    static ENSURE_DIRECTORY_POST_COLLISION_HOOK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> =
        const { std::cell::RefCell::new(None) };
}

/// Runs once, immediately before the next [`ensure_directory_at`] issues its exclusive create.
#[cfg(all(test, unix))]
pub(crate) fn set_ensure_directory_pre_create_hook(hook: Option<Box<dyn FnOnce()>>) {
    ENSURE_DIRECTORY_PRE_CREATE_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

/// Runs once, after the next [`ensure_directory_at`]'s exclusive create reports `AlreadyExists`
/// and before the existing name is opened.
#[cfg(all(test, unix))]
pub(crate) fn set_ensure_directory_post_collision_hook(hook: Option<Box<dyn FnOnce()>>) {
    ENSURE_DIRECTORY_POST_COLLISION_HOOK.with(|slot| *slot.borrow_mut() = hook);
}

/// The crate's one descriptor-relative create-if-missing: an exclusive [`create_dir_at`] whose
/// `AlreadyExists` is the success path, followed by a no-follow [`open_directory_at`] of `name`
/// under the same held `parent`. A symlink or reparse point at `name` — including one planted
/// after the create collided — fails the open rather than being followed. A freshly created
/// directory gets the mode `access` names; an existing one keeps its own.
pub(crate) fn ensure_directory_at(
    parent: &File,
    name: &OsStr,
    access: NewEntryAccess,
) -> Result<File, Error> {
    single_leaf(name)?;
    #[cfg(all(test, unix))]
    if let Some(hook) = ENSURE_DIRECTORY_PRE_CREATE_HOOK.with(|slot| slot.borrow_mut().take()) {
        hook();
    }
    match create_dir_at(parent, name, access) {
        Ok(()) => {}
        Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {
            #[cfg(all(test, unix))]
            if let Some(hook) =
                ENSURE_DIRECTORY_POST_COLLISION_HOOK.with(|slot| slot.borrow_mut().take())
            {
                hook();
            }
        }
        Err(error) => return Err(error),
    }
    open_directory_at(parent, name, true)
}

#[cfg(unix)]
pub(crate) fn open_directory_at(
    parent: &File,
    name: &OsStr,
    _writable: bool,
) -> Result<File, Error> {
    use rustix::fs::{self as rfs, Mode, OFlags};
    Ok(File::from(
        rfs::openat(
            parent,
            name,
            OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
            Mode::empty(),
        )
        .map_err(|error| Error::Io(Box::new(error.into())))?,
    ))
}

#[cfg(windows)]
pub(crate) fn open_directory_at(
    parent: &File,
    name: &OsStr,
    writable: bool,
) -> Result<File, Error> {
    win::open_directory_child(parent, name, writable)
}

/// On Unix this uses stat → access → stat and creates no descriptor for the leaf, because
/// closing any descriptor of its inode would release this process's POSIX locks
/// (f-20260929-11). On Windows, the corresponding probe opens and closes a read handle, whose
/// byte-range locks are handle-scoped.
#[cfg(unix)]
pub fn probe_regular_file_at(parent: &File, name: &OsStr) -> Result<RegularFileMetadata, Error> {
    use rustix::fs::{self as rfs, Access, AtFlags, FileType};

    single_leaf(name)?;
    let first = rfs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| Error::Io(Box::new(error.into())))?;
    if FileType::from_raw_mode(first.st_mode) != FileType::RegularFile {
        return Err(Error::InvalidInput("target must be a regular file".into()));
    }

    // Adding AT_SYMLINK_NOFOLLOW (or any flag besides AT_EACCESS) needs faccessat2, which Linux
    // < 5.8 lacks and rustix then reports ENOSYS; the exact flags are pinned by
    // `platform_support::tests::unix_regular_file_probe_uses_only_eaccess_for_access_check`.
    // The no-follow stat sandwich, not this check, decides the entry's kind and identity.
    let access = rfs::accessat(parent, name, Access::READ_OK, AtFlags::EACCESS)
        .map_err(|error| Error::Io(Box::new(error.into())));
    #[cfg(test)]
    run_regular_file_probe_after_access_hook();

    let second = rfs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW)
        .map_err(|error| Error::Io(Box::new(error.into())))?;
    if FileType::from_raw_mode(second.st_mode) != FileType::RegularFile {
        return Err(Error::InvalidInput("target must be a regular file".into()));
    }
    let identity = unix::raw_stat_identity(&second);
    if identity != unix::raw_stat_identity(&first) {
        return Err(Error::Conflict(
            "workspace entry changed concurrently".into(),
        ));
    }
    access?;

    let invalid_length = || {
        Error::Io(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "regular file has an out-of-range length",
        )))
    };
    let invalid_mtime = || {
        Error::Io(Box::new(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "regular file has an out-of-range modification time",
        )))
    };
    let length = u64::try_from(second.st_size).map_err(|_| invalid_length())?;
    let nanoseconds = u32::try_from(second.st_mtime_nsec).map_err(|_| invalid_mtime())?;
    if nanoseconds >= 1_000_000_000 {
        return Err(invalid_mtime());
    }
    let modified = if second.st_mtime >= 0 {
        let seconds = u64::try_from(second.st_mtime).map_err(|_| invalid_mtime())?;
        SystemTime::UNIX_EPOCH.checked_add(Duration::new(seconds, nanoseconds))
    } else {
        let seconds = second.st_mtime.unsigned_abs();
        SystemTime::UNIX_EPOCH
            .checked_sub(Duration::from_secs(seconds))
            .and_then(|time| time.checked_add(Duration::from_nanos(u64::from(nanoseconds))))
    }
    .ok_or_else(invalid_mtime)?;

    Ok(RegularFileMetadata {
        identity,
        length,
        modified,
    })
}

#[cfg(windows)]
pub fn probe_regular_file_at(parent: &File, name: &OsStr) -> Result<RegularFileMetadata, Error> {
    let file = open_regular_at(parent, name, RegularFileAccess::ReadOnly)?;
    let metadata = file.metadata()?;
    Ok(RegularFileMetadata {
        identity: crate::infra::path_authority::opened_file_identity(&file)?,
        length: metadata.len(),
        modified: metadata.modified()?,
    })
}

#[cfg(unix)]
pub fn open_regular_at(
    parent: &File,
    name: &OsStr,
    access: RegularFileAccess,
) -> Result<crate::infra::inode_ownership::OwnedFile, Error> {
    single_leaf(name)?;
    let flags = match access {
        RegularFileAccess::ReadOnly => rustix::fs::OFlags::RDONLY,
        RegularFileAccess::ReadWrite => rustix::fs::OFlags::RDWR,
    };
    crate::infra::inode_ownership::open_at(parent, name, flags, false)
}

#[cfg(windows)]
pub fn open_regular_at(
    parent: &File,
    name: &OsStr,
    access: RegularFileAccess,
) -> Result<crate::infra::inode_ownership::OwnedFile, Error> {
    crate::infra::inode_ownership::own_windows(win::open_regular_at(parent, name, access)?)
}

/// The files beside a picked file that share its stem (`Mega.cbh`, `Mega.cbg`; `Book.ctg`,
/// `Book.cto`), opened through the folder the pick retained.
pub(crate) struct SameStemSiblings<'a> {
    parent: &'a File,
    stem: &'a OsStr,
    upper_first: bool,
}

impl<'a> SameStemSiblings<'a> {
    /// `None` when the picked leaf has no stem.
    pub(crate) fn of(parent: &'a File, picked: &'a OsStr) -> Option<Self> {
        let picked = Path::new(picked);
        Some(Self {
            parent,
            stem: picked.file_stem()?,
            upper_first: picked
                .extension()
                .and_then(OsStr::to_str)
                .is_some_and(|extension| extension.bytes().any(|byte| byte.is_ascii_uppercase())),
        })
    }

    /// Opens the sibling with `extension`, trying the picked file's letter case first and then the
    /// other one (a set copied from Windows can mix them). `None` when neither exists; any other
    /// refusal (a symlink, a folder, a device) is an error.
    pub(crate) fn open(
        &self,
        extension: &str,
    ) -> Result<Option<crate::infra::inode_ownership::OwnedFile>, Error> {
        let lower = extension.to_ascii_lowercase();
        let upper = extension.to_ascii_uppercase();
        let candidates = if self.upper_first {
            [upper, lower]
        } else {
            [lower, upper]
        };
        for candidate in candidates {
            let mut name = self.stem.to_os_string();
            name.push(".");
            name.push(&candidate);
            match open_regular_at(self.parent, &name, RegularFileAccess::ReadOnly) {
                Ok(file) => return Ok(Some(file)),
                Err(error) if error.is_missing_entry() => {}
                Err(error) => return Err(error),
            }
        }
        Ok(None)
    }
}

/// Shared advisory lock leaves use open-or-create while preserving regular-file admission.
#[cfg(unix)]
pub(crate) fn open_or_create_regular_at(
    parent: &File,
    name: &OsStr,
) -> Result<crate::infra::inode_ownership::OwnedFile, Error> {
    single_leaf(name)?;
    crate::infra::inode_ownership::open_at(parent, name, rustix::fs::OFlags::RDWR, true)
}

#[cfg(windows)]
pub(crate) fn open_or_create_regular_at(
    parent: &File,
    name: &OsStr,
) -> Result<crate::infra::inode_ownership::OwnedFile, Error> {
    win::open_or_create_regular_at(parent, name)
}

/// Exclusive creates retain ownership even after the new leaf becomes reachable by SQLite.
#[cfg(unix)]
pub fn create_regular_at(
    parent: &File,
    name: &OsStr,
    access: NewEntryAccess,
) -> Result<(crate::infra::inode_ownership::OwnedFile, (u64, u64)), Error> {
    single_leaf(name)?;
    let created = crate::infra::inode_ownership::create_at_mode(
        parent,
        name,
        rustix::fs::OFlags::WRONLY,
        rustix::fs::Mode::from_raw_mode(access.file_mode()),
    )?;
    let identity = created.identity();
    Ok((created, identity))
}

#[cfg(windows)]
pub fn create_regular_at(
    parent: &File,
    name: &OsStr,
    access: NewEntryAccess,
) -> Result<(crate::infra::inode_ownership::OwnedFile, (u64, u64)), Error> {
    // A file created in place always inherits its folder's entries on Windows.
    let _ = access;
    win::create_regular_at(parent, name)
}

/// A committed unlink is complete even when its parent sync cannot be confirmed.
/// Keep native context here while preserving the existing renderer-safe combined error.
pub(crate) fn created_leaf_error_after_cleanup(
    primary: Error,
    removal: Result<(), Error>,
    operation: &str,
    leaf: &OsStr,
) -> Error {
    match removal {
        Ok(()) => primary,
        Err(error) if error.is_missing_entry() => primary,
        Err(Error::CommittedDurabilityUncertain(stage)) => {
            log::warn!(
                "{operation} leaf {leaf:?} was removed but parent sync is uncertain at {stage}"
            );
            primary
        }
        Err(removal) => Error::with_cleanup(primary, Err(removal)),
    }
}

pub(crate) fn rename_entry_at(
    source_parent: &File,
    source: &OsStr,
    expected: (u64, u64),
    source_is_dir: bool,
    target_parent: &File,
    target: &OsStr,
) -> Result<AtomicFileOutcome, Error> {
    rename_entry_at_with_collision(
        source_parent,
        source,
        expected,
        source_is_dir,
        target_parent,
        target,
        false,
    )
}

pub(crate) fn rename_workspace_entry_at(
    source_parent: &File,
    source: &OsStr,
    expected: (u64, u64),
    source_is_dir: bool,
    target_parent: &File,
    target: &OsStr,
) -> Result<AtomicFileOutcome, Error> {
    rename_entry_at_with_collision(
        source_parent,
        source,
        expected,
        source_is_dir,
        target_parent,
        target,
        true,
    )
}

const RENAME_STAGING_PREFIX: &str = ".chessriddle-rename-";

/// Renames or moves a folder without replacing anything. Two spellings the filesystem treats as one
/// name (its own case folding, not Unicode's) would collide with each other, so such a rename goes
/// through a unique staging name, restored on failure.
pub(crate) fn rename_folder_at(
    source_parent: &File,
    old_leaf: &OsStr,
    identity: (u64, u64),
    target_parent: &File,
    new_leaf: &OsStr,
) -> Result<AtomicFileOutcome, Error> {
    use crate::infra::path_authority::{fold_leaf_name_for_collision, opened_file_identity};
    let rename = |leaf: &OsStr| {
        rename_workspace_entry_at(source_parent, leaf, identity, true, target_parent, new_leaf)
    };
    let one_name = old_leaf != new_leaf
        && fold_leaf_name_for_collision(old_leaf) == fold_leaf_name_for_collision(new_leaf)
        && opened_file_identity(source_parent)? == opened_file_identity(target_parent)?;
    if !one_name {
        return rename(old_leaf);
    }
    let staging =
        std::ffi::OsString::from(format!("{RENAME_STAGING_PREFIX}{}", uuid::Uuid::new_v4()));
    rename_entry_at(
        source_parent,
        old_leaf,
        identity,
        true,
        source_parent,
        &staging,
    )
    .map(|_| ())?;
    rename(&staging).map_err(|error| {
        let restore = rename_entry_at(
            source_parent,
            &staging,
            identity,
            true,
            source_parent,
            old_leaf,
        )
        .map(|_| ());
        Error::with_cleanup(error, restore)
    })
}

#[cfg(unix)]
fn rename_entry_at_with_collision(
    source_parent: &File,
    source: &OsStr,
    expected: (u64, u64),
    source_is_dir: bool,
    target_parent: &File,
    target: &OsStr,
    workspace_name: bool,
) -> Result<AtomicFileOutcome, Error> {
    let distinct_parents = crate::infra::path_authority::opened_file_identity(source_parent)?
        != crate::infra::path_authority::opened_file_identity(target_parent)?;
    assert_entry_identity(source_parent, source, expected, source_is_dir)?;
    rename_noreplace_at(source_parent, source, target_parent, target).map_err(|error| {
        let error = Error::Io(Box::new(error.into()));
        if workspace_name {
            workspace_collision(error)
        } else {
            error
        }
    })?;
    Ok(sync_rename_parents(
        source_parent,
        target_parent,
        distinct_parents,
    ))
}

#[cfg(windows)]
fn rename_entry_at_with_collision(
    source_parent: &File,
    source: &OsStr,
    expected: (u64, u64),
    source_is_dir: bool,
    target_parent: &File,
    target: &OsStr,
    workspace_name: bool,
) -> Result<AtomicFileOutcome, Error> {
    win::rename_entry_at(
        source_parent,
        source,
        expected,
        source_is_dir,
        target_parent,
        target,
        workspace_name,
    )
}

pub(crate) fn rename_optional_regular_at(
    source_parent: &File,
    source: &OsStr,
    target_parent: &File,
    target: &OsStr,
) -> Result<Option<AtomicFileOutcome>, Error> {
    rename_optional_regular_at_with_collision(source_parent, source, target_parent, target, false)
}

pub(crate) fn rename_workspace_sidecar_at(
    source_parent: &File,
    source: &OsStr,
    target_parent: &File,
    target: &OsStr,
) -> Result<Option<AtomicFileOutcome>, Error> {
    rename_optional_regular_at_with_collision(source_parent, source, target_parent, target, true)
}

#[cfg(unix)]
fn rename_optional_regular_at_with_collision(
    source_parent: &File,
    source: &OsStr,
    target_parent: &File,
    target: &OsStr,
    workspace_name: bool,
) -> Result<Option<AtomicFileOutcome>, Error> {
    use rustix::{
        fs::{self as rfs, AtFlags, FileType},
        io::Errno,
    };
    match rfs::statat(source_parent, source, AtFlags::SYMLINK_NOFOLLOW) {
        Err(error) if error == Errno::NOENT => return Ok(None),
        Err(error) => return Err(Error::Io(Box::new(error.into()))),
        Ok(stat) if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile => {
            return Err(Error::InvalidInput(
                "workspace sidecar must be a regular file".into(),
            ))
        }
        Ok(_) => {}
    }
    let distinct_parents = crate::infra::path_authority::opened_file_identity(source_parent)?
        != crate::infra::path_authority::opened_file_identity(target_parent)?;
    rename_noreplace_at(source_parent, source, target_parent, target).map_err(|error| {
        let error = Error::Io(Box::new(error.into()));
        if workspace_name {
            workspace_collision(error)
        } else {
            error
        }
    })?;
    Ok(Some(sync_rename_parents(
        source_parent,
        target_parent,
        distinct_parents,
    )))
}

#[cfg(windows)]
fn rename_optional_regular_at_with_collision(
    source_parent: &File,
    source: &OsStr,
    target_parent: &File,
    target: &OsStr,
    workspace_name: bool,
) -> Result<Option<AtomicFileOutcome>, Error> {
    win::rename_optional_regular_at(source_parent, source, target_parent, target, workspace_name)
}

/// The catalog authority validates its complete inventory before invoking recursive removal.
/// Use the remover's mount proof during that validation, before any entry can be unlinked.
pub(crate) fn open_removal_directory_at(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
) -> Result<VerifiedDir, Error> {
    open_removal_directory_at_with_access(parent, name, expected, false)
}

/// Mutation parents need write access on Windows for namespace changes and parent sync.
pub(crate) fn open_removal_directory_at_with_access(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    writable: bool,
) -> Result<VerifiedDir, Error> {
    let child = VerifiedDir::new(open_directory_at(parent, name, writable)?, expected)?;
    #[cfg(unix)]
    if unix::mount_crossing(parent, child.as_file())? {
        return Err(Error::InvalidInput(
            "directory cleanup refuses to cross a mount".into(),
        ));
    }
    Ok(child)
}

pub(crate) fn remove_entry_at(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    is_dir: bool,
) -> Result<(), Error> {
    remove_entry_at_counted(parent, name, expected, is_dir)?.finish()
}

/// Own the physical target count before syncing its parent. A recursive failure keeps its
/// original partial progress error and never enters the completed-removal policy.
#[cfg(unix)]
pub(crate) fn remove_entry_at_counted(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    is_dir: bool,
) -> Result<crate::error::CommittedRemoval, Error> {
    use rustix::fs::{self as rfs, AtFlags};
    single_leaf(name)?;
    assert_entry_identity(parent, name, expected, is_dir)?;
    #[cfg(any(test, feature = "test-support"))]
    unix::inject_removal(unix::RemovalFaultPoint::BeforeTopOpen)?;
    let mut removed_entries = 0;
    if is_dir {
        let parent_stat = rfs::fstat(parent).map_err(|error| Error::Io(Box::new(error.into())))?;
        if let Err(cause) = unix::remove_tree_at(
            parent,
            name,
            expected,
            0,
            unix::raw_stat_identity(&parent_stat).0,
            &mut removed_entries,
        ) {
            return if removed_entries == 0 {
                Err(cause)
            } else {
                Err(Error::PartialRemoval {
                    removed_entries,
                    cause: Box::new(cause),
                })
            };
        }
    } else {
        rfs::unlinkat(parent, name, AtFlags::empty())
            .map_err(|error| Error::Io(Box::new(error.into())))?;
        removed_entries = 1;
    }
    Ok(crate::error::CommittedRemoval::new(
        removed_entries,
        sync_parent_after_workspace_removal(parent).err(),
    ))
}

/// [`remove_entry_at`] for one of many files. The caller flushes `parent` once after the last one.
#[cfg(unix)]
pub(crate) fn remove_file_unflushed_at(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
) -> Result<(), Error> {
    single_leaf(name)?;
    assert_entry_identity(parent, name, expected, false)?;
    rustix::fs::unlinkat(parent, name, rustix::fs::AtFlags::empty())
        .map_err(|error| Error::Io(Box::new(error.into())))
}

#[cfg(windows)]
pub(crate) fn remove_file_unflushed_at(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
) -> Result<(), Error> {
    win::remove_file_unflushed_at(parent, name, expected)
}

fn sync_parent_after_workspace_removal(parent: &File) -> Result<(), Error> {
    #[cfg(all(any(test, feature = "test-support"), unix))]
    if let Err(error) = unix::inject_removal(unix::RemovalFaultPoint::ParentSync) {
        log::warn!("workspace removal parent sync failed: {error}");
        return Err(Error::CommittedDurabilityUncertain(
            crate::error::DurabilityStage::WorkspaceRemoval,
        ));
    }
    if let Err(error) = sync_file(parent) {
        log::warn!("workspace removal parent sync failed: {error}");
        return Err(Error::CommittedDurabilityUncertain(
            crate::error::DurabilityStage::WorkspaceRemoval,
        ));
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn remove_empty_directory_at(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
) -> Result<(), Error> {
    use rustix::fs::{self as rfs, AtFlags};
    single_leaf(name)?;
    assert_entry_identity(parent, name, expected, true)?;
    #[cfg(any(test, feature = "test-support"))]
    unix::inject_removal(unix::RemovalFaultPoint::BeforeTopOpen)?;
    rfs::unlinkat(parent, name, AtFlags::REMOVEDIR)
        .map_err(|error| Error::Io(Box::new(error.into())))?;
    sync_parent_after_workspace_removal(parent)
}

#[cfg(windows)]
pub(crate) fn remove_entry_at_counted(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    is_dir: bool,
) -> Result<crate::error::CommittedRemoval, Error> {
    win::remove_entry_at_counted(parent, name, expected, is_dir)
}

#[cfg(windows)]
pub(crate) fn remove_empty_directory_at(
    parent: &File,
    name: &OsStr,
    expected: (u64, u64),
) -> Result<(), Error> {
    win::remove_empty_directory_at(parent, name, expected)
}

#[cfg(unix)]
pub(crate) fn remove_optional_regular_at(parent: &File, name: &OsStr) -> Result<(), Error> {
    use rustix::{
        fs::{self as rfs, AtFlags, FileType},
        io::Errno,
    };
    match rfs::statat(parent, name, AtFlags::SYMLINK_NOFOLLOW) {
        Err(error) if error == Errno::NOENT => Ok(()),
        Err(error) => Err(Error::Io(Box::new(error.into()))),
        Ok(stat) if FileType::from_raw_mode(stat.st_mode) != FileType::RegularFile => Err(
            Error::InvalidInput("workspace sidecar must be a regular file".into()),
        ),
        Ok(_) => rfs::unlinkat(parent, name, AtFlags::empty())
            .map_err(|error| Error::Io(Box::new(error.into()))),
    }
}

#[cfg(windows)]
pub(crate) fn remove_optional_regular_at(parent: &File, name: &OsStr) -> Result<(), Error> {
    win::remove_optional_regular_at(parent, name)
}

/// Shared filename prefix minted by `temp_name()` and recognised by crash-orphan sweeps.
pub(crate) const ATOMIC_TEMP_PREFIX: &str = ".atomic-";

/// Matches an atomic-publish temporary leaf name: `.atomic-` followed by a parseable UUID.
pub fn is_atomic_temp_name(name: &OsStr) -> bool {
    name.to_str()
        .and_then(|name| name.strip_prefix(ATOMIC_TEMP_PREFIX))
        .is_some_and(|suffix| uuid::Uuid::parse_str(suffix).is_ok())
}

/// Outcome of attempting to remove one listed crash-orphaned `.atomic-<UUID>` temporary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AtomicTempSweepOutcome {
    Removed,
    Kept,
    /// Constructed only on unix, where the helper takes an advisory lock before unlinking;
    /// kept cross-platform so callers share one exhaustive match without `#[cfg]` arms.
    #[cfg_attr(windows, allow(dead_code))]
    LockUnsupported,
    Failed(crate::error::ErrorCategory),
}

#[cfg(all(test, unix))]
std::thread_local! {
    static ATOMIC_TEMP_LOCK_UNSUPPORTED_INJECTED: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
    static WRITER_TEMP_LOCK_FAILURE_INJECTED: std::cell::Cell<bool> =
        const { std::cell::Cell::new(false) };
}

#[cfg(all(test, unix))]
pub(crate) struct AtomicTempLockUnsupportedGuard(bool);

#[cfg(all(test, unix))]
impl Drop for AtomicTempLockUnsupportedGuard {
    fn drop(&mut self) {
        ATOMIC_TEMP_LOCK_UNSUPPORTED_INJECTED.with(|slot| slot.set(self.0));
    }
}

#[cfg(all(test, unix))]
pub(crate) fn scoped_test_atomic_temp_lock_unsupported() -> AtomicTempLockUnsupportedGuard {
    let previous = ATOMIC_TEMP_LOCK_UNSUPPORTED_INJECTED.with(|slot| slot.replace(true));
    AtomicTempLockUnsupportedGuard(previous)
}

#[cfg(all(test, unix))]
pub(crate) struct WriterTempLockFailureGuard(bool);

#[cfg(all(test, unix))]
impl Drop for WriterTempLockFailureGuard {
    fn drop(&mut self) {
        WRITER_TEMP_LOCK_FAILURE_INJECTED.with(|slot| slot.set(self.0));
    }
}

#[cfg(all(test, unix))]
pub(crate) fn scoped_test_writer_temp_lock_failure() -> WriterTempLockFailureGuard {
    let previous = WRITER_TEMP_LOCK_FAILURE_INJECTED.with(|slot| slot.replace(true));
    WriterTempLockFailureGuard(previous)
}

/// Removes one listed `.atomic-<UUID>` regular file if it is at least `min_age` old and no live
/// writer holds it. Never panics and never propagates errors to commands; callers decide how to
/// log `LockUnsupported` (once per sweep) and `Failed(category)` (per entry).
pub fn remove_atomic_temp_orphan_at(
    dir: &File,
    entry: &DirectoryEntry,
    now: SystemTime,
    min_age: Duration,
) -> AtomicTempSweepOutcome {
    if entry.kind != DirectoryEntryKind::RegularFile || !is_atomic_temp_name(&entry.name) {
        return AtomicTempSweepOutcome::Kept;
    }
    let Ok(now_since_epoch) = now.duration_since(SystemTime::UNIX_EPOCH) else {
        return AtomicTempSweepOutcome::Kept;
    };
    let Ok(now_secs) = i64::try_from(now_since_epoch.as_secs()) else {
        return AtomicTempSweepOutcome::Kept;
    };
    let age_secs = i128::from(now_secs) - i128::from(entry.modified_seconds);
    if age_secs < 0 {
        return AtomicTempSweepOutcome::Kept;
    }
    let min_age_secs =
        i128::from(min_age.as_secs()) + i128::from(u8::from(min_age.subsec_nanos() > 0));
    if age_secs < min_age_secs {
        return AtomicTempSweepOutcome::Kept;
    }

    #[cfg(unix)]
    let locked_file = {
        let file = match open_regular_at(dir, &entry.name, RegularFileAccess::ReadOnly) {
            Ok(file) if file.identity() == entry.identity => file,
            Ok(_) => return AtomicTempSweepOutcome::Kept,
            Err(error) if error.is_missing_entry() => return AtomicTempSweepOutcome::Kept,
            Err(Error::Conflict(_) | Error::InvalidInput(_)) => {
                return AtomicTempSweepOutcome::Kept;
            }
            Err(Error::Io(ref io_error))
                if io_error.raw_os_error() == Some(rustix::io::Errno::LOOP.raw_os_error()) =>
            {
                return AtomicTempSweepOutcome::Kept;
            }
            Err(error) => return AtomicTempSweepOutcome::Failed(error.category()),
        };

        #[cfg(test)]
        let lock_result = if ATOMIC_TEMP_LOCK_UNSUPPORTED_INJECTED.with(std::cell::Cell::get) {
            Err(AdvisoryLockError::Io(std::io::Error::from_raw_os_error(
                libc::EOPNOTSUPP,
            )))
        } else {
            lock_advisory_file(&file, AdvisoryLockMode::NonBlocking)
        };
        #[cfg(not(test))]
        let lock_result = lock_advisory_file(&file, AdvisoryLockMode::NonBlocking);

        match lock_result {
            Ok(()) => file,
            Err(AdvisoryLockError::HeldElsewhere(_)) => return AtomicTempSweepOutcome::Kept,
            Err(AdvisoryLockError::Io(error))
                if error.raw_os_error().is_some_and(|code| {
                    advisory_lock_is_unsupported(code, AdvisoryLockPlatform::current())
                }) =>
            {
                return AtomicTempSweepOutcome::LockUnsupported;
            }
            Err(AdvisoryLockError::Io(error)) => {
                return AtomicTempSweepOutcome::Failed(Error::from(error).category());
            }
        }
    };

    let outcome = match remove_entry_at(dir, &entry.name, entry.identity, false) {
        Ok(()) => AtomicTempSweepOutcome::Removed,
        Err(error) if error.is_missing_entry() => AtomicTempSweepOutcome::Kept,
        Err(Error::Conflict(_)) => AtomicTempSweepOutcome::Kept,
        Err(error) => AtomicTempSweepOutcome::Failed(error.category()),
    };
    #[cfg(unix)]
    drop(locked_file);
    outcome
}

pub fn atomic_replace_at_with_precommit<F, P>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    precommit: P,
    write_fn: F,
) -> Result<AtomicFileOutcome, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    atomic_replace_at_identified_with_precommit(parent, leaf, access, precommit, write_fn)
        .map(|installed| installed.outcome)
}

/// Same fd-relative commit, with the inode identity captured from the still-open temporary FD
/// after `renameat` and before any pathname lookup can occur.
pub fn atomic_replace_at_identified<F>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
{
    atomic_replace_at_identified_with_precommit(parent, leaf, access, || Ok(()), write_fn)
}

pub fn atomic_replace_at_identified_with_precommit<F, P>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    precommit: P,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    atomic_publish_at_identified_with_precommit(
        parent,
        leaf,
        access,
        AtomicFileMode::Replace,
        precommit,
        write_fn,
    )
}

pub(crate) fn atomic_create_at_identified<F>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
{
    atomic_create_at_identified_with_precommit(parent, leaf, access, || Ok(()), write_fn)
}

pub(crate) fn atomic_create_at_identified_with_precommit<F, P>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    precommit: P,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    atomic_publish_at_identified_with_precommit(
        parent,
        leaf,
        access,
        AtomicFileMode::Create,
        precommit,
        write_fn,
    )
}

/// Exclusive sidecar publication inside a forward workspace pair. Unlike file creation,
/// every occupied destination name is a collision, without opening or following that object.
pub(crate) fn atomic_create_workspace_sidecar_at<F, P>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    precommit: P,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    atomic_publish_at_identified_with_precommit(
        parent,
        leaf,
        access,
        AtomicFileMode::CreateWorkspaceSidecar,
        precommit,
        write_fn,
    )
}

fn atomic_publish_at_identified_with_precommit<F, P>(
    parent: &File,
    leaf: &OsStr,
    access: NewEntryAccess,
    mode: AtomicFileMode,
    precommit: P,
    write_fn: F,
) -> Result<AtomicInstalledFile, Error>
where
    F: FnOnce(&mut OwnedFile) -> Result<(), Error>,
    P: FnOnce() -> Result<(), Error>,
{
    single_leaf(leaf)?;
    #[cfg(unix)]
    {
        unix::replace_at(
            parent.try_clone()?,
            leaf.to_os_string(),
            mode,
            access,
            precommit,
            write_fn,
        )
        .map(|installed| AtomicInstalledFile {
            outcome: installed.outcome,
            identity: installed.identity,
            ctime_nanos: installed.ctime_nanos,
            modified_seconds: installed.modified_seconds,
        })
    }
    #[cfg(windows)]
    {
        win::replace_at(
            parent.try_clone()?,
            leaf.to_os_string(),
            mode,
            access,
            precommit,
            write_fn,
        )
    }
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AtomicDirFaultPoint {
    /// Before a staged tree is synced ahead of its install.
    StagedSync,
    InstallerEntry,
    PreCommit,
    /// Directly before the rename, after the last checks.
    InstallRename,
    ParentSync,
}
#[cfg(test)]
pub(crate) trait AtomicDirInjector {
    fn inject(&self, _: AtomicDirFaultPoint) -> std::io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
std::thread_local! {
    static TEST_ATOMIC_DIR_INJECTOR: std::cell::RefCell<Option<Box<dyn AtomicDirInjector>>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) fn set_test_atomic_dir_injector(injector: Option<Box<dyn AtomicDirInjector>>) {
    TEST_ATOMIC_DIR_INJECTOR.with(|current| *current.borrow_mut() = injector);
}

#[cfg(test)]
fn inject_atomic_dir(point: AtomicDirFaultPoint) -> Result<(), Error> {
    TEST_ATOMIC_DIR_INJECTOR.with(|current| {
        current
            .borrow()
            .as_ref()
            .map_or(Ok(()), |injector| injector.inject(point).map_err(io))
    })
}

#[cfg(all(test, unix))]
std::thread_local! {
    static OPEN_PARENT_CHILD_IDENTITY_HOOK: std::cell::RefCell<Option<(u64, u64)>> =
        const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
std::thread_local! {
    /// Armed `OwnedStagingDir` drops on this thread, so a test can observe disarming.
    static OWNED_STAGING_DROP_REMOVALS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

/// Replaces the child identity the next [`open_parent_directory`] looks for in the parent.
#[cfg(all(test, unix))]
pub(crate) fn set_open_parent_child_identity_hook(identity: Option<(u64, u64)>) {
    OPEN_PARENT_CHILD_IDENTITY_HOOK.with(|slot| *slot.borrow_mut() = identity);
}

fn opened_identity(file: &File) -> Result<(u64, u64), Error> {
    #[cfg(unix)]
    {
        let stat = rustix::fs::fstat(file).map_err(|error| io(error.into()))?;
        Ok(unix::raw_stat_identity(&stat))
    }
    #[cfg(windows)]
    {
        crate::infra::path_authority::opened_file_identity(file)
    }
}

/// Unix only, like its one caller [`open_parent_directory`].
#[cfg(all(test, unix))]
fn parent_child_mismatch() -> Error {
    Error::Conflict("directory is not a child of its opened parent".into())
}

/// Opens the parent of an already-open directory through its relative `".."` entry, then
/// refuses unless that parent, on the same device, lists a directory with `dir`'s identity. A
/// mount root fails that check: its `".."` lists the covered mount point, not the root.
///
/// Unix only. A Windows relative open has no `".."` (and [`single_leaf`] refuses the name), so
/// [`OwnedStagingDir::adopt`] reaches its parent through `win::open_verified_parent` instead.
#[cfg(all(test, unix))]
pub(crate) fn open_parent_directory(dir: &File) -> Result<File, Error> {
    use rustix::fs::{self as rfs, AtFlags, FileType};
    use std::os::unix::ffi::OsStrExt;
    let child = opened_identity(dir)?;
    #[cfg(test)]
    let child = OPEN_PARENT_CHILD_IDENTITY_HOOK
        .with(|slot| slot.borrow_mut().take())
        .unwrap_or(child);
    let parent = open_directory_at(dir, OsStr::new(".."), true)?;
    if opened_identity(&parent)?.0 != child.0 {
        return Err(parent_child_mismatch());
    }
    // A folder read names the inodes themselves, not their stand-ins.
    let raw_inode = std::os::unix::fs::MetadataExt::ino(&dir.metadata()?);
    let mut found = false;
    unix::walk_directory(&parent, |bytes, ino, _kind| {
        if found || ino != raw_inode {
            return Ok(());
        }
        let stat = match rfs::statat(&parent, OsStr::from_bytes(bytes), AtFlags::SYMLINK_NOFOLLOW) {
            Ok(stat) => stat,
            Err(_) => return Ok(()),
        };
        found = FileType::from_raw_mode(stat.st_mode) == FileType::Directory
            && unix::raw_stat_identity(&stat) == child;
        Ok(())
    })?;
    if !found {
        return Err(parent_child_mismatch());
    }
    Ok(parent)
}

/// A private directory the process created, held as a leaf under one open parent
/// descriptor. It carries no pathname: installing it and cleaning it up are both relative to the
/// held parent, so a later swap of the parent's pathname cannot redirect either. Until it is
/// consumed by a commit, dropping it removes the leaf by identity.
///
/// Adoption is the one step that differs by platform. Unix opens the parent relative to the child
/// (`".."`). Windows has no such open, so it walks the parent's pathname component by component,
/// refusing every reparse point, and then requires the leaf under that parent to carry the
/// identity of the already-open child. Nothing is trusted from the string: a pathname swapped
/// between the two opens ends in `Error::Conflict`, never in a different parent being held.
pub(crate) struct OwnedStagingDir {
    parent: File,
    leaf: OsString,
    child: Option<File>,
    identity: (u64, u64),
    armed: bool,
    access: NewEntryAccess<'static>,
    /// Fields drop after `Drop::drop`, so the name stays registered until the folder is gone.
    _live: LiveStagingName,
    /// The mode the installed directory gets; `None` keeps the private staging mode.
    #[cfg(unix)]
    installed_mode: Option<rustix::fs::RawMode>,
}

const STAGING_DIRECTORY_CREATE_ATTEMPTS: usize = 32;

impl OwnedStagingDir {
    /// Exclusively creates a randomized private sibling through the retained authority parent.
    /// Unix mkdir/open is not atomic against substitution between the individual syscalls.
    /// Cleanup is armed once the no-follow child's identity is known. The following parent-entry
    /// assertion guards that binding, and identity-checked cleanup preserves a substituted entry.
    /// `access` applies to the installed directory and to every entry created below it. On Unix
    /// the staging directory itself stays private until the install, which keeps other users
    /// from everything below it; on Windows it inherits the folder's entries from the start.
    pub(crate) fn create_in(
        parent: &File,
        prefix: &str,
        access: NewEntryAccess<'static>,
    ) -> Result<Self, Error> {
        let parent = parent.try_clone()?;
        for _ in 0..STAGING_DIRECTORY_CREATE_ATTEMPTS {
            let leaf = staging_directory_name(prefix);
            single_leaf(&leaf)?;
            // Before the folder exists, so that no sweep finds it unregistered.
            let live = LiveStagingName::register(&leaf);
            #[cfg(unix)]
            let created = rustix::fs::mkdirat(
                &parent,
                &leaf,
                rustix::fs::Mode::from_raw_mode(access.directory_mode()),
            )
            .map_err(|error| io(error.into()));
            #[cfg(windows)]
            let created = win::create_directory_child(&parent, &leaf);
            let child = match created {
                #[cfg(unix)]
                Ok(()) => open_directory_at(&parent, &leaf, true)?,
                #[cfg(windows)]
                Ok(child) => child,
                Err(Error::Io(error)) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                    continue
                }
                Err(error) => return Err(error),
            };
            let identity = opened_identity(&child)?;
            #[cfg_attr(windows, allow(unused_mut))]
            let mut staging = Self {
                parent,
                leaf,
                child: Some(child),
                identity,
                armed: true,
                access,
                _live: live,
                #[cfg(unix)]
                installed_mode: None,
            };
            assert_entry_identity(&staging.parent, &staging.leaf, identity, true)?;
            #[cfg(unix)]
            if access != NewEntryAccess::Private {
                staging.installed_mode =
                    Some(unix::take_created_mode(owned_staging_child(&staging)?)?);
            }
            #[cfg(test)]
            if let Some(hook) =
                STAGING_DIRECTORY_INITIALIZED_HOOK.with(|slot| slot.borrow_mut().take())
            {
                hook(&staging);
            }
            // From here all failures drop the identity-bound owner. Its cleanup logs errors
            // without replacing this original initialization failure.
            if let AtomicFileOutcome::CommittedDurabilityUncertain(error) =
                parent_sync_as_atomic_outcome(&staging.parent)
            {
                return Err(io(error));
            }
            return Ok(staging);
        }
        Err(io(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "archive staging name collisions exhausted",
        )))
    }

    /// Test-fixture adoption. Production creates directly through its authority parent.
    /// No-follow open of `temp`, then the platform's parent open of that handle (see the type
    /// documentation), then a check that `temp`'s leaf under the held parent is still the opened
    /// directory.
    #[cfg(test)]
    pub(crate) fn adopt(temp: &tempfile::TempDir) -> Result<Self, Error> {
        let leaf = temp
            .path()
            .file_name()
            .filter(|name| !name.is_empty())
            .ok_or_else(|| Error::InvalidInput("owned staging directory needs a leaf name".into()))?
            .to_os_string();
        #[cfg(unix)]
        let child = unix::open_dir_no_follow(temp.path())?;
        // Writable: the relative creates make directories below this handle, and the Windows
        // `create_dir_at` flushes its parent, which a read-only directory handle refuses.
        #[cfg(windows)]
        let child = win::open_directory_path(temp.path(), true)?;
        let identity = opened_identity(&child)?;
        #[cfg(unix)]
        let parent = open_parent_directory(&child)?;
        // The shared helper words its mismatch for a workspace entry the user named; this leaf
        // is internal staging, so it reports as the identity check below does.
        #[cfg(windows)]
        let (parent, _) =
            win::open_verified_parent(temp.path(), identity, true, ParentAccess::Writable)
                .map_err(|error| match error {
                    Error::Conflict(_) => owned_staging_changed(),
                    other => other,
                })?;
        match entry_identity_at(&parent, &leaf, true) {
            Ok(actual) if actual == identity => {}
            Ok(_) => return Err(owned_staging_changed()),
            Err(error) => return Err(error),
        }
        Ok(Self {
            parent,
            _live: LiveStagingName::register(&leaf),
            leaf,
            child: Some(child),
            identity,
            armed: true,
            access: NewEntryAccess::Private,
            #[cfg(unix)]
            installed_mode: None,
        })
    }

    /// Identity of the held parent descriptor, for a caller that must confirm the directory it
    /// named is the one this value will install into.
    pub(crate) fn parent_identity(&self) -> Result<(u64, u64), Error> {
        opened_identity(&self.parent)
    }

    pub(crate) fn binding(&self) -> (&File, &OsStr, (u64, u64)) {
        (&self.parent, &self.leaf, self.identity)
    }

    pub(crate) fn directory(&self) -> Result<&File, Error> {
        owned_staging_child(self)
    }

    /// Creates-if-missing each component of `relative` below the held child, one
    /// [`ensure_directory_at`] per component. An empty `relative` is the staging root itself.
    pub(crate) fn ensure_relative_directory(&self, relative: &Path) -> Result<(), Error> {
        let components = owned_staging_components(relative)?;
        ensure_owned_staging_walk(owned_staging_child(self)?, &components, self.access)?;
        Ok(())
    }

    /// Exclusively creates the regular-file leaf of `relative` after
    /// creating-if-missing its parent components below the held child.
    pub(crate) fn create_relative_regular(
        &self,
        relative: &Path,
    ) -> Result<crate::infra::inode_ownership::OwnedFile, Error> {
        let components = owned_staging_components(relative)?;
        let (leaf, parents) = components
            .split_last()
            .ok_or_else(|| Error::InvalidInput("owned staging file needs a leaf name".into()))?;
        let child = owned_staging_child(self)?;
        let parent = ensure_owned_staging_walk(child, parents, self.access)?;
        let (created, _) = create_regular_at(parent.as_ref().unwrap_or(child), leaf, self.access)?;
        Ok(created)
    }
}

fn staging_directory_name(prefix: &str) -> OsString {
    #[cfg(test)]
    if let Some(name) = STAGING_DIRECTORY_NAMES.with(|slot| slot.borrow_mut().pop()) {
        return name;
    }
    format!("{prefix}-{}", uuid::Uuid::new_v4()).into()
}

#[cfg(test)]
type StagingDirectoryInitializedHook = Box<dyn FnOnce(&OwnedStagingDir)>;

#[cfg(test)]
std::thread_local! {
    static STAGING_DIRECTORY_NAMES: std::cell::RefCell<Vec<OsString>> = const { std::cell::RefCell::new(Vec::new()) };
    static STAGING_DIRECTORY_INITIALIZED_HOOK: std::cell::RefCell<Option<StagingDirectoryInitializedHook>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
fn owned_staging_changed() -> Error {
    Error::Conflict("owned staging directory changed concurrently".into())
}

fn owned_staging_child(staging: &OwnedStagingDir) -> Result<&File, Error> {
    staging
        .child
        .as_ref()
        .ok_or_else(|| Error::Conflict("owned staging directory was already consumed".into()))
}

/// Splits `relative` into single-leaf components. Anything but plain names is refused, including
/// a `.` or empty component that [`Path::components`] would silently normalise away.
fn owned_staging_components(relative: &Path) -> Result<Vec<&OsStr>, Error> {
    let refused = || Error::InvalidInput("owned staging path must be plain relative names".into());
    let mut components = Vec::new();
    let mut spelled = 0;
    for component in relative.components() {
        let std::path::Component::Normal(name) = component else {
            return Err(refused());
        };
        single_leaf(name).map_err(|_| refused())?;
        spelled += name.len();
        components.push(name);
    }
    spelled += components.len().saturating_sub(1);
    if spelled != relative.as_os_str().len() {
        return Err(refused());
    }
    Ok(components)
}

/// Walks `components` from `root` with [`ensure_directory_at`]. `None` means no component, so the
/// directory reached is `root` itself.
fn ensure_owned_staging_walk(
    root: &File,
    components: &[&OsStr],
    access: NewEntryAccess,
) -> Result<Option<File>, Error> {
    let mut current: Option<File> = None;
    for name in components {
        current = Some(ensure_directory_at(
            current.as_ref().unwrap_or(root),
            name,
            access,
        )?);
    }
    Ok(current)
}

impl Drop for OwnedStagingDir {
    fn drop(&mut self) {
        drop(self.child.take());
        if !self.armed {
            return;
        }
        #[cfg(test)]
        OWNED_STAGING_DROP_REMOVALS.with(|count| count.set(count.get() + 1));
        if let Err(error) = remove_entry_at(&self.parent, &self.leaf, self.identity, true) {
            log::warn!("owned staging directory cleanup failed: {error}");
        }
    }
}

/// Installs `source` onto `dest_leaf`, a free sibling name under its held parent. An existing entry
/// there is a `Conflict`. Consumes the original staged binding only at the actual commit. Callers
/// keep this owner on their blocking worker, including precommit failures and committed durability
/// uncertainty.
pub(crate) fn install_staging_dir_at(
    source: &mut OwnedStagingDir,
    destination_parent: &File,
    dest_leaf: &OsStr,
) -> Result<(), Error> {
    #[cfg(test)]
    inject_atomic_dir(AtomicDirFaultPoint::InstallerEntry)?;
    if source.parent_identity()? != opened_identity(destination_parent)? {
        return Err(Error::InvalidInput(
            "directory staging source must be in the target's real parent directory".into(),
        ));
    }
    single_leaf(dest_leaf)?;
    if dest_leaf == source.leaf {
        return Err(Error::InvalidInput(
            "owned staging directory cannot install onto itself".into(),
        ));
    }
    #[cfg(unix)]
    if let Some(mode) = source.installed_mode {
        set_mode_where_supported(owned_staging_child(source)?, mode)?;
    }
    drop(source.child.take());
    let mut committed = false;
    #[cfg(unix)]
    let result = unix::install_dir_at(
        destination_parent,
        &source.leaf,
        source.identity,
        dest_leaf,
        &mut committed,
    );
    #[cfg(windows)]
    let result = win::install_dir_at(
        destination_parent,
        &source.leaf,
        source.identity,
        dest_leaf,
        &mut committed,
    );
    if committed {
        source.armed = false;
    }
    result
}

/// Brings a staged tree to the disk. Installing it later syncs it again and finds clean files.
pub(crate) fn sync_staged_tree(staging: &OwnedStagingDir) -> Result<(), Error> {
    let directory = owned_staging_child(staging)?;
    #[cfg(test)]
    inject_atomic_dir(AtomicDirFaultPoint::StagedSync)?;
    #[cfg(unix)]
    return unix::sync_tree(directory, 0);
    #[cfg(windows)]
    return win::sync_windows_tree(directory, 0);
}

/// Moves one entry of a staged tree to the same name in an installed folder. An entry that is
/// already there is never replaced.
pub(crate) fn install_staged_entry_at(
    staged_parent: &File,
    name: &OsStr,
    expected: (u64, u64),
    is_dir: bool,
    installed_parent: &File,
) -> Result<(), Error> {
    #[cfg(test)]
    inject_atomic_dir(AtomicDirFaultPoint::InstallRename)?;
    let outcome = rename_entry_at(
        staged_parent,
        name,
        expected,
        is_dir,
        installed_parent,
        name,
    )
    .map_err(|error| match error {
        Error::Io(ref cause) if cause.kind() == std::io::ErrorKind::AlreadyExists => {
            Error::Conflict("installed entry was created concurrently".into())
        }
        other => other,
    })?;
    match outcome {
        AtomicFileOutcome::DurableCommit => Ok(()),
        AtomicFileOutcome::CommittedDurabilityUncertain(error) => {
            log::warn!("installed entry parent sync failed: {error}");
            Err(Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::DirectoryInstall,
            ))
        }
    }
}

/// Whether nothing is left at `path`. A file that exists but cannot be reached is not missing.
pub(crate) fn is_missing_path(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_err_and(|error| crate::error::is_missing_entry_io(&error))
}

#[cfg(all(test, unix))]
mod missing_path_tests;

#[cfg(test)]
mod tests;
