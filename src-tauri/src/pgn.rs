use crate::infra::path_authority::Place;
#[cfg(test)]
use std::fs::File;
use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    sync::Arc,
};

use pgn_reader::{BufferedReader, Skip, Visitor};
use serde::Serialize;
use sha2::{Digest, Sha256};
use specta::Type;
use tokio_util::sync::CancellationToken;

use crate::{
    error::{Error, PgnBatchRefusal, PgnBatchRefusalReason},
    infra::{
        blocking::BLOCKING_GATEWAY,
        keyed_locks::{HeldKeyedLock, KeyedLockLease, KeyedLocks},
        operations::OperationLease,
    },
    AppState,
};

pub(crate) fn resolve_pgn(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    operation: crate::infra::path_authority::PathOperation,
) -> Result<crate::infra::path_authority::ResolvedPath, Error> {
    state
        .pgn_path_authority
        .with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.resolve(file.path_ref(), operation, &[])
        })?
}

fn resolve_readable_pgn(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
) -> Result<crate::infra::path_authority::ResolvedPath, Error> {
    state
        .pgn_path_authority
        .with_paths(&[Place::Stored(file.path_ref())], |authority| {
            authority.ensure_pgn_not_trashed(file)?;
            authority.resolve(
                file.path_ref(),
                crate::infra::path_authority::PathOperation::ReadPgn,
                &[],
            )
        })?
}

#[derive(Clone)]
pub struct PgnCapabilityRebind {
    authority: crate::infra::path_authority::SharedPathAuthority,
    path_ref: crate::infra::path_authority::PathRef,
    binding: Option<Option<crate::db::linked_collections::SourceBinding>>,
}

impl PgnCapabilityRebind {
    pub(crate) fn new(
        authority: crate::infra::path_authority::SharedPathAuthority,
        file: &crate::infra::path_authority::FileWorkspaceHandle,
    ) -> Self {
        Self {
            authority,
            path_ref: file.path_ref().clone(),
            binding: None,
        }
    }

    pub(crate) fn qualified(
        mut self,
        binding: crate::db::linked_collections::SourceBinding,
    ) -> Self {
        self.binding = Some(Some(binding));
        self
    }

    pub(crate) fn capture_binding(&mut self) -> Result<(), Error> {
        if self.binding.is_none() {
            self.binding = Some(if let Some(service) = self.authority.collections()? {
                service.capture_binding(
                    &self.authority,
                    &crate::infra::path_authority::FileWorkspaceHandle::new(self.path_ref.clone()),
                )?
            } else {
                None
            });
        }
        Ok(())
    }

    pub(crate) fn captured_binding(
        &self,
    ) -> Result<&Option<crate::db::linked_collections::SourceBinding>, Error> {
        self.binding.as_ref().ok_or(Error::StaleGame)
    }

    fn validate_linked_source(&self) -> Result<(), Error> {
        if self
            .captured_binding()?
            .as_ref()
            .is_some_and(|binding| binding.is_preserved_original())
        {
            return Err(Error::StaleGame);
        }
        Ok(())
    }

    pub(crate) fn validate_binding(&self) -> Result<(), Error> {
        if let Some(service) = self.authority.collections()? {
            service.validate_binding(
                &self.authority,
                &crate::infra::path_authority::FileWorkspaceHandle::new(self.path_ref.clone()),
                self.binding.as_ref().ok_or(Error::StaleGame)?,
            )?;
        }
        Ok(())
    }

    pub(crate) fn edit_lock<'a>(
        &self,
        repository: &'a PgnRepository,
        identity: crate::infra::path_authority::PgnSnapshotIdentity,
    ) -> Result<KeyedLockLease<'a, EditOwner>, Error> {
        if let Some(Some(binding)) = &self.binding {
            repository.collection_edit_lock(binding.collection())
        } else {
            repository.edit_lock(identity)
        }
    }

    fn resolve_read(&self) -> Result<crate::infra::path_authority::ResolvedPath, Error> {
        self.authority
            .with_paths(&[Place::Stored(&self.path_ref)], |authority| {
                authority.resolve(
                    &self.path_ref,
                    crate::infra::path_authority::PathOperation::ReadPgn,
                    &[],
                )
            })?
    }

    /// Resolves the PGN for practice publication recovery.
    /// On Unix a read-only directory fd can be fsynced, so ReadPgn still recovers a
    /// write-denied leaf. On Windows FlushFileBuffers needs a GENERIC_WRITE parent,
    /// which only write operations open (see resolved.rs parent/child access comment).
    fn resolve_publication(&self) -> Result<crate::infra::path_authority::ResolvedPath, Error> {
        #[cfg(windows)]
        const PRACTICE_RECOVERY_OPERATION: crate::infra::path_authority::PathOperation =
            crate::infra::path_authority::PathOperation::WritePgn;
        #[cfg(not(windows))]
        const PRACTICE_RECOVERY_OPERATION: crate::infra::path_authority::PathOperation =
            crate::infra::path_authority::PathOperation::ReadPgn;
        self.authority
            .with_paths(&[Place::Stored(&self.path_ref)], |authority| {
                authority.resolve(&self.path_ref, PRACTICE_RECOVERY_OPERATION, &[])
            })?
    }

    fn practice_storage_key(&self) -> Result<String, Error> {
        self.authority
            .with_mut(|authority| authority.practice_storage_key(&self.path_ref))?
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StampedGame {
    pub pgn: String,
    pub stamp: String,
    pub revision: String,
    pub present: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub omission: Option<GameOmission>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub linked: Option<crate::db::linked_collections::LinkedGameLocator>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GameOmission {
    TooLarge,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, Serialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum WriteExpectation {
    Game {
        stamp: String,
    },
    /// The game's text alone cannot tell byte-identical games apart, so this also pins the file.
    GameAtRevision {
        stamp: String,
        revision: String,
    },
    LinkedGame {
        stamp: String,
        revision: String,
    },
    Append,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct WriteStamp {
    pub stamp: Option<String>,
    pub revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub linked: Option<crate::db::linked_collections::LinkedGameLocator>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PgnBatchReplace {
    pub n: u32,
    pub stamp: String,
    pub pgn: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PgnBatchDelete {
    pub n: u32,
    pub stamp: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PgnBatch {
    pub replace: Vec<PgnBatchReplace>,
    pub delete: Vec<PgnBatchDelete>,
    pub append: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PgnBatchResult {
    pub revision: Option<String>,
    pub stamps: Option<Vec<String>>,
}

pub(crate) const MAX_LINE_LEN: usize = 1024 * 1024;
const MAX_PAGE_LEN: usize = 1_000;
const MAX_PGN_BYTES: usize = 10 * 1024 * 1024;
const MAX_SECTION_UTF16_UNITS: usize = 80;
/// Longest game name (White, Black or Event) a rename writes, far beyond any real title.
const MAX_GAME_NAME_UTF16_UNITS: usize = 255;
/// Maximum total PGN text bytes returned by one page.
const MAX_PAGE_BYTES: usize = MAX_PGN_BYTES;
/// Size of each PGN read and copy chunk.
const IO_CHUNK_LEN: usize = 64 * 1024;
pub(crate) const MAX_CACHE_ENTRIES: usize = 128;
const MAX_CACHE_BYTES: usize = 4 * 1024 * 1024;
/// One listing counts at most this many files, so repeating it never evicts its own counts.
const MAX_CACHED_COUNTS: usize = crate::infra::fs::MAX_DIRECTORY_LISTING_ENTRIES;
const MAX_REVISION_ATTEMPTS: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct FileRevision {
    size: u64,
    mtime_nanos: i128,
    ctime_nanos: i128,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub(crate) struct CacheKey {
    identity: crate::infra::path_authority::PgnSnapshotIdentity,
    revision: FileRevision,
}

#[derive(Debug, Clone, Copy)]
pub struct GameRange {
    pub start: u64,
    pub end: u64,
}

impl GameRange {
    /// Returns the checked byte length of the cached PGN range.
    fn byte_len(self) -> Result<u64, Error> {
        self.end
            .checked_sub(self.start)
            .ok_or_else(|| Error::Conflict("invalid cached PGN byte range".into()))
    }
}

#[derive(Debug, Clone)]
struct CachedScan {
    games: Arc<[GameRange]>,
    last_used: u64,
}

/// The number of games in one file at one revision. Kept apart from the ranges, which are too
/// large to keep for a whole Library.
#[derive(Debug, Clone)]
struct CachedCount {
    revision: FileRevision,
    games: usize,
    last_used: u64,
}

/// What a finished scan may do to the ranges of other files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RangeRetention {
    /// The caller works with this file: the least recently used ranges make room for it.
    EvictOthers,
    /// The caller only counts, for many files: keep the ranges only while there is free room.
    FreeRoomOnly,
}

#[cfg(test)]
#[derive(Clone)]
pub(crate) struct BoundedHook {
    entered: Arc<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>,
    release: Arc<std::sync::Mutex<std::sync::mpsc::Receiver<()>>>,
}

/// Must exceed every caller's outer wait (tests wait at most 10 s for an event
/// before releasing) so the test decides when the parked operation resumes.
/// It only bounds a test whose sender stays alive without releasing; a panicking
/// test drops its sender, which unblocks the hook immediately (`Disconnected`).
#[cfg(test)]
const BOUNDED_HOOK_RELEASE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

#[cfg(test)]
#[derive(Clone, Default)]
struct OneShotSignal(Arc<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<()>>>>);

#[cfg(test)]
impl OneShotSignal {
    fn new() -> (Self, tokio::sync::oneshot::Receiver<()>) {
        let (sender, receiver) = tokio::sync::oneshot::channel();
        (
            Self(Arc::new(std::sync::Mutex::new(Some(sender)))),
            receiver,
        )
    }

    fn notify(&self) {
        if let Ok(mut sender) = self.0.lock() {
            if let Some(sender) = sender.take() {
                let _ = sender.send(());
            }
        }
    }
}

#[cfg(test)]
impl BoundedHook {
    pub(crate) fn new() -> (
        Self,
        tokio::sync::oneshot::Receiver<()>,
        std::sync::mpsc::SyncSender<()>,
    ) {
        let (entered_tx, entered_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        (
            Self {
                entered: Arc::new(std::sync::Mutex::new(Some(entered_tx))),
                release: Arc::new(std::sync::Mutex::new(release_rx)),
            },
            entered_rx,
            release_tx,
        )
    }

    pub(crate) fn notify_and_wait(&self) {
        let entered = self.entered.lock().ok().and_then(|mut guard| guard.take());
        if let Some(tx) = entered {
            let _ = tx.send(());
            if let Ok(guard) = self.release.lock() {
                let _ = guard.recv_timeout(BOUNDED_HOOK_RELEASE_TIMEOUT);
            }
        }
    }
}

#[cfg(test)]
std::thread_local! {
    static TEST_READ_CHUNK_HOOK: std::cell::RefCell<Option<BoundedHook>> = const { std::cell::RefCell::new(None) };
    static TEST_COPY_CHUNK_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static TEST_SCAN_LINE_HOOK: std::cell::RefCell<Option<BoundedHook>> = const { std::cell::RefCell::new(None) };
    static TEST_SCAN_ATTEMPT_ACTION: std::cell::RefCell<Option<RevisionAttemptAction>> = const { std::cell::RefCell::new(None) };
}

#[cfg(test)]
pub(crate) type RevisionAttemptAction = Arc<dyn Fn() + Send + Sync>;

#[cfg(test)]
fn set_scan_attempt_action(action: Option<RevisionAttemptAction>) {
    TEST_SCAN_ATTEMPT_ACTION.with(|cell| *cell.borrow_mut() = action);
}

#[cfg(test)]
fn observe_scan_attempt_action() {
    let action = TEST_SCAN_ATTEMPT_ACTION.with(|cell| cell.borrow().clone());
    if let Some(action) = action {
        action();
    }
}

#[cfg(test)]
pub(crate) fn set_read_chunk_hook(hook: Option<BoundedHook>) {
    TEST_READ_CHUNK_HOOK.with(|cell| *cell.borrow_mut() = hook);
}

#[cfg(test)]
fn current_read_chunk_hook() -> Option<BoundedHook> {
    TEST_READ_CHUNK_HOOK.with(|cell| cell.borrow().clone())
}

#[cfg(test)]
pub(crate) fn copy_chunk_count() -> usize {
    TEST_COPY_CHUNK_COUNT.with(std::cell::Cell::get)
}

#[cfg(test)]
fn set_scan_line_hook(hook: Option<BoundedHook>) {
    TEST_SCAN_LINE_HOOK.with(|cell| *cell.borrow_mut() = hook);
}

#[cfg(test)]
fn current_scan_line_hook() -> Option<BoundedHook> {
    TEST_SCAN_LINE_HOOK.with(|cell| cell.borrow().clone())
}

#[cfg(test)]
pub(crate) type CreatePostRegisterHook = Box<dyn FnOnce() + Send>;

#[derive(Clone, PartialEq, Eq, Hash)]
pub(crate) enum EditOwner {
    File(crate::infra::path_authority::PgnSnapshotIdentity),
    Collection(uuid::Uuid),
    PracticeFile(String),
}

#[derive(Default)]
struct PgnRepositoryInner {
    practice_directory: Option<Arc<crate::infra::path_authority::AuthorizedDir>>,
    version_store: Option<Arc<crate::version_history::store::VersionStore>>,
    cache: HashMap<CacheKey, CachedScan>,
    counts: HashMap<crate::infra::path_authority::PgnSnapshotIdentity, CachedCount>,
    clock: u64,
    retained_bytes: usize,
    #[cfg(test)]
    read_chunk_hook: Option<BoundedHook>,
    #[cfg(test)]
    scan_line_hook: Option<BoundedHook>,
    #[cfg(test)]
    scan_attempt_action: Option<RevisionAttemptAction>,
    #[cfg(test)]
    read_attempt_action: Option<RevisionAttemptAction>,
    #[cfg(test)]
    edit_worker_hook: Option<BoundedHook>,
    #[cfg(test)]
    edit_lock_wait_signal: Option<OneShotSignal>,
    #[cfg(test)]
    edit_lock_acquired_signal: Option<OneShotSignal>,
    #[cfg(test)]
    count_hook: Option<BoundedHook>,
    #[cfg(test)]
    post_commit_hook: Option<BoundedHook>,
    #[cfg(test)]
    atomic_file_injector: Option<Arc<dyn crate::infra::fs::AtomicWriterInjector + Send + Sync>>,
    #[cfg(test)]
    reorder_journal_injector: Option<Arc<dyn crate::infra::fs::AtomicWriterInjector + Send + Sync>>,
    #[cfg(test)]
    create_post_register_hook: Option<CreatePostRegisterHook>,
}

/// Bounded PGN state. Cache entries are revision-specific. Clones share edit locks keyed by
/// snapshot identity or collection UUID, with entries removed when the final lease drops.
#[derive(Clone)]
pub struct PgnRepository {
    inner: Arc<std::sync::Mutex<PgnRepositoryInner>>,
    edit_locks: Arc<KeyedLocks<EditOwner>>,
    cache_byte_limit: usize,
}

impl Default for PgnRepository {
    fn default() -> Self {
        Self {
            inner: Arc::new(std::sync::Mutex::new(PgnRepositoryInner::default())),
            edit_locks: Arc::new(KeyedLocks::default()),
            cache_byte_limit: MAX_CACHE_BYTES,
        }
    }
}

impl PgnRepository {
    pub fn initialize_practice(
        &self,
        directory: crate::infra::path_authority::AuthorizedDir,
    ) -> Result<(), Error> {
        self.inner()?.practice_directory = Some(Arc::new(directory));
        Ok(())
    }

    pub fn initialize_version_history(
        &self,
        store: Arc<crate::version_history::store::VersionStore>,
    ) -> Result<(), Error> {
        self.inner()?.version_store = Some(store);
        Ok(())
    }

    /// Opens a version history under `app_data` for a test and saves this repository's versions
    /// there.
    #[cfg(any(test, feature = "test-support"))]
    // Its caller, the linked-collections fixture, exists only on Unix.
    #[cfg_attr(not(unix), allow(dead_code))]
    pub(crate) fn open_test_version_history(
        &self,
        app_data: &std::path::Path,
    ) -> Arc<crate::version_history::store::VersionStore> {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
        };
        let root = ensure_app_owned_default_dir(
            &AppDataDir::for_test(app_data),
            AppOwnedDefaultRoot::VersionHistory,
        )
        .expect("version history folder");
        let store = Arc::new(crate::version_history::store::VersionStore::open(root));
        self.initialize_version_history(Arc::clone(&store))
            .expect("version history");
        store
    }

    pub fn version_store(
        &self,
    ) -> Result<Option<Arc<crate::version_history::store::VersionStore>>, Error> {
        Ok(self.inner()?.version_store.clone())
    }

    fn practice_file(
        &self,
        rebind: Option<&PgnCapabilityRebind>,
    ) -> Result<Option<(Arc<crate::infra::path_authority::AuthorizedDir>, String)>, Error> {
        let Some(directory) = self.inner()?.practice_directory.clone() else {
            return Ok(None);
        };
        let Some(rebind) = rebind else {
            return Ok(None);
        };
        Ok(Some((directory, rebind.practice_storage_key()?)))
    }

    /// Gives a file just created from a removed one its practice progress; see
    /// [`crate::practice::carry_file_state`].
    pub(crate) fn carry_practice(
        &self,
        source_key: &str,
        target_key: &str,
        version: Option<&crate::infra::path_authority::AuthorizedDir>,
    ) -> Result<bool, Error> {
        let Some(directory) = self.inner()?.practice_directory.clone() else {
            return Ok(false);
        };
        crate::practice::carry_file_state(&directory, source_key, target_key, version)
    }

    /// Atomic replacement changes the inode. Keep practice evidence serialized across that
    /// change as well as across commands which resolved the previous inode before waiting.
    /// The shared keyed registry retains only outstanding leases, bounded by distinct file ids
    /// with active callers. The final lease's Drop removes its entry on completion, error,
    /// cancellation, or an unused lease being dropped.
    fn practice_edit_lock(&self, file_id: String) -> Result<KeyedLockLease<'_, EditOwner>, Error> {
        self.edit_owner(EditOwner::PracticeFile(file_id))
    }

    fn practice_mutation_lock(
        &self,
        rebind: Option<&PgnCapabilityRebind>,
    ) -> Result<Option<KeyedLockLease<'_, EditOwner>>, Error> {
        self.practice_file(rebind)?
            .map(|(_, file_id)| self.practice_edit_lock(file_id))
            .transpose()
    }
    #[cfg(test)]
    pub(crate) fn set_scan_attempt_action(
        &self,
        action: Option<RevisionAttemptAction>,
    ) -> Result<(), Error> {
        self.inner()?.scan_attempt_action = action;
        Ok(())
    }

    #[cfg(test)]
    fn scan_attempt_action(&self) -> Result<Option<RevisionAttemptAction>, Error> {
        Ok(self.inner()?.scan_attempt_action.clone())
    }

    #[cfg(test)]
    fn set_read_attempt_action(&self, action: Option<RevisionAttemptAction>) -> Result<(), Error> {
        self.inner()?.read_attempt_action = action;
        Ok(())
    }

    #[cfg(test)]
    fn observe_read_attempt_action(&self) -> Result<(), Error> {
        let action = self.inner()?.read_attempt_action.clone();
        if let Some(action) = action {
            action();
        }
        Ok(())
    }

    fn inner(&self) -> Result<std::sync::MutexGuard<'_, PgnRepositoryInner>, Error> {
        self.inner
            .lock()
            .map_err(|_| Error::Conflict("PGN repository lock was poisoned".into()))
    }

    #[cfg(test)]
    fn retained_edit_lock_count(&self) -> Result<usize, Error> {
        let _inner = self.inner()?;
        Ok(self.edit_locks.len())
    }

    #[cfg(test)]
    pub(crate) fn set_read_chunk_hook(&self, hook: Option<BoundedHook>) -> Result<(), Error> {
        self.inner()?.read_chunk_hook = hook;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn read_chunk_hook(&self) -> Result<Option<BoundedHook>, Error> {
        Ok(self.inner()?.read_chunk_hook.clone())
    }

    #[cfg(all(test, unix))]
    fn set_post_commit_hook(&self, hook: Option<BoundedHook>) -> Result<(), Error> {
        self.inner()?.post_commit_hook = hook;
        Ok(())
    }

    #[cfg(test)]
    fn post_commit_hook(&self) -> Result<Option<BoundedHook>, Error> {
        Ok(self.inner()?.post_commit_hook.clone())
    }

    #[cfg(test)]
    pub(crate) fn set_scan_line_hook(&self, hook: Option<BoundedHook>) -> Result<(), Error> {
        self.inner()?.scan_line_hook = hook;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn scan_line_hook(&self) -> Result<Option<BoundedHook>, Error> {
        Ok(self.inner()?.scan_line_hook.clone())
    }

    #[cfg(test)]
    pub(crate) fn has_cached_ranges(
        &self,
        identity: &crate::infra::path_authority::PgnSnapshotIdentity,
    ) -> Result<bool, Error> {
        let inner = self.inner()?;
        Ok(inner.cache.keys().any(|key| &key.identity == identity))
    }

    #[cfg(test)]
    pub(crate) fn has_cached_count(
        &self,
        identity: &crate::infra::path_authority::PgnSnapshotIdentity,
    ) -> Result<bool, Error> {
        Ok(self.inner()?.counts.contains_key(identity))
    }

    #[cfg(test)]
    pub(crate) fn set_edit_worker_hook(&self, hook: Option<BoundedHook>) -> Result<(), Error> {
        self.inner()?.edit_worker_hook = hook;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn edit_worker_hook(&self) -> Result<Option<BoundedHook>, Error> {
        Ok(self.inner()?.edit_worker_hook.clone())
    }

    #[cfg(test)]
    pub(crate) fn observe_edit_lock_wait(
        &self,
    ) -> Result<tokio::sync::oneshot::Receiver<()>, Error> {
        let (signal, receiver) = OneShotSignal::new();
        self.inner()?.edit_lock_wait_signal = Some(signal);
        Ok(receiver)
    }

    #[cfg(test)]
    pub(crate) fn notify_edit_lock_wait(&self) -> Result<(), Error> {
        if let Some(signal) = self.inner()?.edit_lock_wait_signal.take() {
            signal.notify();
        }
        Ok(())
    }

    #[cfg(all(test, unix))]
    pub(crate) fn observe_edit_lock_acquired(
        &self,
    ) -> Result<tokio::sync::oneshot::Receiver<()>, Error> {
        let (signal, receiver) = OneShotSignal::new();
        self.inner()?.edit_lock_acquired_signal = Some(signal);
        Ok(receiver)
    }

    #[cfg(test)]
    pub(crate) fn notify_edit_lock_acquired(&self) -> Result<(), Error> {
        if let Some(signal) = self.inner()?.edit_lock_acquired_signal.take() {
            signal.notify();
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn set_count_hook(&self, hook: Option<BoundedHook>) -> Result<(), Error> {
        self.inner()?.count_hook = hook;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn set_create_post_register_hook(
        &self,
        hook: Option<CreatePostRegisterHook>,
    ) -> Result<(), Error> {
        self.inner()?.create_post_register_hook = hook;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn take_create_post_register_hook(
        &self,
    ) -> Result<Option<CreatePostRegisterHook>, Error> {
        Ok(self.inner()?.create_post_register_hook.take())
    }

    #[cfg(test)]
    pub(crate) fn count_hook(&self) -> Result<Option<BoundedHook>, Error> {
        Ok(self.inner()?.count_hook.clone())
    }

    #[cfg(test)]
    pub(crate) fn set_atomic_file_injector(
        &self,
        injector: Option<Arc<dyn crate::infra::fs::AtomicWriterInjector + Send + Sync>>,
    ) -> Result<(), Error> {
        self.inner()?.atomic_file_injector = injector;
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn atomic_file_injector(
        &self,
    ) -> Result<Option<Arc<dyn crate::infra::fs::AtomicWriterInjector + Send + Sync>>, Error> {
        Ok(self.inner()?.atomic_file_injector.clone())
    }

    fn tick(inner: &mut PgnRepositoryInner) -> u64 {
        inner.clock = inner.clock.wrapping_add(1);
        inner.clock
    }

    pub(crate) fn edit_lock(
        &self,
        identity: crate::infra::path_authority::PgnSnapshotIdentity,
    ) -> Result<KeyedLockLease<'_, EditOwner>, Error> {
        self.edit_owner(EditOwner::File(identity))
    }

    pub(crate) fn collection_edit_lock(
        &self,
        collection: uuid::Uuid,
    ) -> Result<KeyedLockLease<'_, EditOwner>, Error> {
        self.edit_owner(EditOwner::Collection(collection))
    }

    fn edit_owner(&self, identity: EditOwner) -> Result<KeyedLockLease<'_, EditOwner>, Error> {
        // Preserve poisoned-repository admission refusal without lending the cache mutex.
        let _inner = self.inner()?;
        Ok(self.edit_locks.lease(identity))
    }

    fn get(&self, key: &CacheKey) -> Result<Option<Arc<[GameRange]>>, Error> {
        let mut inner = self.inner()?;
        let now = Self::tick(&mut inner);
        Ok(inner.cache.get_mut(key).map(|entry| {
            entry.last_used = now;
            entry.games.clone()
        }))
    }

    fn cached_count(&self, key: &CacheKey) -> Result<Option<usize>, Error> {
        let mut inner = self.inner()?;
        let now = Self::tick(&mut inner);
        Ok(inner
            .counts
            .get_mut(&key.identity)
            .filter(|entry| entry.revision == key.revision)
            .map(|entry| {
                entry.last_used = now;
                entry.games
            }))
    }

    fn retain_count(&self, key: &CacheKey, games: usize) -> Result<(), Error> {
        let mut inner = self.inner()?;
        let now = Self::tick(&mut inner);
        if inner.counts.len() >= MAX_CACHED_COUNTS && !inner.counts.contains_key(&key.identity) {
            if let Some(oldest) = least_recently_used(&inner.counts, |entry| entry.last_used) {
                inner.counts.remove(&oldest);
            }
        }
        inner.counts.insert(
            key.identity.clone(),
            CachedCount {
                revision: key.revision.clone(),
                games,
                last_used: now,
            },
        );
        Ok(())
    }

    fn retain_if_within_budget(
        &self,
        key: CacheKey,
        games: Arc<[GameRange]>,
        retention: RangeRetention,
    ) -> Result<(), Error> {
        let mut inner = self.inner()?;
        let now = Self::tick(&mut inner);
        if let Some(replaced) = inner.cache.remove(&key) {
            inner.retained_bytes = inner
                .retained_bytes
                .saturating_sub(std::mem::size_of_val(replaced.games.as_ref()));
        }
        let retained_bytes = std::mem::size_of_val(games.as_ref());
        if retained_bytes > self.cache_byte_limit {
            return Ok(());
        }
        while inner.cache.len() >= MAX_CACHE_ENTRIES
            || inner.retained_bytes > self.cache_byte_limit - retained_bytes
        {
            if retention == RangeRetention::FreeRoomOnly {
                return Ok(());
            }
            if let Some(oldest) = least_recently_used(&inner.cache, |entry| entry.last_used) {
                if let Some(evicted) = inner.cache.remove(&oldest) {
                    inner.retained_bytes = inner
                        .retained_bytes
                        .saturating_sub(std::mem::size_of_val(evicted.games.as_ref()));
                }
            } else {
                break;
            }
        }
        inner.retained_bytes += retained_bytes;
        inner.cache.insert(
            key,
            CachedScan {
                games,
                last_used: now,
            },
        );
        Ok(())
    }

    pub(crate) fn invalidate(
        &self,
        identity: &crate::infra::path_authority::PgnSnapshotIdentity,
    ) -> Result<(), Error> {
        let mut inner = self.inner()?;
        inner.counts.remove(identity);
        let removed_bytes = inner
            .cache
            .iter()
            .filter(|(key, _)| &key.identity == identity)
            .map(|(_, entry)| std::mem::size_of_val(entry.games.as_ref()))
            .sum::<usize>();
        inner.cache.retain(|key, _| &key.identity != identity);
        inner.retained_bytes = inner.retained_bytes.saturating_sub(removed_bytes);
        Ok(())
    }
}

fn least_recently_used<K: Clone, V>(
    entries: &HashMap<K, V>,
    last_used: impl Fn(&V) -> u64,
) -> Option<K> {
    entries
        .iter()
        .min_by_key(|(_, entry)| last_used(entry))
        .map(|(key, _)| key.clone())
}

fn snapshot_key(snapshot: &crate::infra::path_authority::PgnSnapshot) -> CacheKey {
    CacheKey {
        identity: snapshot.identity.clone(),
        revision: FileRevision {
            size: snapshot.revision.size,
            mtime_nanos: snapshot.revision.mtime_nanos,
            ctime_nanos: snapshot.revision.ctime_nanos,
        },
    }
}

/// The tag pairs of one header line as `(name, value)`, values unescaped (`\"` and `\\`), or
/// `None` when the line is not a header line by [`tag_value_spans`]. Used by the label of a game in
/// a PGN file attached to a Coach material (step 6).
pub fn tag_pairs(line: &str) -> Option<Vec<(String, String)>> {
    let bytes = line.as_bytes();
    let spans = tag_value_spans(bytes)?;
    Some(
        spans
            .into_iter()
            .map(|span| {
                (
                    line[span.name].to_owned(),
                    unescape_tag_value(&line[span.value]),
                )
            })
            .collect(),
    )
}

/// A tag value as written between its quotes, without its escapes.
pub(crate) fn unescape_tag_value(raw: &str) -> String {
    let mut value = String::new();
    let mut chars = raw.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                value.push(next);
            }
        } else {
            value.push(ch);
        }
    }
    value
}

fn is_tag_header(line: &str, in_brace_comment: bool) -> bool {
    !in_brace_comment && tag_value_spans(line.as_bytes()).is_some()
}

pub(crate) struct TagValueSpan {
    pub(crate) name: std::ops::Range<usize>,
    pub(crate) value: std::ops::Range<usize>,
}

/// The offset of the quote that ends the tag value starting at `start`: the first unescaped one
/// followed by optional blanks and `]`, because exporters leave quotes inside a value unescaped.
/// Without such a quote on the line it is the first unescaped quote, which may be on a later line.
/// An escape at the end of a line ends the search too. `None` when no quote was found by then.
fn closing_quote(bytes: &[u8], start: usize) -> Option<usize> {
    let mut first = None;
    let mut at = start;
    while let Some(byte) = bytes.get(at) {
        match byte {
            b'"' => {
                let mut after = at + 1;
                while matches!(bytes.get(after), Some(b' ' | b'\t')) {
                    after += 1;
                }
                if bytes.get(after) == Some(&b']') {
                    return Some(at);
                }
                first.get_or_insert(at);
            }
            b'\r' | b'\n' if first.is_some() => return first,
            b'\\' => {
                at += 1;
                if matches!(bytes.get(at), None | Some(b'\r' | b'\n')) {
                    return first;
                }
            }
            _ => {}
        }
        at += 1;
    }
    first
}

/// A physical header line contains complete tag pairs and whitespace only. Both range
/// detection and lossless header editing use these exact byte spans, including escapes.
pub(crate) fn tag_value_spans(bytes: &[u8]) -> Option<Vec<TagValueSpan>> {
    let mut at = if bytes.starts_with(&[0xef, 0xbb, 0xbf]) {
        3
    } else {
        0
    };
    let mut spans = Vec::new();
    loop {
        while bytes.get(at).is_some_and(u8::is_ascii_whitespace) {
            at += 1;
        }
        if at == bytes.len() {
            return (!spans.is_empty()).then_some(spans);
        }
        if bytes.get(at) != Some(&b'[') {
            return None;
        }
        at += 1;
        let name_start = at;
        while bytes
            .get(at)
            .is_some_and(|byte| byte.is_ascii_alphanumeric() || *byte == b'_')
        {
            at += 1;
        }
        let name = name_start..at;
        if name.is_empty() || !matches!(bytes.get(at), Some(b' ' | b'\t')) {
            return None;
        }
        while matches!(bytes.get(at), Some(b' ' | b'\t')) {
            at += 1;
        }
        if bytes.get(at) != Some(&b'"') {
            return None;
        }
        at += 1;
        let value = at..closing_quote(bytes, at)?;
        if bytes[value.clone()]
            .iter()
            .any(|byte| matches!(byte, b'\r' | b'\n'))
        {
            return None;
        }
        at = value.end;
        at += 1;
        while matches!(bytes.get(at), Some(b' ' | b'\t')) {
            at += 1;
        }
        if bytes.get(at) != Some(&b']') {
            return None;
        }
        at += 1;
        spans.push(TagValueSpan { name, value });
    }
}

/// Follows `{ … }` comment state across one line (quoted strings and `;` comments respected).
pub(crate) fn update_brace_comment(line: &str, in_brace_comment: &mut bool) {
    let mut in_quoted_string = false;
    let mut escaped = false;
    for character in line.chars() {
        if *in_brace_comment {
            if character == '}' {
                *in_brace_comment = false;
            }
            continue;
        }
        if escaped {
            escaped = false;
            continue;
        }
        if in_quoted_string && character == '\\' {
            escaped = true;
            continue;
        }
        match character {
            '"' => in_quoted_string = !in_quoted_string,
            ';' if !in_quoted_string => break,
            '{' if !in_quoted_string => *in_brace_comment = true,
            _ => {}
        }
    }
}

fn tag_whitespace(character: char) -> bool {
    matches!(character, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
}

struct TagPair {
    name: std::ops::Range<usize>,
    pair: std::ops::Range<usize>,
    value: std::ops::Range<usize>,
}

fn opening_tag_pairs(text: &str) -> Vec<TagPair> {
    let mut tags = Vec::new();
    let mut at = 0;
    while at < text.len() {
        let rest = &text[at..];
        let whitespace = rest.len() - rest.trim_start_matches(tag_whitespace).len();
        if whitespace > 0 {
            at += whitespace;
            continue;
        }
        let delimiter = match text.as_bytes()[at] {
            b'{' => Some('}'),
            b'%' | b';' => Some('\n'),
            _ => None,
        };
        if let Some(delimiter) = delimiter {
            let Some(end) = rest.find(delimiter) else {
                break;
            };
            at += end + 1;
            continue;
        }
        let start = at;
        if text.as_bytes()[at] != b'[' {
            break;
        }
        at += 1;
        at += text[at..].len() - text[at..].trim_start_matches(tag_whitespace).len();
        let name_start = at;
        for character in text[at..].chars() {
            if tag_whitespace(character) || matches!(character, '"' | ']') {
                break;
            }
            at += character.len_utf8();
        }
        let name = name_start..at;
        let whitespace = text[at..].len() - text[at..].trim_start_matches(tag_whitespace).len();
        if name.is_empty() || whitespace == 0 {
            break;
        }
        at += whitespace;
        if text.as_bytes().get(at) != Some(&b'"') {
            break;
        }
        at += 1;
        let Some(end) = closing_quote(text.as_bytes(), at) else {
            break;
        };
        let value = at..end;
        at = end + 1;
        at += text[at..].len() - text[at..].trim_start_matches(tag_whitespace).len();
        if text.as_bytes().get(at) != Some(&b']') {
            break;
        }
        at += 1;
        tags.push(TagPair {
            name,
            pair: start..at,
            value,
        });
    }
    tags
}

fn starts_with_tag_header(text: &str) -> bool {
    let first_line = text
        .split('\n')
        .find(|line| !line.as_bytes().iter().all(u8::is_ascii_whitespace))
        .unwrap_or("");
    tag_value_spans(first_line.as_bytes()).is_some()
}

/// Edits opening tag pairs without rewriting moves or comments. Values are already PGN-escaped,
/// so a heading transferred from another game retains its exact value text. The game is read line
/// by line ([`crate::db::decode_text_lines`]) and returned as UTF-8, so a non-UTF-8 game Studio
/// edits is written as UTF-8 (d-20261203-14).
pub(crate) fn edit_tag_pair(
    pgn: &[u8],
    name: &str,
    value: Option<&[u8]>,
) -> Result<Vec<u8>, Error> {
    let pgn = crate::db::decode_text_lines(pgn);
    let pgn: &str = &pgn;
    let eol = if pgn.contains("\r\n") { "\r\n" } else { "\n" };
    let sections: Vec<_> = opening_tag_pairs(pgn)
        .into_iter()
        .filter(|tag| &pgn[tag.name.clone()] == name)
        .collect();
    let mut text = pgn.to_owned();
    for tag in sections.iter().rev() {
        let start = tag.pair.start;
        let end = tag.pair.end;
        let line_start = text[..start].rfind('\n').map_or(0, |at| at + 1);
        let line_end = text[end..].find('\n').map_or(text.len(), |at| end + at + 1);
        let leading_blank = text[line_start..start]
            .trim_matches(tag_whitespace)
            .is_empty();
        if leading_blank && text[end..line_end].trim_matches(tag_whitespace).is_empty() {
            text.replace_range(line_start..line_end, "");
        } else if leading_blank {
            let after = end + text[end..].len() - text[end..].trim_start_matches([' ', '\t']).len();
            text.replace_range(start..after, "");
        } else {
            let before = text[..start].trim_end_matches([' ', '\t']).len();
            text.replace_range(before..end, "");
        }
    }
    let Some(value) = value else {
        if !sections.is_empty() && !starts_with_tag_header(&text) {
            text.insert_str(0, &format!("[Event \"?\"]{eol}"));
        }
        return Ok(text.into_bytes());
    };
    let value = std::str::from_utf8(value).map_err(|_| malformed("PGN tag is not valid UTF-8"))?;
    let tag = format!("[{name} \"{value}\"]{eol}");
    let remaining = opening_tag_pairs(&text);
    let Some(last) = remaining.last() else {
        return Ok(
            format!("{tag}{}{text}", if sections.is_empty() { eol } else { "" }).into_bytes(),
        );
    };
    let end = last.pair.end;
    let newline = text[end..].find('\n').map(|at| end + at);
    let line_end = newline.unwrap_or(text.len());
    if text[end..line_end].trim_matches(tag_whitespace).is_empty() {
        if let Some(newline) = newline {
            text.insert_str(newline + 1, &tag);
        } else {
            text.push_str(eol);
            text.push_str(&tag);
        }
    } else {
        let after = end + text[end..].len() - text[end..].trim_start_matches([' ', '\t']).len();
        text.replace_range(end..after, &format!("{eol}{tag}"));
    }
    Ok(text.into_bytes())
}

/// Sets an opening tag's value where the tag stands, so the tag order stays as written. A tag the
/// game lacks, or repeats, goes through [`edit_tag_pair`], which leaves one copy after the others.
/// `value` is already PGN-escaped.
pub(crate) fn set_tag_value(pgn: &[u8], name: &str, value: &str) -> Result<Vec<u8>, Error> {
    let decoded = crate::db::decode_text_lines(pgn);
    let text: &str = &decoded;
    let matching: Vec<_> = opening_tag_pairs(text)
        .into_iter()
        .filter(|tag| &text[tag.name.clone()] == name)
        .collect();
    let [only] = matching.as_slice() else {
        return edit_tag_pair(pgn, name, Some(value.as_bytes()));
    };
    let mut edited = text.to_owned();
    edited.replace_range(only.value.clone(), value);
    Ok(edited.into_bytes())
}

/// The tag that holds a side's FIDE ID, by the side's name tag.
pub(crate) fn fide_id_tag_name(name_tag: &str) -> Option<&'static str> {
    match name_tag {
        "White" => Some("WhiteFideId"),
        "Black" => Some("BlackFideId"),
        _ => None,
    }
}

/// Whether writing `name` (escaped) over the `stored` spelling of a side's name names another
/// player. The side's FIDE ID belongs to the player, so it goes with the former name.
pub(crate) fn names_another_player(stored: Option<&str>, name: &str) -> bool {
    stored.map(|stored| unescape_tag_value(stored).trim().to_owned())
        != Some(unescape_tag_value(name).trim().to_owned())
}

fn escaped_section(value: &str) -> Result<String, Error> {
    escaped_tag_value(value, MAX_SECTION_UTF16_UNITS)
}

/// A game name as its tag value; an empty name is the PGN unknown marker "?", which the Seven
/// Tag Roster's White, Black and Event tags carry instead of being left out.
pub(crate) fn escaped_game_name(value: &str) -> Result<String, Error> {
    let escaped = escaped_tag_value(value, MAX_GAME_NAME_UTF16_UNITS)?;
    Ok(if escaped.is_empty() {
        "?".to_owned()
    } else {
        escaped
    })
}

/// A tag value with its whitespace runs collapsed to one space, cut to `max_units` UTF-16 units
/// and PGN-escaped.
fn escaped_tag_value(value: &str, max_units: usize) -> Result<String, Error> {
    let normalized = value
        .split(tag_whitespace)
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let units: Vec<_> = normalized.encode_utf16().take(max_units).collect();
    let normalized = String::from_utf16(&units)
        .map_err(|_| Error::InvalidInput("tag length limit splits a Unicode character".into()))?;
    Ok(normalized
        .chars()
        .flat_map(|character| {
            matches!(character, '\\' | '"')
                .then_some('\\')
                .into_iter()
                .chain(Some(character))
        })
        .collect())
}

const LINE_TOO_LONG_MESSAGE: &str = "PGN line exceeds the 1 MiB limit";

fn malformed(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn read_bounded_line<R: Read>(reader: &mut BufReader<R>, line: &mut Vec<u8>) -> io::Result<usize> {
    line.clear();
    let mut limited = reader.by_ref().take((MAX_LINE_LEN + 1) as u64);
    let bytes = limited.read_until(b'\n', line)?;
    if bytes > MAX_LINE_LEN {
        return Err(malformed(LINE_TOO_LONG_MESSAGE));
    }
    Ok(bytes)
}

/// Strict, synchronous byte-range scanner. Every range excludes a UTF-8 BOM and is
/// `[start, end)`, with `end` at the next game's header line start (including accepted indentation) or EOF.
#[cfg(test)]
fn scan_games<R: Read + Seek>(reader: R) -> io::Result<Vec<GameRange>> {
    scan_games_cancelled(reader, &CancellationToken::new())
}

/// Comment-, BOM- and CRLF-aware `[start, end)` game ranges, mapping I/O and cancellation onto `Error`.
pub fn scan_game_ranges(
    reader: impl Read + Seek,
    cancellation: &CancellationToken,
) -> Result<Vec<GameRange>, Error> {
    scan_games_cancelled(reader, cancellation)
        .map_err(|error| crate::cancellable_read::map_read_error(error, cancellation))
}

#[derive(Default)]
struct PgnGameBoundaryState {
    in_game: bool,
    header_block_ended: bool,
    in_brace_comment: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum LineBoundary {
    Continue,
    FirstGameStart,
    NextGameStart,
}

impl PgnGameBoundaryState {
    fn feed_line(&mut self, line: &str) -> LineBoundary {
        let header = is_tag_header(line, self.in_brace_comment);
        let escaped_line =
            !self.in_brace_comment && line.trim_start_matches([' ', '\t']).starts_with('%');
        let escaped_or_line_comment = escaped_line
            || (!self.in_brace_comment && line.trim_start_matches([' ', '\t']).starts_with(';'));
        let non_whitespace = !escaped_or_line_comment && !line.trim().is_empty();
        let boundary = if header && self.header_block_ended {
            self.header_block_ended = false;
            LineBoundary::NextGameStart
        } else if non_whitespace && !self.in_game {
            self.in_game = true;
            LineBoundary::FirstGameStart
        } else {
            LineBoundary::Continue
        };
        if !header && !escaped_line && self.in_game {
            self.header_block_ended = true;
        }
        if !header && !escaped_or_line_comment {
            update_brace_comment(line, &mut self.in_brace_comment);
        }
        boundary
    }

    fn in_brace_comment(&self) -> bool {
        self.in_brace_comment
    }
}

/// Counts PGN games incrementally across arbitrary byte chunks using the same
/// per-line boundary state machine as `scan_games_cancelled`. Lines exceeding
/// `MAX_LINE_LEN` stop counting and keep the last count; a non-UTF-8 line is read as
/// Windows-1252 like the scanner reads it.
#[derive(Default)]
pub(crate) struct StreamingPgnGameCounter {
    boundary: PgnGameBoundaryState,
    bom_checked: bool,
    bom_buf: [u8; 3],
    bom_len: usize,
    line: Vec<u8>,
    count: u32,
    stopped: bool,
}

impl StreamingPgnGameCounter {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn push_bytes(&mut self, mut chunk: &[u8]) -> u32 {
        if self.stopped || chunk.is_empty() {
            return self.count;
        }
        if !self.bom_checked {
            let need = self.bom_buf.len() - self.bom_len;
            let take = need.min(chunk.len());
            self.bom_buf[self.bom_len..self.bom_len + take].copy_from_slice(&chunk[..take]);
            self.bom_len += take;
            chunk = &chunk[take..];
            if self.bom_len < self.bom_buf.len() {
                return self.count;
            }
            self.bom_checked = true;
            if self.bom_buf != [0xEF, 0xBB, 0xBF] {
                let prefix = self.bom_buf;
                self.push_body_bytes(&prefix);
                if self.stopped {
                    return self.count;
                }
            }
        }
        if !chunk.is_empty() {
            self.push_body_bytes(chunk);
        }
        self.count
    }

    pub(crate) fn finish(&mut self) -> u32 {
        if self.stopped {
            return self.count;
        }
        if !self.bom_checked && self.bom_len > 0 {
            self.bom_checked = true;
            let prefix = self.bom_buf;
            let len = self.bom_len;
            self.push_body_bytes(&prefix[..len]);
            if self.stopped {
                return self.count;
            }
        }
        if !self.line.is_empty() {
            self.consume_buffered_line();
        }
        self.count
    }

    fn push_body_bytes(&mut self, bytes: &[u8]) {
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            if self.line.len().saturating_add(part.len()) > MAX_LINE_LEN {
                self.stop();
                return;
            }
            self.line.extend_from_slice(part);
            if part.last() == Some(&b'\n') {
                self.consume_buffered_line();
            }
        }
    }

    fn consume_buffered_line(&mut self) {
        let text = crate::db::decode_pgn_text(&self.line);
        match self.boundary.feed_line(&text) {
            LineBoundary::FirstGameStart | LineBoundary::NextGameStart => {
                self.count = self.count.saturating_add(1);
            }
            LineBoundary::Continue => {}
        }
        self.line.clear();
    }

    fn stop(&mut self) {
        self.stopped = true;
        self.line.clear();
        self.line.shrink_to_fit();
    }
}

/// The games of a PGN file read leniently (Coach step 6, a PGN file attached to a material): each
/// game's text as it stands in the file with `\n` line ends, and whether games past `max_games`, or
/// text past the decoded-byte bound, were left out.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct LenientPgnGames {
    pub games: Vec<String>,
    pub cut: bool,
}

/// Splits `bytes` into games with the same boundary state as [`scan_game_ranges`], but never
/// refuses a line: a leading UTF-8 byte-order mark is stripped from the raw bytes first, then each
/// line is decoded on its own by [`crate::db::decode_pgn_text`] (a valid UTF-8 line stays as it is,
/// any other is read as Windows-1252), so the UTF-8 lines of a file mixing encodings stay intact.
/// An unclosed brace comment at the end is kept as text. A line keeps its end as `\n` (a `\r\n`
/// becomes `\n`). Splitting stops once the kept games hold more than `max_bytes` of decoded text,
/// so a large file is never decoded whole. Only cancellation fails, as `Error::Cancellation`.
pub fn split_games_lenient(
    bytes: &[u8],
    max_games: usize,
    max_bytes: usize,
    cancellation: &CancellationToken,
) -> Result<LenientPgnGames, Error> {
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let mut boundary = PgnGameBoundaryState::default();
    let mut out = LenientPgnGames::default();
    let mut current: Option<String> = None;
    let mut kept = 0usize;
    for (index, raw) in body.split_inclusive(|byte| *byte == b'\n').enumerate() {
        if index % 1024 == 0 && cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let line = crate::db::decode_pgn_text(raw);
        match boundary.feed_line(&line) {
            LineBoundary::FirstGameStart | LineBoundary::NextGameStart => {
                if let Some(game) = current.take() {
                    out.games.push(game);
                }
                if out.games.len() >= max_games {
                    out.cut = true;
                    return Ok(out);
                }
                current = Some(String::new());
            }
            LineBoundary::Continue => {}
        }
        if let Some(game) = current.as_mut() {
            let before = game.len();
            match line.strip_suffix("\r\n") {
                Some(text) => {
                    game.push_str(text);
                    game.push('\n');
                }
                None => game.push_str(&line),
            }
            kept += game.len() - before;
            if kept > max_bytes {
                out.cut = true;
                break;
            }
        }
    }
    if let Some(game) = current {
        out.games.push(game);
    }
    Ok(out)
}

fn scan_games_cancelled<R: Read + Seek>(
    reader: R,
    cancellation: &CancellationToken,
) -> io::Result<Vec<GameRange>> {
    let mut reader = BufReader::new(reader);
    reader.seek(SeekFrom::Start(0))?;
    let mut leading = Vec::with_capacity(3);
    reader.by_ref().take(3).read_to_end(&mut leading)?;
    let start = if leading == [0xEF, 0xBB, 0xBF] {
        3
    } else {
        reader.seek(SeekFrom::Start(0))?;
        0
    };
    let mut games: Vec<GameRange> = Vec::new();
    let mut line = Vec::new();
    let mut boundary = PgnGameBoundaryState::default();
    #[cfg(test)]
    let mut observed_attempt = false;
    loop {
        if cancellation.is_cancelled() {
            return Err(io::Error::new(
                io::ErrorKind::Interrupted,
                "PGN scan cancelled",
            ));
        }
        let line_start = reader.stream_position()?;
        let bytes = read_bounded_line(&mut reader, &mut line)?;
        if bytes == 0 {
            break;
        }
        #[cfg(test)]
        if let Some(hook) = current_scan_line_hook() {
            hook.notify_and_wait();
        }
        #[cfg(test)]
        if !observed_attempt {
            observed_attempt = true;
            observe_scan_attempt_action();
        }
        let line = crate::db::decode_pgn_text(&line);
        match boundary.feed_line(&line) {
            LineBoundary::NextGameStart => {
                games
                    .last_mut()
                    .expect("game start implies a game range")
                    .end = line_start;
                games.push(GameRange {
                    start: line_start,
                    end: line_start,
                });
            }
            LineBoundary::FirstGameStart => {
                let origin = line_start.max(start);
                games.push(GameRange {
                    start: origin,
                    end: origin,
                });
            }
            LineBoundary::Continue => {}
        }
    }
    let end = reader.stream_position()?;
    if let Some(last) = games.last_mut() {
        last.end = end;
    }
    if boundary.in_brace_comment() {
        return Err(malformed("PGN brace comment is not closed before EOF"));
    }
    Ok(games)
}

fn scan_file(
    snapshot: &crate::infra::path_authority::PgnSnapshot,
    cancellation: &CancellationToken,
) -> Result<(CacheKey, Arc<[GameRange]>), Error> {
    let key = snapshot_key(snapshot);
    let games = scan_game_ranges(snapshot.file.try_clone()?, cancellation)?.into();
    Ok((key, games))
}

type ScanCacheLookup = (CacheKey, Option<Arc<[GameRange]>>);

fn fresh_snapshot(
    snapshot: &crate::infra::path_authority::PgnSnapshot,
) -> Result<crate::infra::path_authority::PgnSnapshot, Error> {
    Ok(crate::infra::path_authority::PgnSnapshot {
        file: snapshot.file.try_clone()?,
        identity: snapshot.identity.clone(),
        revision: snapshot.current_revision()?,
    })
}

fn revision_matches(
    snapshot: &crate::infra::path_authority::PgnSnapshot,
    key: &CacheKey,
) -> Result<bool, Error> {
    let revision = snapshot.current_revision()?;
    Ok(revision.size == key.revision.size
        && revision.mtime_nanos == key.revision.mtime_nanos
        && revision.ctime_nanos == key.revision.ctime_nanos)
}

fn next_revision_attempt(
    snapshot: &crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    attempt: &mut usize,
    cancellation: &CancellationToken,
) -> Result<crate::infra::path_authority::PgnSnapshot, Error> {
    repository.invalidate(&snapshot.identity)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if *attempt + 1 >= MAX_REVISION_ATTEMPTS {
        return Err(Error::StaleGame);
    }
    *attempt += 1;
    fresh_snapshot(snapshot)
}

fn cached_scan(
    snapshot: &crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
) -> Result<ScanCacheLookup, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let key = snapshot_key(snapshot);
    if let Some(games) = repository.get(&key)? {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        return Ok((key, Some(games)));
    }
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    Ok((key, None))
}

pub(crate) fn scan_current_blocking(
    snapshot: crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
) -> Result<(CacheKey, Arc<[GameRange]>), Error> {
    scan_retaining_blocking(
        snapshot,
        repository,
        RangeRetention::EvictOthers,
        cancellation,
    )
}

fn scan_retaining_blocking(
    mut snapshot: crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    retention: RangeRetention,
    cancellation: &CancellationToken,
) -> Result<(CacheKey, Arc<[GameRange]>), Error> {
    if let (key, Some(games)) = cached_scan(&snapshot, repository, cancellation)? {
        return Ok((key, games));
    }
    #[cfg(test)]
    let scan_line_hook = repository.scan_line_hook()?;
    #[cfg(test)]
    let _guard = {
        set_scan_line_hook(scan_line_hook);
        set_scan_attempt_action(repository.scan_attempt_action()?);
        struct HookGuard;
        impl Drop for HookGuard {
            fn drop(&mut self) {
                set_scan_line_hook(None);
                set_scan_attempt_action(None);
            }
        }
        HookGuard
    };
    let mut attempt = 0;
    loop {
        let (key, cached) = cached_scan(&snapshot, repository, cancellation)?;
        if let Some(games) = cached {
            return Ok((key, games));
        }
        let outcome = scan_file(&snapshot, cancellation);
        if cancellation.is_cancelled() || matches!(outcome, Err(Error::Cancellation)) {
            return Err(Error::Cancellation);
        }
        let unchanged = revision_matches(&snapshot, &key);
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        if unchanged? {
            let (key, games) = outcome?;
            repository.retain_count(&key, games.len())?;
            repository.retain_if_within_budget(key.clone(), games.clone(), retention)?;
            return Ok((key, games));
        }
        snapshot = next_revision_attempt(&snapshot, repository, &mut attempt, cancellation)?;
    }
}

async fn scan_current(
    snapshot: crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
) -> Result<(CacheKey, Arc<[GameRange]>), Error> {
    if let (key, Some(games)) = cached_scan(&snapshot, repository, cancellation)? {
        return Ok((key, games));
    }
    let repository = repository.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            scan_current_blocking(snapshot, &repository, token)
        })
        .await
}

fn checked_index(n: i32) -> Result<usize, Error> {
    Ok(crate::infra::validation::ValidGameIndex::new(n)?.as_usize())
}

fn checked_range(start: i32, end: i32) -> Result<(usize, usize), Error> {
    let range = crate::infra::validation::ValidGameRange::new(start, end)?;
    let start = range.start;
    let count = range.count;
    if count > MAX_PAGE_LEN {
        return Err(Error::ResourceLimit(format!(
            "PGN page exceeds {MAX_PAGE_LEN} games"
        )));
    }
    Ok((start, count))
}

pub(crate) fn read_range_bytes(
    file: &mut (impl Read + Seek),
    range: GameRange,
    cancellation: &CancellationToken,
) -> Result<Vec<u8>, Error> {
    let bytes = range.byte_len()?;
    let len =
        usize::try_from(bytes).map_err(|_| Error::ResourceLimit("PGN game is too large".into()))?;
    if len > MAX_PGN_BYTES {
        return Err(Error::ResourceLimit("PGN game exceeds 10 MiB".into()));
    }
    file.seek(SeekFrom::Start(range.start))?;
    let mut data = vec![0; len];
    let mut offset = 0;
    while offset < len {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let chunk = (len - offset).min(IO_CHUNK_LEN);
        file.read_exact(&mut data[offset..offset + chunk])?;
        offset += chunk;
        #[cfg(test)]
        if let Some(hook) = current_read_chunk_hook() {
            hook.notify_and_wait();
        }
    }
    Ok(data)
}

/// Outcome of reading a scanner range as a single parser game.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum RangeGame<T> {
    /// The range contained exactly one parser game.
    One(T),
    /// The range was empty after the reader's whitespace and `%`-line skipping.
    Empty,
    /// A further `read_game` would return `Some` after the first game.
    Remainder,
}

pub(crate) const MORE_THAN_ONE_GAME: &str = "PGN text contains more than one game";
pub(crate) const PGN_NOT_PARSEABLE: &str =
    "This PGN could not be parsed. Check that comments and headers are closed";

struct SkipRemainder;

impl Visitor for SkipRemainder {
    type Result = ();

    fn end_headers(&mut self) -> Skip {
        Skip(true)
    }

    fn end_game(&mut self) {}
}

#[cfg(test)]
pub(crate) struct RemainderCheckHook {
    pub entered: std::sync::mpsc::SyncSender<()>,
    pub release: std::sync::mpsc::Receiver<()>,
}

#[cfg(test)]
std::thread_local! {
    static TEST_REMAINDER_HOOK: std::cell::RefCell<Option<RemainderCheckHook>> = const {
        std::cell::RefCell::new(None)
    };
}

#[cfg(test)]
pub(crate) fn set_test_remainder_check_hook(hook: Option<RemainderCheckHook>) {
    TEST_REMAINDER_HOOK.with(|current| *current.borrow_mut() = hook);
}

#[cfg(test)]
fn trigger_remainder_check_hook() {
    let hook = TEST_REMAINDER_HOOK.with(|current| current.borrow_mut().take());
    if let Some(hook) = hook {
        let _ = hook.entered.send(());
        let _ = hook.release.recv_timeout(std::time::Duration::from_secs(5));
    }
}

/// Reads a scanner range's bytes as one of three outcomes: `One` when the range
/// contains exactly one parser game, `Empty` when nothing but whitespace and `%`
/// lines is present, or `Remainder` when a further `read_game` would return `Some`
/// after the first game.
///
/// After the caller's visitor consumes the first game, a further `read_game` with a
/// skipping visitor decides the remainder: `Some` is refused, independent of visitor
/// callbacks. Only whitespace and `%` escape lines may follow.
pub(crate) fn read_one_range_game<R, V>(
    reader: &mut BufferedReader<R>,
    visitor: &mut V,
) -> io::Result<RangeGame<V::Result>>
where
    R: Read,
    V: Visitor,
{
    let Some(game) = reader.read_game(visitor)? else {
        return Ok(RangeGame::Empty);
    };
    #[cfg(test)]
    trigger_remainder_check_hook();
    match reader.read_game(&mut SkipRemainder)? {
        Some(_) => Ok(RangeGame::Remainder),
        None => Ok(RangeGame::One(game)),
    }
}

fn refuse_multi_game_range(bytes: &[u8]) -> Result<(), Error> {
    match read_one_range_game(&mut BufferedReader::new(bytes), &mut SkipRemainder)? {
        RangeGame::One(()) | RangeGame::Empty => Ok(()),
        RangeGame::Remainder => Err(Error::InvalidInput(MORE_THAN_ONE_GAME.into())),
    }
}

/// One game read from a file range: its text, decoded line by line, and the stamp of its raw bytes.
/// The stamp is always taken from the bytes in the file, never from the decoded text, so it equals
/// the stamp every write and linked-collection check computes (d-20261203-14).
#[derive(Debug)]
struct RangeText {
    pgn: String,
    stamp: String,
}

fn read_ranges(
    mut file: impl Read + Seek,
    ranges: Vec<GameRange>,
    cancellation: &CancellationToken,
) -> Result<Vec<RangeText>, Error> {
    let mut games = Vec::with_capacity(ranges.len());
    for range in ranges {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let data = read_range_bytes(&mut file, range, cancellation)?;
        let stamp = game_stamp(&data);
        let pgn = match String::from_utf8(data) {
            Ok(pgn) => pgn,
            Err(error) => crate::db::decode_text_lines(error.as_bytes()).into_owned(),
        };
        games.push(RangeText { pgn, stamp });
    }
    Ok(games)
}

async fn scan_and_read_ranges<T: Send + 'static>(
    resolved: crate::infra::path_authority::ResolvedPath,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
    select: impl FnMut(&CacheKey, &[GameRange]) -> Result<(T, Vec<GameRange>), Error> + Send + 'static,
) -> Result<(CacheKey, T, Vec<RangeText>), Error> {
    let repository = repository.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            scan_and_read_ranges_blocking(resolved.pgn_snapshot()?, &repository, token, select)
        })
        .await
}

fn scan_and_read_ranges_blocking<T>(
    mut snapshot: crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
    mut select: impl FnMut(&CacheKey, &[GameRange]) -> Result<(T, Vec<GameRange>), Error>,
) -> Result<(CacheKey, T, Vec<RangeText>), Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    #[cfg(test)]
    let test_hook = repository.read_chunk_hook()?;
    #[cfg(test)]
    let _guard = {
        set_read_chunk_hook(test_hook);
        struct HookGuard;
        impl Drop for HookGuard {
            fn drop(&mut self) {
                set_read_chunk_hook(None);
            }
        }
        HookGuard
    };
    let mut attempt = 0;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let mut key = snapshot_key(&snapshot);
        let outcome = (|| {
            let (scanned_key, games) =
                scan_current_blocking(fresh_snapshot(&snapshot)?, repository, cancellation)?;
            key = scanned_key;
            let (selection, requested) = select(&key, &games)?;
            let values = read_ranges(snapshot.file.try_clone()?, requested, cancellation)?;
            Ok((selection, values))
        })();
        if cancellation.is_cancelled() || matches!(outcome, Err(Error::Cancellation)) {
            return Err(Error::Cancellation);
        }
        #[cfg(test)]
        repository.observe_read_attempt_action()?;
        let unchanged = revision_matches(&snapshot, &key);
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        if unchanged? {
            let (selection, values) = outcome?;
            return Ok((key, selection, values));
        }
        snapshot = next_revision_attempt(&snapshot, repository, &mut attempt, cancellation)?;
    }
}

pub fn game_stamp(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn revision_string_for_key(key: &CacheKey) -> String {
    let (device, inode) = key.identity.pair();
    format!(
        "{device}:{inode}:{}:{}:{}",
        key.revision.size, key.revision.mtime_nanos, key.revision.ctime_nanos
    )
}

pub fn revision_string(snapshot: &crate::infra::path_authority::PgnSnapshot) -> String {
    revision_string_for_key(&snapshot_key(snapshot))
}

pub(crate) fn copy_range(
    source: &mut (impl Read + Seek),
    target: &mut impl Write,
    start: u64,
    end: u64,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    #[cfg(test)]
    TEST_COPY_CHUNK_COUNT.with(|count| count.set(0));
    let len = end
        .checked_sub(start)
        .ok_or_else(|| Error::Conflict("invalid PGN byte range".into()))?;
    source.seek(SeekFrom::Start(start))?;
    let mut remaining = len;
    let mut buffer = [0; IO_CHUNK_LEN];
    while remaining > 0 {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let chunk = usize::try_from(remaining.min(buffer.len() as u64))
            .map_err(|_| Error::ResourceLimit("PGN copy range is too large".into()))?;
        let read = source.read(&mut buffer[..chunk])?;
        if read == 0 {
            return Err(Error::Conflict("PGN snapshot ended while copying".into()));
        }
        target.write_all(&buffer[..read])?;
        remaining -= u64::try_from(read)
            .map_err(|_| Error::ResourceLimit("PGN copy range is too large".into()))?;
        #[cfg(test)]
        {
            TEST_COPY_CHUNK_COUNT.with(|count| count.set(count.get().saturating_add(1)));
            if let Some(hook) = current_read_chunk_hook() {
                hook.notify_and_wait();
            }
        }
    }
    Ok(())
}

/// Whether the bytes before `start` are exactly a UTF-8 BOM: a game written or kept there needs no
/// separating newline before it.
fn follows_only_bom(source: &mut (impl Read + Seek), start: u64) -> Result<bool, Error> {
    if start != 3 {
        return Ok(false);
    }
    source.seek(SeekFrom::Start(0))?;
    let mut leading = [0; 3];
    source.read_exact(&mut leading)?;
    Ok(leading == [0xEF, 0xBB, 0xBF])
}

fn edit_existing(
    resolved: &mut crate::infra::path_authority::ResolvedPath,
    expected: CacheKey,
    snapshot: crate::infra::path_authority::PgnSnapshot,
    target: GameRange,
    mut replacement: Option<PgnReplacement>,
    rebind: Option<&PgnCapabilityRebind>,
    cancellation: &CancellationToken,
) -> Result<(crate::infra::fs::AtomicInstalledFile, Result<(), Error>), Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let write = |source: &mut crate::infra::inode_ownership::OwnedFile,
                 temporary: &mut crate::infra::inode_ownership::OwnedFile| {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        copy_range(source, temporary, 0, target.start, cancellation)?;
        if let Some(ref mut replacement) = replacement {
            if target.start > 0 && !replacement.starts_with_newline()? {
                source.seek(SeekFrom::Start(target.start - 1))?;
                let mut prior = [0];
                source.read_exact(&mut prior)?;
                if prior[0] != b'\n' && !follows_only_bom(source, target.start)? {
                    temporary.write_all(b"\n")?;
                }
            }
            replacement.write_to(temporary, cancellation)?;
            if !replacement.ends_with_newline()?
                && (target.end < expected.revision.size || target.end == target.start)
            {
                temporary.write_all(b"\n")?;
            }
        } else if target.start > 0 && target.end < expected.revision.size {
            source.seek(SeekFrom::Start(target.start - 1))?;
            let mut prior = [0];
            source.read_exact(&mut prior)?;
            source.seek(SeekFrom::Start(target.end))?;
            let mut following = [0];
            source.read_exact(&mut following)?;
            if prior[0] != b'\n'
                && following[0] != b'\n'
                && !follows_only_bom(source, target.start)?
            {
                temporary.write_all(b"\n")?;
            }
        }
        copy_range(
            source,
            temporary,
            target.end,
            expected.revision.size,
            cancellation,
        )?;
        Ok(())
    };
    match rebind {
        Some(rebind) => {
            rebind
                .authority
                .replace_pgn(&rebind.path_ref, resolved, snapshot, cancellation, write)
        }
        None => resolved
            .replace_pgn_atomic(snapshot, cancellation, write)
            .map(|installed| (installed, Ok(()))),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn count_pgn_games(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<i32, Error> {
    let operation = crate::native_read_operation(ticket, &window, &state, "count_pgn_games")?;
    let cancellation = operation.token();
    let state = state.inner().clone();
    crate::infra::operations::run_native_operation(operation, "count_pgn_games", async move {
        count_workspace_games(&state, &file, &cancellation).await
    })
    .await
}

async fn count_workspace_games(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<i32, Error> {
    let resolved = resolve_readable_pgn(state, file)?;
    count_pgn_games_core(resolved, cancellation, &state.pgn_repository).await
}

fn observe_count_hook(repository: &PgnRepository) -> Result<(), Error> {
    #[cfg(test)]
    if let Some(hook) = repository.count_hook()? {
        hook.notify_and_wait();
    }
    let _ = repository;
    Ok(())
}

pub(crate) const COUNT_LIMIT_MESSAGE: &str = "PGN count exceeds IPC limit";

fn checked_count(games: usize, cancellation: &CancellationToken) -> Result<i32, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    i32::try_from(games).map_err(|_| Error::ResourceLimit(COUNT_LIMIT_MESSAGE.into()))
}

/// The file's count without a scan when this revision was scanned before.
fn count_before_scan(
    snapshot: &crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
) -> Result<Option<i32>, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    observe_count_hook(repository)?;
    repository
        .cached_count(&snapshot_key(snapshot))?
        .map(|games| checked_count(games, cancellation))
        .transpose()
}

/// Counts the games of a file the caller goes on to read: a scan it needs keeps the ranges.
pub async fn count_pgn_games_core(
    resolved: crate::infra::path_authority::ResolvedPath,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<i32, Error> {
    count_retaining(
        resolved,
        cancellation,
        repository,
        RangeRetention::EvictOthers,
    )
    .await
}

/// Counts the games of one of many listed files, without evicting the ranges of any other file.
pub(crate) async fn count_listed_pgn_games(
    resolved: crate::infra::path_authority::ResolvedPath,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<i32, Error> {
    count_retaining(
        resolved,
        cancellation,
        repository,
        RangeRetention::FreeRoomOnly,
    )
    .await
}

async fn count_retaining(
    resolved: crate::infra::path_authority::ResolvedPath,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
    retention: RangeRetention,
) -> Result<i32, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let snapshot = resolved.pgn_snapshot()?;
    if let Some(count) = count_before_scan(&snapshot, repository, cancellation)? {
        return Ok(count);
    }
    let repository = repository.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let (_, games) = scan_retaining_blocking(snapshot, &repository, retention, token)?;
            checked_count(games.len(), token)
        })
        .await
}

pub(crate) fn count_pgn_games_core_blocking(
    snapshot: crate::infra::path_authority::PgnSnapshot,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<i32, Error> {
    if let Some(count) = count_before_scan(&snapshot, repository, cancellation)? {
        return Ok(count);
    }
    let (_, games) = scan_current_blocking(snapshot, repository, cancellation)?;
    checked_count(games.len(), cancellation)
}

#[tauri::command]
#[specta::specta]
pub async fn read_games(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    start: i32,
    end: i32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<StampedGame>, Error> {
    let operation = crate::native_read_operation(ticket, &window, &state, "read_games")?;
    let cancellation = operation.token();
    let repository = state.pgn_repository.clone();
    let resolved = resolve_pgn(
        &state,
        &file,
        crate::infra::path_authority::PathOperation::ReadPgn,
    )?;
    crate::infra::operations::run_native_operation(operation, "read_games", async move {
        read_games_core(resolved, start, end, &cancellation, &repository).await
    })
    .await
}

/// Returns a non-empty prefix of the requested range within `MAX_PAGE_BYTES`.
/// Callers continue at start + returned length; only the empty-file opening range returns empty.
/// An oversized first game returns one omission without reading its body.
pub async fn read_games_core(
    resolved: crate::infra::path_authority::ResolvedPath,
    start: i32,
    end: i32,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<Vec<StampedGame>, Error> {
    let (start, count) = checked_range(start, end)?;
    let (key, omission, values) =
        scan_and_read_ranges(resolved, repository, cancellation, move |_, games| {
            let end = start
                .checked_add(count)
                .ok_or_else(|| Error::InvalidInput("game range overflows".into()))?;
            let requested = if games.is_empty() && start == 0 && count == 1 {
                Vec::new()
            } else {
                let requested = games
                    .get(start..end)
                    .ok_or_else(|| Error::InvalidInput("game index is out of bounds".into()))?;
                let mut total_bytes = 0_u64;
                let mut selected_len = 0;
                for (index, range) in requested.iter().enumerate() {
                    let bytes = range.byte_len()?;
                    if index == 0 && bytes > MAX_PGN_BYTES as u64 {
                        return Ok((Some(GameOmission::TooLarge), Vec::new()));
                    }
                    let Some(next_bytes) = total_bytes.checked_add(bytes) else {
                        break;
                    };
                    if index > 0 && next_bytes > MAX_PAGE_BYTES as u64 {
                        break;
                    }
                    total_bytes = next_bytes;
                    selected_len = index + 1;
                }
                requested[..selected_len].to_vec()
            };
            Ok((None, requested))
        })
        .await?;
    let revision = revision_string_for_key(&key);
    if let Some(omission) = omission {
        return Ok(vec![StampedGame {
            pgn: String::new(),
            stamp: String::new(),
            revision,
            present: true,
            omission: Some(omission),
            linked: None,
        }]);
    }
    Ok(values
        .into_iter()
        .map(|RangeText { pgn, stamp }| StampedGame {
            stamp,
            pgn,
            revision: revision.clone(),
            present: true,
            omission: None,
            linked: None,
        })
        .collect())
}

#[tauri::command]
#[specta::specta]
pub async fn file_revision(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<String, Error> {
    let operation = crate::native_read_operation(ticket, &window, &state, "file_revision")?;
    let cancellation = operation.token();
    let resolved = resolve_pgn(
        &state,
        &file,
        crate::infra::path_authority::PathOperation::ReadPgn,
    )?;
    crate::infra::operations::run_native_operation(operation, "file_revision", async move {
        file_revision_core(resolved, &cancellation).await
    })
    .await
}

pub async fn file_revision_core(
    resolved: crate::infra::path_authority::ResolvedPath,
    cancellation: &CancellationToken,
) -> Result<String, Error> {
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |_| {
            let snapshot = resolved.pgn_snapshot()?;
            Ok(revision_string(&snapshot))
        })
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn read_game(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    ticket: Option<String>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<StampedGame, Error> {
    let operation = crate::native_read_operation(ticket, &window, &state, "read_game")?;
    let cancellation = operation.token();
    let state = state.inner().clone();
    crate::infra::operations::run_native_operation(operation, "read_game", async move {
        read_workspace_game(&state, &file, n, &cancellation).await
    })
    .await
}

async fn read_workspace_game(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    cancellation: &CancellationToken,
) -> Result<StampedGame, Error> {
    workspace_game_at(state, file, n, PastEnd::Refused, cancellation).await
}

/// Every game of a Library file as text, with the file's revision. A file of more than
/// [`MAX_PGN_BYTES`] is a resource limit; a file in the trash is [`Error::FileTrashed`].
pub(crate) async fn read_workspace_texts(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<(String, Vec<String>), Error> {
    let resolved = resolve_readable_pgn(state, file)?;
    let (key, (), values) = scan_and_read_ranges(
        resolved,
        &state.pgn_repository,
        cancellation,
        |_key, games| {
            let mut total = 0_u64;
            for range in games {
                total = total.saturating_add(range.byte_len()?);
            }
            if total > MAX_PGN_BYTES as u64 {
                return Err(Error::ResourceLimit(
                    "the file is too large to read whole".into(),
                ));
            }
            Ok(((), games.to_vec()))
        },
    )
    .await?;
    refuse_trashed_since(state, file, cancellation).await?;
    Ok((
        revision_string_for_key(&key),
        values.into_iter().map(|value| value.pgn).collect(),
    ))
}

/// Refuses a file that went into the trash while it was read.
async fn refuse_trashed_since(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let authority = state.pgn_path_authority.clone();
    let file = file.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |_token| {
            authority.with_mut(|authority| authority.ensure_pgn_not_trashed(&file))?
        })
        .await
}

/// A file's last game: its place, its stamp and the file's revision.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct LastGame {
    pub(crate) ordinal: i32,
    pub(crate) stamp: String,
    pub(crate) revision: String,
}

/// The last game of a Library file, `None` when it holds none.
pub(crate) async fn read_workspace_last_game(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<Option<LastGame>, Error> {
    let resolved = resolve_readable_pgn(state, file)?;
    let (key, count, values) = scan_and_read_ranges(
        resolved,
        &state.pgn_repository,
        cancellation,
        |_key, games| Ok((games.len(), games.last().copied().into_iter().collect())),
    )
    .await?;
    refuse_trashed_since(state, file, cancellation).await?;
    let Some(last) = values.into_iter().next_back() else {
        return Ok(None);
    };
    Ok(Some(LastGame {
        ordinal: i32::try_from(count - 1)
            .map_err(|_| Error::ResourceLimit("the file has too many games".into()))?,
        stamp: last.stamp,
        revision: revision_string_for_key(&key),
    }))
}

/// The game at `n` of a Library file, read like [`read_workspace_game`], where every place past
/// the last game is an absent game rather than only the one right after it.
pub(crate) async fn read_workspace_game_or_absent(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    cancellation: &CancellationToken,
) -> Result<StampedGame, Error> {
    workspace_game_at(state, file, n, PastEnd::Absent, cancellation).await
}

async fn workspace_game_at(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    past_end: PastEnd,
    cancellation: &CancellationToken,
) -> Result<StampedGame, Error> {
    let resolved = resolve_readable_pgn(state, file)?;
    let mut game =
        read_game_slot(resolved, n, past_end, cancellation, &state.pgn_repository).await?;
    let authority = state.pgn_path_authority.clone();
    let file = file.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            authority.with_mut(|authority| authority.ensure_pgn_not_trashed(&file))??;
            if game.present {
                game.linked = crate::db::linked_collections::qualify_source(
                    &authority,
                    &file,
                    n,
                    &game.stamp,
                    &game.revision,
                    token,
                )?;
            }
            Ok(game)
        })
        .await
}

/// What a read past the last game gives: the place right after it is always the empty append
/// slot; a place further on is refused, or absent too.
#[derive(Clone, Copy, PartialEq, Eq)]
enum PastEnd {
    Refused,
    Absent,
}

async fn read_game_core(
    resolved: crate::infra::path_authority::ResolvedPath,
    n: i32,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<StampedGame, Error> {
    read_game_slot(resolved, n, PastEnd::Refused, cancellation, repository).await
}

async fn read_game_slot(
    resolved: crate::infra::path_authority::ResolvedPath,
    n: i32,
    past_end: PastEnd,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<StampedGame, Error> {
    let n = checked_index(n)?;
    let (key, present, values) =
        scan_and_read_ranges(resolved, repository, cancellation, move |_key, games| {
            if n < games.len() {
                Ok((true, vec![games[n]]))
            } else if n == games.len() || past_end == PastEnd::Absent {
                Ok((false, Vec::new()))
            } else {
                Err(Error::InvalidInput("game index is out of bounds".into()))
            }
        })
        .await?;
    let RangeText { pgn, stamp } = if present {
        values
            .into_iter()
            .next()
            .ok_or_else(|| Error::Conflict("PGN read returned no selected game".into()))?
    } else {
        RangeText {
            pgn: String::new(),
            stamp: game_stamp(b""),
        }
    };
    Ok(StampedGame {
        stamp,
        pgn,
        revision: revision_string_for_key(&key),
        present,
        omission: None,
        linked: None,
    })
}

/// Takes a version of a PGN file right before Studio changes it (d-20261201-07). Callers hold
/// the practice and edit locks and have resolved any pending practice journal, so the copy and
/// its practice progress form one consistent pair. Best effort: a failure is logged and never
/// fails the edit.
async fn capture_pgn_version(
    repository: &PgnRepository,
    rebind: Option<&PgnCapabilityRebind>,
    resolved: &crate::infra::path_authority::ResolvedPath,
    game_count: usize,
    cancellation: &CancellationToken,
) {
    match capture_pgn_version_with(
        repository,
        rebind,
        resolved,
        game_count,
        crate::version_history::store::CaptureMode::Throttled,
        crate::version_history::store::VersionReason::Edit,
        cancellation,
    )
    .await
    {
        Ok(_) | Err(Error::Cancellation) => {}
        Err(error) => log::warn!("PGN version could not be taken: {}", error.diagnostic()),
    }
}

async fn capture_pgn_version_with(
    repository: &PgnRepository,
    rebind: Option<&PgnCapabilityRebind>,
    resolved: &crate::infra::path_authority::ResolvedPath,
    game_count: usize,
    mode: crate::version_history::store::CaptureMode,
    reason: crate::version_history::store::VersionReason,
    cancellation: &CancellationToken,
) -> Result<Option<crate::version_history::store::StoredVersion>, Error> {
    let Some(store) = repository.version_store()? else {
        return Ok(None);
    };
    let Some(rebind) = rebind else {
        return Ok(None);
    };
    let key = rebind.practice_storage_key()?;
    let practice = repository.practice_file(Some(rebind))?;
    let display_name = resolved
        .target()
        .and_then(std::path::Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let mut source = resolved.pgn_snapshot()?.file;
    let entry = resolved.pgn_directory_entry();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let size = source.metadata()?.len();
            let version = store.capture(
                &key,
                crate::version_history::store::VersionKind::Pgn,
                &display_name,
                mode,
                reason,
                None,
                Box::new(|bucket, leaf, practice_dir| {
                    crate::version_history::store::write_stream_payload(
                        bucket,
                        leaf,
                        &mut source,
                        size,
                        token,
                    )?;
                    let has_practice = match (&practice, practice_dir) {
                        (Some((directory, file_id)), Some(destination)) => {
                            crate::practice::export_file_state(
                                directory,
                                file_id,
                                game_count,
                                destination,
                            )?
                        }
                        _ => false,
                    };
                    Ok(crate::version_history::store::CapturedPayload {
                        game_count: game_count as u64,
                        has_practice,
                        display_name: None,
                    })
                }),
            )?;
            if version.is_some() {
                // The version is worth more than the file's type, so an unreadable metadata file
                // only leaves the type recorded before.
                let recorded = entry.and_then(|(directory, entry)| {
                    store.record_metadata(&key, || {
                        crate::file_workspace::metadata_from(&directory, &entry)
                    })
                });
                if let Err(error) = recorded {
                    log::warn!(
                        "PGN version was taken without the file's type: {}",
                        error.diagnostic()
                    );
                }
            }
            Ok(version)
        })
        .await
}

async fn resolve_practice_before_mutation(
    repository: &PgnRepository,
    rebind: Option<&PgnCapabilityRebind>,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let Some((directory, file_id)) = repository.practice_file(rebind)? else {
        return Ok(());
    };
    let check_directory = directory.clone();
    let check_id = file_id.clone();
    if !BLOCKING_GATEWAY
        .spawn(move || {
            crate::practice::has_pending_structural_mutation(&check_directory, &check_id)
        })
        .await?
    {
        return Ok(());
    }
    // The mutation's retained descriptor can predate a previous replacement. Recovery must
    // count the current authorized file even when that stale mutation will itself be refused.
    let binding = rebind
        .cloned()
        .ok_or_else(|| Error::Conflict("practice recovery requires a capability binding".into()))?;
    let current = BLOCKING_GATEWAY
        .spawn(move || binding.resolve_publication())
        .await?;
    resolve_practice_pending_locked(&current, repository, directory, file_id, cancellation).await
}

async fn resolve_practice_pending_locked(
    resolved: &crate::infra::path_authority::ResolvedPath,
    repository: &PgnRepository,
    directory: Arc<crate::infra::path_authority::AuthorizedDir>,
    file_id: String,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let check_directory = directory.clone();
    let check_id = file_id.clone();
    let pending = BLOCKING_GATEWAY
        .spawn(move || {
            crate::practice::has_pending_structural_mutation(&check_directory, &check_id)
        })
        .await?;
    if !pending {
        return Ok(());
    }
    let check_directory = directory.clone();
    let check_id = file_id.clone();
    let digest_resolution = BLOCKING_GATEWAY
        .spawn(move || crate::practice::has_pending_digest_resolution(&check_directory, &check_id))
        .await?;
    let count = if digest_resolution {
        0
    } else {
        let (_, games) = scan_current(resolved.pgn_snapshot()?, repository, cancellation).await?;
        games.len()
    };
    let sync = resolved.pgn_publication_sync()?;
    let mut source = resolved.pgn_snapshot()?.file;
    BLOCKING_GATEWAY
        .spawn(move || {
            let digest = streamed_digest(&mut source, &CancellationToken::new())?;
            crate::practice::resolve_pending_in(&directory, &file_id, count, Some(&digest), sync)
        })
        .await
}

/// Practice recovery takes the same edit lock as content writers, before the map lock.
pub(crate) async fn resolve_practice_pending(
    authority: crate::infra::path_authority::SharedPathAuthority,
    file_id: String,
    repository: PgnRepository,
    directory: Arc<crate::infra::path_authority::AuthorizedDir>,
) -> Result<(), Error> {
    let lookup_authority = authority.clone();
    let handle_id = file_id.clone();
    let storage_key = BLOCKING_GATEWAY
        .spawn(move || {
            lookup_authority
                .with_mut(|authority| {
                    authority.practice_storage_key(&crate::infra::path_authority::PathRef {
                        id: handle_id,
                    })
                })
                .map_err(Error::from)
                .and_then(std::convert::identity)
        })
        .await?;
    let practice_lock = repository.practice_edit_lock(storage_key.clone())?;
    let _practice_guard = practice_lock.lock().await;
    let handle = crate::infra::path_authority::FileWorkspaceHandle::new(
        crate::infra::path_authority::PathRef {
            id: file_id.clone(),
        },
    );
    let mut rebind = PgnCapabilityRebind::new(authority.clone(), &handle);
    let (resolved, prepared) = BLOCKING_GATEWAY
        .spawn(move || {
            rebind.capture_binding()?;
            let resolved = rebind.resolve_read()?;
            Ok((resolved, rebind))
        })
        .await?;
    let identity = resolved.pgn_snapshot()?.identity;
    let lock = prepared.edit_lock(&repository, identity)?;
    let _guard = lock.lock().await;
    let resolved = BLOCKING_GATEWAY
        .spawn(move || prepared.resolve_publication())
        .await?;
    resolve_practice_pending_locked(
        &resolved,
        &repository,
        directory,
        storage_key,
        &CancellationToken::new(),
    )
    .await
}

/// A PGN file whose practice and edit locks are held, with the scan the write starts from.
struct LockedPgn<'a> {
    key: CacheKey,
    games: Arc<[GameRange]>,
    // Released in this order, the reverse of taking them.
    _edit_lock: HeldKeyedLock<'a, EditOwner>,
    _practice_lock: Option<HeldKeyedLock<'a, EditOwner>>,
}

/// The one start of every write that edits a PGN file's games: captures the file's collection
/// binding, takes the practice lock and then the edit lock, refuses a binding that changed while
/// waiting, settles a pending practice change, and scans the file. A file no longer at
/// `expected_revision` is refused as stale, before the caller takes a version. A pending practice
/// change is settled even for a write that is then refused.
///
/// `with_pgn_overwrite_versioned` keeps its own start: it closes every handle before it waits and
/// also replaces files that cannot be scanned.
async fn begin_pgn_write<'a>(
    resolved: &crate::infra::path_authority::ResolvedPath,
    repository: &'a PgnRepository,
    mut rebind: Option<&mut PgnCapabilityRebind>,
    expected_revision: Option<&str>,
    cancellation: &CancellationToken,
) -> Result<LockedPgn<'a>, Error> {
    if let Some(rebind) = rebind.as_deref_mut() {
        rebind.capture_binding()?;
    }
    let rebind = rebind.as_deref();
    let practice_lock = match repository.practice_mutation_lock(rebind)? {
        Some(lease) => Some(lease.hold(cancellation).await?),
        None => None,
    };
    let identity = resolved.pgn_snapshot()?.identity;
    let lease = match rebind {
        Some(rebind) => rebind.edit_lock(repository, identity)?,
        None => repository.edit_lock(identity)?,
    };
    #[cfg(test)]
    repository.notify_edit_lock_wait()?;
    let edit_lock = lease.hold(cancellation).await?;
    if let Some(rebind) = rebind {
        rebind.validate_binding()?;
    }
    resolve_practice_before_mutation(repository, rebind, cancellation).await?;
    let (key, games) = scan_current(resolved.pgn_snapshot()?, repository, cancellation).await?;
    if expected_revision.is_some_and(|expected| revision_string_for_key(&key) != expected) {
        return Err(Error::StaleGame);
    }
    Ok(LockedPgn {
        key,
        games,
        _edit_lock: edit_lock,
        _practice_lock: practice_lock,
    })
}

struct PgnMutation {
    target: GameRange,
    replacement: Option<PgnReplacement>,
    expectation: Option<WriteExpectation>,
    stale_on_snapshot_change: bool,
    operation_name: &'static str,
    rebind: Option<PgnCapabilityRebind>,
}

enum PgnReplacement {
    Bytes(Vec<u8>),
    Stream(tempfile::NamedTempFile),
}

impl PgnReplacement {
    fn boundary_byte(&mut self, last: bool) -> Result<Option<u8>, Error> {
        match self {
            Self::Bytes(bytes) => Ok(if last { bytes.last() } else { bytes.first() }.copied()),
            Self::Stream(file) => {
                let size = file.as_file().metadata()?.len();
                if size == 0 {
                    return Ok(None);
                }
                file.as_file_mut()
                    .seek(SeekFrom::Start(if last { size - 1 } else { 0 }))?;
                let mut byte = [0];
                file.as_file_mut().read_exact(&mut byte)?;
                Ok(Some(byte[0]))
            }
        }
    }
    fn starts_with_newline(&mut self) -> Result<bool, Error> {
        Ok(self.boundary_byte(false)? == Some(b'\n'))
    }
    fn ends_with_newline(&mut self) -> Result<bool, Error> {
        Ok(self.boundary_byte(true)? == Some(b'\n'))
    }
    fn write_to(
        &mut self,
        target: &mut impl Write,
        cancellation: &CancellationToken,
    ) -> Result<(), Error> {
        match self {
            Self::Bytes(bytes) => {
                target.write_all(bytes)?;
            }
            Self::Stream(file) => {
                let size = file.as_file().metadata()?.len();
                copy_range(file.as_file_mut(), target, 0, size, cancellation)?;
            }
        }
        Ok(())
    }
}

/// Runs after a whole-file replacement (or a replacement that turned out byte-identical) while
/// the practice and edit locks are still held. It receives the file's game count before the
/// replacement.
type AfterWholeFileReplace = Box<dyn FnOnce(usize) -> Result<(), Error> + Send>;

/// How a whole-file replacement treats version history.
struct WholeFileVersioning {
    version: WholeFileVersion,
    after: Option<AfterWholeFileReplace>,
}

/// Which change a whole-file edit is, which decides the version it saves first.
#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum WholeFileVersion {
    /// An ordinary bulk edit: a throttled, best-effort version.
    Edit,
    /// A restore saves the current state first and stops when that fails.
    Restore,
    /// A rewrite of every game's place (a renumber) saves an unthrottled version and stops when
    /// that fails.
    Rewrite,
}

/// One streamed bulk edit uses the same lock, snapshot check, replacement and committed-error
/// boundary as a single-game edit. Preparation never materializes the collection's PGN text.
pub(crate) async fn transform_file_core<T: Send + 'static>(
    resolved: crate::infra::path_authority::ResolvedPath,
    expected_revision: String,
    repository: PgnRepository,
    rebind: PgnCapabilityRebind,
    cancellation: CancellationToken,
    version: WholeFileVersion,
    transform: impl FnOnce(
            &mut crate::infra::inode_ownership::OwnedFile,
            &[GameRange],
            &mut std::fs::File,
            &CancellationToken,
        ) -> Result<T, Error>
        + Send
        + 'static,
) -> Result<T, Error> {
    transform_file_core_with(
        resolved,
        expected_revision,
        repository,
        rebind,
        cancellation,
        transform,
        WholeFileVersioning {
            version,
            after: None,
        },
    )
    .await
}

async fn transform_file_core_with<T: Send + 'static>(
    resolved: crate::infra::path_authority::ResolvedPath,
    expected_revision: String,
    repository: PgnRepository,
    mut rebind: PgnCapabilityRebind,
    cancellation: CancellationToken,
    transform: impl FnOnce(
            &mut crate::infra::inode_ownership::OwnedFile,
            &[GameRange],
            &mut std::fs::File,
            &CancellationToken,
        ) -> Result<T, Error>
        + Send
        + 'static,
    versioning: WholeFileVersioning,
) -> Result<T, Error> {
    let locked = begin_pgn_write(
        &resolved,
        &repository,
        Some(&mut rebind),
        Some(&expected_revision),
        &cancellation,
    )
    .await?;
    let current_count = locked.games.len();
    if versioning.version != WholeFileVersion::Edit {
        let reason = match versioning.version {
            WholeFileVersion::Restore => {
                crate::version_history::store::VersionReason::BeforeRestore
            }
            _ => crate::version_history::store::VersionReason::Edit,
        };
        capture_pgn_version_with(
            &repository,
            Some(&rebind),
            &resolved,
            current_count,
            crate::version_history::store::CaptureMode::Forced,
            reason,
            &cancellation,
        )
        .await?;
    } else {
        capture_pgn_version(
            &repository,
            Some(&rebind),
            &resolved,
            current_count,
            &cancellation,
        )
        .await;
    }
    let after = versioning.after;
    let snapshot = resolved.pgn_snapshot()?;
    let scan_repository = repository.clone();
    let (key, replacement, value, unchanged) = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            if revision_string(&snapshot) != expected_revision {
                return Err(Error::StaleGame);
            }
            let mut source = snapshot.file.try_clone()?;
            let (key, ranges) = scan_current_blocking(snapshot, &scan_repository, token)?;
            let mut replacement = tempfile::NamedTempFile::new()?;
            let value = transform(&mut source, &ranges, replacement.as_file_mut(), token)?;
            let mut unchanged = replacement.as_file().metadata()?.len() == key.revision.size;
            if unchanged {
                source.seek(SeekFrom::Start(0))?;
                replacement.as_file_mut().seek(SeekFrom::Start(0))?;
                let mut left = [0u8; 64 * 1024];
                let mut right = [0u8; 64 * 1024];
                let mut remaining = key.revision.size;
                while remaining > 0 {
                    if token.is_cancelled() {
                        return Err(Error::Cancellation);
                    }
                    let count = remaining.min(left.len() as u64) as usize;
                    source.read_exact(&mut left[..count])?;
                    replacement.as_file_mut().read_exact(&mut right[..count])?;
                    if left[..count] != right[..count] {
                        unchanged = false;
                        break;
                    }
                    remaining -= count as u64;
                }
            }
            Ok((key, replacement, value, unchanged))
        })
        .await?;
    if unchanged {
        rebind.validate_binding()?;
        if snapshot_key(&resolved.pgn_snapshot()?) != key {
            return Err(Error::StaleGame);
        }
        run_after_whole_file_replace(after, current_count).await?;
        return Ok(value);
    }
    let size = key.revision.size;
    commit_pgn_mutation(
        resolved,
        key,
        PgnMutation {
            target: GameRange {
                start: 0,
                end: size,
            },
            replacement: Some(PgnReplacement::Stream(replacement)),
            expectation: None,
            stale_on_snapshot_change: true,
            operation_name: "transform_file",
            rebind: Some(rebind),
        },
        &repository,
        &cancellation,
    )
    .await?;
    run_after_whole_file_replace(after, current_count).await?;
    Ok(value)
}

async fn run_after_whole_file_replace(
    after: Option<AfterWholeFileReplace>,
    current_count: usize,
) -> Result<(), Error> {
    let Some(after) = after else {
        return Ok(());
    };
    BLOCKING_GATEWAY.spawn(move || after(current_count)).await
}

/// Runs a whole-file overwrite owned by an export (`run_pgn_export`: a database export or a Library
/// file's copy into an existing PGN file) under the PGN practice and edit locks, after taking a
/// version of the file's current content. The byte-offset cache is invalidated afterwards,
/// whatever the overwrite returned.
pub(crate) async fn with_pgn_overwrite<T, F>(
    resolved: crate::infra::path_authority::ResolvedPath,
    repository: PgnRepository,
    rebind: PgnCapabilityRebind,
    cancellation: CancellationToken,
    overwrite: impl FnOnce(CancellationToken) -> F,
) -> Result<T, Error>
where
    F: std::future::Future<Output = Result<T, Error>>,
{
    with_pgn_overwrite_versioned(
        resolved,
        repository,
        rebind,
        cancellation,
        OverwriteVersion::BestEffort,
        None,
        overwrite,
    )
    .await
}

const DOWNLOAD_VERSION_FAILED: &str = "the current file could not be saved as a version";

/// Whether `error` is a required overwrite version that could not be taken.
pub fn is_download_version_failure(error: &Error) -> bool {
    matches!(error, Error::Conflict(message) if message == DOWNLOAD_VERSION_FAILED)
}

/// Whether a failed version capture before an overwrite stops it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum OverwriteVersion {
    /// Log the failure and overwrite anyway (an export the user started).
    BestEffort,
    /// Refuse the overwrite with [`Error::Conflict`] when no version could be saved (a Library
    /// sync download replacing the file without asking). A file Studio cannot read as PGN is
    /// still saved as a version, with no game count, before it is replaced.
    Required,
}

pub(crate) async fn with_pgn_overwrite_versioned<T, F>(
    resolved: crate::infra::path_authority::ResolvedPath,
    repository: PgnRepository,
    mut rebind: PgnCapabilityRebind,
    cancellation: CancellationToken,
    version: OverwriteVersion,
    expected_revision: Option<&str>,
    overwrite: impl FnOnce(CancellationToken) -> F,
) -> Result<T, Error>
where
    F: std::future::Future<Output = Result<T, Error>>,
{
    rebind.capture_binding()?;
    let _practice_lock = match repository.practice_mutation_lock(Some(&rebind))? {
        Some(lease) => Some(lease.hold(&cancellation).await?),
        None => None,
    };
    let identity = resolved.pgn_snapshot()?.identity;
    // The overwrite opens the file itself; an open handle here would block its replacement on
    // Windows volumes without POSIX rename semantics.
    drop(resolved);
    let _edit_lock = rebind
        .edit_lock(&repository, identity.clone())?
        .hold(&cancellation)
        .await?;
    // A writer that held the lock first may have replaced the file: version the content the
    // overwrite will actually replace, or refuse when the file is no longer the one locked.
    rebind.validate_binding()?;
    {
        // Every handle opened here closes before the overwrite (see `drop(resolved)` above).
        let current = rebind.resolve_read()?;
        let snapshot = current.pgn_snapshot()?;
        if snapshot.identity != identity {
            return Err(Error::StaleGame);
        }
        resolve_practice_before_mutation(&repository, Some(&rebind), &cancellation).await?;
        if expected_revision.is_some_and(|expected| revision_string(&snapshot) != expected) {
            return Err(Error::StaleGame);
        }
        if snapshot.revision.size > 0 {
            let games = match scan_current(snapshot, &repository, &cancellation).await {
                Ok((_, games)) => Some(games.len()),
                Err(Error::Cancellation) => return Err(Error::Cancellation),
                Err(error) => {
                    log::warn!(
                        "PGN scan before an overwrite failed: {}",
                        error.diagnostic()
                    );
                    None
                }
            };
            match version {
                OverwriteVersion::BestEffort => {
                    // An export over a file Studio cannot read takes no version.
                    if let Some(games) = games {
                        capture_pgn_version(
                            &repository,
                            Some(&rebind),
                            &current,
                            games,
                            &cancellation,
                        )
                        .await
                    }
                }
                OverwriteVersion::Required => {
                    // The version keeps the bytes; a file Studio cannot read is kept with no
                    // game count.
                    match capture_pgn_version_with(
                        &repository,
                        Some(&rebind),
                        &current,
                        games.unwrap_or(0),
                        crate::version_history::store::CaptureMode::Forced,
                        crate::version_history::store::VersionReason::Edit,
                        &cancellation,
                    )
                    .await
                    {
                        Ok(Some(_)) => {}
                        // No version history: the version the download needs cannot exist.
                        Ok(None) => {
                            log::warn!("PGN version before a download: no version history");
                            return Err(Error::Conflict(DOWNLOAD_VERSION_FAILED.into()));
                        }
                        Err(Error::Cancellation) => return Err(Error::Cancellation),
                        Err(error) => {
                            log::warn!(
                                "PGN version before a download could not be taken: {}",
                                error.diagnostic()
                            );
                            return Err(Error::Conflict(DOWNLOAD_VERSION_FAILED.into()));
                        }
                    }
                }
            }
        }
    }
    let result = overwrite(cancellation).await;
    if let Err(error) = repository.invalidate(&identity) {
        log::warn!("PGN cache invalidation after an overwrite failed: {error}");
    }
    result
}

/// Replaces the Library PGN `file` with `bytes` (a Library sync download), only while the file
/// still has `expected_revision`, checked before the version is taken and again when it is
/// replaced. The current content is saved as a version first and a failed
/// capture refuses the write.
pub async fn replace_pgn_with_download(
    authority: crate::infra::path_authority::SharedPathAuthority,
    repository: PgnRepository,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    expected_revision: String,
    bytes: Vec<u8>,
    cancellation: CancellationToken,
) -> Result<(), Error> {
    let resolved = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
        authority.resolve(
            file.path_ref(),
            crate::infra::path_authority::PathOperation::WritePgn,
            &[],
        )
    })??;
    let rebind = PgnCapabilityRebind::new(authority.clone(), file);
    let path_ref = file.path_ref().clone();
    let checked_revision = expected_revision.clone();
    #[cfg(test)]
    let atomic_injector = repository.atomic_file_injector()?;
    with_pgn_overwrite_versioned(
        resolved,
        repository,
        rebind,
        cancellation,
        OverwriteVersion::Required,
        Some(&checked_revision),
        move |token| async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(token, move |token| {
                    #[cfg(test)]
                    let _injector_guard =
                        atomic_injector.map(crate::infra::fs::install_test_atomic_file_injector);
                    let mut target =
                        authority.with_paths(&[Place::Stored(&path_ref)], |authority| {
                            authority.resolve(
                                &path_ref,
                                crate::infra::path_authority::PathOperation::WritePgn,
                                &[],
                            )
                        })??;
                    let snapshot = target.pgn_snapshot()?;
                    if revision_string(&snapshot) != expected_revision {
                        return Err(Error::StaleGame);
                    }
                    let (_, rebound) = authority.replace_pgn(
                        &path_ref,
                        &mut target,
                        snapshot,
                        token,
                        |_, replacement| {
                            replacement.write_all(&bytes)?;
                            Ok(())
                        },
                    )?;
                    // The download is in place: the next listing registers the file again.
                    if let Err(error) = rebound {
                        log::warn!(
                            "library sync capability rebind failed after replacing the file: {}",
                            error.diagnostic()
                        );
                    }
                    Ok(())
                })
                .await
        },
    )
    .await
}

/// Runs `export`, which replaces the PGN file `destination` whole (a database export, a Library
/// file's copy). Exporting over a Library PGN file saves its current content as a version first
/// (d-20261201-07), under the locks of [`with_pgn_overwrite`]. Any other destination (a Save dialog
/// grant) is written as is: resolving it here would consume a one-shot grant.
pub(crate) async fn run_pgn_export<T, F>(
    state: &AppState,
    destination: &crate::infra::path_authority::FileWorkspaceHandle,
    cancellation: CancellationToken,
    export: impl FnOnce(CancellationToken) -> F,
) -> Result<T, Error>
where
    F: std::future::Future<Output = Result<T, Error>>,
{
    let authority = state.pgn_path_authority.clone();
    let versioned =
        authority.with_mut(|authority| authority.is_versionable_pgn(destination.path_ref()))?;
    if !versioned {
        return export(cancellation).await;
    }
    let resolved = resolve_pgn(
        state,
        destination,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    with_pgn_overwrite(
        resolved,
        state.pgn_repository.clone(),
        PgnCapabilityRebind::new(authority, destination),
        cancellation,
        export,
    )
    .await
}

/// Saves a byte-identical copy of the Library PGN file `file` to `destination`, the file chosen in
/// the Save dialog of `issue_pgn_export_destination`.
#[tauri::command]
#[specta::specta]
pub async fn export_pgn_file(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    destination: crate::infra::path_authority::FileWorkspaceHandle,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let operation = state.operations.accept("export_pgn_file")?;
    let cancellation = operation.token();
    let state = state.inner().clone();
    crate::infra::operations::run_native_operation(operation, "export_pgn_file", async move {
        let authority = state.pgn_path_authority.clone();
        let target = destination.clone();
        run_pgn_export(
            &state,
            &target,
            cancellation,
            move |cancellation| async move {
                BLOCKING_GATEWAY
                    .spawn_cancellable(cancellation, move |token| {
                        export_pgn_file_blocking(&authority, &file, &destination, token)
                    })
                    .await
            },
        )
        .await
    })
    .await
}

/// The copy reads one snapshot of `file` and is refused as stale when the file changed while it
/// was copied, so the destination never holds a mix of two versions.
pub(crate) fn export_pgn_file_blocking(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    destination: &crate::infra::path_authority::FileWorkspaceHandle,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let source = authority.with_paths(&[Place::Stored(file.path_ref())], |authority| {
        authority.ensure_pgn_not_trashed(file)?;
        authority
            .resolve(
                file.path_ref(),
                crate::infra::path_authority::PathOperation::ReadPgn,
                &[],
            )?
            .pgn_snapshot()
    })??;
    PgnExportTarget::prepare(authority, destination)?.replace(
        cancellation,
        crate::error::DurabilityStage::NativeExport,
        // Moved in, so the source closes before the rename: Windows' classic rename refuses
        // to replace a file that is still open, as when a file is exported onto itself.
        move |temporary| copy_pgn_snapshot(&source, temporary, cancellation),
    )
}

/// Copies all of `source` into `target`, refused as stale when the file changed meanwhile.
pub(crate) fn copy_pgn_snapshot(
    source: &crate::infra::path_authority::PgnSnapshot,
    target: &mut impl Write,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let mut bytes = source.file.try_clone()?;
    copy_range(&mut bytes, target, 0, source.revision.size, cancellation)?;
    if source.current_revision()? != source.revision {
        return Err(Error::StaleGame);
    }
    Ok(())
}

/// The PGN file an export replaces whole (a database export, a Library file's copy), resolved
/// and snapshotted before the export reads its source.
pub(crate) struct PgnExportTarget<'a> {
    authority: &'a crate::infra::path_authority::SharedPathAuthority,
    destination: &'a crate::infra::path_authority::FileWorkspaceHandle,
    resolved: crate::infra::path_authority::ResolvedPath,
    snapshot: crate::infra::path_authority::PgnSnapshot,
}

impl<'a> PgnExportTarget<'a> {
    /// An active linked collection's source file is refused: its index would no longer match it.
    pub(crate) fn prepare(
        authority: &'a crate::infra::path_authority::SharedPathAuthority,
        destination: &'a crate::infra::path_authority::FileWorkspaceHandle,
    ) -> Result<Self, Error> {
        let (resolved, snapshot) =
            authority.with_paths(&[Place::Stored(destination.path_ref())], |authority| {
                let resolved = authority.resolve(
                    destination.path_ref(),
                    crate::infra::path_authority::PathOperation::WritePgn,
                    &[],
                )?;
                let snapshot = resolved.pgn_snapshot()?;
                Ok::<_, Error>((resolved, snapshot))
            })??;
        if authority
            .collections()?
            .map(|service| service.contains_source(destination))
            .transpose()?
            .unwrap_or(false)
        {
            return Err(Error::Conflict(
                "choose an export destination outside active collections".into(),
            ));
        }
        Ok(Self {
            authority,
            destination,
            resolved,
            snapshot,
        })
    }

    /// Replaces the file with what `write` produces and rebinds the destination's capability to
    /// the installed file, so the Library, a version taken before and a later export still reach
    /// it. A failure after the replacement is reported as committed but uncertain.
    pub(crate) fn replace(
        mut self,
        cancellation: &CancellationToken,
        stage: crate::error::DurabilityStage,
        write: impl FnOnce(&mut crate::infra::inode_ownership::OwnedFile) -> Result<(), Error>,
    ) -> Result<(), Error> {
        let (installed, rebound) = self.authority.replace_pgn(
            self.destination.path_ref(),
            &mut self.resolved,
            self.snapshot,
            cancellation,
            |_, temporary| write(temporary),
        )?;
        let durable = crate::infra::fs::require_durable(installed.outcome, stage);
        let rebound = rebound.map_err(|error| {
            log::warn!("PGN export capability rebind failed after replacing the file: {error}");
            Error::CommittedDurabilityUncertain(crate::error::DurabilityStage::PgnCapabilityRebind)
        });
        durable.and(rebound)
    }
}

/// Restores version `id` of the PGN file in place: the current state is saved as a version
/// first, the file is replaced through the ordinary whole-file edit path (locks, revision check,
/// atomic replacement, capability rebind, cache invalidation, collection refresh), and the
/// version's practice progress replaces the file's current progress under the same locks.
pub(crate) async fn restore_pgn_version_core(
    resolved: crate::infra::path_authority::ResolvedPath,
    repository: PgnRepository,
    rebind: PgnCapabilityRebind,
    id: String,
    cancellation: CancellationToken,
) -> Result<(), Error> {
    let store = repository
        .version_store()?
        .ok_or_else(|| Error::Conflict("version history is unavailable".into()))?;
    let key = rebind.practice_storage_key()?;
    let practice = repository.practice_file(Some(&rebind))?;
    let staged = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            store.stage(&key, &id, token)
        })
        .await?;
    if staged.kind != crate::version_history::store::VersionKind::Pgn {
        return Err(Error::InvalidInput("unknown version".into()));
    }
    let mut payload = staged.payload()?;
    let size = staged.version.size;
    let restored_count = usize::try_from(staged.version.game_count).unwrap_or(usize::MAX);
    let expected_revision = revision_string(&resolved.pgn_snapshot()?);
    transform_file_core_with(
        resolved,
        expected_revision,
        repository,
        rebind,
        cancellation,
        move |_, _, replacement, token| copy_range(&mut payload, replacement, 0, size, token),
        WholeFileVersioning {
            version: WholeFileVersion::Restore,
            after: Some(Box::new(move |current_count| {
                let Some((directory, file_id)) = practice else {
                    return Ok(());
                };
                // The PGN file is already replaced here, so any failure is reported as a
                // committed write whose practice part is uncertain, never as "not restored".
                staged
                    .practice()
                    .and_then(|source| {
                        crate::practice::import_file_state(
                            &directory,
                            &file_id,
                            current_count,
                            restored_count,
                            source.as_ref(),
                        )
                    })
                    .map_err(|error| {
                        log::warn!(
                            "practice progress could not be restored: {}",
                            error.diagnostic()
                        );
                        Error::CommittedDurabilityUncertain(
                            crate::error::DurabilityStage::PracticeState,
                        )
                    })
            })),
        },
    )
    .await
}

async fn commit_pgn_mutation(
    mut resolved: crate::infra::path_authority::ResolvedPath,
    key: CacheKey,
    mutation: PgnMutation,
    repository: &PgnRepository,
    cancellation: &CancellationToken,
) -> Result<(), Error> {
    let PgnMutation {
        target,
        replacement,
        expectation,
        stale_on_snapshot_change,
        operation_name,
        rebind,
    } = mutation;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let commit_snapshot = resolved.pgn_snapshot()?;
    if snapshot_key(&commit_snapshot) != key {
        return Err(if stale_on_snapshot_change {
            Error::StaleGame
        } else {
            Error::Conflict("PGN changed after scan".into())
        });
    }
    if let Some(expectation) = expectation {
        if let WriteExpectation::LinkedGame { revision, .. } = &expectation {
            if let Some(rebind) = &rebind {
                rebind.validate_linked_source()?;
            }
            if *revision != revision_string_for_key(&key) {
                return Err(Error::StaleGame);
            }
        }
        if let WriteExpectation::GameAtRevision { revision, .. } = &expectation {
            if *revision != revision_string_for_key(&key) {
                return Err(Error::StaleGame);
            }
        }
        let matched = match expectation {
            WriteExpectation::Append => {
                target.start == key.revision.size && target.end == key.revision.size
            }
            WriteExpectation::Game { stamp }
            | WriteExpectation::GameAtRevision { stamp, .. }
            | WriteExpectation::LinkedGame { stamp, .. } => {
                let mut file = commit_snapshot.file.try_clone()?;
                let range = target;
                let replacing = replacement.is_some();
                BLOCKING_GATEWAY
                    .spawn_cancellable(cancellation.clone(), move |token| {
                        let bytes = read_range_bytes(&mut file, range, token)?;
                        if game_stamp(&bytes) != stamp {
                            return Err(Error::StaleGame);
                        }
                        // Replacing or deleting a range that holds several games would change
                        // games the caller never saw. A delete refuses any range that does not
                        // read as one game, as a batch delete does (f-20261212-07).
                        if !bytes.is_empty() {
                            match refuse_multi_game_range(&bytes) {
                                Err(error) if replacing => return Err(error),
                                Err(_) => {
                                    return Err(Error::InvalidInput(MORE_THAN_ONE_GAME.into()))
                                }
                                Ok(()) => {}
                            }
                        }
                        Ok(())
                    })
                    .await?;
                true
            }
        };
        if !matched {
            return Err(Error::StaleGame);
        }
    }
    let identity = key.identity.clone();
    let collection_rebind = rebind.clone();
    #[cfg(test)]
    let edit_hook = repository.edit_worker_hook()?;
    #[cfg(test)]
    let atomic_injector = repository.atomic_file_injector()?;

    let edit_result = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            #[cfg(test)]
            if let Some(ref hook) = edit_hook {
                hook.notify_and_wait();
            }
            #[cfg(test)]
            let _injector_guard =
                atomic_injector.map(crate::infra::fs::install_test_atomic_file_injector);
            if let Some(rebind) = &rebind {
                rebind.validate_binding()?;
            }
            edit_existing(
                &mut resolved,
                key,
                commit_snapshot,
                target,
                replacement,
                rebind.as_ref(),
                token,
            )
        })
        .await;

    let (installed, rebind_result) = match edit_result {
        Ok(result) => result,
        Err(err) => return Err(err),
    };
    let pgn_outcome = crate::infra::fs::require_durable(
        installed.outcome,
        crate::error::DurabilityStage::PgnEdit,
    );
    // Every failure from here on happens after the replacement was installed, so it is reported
    // as a committed-but-uncertain write: a raw rebind or cache error would tell the renderer the
    // game was not written, and a Save-As would then drop the "may have been written" notice.
    let rebind_outcome = rebind_result.map_err(|error| {
        log::warn!(
            "{operation_name} capability rebind failed after replacing file {:?}: {error}",
            identity.pair()
        );
        Error::CommittedDurabilityUncertain(crate::error::DurabilityStage::PgnCapabilityRebind)
    });
    let edit_outcome = pgn_outcome.and(rebind_outcome);

    if let Err(invalidation_error) = repository.invalidate(&identity) {
        log::warn!(
            "{operation_name} cache invalidation failed for file {:?}: {invalidation_error}",
            identity.pair()
        );
        if edit_outcome.is_ok() {
            return Err(Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::PgnCacheInvalidation,
            ));
        }
    }

    if let Some(rebind) = collection_rebind {
        let refresh = BLOCKING_GATEWAY
            .spawn_cancellable(CancellationToken::new(), move |token| {
                if let Some(service) = rebind.authority.collections()? {
                    service.refresh_source(
                        &rebind.authority,
                        &crate::infra::path_authority::FileWorkspaceHandle::new(rebind.path_ref),
                        token,
                    )?;
                }
                Ok(())
            })
            .await;
        if let Err(error) = refresh {
            log::warn!(
                "collection index refresh failed after PGN publication: {}",
                error.diagnostic()
            );
            edit_outcome?;
            return Err(Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::CollectionIndexRefresh,
            ));
        }
    }
    edit_outcome
}

#[derive(Debug, Clone, serde::Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PgnLineMove {
    pub kind: GameMoveKind,
    pub source: i32,
    pub before: i32,
    pub below_heading: bool,
}

#[derive(Debug, Clone, Copy, serde::Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum GameMoveKind {
    Line,
    Section,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GameMoveResult {
    pub changed: bool,
    pub start: i32,
    pub order: Vec<i32>,
}

fn streamed_digest(
    source: &mut (impl Read + Seek),
    token: &CancellationToken,
) -> Result<String, Error> {
    source.seek(SeekFrom::Start(0))?;
    let mut digest = Sha256::new();
    let mut buffer = [0; IO_CHUNK_LEN];
    loop {
        if token.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let count = source.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
    }
    Ok(format!("{:x}", digest.finalize()))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MoveToken {
    Heading(usize),
    Line(usize),
}

fn move_tokens(
    headings: &[Option<Vec<u8>>],
    movement: &PgnLineMove,
) -> Result<(Vec<usize>, Vec<Option<usize>>), Error> {
    let count = headings.len();
    let source = checked_index(movement.source)?;
    let before = checked_index(movement.before)?;
    if source >= count
        || before > count
        || (movement.below_heading && headings.get(before).is_none_or(Option::is_none))
    {
        return Err(Error::InvalidInput("invalid move destination".into()));
    }
    let mut tokens = Vec::with_capacity(count * 2);
    let mut boundaries = Vec::with_capacity(count + 1);
    let mut lines = Vec::with_capacity(count);
    for (index, heading) in headings.iter().enumerate() {
        boundaries.push(tokens.len());
        if heading.is_some() {
            tokens.push(MoveToken::Heading(index));
        }
        lines.push(tokens.len());
        tokens.push(MoveToken::Line(index));
    }
    boundaries.push(tokens.len());
    let destination = boundaries[before] + usize::from(movement.below_heading);
    let (start, end) = match movement.kind {
        GameMoveKind::Line => (lines[source], lines[source] + 1),
        GameMoveKind::Section => {
            if headings[source].is_none()
                || movement.below_heading
                || (before < count && headings[before].is_none())
            {
                return Err(Error::InvalidInput("invalid section move".into()));
            }
            let end = ((source + 1)..count)
                .find(|index| headings[*index].is_some())
                .unwrap_or(count);
            let start = boundaries[source];
            let end = boundaries[end];
            if destination > start && destination < end {
                return Err(Error::InvalidInput(
                    "section destination is inside its source".into(),
                ));
            }
            (start, end)
        }
    };
    let block: Vec<_> = tokens.drain(start..end).collect();
    let destination = if destination >= end {
        destination - (end - start)
    } else {
        destination.min(start)
    };
    tokens.splice(destination..destination, block);
    let mut order = Vec::with_capacity(count);
    let mut owners = Vec::with_capacity(count);
    let mut heading = None;
    for token in tokens {
        match token {
            MoveToken::Heading(index) => heading = Some(index),
            MoveToken::Line(index) => {
                order.push(index);
                owners.push(heading.take());
            }
        }
    }
    Ok((order, owners))
}

struct PreparedMove {
    result: GameMoveResult,
    target: GameRange,
    replacement: tempfile::NamedTempFile,
    original_digest: String,
    output_digest: String,
}

fn prepare_move(
    source: &mut (impl Read + Seek),
    games: &[GameRange],
    movement: &PgnLineMove,
    token: &CancellationToken,
) -> Result<PreparedMove, Error> {
    let mut headings = Vec::with_capacity(games.len());
    let mut eol: &[u8] = b"\n";
    for (index, range) in games.iter().enumerate() {
        let bytes = read_range_bytes(source, *range, token)?;
        if index == 0 && bytes.windows(2).any(|pair| pair == b"\r\n") {
            eol = b"\r\n";
        }
        headings.push(last_opening_tag_value(&bytes, "Section").map(String::into_bytes));
    }
    let (order, owners) = move_tokens(&headings, movement)?;
    let changed_at = |index: usize| {
        order[index] != index
            || headings[index].as_ref() != owners[index].and_then(|owner| headings[owner].as_ref())
    };
    let start = (0..games.len()).find(|index| changed_at(*index));
    let mut replacement = tempfile::NamedTempFile::new()?;
    let original_digest = streamed_digest(source, token)?;
    let Some(start) = start else {
        return Ok(PreparedMove {
            result: GameMoveResult {
                changed: false,
                start: 0,
                order: vec![],
            },
            target: GameRange { start: 0, end: 0 },
            replacement,
            output_digest: original_digest.clone(),
            original_digest,
        });
    };
    let end = (start..games.len())
        .rfind(|index| changed_at(*index))
        .map_or(start + 1, |index| index + 1);
    let target = GameRange {
        start: games[start].start,
        end: games[end - 1].end,
    };
    let mut starts = Vec::new();
    for index in start..end {
        starts.push(target.start + replacement.as_file_mut().stream_position()?);
        let old = order[index];
        let mut bytes = read_range_bytes(source, games[old], token)?;
        let heading = owners[index].and_then(|owner| headings[owner].as_deref());
        if headings[old].as_deref() != heading {
            bytes = edit_tag_pair(&bytes, "Section", heading)?;
        }
        if index > 0 && !starts_with_tag_header(&crate::db::decode_text_lines(&bytes)) {
            bytes.splice(0..0, b"[Event \"?\"]".iter().chain(eol).copied());
        }
        if index + 1 < games.len() && order[index + 1] != old + 1 {
            if !bytes.ends_with(b"\n") {
                bytes.extend_from_slice(eol);
            }
            if !bytes.ends_with(b"\n\n") && !bytes.ends_with(b"\r\n\r\n") {
                bytes.extend_from_slice(eol);
            }
        }
        if bytes.len() > MAX_PGN_BYTES {
            return Err(Error::ResourceLimit(
                "replacement PGN exceeds 10 MiB".into(),
            ));
        }
        replacement.write_all(&bytes)?;
    }
    let replacement_size = replacement.as_file().metadata()?.len();
    let size = source.seek(SeekFrom::End(0))?;
    let mut assembled = tempfile::NamedTempFile::new()?;
    copy_range(source, &mut assembled, 0, target.start, token)?;
    copy_range(
        replacement.as_file_mut(),
        &mut assembled,
        0,
        replacement_size,
        token,
    )?;
    copy_range(source, &mut assembled, target.end, size, token)?;
    let actual = scan_games_cancelled(assembled.as_file_mut(), token)?;
    validate_move_boundaries(&actual, games, start, &starts, target, replacement_size)?;
    let output_digest = streamed_digest(assembled.as_file_mut(), token)?;
    let changed = output_digest != original_digest;
    Ok(PreparedMove {
        result: GameMoveResult {
            changed,
            start: start as i32,
            order: if changed {
                order[start..end].iter().map(|old| *old as i32).collect()
            } else {
                vec![]
            },
        },
        target,
        replacement,
        original_digest,
        output_digest,
    })
}

fn validate_move_boundaries(
    actual: &[GameRange],
    games: &[GameRange],
    start: usize,
    starts: &[u64],
    target: GameRange,
    replacement_size: u64,
) -> Result<(), Error> {
    let end = start + starts.len();
    if actual.len() != games.len()
        || actual.iter().enumerate().any(|(index, range)| {
            let expected = if index < start {
                games[index].start
            } else if index < end {
                starts[index - start]
            } else {
                games[index].start - target.end + target.start + replacement_size
            };
            range.start != expected
        })
    {
        return Err(Error::InvalidInput(
            "move would change PGN game boundaries".into(),
        ));
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn move_games(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    game_move: PgnLineMove,
    revision: String,
    state: tauri::State<'_, AppState>,
) -> Result<GameMoveResult, Error> {
    let lease = state.operations.accept("move_games")?;
    refuse_positional_collection_write(&state, &file)?;
    let resolved = resolve_pgn(
        &state,
        &file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    move_games_core(lease, resolved, game_move, revision, repository, rebind).await
}

async fn move_games_core(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    movement: PgnLineMove,
    revision: String,
    repository: PgnRepository,
    mut rebind: PgnCapabilityRebind,
) -> Result<GameMoveResult, Error> {
    let cancellation = lease.token();
    crate::infra::operations::run_native_operation(lease, "move_games", async move {
        let locked = begin_pgn_write(
            &resolved,
            &repository,
            Some(&mut rebind),
            Some(&revision),
            &cancellation,
        )
        .await?;
        let (key, games) = (locked.key, locked.games);
        let count = games.len();
        capture_pgn_version(&repository, Some(&rebind), &resolved, count, &cancellation).await;
        let mut source = resolved.pgn_snapshot()?.file;
        let prepared = BLOCKING_GATEWAY
            .spawn_cancellable(cancellation.clone(), move |token| {
                prepare_move(&mut source, &games, &movement, token)
            })
            .await?;
        if !prepared.result.changed {
            rebind.validate_binding()?;
            if snapshot_key(&resolved.pgn_snapshot()?) != key {
                return Err(Error::StaleGame);
            }
            return Ok(prepared.result);
        }
        let practice = repository.practice_file(Some(&rebind))?;
        let pending_id = if let Some((directory, file_id)) = &practice {
            let directory = directory.clone();
            let file_id = file_id.clone();
            let order = prepared
                .result
                .order
                .iter()
                .map(|old| *old as usize)
                .collect();
            let start = prepared.result.start as usize;
            let original = prepared.original_digest.clone();
            let output = prepared.output_digest.clone();
            #[cfg(test)]
            let injector = repository.inner()?.reorder_journal_injector.clone();
            Some(
                BLOCKING_GATEWAY
                    .spawn(move || {
                        #[cfg(test)]
                        let _injector_guard =
                            injector.map(crate::infra::fs::install_test_atomic_file_injector);
                        crate::practice::prepare_reorder_in(
                            &directory, &file_id, count, start, order, original, output,
                        )
                    })
                    .await?,
            )
        } else {
            None
        };
        let result = commit_pgn_mutation(
            resolved,
            key,
            PgnMutation {
                target: prepared.target,
                replacement: Some(PgnReplacement::Stream(prepared.replacement)),
                expectation: None,
                stale_on_snapshot_change: true,
                operation_name: "move_games",
                rebind: Some(rebind),
            },
            &repository,
            &cancellation,
        )
        .await;
        finalize_practice_mutation(
            result,
            practice,
            pending_id,
            "reorder",
            crate::practice::finish_reorder_in,
        )
        .await?;
        Ok(prepared.result)
    })
    .await
}

pub(crate) enum AssembleSegment<'a> {
    /// Copies an existing game range unchanged from `source`.
    /// When `pad_blank_line_if_followed` is true and another output segment follows,
    /// ensures the copied bytes end in a blank line using `eol`.
    Keep {
        game_id: u32,
        range: GameRange,
        pad_blank_line_if_followed: bool,
    },
    /// Validates, converts line endings to `eol`, and writes one game's text.
    Text { game_id: u32, pgn: &'a str },
    /// Reads an existing game range from `source`, edits it, and writes the result like `Text`;
    /// only this one game is held in memory.
    Edited {
        game_id: u32,
        range: GameRange,
        edit: &'a GameTextEdit,
    },
}

/// An edit of one game's text, as `AssembleSegment::Edited` applies it.
pub(crate) type GameTextEdit = dyn Fn(&[u8]) -> Result<Vec<u8>, Error> + Sync;

pub(crate) struct AssembledGames {
    pub(crate) file: tempfile::NamedTempFile,
    pub(crate) size: u64,
}

struct WrittenSegment {
    game_id: u32,
    start: u64,
    end: u64,
}

fn detect_first_eol(
    source: &mut (impl Read + Seek),
    cancellation: &CancellationToken,
) -> Result<&'static [u8], Error> {
    source.seek(SeekFrom::Start(0))?;
    let mut buffer = [0u8; IO_CHUNK_LEN];
    let mut prev = 0u8;
    loop {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let read = source.read(&mut buffer)?;
        if read == 0 {
            return Ok(b"\n");
        }
        for &byte in &buffer[..read] {
            if byte == b'\n' {
                return Ok(if prev == b'\r' { b"\r\n" } else { b"\n" });
            }
            prev = byte;
        }
    }
}

fn convert_and_validate_game_text(
    game_id: u32,
    raw: &str,
    eol: &[u8],
    is_last_output: bool,
) -> Result<Vec<u8>, Error> {
    let trimmed = raw.trim_end_matches(['\r', '\n']);
    let mut bytes = Vec::with_capacity(trimmed.len().min(MAX_PGN_BYTES).saturating_add(4));
    if eol == b"\r\n" {
        let mut prev = 0u8;
        for &byte in trimmed.as_bytes() {
            if byte == b'\n' && prev != b'\r' {
                if bytes.len() + 2 > MAX_PGN_BYTES {
                    return Err(Error::PgnBatch(PgnBatchRefusal {
                        game: game_id,
                        reason: PgnBatchRefusalReason::TooLarge,
                    }));
                }
                bytes.push(b'\r');
                bytes.push(b'\n');
            } else {
                if bytes.len() + 1 > MAX_PGN_BYTES {
                    return Err(Error::PgnBatch(PgnBatchRefusal {
                        game: game_id,
                        reason: PgnBatchRefusalReason::TooLarge,
                    }));
                }
                bytes.push(byte);
            }
            prev = byte;
        }
    } else {
        if trimmed.len() > MAX_PGN_BYTES {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game: game_id,
                reason: PgnBatchRefusalReason::TooLarge,
            }));
        }
        bytes.extend_from_slice(trimmed.as_bytes());
    }
    let trailing = if is_last_output {
        eol.len()
    } else {
        eol.len() * 2
    };
    if bytes.len() + trailing > MAX_PGN_BYTES {
        return Err(Error::PgnBatch(PgnBatchRefusal {
            game: game_id,
            reason: PgnBatchRefusalReason::TooLarge,
        }));
    }
    bytes.extend_from_slice(eol);
    if !is_last_output {
        bytes.extend_from_slice(eol);
    }
    let mut boundary = PgnGameBoundaryState::default();
    for line in bytes.split_inclusive(|byte| *byte == b'\n') {
        if line.len() > MAX_LINE_LEN {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game: game_id,
                reason: PgnBatchRefusalReason::LineTooLong,
            }));
        }
        let decoded = crate::db::decode_pgn_text(line);
        boundary.feed_line(&decoded);
    }
    if boundary.in_brace_comment() {
        return Err(Error::PgnBatch(PgnBatchRefusal {
            game: game_id,
            reason: PgnBatchRefusalReason::UnclosedComment,
        }));
    }
    match read_one_range_game(
        &mut BufferedReader::new(bytes.as_slice()),
        &mut SkipRemainder,
    )? {
        RangeGame::One(()) => Ok(bytes),
        RangeGame::Empty | RangeGame::Remainder => Err(Error::PgnBatch(PgnBatchRefusal {
            game: game_id,
            reason: PgnBatchRefusalReason::NotOneGame,
        })),
    }
}

fn validate_assembled_boundaries(
    actual: &[GameRange],
    segments: &[WrittenSegment],
) -> Result<(), Error> {
    for (index, segment) in segments.iter().enumerate() {
        match actual.get(index) {
            Some(range) if segment.start <= range.start && range.start < segment.end => {}
            Some(range) if range.start >= segment.end => {
                // This segment never started a game (it was swallowed into the previous game).
                return Err(Error::PgnBatch(PgnBatchRefusal {
                    game: segment.game_id,
                    reason: PgnBatchRefusalReason::Boundary,
                }));
            }
            Some(range) => {
                // `range.start < segment.start`: an earlier segment split into an extra game.
                let culprit = segments
                    .iter()
                    .find(|candidate| candidate.start <= range.start && range.start < candidate.end)
                    .unwrap_or(segment);
                return Err(Error::PgnBatch(PgnBatchRefusal {
                    game: culprit.game_id,
                    reason: PgnBatchRefusalReason::Boundary,
                }));
            }
            None => {
                return Err(Error::PgnBatch(PgnBatchRefusal {
                    game: segment.game_id,
                    reason: PgnBatchRefusalReason::Boundary,
                }));
            }
        }
    }
    if let Some(extra) = actual.get(segments.len()) {
        let culprit = segments
            .iter()
            .find(|candidate| candidate.start <= extra.start && extra.start < candidate.end)
            .or_else(|| segments.last());
        return Err(Error::PgnBatch(PgnBatchRefusal {
            game: culprit.map_or(0, |segment| segment.game_id),
            reason: PgnBatchRefusalReason::Boundary,
        }));
    }
    Ok(())
}

/// Shared assembler and scanner used by both `apply_pgn_batch` and `create_workspace_file`'s
/// `games` content kind. Assembles segments into a temporary file, validates each text game's
/// limits and single-game structure, and rescans the assembled output to confirm boundaries.
pub(crate) fn assemble_games<R: Read + Seek>(
    mut source: Option<&mut R>,
    prefix_end: u64,
    eol: &[u8],
    segments: &[AssembleSegment<'_>],
    cancellation: &CancellationToken,
) -> Result<AssembledGames, Error> {
    let mut assembled = tempfile::NamedTempFile::new()?;
    if prefix_end > 0 {
        let source = source
            .as_deref_mut()
            .ok_or_else(|| Error::Conflict("PGN source is unavailable".into()))?;
        copy_range(source, assembled.as_file_mut(), 0, prefix_end, cancellation)?;
        if !segments.is_empty() {
            let mut follows_only_bom = false;
            if prefix_end == 3 {
                source.seek(SeekFrom::Start(0))?;
                let mut leading = [0u8; 3];
                source.read_exact(&mut leading)?;
                follows_only_bom = leading == [0xEF, 0xBB, 0xBF];
            }
            if !follows_only_bom {
                source.seek(SeekFrom::Start(prefix_end - 1))?;
                let mut last = [0u8; 1];
                source.read_exact(&mut last)?;
                if last[0] != b'\n' {
                    assembled.write_all(eol)?;
                }
            }
        }
    }
    let mut written = Vec::with_capacity(segments.len());
    for (index, segment) in segments.iter().enumerate() {
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        let is_last_output = index + 1 == segments.len();
        let start = assembled.as_file_mut().stream_position()?;
        let game_id = match segment {
            AssembleSegment::Keep {
                game_id,
                range,
                pad_blank_line_if_followed,
            } => {
                let source = source
                    .as_deref_mut()
                    .ok_or_else(|| Error::Conflict("PGN source is unavailable".into()))?;
                copy_range(
                    source,
                    assembled.as_file_mut(),
                    range.start,
                    range.end,
                    cancellation,
                )?;
                if *pad_blank_line_if_followed && !is_last_output {
                    let tail_start = range.end.saturating_sub(4).max(range.start);
                    let tail_len = usize::try_from(range.end - tail_start)
                        .map_err(|_| Error::Conflict("invalid PGN byte range".into()))?;
                    let mut tail = [0u8; 4];
                    source.seek(SeekFrom::Start(tail_start))?;
                    source.read_exact(&mut tail[..tail_len])?;
                    let tail = &tail[..tail_len];
                    if !tail.ends_with(b"\n") {
                        assembled.write_all(eol)?;
                        assembled.write_all(eol)?;
                    } else if !tail.ends_with(b"\n\n") && !tail.ends_with(b"\r\n\r\n") {
                        assembled.write_all(eol)?;
                    }
                }
                *game_id
            }
            AssembleSegment::Text { game_id, pgn } => {
                let bytes = convert_and_validate_game_text(*game_id, pgn, eol, is_last_output)?;
                assembled.write_all(&bytes)?;
                *game_id
            }
            AssembleSegment::Edited {
                game_id,
                range,
                edit,
            } => {
                let source = source
                    .as_deref_mut()
                    .ok_or_else(|| Error::Conflict("PGN source is unavailable".into()))?;
                let edited = edit(&read_range_bytes(source, *range, cancellation)?)?;
                let text = std::str::from_utf8(&edited)
                    .map_err(|_| malformed("edited PGN game is not valid UTF-8"))?;
                let bytes = convert_and_validate_game_text(*game_id, text, eol, is_last_output)?;
                assembled.write_all(&bytes)?;
                *game_id
            }
        };
        let end = assembled.as_file_mut().stream_position()?;
        written.push(WrittenSegment {
            game_id,
            start,
            end,
        });
    }
    assembled.flush()?;
    let size = assembled.as_file().metadata()?.len();
    let actual = match scan_games_cancelled(assembled.as_file_mut(), cancellation) {
        Ok(ranges) => ranges,
        Err(error) => {
            if cancellation.is_cancelled() || error.kind() == io::ErrorKind::Interrupted {
                return Err(crate::cancellable_read::map_read_error(error, cancellation));
            }
            if error.kind() == io::ErrorKind::InvalidData {
                let failure_pos = assembled.as_file_mut().stream_position().ok();
                let culprit = failure_pos
                    .and_then(|pos| {
                        written
                            .iter()
                            .find(|segment| segment.start <= pos && pos < segment.end)
                    })
                    .or_else(|| written.last());
                let reason = if error.to_string() == LINE_TOO_LONG_MESSAGE {
                    PgnBatchRefusalReason::LineTooLong
                } else {
                    PgnBatchRefusalReason::Boundary
                };
                return Err(Error::PgnBatch(PgnBatchRefusal {
                    game: culprit.map_or(0, |segment| segment.game_id),
                    reason,
                }));
            }
            return Err(Error::from(error));
        }
    };
    validate_assembled_boundaries(&actual, &written)?;
    Ok(AssembledGames {
        file: assembled,
        size,
    })
}

struct PreparedBatch {
    assembled: tempfile::NamedTempFile,
    deleted: Vec<usize>,
    appended: usize,
    expected_count: usize,
    original_digest: String,
    output_digest: String,
}

fn prepare_pgn_batch(
    source: &mut (impl Read + Seek),
    games: &[GameRange],
    file_size: u64,
    batch: &PgnBatch,
    cancellation: &CancellationToken,
) -> Result<Option<PreparedBatch>, Error> {
    let count = games.len();
    let mut replacements: HashMap<usize, &PgnBatchReplace> =
        HashMap::with_capacity(batch.replace.len());
    let mut deleted_set: std::collections::HashSet<usize> =
        std::collections::HashSet::with_capacity(batch.delete.len());
    let mut deleted = Vec::with_capacity(batch.delete.len());

    for entry in &batch.replace {
        let index = usize::try_from(entry.n).map_err(|_| {
            Error::PgnBatch(PgnBatchRefusal {
                game: entry.n,
                reason: PgnBatchRefusalReason::Stale,
            })
        })?;
        if index >= count {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game: entry.n,
                reason: PgnBatchRefusalReason::Stale,
            }));
        }
        if replacements.insert(index, entry).is_some() {
            return Err(Error::InvalidInput(
                "duplicate game index in PGN batch".into(),
            ));
        }
    }
    for entry in &batch.delete {
        let index = usize::try_from(entry.n).map_err(|_| {
            Error::PgnBatch(PgnBatchRefusal {
                game: entry.n,
                reason: PgnBatchRefusalReason::Stale,
            })
        })?;
        if index >= count {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game: entry.n,
                reason: PgnBatchRefusalReason::Stale,
            }));
        }
        if replacements.contains_key(&index) || !deleted_set.insert(index) {
            return Err(Error::InvalidInput(
                "duplicate game index in PGN batch".into(),
            ));
        }
        deleted.push(index);
    }

    // Verify stamps and single-game ranges for every replaced and deleted game before assembly.
    let expected_stamps = batch
        .replace
        .iter()
        .map(|entry| (entry.n, entry.stamp.as_str()))
        .chain(
            batch
                .delete
                .iter()
                .map(|entry| (entry.n, entry.stamp.as_str())),
        );
    for (game, expected_stamp) in expected_stamps {
        let index = game as usize;
        let bytes = read_range_bytes(source, games[index], cancellation)?;
        if game_stamp(&bytes) != expected_stamp {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game,
                reason: PgnBatchRefusalReason::Stale,
            }));
        }
        if !bytes.is_empty() && refuse_multi_game_range(&bytes).is_err() {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game,
                reason: PgnBatchRefusalReason::SeveralGames,
            }));
        }
    }

    let original_digest = streamed_digest(source, cancellation)?;
    let eol = detect_first_eol(source, cancellation)?;
    let prefix_end = games.first().map_or(file_size, |first| first.start);

    let expected_count = count
        .saturating_sub(deleted.len())
        .saturating_add(batch.append.len());
    let mut segments = Vec::with_capacity(expected_count);
    for (index, &range) in games.iter().enumerate() {
        if deleted_set.contains(&index) {
            continue;
        }
        if let Some(entry) = replacements.get(&index) {
            segments.push(AssembleSegment::Text {
                game_id: entry.n,
                pgn: entry.pgn.as_str(),
            });
        } else {
            segments.push(AssembleSegment::Keep {
                game_id: u32::try_from(index).unwrap_or(u32::MAX),
                range,
                pad_blank_line_if_followed: index + 1 == count,
            });
        }
    }
    for (offset, pgn) in batch.append.iter().enumerate() {
        let game_id = u32::try_from(count.saturating_add(offset)).unwrap_or(u32::MAX);
        segments.push(AssembleSegment::Text {
            game_id,
            pgn: pgn.as_str(),
        });
    }

    let mut assembled = assemble_games(Some(source), prefix_end, eol, &segments, cancellation)?;
    let output_digest = streamed_digest(assembled.file.as_file_mut(), cancellation)?;
    if output_digest == original_digest {
        return Ok(None);
    }
    Ok(Some(PreparedBatch {
        assembled: assembled.file,
        deleted,
        appended: batch.append.len(),
        expected_count,
        original_digest,
        output_digest,
    }))
}

fn read_all_game_stamps(
    source: &mut (impl Read + Seek),
    games: &[GameRange],
    cancellation: &CancellationToken,
) -> Result<Vec<String>, Error> {
    let mut stamps = Vec::with_capacity(games.len());
    for &range in games {
        let bytes = read_range_bytes(source, range, cancellation)?;
        stamps.push(game_stamp(&bytes));
    }
    Ok(stamps)
}

#[tauri::command]
#[specta::specta]
pub async fn apply_pgn_batch(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    revision: String,
    batch: PgnBatch,
    state: tauri::State<'_, AppState>,
) -> Result<PgnBatchResult, Error> {
    let lease = state.operations.accept("apply_pgn_batch")?;
    refuse_positional_collection_write(&state, &file)?;
    let resolved = resolve_pgn(
        &state,
        &file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    apply_pgn_batch_core(lease, resolved, revision, batch, repository, rebind).await
}

async fn read_pinned_batch_result(
    basis: &RewriteBasis,
    resolved: &crate::infra::path_authority::ResolvedPath,
    rebind: &PgnCapabilityRebind,
    key: &CacheKey,
    games: &Arc<[GameRange]>,
    cancellation: &CancellationToken,
) -> Result<PgnBatchResult, Error> {
    if matches!(basis, RewriteBasis::Current) {
        return Ok(NOT_READ_BACK);
    }
    rebind.validate_binding()?;
    let current = resolved.pgn_snapshot()?;
    if snapshot_key(&current) != *key {
        return Err(Error::StaleGame);
    }
    let mut source = current.file;
    let games_for_stamps = Arc::clone(games);
    let stamps = BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            read_all_game_stamps(&mut source, &games_for_stamps, token)
        })
        .await?;
    if snapshot_key(&resolved.pgn_snapshot()?) != *key {
        return Err(Error::StaleGame);
    }
    Ok(PgnBatchResult {
        revision: Some(revision_string_for_key(key)),
        stamps: Some(stamps),
    })
}

async fn apply_pgn_batch_core(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    revision: String,
    batch: PgnBatch,
    repository: PgnRepository,
    rebind: PgnCapabilityRebind,
) -> Result<PgnBatchResult, Error> {
    if batch.replace.is_empty() && batch.delete.is_empty() && batch.append.is_empty() {
        return rewrite_pgn_file(
            lease,
            resolved,
            RewriteBasis::Revision(revision),
            repository,
            rebind,
            "apply_pgn_batch",
            None,
        )
        .await;
    }
    let prepare: PrepareRewrite = Box::new(move |source, games, file_size, token| {
        prepare_pgn_batch(source, games, file_size, &batch, token)
    });
    rewrite_pgn_file(
        lease,
        resolved,
        RewriteBasis::Revision(revision),
        repository,
        rebind,
        "apply_pgn_batch",
        Some(prepare),
    )
    .await
}

/// What the caller of a whole-file rewrite knows about the file.
enum RewriteBasis {
    /// It read the file at this revision. The file must still be there, and the caller gets the
    /// new revision and stamps back.
    Revision(String),
    /// It holds no revision or stamps: the file is rewritten as it is now and none are read back.
    Current,
}

const NOT_READ_BACK: PgnBatchResult = PgnBatchResult {
    revision: None,
    stamps: None,
};

/// Builds a whole file's replacement from its current games once the file is locked; `None` when
/// the result would equal the file, so nothing is written.
type PrepareRewrite = Box<
    dyn FnOnce(
            &mut crate::infra::inode_ownership::OwnedFile,
            &[GameRange],
            u64,
            &CancellationToken,
        ) -> Result<Option<PreparedBatch>, Error>
        + Send,
>;

/// Replaces a PGN file in one atomic write under the practice and edit locks, after checking
/// `basis` and taking a version of it. For a caller with a revision it returns the new revision
/// and stamps, or the file's present ones when `prepare` is absent or changes nothing. A readback
/// that fails after the write returns `None` for both: the write happened and the caller
/// refreshes.
async fn rewrite_pgn_file(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    basis: RewriteBasis,
    repository: PgnRepository,
    mut rebind: PgnCapabilityRebind,
    operation_name: &'static str,
    prepare: Option<PrepareRewrite>,
) -> Result<PgnBatchResult, Error> {
    let cancellation = lease.token();
    crate::infra::operations::run_native_operation(lease, operation_name, async move {
        let expected_revision = match &basis {
            RewriteBasis::Revision(revision) => Some(revision.as_str()),
            RewriteBasis::Current => None,
        };
        let locked = begin_pgn_write(
            &resolved,
            &repository,
            Some(&mut rebind),
            expected_revision,
            &cancellation,
        )
        .await?;
        let (key, games) = (locked.key, locked.games);
        let count = games.len();
        let Some(prepare) = prepare else {
            return read_pinned_batch_result(
                &basis,
                &resolved,
                &rebind,
                &key,
                &games,
                &cancellation,
            )
            .await;
        };
        capture_pgn_version(&repository, Some(&rebind), &resolved, count, &cancellation).await;
        let prepare_snapshot = resolved.pgn_snapshot()?;
        if snapshot_key(&prepare_snapshot) != key {
            return Err(Error::StaleGame);
        }
        let mut source = prepare_snapshot.file;
        let file_size = key.revision.size;
        let games_for_prepare = Arc::clone(&games);
        let prepared = BLOCKING_GATEWAY
            .spawn_cancellable(cancellation.clone(), move |token| {
                prepare(&mut source, &games_for_prepare, file_size, token)
            })
            .await?;
        let Some(prepared) = prepared else {
            return read_pinned_batch_result(
                &basis,
                &resolved,
                &rebind,
                &key,
                &games,
                &cancellation,
            )
            .await;
        };
        let practice = repository.practice_file(Some(&rebind))?;
        let pending_id = if !prepared.deleted.is_empty() {
            if let Some((directory, file_id)) = &practice {
                let directory = directory.clone();
                let file_id = file_id.clone();
                let deleted = prepared.deleted;
                let appended = prepared.appended;
                let original = prepared.original_digest;
                let output = prepared.output_digest;
                Some(
                    BLOCKING_GATEWAY
                        .spawn(move || {
                            crate::practice::prepare_batch_delete_in(
                                &directory, &file_id, count, &deleted, appended, original, output,
                            )
                        })
                        .await?,
                )
            } else {
                None
            }
        } else {
            None
        };
        let readback_capability = rebind.clone();
        let expected_count = prepared.expected_count;
        let result = commit_pgn_mutation(
            resolved,
            key,
            PgnMutation {
                target: GameRange {
                    start: 0,
                    end: file_size,
                },
                replacement: Some(PgnReplacement::Stream(prepared.assembled)),
                expectation: None,
                stale_on_snapshot_change: true,
                operation_name,
                rebind: Some(rebind),
            },
            &repository,
            &cancellation,
        )
        .await;
        finalize_practice_mutation(
            result,
            practice,
            pending_id,
            "batch delete",
            crate::practice::finish_batch_delete_in,
        )
        .await?;

        if matches!(basis, RewriteBasis::Current) {
            return Ok(NOT_READ_BACK);
        }
        let (revision, stamps) = match readback_capability.resolve_read() {
            Ok(readback_path) => match readback_path.pgn_snapshot() {
                Ok(readback_snapshot) => {
                    match scan_current(readback_snapshot, &repository, &cancellation).await {
                        Ok((new_key, new_games)) if new_games.len() == expected_count => {
                            match readback_path.pgn_snapshot() {
                                Ok(stamp_snapshot) if snapshot_key(&stamp_snapshot) == new_key => {
                                    let mut stamp_file = stamp_snapshot.file;
                                    match BLOCKING_GATEWAY
                                        .spawn_cancellable(cancellation.clone(), move |token| {
                                            read_all_game_stamps(&mut stamp_file, &new_games, token)
                                        })
                                        .await
                                    {
                                        Ok(stamps)
                                            if readback_path.pgn_snapshot().is_ok_and(
                                                |after| snapshot_key(&after) == new_key,
                                            ) =>
                                        {
                                            (Some(revision_string_for_key(&new_key)), Some(stamps))
                                        }
                                        _ => (None, None),
                                    }
                                }
                                _ => (None, None),
                            }
                        }
                        _ => (None, None),
                    }
                }
                Err(_) => (None, None),
            },
            Err(_) => (None, None),
        };
        Ok(PgnBatchResult { revision, stamps })
    })
    .await
}

/// A chapter a training-pause write names, with the stamp the caller read it at.
#[derive(Debug, Clone, PartialEq, Eq, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct GameStampRef {
    pub n: u32,
    pub stamp: String,
}

/// The tag that pauses a chapter's training: `[Training "paused"]`.
const TRAINING_TAG: &str = "Training";
const TRAINING_PAUSED: &str = "paused";

/// The tag that names the side a chapter is trained from.
const ORIENTATION_TAG: &str = "Orientation";

/// The value, as written, of the last opening tag called `name`: the one the renderer reads.
fn last_opening_tag_value(pgn: &[u8], name: &str) -> Option<String> {
    let text = crate::db::decode_text_lines(pgn);
    let text: &str = &text;
    opening_tag_pairs(text)
        .into_iter()
        .rfind(|tag| &text[tag.name.clone()] == name)
        .map(|tag| text[tag.value].to_owned())
}

/// Whether a game's opening tags pause its training: the value of its `Training` tag, trimmed and
/// compared ignoring ASCII case, as the renderer reads it.
fn training_paused_in(pgn: &[u8]) -> bool {
    last_opening_tag_value(pgn, TRAINING_TAG)
        .is_some_and(|value| value.trim().eq_ignore_ascii_case(TRAINING_PAUSED))
}

/// Pauses or resumes the training of the named games, or of every game when `games` is absent,
/// in one write of the file at `revision`. A game already in that state is kept byte for byte;
/// when none changes nothing is written.
#[tauri::command]
#[specta::specta]
pub async fn set_training_paused(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    revision: String,
    games: Option<Vec<GameStampRef>>,
    paused: bool,
    state: tauri::State<'_, AppState>,
) -> Result<PgnBatchResult, Error> {
    let lease = state.operations.accept("set_training_paused")?;
    refuse_positional_collection_write(&state, &file)?;
    let resolved = resolve_pgn(
        &state,
        &file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    set_training_paused_core(lease, resolved, revision, games, paused, repository, rebind).await
}

async fn set_training_paused_core(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    revision: String,
    games: Option<Vec<GameStampRef>>,
    paused: bool,
    repository: PgnRepository,
    rebind: PgnCapabilityRebind,
) -> Result<PgnBatchResult, Error> {
    let prepare: PrepareRewrite = Box::new(move |source, ranges, file_size, token| {
        prepare_training_pause(source, ranges, file_size, games.as_deref(), paused, token)
    });
    rewrite_pgn_file(
        lease,
        resolved,
        RewriteBasis::Revision(revision),
        repository,
        rebind,
        "set_training_paused",
        Some(prepare),
    )
    .await
}

/// The file with the training tag of the targeted games set to `paused`; `None` when every
/// targeted game already is. A named game whose stamp differs is refused as stale.
fn prepare_training_pause(
    source: &mut (impl Read + Seek),
    games: &[GameRange],
    file_size: u64,
    targets: Option<&[GameStampRef]>,
    paused: bool,
    cancellation: &CancellationToken,
) -> Result<Option<PreparedBatch>, Error> {
    let count = games.len();
    let targeted: Vec<usize> = match targets {
        None => (0..count).collect(),
        Some(targets) => {
            let mut seen = std::collections::HashSet::with_capacity(targets.len());
            let mut targeted = Vec::with_capacity(targets.len());
            for target in targets {
                let stale = || {
                    Error::PgnBatch(PgnBatchRefusal {
                        game: target.n,
                        reason: PgnBatchRefusalReason::Stale,
                    })
                };
                let index = usize::try_from(target.n).map_err(|_| stale())?;
                if index >= count {
                    return Err(stale());
                }
                if !seen.insert(index) {
                    return Err(Error::InvalidInput(
                        "duplicate game index in training pause".into(),
                    ));
                }
                let bytes = read_range_bytes(source, games[index], cancellation)?;
                if game_stamp(&bytes) != target.stamp {
                    return Err(stale());
                }
                targeted.push(index);
            }
            targeted
        }
    };
    let value = paused.then_some(TRAINING_PAUSED.as_bytes());
    prepare_tag_rewrite(
        source,
        games,
        file_size,
        &targeted,
        |bytes| training_paused_in(bytes) == paused,
        &move |pgn: &[u8]| edit_tag_pair(pgn, TRAINING_TAG, value),
        cancellation,
    )
}

/// The file with `edit` applied to each of the `targeted` games that is not `settled` yet; every
/// other game is copied unchanged. `None` when all of them are settled.
fn prepare_tag_rewrite(
    source: &mut (impl Read + Seek),
    games: &[GameRange],
    file_size: u64,
    targeted: &[usize],
    settled: impl Fn(&[u8]) -> bool,
    edit: &GameTextEdit,
    cancellation: &CancellationToken,
) -> Result<Option<PreparedBatch>, Error> {
    let count = games.len();
    let mut edited = std::collections::HashSet::new();
    for &index in targeted {
        let bytes = read_range_bytes(source, games[index], cancellation)?;
        if bytes.is_empty() || settled(&bytes) {
            continue;
        }
        refuse_multi_game_range(&bytes).map_err(|error| several_games_refusal(error, index))?;
        edited.insert(index);
    }
    if edited.is_empty() {
        return Ok(None);
    }

    let original_digest = streamed_digest(source, cancellation)?;
    let eol = detect_first_eol(source, cancellation)?;
    let prefix_end = games.first().map_or(file_size, |first| first.start);
    let segments: Vec<_> = games
        .iter()
        .enumerate()
        .map(|(index, &range)| {
            let game_id = u32::try_from(index).unwrap_or(u32::MAX);
            if edited.contains(&index) {
                AssembleSegment::Edited {
                    game_id,
                    range,
                    edit,
                }
            } else {
                AssembleSegment::Keep {
                    game_id,
                    range,
                    pad_blank_line_if_followed: index + 1 == count,
                }
            }
        })
        .collect();
    let mut assembled = assemble_games(Some(source), prefix_end, eol, &segments, cancellation)?;
    let output_digest = streamed_digest(assembled.file.as_file_mut(), cancellation)?;
    Ok(Some(PreparedBatch {
        assembled: assembled.file,
        deleted: Vec::new(),
        appended: 0,
        expected_count: count,
        original_digest,
        output_digest,
    }))
}

/// Writes `orientation` as the colour of the named games in one write of the file as it is now. A
/// game that already has it is kept byte for byte; one that is no longer in the file or is too
/// large to read is skipped. When none is left nothing is written. A named game whose range holds
/// several games refuses the whole write.
#[tauri::command]
#[specta::specta]
pub async fn set_games_orientation(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    games: Vec<u32>,
    orientation: crate::db::BoardOrientation,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    let lease = state.operations.accept("set_games_orientation")?;
    refuse_positional_collection_write(&state, &file)?;
    let resolved = resolve_pgn(
        &state,
        &file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    let prepare: PrepareRewrite = Box::new(move |source, ranges, file_size, token| {
        prepare_orientation(source, ranges, file_size, &games, orientation, token)
    });
    rewrite_pgn_file(
        lease,
        resolved,
        RewriteBasis::Current,
        repository,
        rebind,
        "set_games_orientation",
        Some(prepare),
    )
    .await
    .map(|_| ())
}

fn prepare_orientation(
    source: &mut (impl Read + Seek),
    games: &[GameRange],
    file_size: u64,
    named: &[u32],
    orientation: crate::db::BoardOrientation,
    cancellation: &CancellationToken,
) -> Result<Option<PreparedBatch>, Error> {
    let mut targeted = Vec::with_capacity(named.len().min(games.len()));
    for index in named.iter().filter_map(|&n| usize::try_from(n).ok()) {
        let Some(range) = games.get(index) else {
            continue;
        };
        if range.byte_len()? <= MAX_PGN_BYTES as u64 {
            targeted.push(index);
        }
    }
    let value = orientation.as_pgn();
    prepare_tag_rewrite(
        source,
        games,
        file_size,
        &targeted,
        |bytes| last_opening_tag_value(bytes, ORIENTATION_TAG).as_deref() == Some(value),
        &move |pgn: &[u8]| edit_tag_pair(pgn, ORIENTATION_TAG, Some(value.as_bytes())),
        cancellation,
    )
}

#[tauri::command]
#[specta::specta]
pub async fn delete_game(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    stamp: String,
    revision: String,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    delete_workspace_game(&state, &file, n, stamp, revision).await
}

/// Deletes game `n` of a Library file while it holds `stamp` and the file `revision`, as the
/// `delete_game` command does.
pub(crate) async fn delete_workspace_game(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    stamp: String,
    revision: String,
) -> Result<(), Error> {
    let lease = state.operations.accept("delete_game")?;
    let resolved = resolve_pgn(
        state,
        file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), file);
    delete_game_core(
        lease,
        resolved,
        n,
        stamp,
        revision,
        state.pgn_repository.clone(),
        Some(rebind),
    )
    .await
}

pub async fn delete_game_core(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    n: i32,
    expected_stamp: String,
    expected_revision: String,
    repository: PgnRepository,
    mut rebind: Option<PgnCapabilityRebind>,
) -> Result<(), Error> {
    let cancellation = lease.token();
    crate::infra::operations::run_native_operation(lease, "delete_game", async move {
        let n = checked_index(n)?;
        let locked = begin_pgn_write(
            &resolved,
            &repository,
            rebind.as_mut(),
            Some(&expected_revision),
            &cancellation,
        )
        .await?;
        let (key, games) = (locked.key, locked.games);
        let range = games.get(n).cloned().ok_or(Error::StaleGame)?;
        capture_pgn_version(
            &repository,
            rebind.as_ref(),
            &resolved,
            games.len(),
            &cancellation,
        )
        .await;
        let practice = repository.practice_file(rebind.as_ref())?;
        let pending_id = if let Some((directory, file_id)) = &practice {
            let directory = directory.clone();
            let file_id = file_id.clone();
            let count = games.len();
            Some(
                BLOCKING_GATEWAY
                    .spawn(move || {
                        crate::practice::prepare_delete_in(&directory, &file_id, n, count)
                    })
                    .await?,
            )
        } else {
            None
        };
        let result = commit_pgn_mutation(
            resolved,
            key,
            PgnMutation {
                target: range,
                replacement: None,
                expectation: Some(WriteExpectation::Game {
                    stamp: expected_stamp,
                }),
                stale_on_snapshot_change: true,
                operation_name: "delete_game",
                rebind,
            },
            &repository,
            &cancellation,
        )
        .await
        .map_err(|error| several_games_refusal(error, n));
        finalize_practice_mutation(
            result,
            practice,
            pending_id,
            "delete",
            crate::practice::finish_delete_in,
        )
        .await
    })
    .await
}

/// Turns the refusal of a range that holds several games into the typed one a batch gives, which
/// names the game; any other error stays as it is (f-20261212-07).
fn several_games_refusal(error: Error, n: usize) -> Error {
    match (&error, u32::try_from(n)) {
        (Error::InvalidInput(message), Ok(game)) if message == MORE_THAN_ONE_GAME => {
            Error::PgnBatch(PgnBatchRefusal {
                game,
                reason: PgnBatchRefusalReason::SeveralGames,
            })
        }
        _ => error,
    }
}

async fn finalize_practice_mutation(
    result: Result<(), Error>,
    practice: Option<(Arc<crate::infra::path_authority::AuthorizedDir>, String)>,
    pending_id: Option<String>,
    operation: &'static str,
    finalizer: impl FnOnce(&crate::infra::path_authority::AuthorizedDir, &str, &str, bool) -> Result<(), Error>
        + Send
        + 'static,
) -> Result<(), Error> {
    if let (Some((directory, file_id)), Some(pending_id)) = (practice, pending_id) {
        let landed = match &result {
            Ok(()) => Some(true),
            Err(Error::CommittedDurabilityUncertain(crate::error::DurabilityStage::PgnEdit)) => {
                None
            }
            Err(Error::CommittedDurabilityUncertain(_)) => Some(true),
            Err(_) => Some(false),
        };
        if let Some(landed) = landed {
            if let Err(error) = BLOCKING_GATEWAY
                .spawn(move || finalizer(&directory, &file_id, &pending_id, landed))
                .await
            {
                if landed {
                    log::warn!(
                        "practice {operation} finalization failed: {}",
                        error.diagnostic()
                    );
                    return Err(Error::CommittedDurabilityUncertain(
                        crate::error::DurabilityStage::PracticeState,
                    ));
                }
                return Err(error);
            }
        }
    }
    result
}

#[tauri::command]
#[specta::specta]
pub async fn write_game(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    pgn: String,
    expected: WriteExpectation,
    state: tauri::State<'_, AppState>,
) -> Result<WriteStamp, Error> {
    write_game_with_state(&state, file, n, pgn, expected).await
}

/// `write_game` for a native caller (the Coach's game comments) that holds the app state.
pub(crate) async fn write_game_with_state(
    state: &AppState,
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    pgn: String,
    expected: WriteExpectation,
) -> Result<WriteStamp, Error> {
    let lease = state.operations.accept("write_game")?;
    if matches!(
        &expected,
        WriteExpectation::Game { .. } | WriteExpectation::GameAtRevision { .. }
    ) {
        refuse_positional_collection_write(state, &file)?;
    }
    let resolved = resolve_pgn(
        state,
        &file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    write_game_core(lease, resolved, n, pgn, expected, repository, Some(rebind)).await
}

fn refuse_positional_collection_write(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
) -> Result<(), Error> {
    if state
        .pgn_path_authority
        .collections()?
        .map(|service| service.contains_source(file))
        .transpose()?
        .unwrap_or(false)
    {
        return Err(Error::StaleGame);
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_game_section(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    section: Option<String>,
    stamp: String,
    revision: String,
    state: tauri::State<'_, AppState>,
) -> Result<WriteStamp, Error> {
    let lease = state.operations.accept("set_game_section")?;
    edit_game_tags(
        &state,
        lease,
        file,
        n,
        TagEdit::Section(section),
        stamp,
        revision,
    )
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn set_game_orientation(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    orientation: crate::db::BoardOrientation,
    stamp: String,
    revision: String,
    state: tauri::State<'_, AppState>,
) -> Result<WriteStamp, Error> {
    let lease = state.operations.accept("set_game_orientation")?;
    edit_game_tags(
        &state,
        lease,
        file,
        n,
        TagEdit::Orientation(orientation),
        stamp,
        revision,
    )
    .await
}

/// The names a game is listed under: a repertoire chapter's name (White, or Event for a chapter
/// named only there) and idea (Black), or a game's players and event. An absent name keeps its tag.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize, Type)]
pub struct GameNamesEdit {
    pub white: Option<String>,
    pub black: Option<String>,
    pub event: Option<String>,
}

/// Renames one game from a game list, without opening it.
#[tauri::command]
#[specta::specta]
pub async fn set_game_names(
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    names: GameNamesEdit,
    stamp: String,
    revision: String,
    state: tauri::State<'_, AppState>,
) -> Result<WriteStamp, Error> {
    let lease = state.operations.accept("set_game_names")?;
    edit_game_tags(
        &state,
        lease,
        file,
        n,
        TagEdit::Names(names),
        stamp,
        revision,
    )
    .await
}

/// Writes a tag edit to the game the list read at `stamp` and `revision`; any other game or
/// revision is refused as stale.
async fn edit_game_tags(
    state: &AppState,
    lease: OperationLease,
    file: crate::infra::path_authority::FileWorkspaceHandle,
    n: i32,
    edit: TagEdit,
    stamp: String,
    revision: String,
) -> Result<WriteStamp, Error> {
    refuse_positional_collection_write(state, &file)?;
    let resolved = resolve_pgn(
        state,
        &file,
        crate::infra::path_authority::PathOperation::WritePgn,
    )?;
    let repository = state.pgn_repository.clone();
    let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &file);
    mutate_game_core(
        lease,
        resolved,
        n,
        GameEdit::Tag(edit),
        WriteExpectation::GameAtRevision { stamp, revision },
        repository,
        Some(rebind),
    )
    .await
}

enum GameEdit {
    Replace(String),
    Tag(TagEdit),
}

enum TagEdit {
    Section(Option<String>),
    Orientation(crate::db::BoardOrientation),
    Names(GameNamesEdit),
}

impl TagEdit {
    fn operation_name(&self) -> &'static str {
        match self {
            Self::Section(_) => "set_game_section",
            Self::Orientation(_) => "set_game_orientation",
            Self::Names(_) => "set_game_names",
        }
    }

    /// The game's text with this edit applied to its opening tags; moves and comments are kept.
    fn apply(&self, pgn: &[u8]) -> Result<Vec<u8>, Error> {
        match self {
            Self::Section(section) => {
                let value = section.as_deref().map(escaped_section).transpose()?;
                edit_tag_pair(pgn, "Section", value.as_deref().map(str::as_bytes))
            }
            Self::Orientation(orientation) => {
                edit_tag_pair(pgn, ORIENTATION_TAG, Some(orientation.as_pgn().as_bytes()))
            }
            Self::Names(names) => {
                let mut edited = pgn.to_vec();
                for (tag, name) in [
                    ("White", &names.white),
                    ("Black", &names.black),
                    ("Event", &names.event),
                ] {
                    let Some(name) = name else {
                        continue;
                    };
                    let name = escaped_game_name(name)?;
                    if let Some(id_tag) = fide_id_tag_name(tag) {
                        let stored = last_opening_tag_value(&edited, tag);
                        if names_another_player(stored.as_deref(), &name) {
                            edited = edit_tag_pair(&edited, id_tag, None)?;
                        }
                    }
                    edited = set_tag_value(&edited, tag, &name)?;
                }
                Ok(edited)
            }
        }
    }
}

pub async fn write_game_core(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    n: i32,
    pgn: String,
    expected: WriteExpectation,
    repository: PgnRepository,
    rebind: Option<PgnCapabilityRebind>,
) -> Result<WriteStamp, Error> {
    mutate_game_core(
        lease,
        resolved,
        n,
        GameEdit::Replace(pgn),
        expected,
        repository,
        rebind,
    )
    .await
}

async fn mutate_game_core(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    n: i32,
    edit: GameEdit,
    expected: WriteExpectation,
    repository: PgnRepository,
    mut rebind: Option<PgnCapabilityRebind>,
) -> Result<WriteStamp, Error> {
    let cancellation = lease.token();
    let operation_name = match &edit {
        GameEdit::Replace(_) => "write_game",
        GameEdit::Tag(tag) => tag.operation_name(),
    };
    crate::infra::operations::run_native_operation(lease, operation_name, async move {
        let game_number = n;
        let n = checked_index(n)?;
        if matches!(&edit, GameEdit::Replace(pgn) if pgn.len() > MAX_PGN_BYTES) {
            return Err(Error::ResourceLimit(
                "replacement PGN exceeds 10 MiB".into(),
            ));
        }
        let expected_revision = match &expected {
            WriteExpectation::GameAtRevision { revision, .. }
            | WriteExpectation::LinkedGame { revision, .. } => Some(revision.as_str()),
            WriteExpectation::Game { .. } | WriteExpectation::Append => None,
        };
        let locked = begin_pgn_write(
            &resolved,
            &repository,
            rebind.as_mut(),
            expected_revision,
            &cancellation,
        )
        .await?;
        let (key, games) = (locked.key, locked.games);
        let target = if let Some(range) = games.get(n).cloned() {
            range
        } else if matches!(&edit, GameEdit::Tag(_)) {
            return Err(Error::StaleGame);
        } else if n == games.len() {
            GameRange {
                start: key.revision.size,
                end: key.revision.size,
            }
        } else {
            return Err(Error::InvalidInput("game index is out of bounds".into()));
        };
        capture_pgn_version(
            &repository,
            rebind.as_ref(),
            &resolved,
            games.len(),
            &cancellation,
        )
        .await;
        let pgn = match edit {
            GameEdit::Replace(pgn) => pgn,
            GameEdit::Tag(tag) => {
                let mut source = resolved.pgn_snapshot()?.file;
                BLOCKING_GATEWAY
                    .spawn_cancellable(cancellation.clone(), move |token| {
                        let bytes = read_range_bytes(&mut source, target, token)?;
                        let edited = tag.apply(&bytes)?;
                        if edited.len() > MAX_PGN_BYTES {
                            return Err(Error::ResourceLimit(
                                "replacement PGN exceeds 10 MiB".into(),
                            ));
                        }
                        String::from_utf8(edited)
                            .map_err(|_| malformed("PGN is not valid UTF-8").into())
                    })
                    .await?
            }
        };
        let replacement = pgn.as_bytes().to_vec();
        let readback_capability = rebind.clone();
        commit_pgn_mutation(
            resolved,
            key,
            PgnMutation {
                target,
                replacement: Some(PgnReplacement::Bytes(replacement)),
                expectation: Some(expected),
                stale_on_snapshot_change: false,
                operation_name,
                rebind,
            },
            &repository,
            &cancellation,
        )
        .await?;

        #[cfg(test)]
        if let Some(hook) = repository.post_commit_hook()? {
            hook.notify_and_wait();
        }

        let (stamp, revision, linked) = if let Some(rebind) = readback_capability {
            if let Ok(readback_path) = rebind.resolve_read() {
                match read_game_core(readback_path, game_number, &cancellation, &repository).await {
                    Ok(readback) if readback.pgn.trim() == pgn.trim() => {
                        let authority = rebind.authority.clone();
                        let file = crate::infra::path_authority::FileWorkspaceHandle::new(
                            rebind.path_ref.clone(),
                        );
                        let stamped = readback.clone();
                        match BLOCKING_GATEWAY
                            .spawn_cancellable(cancellation.clone(), move |token| {
                                crate::db::linked_collections::qualify_source(
                                    &authority,
                                    &file,
                                    game_number,
                                    &stamped.stamp,
                                    &stamped.revision,
                                    token,
                                )
                            })
                            .await
                        {
                            Ok(linked) => (Some(readback.stamp), Some(readback.revision), linked),
                            Err(_) => (None, None, None),
                        }
                    }
                    _ => (None, None, None),
                }
            } else {
                (None, None, None)
            }
        } else {
            (None, None, None)
        };
        Ok(WriteStamp {
            stamp,
            revision,
            linked,
        })
    })
    .await
}

#[cfg(test)]
mod tests;
