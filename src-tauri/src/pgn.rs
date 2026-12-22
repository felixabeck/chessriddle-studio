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
        keyed_locks::{KeyedLockLease, KeyedLocks},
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
        .with_mut(|authority| authority.resolve(file.path_ref(), operation, &[]))?
}

fn resolve_readable_pgn(
    state: &AppState,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
) -> Result<crate::infra::path_authority::ResolvedPath, Error> {
    state.pgn_path_authority.with_mut(|authority| {
        authority.ensure_pgn_not_trashed(file)?;
        authority.resolve(
            file.path_ref(),
            crate::infra::path_authority::PathOperation::ReadPgn,
            &[],
        )
    })?
}

#[derive(Clone)]
pub(crate) struct PgnCapabilityRebind {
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
        self.authority.with_mut(|authority| {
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
        self.authority.with_mut(|authority| {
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
const MAX_CACHE_ENTRIES: usize = 128;
const MAX_CACHE_BYTES: usize = 4 * 1024 * 1024;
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
pub(crate) struct GameRange {
    pub(crate) start: u64,
    pub(crate) end: u64,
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
type RevisionAttemptAction = Arc<dyn Fn() + Send + Sync>;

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
    pub(crate) fn initialize_practice(
        &self,
        directory: crate::infra::path_authority::AuthorizedDir,
    ) -> Result<(), Error> {
        self.inner()?.practice_directory = Some(Arc::new(directory));
        Ok(())
    }

    pub(crate) fn initialize_version_history(
        &self,
        store: Arc<crate::version_history::store::VersionStore>,
    ) -> Result<(), Error> {
        self.inner()?.version_store = Some(store);
        Ok(())
    }

    pub(crate) fn version_store(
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
    fn set_scan_attempt_action(&self, action: Option<RevisionAttemptAction>) -> Result<(), Error> {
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
    pub(crate) fn has_cached_identity(
        &self,
        identity: crate::infra::path_authority::PgnSnapshotIdentity,
    ) -> Result<bool, Error> {
        let inner = self.inner()?;
        Ok(inner.cache.keys().any(|key| key.identity == identity))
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

    fn retain_if_within_budget(&self, key: CacheKey, games: Arc<[GameRange]>) -> Result<(), Error> {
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
            if let Some(oldest) = inner
                .cache
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(key, _)| key.clone())
            {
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
pub(crate) fn tag_pairs(line: &str) -> Option<Vec<(String, String)>> {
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
/// by line ([`crate::db::decode_pgn_lines`]) and returned as UTF-8, so a non-UTF-8 game Studio
/// edits is written as UTF-8 (d-20261203-14).
pub(crate) fn edit_tag_pair(
    pgn: &[u8],
    name: &str,
    value: Option<&[u8]>,
) -> Result<Vec<u8>, Error> {
    let pgn = crate::db::decode_pgn_lines(pgn);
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
    let decoded = crate::db::decode_pgn_lines(pgn);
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
pub(crate) fn scan_game_ranges(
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
pub(crate) struct LenientPgnGames {
    pub(crate) games: Vec<String>,
    pub(crate) cut: bool,
}

/// Splits `bytes` into games with the same boundary state as [`scan_game_ranges`], but never
/// refuses a line: a leading UTF-8 byte-order mark is stripped from the raw bytes first, then each
/// line is decoded on its own by [`crate::db::decode_pgn_text`] (a valid UTF-8 line stays as it is,
/// any other is read as Windows-1252), so the UTF-8 lines of a file mixing encodings stay intact.
/// An unclosed brace comment at the end is kept as text. A line keeps its end as `\n` (a `\r\n`
/// becomes `\n`). Splitting stops once the kept games hold more than `max_bytes` of decoded text,
/// so a large file is never decoded whole. Only cancellation fails, as `Error::Cancellation`.
pub(crate) fn split_games_lenient(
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
    let mut bom = [0; 3];
    let mut initial = 0;
    while initial < bom.len() {
        match reader.read(&mut bom[initial..]) {
            Ok(0) => break,
            Ok(bytes) => initial += bytes,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        }
    }
    let start = if initial == bom.len() && bom == [0xEF, 0xBB, 0xBF] {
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
    mut snapshot: crate::infra::path_authority::PgnSnapshot,
    repository: &PgnRepository,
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
            repository.retain_if_within_budget(key.clone(), games.clone())?;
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
            Err(error) => crate::db::decode_pgn_lines(error.as_bytes()).into_owned(),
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

pub(crate) fn game_stamp(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn revision_string_for_key(key: &CacheKey) -> String {
    let (device, inode) = key.identity.pair();
    format!(
        "{device}:{inode}:{}:{}:{}",
        key.revision.size, key.revision.mtime_nanos, key.revision.ctime_nanos
    )
}

pub(crate) fn revision_string(snapshot: &crate::infra::path_authority::PgnSnapshot) -> String {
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

fn count_after_scan(
    games: Arc<[GameRange]>,
    cancellation: &CancellationToken,
) -> Result<i32, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    i32::try_from(games.len()).map_err(|_| Error::ResourceLimit(COUNT_LIMIT_MESSAGE.into()))
}

pub async fn count_pgn_games_core(
    resolved: crate::infra::path_authority::ResolvedPath,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<i32, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    observe_count_hook(repository)?;
    let (_, games) = scan_current(resolved.pgn_snapshot()?, repository, cancellation).await?;
    count_after_scan(games, cancellation)
}

pub(crate) fn count_pgn_games_core_blocking(
    snapshot: crate::infra::path_authority::PgnSnapshot,
    cancellation: &CancellationToken,
    repository: &PgnRepository,
) -> Result<i32, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    observe_count_hook(repository)?;
    let (_, games) = scan_current_blocking(snapshot, repository, cancellation)?;
    count_after_scan(games, cancellation)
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
    let authority = state.pgn_path_authority.clone();
    let file = file.clone();
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |_token| {
            authority.with_mut(|authority| authority.ensure_pgn_not_trashed(&file))?
        })
        .await?;
    Ok((
        revision_string_for_key(&key),
        values.into_iter().map(|value| value.pgn).collect(),
    ))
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
    BLOCKING_GATEWAY
        .spawn_cancellable(cancellation.clone(), move |token| {
            let size = source.metadata()?.len();
            store.capture(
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
            )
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
    rebind.capture_binding()?;
    let practice_lock = repository.practice_mutation_lock(Some(&rebind))?;
    let _practice_guard = match &practice_lock {
        Some(lock) => Some(tokio::select! {
            guard = lock.lock() => guard,
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
        }),
        None => None,
    };
    let snapshot = resolved.pgn_snapshot()?;
    let lock = rebind.edit_lock(&repository, snapshot.identity.clone())?;
    #[cfg(test)]
    repository.notify_edit_lock_wait()?;
    let _guard = tokio::select! {
        guard = lock.lock() => guard,
        _ = cancellation.cancelled() => return Err(Error::Cancellation),
    };
    rebind.validate_binding()?;
    resolve_practice_before_mutation(&repository, Some(&rebind), &cancellation).await?;
    let (scanned_key, scanned_games) =
        scan_current(resolved.pgn_snapshot()?, &repository, &cancellation).await?;
    if revision_string_for_key(&scanned_key) != expected_revision {
        return Err(Error::StaleGame);
    }
    let current_count = scanned_games.len();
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
        overwrite,
    )
    .await
}

const DOWNLOAD_VERSION_FAILED: &str = "the current file could not be saved as a version";

/// Whether `error` is a required overwrite version that could not be taken.
pub(crate) fn is_download_version_failure(error: &Error) -> bool {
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
    overwrite: impl FnOnce(CancellationToken) -> F,
) -> Result<T, Error>
where
    F: std::future::Future<Output = Result<T, Error>>,
{
    rebind.capture_binding()?;
    let practice_lock = repository.practice_mutation_lock(Some(&rebind))?;
    let _practice_guard = match &practice_lock {
        Some(lock) => Some(tokio::select! {
            guard = lock.lock() => guard,
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
        }),
        None => None,
    };
    let identity = resolved.pgn_snapshot()?.identity;
    // The overwrite opens the file itself; an open handle here would block its replacement on
    // Windows volumes without POSIX rename semantics.
    drop(resolved);
    let lock = rebind.edit_lock(&repository, identity.clone())?;
    let _guard = tokio::select! {
        guard = lock.lock() => guard,
        _ = cancellation.cancelled() => return Err(Error::Cancellation),
    };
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
/// still has `expected_revision`. The current content is saved as a version first and a failed
/// capture refuses the write.
pub(crate) async fn replace_pgn_with_download(
    authority: crate::infra::path_authority::SharedPathAuthority,
    repository: PgnRepository,
    file: &crate::infra::path_authority::FileWorkspaceHandle,
    expected_revision: String,
    bytes: Vec<u8>,
    cancellation: CancellationToken,
) -> Result<(), Error> {
    let resolved = authority.with_mut(|authority| {
        authority.resolve(
            file.path_ref(),
            crate::infra::path_authority::PathOperation::WritePgn,
            &[],
        )
    })??;
    let rebind = PgnCapabilityRebind::new(authority.clone(), file);
    let path_ref = file.path_ref().clone();
    #[cfg(test)]
    let atomic_injector = repository.atomic_file_injector()?;
    with_pgn_overwrite_versioned(
        resolved,
        repository,
        rebind,
        cancellation,
        OverwriteVersion::Required,
        move |token| async move {
            BLOCKING_GATEWAY
                .spawn_cancellable(token, move |token| {
                    #[cfg(test)]
                    let _injector_guard =
                        atomic_injector.map(crate::infra::fs::install_test_atomic_file_injector);
                    let mut target = authority.with_mut(|authority| {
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
    let source = authority.with_mut(|authority| {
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
        let (resolved, snapshot) = authority.with_mut(|authority| {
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
        let text = crate::db::decode_pgn_lines(&bytes);
        headings.push(
            opening_tag_pairs(&text)
                .into_iter()
                .rev()
                .find(|tag| &text[tag.name.clone()] == "Section")
                .map(|tag| text.as_bytes()[tag.value].to_vec()),
        );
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
        if index > 0 && !starts_with_tag_header(&crate::db::decode_pgn_lines(&bytes)) {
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
        rebind.capture_binding()?;
        let practice_lock = repository.practice_mutation_lock(Some(&rebind))?;
        let _practice_guard = match &practice_lock {
            Some(lock) => Some(tokio::select! { guard = lock.lock() => guard, _ = cancellation.cancelled() => return Err(Error::Cancellation) }),
            None => None,
        };
        let snapshot = resolved.pgn_snapshot()?;
        let lock = rebind.edit_lock(&repository, snapshot.identity.clone())?;
        let _guard = tokio::select! { guard = lock.lock() => guard, _ = cancellation.cancelled() => return Err(Error::Cancellation) };
        rebind.validate_binding()?;
        resolve_practice_before_mutation(&repository, Some(&rebind), &cancellation).await?;
        let (key, games) = scan_current(snapshot, &repository, &cancellation).await?;
        if revision_string_for_key(&key) != revision { return Err(Error::StaleGame); }
        let count = games.len();
        capture_pgn_version(&repository, Some(&rebind), &resolved, count, &cancellation).await;
        let mut source = resolved.pgn_snapshot()?.file;
        let prepared = BLOCKING_GATEWAY.spawn_cancellable(cancellation.clone(), move |token| prepare_move(&mut source, &games, &movement, token)).await?;
        if !prepared.result.changed {
            rebind.validate_binding()?;
            if snapshot_key(&resolved.pgn_snapshot()?) != key { return Err(Error::StaleGame); }
            return Ok(prepared.result);
        }
        let practice = repository.practice_file(Some(&rebind))?;
        let pending_id = if let Some((directory, file_id)) = &practice {
            let directory = directory.clone();
            let file_id = file_id.clone();
            let order = prepared.result.order.iter().map(|old| *old as usize).collect();
            let start = prepared.result.start as usize;
            let original = prepared.original_digest.clone();
            let output = prepared.output_digest.clone();
            #[cfg(test)]
            let injector = repository.inner()?.reorder_journal_injector.clone();
            Some(BLOCKING_GATEWAY.spawn(move || {
                #[cfg(test)]
                let _injector_guard = injector.map(crate::infra::fs::install_test_atomic_file_injector);
                crate::practice::prepare_reorder_in(&directory, &file_id, count, start, order, original, output)
            }).await?)
        } else { None };
        let result = commit_pgn_mutation(resolved, key, PgnMutation { target: prepared.target,
            replacement: Some(PgnReplacement::Stream(prepared.replacement)), expectation: None,
            stale_on_snapshot_change: true, operation_name: "move_games", rebind: Some(rebind) }, &repository, &cancellation).await;
        finalize_practice_mutation(result, practice, pending_id, "reorder", crate::practice::finish_reorder_in).await?;
        Ok(prepared.result)
    }).await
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
    resolved: &crate::infra::path_authority::ResolvedPath,
    rebind: &PgnCapabilityRebind,
    key: &CacheKey,
    games: &Arc<[GameRange]>,
    cancellation: &CancellationToken,
) -> Result<PgnBatchResult, Error> {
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
            revision,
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
        revision,
        repository,
        rebind,
        "apply_pgn_batch",
        Some(prepare),
    )
    .await
}

/// Builds a whole file's replacement from its current games at the pinned revision; `None` when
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
/// that it is still at `revision` and taking a version of it; returns the new revision and
/// stamps, or the pinned ones when `prepare` is absent or changes nothing. A readback that fails
/// after the write returns `None` for both: the write happened and the caller refreshes.
async fn rewrite_pgn_file(
    lease: OperationLease,
    resolved: crate::infra::path_authority::ResolvedPath,
    revision: String,
    repository: PgnRepository,
    mut rebind: PgnCapabilityRebind,
    operation_name: &'static str,
    prepare: Option<PrepareRewrite>,
) -> Result<PgnBatchResult, Error> {
    let cancellation = lease.token();
    crate::infra::operations::run_native_operation(lease, operation_name, async move {
        rebind.capture_binding()?;
        let practice_lock = repository.practice_mutation_lock(Some(&rebind))?;
        let _practice_guard = match &practice_lock {
            Some(lock) => Some(tokio::select! {
                guard = lock.lock() => guard,
                _ = cancellation.cancelled() => return Err(Error::Cancellation),
            }),
            None => None,
        };
        let snapshot = resolved.pgn_snapshot()?;
        let lock = rebind.edit_lock(&repository, snapshot.identity.clone())?;
        let _guard = tokio::select! {
            guard = lock.lock() => guard,
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
        };
        rebind.validate_binding()?;
        resolve_practice_before_mutation(&repository, Some(&rebind), &cancellation).await?;
        let (key, games) = scan_current(snapshot, &repository, &cancellation).await?;
        if revision_string_for_key(&key) != revision {
            return Err(Error::StaleGame);
        }
        let count = games.len();
        let Some(prepare) = prepare else {
            return read_pinned_batch_result(&resolved, &rebind, &key, &games, &cancellation).await;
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
            return read_pinned_batch_result(&resolved, &rebind, &key, &games, &cancellation).await;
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

/// Whether a game's opening tags pause its training: the last `Training` tag decides, its value
/// trimmed and compared ignoring ASCII case, as the renderer reads it.
fn training_paused_in(pgn: &[u8]) -> bool {
    let text = crate::db::decode_pgn_lines(pgn);
    let text: &str = &text;
    opening_tag_pairs(text)
        .into_iter()
        .rev()
        .find(|tag| &text[tag.name.clone()] == TRAINING_TAG)
        .is_some_and(|tag| {
            text[tag.value.clone()]
                .trim()
                .eq_ignore_ascii_case(TRAINING_PAUSED)
        })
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
        revision,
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
    let mut edited = std::collections::HashSet::new();
    for index in targeted {
        let bytes = read_range_bytes(source, games[index], cancellation)?;
        if bytes.is_empty() || training_paused_in(&bytes) == paused {
            continue;
        }
        if refuse_multi_game_range(&bytes).is_err() {
            return Err(Error::PgnBatch(PgnBatchRefusal {
                game: u32::try_from(index).unwrap_or(u32::MAX),
                reason: PgnBatchRefusalReason::SeveralGames,
            }));
        }
        edited.insert(index);
    }
    if edited.is_empty() {
        return Ok(None);
    }

    let original_digest = streamed_digest(source, cancellation)?;
    let eol = detect_first_eol(source, cancellation)?;
    let prefix_end = games.first().map_or(file_size, |first| first.start);
    let value = paused.then_some(TRAINING_PAUSED.as_bytes());
    let edit = move |pgn: &[u8]| edit_tag_pair(pgn, TRAINING_TAG, value);
    let segments: Vec<_> = games
        .iter()
        .enumerate()
        .map(|(index, &range)| {
            let game_id = u32::try_from(index).unwrap_or(u32::MAX);
            if edited.contains(&index) {
                AssembleSegment::Edited {
                    game_id,
                    range,
                    edit: &edit,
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
        if let Some(rebind) = &mut rebind {
            rebind.capture_binding()?;
        }
        let practice_lock = repository.practice_mutation_lock(rebind.as_ref())?;
        let _practice_guard = match &practice_lock {
            Some(lock) => Some(tokio::select! {
                guard = lock.lock() => guard,
                _ = cancellation.cancelled() => return Err(Error::Cancellation),
            }),
            None => None,
        };
        let n = checked_index(n)?;
        let scan_snapshot = resolved.pgn_snapshot()?;
        let identity = scan_snapshot.identity.clone();
        let lock = if let Some(rebind) = &rebind {
            rebind.edit_lock(&repository, identity.clone())?
        } else {
            repository.edit_lock(identity.clone())?
        };
        #[cfg(test)]
        repository.notify_edit_lock_wait()?;
        let _guard = tokio::select! {
            guard = lock.lock() => guard,
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
        };
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        resolve_practice_before_mutation(&repository, rebind.as_ref(), &cancellation).await?;
        let (key, games) = scan_current(scan_snapshot, &repository, &cancellation).await?;
        if revision_string_for_key(&key) != expected_revision {
            return Err(Error::StaleGame);
        }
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

/// A delete of one game refuses a range that holds several games with the same typed refusal a
/// batch delete gives, so every game-list delete names the game the same way (f-20261212-07).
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
                edit_tag_pair(pgn, "Orientation", Some(orientation.as_pgn().as_bytes()))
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
                        let text = crate::db::decode_pgn_lines(&edited);
                        let stored = opening_tag_pairs(&text)
                            .into_iter()
                            .rfind(|pair| &text[pair.name.clone()] == tag)
                            .map(|pair| text[pair.value].to_owned());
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
        if let Some(rebind) = &mut rebind {
            rebind.capture_binding()?;
        }
        let practice_lock = repository.practice_mutation_lock(rebind.as_ref())?;
        let _practice_guard = match &practice_lock {
            Some(lock) => Some(tokio::select! {
                guard = lock.lock() => guard,
                _ = cancellation.cancelled() => return Err(Error::Cancellation),
            }),
            None => None,
        };
        let game_number = n;
        let n = checked_index(n)?;
        if matches!(&edit, GameEdit::Replace(pgn) if pgn.len() > MAX_PGN_BYTES) {
            return Err(Error::ResourceLimit(
                "replacement PGN exceeds 10 MiB".into(),
            ));
        }
        let scan_snapshot = resolved.pgn_snapshot()?;
        let identity = scan_snapshot.identity.clone();
        let lock = if let Some(rebind) = &rebind {
            rebind.edit_lock(&repository, identity.clone())?
        } else {
            repository.edit_lock(identity.clone())?
        };
        #[cfg(test)]
        repository.notify_edit_lock_wait()?;
        let _guard = tokio::select! {
            guard = lock.lock() => guard,
            _ = cancellation.cancelled() => return Err(Error::Cancellation),
        };
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        resolve_practice_before_mutation(&repository, rebind.as_ref(), &cancellation).await?;
        let (key, games) = scan_current(scan_snapshot, &repository, &cancellation).await?;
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
                if let WriteExpectation::GameAtRevision { revision, .. } = &expected {
                    if *revision != revision_string_for_key(&key) {
                        return Err(Error::StaleGame);
                    }
                }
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
mod tests {
    const SECTION_GAMES: [&str; 4] = [
        "[Event \"A\"]\n[Section \"First\"]\n\n1. e4 *\n\n",
        "[Event \"B\"]\n\n1. d4 *\n\n",
        "[Event \"C\"]\n[Section \"Second\"]\n\n1. c4 *\n\n",
        "[Event \"D\"]\n\n1. Nf3 *\n\n",
    ];

    const UNCLOSED_COMMENT_GAMES: [&str; 2] = [
        "[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 { open\n",
        "[Event \"A\"]\n\n1. e4 } *\n\n[Event \"B\"]\n\n1. d4 { open\n",
    ];

    fn ranges_with_closed_final_comment(input: &str) -> Vec<GameRange> {
        let mut closed = input.as_bytes().to_vec();
        assert_eq!(closed.pop(), Some(b'\n'));
        closed.push(b'}');
        let games = scan_games(std::io::Cursor::new(closed)).unwrap();
        assert_eq!(games.len(), 2);
        assert_eq!(games[1].end, input.len() as u64);
        games
    }

    fn movement(kind: GameMoveKind, source: i32, before: i32, below_heading: bool) -> PgnLineMove {
        PgnLineMove {
            kind,
            source,
            before,
            below_heading,
        }
    }

    fn moved_bytes(input: &[u8], movement: PgnLineMove) -> (GameMoveResult, Vec<u8>) {
        let mut source = std::io::Cursor::new(input);
        let ranges = scan_games(&mut source).unwrap();
        let mut prepared =
            prepare_move(&mut source, &ranges, &movement, &CancellationToken::new()).unwrap();
        let mut output = Vec::new();
        if prepared.result.changed {
            output.extend_from_slice(&input[..prepared.target.start as usize]);
            prepared
                .replacement
                .as_file_mut()
                .seek(SeekFrom::Start(0))
                .unwrap();
            prepared.replacement.read_to_end(&mut output).unwrap();
            output.extend_from_slice(&input[prepared.target.end as usize..]);
        } else {
            output.extend_from_slice(input);
        }
        (prepared.result, output)
    }

    #[test]
    fn move_token_rules_keep_headings_at_gaps_and_sections_intact() {
        use GameMoveKind::{Line, Section};
        let headings = vec![
            Some(b"A".to_vec()),
            None,
            Some(b"B".to_vec()),
            None,
            None,
            Some(vec![]),
        ];
        for (movement, expected_order, expected_owners) in [
            (
                movement(Line, 0, 2, false),
                vec![1, 0, 2, 3, 4, 5],
                vec![Some(0), None, Some(2), None, None, Some(5)],
            ),
            (
                movement(Line, 0, 2, true),
                vec![1, 0, 2, 3, 4, 5],
                vec![Some(0), Some(2), None, None, None, Some(5)],
            ),
            (
                movement(Line, 1, 0, false),
                vec![1, 0, 2, 3, 4, 5],
                vec![None, Some(0), Some(2), None, None, Some(5)],
            ),
            (
                movement(Line, 1, 0, true),
                vec![1, 0, 2, 3, 4, 5],
                vec![Some(0), None, Some(2), None, None, Some(5)],
            ),
            (
                movement(Section, 2, 6, false),
                vec![0, 1, 5, 2, 3, 4],
                vec![Some(0), None, Some(5), Some(2), None, None],
            ),
            (
                movement(Section, 2, 0, false),
                vec![2, 3, 4, 0, 1, 5],
                vec![Some(2), None, None, Some(0), None, Some(5)],
            ),
        ] {
            assert_eq!(
                move_tokens(&headings, &movement).unwrap(),
                (expected_order, expected_owners)
            );
        }
        for movement in [
            movement(Line, -1, 0, false),
            movement(Line, 6, 0, false),
            movement(Line, 0, 7, false),
            movement(Line, 0, 1, true),
            movement(Line, 0, 6, true),
            movement(Section, 1, 0, false),
            movement(Section, 2, 3, false),
            movement(Section, 2, 2, true),
        ] {
            assert!(matches!(
                move_tokens(&headings, &movement),
                Err(Error::InvalidInput(_))
            ));
        }
        let adjacent = vec![Some(b"A".to_vec()), Some(b"B".to_vec()), None];
        assert_eq!(
            move_tokens(&adjacent, &movement(Line, 0, 3, false)).unwrap(),
            (vec![1, 2, 0], vec![Some(1), None, None])
        );
    }

    #[test]
    fn move_joins_preserve_bom_crlf_comments_headerless_and_final_bytes() {
        for eol in ["\n", "\r\n"] {
            for first in [
                "[Event \"A\"]\n\n1. e4 {\n[Section \"comment\"]\n} *\n\n",
                "[Event \"A\"]\n\n",
                "1. e4 *\n\n",
            ] {
                for last in [
                    "[Event \"B\"]\n\n1. d4 *",
                    "[Event \"B\"]",
                    "[Event \"B\"]\n",
                    "[Event \"B\"]\n\n",
                ] {
                    let input = format!(
                        "\u{feff}{}{}",
                        first.replace('\n', eol),
                        last.replace('\n', eol)
                    );
                    let (result, output) =
                        moved_bytes(input.as_bytes(), movement(GameMoveKind::Line, 1, 0, false));
                    assert!(result.changed);
                    assert_eq!(result.order, vec![1, 0]);
                    assert!(output.starts_with(&[0xef, 0xbb, 0xbf]));
                    assert_eq!(
                        output
                            .windows(3)
                            .filter(|bytes| *bytes == [0xef, 0xbb, 0xbf])
                            .count(),
                        1
                    );
                    let joined = String::from_utf8(output).unwrap();
                    assert!(joined.starts_with(&format!("\u{feff}{}", last.replace('\n', eol))));
                    if first.starts_with("1.") {
                        assert!(joined.contains(&format!("[Event \"?\"]{eol}1. e4")));
                    } else {
                        assert!(joined.ends_with(&first.replace('\n', eol)));
                    }
                    assert_eq!(scan_games(std::io::Cursor::new(joined)).unwrap().len(), 2);
                }
            }
        }
    }

    #[test]
    fn move_transfers_raw_heading_values_and_reports_the_entire_changed_span() {
        let input = b"[Event \"A\"]\n[Section \"  a\\\"b\\\\c  \"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n\n[Event \"C\"]\n[Section \"\"]\n\n*\n";
        let (result, output) = moved_bytes(input, movement(GameMoveKind::Line, 0, 2, true));
        assert_eq!(
            result,
            GameMoveResult {
                changed: true,
                start: 0,
                order: vec![1, 0, 2]
            }
        );
        let text = String::from_utf8(output).unwrap();
        assert!(text.starts_with("[Event \"B\"]\n[Section \"  a\\\"b\\\\c  \"]\n"));
        assert!(text.contains("[Event \"A\"]\n[Section \"\"]\n"));
        assert!(!text[text.find("[Event \"C\"]").unwrap()..].contains("[Section"));
    }

    #[test]
    fn move_identical_output_and_token_drops_are_noops_without_a_permutation() {
        let input = b"[Event \"A\"]\n\n*\n\n[Event \"A\"]\n\n*\n\n";
        for movement in [
            movement(GameMoveKind::Line, 0, 0, false),
            movement(GameMoveKind::Line, 0, 1, false),
            movement(GameMoveKind::Line, 0, 2, false),
        ] {
            let (result, output) = moved_bytes(input, movement);
            assert!(!result.changed);
            assert!(result.order.is_empty());
            assert_eq!(output, input);
        }
        let input = b"[Section \"A\"]\n\n*\n\n[Section \"B\"]\n\n*\n";
        let (result, output) = moved_bytes(input, movement(GameMoveKind::Section, 0, 1, false));
        assert!(!result.changed);
        assert_eq!(output, input);
    }

    #[test]
    fn move_transfers_the_last_duplicate_section_tag() {
        let input = b"[Event \"A\"]\n[Section \"A\"]\n[Section \"B\"]\n\n1. e4 *\n\n[Event \"C\"]\n\n1. d4 *\n\n";
        let (result, output) = moved_bytes(input, movement(GameMoveKind::Line, 0, 2, false));
        assert_eq!(result.order, vec![1, 0]);
        assert_eq!(
            String::from_utf8(output).unwrap(),
            "[Event \"C\"]\n[Section \"B\"]\n\n1. d4 *\n\n[Event \"A\"]\n\n1. e4 *\n\n"
        );
    }

    #[test]
    fn move_preserves_same_line_header_and_moves_with_a_scannable_first_line() {
        let input = b"[Event \"A\"] 1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        let (result, output) = moved_bytes(input, movement(GameMoveKind::Line, 0, 2, false));
        assert_eq!(result.order, vec![1, 0]);
        assert_eq!(
            output,
            b"[Event \"B\"]\n\n1. d4 *\n\n[Event \"?\"]\n[Event \"A\"] 1. e4 *\n\n"
        );
        assert_eq!(scan_games(std::io::Cursor::new(output)).unwrap().len(), 2);
    }

    #[test]
    fn move_preserves_non_ascii_whitespace_before_a_header() {
        let input = "\u{00a0}[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        let (result, output) =
            moved_bytes(input.as_bytes(), movement(GameMoveKind::Line, 0, 2, false));
        assert_eq!(result.order, vec![1, 0]);
        assert_eq!(
            String::from_utf8(output).unwrap(),
            "[Event \"B\"]\n\n1. d4 *\n\n[Event \"?\"]\n\u{00a0}[Event \"A\"]\n\n1. e4 *\n\n"
        );
    }

    #[test]
    fn prepare_section_move_preserves_every_game_in_each_section() {
        let (result, output) = moved_bytes(
            SECTION_GAMES.concat().as_bytes(),
            movement(GameMoveKind::Section, 0, 4, false),
        );
        assert_eq!(result.order, vec![2, 3, 0, 1]);
        assert_eq!(result.start, 0);
        assert_eq!(
            output,
            [
                SECTION_GAMES[2],
                SECTION_GAMES[3],
                SECTION_GAMES[0],
                SECTION_GAMES[1]
            ]
            .concat()
            .as_bytes()
        );
    }

    #[test]
    fn move_streams_spans_larger_than_the_single_game_limit() {
        let body = format!("[Event \"A\"]\n\n{{{}}} *\n\n", "x".repeat(700_000));
        let input = format!("{}[Event \"Z\"]\n\n*", body.repeat(16));
        let (result, output) =
            moved_bytes(input.as_bytes(), movement(GameMoveKind::Line, 16, 0, false));
        assert!(result.changed);
        assert_eq!(result.order.len(), 17);
        assert_eq!(scan_games(std::io::Cursor::new(output)).unwrap().len(), 17);
    }

    #[test]
    fn move_boundary_validation_refuses_equal_count_shifted_offsets() {
        let games = [
            GameRange { start: 0, end: 10 },
            GameRange { start: 10, end: 20 },
            GameRange { start: 20, end: 30 },
            GameRange { start: 30, end: 40 },
        ];
        let actual = [
            GameRange { start: 0, end: 10 },
            GameRange { start: 10, end: 23 },
            GameRange { start: 23, end: 35 },
            GameRange { start: 35, end: 45 },
        ];
        let target = GameRange { start: 10, end: 30 };
        let validate = |actual: &[GameRange]| {
            validate_move_boundaries(actual, &games, 1, &[10, 23], target, 25)
        };
        validate(&actual).unwrap();
        for index in 0..actual.len() {
            let mut shifted = actual;
            shifted[index].start += 1;
            assert_eq!(shifted.len(), games.len());
            assert!(matches!(
                validate(&shifted),
                Err(Error::InvalidInput(message)) if message == "move would change PGN game boundaries"
            ));
        }
    }

    #[test]
    fn prepare_move_refuses_unclosed_or_swallowed_game_boundaries() {
        for (index, input) in UNCLOSED_COMMENT_GAMES.iter().enumerate() {
            let games = ranges_with_closed_final_comment(input);
            let mut source = std::io::Cursor::new(input.as_bytes());
            let result = prepare_move(
                &mut source,
                &games,
                &movement(GameMoveKind::Line, 1, 0, false),
                &CancellationToken::new(),
            );
            if index == 0 {
                assert!(
                    matches!(result, Err(Error::Io(error)) if error.kind() == io::ErrorKind::InvalidData)
                );
            } else {
                assert!(
                    matches!(result, Err(Error::InvalidInput(message)) if message == "move would change PGN game boundaries")
                );
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn move_command_refuses_unclosed_or_swallowed_boundaries_without_publication() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};

        for (index, input) in UNCLOSED_COMMENT_GAMES.iter().enumerate() {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("boundaries.pgn");
            std::fs::write(&path, input).unwrap();
            let mut authority =
                PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
            let handle = promote_pgn_file(&mut authority, &path);
            let app = mock_app();
            let state = app.state::<AppState>();
            state.pgn_path_authority.install(authority).unwrap();
            let resolved = resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap();
            let snapshot = resolved.pgn_snapshot().unwrap();
            let revision = revision_string(&snapshot);
            state
                .pgn_repository
                .retain_if_within_budget(
                    snapshot_key(&snapshot),
                    ranges_with_closed_final_comment(input).into(),
                )
                .unwrap();
            let result = move_games_core(
                state.operations.accept("move_games").unwrap(),
                resolved,
                movement(GameMoveKind::Line, 1, 0, false),
                revision,
                state.pgn_repository.clone(),
                PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
            )
            .await;
            if index == 0 {
                assert!(
                    matches!(result, Err(Error::Io(error)) if error.kind() == io::ErrorKind::InvalidData)
                );
            } else {
                assert!(
                    matches!(result, Err(Error::InvalidInput(message)) if message == "move would change PGN game boundaries")
                );
            }
            assert_eq!(std::fs::read(&path).unwrap(), input.as_bytes());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn practice_finalization_preserves_publication_outcomes_and_error_mapping() {
        use crate::{
            error::DurabilityStage,
            infra::path_authority::{
                ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
            },
        };
        for outcome in 0..4 {
            for finalizer_fails in [false, true] {
                let temp = tempfile::tempdir().unwrap();
                let directory = ensure_app_owned_default_dir(
                    &AppDataDir::for_test(temp.path()),
                    AppOwnedDefaultRoot::Practice,
                )
                .unwrap();
                let publication = match outcome {
                    0 => Ok(()),
                    1 => Err(Error::CommittedDurabilityUncertain(
                        DurabilityStage::PgnEdit,
                    )),
                    2 => Err(Error::CommittedDurabilityUncertain(
                        DurabilityStage::PgnCapabilityRebind,
                    )),
                    _ => Err(Error::StaleGame),
                };
                let observed = Arc::new(std::sync::Mutex::new(None));
                let called = observed.clone();
                let result = finalize_practice_mutation(
                    publication,
                    Some((Arc::new(directory), "file".into())),
                    Some("pending".into()),
                    "delete",
                    move |_, file_id, pending_id, landed| {
                        assert_eq!((file_id, pending_id), ("file", "pending"));
                        *called.lock().unwrap() = Some(landed);
                        if finalizer_fails {
                            Err(Error::Conflict("finalizer failed".into()))
                        } else {
                            Ok(())
                        }
                    },
                )
                .await;
                assert_eq!(
                    *observed.lock().unwrap(),
                    match outcome {
                        1 => None,
                        3 => Some(false),
                        _ => Some(true),
                    }
                );
                match (outcome, finalizer_fails) {
                    (1, _) => assert!(matches!(
                        result,
                        Err(Error::CommittedDurabilityUncertain(
                            DurabilityStage::PgnEdit
                        ))
                    )),
                    (3, true) => assert!(
                        matches!(result, Err(Error::Conflict(message)) if message == "finalizer failed")
                    ),
                    (_, true) => assert!(matches!(
                        result,
                        Err(Error::CommittedDurabilityUncertain(
                            DurabilityStage::PracticeState
                        ))
                    )),
                    (0, false) => result.unwrap(),
                    (2, false) => assert!(matches!(
                        result,
                        Err(Error::CommittedDurabilityUncertain(
                            DurabilityStage::PgnCapabilityRebind
                        ))
                    )),
                    _ => assert!(matches!(result, Err(Error::StaleGame))),
                }
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn reorder_journal_is_durable_before_section_move_publication() {
        use crate::infra::{
            fs::{AtomicFileFaultPoint, AtomicWriterInjector},
            path_authority::{
                ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
                PathAuthority, PathOperation,
            },
        };
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Mutex,
        };

        struct JournalProbe {
            points: Mutex<Vec<AtomicFileFaultPoint>>,
            fail_at: Option<AtomicFileFaultPoint>,
        }
        impl AtomicWriterInjector for JournalProbe {
            fn inject(&self, point: AtomicFileFaultPoint) -> io::Result<()> {
                self.points.lock().unwrap().push(point);
                if self.fail_at == Some(point) {
                    return Err(io::Error::other("journal durability failure"));
                }
                Ok(())
            }
        }
        struct PublicationProbe {
            journal: Arc<JournalProbe>,
            practice: Arc<AuthorizedDir>,
            file_id: String,
            path: std::path::PathBuf,
            renames: AtomicUsize,
        }
        impl AtomicWriterInjector for PublicationProbe {
            fn inject(&self, point: AtomicFileFaultPoint) -> io::Result<()> {
                if point == AtomicFileFaultPoint::Rename && self.renames.load(Ordering::SeqCst) == 0
                {
                    assert_eq!(
                        std::fs::read_to_string(&self.path).unwrap(),
                        SECTION_GAMES.concat()
                    );
                    assert!(
                        crate::practice::has_pending_reorder(&self.practice, &self.file_id)
                            .unwrap()
                    );
                    let points = self.journal.points.lock().unwrap();
                    let file_sync = points
                        .iter()
                        .position(|point| *point == AtomicFileFaultPoint::FileSync)
                        .unwrap();
                    let parent_sync = points
                        .iter()
                        .position(|point| *point == AtomicFileFaultPoint::ParentSync)
                        .unwrap();
                    assert!(file_sync < parent_sync);
                    assert!(self.journal.fail_at.is_none());
                    self.renames.fetch_add(1, Ordering::SeqCst);
                }
                Ok(())
            }
        }

        for fail_at in [
            None,
            Some(AtomicFileFaultPoint::FileSync),
            Some(AtomicFileFaultPoint::ParentSync),
        ] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("sections.pgn");
            std::fs::write(&path, SECTION_GAMES.concat()).unwrap();
            let mut authority =
                PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
            let handle = promote_pgn_file(&mut authority, &path);
            let app = mock_app();
            let state = app.state::<AppState>();
            state.pgn_path_authority.install(authority).unwrap();
            let practice = ensure_app_owned_default_dir(
                &AppDataDir::for_test(directory.path()),
                AppOwnedDefaultRoot::Practice,
            )
            .unwrap();
            state.pgn_repository.initialize_practice(practice).unwrap();
            let practice = state
                .pgn_repository
                .inner()
                .unwrap()
                .practice_directory
                .clone()
                .unwrap();
            let journal = Arc::new(JournalProbe {
                points: Mutex::new(vec![]),
                fail_at,
            });
            state
                .pgn_repository
                .inner()
                .unwrap()
                .reorder_journal_injector = Some(journal.clone());
            let publication = Arc::new(PublicationProbe {
                journal,
                practice: practice.clone(),
                file_id: handle.path_ref().id.clone(),
                path: path.clone(),
                renames: AtomicUsize::new(0),
            });
            state
                .pgn_repository
                .set_atomic_file_injector(Some(publication.clone()))
                .unwrap();
            let revision = revision_string(
                &resolve_pgn(&state, &handle, PathOperation::ReadPgn)
                    .unwrap()
                    .pgn_snapshot()
                    .unwrap(),
            );
            let result = move_games(
                handle,
                movement(GameMoveKind::Section, 0, 4, false),
                revision,
                app.state(),
            )
            .await;
            if fail_at.is_some() {
                assert!(result.is_err());
                if fail_at == Some(AtomicFileFaultPoint::ParentSync) {
                    assert!(matches!(
                        result,
                        Err(Error::CommittedDurabilityUncertain(
                            crate::error::DurabilityStage::PracticeState
                        ))
                    ));
                }
                assert_eq!(publication.renames.load(Ordering::SeqCst), 0);
                assert_eq!(
                    std::fs::read_to_string(&path).unwrap(),
                    SECTION_GAMES.concat()
                );
            } else {
                assert_eq!(
                    result.unwrap(),
                    GameMoveResult {
                        changed: true,
                        start: 0,
                        order: vec![2, 3, 0, 1]
                    }
                );
                assert_eq!(publication.renames.load(Ordering::SeqCst), 1);
                assert_eq!(
                    std::fs::read_to_string(&path).unwrap(),
                    [
                        SECTION_GAMES[2],
                        SECTION_GAMES[3],
                        SECTION_GAMES[0],
                        SECTION_GAMES[1]
                    ]
                    .concat()
                );
                assert!(!crate::practice::has_pending_structural_mutation(
                    &practice,
                    &publication.file_id
                )
                .unwrap());
            }
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn move_command_pins_revision_and_recovers_uncertain_publication_with_practice() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority,
            PathOperation,
        };
        for uncertain in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("move.pgn");
            let original = "[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
            std::fs::write(&path, original).unwrap();
            let mut authority =
                PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
            let handle = promote_pgn_file(&mut authority, &path);
            let app = mock_app();
            let state = app.state::<AppState>();
            state.pgn_path_authority.install(authority).unwrap();
            let practice = ensure_app_owned_default_dir(
                &AppDataDir::for_test(directory.path()),
                AppOwnedDefaultRoot::Practice,
            )
            .unwrap();
            let id = handle.path_ref().id.clone();
            crate::practice::sync_practice_positions_in(
                &practice,
                &id,
                0,
                0,
                0,
                r#"{"positions":[{"fen":"start"}]}"#,
            )
            .unwrap();
            let deck = crate::practice::load_practice_deck_in(&practice, &id, 0)
                .unwrap()
                .unwrap();
            state.pgn_repository.initialize_practice(practice).unwrap();
            let practice = state
                .pgn_repository
                .inner()
                .unwrap()
                .practice_directory
                .clone()
                .unwrap();
            let revision = revision_string(
                &resolve_pgn(&state, &handle, PathOperation::ReadPgn)
                    .unwrap()
                    .pgn_snapshot()
                    .unwrap(),
            );
            let refused = move_games(
                handle.clone(),
                movement(GameMoveKind::Line, 0, 2, false),
                "stale".into(),
                app.state(),
            )
            .await;
            assert!(matches!(refused, Err(Error::StaleGame)));
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
            if uncertain {
                state
                    .pgn_repository
                    .set_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault(
                        "move",
                    ))))
                    .unwrap();
            }
            let result = move_games(
                handle.clone(),
                movement(GameMoveKind::Line, 0, 2, false),
                revision,
                app.state(),
            )
            .await;
            if uncertain {
                assert!(matches!(
                    result,
                    Err(Error::CommittedDurabilityUncertain(
                        crate::error::DurabilityStage::PgnEdit
                    ))
                ));
                assert!(crate::practice::has_pending_structural_mutation(&practice, &id).unwrap());
                state.pgn_repository.set_atomic_file_injector(None).unwrap();
                let landed = std::fs::read(&path).unwrap();
                std::fs::write(&path, "unknown bytes").unwrap();
                assert!(matches!(
                    resolve_practice_pending(
                        state.pgn_path_authority.clone(),
                        id.clone(),
                        state.pgn_repository.clone(),
                        practice.clone()
                    )
                    .await,
                    Err(Error::Conflict(_))
                ));
                assert!(crate::practice::has_pending_structural_mutation(&practice, &id).unwrap());
                std::fs::write(&path, landed).unwrap();
                resolve_practice_pending(
                    state.pgn_path_authority.clone(),
                    id.clone(),
                    state.pgn_repository.clone(),
                    practice.clone(),
                )
                .await
                .unwrap();
            } else {
                assert_eq!(result.unwrap().order, vec![1, 0]);
            }
            let loaded = crate::practice::load_mapped_practice_deck_in(&practice, &id, 1).unwrap();
            assert_eq!(loaded.deck.unwrap(), deck);
            assert!(!crate::practice::has_pending_structural_mutation(&practice, &id).unwrap());
        }
    }

    fn with_section(pgn: &str, section: Option<&str>) -> String {
        let value = section.map(|section| escaped_section(section).unwrap());
        String::from_utf8(
            edit_tag_pair(
                pgn.as_bytes(),
                "Section",
                value.as_deref().map(str::as_bytes),
            )
            .unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn section_editor_preserves_the_renderer_byte_expectations() {
        let game = "[Event \"A\"]\n[White \"1.d4\"]\n\n1. d4 f5 { [%csl Gd4] keep } *\n\n";
        assert_eq!(with_section(game, Some("mit g3")), "[Event \"A\"]\n[White \"1.d4\"]\n[Section \"mit g3\"]\n\n1. d4 f5 { [%csl Gd4] keep } *\n\n");
        assert!(with_section(game, Some("")).contains("[Section \"\"]\n\n1. d4"));
        let twice = with_section(&with_section(game, Some("old")), Some("new"));
        assert_eq!(twice.matches("[Section ").count(), 1);
        assert!(twice.contains("[Section \"new\"]"));
        assert_eq!(with_section(&with_section(game, Some("x")), None), game);
        assert_eq!(with_section(game, None), game);
        assert!(with_section(game, Some("a\"b\\c")).contains("[Section \"a\\\"b\\\\c\"]"));
        let moves = "[Event \"A\"]\n\n1. e4 {\n[Section \"inside\"]\n} *\n";
        assert_eq!(with_section(moves, None), moves);
        let header = "[Event \"A\"] {\n[Section \"keep\"]\n}\n1. e4 *\n";
        assert_eq!(with_section(header, None), header);
        let leading = "[Section \"old\"] [White \"Alice\"]\n[Black \"Bob\"]\n\n1. e4 *\n";
        let escaped = "[Event \"A\"]\n% note\n[Section \"old\"]\n\n1. e4 *\n";
        let renamed = with_section(escaped, Some("new"));
        assert_eq!(renamed.matches("[Section ").count(), 1);
        assert!(renamed.contains("[Section \"new\"]"));
        for (input, section, expected) in [
            (
                "[Event \"A\"]\r\n\r\n1. e4 *\r\n",
                Some("s"),
                "[Event \"A\"]\r\n[Section \"s\"]\r\n\r\n1. e4 *\r\n",
            ),
            (
                moves,
                Some("s"),
                "[Event \"A\"]\n[Section \"s\"]\n\n1. e4 {\n[Section \"inside\"]\n} *\n",
            ),
            (
                header,
                Some("s"),
                "[Event \"A\"]\n[Section \"s\"]\n{\n[Section \"keep\"]\n}\n1. e4 *\n",
            ),
            (
                "[Event \"A\"]\n[White \"Alice\"] 1. e4 *\n",
                Some("x"),
                "[Event \"A\"]\n[White \"Alice\"]\n[Section \"x\"]\n1. e4 *\n",
            ),
            (
                leading,
                None,
                "[White \"Alice\"]\n[Black \"Bob\"]\n\n1. e4 *\n",
            ),
            (
                leading,
                Some("new"),
                "[White \"Alice\"]\n[Black \"Bob\"]\n[Section \"new\"]\n\n1. e4 *\n",
            ),
            (
                "[White \"Alice\"] [Section \"a\\\"b\"]\n\n1. e4 *\n",
                None,
                "[White \"Alice\"]\n\n1. e4 *\n",
            ),
            (escaped, None, "[Event \"A\"]\n% note\n\n1. e4 *\n"),
            (
                "[Section \"B\"]\n\n1. d4 *\n",
                None,
                "[Event \"?\"]\n\n1. d4 *\n",
            ),
            ("[Section \"x\"]\n", None, "[Event \"?\"]\n"),
            (
                "[Section \"x\"]\n[Event \"B\"] 1. d4 *\n",
                None,
                "[Event \"?\"]\n[Event \"B\"] 1. d4 *\n",
            ),
            (
                "[Section \"x\"]\n[Event \"B\"] [Site \"S\"]\n\n1. d4 *\n",
                None,
                "[Event \"B\"] [Site \"S\"]\n\n1. d4 *\n",
            ),
            (
                "[Section \"x\"]\n{note} [Event \"B\"]\n\n1. d4 *\n",
                None,
                "[Event \"?\"]\n{note} [Event \"B\"]\n\n1. d4 *\n",
            ),
            (
                "[Section \"x\"]\n[Bad-Name \"B\"]\n\n1. d4 *\n",
                None,
                "[Event \"?\"]\n[Bad-Name \"B\"]\n\n1. d4 *\n",
            ),
            ("1. e4 *\n", Some("s"), "[Section \"s\"]\n\n1. e4 *\n"),
            ("1. e4 *\n", None, "1. e4 *\n"),
            (
                "[Section \"B\"]\n\n1. d4 *\n",
                Some("C"),
                "[Section \"C\"]\n\n1. d4 *\n",
            ),
            (
                "[Event \"A\"]",
                Some("s"),
                "[Event \"A\"]\n[Section \"s\"]\n",
            ),
        ] {
            assert_eq!(
                with_section(input, section),
                expected,
                "{input:?}, {section:?}"
            );
        }
    }

    #[test]
    fn section_editor_normalizes_names_and_transfers_raw_values() {
        assert_eq!(
            escaped_section(" \t a\r\n b\u{a0}\u{feff} c  ").unwrap(),
            "a b c"
        );
        assert_eq!(
            escaped_section(&format!("  a\t b {}", "c".repeat(200))).unwrap(),
            format!("a b {}", "c".repeat(76))
        );
        assert_eq!(escaped_section("   ").unwrap(), "");
        assert_eq!(escaped_section("a\u{85}b").unwrap(), "a\u{85}b");
        assert_eq!(escaped_section(&"😀".repeat(50)).unwrap(), "😀".repeat(40));
        assert!(matches!(
            escaped_section(&format!("{}😀", "a".repeat(79))),
            Err(Error::InvalidInput(_))
        ));
        let raw = b"  a\\\"b\\\\c  ";
        assert_eq!(
            edit_tag_pair(b"[Event \"A\"]\n\n*\n", "Section", Some(raw)).unwrap(),
            b"[Event \"A\"]\n[Section \"  a\\\"b\\\\c  \"]\n\n*\n"
        );
        assert_eq!(
            with_section("[Section \"a\"]\n[Section \"b\"]\n\n*\n", Some("c")),
            "[Section \"c\"]\n\n*\n"
        );
    }

    fn renamed(pgn: &str, names: GameNamesEdit) -> String {
        String::from_utf8(TagEdit::Names(names).apply(pgn.as_bytes()).unwrap()).unwrap()
    }

    #[test]
    fn renaming_edits_name_tags_in_place_and_keeps_the_rest() {
        let game = "[Event \"Rep\"]\r\n[White \"1.d4 mit g3\"]\r\n[Black \"6.c4\"]\r\n[Section \"S\"]\r\n\r\n1. d4 { [%csl Gd4] keep } f5 *\r\n";
        let names = |white: Option<&str>, black: Option<&str>, event: Option<&str>| GameNamesEdit {
            white: white.map(str::to_owned),
            black: black.map(str::to_owned),
            event: event.map(str::to_owned),
        };
        // Each tag keeps its place, line endings and the moves stay as written.
        assert_eq!(
            renamed(game, names(Some("  Dutch \t g3 "), Some("a\"b\\c"), None)),
            game.replace("1.d4 mit g3", "Dutch g3")
                .replace("6.c4", "a\\\"b\\\\c")
        );
        // An absent name keeps its tag; an empty one is the unknown marker.
        assert_eq!(
            renamed(game, names(None, Some("   "), None)),
            game.replace("\"6.c4\"", "\"?\"")
        );
        assert_eq!(renamed(game, GameNamesEdit::default()), game);
        // A chapter named only by its Event is renamed there.
        assert_eq!(
            renamed(game, names(None, None, Some("New"))),
            game.replace("\"Rep\"", "\"New\"")
        );
        // A missing tag is added after the others, a repeated one is left once.
        assert_eq!(
            renamed("[Event \"A\"]\n\n1. e4 *\n", names(Some("W"), None, None)),
            "[Event \"A\"]\n[White \"W\"]\n\n1. e4 *\n"
        );
        assert_eq!(
            renamed(
                "[White \"a\"]\n[White \"b\"]\n\n1. e4 *\n",
                names(Some("c"), None, None)
            ),
            "[White \"c\"]\n\n1. e4 *\n"
        );
        // A tag-like text inside the moves is not a tag.
        let inside = "[Event \"A\"]\n[White \"x\"]\n\n1. e4 {\n[White \"inside\"]\n} *\n";
        assert_eq!(
            renamed(inside, names(Some("y"), None, None)),
            inside.replacen("\"x\"", "\"y\"", 1)
        );
        assert_eq!(
            escaped_game_name(&"n".repeat(300)).unwrap(),
            "n".repeat(MAX_GAME_NAME_UTF16_UNITS)
        );
    }

    #[test]
    fn renaming_a_side_drops_its_fide_id_only_for_another_player() {
        let game = "[Event \"E\"]\n[White \"Kim \\\"K\\\" Lee\"]\n[Black \"Park, Su\"]\n[WhiteFideId \"11\"]\n[BlackFideId \"22\"]\n\n1. e4 *\n";
        let names = |white: Option<&str>, black: Option<&str>, event: Option<&str>| GameNamesEdit {
            white: white.map(str::to_owned),
            black: black.map(str::to_owned),
            event: event.map(str::to_owned),
        };
        assert_eq!(
            renamed(game, names(Some("Smith, John"), Some("Park, Su"), None)),
            game.replace("Kim \\\"K\\\" Lee", "Smith, John")
                .replace("[WhiteFideId \"11\"]\n", "")
        );
        assert_eq!(
            renamed(game, names(None, Some(""), None)),
            game.replace("Park, Su", "?")
                .replace("[BlackFideId \"22\"]\n", "")
        );
        assert_eq!(
            renamed(game, names(Some(" Kim \"K\" Lee "), None, Some("New"))),
            game.replace("\"E\"", "\"New\"")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn rename_mutation_pins_stamp_and_revision() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("names.pgn");
        let original = "[Event \"A\"]\n[White \"Old\"]\n[Black \"Idea\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let read = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        let names = GameNamesEdit {
            white: Some("New".into()),
            black: Some("".into()),
            event: None,
        };
        for (n, stamp, revision) in [
            (0, "wrong".to_owned(), read.revision.clone()),
            (0, read.stamp.clone(), "wrong".to_owned()),
            (1, read.stamp.clone(), read.revision.clone()),
        ] {
            let result = set_game_names(
                handle.clone(),
                n,
                names.clone(),
                stamp,
                revision,
                app.state(),
            )
            .await;
            assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        }
        let written = set_game_names(
            handle.clone(),
            0,
            names,
            read.stamp,
            read.revision,
            app.state(),
        )
        .await
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            original
                .replace("\"Old\"", "\"New\"")
                .replace("\"Idea\"", "\"?\"")
        );
        let readback = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        assert_eq!(written.stamp, Some(readback.stamp));
        assert_eq!(written.revision, Some(readback.revision));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn section_mutation_pins_stamp_and_revision_and_returns_readback_identity() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("section.pgn");
        let original =
            "\u{feff}[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"A\"]\r\n\r\n1. e4 *\r\n";
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let read = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        for (n, stamp, revision) in [
            (0, "wrong".to_owned(), read.revision.clone()),
            (0, read.stamp.clone(), "wrong".to_owned()),
            (2, read.stamp.clone(), read.revision.clone()),
        ] {
            let result = set_game_section(
                handle.clone(),
                n,
                Some("x".into()),
                stamp,
                revision,
                app.state(),
            )
            .await;
            assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        }
        let written = set_game_section(
            handle.clone(),
            0,
            Some("  a\t b  ".into()),
            read.stamp,
            read.revision,
            app.state(),
        )
        .await
        .unwrap();
        let expected = original.replacen(
            "[Event \"A\"]\r\n",
            "[Event \"A\"]\r\n[Section \"a b\"]\r\n",
            1,
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), expected);
        let readback = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        assert_eq!(written.stamp, Some(readback.stamp));
        assert_eq!(written.revision, Some(readback.revision));
        let removed = set_game_section(
            handle,
            0,
            None,
            written.stamp.unwrap(),
            written.revision.unwrap(),
            app.state(),
        )
        .await
        .unwrap();
        assert!(removed.stamp.is_some());
        assert!(removed.revision.is_some());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn section_mutation_refuses_oversized_games_without_writing() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("oversized-section.pgn");
        let original = b"[Event \"A\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let snapshot = resolve_pgn(&state, &handle, PathOperation::ReadPgn)
            .unwrap()
            .pgn_snapshot()
            .unwrap();
        let revision = revision_string(&snapshot);
        state
            .pgn_repository
            .retain_if_within_budget(
                snapshot_key(&snapshot),
                vec![GameRange {
                    start: 0,
                    end: MAX_PGN_BYTES as u64 + 1,
                }]
                .into(),
            )
            .unwrap();
        let result = set_game_section(
            handle,
            0,
            Some("x".into()),
            game_stamp(original),
            revision,
            app.state(),
        )
        .await;
        assert!(matches!(result, Err(Error::ResourceLimit(_))), "{result:?}");
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn orientation_mutation_inserts_replaces_and_leaves_other_games_byte_identical() {
        use crate::db::BoardOrientation;
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("orientation.pgn");
        let original = concat!(
            "\u{feff}[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n",
            "[Event \"B\"]\r\n[Orientation \"white\"]\r\n\r\n1. d4 *\r\n",
        );
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let first = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        let second = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        let inserted = set_game_orientation(
            handle.clone(),
            0,
            BoardOrientation::Black,
            first.stamp,
            first.revision,
            app.state(),
        )
        .await
        .unwrap();
        assert!(inserted.stamp.is_some());
        assert!(inserted.revision.is_some());
        let after_insert = std::fs::read_to_string(&path).unwrap();
        assert_eq!(
            after_insert,
            concat!(
                "\u{feff}[Event \"A\"]\r\n[Orientation \"black\"]\r\n\r\n1. e4 *\r\n\r\n",
                "[Event \"B\"]\r\n[Orientation \"white\"]\r\n\r\n1. d4 *\r\n",
            ),
        );
        let second_after_insert = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        assert_eq!(second_after_insert.pgn, second.pgn);
        let replaced = set_game_orientation(
            handle.clone(),
            1,
            BoardOrientation::Black,
            second_after_insert.stamp,
            second_after_insert.revision,
            app.state(),
        )
        .await
        .unwrap();
        assert!(replaced.stamp.is_some());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            concat!(
                "\u{feff}[Event \"A\"]\r\n[Orientation \"black\"]\r\n\r\n1. e4 *\r\n\r\n",
                "[Event \"B\"]\r\n[Orientation \"black\"]\r\n\r\n1. d4 *\r\n",
            ),
        );
        let restored = set_game_orientation(
            handle,
            1,
            BoardOrientation::White,
            replaced.stamp.clone().unwrap(),
            replaced.revision.clone().unwrap(),
            app.state(),
        )
        .await
        .unwrap();
        assert!(restored.stamp.is_some());
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            concat!(
                "\u{feff}[Event \"A\"]\r\n[Orientation \"black\"]\r\n\r\n1. e4 *\r\n\r\n",
                "[Event \"B\"]\r\n[Orientation \"white\"]\r\n\r\n1. d4 *\r\n",
            ),
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn orientation_mutation_refuses_stale_revision_and_out_of_range_index() {
        use crate::db::BoardOrientation;
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("orientation-stale.pgn");
        let original = "[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let read = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        for (n, stamp, revision) in [
            (0, "wrong".to_owned(), read.revision.clone()),
            (0, read.stamp.clone(), "wrong".to_owned()),
            (2, read.stamp.clone(), read.revision.clone()),
        ] {
            let result = set_game_orientation(
                handle.clone(),
                n,
                BoardOrientation::White,
                stamp,
                revision,
                app.state(),
            )
            .await;
            assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn practice_decks_follow_native_delete_and_recover_uncertain_publication() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority,
            PathOperation,
        };
        for uncertain in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("practice.pgn");
            std::fs::write(
                &path,
                "[Event \"White\"]\n\n1. e4 *\n\n[Event \"Black\"]\n\n1. d4 *\n",
            )
            .unwrap();
            let mut authority =
                PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
            let handle = promote_pgn_file(&mut authority, &path);
            let app = mock_app();
            let state = app.state::<AppState>();
            state.pgn_path_authority.install(authority).unwrap();
            let practice = ensure_app_owned_default_dir(
                &AppDataDir::for_test(directory.path()),
                AppOwnedDefaultRoot::Practice,
            )
            .unwrap();
            let file_id = handle.path_ref().id.clone();
            for number in [0, 1] {
                crate::practice::sync_practice_positions_in(
                    &practice,
                    &file_id,
                    number,
                    0,
                    0,
                    r#"{"positions":[{"fen":"start"}]}"#,
                )
                .unwrap();
                crate::practice::record_practice_review_in(
                    &practice,
                    &file_id,
                    number,
                    0,
                    1,
                    1,
                    r#"{"positions":[{"fen":"start"}]}"#,
                    r#"{"fen":"start","rating":3}"#,
                    "review",
                )
                .unwrap();
            }
            let expected = crate::practice::load_practice_deck_in(&practice, &file_id, 1)
                .unwrap()
                .unwrap();
            let reviews =
                crate::practice::load_practice_reviews_in(&practice, &file_id, 1, None, 100)
                    .unwrap();
            state.pgn_repository.initialize_practice(practice).unwrap();
            let practice = state
                .pgn_repository
                .inner()
                .unwrap()
                .practice_directory
                .clone()
                .unwrap();
            let selected = read_game_core(
                resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
                0,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .unwrap();
            let refused = delete_through_capability(
                &app,
                &handle,
                0,
                "wrong stamp".into(),
                selected.revision.clone(),
            )
            .await;
            assert!(matches!(refused, Err(Error::StaleGame)));
            assert_eq!(
                crate::practice::practice_epoch_in(&practice, &file_id, 0)
                    .unwrap()
                    .epoch,
                "no-map"
            );
            if uncertain {
                state
                    .pgn_repository
                    .set_atomic_file_injector(Some(Arc::new(crate::infra::fs::ParentSyncFault(
                        "practice delete",
                    ))))
                    .unwrap();
            }
            let result =
                delete_through_capability(&app, &handle, 0, selected.stamp, selected.revision)
                    .await;
            if uncertain {
                assert!(
                    matches!(
                        result,
                        Err(Error::CommittedDurabilityUncertain(
                            crate::error::DurabilityStage::PgnEdit
                        ))
                    ),
                    "{result:?}"
                );
                assert!(
                    crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap()
                );
                state.pgn_repository.set_atomic_file_injector(None).unwrap();
                resolve_practice_pending(
                    state.pgn_path_authority.clone(),
                    file_id.clone(),
                    state.pgn_repository.clone(),
                    practice.clone(),
                )
                .await
                .unwrap();
            } else {
                result.unwrap();
            }
            let loaded =
                crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 0).unwrap();
            assert_eq!(loaded.deck.unwrap(), expected);
            assert_ne!(loaded.epoch, "no-map");
            assert_eq!(
                crate::practice::load_mapped_practice_reviews_in(
                    &practice,
                    &file_id,
                    0,
                    &loaded.epoch,
                    None,
                    100
                )
                .unwrap(),
                reviews
            );
            assert!(
                crate::practice::load_practice_deck_in(&practice, &file_id, 0)
                    .unwrap()
                    .is_none()
            );
            let inventory = crate::practice::list_practice_decks_in(&practice).unwrap();
            assert_eq!(
                inventory.decks,
                vec![crate::practice::PracticeDeckIdentity { file_id, game: 0 }]
            );
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn version_restore_brings_back_content_and_practice_and_is_undoable() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority,
            PathOperation,
        };
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("repertoire.pgn");
        let original = "[Event \"White\"]\n\n1. e4 *\n\n[Event \"Black\"]\n\n1. d4 *\n";
        std::fs::write(&path, original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let app_data = AppDataDir::for_test(directory.path());
        let practice =
            ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::Practice).unwrap();
        let file_id = handle.path_ref().id.clone();
        for number in [0, 1] {
            crate::practice::sync_practice_positions_in(
                &practice,
                &file_id,
                number,
                0,
                0,
                r#"{"positions":[{"fen":"start"}]}"#,
            )
            .unwrap();
        }
        let first_deck = crate::practice::load_practice_deck_in(&practice, &file_id, 0)
            .unwrap()
            .unwrap();
        state.pgn_repository.initialize_practice(practice).unwrap();
        let practice = state
            .pgn_repository
            .inner()
            .unwrap()
            .practice_directory
            .clone()
            .unwrap();
        let store = Arc::new(crate::version_history::store::VersionStore::open(
            ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::VersionHistory).unwrap(),
        ));
        state
            .pgn_repository
            .initialize_version_history(Arc::clone(&store))
            .unwrap();

        let selected = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        delete_through_capability(&app, &handle, 0, selected.stamp, selected.revision)
            .await
            .unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("1. e4"));
        assert!(
            crate::practice::load_practice_deck_in(&practice, &file_id, 0)
                .unwrap()
                .is_none()
        );

        let epoch_before_restore = crate::practice::practice_epoch_in(&practice, &file_id, 0)
            .unwrap()
            .epoch;
        let versions = store.list(&file_id).unwrap();
        assert_eq!(versions.len(), 1);
        assert_eq!(versions[0].game_count, 2);
        assert!(versions[0].has_practice);
        let restored_id = versions[0].id.clone();

        restore_pgn_version_core(
            resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap(),
            state.pgn_repository.clone(),
            PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
            restored_id.clone(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), original);
        assert_eq!(
            crate::practice::load_practice_deck_in(&practice, &file_id, 0)
                .unwrap()
                .unwrap(),
            first_deck
        );
        // Open practice sessions hold the epoch from before the restore; a fresh one makes their
        // next write fail and reload, and legacy browser data can no longer migrate over it.
        let epoch_after_delete = epoch_before_restore.clone();
        let restored_epoch = crate::practice::practice_epoch_in(&practice, &file_id, 0).unwrap();
        assert_ne!(restored_epoch.epoch, "no-map");
        assert_ne!(restored_epoch.epoch, epoch_after_delete);
        assert!(restored_epoch.legacy_superseded);
        // The restore saved the state it replaced, so it can be undone.
        let versions = store.list(&file_id).unwrap();
        assert_eq!(versions.len(), 2);
        let safety = versions
            .iter()
            .find(|version| {
                version.reason == crate::version_history::store::VersionReason::BeforeRestore
            })
            .unwrap();
        assert_eq!(safety.game_count, 1);
        restore_pgn_version_core(
            resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap(),
            state.pgn_repository.clone(),
            PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
            safety.id.clone(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(!std::fs::read_to_string(&path).unwrap().contains("1. e4"));
        assert!(
            crate::practice::load_practice_deck_in(&practice, &file_id, 0)
                .unwrap()
                .is_none()
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn delete_game_through_inherited_handle_updates_practice_via_practice_file() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority,
            PathOperation,
        };

        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("workspace");
        std::fs::create_dir(&root).unwrap();
        let path = root.join("london.pgn");
        std::fs::write(
            &path,
            "[Event \"White\"]\n\n1. e4 *\n\n[Event \"Black\"]\n\n1. d4 *\n",
        )
        .unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let workspace = promote_pgn_workspace(&mut authority, &root);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let handle_a = listed_workspace_file(&state.pgn_path_authority, &workspace, "london");
        let practice = ensure_app_owned_default_dir(
            &AppDataDir::for_test(directory.path()),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap();
        let donor_key = handle_a.path_ref().id.clone();
        let positions = r#"{"positions":[{"fen":"start"}]}"#;
        for number in [0, 1] {
            crate::practice::sync_practice_positions_in(
                &practice, &donor_key, number, 0, 0, positions,
            )
            .unwrap();
        }
        crate::practice::record_practice_review_in(
            &practice,
            &donor_key,
            1,
            0,
            1,
            1,
            positions,
            r#"{"fen":"kept","rating":3}"#,
            "review",
        )
        .unwrap();
        let expected = crate::practice::load_practice_deck_in(&practice, &donor_key, 1)
            .unwrap()
            .unwrap();
        state.pgn_repository.initialize_practice(practice).unwrap();
        let practice = state
            .pgn_repository
            .inner()
            .unwrap()
            .practice_directory
            .clone()
            .unwrap();
        let staging = path.with_file_name(".london.pgn-staging");
        std::fs::write(
            &staging,
            "[Event \"White\"]\n\n1. e4 e5 *\n\n[Event \"Black\"]\n\n1. d4 *\n",
        )
        .unwrap();
        std::fs::rename(&staging, &path).unwrap();
        let handle_b = listed_workspace_file(&state.pgn_path_authority, &workspace, "london");
        assert_ne!(handle_a.path_ref().id, handle_b.path_ref().id);
        let selected = read_game_core(
            resolve_pgn(&state, &handle_b, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        delete_through_capability(&app, &handle_b, 0, selected.stamp, selected.revision)
            .await
            .unwrap();
        assert!(
            crate::practice::load_practice_deck_in(&practice, &donor_key, 0)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            crate::practice::load_practice_deck_in(&practice, &donor_key, 1)
                .unwrap()
                .unwrap(),
            expected
        );
        let storage_key = crate::practice::authorize_practice_command(
            &state.pgn_path_authority,
            &handle_b.path_ref().id,
            true,
        )
        .unwrap();
        assert_eq!(storage_key, donor_key);
        let loaded =
            crate::practice::load_mapped_practice_deck_in(&practice, &storage_key, 0).unwrap();
        assert_eq!(loaded.deck.unwrap(), expected);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn every_content_mutation_resolves_pending_before_it_can_change_count() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority,
            PathOperation,
        };
        for append_expectation in [false, true] {
            let directory = tempfile::tempdir().unwrap();
            let path = directory.path().join("practice.pgn");
            std::fs::write(&path, "[Event \"White\"]\n\n1. e4 *\n").unwrap();
            let mut authority =
                PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
            let handle = promote_pgn_file(&mut authority, &path);
            let app = mock_app();
            let state = app.state::<AppState>();
            state.pgn_path_authority.install(authority).unwrap();
            let practice = ensure_app_owned_default_dir(
                &AppDataDir::for_test(directory.path()),
                AppOwnedDefaultRoot::Practice,
            )
            .unwrap();
            let file_id = handle.path_ref().id.clone();
            crate::practice::prepare_delete_in(&practice, &file_id, 0, 1).unwrap();
            state.pgn_repository.initialize_practice(practice).unwrap();
            let practice = state
                .pgn_repository
                .inner()
                .unwrap()
                .practice_directory
                .clone()
                .unwrap();
            // A rename and an in-place edit change the revision while keeping count evidence.
            let renamed = directory.path().join("renamed.pgn");
            std::fs::rename(&path, &renamed).unwrap();
            std::fs::rename(&renamed, &path).unwrap();
            std::fs::write(&path, "[Event \"Edited\"]\n\n1. d4 *\n").unwrap();
            write_through_capability(&app, &handle, 0, "[Event \"Saved\"]\n\n1. e4 *\n".into())
                .await
                .unwrap();
            assert!(
                !crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap()
            );
            assert_eq!(
                crate::practice::practice_epoch_in(&practice, &file_id, 0)
                    .unwrap()
                    .epoch,
                "no-map"
            );
            crate::practice::prepare_delete_in(&practice, &file_id, 0, 1).unwrap();
            if append_expectation {
                append_through_capability(
                    &app,
                    &handle,
                    1,
                    "[Event \"Append\"]\n\n1. c4 *\n".into(),
                )
                .await
                .unwrap();
            } else {
                write_through_capability(
                    &app,
                    &handle,
                    1,
                    "[Event \"End save\"]\n\n1. c4 *\n".into(),
                )
                .await
                .unwrap();
            }
            assert!(
                !crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap()
            );
            assert_eq!(
                crate::practice::practice_epoch_in(&practice, &file_id, 0)
                    .unwrap()
                    .epoch,
                "no-map"
            );
            let saved = read_game_core(
                resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
                0,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .unwrap();
            // A present but malformed map fails closed, including for ordinary saves.
            for entry in std::fs::read_dir(practice.path()).unwrap() {
                let entry = entry.unwrap();
                if entry
                    .file_name()
                    .to_string_lossy()
                    .ends_with("-deck-map.json")
                {
                    std::fs::write(entry.path(), b"{damaged").unwrap();
                }
            }
            let before = std::fs::read(&path).unwrap();
            assert!(matches!(
                write_through_capability(&app, &handle, 0, saved.pgn.clone()).await,
                Err(Error::InvalidInput(_))
            ));
            assert!(matches!(
                append_through_capability(&app, &handle, 2, saved.pgn.clone()).await,
                Err(Error::InvalidInput(_))
            ));
            let resolved = resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap();
            let transformed = transform_file_core(
                resolved,
                saved.revision.clone(),
                state.pgn_repository.clone(),
                PgnCapabilityRebind::new(state.pgn_path_authority.clone(), &handle),
                CancellationToken::new(),
                WholeFileVersion::Edit,
                |_, _, _, _| -> Result<(), Error> {
                    panic!("damaged map must refuse before transform")
                },
            )
            .await;
            assert!(matches!(transformed, Err(Error::InvalidInput(_))));
            assert!(matches!(
                delete_through_capability(&app, &handle, 0, saved.stamp, saved.revision).await,
                Err(Error::InvalidInput(_))
            ));
            assert_eq!(std::fs::read(&path).unwrap(), before);
        }
    }

    /// The command path end to end, on every platform: `delete_game` resolves the registered
    /// file, replaces it atomically and leaves only the other game. On Windows this is the proof
    /// that the PGN replacement no longer refuses (f-20261124-17, d-20261124-22).
    #[tokio::test]
    async fn delete_command_replaces_the_file_without_the_deleted_game() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("two-games.pgn");
        std::fs::write(
            &path,
            "[Event \"First\"]\n\n1. e4 *\n\n[Event \"Second\"]\n\n1. d4 *\n",
        )
        .unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let resolved = resolve_pgn(&state, &handle, PathOperation::WritePgn).unwrap();
        let selected = read_game_core(
            resolved,
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        delete_game(
            handle,
            0,
            selected.stamp,
            selected.revision,
            app.state::<AppState>(),
        )
        .await
        .expect("delete_game replaces the PGN on every platform");
        let after = std::fs::read_to_string(&path).unwrap();
        assert!(!after.contains("First"), "{after}");
        assert!(after.contains("[Event \"Second\"]"), "{after}");
        assert!(after.contains("1. d4"), "{after}");
    }
    use super::*;
    use std::{
        io::{BufWriter, Cursor},
        path::Path,
        sync::atomic::{AtomicUsize, Ordering},
        time::Duration,
    };
    use tauri::Manager;

    #[test]
    #[cfg(unix)]
    fn export_pgn_file_copies_the_file_byte_for_byte() {
        use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

        let fixture = Fixture::new();
        // A BOM, CRLF line ends, a comment before the tags and no final newline: a re-serialised
        // game would lose each of them.
        let content = "\u{feff}% kept\r\n[Event \"Rep\"]\r\n\r\n1. e4 (1. d4 d5) e5 { note } *";
        let source = fixture.create("repertoire", content, WorkspaceFileType::Repertoire);
        let destination = fixture.create(
            "copy",
            "[Event \"Old\"]\n\n1. c4 *\n",
            WorkspaceFileType::Other,
        );
        export_pgn_file_blocking(
            &fixture.state.pgn_path_authority,
            &source,
            &destination,
            &CancellationToken::new(),
        )
        .expect("export the file");
        assert_eq!(
            std::fs::read(fixture.path("copy")).unwrap(),
            std::fs::read(fixture.path("repertoire")).unwrap()
        );
        assert_eq!(
            std::fs::read(fixture.path("copy")).unwrap(),
            content.as_bytes()
        );

        // The destination's capability follows the replaced file: a second export to it works.
        export_pgn_file_blocking(
            &fixture.state.pgn_path_authority,
            &source,
            &destination,
            &CancellationToken::new(),
        )
        .expect("export to the same destination again");

        // Choosing the file itself as the destination keeps its bytes and its handle.
        export_pgn_file_blocking(
            &fixture.state.pgn_path_authority,
            &source,
            &source,
            &CancellationToken::new(),
        )
        .expect("export onto itself");
        assert_eq!(
            std::fs::read(fixture.path("repertoire")).unwrap(),
            content.as_bytes()
        );
        export_pgn_file_blocking(
            &fixture.state.pgn_path_authority,
            &source,
            &destination,
            &CancellationToken::new(),
        )
        .expect("the file is still readable through its handle");

        let untouched = fixture.create("untouched", "1. c4 *\n", WorkspaceFileType::Other);
        let cancelled = CancellationToken::new();
        cancelled.cancel();
        let error = export_pgn_file_blocking(
            &fixture.state.pgn_path_authority,
            &source,
            &untouched,
            &cancelled,
        )
        .unwrap_err();
        assert!(matches!(error, Error::Cancellation), "{error:?}");
        assert_eq!(
            std::fs::read(fixture.path("untouched")).unwrap(),
            b"1. c4 *\n"
        );
    }

    #[test]
    #[cfg(unix)]
    fn export_pgn_file_refuses_an_active_collections_source_file() {
        use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

        let fixture = Fixture::new();
        let source = fixture.create("repertoire", "1. e4 *\n", WorkspaceFileType::Repertoire);
        // A Game file in the Library is the source of an active linked collection.
        let games = fixture.create("games", "1. d4 *\n", WorkspaceFileType::Game);
        assert_eq!(fixture.list().len(), 1);
        let error = export_pgn_file_blocking(
            &fixture.state.pgn_path_authority,
            &source,
            &games,
            &CancellationToken::new(),
        )
        .unwrap_err();
        assert!(matches!(error, Error::Conflict(_)), "{error:?}");
        assert_eq!(std::fs::read(fixture.path("games")).unwrap(), b"1. d4 *\n");
    }

    #[test]
    fn copy_pgn_snapshot_refuses_a_file_changed_after_its_snapshot() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("source.pgn");
        std::fs::write(&path, "1. e4 *\n").unwrap();
        let snapshot = snapshot_for(&directory, &path);
        let mut copied = Vec::new();
        copy_pgn_snapshot(&snapshot, &mut copied, &CancellationToken::new())
            .expect("copy the unchanged file");
        assert_eq!(copied, b"1. e4 *\n");

        std::fs::OpenOptions::new()
            .append(true)
            .open(&path)
            .unwrap()
            .write_all(b"\n1. d4 *\n")
            .unwrap();
        let error =
            copy_pgn_snapshot(&snapshot, &mut Vec::new(), &CancellationToken::new()).unwrap_err();
        assert!(matches!(error, Error::StaleGame), "{error:?}");
    }

    #[test]
    #[cfg(unix)]
    fn export_pgn_file_refuses_a_trashed_file_and_keeps_the_destination() {
        use crate::{
            db::linked_collections::tests::Fixture,
            file_workspace::{trash_entry, WorkspaceFileType},
        };

        let fixture = Fixture::new();
        let source = fixture.create("repertoire", "1. e4 *\n", WorkspaceFileType::Repertoire);
        let destination = fixture.create("copy", "1. c4 *\n", WorkspaceFileType::Other);
        let state = &fixture.state;
        trash_entry(
            &state.pgn_path_authority,
            &state.workspace_mutation,
            &fixture.workspace,
            &source,
            &CancellationToken::new(),
        )
        .unwrap();
        let error = export_pgn_file_blocking(
            &state.pgn_path_authority,
            &source,
            &destination,
            &CancellationToken::new(),
        )
        .unwrap_err();
        assert!(matches!(error, Error::FileTrashed), "{error:?}");
        assert_eq!(std::fs::read(fixture.path("copy")).unwrap(), b"1. c4 *\n");
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn trash_count_and_read_refuse_linked_and_unlinked_files_then_restore() {
        use crate::{
            db::linked_collections::{tests::Fixture, CollectionStatus},
            error::ErrorCategory,
            file_workspace::{restore_entry, trash_entry, WorkspaceFileType},
        };

        for purpose in [WorkspaceFileType::Game, WorkspaceFileType::Repertoire] {
            let fixture = Fixture::new();
            let file = fixture.create("games", "*", purpose.clone());
            let collections = fixture.list();
            if purpose == WorkspaceFileType::Game {
                assert_eq!(collections.len(), 1);
                assert_eq!(collections[0].file, file);
                assert_eq!(collections[0].status, CollectionStatus::Ready);
            } else {
                assert!(collections.is_empty());
            }
            let token = CancellationToken::new();
            let state = &fixture.state;
            assert_eq!(
                count_workspace_games(state, &file, &token).await.unwrap(),
                1
            );
            let original = read_workspace_game(state, &file, 0, &token).await.unwrap();
            assert!(original.present);
            assert_eq!(
                original.linked.is_some(),
                purpose == WorkspaceFileType::Game
            );

            let _trash_item = trash_entry(
                &state.pgn_path_authority,
                &state.workspace_mutation,
                &fixture.workspace,
                &file,
                &token,
            )
            .unwrap();
            let collections = fixture.list();
            if purpose == WorkspaceFileType::Game {
                assert_eq!(collections[0].status, CollectionStatus::Trashed);
            } else {
                assert!(collections.is_empty());
            }
            let count_error = count_workspace_games(state, &file, &token)
                .await
                .unwrap_err();
            let read_error = read_workspace_game(state, &file, 0, &token)
                .await
                .unwrap_err();
            for error in [count_error, read_error] {
                assert!(matches!(error, Error::FileTrashed), "{error:?}");
                let payload = error.renderer_payload();
                assert_eq!(payload.category, ErrorCategory::MissingResource);
                assert_eq!(payload.message, "The file was moved to the trash");
            }

            restore_entry(
                &state.pgn_path_authority,
                &state.workspace_mutation,
                &fixture.workspace,
                &file,
                &token,
            )
            .unwrap();
            let collections = fixture.list();
            if purpose == WorkspaceFileType::Game {
                assert_eq!(collections[0].status, CollectionStatus::Ready);
            } else {
                assert!(collections.is_empty());
            }
            assert_eq!(
                count_workspace_games(state, &file, &token).await.unwrap(),
                1
            );
            let restored = read_workspace_game(state, &file, 0, &token).await.unwrap();
            assert_eq!(restored.pgn, original.pgn);
            assert_eq!(restored.stamp, original.stamp);
            assert_eq!(restored.linked.is_some(), original.linked.is_some());
        }
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn trash_after_read_before_qualification_returns_not_found() {
        use crate::{
            db::linked_collections::tests::Fixture,
            error::ErrorCategory,
            file_workspace::{trash_entry, WorkspaceFileType},
        };

        for purpose in [WorkspaceFileType::Game, WorkspaceFileType::Repertoire] {
            let fixture = Fixture::new();
            let file = fixture.create("games", "1. e4 *", purpose.clone());
            let collections = fixture.list();
            assert_eq!(
                collections.len(),
                usize::from(purpose == WorkspaceFileType::Game)
            );
            let token = CancellationToken::new();
            let original = read_workspace_game(&fixture.state, &file, 0, &token)
                .await
                .unwrap();
            assert_eq!(
                original.linked.is_some(),
                purpose == WorkspaceFileType::Game
            );

            let authority = fixture.state.pgn_path_authority.clone();
            let mutation = Arc::clone(&fixture.state.workspace_mutation);
            let workspace = fixture.workspace.clone();
            let hook_file = file.clone();
            let attempts = Arc::new(AtomicUsize::new(0));
            let hook_attempts = Arc::clone(&attempts);
            fixture
                .state
                .pgn_repository
                .set_read_attempt_action(Some(Arc::new(move || {
                    // The bytes have been read and the entry guard has already passed.
                    // Rename changes ctime, so let the snapshot retry after this one move.
                    if hook_attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                        let _trash_item = trash_entry(
                            &authority,
                            &mutation,
                            &workspace,
                            &hook_file,
                            &CancellationToken::new(),
                        )
                        .unwrap();
                    }
                })))
                .unwrap();

            let result = read_workspace_game(&fixture.state, &file, 0, &token).await;
            fixture
                .state
                .pgn_repository
                .set_read_attempt_action(None)
                .unwrap();
            assert!(attempts.load(Ordering::SeqCst) > 0, "read hook did not run");
            assert!(!fixture.path("games").exists());
            let error = result.unwrap_err();
            assert!(matches!(error, Error::FileTrashed), "{error:?}");
            let payload = error.renderer_payload();
            assert_eq!(payload.category, ErrorCategory::MissingResource);
            assert_eq!(payload.message, "The file was moved to the trash");
        }
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn trash_directory_descendant_reads_fail_then_restore() {
        use crate::{
            db::linked_collections::tests::Fixture,
            file_workspace::{restore_entry, trash_entry},
            infra::path_authority::{opened_file_identity, PathOperation},
        };

        let fixture = Fixture::new();
        let folder_path = fixture.directory.path().join("library/folder");
        std::fs::create_dir(&folder_path).unwrap();
        let file_path = folder_path.join("child.pgn");
        std::fs::write(&file_path, "*").unwrap();
        let (folder, file) = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| {
                let mut register = |parts: &[&str], path: &Path, is_dir| {
                    authority.register_workspace_child_observed(
                        &fixture.workspace,
                        &parts
                            .iter()
                            .map(std::ffi::OsString::from)
                            .collect::<Vec<_>>(),
                        "fixture",
                        opened_file_identity(&File::open(path)?)?,
                        is_dir,
                        PathOperation::ReadPgn,
                    )
                };
                let folder = register(&["folder"], &folder_path, true)?;
                let file = register(&["folder", "child.pgn"], &file_path, false)?;
                Ok::<_, Error>((folder, file))
            })
            .unwrap()
            .unwrap();
        let state = &fixture.state;
        let token = CancellationToken::new();
        assert_eq!(
            count_workspace_games(state, &file, &token).await.unwrap(),
            1
        );
        let _trash_item = trash_entry(
            &state.pgn_path_authority,
            &state.workspace_mutation,
            &fixture.workspace,
            &folder,
            &token,
        )
        .unwrap();
        assert!(matches!(
            count_workspace_games(state, &file, &token).await,
            Err(Error::FileTrashed)
        ));
        assert!(matches!(
            read_workspace_game(state, &file, 0, &token).await,
            Err(Error::FileTrashed)
        ));
        restore_entry(
            &state.pgn_path_authority,
            &state.workspace_mutation,
            &fixture.workspace,
            &folder,
            &token,
        )
        .unwrap();
        assert_eq!(
            count_workspace_games(state, &file, &token).await.unwrap(),
            1
        );
        assert!(
            read_workspace_game(state, &file, 0, &token)
                .await
                .unwrap()
                .present
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn trash_guard_preserves_genuine_stale_game_qualification() {
        use crate::{
            db::linked_collections::{qualify_source, tests::Fixture, CollectionStatus},
            file_workspace::WorkspaceFileType,
        };

        let fixture = Fixture::new();
        let file = fixture.create("games", "1. e4 *", WorkspaceFileType::Game);
        let collections = fixture.list();
        assert_eq!(collections.len(), 1);
        assert_eq!(collections[0].file, file);
        assert_eq!(collections[0].status, CollectionStatus::Ready);
        let token = CancellationToken::new();
        let original = read_workspace_game(&fixture.state, &file, 0, &token)
            .await
            .unwrap();
        assert!(original.linked.is_some());
        std::fs::write(fixture.path("games"), "1. d4 d5 2. c4 *").unwrap();
        let error = qualify_source(
            &fixture.state.pgn_path_authority,
            &file,
            0,
            &original.stamp,
            &original.revision,
            &token,
        )
        .unwrap_err();
        assert!(matches!(error, Error::StaleGame));
        assert_eq!(error.category(), crate::error::ErrorCategory::StaleGame);
        assert!(read_workspace_game(&fixture.state, &file, 0, &token)
            .await
            .unwrap()
            .linked
            .is_some());
    }

    #[tokio::test]
    async fn bounded_hook_only_waits_for_its_first_invocation() {
        let (hook, entered, release) = BoundedHook::new();
        let (first_done_tx, first_done_rx) = std::sync::mpsc::sync_channel(1);
        let first_hook = hook.clone();
        let first = std::thread::spawn(move || {
            first_hook.notify_and_wait();
            first_done_tx.send(()).expect("first invocation completed");
        });
        tokio::time::timeout(Duration::from_secs(2), entered)
            .await
            .expect("first invocation entry timeout")
            .expect("first invocation entered");

        let (later_done_tx, later_done_rx) = std::sync::mpsc::sync_channel(1);
        let later = std::thread::spawn(move || {
            hook.notify_and_wait();
            later_done_tx.send(()).expect("later invocation completed");
        });
        // A later invocation must finish while the first still owns the release handshake.
        let later_result = later_done_rx.recv_timeout(Duration::from_secs(2));
        let first_before_release = first_done_rx.try_recv();
        release.send(()).expect("release only the first invocation");
        first.join().expect("join first invocation");
        later.join().expect("join later invocation");

        later_result.expect("later invocation must not wait for another release");
        assert!(matches!(
            first_before_release,
            Err(std::sync::mpsc::TryRecvError::Empty)
        ));
        first_done_rx
            .recv_timeout(Duration::from_secs(2))
            .expect("first invocation finishes after its release");
    }

    #[tokio::test]
    async fn bounded_hook_release_survives_previous_five_second_bound() {
        let (hook, entered, release) = BoundedHook::new();
        let parked = std::thread::spawn(move || {
            hook.notify_and_wait();
        });
        tokio::time::timeout(Duration::from_secs(2), entered)
            .await
            .expect("parked invocation entry timeout")
            .expect("parked invocation entered");

        // Previous recv_timeout was 5 s; sleeping past it proves the hook is still
        // parked so the test, not the hook, decides when the operation resumes.
        const PREVIOUS_RELEASE_BOUND_PLUS_MARGIN: Duration = Duration::from_secs(6);
        tokio::time::sleep(PREVIOUS_RELEASE_BOUND_PLUS_MARGIN).await;

        assert!(
            release.send(()).is_ok(),
            "parked hook must still accept a release after the previous 5 s bound"
        );
        parked.join().expect("join parked invocation");
        assert!(BOUNDED_HOOK_RELEASE_TIMEOUT > Duration::from_secs(10));
    }

    fn resolved_for(
        directory: &tempfile::TempDir,
        path: &Path,
    ) -> crate::infra::path_authority::ResolvedPath {
        let mut authority = crate::infra::path_authority::PathAuthority::open(
            directory.path().join("registry.json"),
            vec![],
        )
        .expect("open path authority");
        let descriptor = authority
            .create_pgn_export_destination(path, "test PGN")
            .expect("register PGN");
        authority
            .resolve(
                descriptor.handle.path_ref(),
                crate::infra::path_authority::PathOperation::ReadPgn,
                &[],
            )
            .expect("resolve PGN")
    }

    fn snapshot_for(
        directory: &tempfile::TempDir,
        path: &Path,
    ) -> crate::infra::path_authority::PgnSnapshot {
        resolved_for(directory, path)
            .pgn_snapshot()
            .expect("snapshot PGN")
    }

    #[cfg(test)]
    fn rewrite_padded_pgn(path: &Path, attempts: &AtomicUsize) -> usize {
        let count = attempts.fetch_add(1, Ordering::SeqCst) + 1;
        std::fs::write(
            path,
            format!("[Event \"A\"]\n\n1. e4 *\n{}", " ".repeat(count)),
        )
        .expect("rewrite padded PGN");
        count
    }

    #[test]
    fn revision_matches_compares_size_mtime_and_ctime() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("revision-fields.pgn");
        std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
        let snapshot = snapshot_for(&directory, &path);
        let key = snapshot_key(&snapshot);
        assert!(revision_matches(&snapshot, &key).expect("matching revision"));

        let mut size_key = key.clone();
        size_key.revision.size += 1;
        let mut mtime_key = key.clone();
        mtime_key.revision.mtime_nanos += 1;
        let mut ctime_key = key.clone();
        ctime_key.revision.ctime_nanos += 1;
        for (field, changed_key) in [
            ("size", size_key),
            ("mtime", mtime_key),
            ("ctime", ctime_key),
        ] {
            assert!(
                !revision_matches(&snapshot, &changed_key).expect("compare revision field"),
                "a change to {field} alone must invalidate the revision"
            );
        }
    }

    async fn assert_read_rewrite(original: &[u8], rewritten: &[u8], page: bool) {
        assert_ne!(original.len(), rewritten.len());
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("read-revision.pgn");
        std::fs::write(&path, original).expect("write original PGN");
        let repository = PgnRepository::default();
        let resolved = resolved_for(&directory, &path);
        let identity = resolved.pgn_snapshot().expect("original snapshot").identity;
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_read_chunk_hook(Some(hook))
            .expect("read hook");
        let task = tokio::spawn(async move {
            let token = CancellationToken::new();
            if page {
                read_games_core(resolved, 0, 1, &token, &repository).await
            } else {
                read_game_core(resolved, 0, &token, &repository)
                    .await
                    .map(|game| vec![game])
            }
        });
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("read hook timeout")
            .expect("read hook entered");
        std::fs::write(&path, rewritten).expect("rewrite same inode");
        drop(release);
        let actual = task
            .await
            .expect("join read")
            .expect("read retries rewrite");
        let token = CancellationToken::new();
        let fresh_repository = PgnRepository::default();
        let expected = if page {
            read_games_core(
                resolved_for(&directory, &path),
                0,
                1,
                &token,
                &fresh_repository,
            )
            .await
            .expect("fresh page")
        } else {
            vec![read_game_core(
                resolved_for(&directory, &path),
                0,
                &token,
                &fresh_repository,
            )
            .await
            .expect("fresh game")]
        };
        assert_eq!(actual, expected);
        let snapshot = snapshot_for(&directory, &path);
        assert_eq!(snapshot.identity, identity);
        let ranges = scan_games(snapshot.file).expect("rewritten ranges");
        assert_eq!(ranges.len(), if page { 2 } else { 1 });
        let revision = file_revision_core(resolved_for(&directory, &path), &token)
            .await
            .expect("fresh revision");
        for (game, range) in actual.iter().zip(ranges) {
            assert!(game.present);
            assert_eq!(game.revision, revision);
            assert_eq!(
                game.pgn.as_bytes(),
                &rewritten[range.start as usize..range.end as usize]
            );
            assert_eq!(game.stamp, game_stamp(game.pgn.as_bytes()));
        }
    }

    #[tokio::test]
    async fn read_revision_retry_preserves_bom_and_page_bytes() {
        assert_read_rewrite(
            b"\xef\xbb\xbf[Event \"Old A\"]\n[Site \"Old\"]\n\n1. e4 *\n[Event \"Old B\"]\n\n1. d4 *\n",
            b"\xef\xbb\xbf[Event \"Rewritten first game\"]\n[Site \"New site\"]\n\n1. c4 e5 *\n[Event \"Rewritten second game\"]\n\n1. Nf3 d5 *\n",
            true,
        ).await;
    }

    #[tokio::test]
    async fn read_revision_retry_binds_single_game_stamp() {
        assert_read_rewrite(
            b"\xef\xbb\xbf[Event \"Old A\"]\n[Site \"Old\"]\n\n1. e4 *\n[Event \"Old B\"]\n\n1. d4 *\n",
            b"\xef\xbb\xbf[Event \"One rewritten game with padding\"]\n[Site \"New site\"]\n\n1. c4 e5 {padding to change the size of the file} *\n",
            false,
        ).await;
    }

    #[tokio::test]
    async fn read_revision_retry_discards_shortening_eof_error() {
        assert_read_rewrite(
            b"[Event \"Old first game with padding\"]\n\n1. e4 {old first padding} *\n[Event \"Old second game with padding\"]\n\n1. d4 {old second padding} *\n",
            b"[Event \"A\"]\n\n1. c4 *\n[Event \"B\"]\n\n1. Nf3 *\n",
            true,
        ).await;
    }

    async fn assert_read_retry_after_append(index: i32, appended: &'static str, expected: &str) {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("append-revision.pgn");
        let first = "[Event \"A\"]\n\n1. e4 *\n";
        std::fs::write(&path, first).expect("first game");
        let repository = PgnRepository::default();
        let attempts = Arc::new(AtomicUsize::new(0));
        let action_attempts = attempts.clone();
        let action_path = path.clone();
        repository
            .set_read_attempt_action(Some(Arc::new(move || {
                if action_attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                    std::fs::write(&action_path, format!("{first}{appended}"))
                        .expect("append in place");
                }
            })))
            .expect("attempt action");
        let token = CancellationToken::new();
        let game = read_game_core(resolved_for(&directory, &path), index, &token, &repository)
            .await
            .expect("selection retried after append");
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert!(game.present);
        assert_eq!(game.pgn, expected);
        assert_eq!(game.stamp, game_stamp(expected.as_bytes()));
        assert_eq!(
            game.revision,
            file_revision_core(resolved_for(&directory, &path), &token)
                .await
                .expect("revision")
        );
    }

    #[tokio::test]
    async fn read_revision_retry_reselects_missing_game() {
        let second = "[Event \"Appended\"]\n\n1. d4 *\n";
        assert_read_retry_after_append(1, second, second).await;
    }

    #[tokio::test]
    async fn read_revision_retry_discards_select_error() {
        assert_read_retry_after_append(
            2,
            "[Event \"Second\"]\n\n1. d4 *\n[Event \"Third\"]\n\n1. c4 *\n",
            "[Event \"Third\"]\n\n1. c4 *\n",
        )
        .await;
    }

    #[tokio::test]
    async fn read_revision_exhaustion_is_bounded() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("read-churn.pgn");
        std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
        let repository = PgnRepository::default();
        let attempts = Arc::new(AtomicUsize::new(0));
        let action_attempts = attempts.clone();
        let action_path = path.clone();
        repository
            .set_read_attempt_action(Some(Arc::new(move || {
                rewrite_padded_pgn(&action_path, &action_attempts);
            })))
            .expect("attempt action");
        let result = read_game_core(
            resolved_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &repository,
        )
        .await;
        assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
        assert_eq!(attempts.load(Ordering::SeqCst), MAX_REVISION_ATTEMPTS);
        assert!(repository.inner().expect("cache").cache.is_empty());
    }

    async fn assert_scan_rewrite(original: &[u8], rewritten: &[u8], expected_count: i32) {
        assert_ne!(original.len(), rewritten.len());
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("scan-revision.pgn");
        std::fs::write(&path, original).expect("original PGN");
        let repository = PgnRepository::default();
        let resolved = resolved_for(&directory, &path);
        let old_key = snapshot_key(&resolved.pgn_snapshot().expect("snapshot"));
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_scan_line_hook(Some(hook))
            .expect("scan hook");
        let task_repository = repository.clone();
        let task = tokio::spawn(async move {
            count_pgn_games_core(resolved, &CancellationToken::new(), &task_repository).await
        });
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("scan timeout")
            .expect("scan entered");
        std::fs::write(&path, rewritten).expect("rewrite during scan");
        drop(release);
        assert_eq!(
            task.await
                .expect("join scan")
                .expect("scan retries rewrite"),
            expected_count
        );
        assert!(repository.get(&old_key).expect("old cache key").is_none());
        let snapshot = snapshot_for(&directory, &path);
        assert_eq!(snapshot.identity, old_key.identity);
        assert!(repository
            .get(&snapshot_key(&snapshot))
            .expect("verified cache key")
            .is_some());
        assert_eq!(
            count_pgn_games_core_blocking(snapshot, &CancellationToken::new(), &repository)
                .expect("blocking count"),
            expected_count
        );
    }

    #[tokio::test]
    async fn scan_revision_retry_retains_only_verified_ranges() {
        assert_scan_rewrite(
            b"[Event \"Old\"]\n\n1. e4 *\n",
            b"[Event \"New A\"]\n\n1. c4 *\n[Event \"New B\"]\n\n1. d4 *\n",
            2,
        )
        .await;
    }

    #[tokio::test]
    async fn scan_revision_exhaustion_is_bounded_and_uncached() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("scan-churn.pgn");
        std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
        let repository = PgnRepository::default();
        let attempts = Arc::new(AtomicUsize::new(0));
        let action_attempts = attempts.clone();
        let action_path = path.clone();
        repository
            .set_scan_attempt_action(Some(Arc::new(move || {
                rewrite_padded_pgn(&action_path, &action_attempts);
            })))
            .expect("scan action");
        let result = count_pgn_games_core(
            resolved_for(&directory, &path),
            &CancellationToken::new(),
            &repository,
        )
        .await;
        assert!(matches!(result, Err(Error::StaleGame)), "{result:?}");
        assert_eq!(attempts.load(Ordering::SeqCst), MAX_REVISION_ATTEMPTS);
        assert!(repository.inner().expect("cache").cache.is_empty());
    }

    #[tokio::test]
    async fn revision_retry_cancellation_takes_precedence() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("cancel-retry.pgn");
        std::fs::write(&path, "[Event \"A\"]\n\n1. e4 *\n").expect("initial PGN");
        let repository = PgnRepository::default();
        let token = CancellationToken::new();
        let action_token = token.clone();
        let attempts = Arc::new(AtomicUsize::new(0));
        let action_attempts = attempts.clone();
        let action_path = path.clone();
        repository
            .set_read_attempt_action(Some(Arc::new(move || {
                let count = rewrite_padded_pgn(&action_path, &action_attempts);
                if count == 2 {
                    action_token.cancel();
                }
            })))
            .expect("attempt action");
        let result = read_game_core(resolved_for(&directory, &path), 0, &token, &repository).await;
        assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn scan_revision_retry_discards_torn_scan_error() {
        // The first old line consumes the entire BufReader buffer. The rewrite places a `{` inside
        // a tag value right at that boundary, so the resumed scan starts mid-line, reads an
        // unclosed brace comment and fails; the retry reads the whole valid file. (A non-UTF-8
        // byte no longer fails a scan, d-20261203-14.)
        let original = format!(
            "[Event \"{}\"]\n\n1. e4 *\n[Event \"B\"]\n\n1. d4 *\n",
            "x".repeat(8181)
        );
        assert_eq!(original.find('\n').expect("first newline") + 1, 8192);
        let rewritten = format!("[Event \"{}{{\"]\n\n1. c4 *\n", "y".repeat(8184));
        assert_eq!(rewritten.as_bytes()[8192], b'{');
        assert_scan_rewrite(original.as_bytes(), rewritten.as_bytes(), 1).await;
    }

    fn with_line_ending(value: &str, line_ending: &str) -> Vec<u8> {
        value.replace('\n', line_ending).into_bytes()
    }

    fn for_each_scan_variant(mut assertion: impl FnMut(&str, &[u8])) {
        for line_ending in ["\n", "\r\n"] {
            for bom in [b"".as_slice(), b"\xef\xbb\xbf".as_slice()] {
                assertion(line_ending, bom);
            }
        }
    }

    fn assert_scan_variants(leading: &str, expected_games: &[&str]) {
        assert_scan_fixture_variants(leading, expected_games, |_, _| {});
    }

    fn assert_scan_fixture_variants(
        leading: &str,
        expected_games: &[&str],
        mut assertion: impl FnMut(&[u8], &[GameRange]),
    ) {
        for_each_scan_variant(|line_ending, bom| {
            let leading = with_line_ending(leading, line_ending);
            let expected_games: Vec<Vec<u8>> = expected_games
                .iter()
                .map(|game| with_line_ending(game, line_ending))
                .collect();
            let mut data = bom.to_vec();
            data.extend_from_slice(&leading);
            for game in &expected_games {
                data.extend_from_slice(game);
            }

            let ranges = scan_games(Cursor::new(&data)).expect("scan PGN fixture");
            assert_eq!(ranges.len(), expected_games.len());
            let mut expected_start = (bom.len() + leading.len()) as u64;
            for (range, expected_game) in ranges.iter().zip(&expected_games) {
                let expected_end = expected_start + expected_game.len() as u64;
                assert_eq!(range.start, expected_start);
                assert_eq!(range.end, expected_end);
                assert_eq!(
                    &data[range.start as usize..range.end as usize],
                    expected_game
                );
                expected_start = expected_end;
            }
            assertion(&data, &ranges);
        });
    }

    fn assert_invalid_scan_variants(data: &str) {
        for_each_scan_variant(|line_ending, bom| {
            let data = with_line_ending(data, line_ending);
            let mut fixture = bom.to_vec();
            fixture.extend_from_slice(&data);
            assert_eq!(
                scan_games(Cursor::new(fixture))
                    .expect_err("unterminated comment must fail")
                    .kind(),
                io::ErrorKind::InvalidData
            );
        });
    }

    fn writable_for(
        directory: &tempfile::TempDir,
        path: &Path,
    ) -> crate::infra::path_authority::ResolvedPath {
        let mut authority = crate::infra::path_authority::PathAuthority::open(
            directory.path().join("registry.json"),
            vec![],
        )
        .expect("open path authority");
        let descriptor = authority
            .create_pgn_export_destination(path, "test PGN")
            .expect("register PGN");
        authority
            .resolve(
                descriptor.handle.path_ref(),
                crate::infra::path_authority::PathOperation::WritePgn,
                &[],
            )
            .expect("resolve writable PGN")
    }

    fn poisoned_pgn_repository() -> PgnRepository {
        let repository = PgnRepository::default();
        let inner = Arc::clone(&repository.inner);
        let poisoner = std::thread::spawn(move || {
            let _guard = inner.lock().expect("repository lock");
            panic!("poison the PGN repository lock");
        });
        assert!(poisoner.join().is_err());
        assert!(repository.inner.is_poisoned());
        repository
    }

    #[test]
    fn pgn_edit_lock_registry_refuses_file_admission_after_poison() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("poisoned-admission.pgn");
        std::fs::write(&path, "[Event \"Lock fixture\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let identity = snapshot_for(&directory, &path).identity;
        let repository = poisoned_pgn_repository();

        let error = repository
            .edit_lock(identity)
            .err()
            .expect("poisoned repository must refuse file admission");
        assert!(
            matches!(&error, Error::Conflict(message) if message == "PGN repository lock was poisoned"),
            "unexpected error: {error:?}"
        );
    }

    #[test]
    fn pgn_edit_lock_registry_refuses_collection_admission_after_poison() {
        let repository = poisoned_pgn_repository();

        let error = repository
            .collection_edit_lock(uuid::Uuid::nil())
            .err()
            .expect("poisoned repository must refuse collection admission");
        assert!(
            matches!(&error, Error::Conflict(message) if message == "PGN repository lock was poisoned"),
            "unexpected error: {error:?}"
        );
    }

    #[test]
    fn pgn_edit_lock_registry_preserves_identity_and_key_domains_across_clones() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let first_path = directory.path().join("first.pgn");
        let second_path = directory.path().join("second.pgn");
        for path in [&first_path, &second_path] {
            std::fs::write(path, "[Event \"Lock fixture\"]\n\n1. e4 *\n")
                .expect("write PGN fixture");
        }
        let first = writable_for(&directory, &first_path)
            .pgn_snapshot()
            .expect("first snapshot")
            .identity;
        let second = writable_for(&directory, &second_path)
            .pgn_snapshot()
            .expect("second snapshot")
            .identity;
        assert_ne!(first, second);

        let repository = PgnRepository::default();
        let cloned = repository.clone();
        let file = repository.edit_lock(first.clone()).expect("file lock");
        let file_guard = file.try_lock().expect("hold first file");
        let same_file = cloned.edit_lock(first).expect("same file lock");
        assert!(same_file.try_lock().is_err());
        let other_file = cloned.edit_lock(second).expect("other file lock");
        let other_file_guard = other_file.try_lock().expect("distinct snapshot progresses");

        let collection = repository
            .collection_edit_lock(uuid::Uuid::nil())
            .expect("collection lock");
        let collection_guard = collection
            .try_lock()
            .expect("collection progresses while file locks are held");
        let same_collection = cloned
            .collection_edit_lock(uuid::Uuid::nil())
            .expect("same collection lock");
        assert!(same_collection.try_lock().is_err());
        assert!(same_file.try_lock().is_err());
        let other_collection = cloned
            .collection_edit_lock(uuid::Uuid::from_u128(1))
            .expect("other collection lock");
        let other_collection_guard = other_collection
            .try_lock()
            .expect("distinct collection progresses");
        assert_eq!(
            repository.retained_edit_lock_count().expect("lock count"),
            4
        );

        drop((
            file_guard,
            other_file_guard,
            collection_guard,
            other_collection_guard,
        ));
        drop((
            file,
            same_file,
            other_file,
            collection,
            same_collection,
            other_collection,
        ));
        assert_eq!(
            cloned.retained_edit_lock_count().expect("final lock count"),
            0
        );
    }

    #[tokio::test]
    async fn pgn_edit_lock_registry_cancelled_waiter_preserves_surviving_owner() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("cancelled-waiter.pgn");
        std::fs::write(&path, "[Event \"Lock fixture\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let identity = writable_for(&directory, &path)
            .pgn_snapshot()
            .expect("snapshot")
            .identity;
        let repository = PgnRepository::default();
        let owner = repository.edit_lock(identity.clone()).expect("owner lock");
        let held = owner.try_lock().expect("hold owner lock");
        let waiter_repository = repository.clone();
        let waiter_identity = identity.clone();
        let (waiting_tx, waiting_rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let waiter = waiter_repository
                .edit_lock(waiter_identity)
                .expect("waiter lock");
            let mut waiting = Box::pin(waiter.lock());
            assert!(futures_util::poll!(&mut waiting).is_pending());
            waiting_tx.send(()).expect("report polled waiter");
            let _guard = waiting.await;
        });
        tokio::time::timeout(Duration::from_secs(5), waiting_rx)
            .await
            .expect("waiter poll timeout")
            .expect("waiter is queued");
        task.abort();
        let error = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("waiter cancellation timeout")
            .expect_err("waiting task must cancel");
        assert!(error.is_cancelled());

        let fresh = repository.edit_lock(identity).expect("fresh owner lock");
        assert!(fresh.try_lock().is_err());
        assert_eq!(
            repository.retained_edit_lock_count().expect("lock count"),
            1
        );
        drop(held);
        let fresh_guard = fresh.try_lock().expect("surviving owner progresses");
        assert!(owner.try_lock().is_err());
        drop(fresh_guard);
        drop((owner, fresh));
        assert_eq!(
            repository
                .retained_edit_lock_count()
                .expect("final lock count"),
            0
        );
    }

    #[tokio::test]
    async fn pgn_edit_lock_registry_cancelled_holder_preserves_surviving_owner() {
        let repository = PgnRepository::default();
        let collection = uuid::Uuid::nil();
        let survivor = repository
            .collection_edit_lock(collection)
            .expect("surviving collection lock");
        let holder_repository = repository.clone();
        let (held_tx, held_rx) = tokio::sync::oneshot::channel();
        let task = tokio::spawn(async move {
            let holder = holder_repository
                .collection_edit_lock(collection)
                .expect("holder collection lock");
            let guard = holder.lock().await;
            held_tx.send(()).expect("report held guard");
            std::future::pending::<()>().await;
            drop(guard);
        });
        tokio::time::timeout(Duration::from_secs(5), held_rx)
            .await
            .expect("holder acquisition timeout")
            .expect("holder owns guard");
        assert!(survivor.try_lock().is_err());
        let mut waiting = Box::pin(survivor.lock());
        assert!(futures_util::poll!(&mut waiting).is_pending());
        task.abort();
        let error = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("holder cancellation timeout")
            .expect_err("holding task must cancel");
        assert!(error.is_cancelled());
        let surviving_guard = tokio::time::timeout(Duration::from_secs(5), waiting.as_mut())
            .await
            .expect("surviving owner must progress after holder cancellation");
        let fresh = repository
            .collection_edit_lock(collection)
            .expect("fresh collection lock");
        assert!(fresh.try_lock().is_err());
        assert_eq!(
            repository.retained_edit_lock_count().expect("lock count"),
            1
        );
        drop(surviving_guard);
        drop(waiting);
        drop((survivor, fresh));
        assert_eq!(
            repository
                .retained_edit_lock_count()
                .expect("final lock count"),
            0
        );
    }

    #[test]
    fn pgn_edit_lock_registry_distinct_key_burst_returns_to_zero() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let repository = PgnRepository::default();
        let cloned = repository.clone();
        let mut locks = Vec::new();
        for index in 0..16 {
            let path = directory.path().join(format!("history-{index}.pgn"));
            std::fs::write(&path, "[Event \"Lock fixture\"]\n\n1. e4 *\n")
                .expect("write PGN fixture");
            let identity = writable_for(&directory, &path)
                .pgn_snapshot()
                .expect("snapshot")
                .identity;
            locks.push(repository.edit_lock(identity).expect("file lock"));
            locks.push(
                cloned
                    .collection_edit_lock(uuid::Uuid::from_u128(index))
                    .expect("collection lock"),
            );
        }
        let guards: Vec<_> = locks
            .iter()
            .map(|lock| lock.try_lock().expect("distinct key progresses"))
            .collect();
        assert_eq!(
            repository
                .retained_edit_lock_count()
                .expect("burst lock count"),
            32
        );
        drop(guards);
        drop(locks);
        assert_eq!(
            cloned.retained_edit_lock_count().expect("final lock count"),
            0
        );
    }

    #[tokio::test]
    async fn practice_file_lock_leases_reclaim_holders_waiters_errors_and_unused_keys() {
        let repository = PgnRepository::default();
        let held_lease = repository.practice_edit_lock("file".into()).unwrap();
        let held = held_lease.lock().await;
        let waiter = repository.practice_edit_lock("file".into()).unwrap();
        let mut waiting = Box::pin(waiter.lock());
        assert!(futures_util::poll!(&mut waiting).is_pending());
        assert_eq!(repository.retained_edit_lock_count().unwrap(), 1);
        // Dropping a cancelled wait releases its lease without disturbing the holder.
        drop(waiting);
        drop(waiter);
        let unused = repository.practice_edit_lock("unused".into()).unwrap();
        assert_eq!(repository.retained_edit_lock_count().unwrap(), 2);
        drop(unused);
        assert_eq!(repository.retained_edit_lock_count().unwrap(), 1);
        drop(held);
        drop(held_lease);
        assert_eq!(repository.retained_edit_lock_count().unwrap(), 0);

        let failed = async {
            let lease = repository.practice_edit_lock("error".into())?;
            let _guard = lease.lock().await;
            Err::<(), Error>(Error::Cancellation)
        }
        .await;
        assert!(failed.is_err());
        assert_eq!(repository.retained_edit_lock_count().unwrap(), 0);
        let burst = (0..32)
            .map(|index| {
                repository
                    .practice_edit_lock(format!("file-{index}"))
                    .unwrap()
            })
            .collect::<Vec<_>>();
        assert_eq!(repository.retained_edit_lock_count().unwrap(), burst.len());
        drop(burst);
        assert_eq!(repository.retained_edit_lock_count().unwrap(), 0);
    }

    async fn delete_with_snapshot(
        directory: &tempfile::TempDir,
        path: &Path,
        n: i32,
        selected: StampedGame,
    ) -> Result<(), Error> {
        let app = mock_app();
        let state = app.state::<AppState>();
        let lease = state.operations.accept("delete_game")?;
        delete_game_core(
            lease,
            writable_for(directory, path),
            n,
            selected.stamp,
            selected.revision,
            state.pgn_repository.clone(),
            None,
        )
        .await
    }

    fn promote_pgn_file(
        authority: &mut crate::infra::path_authority::PathAuthority,
        path: &Path,
    ) -> crate::infra::path_authority::FileWorkspaceHandle {
        use crate::infra::path_authority::{PathClass, PathOperation};

        let operations = vec![PathOperation::ReadPgn, PathOperation::WritePgn];
        let grant = authority
            .grant_dialog_operations(
                path,
                "picked PGN",
                PathClass::BoundedDialogGrant,
                operations.clone(),
                Duration::from_secs(60),
                1,
            )
            .expect("grant picked PGN");
        let committed = authority
            .promote_dialog(&grant, PathClass::PersistentFile, "picked PGN", operations)
            .expect("promote picked PGN");
        crate::infra::path_authority::FileWorkspaceHandle::new(committed.id)
    }

    #[cfg(unix)]
    fn promote_pgn_workspace(
        authority: &mut crate::infra::path_authority::PathAuthority,
        path: &Path,
    ) -> crate::infra::path_authority::FileWorkspaceHandle {
        use crate::infra::path_authority::{PathClass, PathOperation};

        let operations = vec![PathOperation::ReadPgn, PathOperation::WritePgn];
        let grant = authority
            .grant_dialog_operations(
                path,
                "PGN workspace",
                PathClass::BoundedDialogGrant,
                operations.clone(),
                Duration::from_secs(60),
                1,
            )
            .expect("grant PGN workspace");
        let committed = authority
            .promote_dialog(
                &grant,
                PathClass::PersistentCustomRoot,
                "PGN workspace",
                operations,
            )
            .expect("promote PGN workspace");
        crate::infra::path_authority::FileWorkspaceHandle::new(committed.id)
    }

    #[cfg(unix)]
    fn listed_workspace_file(
        authority: &crate::infra::path_authority::SharedPathAuthority,
        workspace: &crate::infra::path_authority::FileWorkspaceHandle,
        name: &str,
    ) -> crate::infra::path_authority::FileWorkspaceHandle {
        fn search(
            entries: &[crate::file_workspace::WorkspaceEntry],
            name: &str,
        ) -> Option<crate::infra::path_authority::FileWorkspaceHandle> {
            for entry in entries {
                if entry.name == name {
                    return Some(entry.handle.clone());
                }
                if let Some(found) = search(&entry.children, name) {
                    return Some(found);
                }
            }
            None
        }
        let listing = crate::file_workspace::collect_tree_entries(
            authority,
            workspace,
            &CancellationToken::new(),
        )
        .expect("workspace listing")
        .0;
        search(&listing.entries, name).expect("listed file")
    }

    #[cfg(unix)]
    fn fs_identity(path: &Path) -> (u64, u64) {
        use std::os::unix::fs::MetadataExt;

        let metadata = std::fs::metadata(path).expect("stat PGN fixture");
        (metadata.dev(), metadata.ino())
    }

    #[cfg(unix)]
    fn registry_identity(
        registry_path: &Path,
        id: &crate::infra::path_authority::PathRef,
    ) -> (u64, u64) {
        let bytes = std::fs::read(registry_path).expect("read path registry");
        let registry: serde_json::Value =
            serde_json::from_slice(&bytes).expect("decode path registry");
        let entries = registry
            .get("entries")
            .and_then(serde_json::Value::as_array)
            .expect("registry entries");
        let entry = entries
            .iter()
            .find(|entry| {
                entry
                    .get("id")
                    .and_then(|id| id.get("id"))
                    .and_then(serde_json::Value::as_str)
                    == Some(id.id.as_str())
            })
            .expect("capability registry entry");
        let identity = entry.get("identity").expect("stored identity");
        (
            identity
                .get("a")
                .and_then(serde_json::Value::as_u64)
                .expect("stored device identity"),
            identity
                .get("b")
                .and_then(serde_json::Value::as_u64)
                .expect("stored inode identity"),
        )
    }

    #[cfg(unix)]
    async fn write_through_capability(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &crate::infra::path_authority::FileWorkspaceHandle,
        n: i32,
        pgn: String,
    ) -> Result<WriteStamp, Error> {
        let (lease, resolved, readback_path, repository, rebind) = {
            let state = app.state::<AppState>();
            let lease = state.operations.accept("write_game")?;
            let resolved = resolve_pgn(
                &state,
                handle,
                crate::infra::path_authority::PathOperation::WritePgn,
            )?;
            let readback_path = resolve_pgn(
                &state,
                handle,
                crate::infra::path_authority::PathOperation::ReadPgn,
            )?;
            let repository = state.pgn_repository.clone();
            let rebind = PgnCapabilityRebind {
                authority: state.pgn_path_authority.clone(),
                path_ref: handle.path_ref().clone(),
                binding: None,
            };
            (lease, resolved, readback_path, repository, rebind)
        };
        let current =
            read_game_core(readback_path, n, &CancellationToken::new(), &repository).await?;
        write_game_core(
            lease,
            resolved,
            n,
            pgn,
            WriteExpectation::Game {
                stamp: current.stamp,
            },
            repository,
            Some(rebind),
        )
        .await
    }

    #[cfg(unix)]
    async fn append_through_capability(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &crate::infra::path_authority::FileWorkspaceHandle,
        n: i32,
        pgn: String,
    ) -> Result<WriteStamp, Error> {
        let (lease, resolved, repository, rebind) = {
            let state = app.state::<AppState>();
            let lease = state.operations.accept("write_game")?;
            let resolved = resolve_pgn(
                &state,
                handle,
                crate::infra::path_authority::PathOperation::WritePgn,
            )?;
            let repository = state.pgn_repository.clone();
            let rebind = PgnCapabilityRebind {
                authority: state.pgn_path_authority.clone(),
                path_ref: handle.path_ref().clone(),
                binding: None,
            };
            (lease, resolved, repository, rebind)
        };
        write_game_core(
            lease,
            resolved,
            n,
            pgn,
            WriteExpectation::Append,
            repository,
            Some(rebind),
        )
        .await
    }

    #[cfg(unix)]
    async fn delete_through_capability(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &crate::infra::path_authority::FileWorkspaceHandle,
        n: i32,
        expected_stamp: String,
        expected_revision: String,
    ) -> Result<(), Error> {
        let (lease, resolved, repository, rebind) = {
            let state = app.state::<AppState>();
            let lease = state.operations.accept("delete_game")?;
            let resolved = resolve_pgn(
                &state,
                handle,
                crate::infra::path_authority::PathOperation::WritePgn,
            )?;
            let repository = state.pgn_repository.clone();
            let rebind = PgnCapabilityRebind {
                authority: state.pgn_path_authority.clone(),
                path_ref: handle.path_ref().clone(),
                binding: None,
            };
            (lease, resolved, repository, rebind)
        };
        delete_game_core(
            lease,
            resolved,
            n,
            expected_stamp,
            expected_revision,
            repository,
            Some(rebind),
        )
        .await
    }

    #[test]
    #[cfg(unix)]
    fn edit_existing_file_sync_cancellation_preserves_original_pgn() {
        use crate::infra::fs::{
            install_test_atomic_file_injector, AtomicFileFaultPoint, CancelAtomicFileAt,
        };

        let directory = tempfile::tempdir().expect("PGN directory");
        let path = directory.path().join("games.pgn");
        let original = b"[Event \"before\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).expect("PGN");
        let mut resolved = writable_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot");
        let key = snapshot_key(&snapshot);
        let range = GameRange {
            start: 0,
            end: snapshot.revision.size,
        };
        let cancellation = CancellationToken::new();
        let injector = install_test_atomic_file_injector(std::sync::Arc::new(CancelAtomicFileAt {
            cancel_at: AtomicFileFaultPoint::FileSync,
            fail_at: None,
            cancellation: cancellation.clone(),
        }));
        let result = edit_existing(
            &mut resolved,
            key,
            snapshot,
            range,
            Some(PgnReplacement::Bytes(
                b"[Event \"after\"]\n\n1. d4 *\n".to_vec(),
            )),
            None,
            &cancellation,
        );
        drop(injector);
        assert!(cancellation.is_cancelled());
        assert!(matches!(result, Err(Error::Cancellation)), "{result:?}");
        assert_eq!(std::fs::read(&path).expect("original PGN"), original);
    }

    #[test]
    fn edit_existing_keeps_the_replacement_and_reports_uncertain_pgn_edit() {
        let directory = tempfile::tempdir().expect("PGN directory");
        let path = directory.path().join("games.pgn");
        std::fs::write(&path, "[Event \"before\"]\n\n1. e4 *\n").expect("PGN");
        let mut resolved = writable_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot");
        let key = snapshot_key(&snapshot);
        let range = GameRange {
            start: 0,
            end: snapshot.revision.size,
        };
        crate::infra::fs::set_test_atomic_file_injector(Some(std::sync::Arc::new(
            crate::infra::fs::ParentSyncFault("uncertain"),
        )));
        let result = edit_existing(
            &mut resolved,
            key,
            snapshot,
            range,
            Some(PgnReplacement::Bytes(
                b"[Event \"after\"]\n\n1. d4 *\n".to_vec(),
            )),
            None,
            &CancellationToken::new(),
        );
        crate::infra::fs::set_test_atomic_file_injector(None);
        assert!(matches!(
            crate::infra::fs::require_durable(
                result.expect("atomic replacement installed").0.outcome,
                crate::error::DurabilityStage::PgnEdit,
            ),
            Err(Error::CommittedDurabilityUncertain(
                crate::error::DurabilityStage::PgnEdit
            ))
        ));
        assert_eq!(
            std::fs::read_to_string(&path).expect("edited PGN"),
            "[Event \"after\"]\n\n1. d4 *\n"
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn persistent_file_capability_survives_own_replacements_and_registry_reload() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("picked.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(
            &path,
            "[Event \"First\"]\n\n1. e4 *\n\n[Event \"Second\"]\n\n1. d4 *\n",
        )
        .expect("write PGN fixture");
        let mut authority =
            PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let authority_arc = {
            let state = app.state::<AppState>();
            let authority_arc = state.pgn_path_authority.clone();
            authority_arc.install(authority).unwrap();
            authority_arc
        };

        let original_identity = fs_identity(&path);
        write_through_capability(
            &app,
            &handle,
            0,
            "[Event \"First write\"]\n\n1. d4 *\n".into(),
        )
        .await
        .expect("first capability write");
        let first_identity = fs_identity(&path);
        assert_ne!(first_identity, original_identity);
        assert_eq!(
            registry_identity(&registry, handle.path_ref()),
            first_identity
        );

        write_through_capability(
            &app,
            &handle,
            0,
            "[Event \"Second write\"]\n\n1. c4 *\n".into(),
        )
        .await
        .expect("second capability write");
        let second_identity = fs_identity(&path);
        assert_ne!(second_identity, first_identity);
        assert_eq!(
            registry_identity(&registry, handle.path_ref()),
            second_identity
        );

        let current = {
            let state = app.state::<AppState>();
            read_game_core(
                resolve_pgn(&state, &handle, PathOperation::ReadPgn).expect("resolve game"),
                0,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .expect("read current game before delete")
        };
        delete_through_capability(&app, &handle, 0, current.stamp, current.revision)
            .await
            .expect("capability delete");
        let deleted_identity = fs_identity(&path);
        assert_ne!(deleted_identity, second_identity);
        assert_eq!(
            registry_identity(&registry, handle.path_ref()),
            deleted_identity
        );

        let reloaded =
            PathAuthority::open(registry.clone(), vec![]).expect("reload path authority");
        authority_arc.install(reloaded).unwrap();
        let (resolved, repository) = {
            let state = app.state::<AppState>();
            let resolved = resolve_pgn(&state, &handle, PathOperation::ReadPgn)
                .expect("resolve capability after reload");
            (resolved, state.pgn_repository.clone())
        };
        let games = read_games_core(resolved, 0, 0, &CancellationToken::new(), &repository)
            .await
            .expect("read games after reload");
        assert_eq!(games.len(), 1);
        assert!(games[0].pgn.contains("[Event \"Second\"]"));
        assert_eq!(
            registry_identity(&registry, handle.path_ref()),
            deleted_identity
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_rebind_failure_after_the_replacement_reports_a_committed_write() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("picked.pgn");
        let registry_directory = directory.path().join("registry");
        std::fs::create_dir(&registry_directory).expect("registry directory");
        let registry = registry_directory.join("registry.json");
        std::fs::write(&path, "[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let mut authority =
            PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        app.state::<AppState>()
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
        // The registry cannot be replaced any more, so the rebind that follows the PGN
        // replacement fails with a raw NotFound after the game is already on disk.
        std::fs::remove_dir_all(&registry_directory).expect("remove registry directory");

        let error =
            write_through_capability(&app, &handle, 0, "[Event \"After\"]\n\n1. d4 *\n".into())
                .await
                .expect_err("the rebind cannot be persisted");

        assert!(
            matches!(
                error,
                Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::PgnCapabilityRebind
                )
            ),
            "unexpected error: {error:?}"
        );
        assert_eq!(error.category(), crate::error::ErrorCategory::Durability);
        assert_eq!(
            std::fs::read_to_string(&path).expect("replaced PGN"),
            "[Event \"After\"]\n\n1. d4 *\n"
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn external_rename_replace_between_persistent_file_writes_stays_conflict() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("picked.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, "[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let mut authority =
            PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        {
            let state = app.state::<AppState>();
            state
                .pgn_path_authority
                .install(authority)
                .expect("path authority lock");
        }

        write_through_capability(
            &app,
            &handle,
            0,
            "[Event \"App write\"]\n\n1. d4 *\n".into(),
        )
        .await
        .expect("first capability write");
        let stored_identity = registry_identity(&registry, handle.path_ref());

        let external = directory.path().join("external.pgn");
        std::fs::write(&external, "[Event \"External\"]\n\n1. c4 *\n")
            .expect("write external replacement");
        std::fs::rename(&external, &path).expect("replace PGN from another writer");
        assert_ne!(fs_identity(&path), stored_identity);

        assert!(matches!(
            write_through_capability(
                &app,
                &handle,
                0,
                "[Event \"Must not commit\"]\n\n1. Nf3 *\n".into(),
            )
            .await,
            Err(Error::Conflict(_))
        ));
        assert_eq!(
            registry_identity(&registry, handle.path_ref()),
            stored_identity
        );
        assert!(std::fs::read_to_string(&path)
            .expect("read external PGN")
            .contains("[Event \"External\"]"));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn pgn_write_rebind_does_not_change_directory_rooted_workspace_handle() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        use std::ffi::OsString;

        let directory = tempfile::tempdir().expect("temporary directory");
        let workspace_path = directory.path().join("workspace");
        std::fs::create_dir(&workspace_path).expect("create workspace");
        let path = workspace_path.join("study.pgn");
        std::fs::write(&path, "[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let registry = directory.path().join("registry.json");
        let mut authority =
            PathAuthority::open(registry.clone(), vec![]).expect("open path authority");
        let workspace = promote_pgn_workspace(&mut authority, &workspace_path);
        let child = authority
            .register_workspace_child_observed(
                &workspace,
                &[OsString::from("study.pgn")],
                "study.pgn",
                fs_identity(&path),
                false,
                PathOperation::WritePgn,
            )
            .expect("register workspace PGN");
        let parent = crate::infra::fs::open_parent_no_follow(&path).expect("PGN parent descriptor");
        let parent_identity = crate::infra::path_authority::opened_file_identity(&parent)
            .expect("parent descriptor identity");
        assert_eq!(
            authority.parent_identity_for_test(child.path_ref()),
            Some(parent_identity)
        );
        assert!(authority
            .resolve(child.path_ref(), PathOperation::ReadPgn, &[])
            .is_ok());
        let root_identity = fs_identity(&workspace_path);
        assert_eq!(
            registry_identity(&registry, workspace.path_ref()),
            root_identity
        );

        let app = mock_app();
        let authority_arc = {
            let state = app.state::<AppState>();
            let authority_arc = state.pgn_path_authority.clone();
            authority_arc.install(authority).unwrap();
            authority_arc
        };
        write_through_capability(&app, &child, 0, "[Event \"After\"]\n\n1. d4 *\n".into())
            .await
            .expect("write workspace PGN");

        assert_eq!(fs_identity(&workspace_path), root_identity);
        {
            let mut authority = authority_arc
                .raw_for_test()
                .lock()
                .expect("path authority lock");
            let authority = authority.as_mut().expect("path authority");
            assert_eq!(
                authority.parent_identity_for_test(child.path_ref()),
                Some(parent_identity),
                "atomic PGN replacement must preserve the bound parent identity"
            );
            assert!(authority
                .resolve(child.path_ref(), PathOperation::ReadPgn, &[])
                .is_ok());
        }
        assert_eq!(
            registry_identity(&registry, workspace.path_ref()),
            root_identity
        );
        let resolved_root = authority_arc
            .raw_for_test()
            .lock()
            .expect("path authority lock")
            .as_mut()
            .expect("path authority initialized")
            .workspace_root(&workspace, PathOperation::ReadPgn)
            .expect("resolve unchanged workspace root");
        assert_eq!(resolved_root, workspace_path);
        assert_eq!(
            registry_identity(&registry, child.path_ref()),
            fs_identity(&path)
        );
    }

    fn key_with_size(key: &CacheKey, size: u64) -> CacheKey {
        CacheKey {
            identity: key.identity.clone(),
            revision: FileRevision {
                size,
                mtime_nanos: key.revision.mtime_nanos,
                ctime_nanos: key.revision.ctime_nanos,
            },
        }
    }

    fn mock_app() -> tauri::AppHandle<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(AppState::default());
        app.handle().clone()
    }

    #[cfg(unix)]
    async fn file_revision_through_capability(
        app: &tauri::AppHandle<tauri::test::MockRuntime>,
        handle: &crate::infra::path_authority::FileWorkspaceHandle,
    ) -> Result<String, Error> {
        let resolved = {
            let state = app.state::<AppState>();
            resolve_pgn(
                &state,
                handle,
                crate::infra::path_authority::PathOperation::ReadPgn,
            )?
        };
        file_revision_core(resolved, &CancellationToken::new()).await
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn file_revision_tracks_external_and_app_writes_through_a_persistent_handle() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("revision.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, "[Event \"Initial\"]\n\n1. e4 *\n").expect("initial PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("path authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        {
            let state = app.state::<AppState>();
            state
                .pgn_path_authority
                .install(authority)
                .expect("path authority lock");
        }

        let initial = file_revision_through_capability(&app, &handle)
            .await
            .expect("initial revision");
        std::fs::write(&path, "[Event \"External\"]\n\n1. d4 d5 *\n")
            .expect("external in-place write");
        let external = file_revision_through_capability(&app, &handle)
            .await
            .expect("revision after external write");
        assert_ne!(external, initial);

        write_through_capability(
            &app,
            &handle,
            0,
            "[Event \"Application\"]\n\n1. c4 e5 *\n".into(),
        )
        .await
        .expect("application write");
        let application = file_revision_through_capability(&app, &handle)
            .await
            .expect("revision after application write");
        assert_ne!(application, external);

        let (resolved, repository) = {
            let state = app.state::<AppState>();
            (
                resolve_pgn(
                    &state,
                    &handle,
                    crate::infra::path_authority::PathOperation::ReadPgn,
                )
                .expect("persistent handle remains usable"),
                state.pgn_repository.clone(),
            )
        };
        let games = read_games_core(resolved, 0, 0, &CancellationToken::new(), &repository)
            .await
            .expect("read through rebound persistent handle");
        assert_eq!(games.len(), 1);
        assert!(games[0].pgn.contains("[Event \"Application\"]"));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn file_revision_reports_delete_and_external_rename_replace_categories() {
        use crate::{error::ErrorCategory, infra::path_authority::PathAuthority};

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("deleted.pgn");
        let registry = directory.path().join("deleted-registry.json");
        std::fs::write(&path, "[Event \"Delete\"]\n\n1. e4 *\n").expect("initial PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("path authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        {
            let state = app.state::<AppState>();
            state
                .pgn_path_authority
                .install(authority)
                .expect("path authority lock");
        }
        file_revision_through_capability(&app, &handle)
            .await
            .expect("initial revision");
        std::fs::remove_file(&path).expect("delete PGN");
        let deleted = file_revision_through_capability(&app, &handle)
            .await
            .expect_err("deleted file must reject revision");
        assert_eq!(deleted.category(), ErrorCategory::MissingResource);

        let replace_dir = tempfile::tempdir().expect("replacement directory");
        let replaced_path = replace_dir.path().join("replaced.pgn");
        let replace_registry = replace_dir.path().join("replace-registry.json");
        std::fs::write(&replaced_path, "[Event \"Before\"]\n\n1. e4 *\n")
            .expect("initial replacement PGN");
        let mut replace_authority =
            PathAuthority::open(replace_registry, vec![]).expect("replace path authority");
        let replace_handle = promote_pgn_file(&mut replace_authority, &replaced_path);
        let replace_app = mock_app();
        {
            let state = replace_app.state::<AppState>();
            state
                .pgn_path_authority
                .install(replace_authority)
                .expect("path authority lock");
        }
        file_revision_through_capability(&replace_app, &replace_handle)
            .await
            .expect("initial revision before replacement");
        let sibling = replace_dir.path().join("replacement.pgn");
        std::fs::write(&sibling, "[Event \"After\"]\n\n1. d4 *\n").expect("replacement PGN");
        std::fs::rename(&sibling, &replaced_path).expect("rename replacement over PGN");
        let replaced = file_revision_through_capability(&replace_app, &replace_handle)
            .await
            .expect_err("replaced file identity must reject revision");
        assert_eq!(replaced.category(), ErrorCategory::Conflict);
    }

    #[tokio::test]
    async fn read_games_core_returns_complete_pages_and_rejects_missing_ranges() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("two-games.pgn");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n")
            .expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();

        let page = read_games_core(
            resolved_for(&directory, &path),
            0,
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read complete two-game page");
        assert_eq!(page.len(), 2);
        assert!(page[0].pgn.starts_with("[Event \"A\"]"));
        assert!(page[1].pgn.starts_with("[Event \"B\"]"));
        assert!(page.iter().all(|game| game.present));
        assert_eq!(page[0].revision, page[1].revision);
        assert_eq!(page[0].stamp, game_stamp(b"[Event \"A\"]\n\n1. e4\n"));
        assert_eq!(page[1].stamp, game_stamp(b"[Event \"B\"]\n\n1. d4\n"));

        let partial = read_games_core(
            resolved_for(&directory, &path),
            1,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert!(matches!(
            partial,
            Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
        ));

        let missing = read_games_core(
            resolved_for(&directory, &path),
            2,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert!(matches!(
            missing,
            Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
        ));
    }

    fn seed_page_ranges(
        directory: &tempfile::TempDir,
        path: &Path,
        repository: &PgnRepository,
        ranges: Vec<GameRange>,
    ) {
        repository
            .retain_if_within_budget(snapshot_key(&snapshot_for(directory, path)), ranges.into())
            .expect("seed cached page ranges");
    }

    #[tokio::test]
    async fn page_byte_budget_returns_fitting_prefix_with_unchanged_stamps() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("prefix.pgn");
        let pgn = b"[Event \"A\"]\n\n1. e4 *\n[Event \"B\"]\n\n1. d4 *\n[Event \"C\"]\n\n1. c4 *\n";
        std::fs::write(&path, pgn).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let expected = read_games_core(
            resolved_for(&directory, &path),
            1,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read complete fitting range");
        let mut ranges = scan_games(Cursor::new(pgn)).expect("scan real game ranges");
        let fitting_bytes = ranges[2].end - ranges[1].start;
        let suffix_start = pgn.len() as u64;
        ranges.push(GameRange {
            start: suffix_start,
            end: suffix_start + MAX_PAGE_BYTES as u64 - fitting_bytes + 1,
        });
        seed_page_ranges(&directory, &path, &state.pgn_repository, ranges);

        let page = read_games_core(
            resolved_for(&directory, &path),
            1,
            3,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read fitting prefix");
        assert_eq!(page.len(), 2);
        assert_eq!(
            page, expected,
            "PGN, stamp, revision and presence stay identical"
        );
    }

    #[tokio::test]
    async fn page_byte_budget_never_reads_excluded_suffix_past_eof() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("unread-suffix.pgn");
        let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
        std::fs::write(&path, pgn).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let eof = pgn.len() as u64;
        seed_page_ranges(
            &directory,
            &path,
            &state.pgn_repository,
            vec![
                GameRange { start: 0, end: eof },
                // This game meets the per-game limit, but read_exact would fail past EOF.
                GameRange {
                    start: eof + 1,
                    end: eof + 1 + MAX_PAGE_BYTES as u64,
                },
            ],
        );

        let page = read_games_core(
            resolved_for(&directory, &path),
            0,
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("excluded suffix must never be read");
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].pgn.as_bytes(), pgn);
    }

    #[tokio::test]
    async fn page_byte_budget_includes_exact_sum_and_excludes_next_game() {
        assert_eq!(
            MAX_PAGE_BYTES,
            10 * 1024 * 1024,
            "d-20261004-02 fixes the page budget at 10 MiB"
        );
        assert_eq!(
            MAX_PAGE_BYTES, MAX_PGN_BYTES,
            "d-20261004-02 requires equal page and game byte budgets"
        );
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("exact-budget.pgn");
        let game_bytes = 16 * 1024;
        let mut pgn = b"[Event \"Exact\"]\n\n1. e4 *\n".to_vec();
        pgn.resize(game_bytes, b' ');
        std::fs::write(&path, &pgn).expect("write small PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let expected = read_games_core(
            resolved_for(&directory, &path),
            0,
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read real game");
        let fitting_games = MAX_PAGE_BYTES / game_bytes;
        assert_eq!(fitting_games * game_bytes, MAX_PAGE_BYTES);
        assert!(fitting_games < MAX_PAGE_LEN);
        // Reuse an in-file range to exercise the exact production budget with a small fixture.
        seed_page_ranges(
            &directory,
            &path,
            &state.pgn_repository,
            vec![
                GameRange {
                    start: 0,
                    end: game_bytes as u64
                };
                fitting_games + 1
            ],
        );

        let page = read_games_core(
            resolved_for(&directory, &path),
            0,
            fitting_games as i32,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read page landing exactly on budget");
        assert_eq!(page.len(), fitting_games);
        assert_eq!(
            page.iter().map(|game| game.pgn.len()).sum::<usize>(),
            MAX_PAGE_BYTES
        );
        assert!(page.iter().all(|game| game == &expected[0]));
    }

    #[tokio::test]
    async fn page_byte_budget_returns_omission_for_oversized_first_game() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("oversized-first.pgn");
        let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
        let mut file_bytes = pgn.to_vec();
        file_bytes.resize(IO_CHUNK_LEN, b' ');
        std::fs::write(&path, &file_bytes).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        for bytes in [MAX_PGN_BYTES as u64 + 1, u64::MAX] {
            seed_page_ranges(
                &directory,
                &path,
                &state.pgn_repository,
                vec![
                    GameRange {
                        start: 0,
                        end: pgn.len() as u64,
                    },
                    GameRange {
                        start: 0,
                        end: bytes,
                    },
                    GameRange { start: 0, end: 1 },
                ],
            );
            let prefix = read_games_core(
                resolved_for(&directory, &path),
                0,
                2,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .expect("later oversized game stops the readable prefix");
            assert_eq!(prefix.len(), 1);
            assert_eq!(prefix[0].pgn.as_bytes(), pgn);

            let (hook, mut entered, _release) = BoundedHook::new();
            state
                .pgn_repository
                .set_read_chunk_hook(Some(hook))
                .expect("read chunk hook");
            let page = read_games_core(
                resolved_for(&directory, &path),
                1,
                2,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await;
            assert_eq!(
                entered.try_recv(),
                Err(tokio::sync::oneshot::error::TryRecvError::Empty),
                "oversized omission must not read any body chunks"
            );
            state
                .pgn_repository
                .set_read_chunk_hook(None)
                .expect("clear read chunk hook");
            let page = page.expect("oversized first game is omitted without reading past EOF");
            assert_eq!(page.len(), 1);
            assert_eq!(page[0].omission, Some(GameOmission::TooLarge));
            assert!(page[0].present);
            assert!(page[0].pgn.is_empty());
            assert!(page[0].stamp.is_empty());
            assert_eq!(page[0].revision, prefix[0].revision);
            assert_eq!(
                serde_json::to_value(&page[0]).expect("serialize omission")["omission"],
                "tooLarge"
            );

            let following = read_games_core(
                resolved_for(&directory, &path),
                2,
                2,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .expect("continue after omitted game");
            assert_eq!(following.len(), 1);
            assert_eq!(following[0].pgn, "[");
            assert_eq!(following[0].omission, None);
        }
    }

    #[tokio::test]
    async fn read_games_core_discards_omission_when_revision_changes() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("omission-revision.pgn");
        let original = "[Event \"A\"]\n\n1. e4 *\n";
        let rewritten = "[Event \"Rewritten longer game\"]\n\n1. d4 d5 2. c4 *\n";
        assert!(rewritten.len() > original.len());
        std::fs::write(&path, original).expect("write original PGN");
        let repository = PgnRepository::default();
        seed_page_ranges(
            &directory,
            &path,
            &repository,
            vec![GameRange {
                start: 0,
                end: MAX_PGN_BYTES as u64 + 1,
            }],
        );
        let attempts = Arc::new(AtomicUsize::new(0));
        let action_attempts = attempts.clone();
        let action_path = path.clone();
        repository
            .set_read_attempt_action(Some(Arc::new(move || {
                if action_attempts.fetch_add(1, Ordering::SeqCst) == 0 {
                    std::fs::write(&action_path, rewritten).expect("rewrite PGN in place");
                }
            })))
            .expect("attempt action");

        let token = CancellationToken::new();
        let page = read_games_core(resolved_for(&directory, &path), 0, 0, &token, &repository)
            .await
            .expect("omission retried after revision changes");
        assert_eq!(attempts.load(Ordering::SeqCst), 2);
        assert_eq!(page.len(), 1);
        assert!(page[0].present);
        assert_eq!(page[0].pgn, rewritten);
        assert_eq!(page[0].omission, None);
        assert_eq!(page[0].stamp, game_stamp(rewritten.as_bytes()));
        assert_eq!(
            page[0].revision,
            file_revision_core(resolved_for(&directory, &path), &token)
                .await
                .expect("current revision")
        );
    }

    #[tokio::test]
    async fn page_byte_budget_returns_exact_cap_game() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("exact-cap.pgn");
        let mut pgn = String::from("[Event \"Exact cap\"]\n\n1. e4 *\n");
        pgn.extend(std::iter::repeat_n(' ', MAX_PGN_BYTES - pgn.len()));
        assert_eq!(pgn.len(), MAX_PGN_BYTES);
        std::fs::write(&path, &pgn).expect("write exact-cap UTF-8 file");
        let app = mock_app();
        let state = app.state::<AppState>();
        seed_page_ranges(
            &directory,
            &path,
            &state.pgn_repository,
            vec![GameRange {
                start: 0,
                end: MAX_PGN_BYTES as u64,
            }],
        );
        let page = read_games_core(
            resolved_for(&directory, &path),
            0,
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("exact-cap game stays readable");
        assert_eq!(page.len(), 1);
        assert_eq!(page[0].pgn, pgn);
        assert_eq!(page[0].stamp, game_stamp(pgn.as_bytes()));
        assert!(page[0].present);
        assert_eq!(page[0].omission, None);
        assert!(serde_json::to_value(&page[0])
            .expect("serialize readable game")
            .get("omission")
            .is_none());
    }

    #[tokio::test]
    async fn read_game_core_returns_resource_limit_for_oversized_range() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("oversized-single.pgn");
        let mut pgn = b"[Event \"A\"]\n\n1. e4 *\n".to_vec();
        pgn.resize(IO_CHUNK_LEN, b' ');
        std::fs::write(&path, &pgn).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        for bytes in [MAX_PGN_BYTES as u64 + 1, u64::MAX] {
            seed_page_ranges(
                &directory,
                &path,
                &state.pgn_repository,
                vec![GameRange {
                    start: 0,
                    end: bytes,
                }],
            );
            let (hook, mut entered, _release) = BoundedHook::new();
            state
                .pgn_repository
                .set_read_chunk_hook(Some(hook))
                .expect("read chunk hook");
            let result = read_game_core(
                resolved_for(&directory, &path),
                0,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await;
            assert_eq!(
                entered.try_recv(),
                Err(tokio::sync::oneshot::error::TryRecvError::Empty),
                "oversized range must not read any body chunks"
            );
            state
                .pgn_repository
                .set_read_chunk_hook(None)
                .expect("clear read chunk hook");
            assert!(matches!(result, Err(Error::ResourceLimit(_))));
        }
    }

    #[tokio::test]
    async fn page_byte_budget_checks_whole_requested_range_before_selection() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("missing-end.pgn");
        let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
        std::fs::write(&path, pgn).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        seed_page_ranges(
            &directory,
            &path,
            &state.pgn_repository,
            vec![
                GameRange {
                    start: 0,
                    end: pgn.len() as u64,
                },
                GameRange {
                    start: 0,
                    end: MAX_PAGE_BYTES as u64,
                },
            ],
        );

        let result = read_games_core(
            resolved_for(&directory, &path),
            0,
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert!(matches!(
            result,
            Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
        ));
    }

    #[tokio::test]
    async fn page_byte_budget_rejects_inverted_cached_ranges() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("inverted.pgn");
        let pgn = b"[Event \"A\"]\n\n1. e4 *\n";
        std::fs::write(&path, pgn).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let inverted = GameRange { start: 1, end: 0 };
        for ranges in [
            vec![inverted],
            vec![
                GameRange {
                    start: 0,
                    end: pgn.len() as u64,
                },
                inverted,
            ],
        ] {
            let end = ranges.len() as i32 - 1;
            seed_page_ranges(&directory, &path, &state.pgn_repository, ranges);
            let result = read_games_core(
                resolved_for(&directory, &path),
                0,
                end,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await;
            assert!(matches!(
                result,
                Err(Error::Conflict(message)) if message == "invalid cached PGN byte range"
            ));
        }
    }

    #[tokio::test]
    async fn read_games_core_preserves_only_the_empty_file_opening_range() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("empty.pgn");
        std::fs::write(&path, b"").expect("write empty PGN");
        let app = mock_app();
        let state = app.state::<AppState>();

        let opening = read_games_core(
            resolved_for(&directory, &path),
            0,
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("empty opening range remains valid");
        assert!(opening.is_empty());

        let missing = read_games_core(
            resolved_for(&directory, &path),
            1,
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert!(matches!(
            missing,
            Err(Error::InvalidInput(message)) if message == "game index is out of bounds"
        ));
    }

    #[tokio::test]
    async fn delete_game_refuses_when_an_external_insertion_shifts_the_selected_row() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("insert-before-delete.pgn");
        let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        std::fs::write(&path, original).expect("write initial PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read selected game");
        let changed = b"[Event \"Inserted\"]\n\n1. c4 *\n\n[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        std::fs::write(&path, changed).expect("insert game before selected row");

        let result = delete_with_snapshot(&directory, &path, 1, selected).await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
    }

    #[tokio::test]
    async fn delete_game_uses_revision_to_distinguish_moved_equal_text_duplicates() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("duplicate-delete.pgn");
        let duplicate = b"[Event \"Same\"]\n\n1. e4 *\n";
        let original = [duplicate.as_slice(), b"\n", duplicate.as_slice()].concat();
        std::fs::write(&path, &original).expect("write duplicate PGNs");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read second duplicate");
        assert_eq!(selected.stamp, game_stamp(duplicate));
        let inserted = b"[Event \"Inserted\"]\n\n1. c4 *\n\n";
        let changed = [inserted.as_slice(), original.as_slice()].concat();
        std::fs::write(&path, &changed).expect("shift duplicate rows");

        let result = delete_with_snapshot(&directory, &path, 1, selected).await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
    }

    #[tokio::test]
    async fn write_at_revision_refuses_a_moved_equal_text_duplicate() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("duplicate-write.pgn");
        // Each game's range includes its blank line, so all three have the same stamp.
        let duplicate = b"[Event \"Same\"]\n\n1. e4 *\n\n";
        let original = duplicate.repeat(3);
        std::fs::write(&path, &original).expect("write duplicate PGNs");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read second duplicate");
        let inserted = b"[Event \"Inserted\"]\n\n1. c4 *\n\n";
        let changed = [inserted.as_slice(), original.as_slice()].concat();
        std::fs::write(&path, &changed).expect("shift duplicate rows");

        let lease = state.operations.accept("write_game").expect("accept write");
        let result = write_game_core(
            lease,
            writable_for(&directory, &path),
            1,
            "[Event \"Same\"]\n[Section \"x\"]\n\n1. e4 *\n".into(),
            WriteExpectation::GameAtRevision {
                stamp: selected.stamp,
                revision: selected.revision,
            },
            state.pgn_repository.clone(),
            None,
        )
        .await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn write_at_revision_replaces_only_the_selected_game() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("revision-write.pgn");
        std::fs::write(
            &path,
            b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n",
        )
        .expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read selected game");

        let lease = state.operations.accept("write_game").expect("accept write");
        write_game_core(
            lease,
            writable_for(&directory, &path),
            1,
            "[Event \"B\"]\n[Section \"x\"]\n\n1. d4 *\n".into(),
            WriteExpectation::GameAtRevision {
                stamp: selected.stamp,
                revision: selected.revision,
            },
            state.pgn_repository.clone(),
            None,
        )
        .await
        .expect("write at the current revision");

        assert_eq!(
            std::fs::read(&path).expect("read PGN"),
            b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n[Section \"x\"]\n\n1. d4 *\n"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn replacing_the_first_game_keeps_it_directly_after_a_byte_order_mark() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("bom-write.pgn");
        std::fs::write(&path, b"\xef\xbb\xbf[Event \"A\"]\n\n1. e4 *\n").expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read first game");

        let lease = state.operations.accept("write_game").expect("accept write");
        write_game_core(
            lease,
            writable_for(&directory, &path),
            0,
            "[Event \"Saved\"]\n\n1. d4 *\n".into(),
            WriteExpectation::Game {
                stamp: selected.stamp,
            },
            state.pgn_repository.clone(),
            None,
        )
        .await
        .expect("replace first game");

        assert_eq!(
            std::fs::read(&path).expect("read PGN"),
            b"\xef\xbb\xbf[Event \"Saved\"]\n\n1. d4 *\n"
        );
    }

    #[tokio::test]
    async fn delete_game_refuses_when_the_selected_game_was_edited() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("edited-delete.pgn");
        std::fs::write(&path, b"[Event \"Before\"]\n\n1. e4 *\n").expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read selected game");
        let changed = b"[Event \"Changed after display\"]\n\n1. d4 d5 *\n";
        std::fs::write(&path, changed).expect("edit selected game");

        let result = delete_with_snapshot(&directory, &path, 0, selected).await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
    }

    #[tokio::test]
    async fn delete_game_refuses_a_range_holding_several_games_like_the_batch() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("several-games-delete.pgn");
        // The scanner reads the headerless `1. c4` as part of game 1.
        let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n\n1. c4 *\n";
        std::fs::write(&path, original).expect("write PGN");
        let (revision, stamps) = fresh_revision_and_stamps(&path);
        assert_eq!(stamps.len(), 2);
        let app = mock_app();
        let state = app.state::<AppState>();
        let lease = state
            .operations
            .accept("delete_game")
            .expect("accept delete");

        let result = delete_game_core(
            lease,
            writable_for(&directory, &path),
            1,
            stamps[1].clone(),
            revision,
            state.pgn_repository.clone(),
            None,
        )
        .await;

        let error = result.expect_err("a range holding two games is refused");
        assert_eq!(
            error.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 1,
                reason: PgnBatchRefusalReason::SeveralGames,
            })
        );
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
    }

    #[tokio::test]
    async fn delete_game_of_the_first_game_after_a_bom_adds_no_newline() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("bom-delete.pgn");
        let original =
            b"\xEF\xBB\xBF[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"B\"]\r\n\r\n1. d4 *\r\n";
        std::fs::write(&path, original).expect("write PGN");
        let (revision, stamps) = fresh_revision_and_stamps(&path);
        let app = mock_app();
        let state = app.state::<AppState>();
        let lease = state
            .operations
            .accept("delete_game")
            .expect("accept delete");

        delete_game_core(
            lease,
            writable_for(&directory, &path),
            0,
            stamps[0].clone(),
            revision,
            state.pgn_repository.clone(),
            None,
        )
        .await
        .expect("delete the first game");

        assert_eq!(
            std::fs::read(&path).expect("read PGN"),
            b"\xEF\xBB\xBF[Event \"B\"]\r\n\r\n1. d4 *\r\n"
        );
    }

    #[tokio::test]
    async fn delete_game_requires_the_selected_game_stamp_at_the_expected_revision() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("wrong-stamp-delete.pgn");
        let original = b"[Event \"Current\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let mut selected = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read selected game");
        selected.stamp = "different-game-stamp".into();

        let result = delete_with_snapshot(&directory, &path, 0, selected).await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
    }

    #[tokio::test]
    async fn delete_game_refuses_an_out_of_range_row_as_stale_with_current_revision() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("missing-delete.pgn");
        let original = b"[Event \"Before\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read selected game");

        let result = delete_with_snapshot(&directory, &path, 1, selected).await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
    }

    #[tokio::test]
    async fn delete_game_rejects_a_changed_commit_snapshot_without_mutating_it() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("changed-commit-snapshot.pgn");
        let original = b"[Event \"Before\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let repository = state.pgn_repository.clone();
        let resolved = writable_for(&directory, &path);
        let cancellation = CancellationToken::new();
        let (key, games) = scan_current(
            resolved.pgn_snapshot().expect("scan snapshot"),
            &repository,
            &cancellation,
        )
        .await
        .expect("scan current PGN");
        let target = games[0];
        let changed = b"[Event \"Changed externally\"]\n\n1. d4 d5 *\n";
        std::fs::write(&path, changed).expect("change PGN after scan");

        let result = commit_pgn_mutation(
            resolved,
            key,
            PgnMutation {
                target,
                replacement: None,
                expectation: Some(WriteExpectation::Game {
                    stamp: game_stamp(original),
                }),
                stale_on_snapshot_change: true,
                operation_name: "delete_game",
                rebind: None,
            },
            &repository,
            &cancellation,
        )
        .await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(
            std::fs::read(&path).expect("read unchanged changed PGN"),
            changed
        );
    }

    #[tokio::test]
    async fn delete_game_succeeds_when_the_selected_snapshot_is_unchanged() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("current-delete.pgn");
        let first = b"[Event \"First\"]\n\n1. e4 *\n";
        let second = b"[Event \"Second\"]\n\n1. d4 *\n";
        std::fs::write(&path, [first.as_slice(), b"\n", second.as_slice()].concat())
            .expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let selected = read_game_core(
            writable_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read selected game");

        delete_with_snapshot(&directory, &path, 1, selected)
            .await
            .expect("delete current row");

        assert_eq!(
            std::fs::read(&path).expect("read edited PGN"),
            [first.as_slice(), b"\n"].concat()
        );
    }

    #[tokio::test]
    async fn read_game_stamps_exact_bom_prefixed_crlf_game_bytes() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("stamped-games.pgn");
        let first = b"[Event \"A\"]\r\n\r\n1. e4 *\r\n";
        let second = b"[Event \"B\"]\r\n\r\n1. d4 *\r\n";
        let mut fixture = b"\xef\xbb\xbf".to_vec();
        fixture.extend_from_slice(first);
        fixture.extend_from_slice(second);
        std::fs::write(&path, fixture).expect("write PGN fixture");
        let app = mock_app();
        let state = app.state::<AppState>();

        let game = read_game_core(
            resolved_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read second game with stamp");

        assert_eq!(game.pgn.as_bytes(), second);
        assert_eq!(game.stamp, game_stamp(second));
        assert!(game.present);
        assert!(!game.revision.is_empty());
    }

    #[tokio::test]
    async fn read_game_returns_the_empty_end_slot_and_rejects_beyond_it() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("end-slot.pgn");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write PGN fixture");
        let app = mock_app();
        let state = app.state::<AppState>();

        let end = read_game_core(
            resolved_for(&directory, &path),
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read the append slot");
        assert_eq!(end.pgn, "");
        assert_eq!(end.stamp, game_stamp(b""));
        assert!(!end.present);

        let beyond = read_game_core(
            resolved_for(&directory, &path),
            2,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await;
        assert!(matches!(beyond, Err(Error::InvalidInput(_))));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn game_cas_at_end_of_empty_file_appends_and_returns_readback_stamp() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("empty-capability.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, b"").expect("write empty PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        {
            let state = app.state::<AppState>();
            state
                .pgn_path_authority
                .install(authority)
                .expect("path authority lock");
        }
        let before = {
            let state = app.state::<AppState>();
            read_game_core(
                resolve_pgn(
                    &state,
                    &handle,
                    crate::infra::path_authority::PathOperation::ReadPgn,
                )
                .expect("resolve empty PGN"),
                0,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .expect("read empty slot")
        };
        assert!(!before.present);
        assert_eq!(before.stamp, game_stamp(b""));

        let submitted = "[Event \"Created\"]\n\n1. e4 *\n";
        let written = write_through_capability(&app, &handle, 0, submitted.into())
            .await
            .expect("CAS write into empty slot");
        let after = {
            let state = app.state::<AppState>();
            read_game_core(
                resolve_pgn(
                    &state,
                    &handle,
                    crate::infra::path_authority::PathOperation::ReadPgn,
                )
                .expect("resolve written PGN"),
                0,
                &CancellationToken::new(),
                &state.pgn_repository,
            )
            .await
            .expect("read written game")
        };
        assert!(after.present);
        assert_eq!(written.stamp.as_deref(), Some(after.stamp.as_str()));
        assert_eq!(written.revision.as_deref(), Some(after.revision.as_str()));
        assert_eq!(
            written.revision.as_deref(),
            Some(
                file_revision_through_capability(&app, &handle)
                    .await
                    .expect("revision after write")
                    .as_str()
            )
        );
        assert_eq!(after.pgn.trim(), submitted.trim());
    }

    #[tokio::test]
    async fn stale_game_cas_refuses_without_changing_file_bytes() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("stale-cas.pgn");
        let original = b"[Event \"Before\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).expect("write initial PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let stale = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read original game");
        let changed = b"[Event \"External\"]\n\n1. d4 d5 2. c4 *\n";
        std::fs::write(&path, changed).expect("external in-place write");

        let lease = state.operations.accept("write_game").expect("accept write");
        let result = write_game_core(
            lease,
            writable_for(&directory, &path),
            0,
            "[Event \"Replacement\"]\n\n1. c4 *\n".into(),
            WriteExpectation::Game { stamp: stale.stamp },
            state.pgn_repository.clone(),
            None,
        )
        .await;

        assert!(matches!(result, Err(Error::StaleGame)));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), changed);
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn append_expectation_succeeds_at_end_and_rejects_after_another_append() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("append-cas.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write initial PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
        let result = write_game_core(
            state
                .operations
                .accept("write_game")
                .expect("accept append"),
            resolve_pgn(
                &state,
                &handle,
                crate::infra::path_authority::PathOperation::WritePgn,
            )
            .expect("resolve writable PGN"),
            1,
            "[Event \"B\"]\n\n1. d4 *\n".into(),
            WriteExpectation::Append,
            state.pgn_repository.clone(),
            Some(PgnCapabilityRebind {
                authority: state.pgn_path_authority.clone(),
                path_ref: handle.path_ref().clone(),
                binding: None,
            }),
        )
        .await
        .expect("append at current end");
        assert!(result.stamp.is_some());
        let after_first = std::fs::read(&path).expect("read first append");
        let stale = append_through_capability(
            &app,
            &handle,
            1,
            "[Event \"Wrong end\"]\n\n1. c4 *\n".into(),
        )
        .await;
        assert!(matches!(stale, Err(Error::StaleGame)));
        assert_eq!(
            std::fs::read(&path).expect("read after stale append"),
            after_first
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[cfg(unix)]
    async fn committed_write_returns_no_stamp_if_post_commit_readback_differs() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("post-commit-change.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write initial PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
        let (hook, entered, release) = BoundedHook::new();
        state
            .pgn_repository
            .set_post_commit_hook(Some(hook))
            .expect("set post-commit hook");
        let writer_app = app.clone();
        let writer_handle = handle.clone();
        let task = tokio::spawn(async move {
            write_through_capability(
                &writer_app,
                &writer_handle,
                0,
                "[Event \"Written\"]\n\n1. d4 *\n".into(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("post-commit hook entry timeout")
            .expect("post-commit hook entry");
        std::fs::write(&path, b"[Event \"External\"]\n\n1. c4 *\n")
            .expect("external in-place write after commit");
        drop(release);

        let written = task.await.expect("join writer").expect("committed write");
        assert_eq!(written.stamp, None);
        assert_eq!(written.revision, None);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    #[cfg(unix)]
    async fn committed_write_returns_success_without_stamp_if_readback_fails() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("post-commit-read-failure.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write initial PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
        let (hook, entered, release) = BoundedHook::new();
        state
            .pgn_repository
            .set_post_commit_hook(Some(hook))
            .expect("set post-commit hook");
        let writer_app = app.clone();
        let writer_handle = handle.clone();
        let task = tokio::spawn(async move {
            write_through_capability(
                &writer_app,
                &writer_handle,
                0,
                "[Event \"Written\"]\n\n1. d4 *\n".into(),
            )
            .await
        });
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("post-commit hook entry timeout")
            .expect("post-commit hook entry");
        std::fs::write(&path, b"[Event \"External\"]\n\n1. e4 {\n")
            .expect("replace bytes with an unclosed brace comment after commit");
        drop(release);

        let written = task.await.expect("join writer").expect("committed write");
        assert_eq!(written.stamp, None);
        assert_eq!(written.revision, None);
    }

    #[tokio::test]
    async fn cancel_long_single_game_read() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("long-game.pgn");
        let mut content = String::from("[Event \"Long Game\"]\n\n");
        while content.len() < 128 * 1024 {
            content.push_str(
                "1. e4 e5 2. Nf3 Nc6 { Comment padding to ensure multiple read chunks } ",
            );
        }
        content.push_str("1-0\n");
        std::fs::write(&path, content.as_bytes()).expect("write large PGN");

        let app = mock_app();
        let state = app.state::<AppState>();
        let resolved = resolved_for(&directory, &path);
        let token = CancellationToken::new();

        let (hook, entered, release) = BoundedHook::new();
        state
            .pgn_repository
            .set_read_chunk_hook(Some(hook))
            .expect("set read chunk hook");

        let repo = state.pgn_repository.clone();
        let token_clone = token.clone();
        let read_task =
            tokio::spawn(async move { read_games_core(resolved, 0, 0, &token_clone, &repo).await });

        // Prove stopping already-running actual read work: wait until chunk reading is active
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("read chunk entered timeout")
            .expect("entered must receive");

        // Cancel while running in the chunk reading loop
        token.cancel();
        drop(release);

        let result = read_task.await.expect("read task must join");
        assert!(matches!(result, Err(Error::Cancellation)));
    }

    #[test]
    fn ranges_preserve_bom_line_endings_and_comment_headers() {
        let data = b"\xef\xbb\xbf[Event \"A\"]\r\n\r\n1. e4 {\r\n[Event \"not a tag\"]\r\n} e5\r\n[Event \"B\"]\r\n\r\n1. d4\r\n";
        let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
        assert_eq!(ranges.len(), 2);
        assert_eq!(
            &data[ranges[0].start as usize..ranges[0].end as usize],
            b"[Event \"A\"]\r\n\r\n1. e4 {\r\n[Event \"not a tag\"]\r\n} e5\r\n"
        );
    }

    #[test]
    fn empty_short_and_non_utf8_inputs_are_exact() {
        assert!(scan_games(Cursor::new(b"".as_slice()))
            .expect("empty scan")
            .is_empty());
        // A partial BOM or a stray byte is text read as Windows-1252, not a refusal.
        scan_games(Cursor::new(b"\xef\xbb".as_slice())).expect("partial BOM scans as text");
        scan_games(Cursor::new(b"\xff".as_slice())).expect("stray byte scans as text");
        assert!(scan_games(Cursor::new(b"[Event \"A\"]\n\n1. e4 {".as_slice())).is_err());
    }

    fn pickup_parser_events(data: &[u8], skip: bool) -> Vec<Vec<u8>> {
        struct Events {
            event: Vec<u8>,
            skip: bool,
        }

        impl pgn_reader::Visitor for Events {
            type Result = Vec<u8>;

            fn header(&mut self, key: &[u8], value: pgn_reader::RawHeader<'_>) {
                if key == b"Event" {
                    self.event = value.as_bytes().to_vec();
                }
            }

            fn end_headers(&mut self) -> pgn_reader::Skip {
                pgn_reader::Skip(self.skip)
            }

            fn end_game(&mut self) -> Self::Result {
                std::mem::take(&mut self.event)
            }
        }

        let mut reader = pgn_reader::BufferedReader::new(Cursor::new(data));
        let mut visitor = Events {
            event: Vec::new(),
            skip,
        };
        let mut events = Vec::new();
        while let Some(event) = reader
            .read_game(&mut visitor)
            .expect("parse pickup fixture")
        {
            events.push(event);
        }
        events
    }

    fn assert_pickup_header_ranges(expected_games: &[&str], expected_events: &[&[u8]]) {
        assert_pickup_header_ranges_and_sans(expected_games, expected_events, None);
    }

    fn pickup_parser_sans(data: &[u8]) -> Vec<usize> {
        struct Sans {
            count: usize,
        }

        impl pgn_reader::Visitor for Sans {
            type Result = usize;

            fn san(&mut self, _san: pgn_reader::SanPlus) {
                self.count += 1;
            }

            fn end_game(&mut self) -> Self::Result {
                std::mem::take(&mut self.count)
            }
        }

        let mut reader = pgn_reader::BufferedReader::new(Cursor::new(data));
        let mut visitor = Sans { count: 0 };
        let mut sans = Vec::new();
        while let Some(count) = reader
            .read_game(&mut visitor)
            .expect("parse pickup SAN fixture")
        {
            sans.push(count);
        }
        sans
    }

    fn assert_pickup_header_ranges_and_sans(
        expected_games: &[&str],
        expected_events: &[&[u8]],
        expected_sans: Option<&[usize]>,
    ) {
        assert_eq!(expected_games.len(), expected_events.len());
        if let Some(expected_sans) = expected_sans {
            assert_eq!(expected_games.len(), expected_sans.len());
        }
        let mut failures = Vec::new();
        assert_scan_fixture_variants("", expected_games, |data, ranges| {
            for skip in [false, true] {
                let events = pickup_parser_events(data, skip);
                println!(
                    "pickup: skip={skip}, data={data:?}, ranges={ranges:?}, events={events:?}"
                );
                if events != expected_events || events.len() != ranges.len() {
                    failures.push(format!("skip={skip}, data={data:?}, events={events:?}"));
                }
                if !skip {
                    if let Some(expected_sans) = expected_sans {
                        let sans = pickup_parser_sans(data);
                        if sans != expected_sans {
                            failures.push(format!("sans data={data:?}, sans={sans:?}"));
                        }
                    }
                }
                for (index, (range, expected_event)) in
                    ranges.iter().zip(expected_events).enumerate()
                {
                    let bytes = &data[range.start as usize..range.end as usize];
                    let events = pickup_parser_events(bytes, skip);
                    if events != [*expected_event] {
                        failures.push(format!("skip={skip}, range={range:?}, events={events:?}"));
                    }
                    if !skip {
                        if let Some(expected_sans) = expected_sans {
                            let sans = pickup_parser_sans(bytes);
                            if sans != [expected_sans[index]] {
                                failures.push(format!("sans range={range:?}, sans={sans:?}"));
                            }
                        }
                    }
                }
            }
        });
        assert!(
            failures.is_empty(),
            "real parser header events: {failures:#?}"
        );
    }

    #[test]
    fn pgn_scanner_pickup_header_key_horizontal_separators() {
        for separator in [" ", "  ", "\t", " \t ", "\t \t"] {
            assert_pickup_header_ranges(
                &[
                    &format!("[Event{separator}\" A \"]\n\n1. e4 *\n"),
                    &format!("[Event{separator}\"B\"]\n\n1. d4 *\n"),
                ],
                &[b" A ", b"B"],
            );
        }
    }

    #[test]
    fn pgn_scanner_pickup_c1_percent_after_blank_separator() {
        assert_pickup_header_ranges(
            &["[Event \"A\"]\n\n% comment\n", "[Event \"B\"]\n"],
            &[b"A", b"B"],
        );
    }

    #[test]
    fn pgn_scanner_pickup_c2_indented_percent_continues_headers() {
        for indent in [" ", "\t", " \t"] {
            assert_pickup_header_ranges(
                &[&format!(
                    "[Event \"A\"]\n{indent}% comment\n[Event \"B\"]\n"
                )],
                &[b"B"],
            );
        }
    }

    #[test]
    fn pgn_scanner_pickup_p1_indented_tag_continues_headers() {
        for indent in [" ", "\t", " \t"] {
            assert_pickup_header_ranges(
                &[&format!(
                    "[Event \"A\"]\n{indent}[Site \"X\"]\n[Event \"B\"]\n"
                )],
                &[b"B"],
            );
        }
    }

    #[test]
    fn pgn_scanner_pickup_pl1_indented_next_game_header() {
        for indent in [" ", "\t", " \t"] {
            assert_pickup_header_ranges(
                &["[Event \"A\"]\n\n", &format!("{indent}[Event \"B\"]\n")],
                &[b"A", b"B"],
            );
        }
    }

    #[test]
    fn pgn_scanner_pickup_escape_and_whitespace_boundary_matrix() {
        for indent in ["", " ", "\t", " \t"] {
            for separator in ["\n", " \t\n"] {
                for escapes in ["% { ignored\n", "% { ignored\n\t% } ignored\n"] {
                    for moves in ["", "1. e4 *\n"] {
                        assert_pickup_header_ranges(
                            &[
                                &format!("[Event \"A\"]\n{separator}{moves}{escapes}"),
                                &format!("{indent}[Event \"B\"]\n"),
                            ],
                            &[b"A", b"B"],
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn pgn_scanner_pickup_header_only_before_movetext() {
        assert_pickup_header_ranges(
            &["[Event \"empty\"]\n\n", "[Event \"B\"]\n\n1. e4 *"],
            &[b"empty", b"B"],
        );
    }

    #[test]
    fn pgn_scanner_pickup_two_header_only_games() {
        assert_pickup_header_ranges(&["[Event \"A\"]\n\n", "[Event \"B\"]\n"], &[b"A", b"B"]);
    }

    #[test]
    fn pgn_scanner_pickup_header_line_semicolon_ends_block() {
        for first_game in ["[Event \"A\"]\n; comment\n", "[Event \"A\"]\n; { comment\n"] {
            assert_pickup_header_ranges(&[first_game, "[Event \"B\"]\n\n1. e4 *"], &[b"A", b"B"]);
        }
    }

    #[test]
    fn pgn_scanner_pickup_header_line_percent_keeps_block() {
        for game in [
            "[Event \"A\"]\n% comment\n[Site \"B\"]\n\n1. e4 *",
            "[Event \"A\"]\n% { comment\n[Site \"B\"]\n\n1. e4 *",
        ] {
            assert_pickup_header_ranges(&[game], &[b"A"]);
        }
    }

    #[test]
    fn pgn_scanner_pickup_adjacent_and_inline_headers_stay_together() {
        assert_pickup_header_ranges(
            &["[Event \"{literal\"] [Site \"X\\\"Y\"]\n[White \"W\"]\n\n"],
            &[b"{literal"],
        );
    }

    #[test]
    fn pgn_scanner_pickup_blank_lines_inside_brace_comments_do_not_split() {
        assert_pickup_header_ranges(
            &[
                "[Event \"A\"]\n\n{\n\n[Event \"comment\"]\n\n}\n",
                "[Event \"B\"]\n\n1. e4 *",
            ],
            &[b"A", b"B"],
        );
    }

    #[test]
    fn pgn_scanner_pickup_blank_line_inside_headed_movetext_is_one_game() {
        assert_pickup_header_ranges_and_sans(
            &["[Event \"A\"]\n\n1. e4 e5\n\n2. Nf3 Nc6 *"],
            &[b"A"],
            Some(&[4]),
        );
    }

    #[test]
    fn pgn_scanner_pickup_blank_line_after_comment_line_is_one_game() {
        assert_pickup_header_ranges_and_sans(
            &["[Event \"A\"]\n\n{intro}\n\n1. e4 e5\n\n2. Nf3 Nc6 *"],
            &[b"A"],
            Some(&[4]),
        );
    }

    #[test]
    fn pgn_scanner_pickup_headed_games_separated_by_blank_and_tag_stay_two() {
        assert_pickup_header_ranges_and_sans(
            &["[Event \"A\"]\n\n1. e4 *\n", "[Event \"B\"]\n\n1. d4 *"],
            &[b"A", b"B"],
            Some(&[1, 1]),
        );
    }

    struct PickupOneByteReader<R> {
        inner: R,
        reads: usize,
        error_on_read: Option<(usize, io::ErrorKind)>,
    }

    impl<R: Read> Read for PickupOneByteReader<R> {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            self.reads += 1;
            if let Some((read, kind)) = self.error_on_read {
                if self.reads == read {
                    return Err(io::Error::new(kind, "pickup injected read error"));
                }
            }
            let len = buffer.len().min(1);
            self.inner.read(&mut buffer[..len])
        }
    }

    impl<R: Seek> Seek for PickupOneByteReader<R> {
        fn seek(&mut self, position: SeekFrom) -> io::Result<u64> {
            self.inner.seek(position)
        }
    }

    #[test]
    fn pgn_scanner_pickup_bom_probe_handles_short_reads_and_interruptions() {
        for data in [
            b"\xef\xbb\xbf[Event \"A\"]\r\n\r\n1. e4 *\r\n".as_slice(),
            b"[Event \"A\"]\n\n1. e4 *\n".as_slice(),
            b"*".as_slice(),
            b"*\n".as_slice(),
            b" ".as_slice(),
            b"".as_slice(),
            b"\xef\xbb\xbf".as_slice(),
        ] {
            let expected = scan_games(Cursor::new(data)).expect("scan contiguous fixture");
            for error_on_read in [None, Some((2, io::ErrorKind::Interrupted))] {
                let ranges = scan_games(PickupOneByteReader {
                    inner: Cursor::new(data),
                    reads: 0,
                    error_on_read,
                })
                .expect("scan one-byte reads");
                println!("pickup short reads: data={data:?}, error={error_on_read:?}, {ranges:?}");
                assert_eq!(ranges.len(), expected.len());
                for (range, expected) in ranges.iter().zip(&expected) {
                    assert_eq!((range.start, range.end), (expected.start, expected.end));
                }
                if let Some(range) = ranges.first() {
                    let start = if data.starts_with(b"\xef\xbb\xbf") {
                        3
                    } else {
                        0
                    };
                    assert_eq!((range.start, range.end), (start, data.len() as u64));
                } else {
                    assert!(data.is_empty() || data == b" " || data == b"\xef\xbb\xbf");
                }
            }
        }
    }

    #[test]
    fn pgn_scanner_pickup_bom_probe_reads_partial_bom_as_text_and_preserves_read_errors() {
        for data in [b"\xef".as_slice(), b"\xef\xbb".as_slice()] {
            for error_on_read in [None, Some((2, io::ErrorKind::Interrupted))] {
                scan_games(PickupOneByteReader {
                    inner: Cursor::new(data),
                    reads: 0,
                    error_on_read,
                })
                .expect("partial BOM is scanned as Windows-1252 text");
            }
        }
        assert_eq!(
            scan_games(PickupOneByteReader {
                inner: Cursor::new(b"\xef\xbb\xbf"),
                reads: 0,
                error_on_read: Some((2, io::ErrorKind::PermissionDenied)),
            })
            .expect_err("probe read error must propagate")
            .kind(),
            io::ErrorKind::PermissionDenied
        );
    }

    #[test]
    fn signed_bounds_are_checked_before_conversion() {
        assert!(checked_index(-1).is_err());
        assert!(checked_range(-1, 0).is_err());
        assert!(checked_range(1, 0).is_err());
        assert!(checked_range(0, 1_000).is_err());
        assert_eq!(checked_range(0, 999).expect("bounded range"), (0, 1_000));
    }

    #[test]
    fn header_clusters_and_malformed_headers_do_not_split_games() {
        let data = b"[Event \"A\"]\n[Site \"x\\\"y\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n[Event \"unterminated]\n";
        let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
        assert_eq!(ranges.len(), 2);
        assert_eq!(
            &data[ranges[1].start as usize..ranges[1].end as usize],
            b"[Event \"B\"]\n\n1. d4\n[Event \"unterminated]\n"
        );
    }

    #[test]
    fn tag_header_grammar_accepts_underscore_and_rejects_empty_tag_names() {
        assert!(is_tag_header("[Tag_Name \"value\"]\n", false));
        assert!(!is_tag_header("[ \"value\"]\n", false));
        assert!(!is_tag_header("[Tag-Name \"value\"]\n", false));
        assert!(!is_tag_header("[Tag_Name \"value\"]\n", true));
    }

    #[test]
    fn inline_tag_header_spans_and_scanner_share_escaped_grammar() {
        let data = b"\xef\xbb\xbf \t[Event \"A\"] [Site \"X\\\"Y\"]\r\n[White \"W\"]\r\n\r\n1. e4 *\r\n[Event \"B\"] [Site \"Z\"]\r\n\r\n1. d4 *\r\n";
        let ranges = scan_games(Cursor::new(data)).unwrap();
        assert_eq!(
            ranges.len(),
            2,
            "inline tags split a single game into fragments"
        );
        assert!(data[ranges[0].start as usize..ranges[0].end as usize].ends_with(b"1. e4 *\r\n"));
        assert!(is_tag_header(
            " [Event \"A\"]\t[Site \"X\\\"Y\"]\r\n",
            false
        ));
        assert!(!is_tag_header("[Event \"A\"] [Broken]", false));
        assert!(!is_tag_header("[Event \"A\"] 1. e4", false));
        // The sibling preface report is not assumed to be a scanner failure.
        for prefix in ["% preface\n", "; preface\n"] {
            let input = format!("{prefix}[Event \"A\"]\n\n1. e4 *\n");
            let ranges = scan_games(Cursor::new(input.as_bytes())).unwrap();
            assert_eq!(ranges.len(), 1);
            assert_eq!(
                &input[ranges[0].start as usize..],
                "[Event \"A\"]\n\n1. e4 *\n"
            );
        }
    }

    #[test]
    fn quotes_inside_a_tag_value_belong_to_it() {
        const EVENT: &str = "[Event \"Memorial \"V. Petrov\"\"]";
        for newline in ["\n", "\r\n"] {
            let games = [
                "[Event \"A\"]\n\n1. e4 *\n\n".to_owned(),
                format!("{EVENT}\n[White \"Jan \"JJ\" Jansen\" ]\n\n1. d4 *\n\n"),
                "[Event \"C\"]\n\n1. c4 *\n".to_owned(),
            ]
            .map(|game| game.replace('\n', newline));
            for order in [[0, 1, 2], [1, 0, 2]] {
                let data = order.map(|index| games[index].as_str()).concat();
                let ranges = scan_games(Cursor::new(data.as_bytes())).unwrap();
                let found: Vec<_> = ranges
                    .iter()
                    .map(|range| &data[range.start as usize..range.end as usize])
                    .collect();
                assert_eq!(found, order.map(|index| games[index].as_str()));
                for game in found {
                    refuse_multi_game_range(game.as_bytes()).unwrap();
                }
            }
            for skip in [false, true] {
                let events = pickup_parser_events(games.concat().as_bytes(), skip);
                assert_eq!(
                    events,
                    [&b"A"[..], &b"Memorial \"V. Petrov\""[..], &b"C"[..]]
                );
            }
        }
        let tags: Vec<_> = opening_tag_pairs(&format!("{EVENT} [Site \"S\"]"))
            .iter()
            .map(|tag| tag.pair.clone())
            .collect();
        assert_eq!(tags, [0..EVENT.len(), EVENT.len() + 1..EVENT.len() + 11]);
        // Blanks may stand between the closing quote and the bracket.
        let line = "[White \"Jan \"JJ\" Jansen\" \t]";
        let value = "Jan \"JJ\" Jansen";
        let spans = tag_value_spans(line.as_bytes()).unwrap();
        assert_eq!(&line[spans[0].value.clone()], value);
        assert_eq!(&line[opening_tag_pairs(line)[0].value.clone()], value);
    }

    #[test]
    fn a_value_without_a_quote_before_a_bracket_ends_at_its_first_quote() {
        for line in ["[Event \"A\" x]", "[Event \"A\" \"B\"", "[Event \"A\""] {
            assert!(!is_tag_header(line, false), "{line}");
            let text = format!("{line}\n[Site \"S\"]\n");
            assert!(opening_tag_pairs(&text).is_empty(), "{line}");
            assert_eq!(
                pickup_parser_events(format!("{line}\n\n1. e4 *\n").as_bytes(), false)[0],
                b"A",
                "{line}"
            );
        }
        // The bracket may stand on the next line, as before.
        assert_eq!(opening_tag_pairs("[Event \"A\"\n]").len(), 1);
    }

    #[test]
    fn a_quote_at_the_end_of_the_read_buffer_is_judged_by_what_follows() {
        struct OneByte<'a>(&'a [u8]);
        impl Read for OneByte<'_> {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                let count = buffer.len().min(1);
                self.0.read(&mut buffer[..count])
            }
        }
        struct Event(Vec<u8>);
        impl pgn_reader::Visitor for Event {
            type Result = Vec<u8>;
            fn header(&mut self, _key: &[u8], value: pgn_reader::RawHeader<'_>) {
                self.0 = value.as_bytes().to_vec();
            }
            fn end_game(&mut self) -> Self::Result {
                std::mem::take(&mut self.0)
            }
        }
        // Longer than the reader's first fill, so every later byte arrives alone.
        let value = format!("{} \"Q\" and \"R\"", "x".repeat(9_000));
        let game = format!("[Event \"{value}\"  ]\n\n1. e4 *\n");
        let read = pgn_reader::BufferedReader::new(OneByte(game.as_bytes()))
            .read_game(&mut Event(Vec::new()))
            .unwrap();
        assert_eq!(read, Some(value.into_bytes()));
    }

    #[test]
    fn braces_in_quoted_tag_values_do_not_start_comments() {
        let data = b"[Event \"{literal\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n";
        assert_eq!(scan_games(Cursor::new(data)).expect("scan PGN").len(), 2);
    }

    #[test]
    fn quoted_literal_brace_without_semicolon_does_not_start_a_comment() {
        assert_scan_variants(
            "",
            &[
                "[Event \"A\"]\n\n1. e4 \"quoted { literal\" e5\n",
                "[Event \"B\"]\n\n1. d4\n",
            ],
        );
    }

    #[test]
    fn escaped_quote_before_literal_brace_keeps_the_brace_quoted() {
        assert_scan_variants(
            "",
            &[
                "[Event \"A\"]\n\n1. e4 \"quoted \\\" { literal\" e5\n",
                "[Event \"B\"]\n\n1. d4\n",
            ],
        );
    }

    #[test]
    fn unterminated_comment_after_a_closing_quote_is_invalid_data() {
        assert_invalid_scan_variants("[Event \"A\"]\n\n1. e4 \"quoted literal\" {unterminated\n");
    }

    #[test]
    fn quoted_semicolon_before_an_unterminated_comment_is_invalid_data() {
        assert_invalid_scan_variants("[Event \"A\"]\n\n1. e4 \"quoted ; literal\" {unterminated\n");
    }

    #[test]
    fn percent_escape_lines_with_unmatched_braces_do_not_mask_games() {
        assert_scan_variants(
            "% { unmatched before games\n",
            &[
                "[Event \"A\"]\n\n1. e4\n% { unmatched between games\n",
                "[Event \"B\"]\n\n1. d4\n",
            ],
        );
    }

    #[test]
    fn inline_semicolon_comments_cannot_open_brace_comments() {
        let data = b"[Event \"A\"]\n\n1. e4 ; { ignored\n[Event \"B\"]\n\n1. d4\n";
        let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
        assert_eq!(ranges.len(), 2);
        assert_eq!(
            &data[ranges[0].start as usize..ranges[0].end as usize],
            b"[Event \"A\"]\n\n1. e4 ; { ignored\n"
        );
        assert_eq!(
            &data[ranges[1].start as usize..ranges[1].end as usize],
            b"[Event \"B\"]\n\n1. d4\n"
        );
    }

    #[test]
    fn semicolons_and_braces_inside_comments_and_quoted_movetext_keep_their_context() {
        let data = b"[Event \"A\"]\n\n1. e4 { ; remains a brace comment\n} \"quoted ; { ignored\" e5\n[Event \"B\"]\n\n1. d4\n";
        let ranges = scan_games(Cursor::new(data)).expect("scan PGN");
        assert_eq!(ranges.len(), 2);
        assert_eq!(
            &data[ranges[0].start as usize..ranges[0].end as usize],
            b"[Event \"A\"]\n\n1. e4 { ; remains a brace comment\n} \"quoted ; { ignored\" e5\n"
        );
    }

    #[test]
    fn line_comments_and_unclosed_brace_comments_are_handled_explicitly() {
        let data =
            b"  ; { [Event \"ignored\"]\n\t% [Event \"ignored too\"]\n[Event \"A\"]\n\n1. e4\n";
        assert_eq!(scan_games(Cursor::new(data)).expect("scan PGN").len(), 1);
        assert!(scan_games(Cursor::new(
            b"[Event \"A\"]\n\n1. e4 {unterminated".as_slice()
        ))
        .is_err());
        let comment_close = b"[Event \"A\"]\n\n1. e4 {\n; }\n[Event \"B\"]\n\n1. d4\n";
        assert_eq!(
            scan_games(Cursor::new(comment_close))
                .expect("brace closes inside comment")
                .len(),
            2
        );
    }

    #[test]
    fn oversized_line_fails_before_string_allocation() {
        for (content_bytes, newline, expected_ok) in [
            (MAX_LINE_LEN - 1, true, true),
            (MAX_LINE_LEN, false, true),
            (MAX_LINE_LEN, true, false),
            (MAX_LINE_LEN + 1, false, false),
        ] {
            let mut data = vec![b'x'; content_bytes];
            if newline {
                data.push(b'\n');
            }
            assert_eq!(scan_games(Cursor::new(data)).is_ok(), expected_ok);
        }
    }

    #[test]
    fn scan_file_accepts_a_generated_300_mib_pgn() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("large.pgn");
        let file = File::create(&path).expect("create large PGN");
        let mut writer = BufWriter::new(file);
        writer
            .write_all(b"% generated without a corpus-sized fixture\n")
            .expect("write PGN preface");
        let mut comment_line = vec![b'a'; MAX_LINE_LEN - 1];
        comment_line.push(b'\n');
        for game in 0..301 {
            writeln!(writer, "[Event \"{game}\"]\n\n1. e4 {{").expect("write game header");
            writer
                .write_all(&comment_line)
                .expect("write bounded comment line");
            writer.write_all(b"} e5 1/2-1/2\n\n").expect("finish game");
        }
        writer.flush().expect("flush large PGN");

        let snapshot = snapshot_for(&directory, &path);
        let read_file = snapshot.file.try_clone().expect("clone PGN descriptor");
        assert!(snapshot.revision.size > 300 * 1024 * 1024);
        let expected_size = snapshot.revision.size;
        let (_, games) = scan_file(&snapshot, &CancellationToken::new()).expect("scan large PGN");
        assert_eq!(games.len(), 301);
        assert_eq!(games[300].end, expected_size);
        let late_page = read_ranges(read_file, games[300..].to_vec(), &CancellationToken::new())
            .expect("read final game");
        assert_eq!(late_page.len(), 1);
        assert!(late_page[0].pgn.starts_with("[Event \"300\"]"));
        assert!(late_page[0].pgn.ends_with("} e5 1/2-1/2\n\n"));
    }

    #[test]
    fn scan_file_reads_a_late_page_beyond_100_000_games() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("many-games.pgn");
        let file = File::create(&path).expect("create many-game PGN");
        let mut writer = BufWriter::new(file);
        for game in 0..100_005 {
            writeln!(writer, "[Event \"{game}\"]\n\n1. e4\n").expect("write game");
        }
        writer.flush().expect("flush many-game PGN");

        let snapshot = snapshot_for(&directory, &path);
        let read_file = snapshot.file.try_clone().expect("clone PGN descriptor");
        let (_, games) =
            scan_file(&snapshot, &CancellationToken::new()).expect("scan many-game PGN");
        assert_eq!(games.len(), 100_005);
        let late_page = read_ranges(
            read_file,
            games[100_000..100_005].to_vec(),
            &CancellationToken::new(),
        )
        .expect("read late page");
        assert_eq!(late_page.len(), 5);
        assert!(late_page[0].pgn.contains("[Event \"100000\"]"));
        assert!(late_page[4].pgn.contains("[Event \"100004\"]"));
    }

    #[tokio::test]
    async fn cache_hits_share_range_storage() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("cache.pgn");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
        let resolved = resolved_for(&directory, &path);
        let repository = PgnRepository::default();
        let (_, scanned) = scan_current(
            resolved.pgn_snapshot().expect("first snapshot"),
            &repository,
            &CancellationToken::new(),
        )
        .await
        .expect("initial scan");
        let (_, hit) = scan_current(
            resolved.pgn_snapshot().expect("second snapshot"),
            &repository,
            &CancellationToken::new(),
        )
        .await
        .expect("cached scan");
        assert!(Arc::ptr_eq(&scanned, &hit));
    }

    #[test]
    fn post_epoch_revision_string_keeps_unsigned_mtime_digits() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("timed.pgn");
        std::fs::write(&path, b"1. e4 *").expect("write PGN");
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("open PGN")
            .set_modified(std::time::SystemTime::UNIX_EPOCH + Duration::from_secs(1))
            .expect("set post-epoch mtime");
        let snapshot = snapshot_for(&directory, &path);
        let metadata = std::fs::metadata(&path).expect("PGN metadata");
        assert_eq!(snapshot.revision.size, metadata.len());
        assert_eq!(
            snapshot.revision.mtime_nanos,
            i128::try_from(
                metadata
                    .modified()
                    .expect("PGN mtime")
                    .duration_since(std::time::SystemTime::UNIX_EPOCH)
                    .expect("post-epoch mtime")
                    .as_nanos()
            )
            .expect("mtime fits signed nanoseconds")
        );
        assert!(snapshot.revision.mtime_nanos > 0);
        let rendered = revision_string(&snapshot);
        let (device, inode) = snapshot.identity.pair();
        assert_eq!(
            rendered,
            format!(
                "{device}:{inode}:{}:{}:{}",
                snapshot.revision.size,
                snapshot.revision.mtime_nanos,
                snapshot.revision.ctime_nanos
            )
        );
        let mtime = snapshot.revision.mtime_nanos.to_string();
        assert!(
            !mtime.starts_with('-'),
            "post-1970 mtime digits must stay unsigned: {mtime}"
        );
    }

    /// A same-length in-place rewrite that restores the last-write timestamp must still miss the
    /// offset cache. On Unix the inode `ctime` moves; on Windows the open handle's `ChangeTime`
    /// does. The rewrite goes through the pathname (`std::fs::write`) so identity, size and mtime
    /// stay equal and only the change stamp separates the two snapshots.
    #[tokio::test]
    async fn same_length_rewrite_restoring_mtime_misses_offset_cache() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("rewrite.pgn");
        let two_games = b"[Event \"A\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n";
        std::fs::write(&path, two_games).expect("write two-game PGN");
        let resolved = resolved_for(&directory, &path);

        let first_mtime = std::fs::metadata(&path)
            .expect("read metadata")
            .modified()
            .expect("read modified time");
        let first = resolved.pgn_snapshot().expect("first snapshot");
        let first_identity = first.identity.clone();
        let first_revision = first.revision.clone();
        let repository = PgnRepository::default();
        let (_, first_games) = scan_current(first, &repository, &CancellationToken::new())
            .await
            .expect("initial scan");
        assert_eq!(first_games.len(), 2);

        // A one-game PGN padded with trailing whitespace to the exact byte length of the two-game
        // file, so the rewrite preserves `size` and cannot be blamed on a length change.
        let mut one_game = b"[Event \"A\"]\n\n1. e4\n".to_vec();
        one_game.resize(two_games.len(), b' ');
        std::fs::write(&path, &one_game).expect("same-length in-place rewrite");
        std::fs::OpenOptions::new()
            .write(true)
            .open(&path)
            .expect("open rewrite for timestamp restore")
            .set_modified(first_mtime)
            .expect("restore last-write timestamp");

        let second = resolved.pgn_snapshot().expect("second snapshot");
        assert_eq!(
            second.identity, first_identity,
            "in-place rewrite keeps the same identity"
        );
        assert_eq!(
            second.revision.size, first_revision.size,
            "rewrite preserves the byte length"
        );
        assert_eq!(
            second.revision.mtime_nanos, first_revision.mtime_nanos,
            "rewrite restores the last-write timestamp"
        );
        #[cfg(windows)]
        assert_ne!(
            second.revision.ctime_nanos, first_revision.ctime_nanos,
            "ChangeTime must move when a rewrite restores LastWriteTime"
        );

        let (_, second_games) = scan_current(second, &repository, &CancellationToken::new())
            .await
            .expect("rescan after rewrite");
        assert!(
            !Arc::ptr_eq(&first_games, &second_games),
            "stale offset ranges must not be reused after the rewrite"
        );
        assert_eq!(second_games.len(), 1, "rewritten PGN holds one game");
    }

    /// Pins the Windows change stamp to an inline `GetFileInformationByHandleEx(FileBasicInfo)`
    /// query inside `pgn_snapshot_file`. Extracting it beside `windows_file_identity` would move
    /// the tokens out of the acceptance slice, so the pin reads the producer text directly.
    #[test]
    fn windows_pgn_revision_stamp_source_pin() {
        use crate::infra::blocking::source_scan::body_at_indent;

        let source = include_str!("infra/path_authority/resolved.rs");
        let slice = body_at_indent(source, "fn pgn_snapshot_file");
        assert!(
            slice.contains("GetFileInformationByHandleEx"),
            "the Windows change stamp must query the already-open handle"
        );
        assert!(
            slice.contains("ChangeTime"),
            "the Windows change stamp must be FILE_BASIC_INFO.ChangeTime"
        );
        assert!(
            !slice.contains("creation_time"),
            "the Windows change stamp must not fall back to creation_time"
        );
    }

    #[test]
    fn cache_byte_eviction_replacement_and_invalidation_account_exactly() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("cache-accounting.pgn");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
        let base = snapshot_key(&snapshot_for(&directory, &path));
        let range_bytes = std::mem::size_of::<GameRange>();
        let repository = PgnRepository {
            inner: Arc::new(std::sync::Mutex::new(PgnRepositoryInner::default())),
            edit_locks: Arc::new(KeyedLocks::default()),
            cache_byte_limit: range_bytes * 4,
        };
        let key_one = key_with_size(&base, 1);
        let key_two = key_with_size(&base, 2);
        let key_three = key_with_size(&base, 3);
        let two_ranges: Arc<[GameRange]> = vec![GameRange { start: 0, end: 1 }; 2].into();
        repository
            .retain_if_within_budget(key_one.clone(), two_ranges.clone())
            .expect("insert first scan");
        repository
            .retain_if_within_budget(key_two.clone(), two_ranges.clone())
            .expect("insert second scan");
        assert!(repository
            .get(&key_one)
            .expect("touch first scan")
            .is_some());
        repository
            .retain_if_within_budget(key_three.clone(), two_ranges)
            .expect("insert third scan");
        assert!(repository.get(&key_one).expect("read first scan").is_some());
        assert!(repository
            .get(&key_two)
            .expect("read evicted scan")
            .is_none());
        assert!(repository
            .get(&key_three)
            .expect("read third scan")
            .is_some());

        let one_range: Arc<[GameRange]> = vec![GameRange { start: 0, end: 1 }].into();
        repository
            .retain_if_within_budget(key_one.clone(), one_range)
            .expect("replace first scan");
        assert_eq!(
            repository.inner().expect("inspect cache").retained_bytes,
            range_bytes * 3
        );
        repository
            .invalidate(&base.identity)
            .expect("invalidate identity");
        let inner = repository.inner().expect("inspect invalidated cache");
        assert!(inner.cache.is_empty());
        assert_eq!(inner.retained_bytes, 0);
    }

    #[tokio::test]
    async fn oversized_scan_is_returned_but_not_retained() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("oversized-cache.pgn");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n[Event \"B\"]\n\n1. d4\n")
            .expect("write PGN");
        let resolved = resolved_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot PGN");
        let read_file = snapshot.file.try_clone().expect("clone PGN descriptor");
        let range_bytes = std::mem::size_of::<GameRange>();
        let repository = PgnRepository {
            inner: Arc::new(std::sync::Mutex::new(PgnRepositoryInner::default())),
            edit_locks: Arc::new(KeyedLocks::default()),
            cache_byte_limit: range_bytes,
        };
        let (key, ranges) = scan_current(snapshot, &repository, &CancellationToken::new())
            .await
            .expect("scan remains available to caller");
        assert_eq!(ranges.len(), 2);
        let games = read_ranges(read_file, ranges.to_vec(), &CancellationToken::new())
            .expect("read returned ranges");
        assert!(games[0].pgn.starts_with("[Event \"A\"]"));
        assert!(games[1].pgn.starts_with("[Event \"B\"]"));
        assert!(repository.get(&key).expect("read cache").is_none());
        assert_eq!(repository.inner().expect("inspect cache").retained_bytes, 0);
    }

    #[tokio::test]
    async fn held_accepted_write_caller_dropped_commits_and_invalidates_cache() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("write-held.pgn");
        std::fs::write(&path, b"[Event \"Initial\"]\n\n1. e4\n").expect("write PGN");
        let resolved = writable_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot");

        let app = mock_app();
        let state = app.state::<AppState>();
        let repository = state.pgn_repository.clone();
        let operations = state.operations.clone();

        // Warm the cache so we can verify post-worker invalidation
        let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
            .await
            .expect("warm cache");
        assert!(repository.get(&old_key).unwrap().is_some());
        // Install bounded hook on the worker
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_edit_worker_hook(Some(hook))
            .expect("set edit hook");

        let lease = operations.accept("write_game").unwrap();
        let replacement = "[Event \"Updated\"]\n\n1. d4 d5 1-0\n".to_string();
        let expected_stamp = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &repository,
        )
        .await
        .expect("read initial game")
        .stamp;
        let caller_task = tokio::spawn(write_game_core(
            lease,
            resolved,
            0,
            replacement,
            WriteExpectation::Game {
                stamp: expected_stamp,
            },
            repository.clone(),
            None,
        ));

        // Wait until worker is actively inside the blocking edit task
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("timeout waiting for worker entry")
            .expect("worker must enter blocking task");

        // Drop the caller future while the accepted worker is running
        caller_task.abort();
        let _ = caller_task.await;

        // Release the worker to finish commit and invalidation
        drop(release);

        let drained = tokio::task::spawn_blocking(move || {
            operations.wait_for_drain(Duration::from_secs(5)).unwrap()
        })
        .await
        .unwrap();
        assert!(drained, "operations must drain after held write");

        // Assert exact old cached identity was invalidated and removed
        assert!(
            repository.get(&old_key).unwrap().is_none(),
            "exact old cache identity must be invalidated"
        );

        let content = std::fs::read_to_string(&path).expect("read committed file");
        assert!(
            content.contains("[Event \"Updated\"]"),
            "file on disk must contain the updated game"
        );
    }

    #[tokio::test]
    async fn a_cache_invalidation_failure_after_the_replacement_reports_a_committed_write() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("invalidation.pgn");
        std::fs::write(&path, b"[Event \"Initial\"]\n\n1. e4\n").expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let repository = state.pgn_repository.clone();
        let expected_stamp = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &repository,
        )
        .await
        .expect("read initial game")
        .stamp;
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_edit_worker_hook(Some(hook))
            .expect("set edit hook");

        let write = tokio::spawn(write_game_core(
            state.operations.accept("write_game").expect("accept write"),
            writable_for(&directory, &path),
            0,
            "[Event \"Updated\"]\n\n1. d4\n".to_string(),
            WriteExpectation::Game {
                stamp: expected_stamp,
            },
            repository.clone(),
            None,
        ));
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("timeout waiting for worker entry")
            .expect("worker must enter blocking task");
        // Poison the repository lock while the edit is held, so only the invalidation that
        // follows the installed replacement can fail.
        let inner = Arc::clone(&repository.inner);
        let poisoner = std::thread::spawn(move || {
            let _guard = inner.lock().expect("repository lock");
            panic!("poison the PGN repository lock");
        });
        assert!(poisoner.join().is_err());
        drop(release);

        let error = write
            .await
            .expect("write task")
            .expect_err("the cache cannot be invalidated");
        assert!(
            matches!(
                error,
                Error::CommittedDurabilityUncertain(
                    crate::error::DurabilityStage::PgnCacheInvalidation
                )
            ),
            "unexpected error: {error:?}"
        );
        assert_eq!(
            std::fs::read_to_string(&path).expect("replaced PGN"),
            "[Event \"Updated\"]\n\n1. d4\n"
        );
    }

    #[tokio::test]
    async fn held_accepted_delete_caller_dropped_commits_and_invalidates_cache() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("delete-held.pgn");
        std::fs::write(
            &path,
            b"[Event \"First\"]\n\n1. e4\n\n[Event \"Second\"]\n\n1. d4\n",
        )
        .expect("write PGN");
        let resolved = writable_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot");

        let app = mock_app();
        let state = app.state::<AppState>();
        let repository = state.pgn_repository.clone();
        let operations = state.operations.clone();

        // Warm the cache
        let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
            .await
            .expect("warm cache");
        assert!(repository.get(&old_key).unwrap().is_some());
        let expected = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &repository,
        )
        .await
        .expect("read game selected for delete");

        // Install bounded hook on the worker
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_edit_worker_hook(Some(hook))
            .expect("set edit hook");

        let lease = operations.accept("delete_game").unwrap();
        let caller_task = tokio::spawn(delete_game_core(
            lease,
            resolved,
            0,
            expected.stamp,
            expected.revision,
            repository.clone(),
            None,
        ));

        // Wait until worker is actively inside the blocking edit task
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("timeout waiting for worker entry")
            .expect("worker must enter blocking task");

        // Drop the caller future while the accepted worker is running
        caller_task.abort();
        let _ = caller_task.await;

        // Release the worker to finish commit and invalidation
        drop(release);

        let drained = tokio::task::spawn_blocking(move || {
            operations.wait_for_drain(Duration::from_secs(5)).unwrap()
        })
        .await
        .unwrap();
        assert!(drained, "operations must drain after held delete");

        // Assert exact old cached identity was invalidated and removed
        assert!(
            repository.get(&old_key).unwrap().is_none(),
            "exact old cache identity must be invalidated"
        );

        let content = std::fs::read_to_string(&path).expect("read committed file");
        assert!(
            !content.contains("[Event \"First\"]") && content.contains("[Event \"Second\"]"),
            "file on disk must have first game deleted and second game preserved"
        );
    }

    #[tokio::test]
    async fn held_accepted_write_caller_dropped_with_uncertain_durability_invalidates_cache() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("write-uncertain.pgn");
        std::fs::write(&path, b"[Event \"Initial\"]\n\n1. e4\n").expect("write PGN");
        let resolved = writable_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot");

        let app = mock_app();
        let state = app.state::<AppState>();
        let repository = state.pgn_repository.clone();
        let operations = state.operations.clone();

        // Warm the cache
        let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
            .await
            .expect("warm cache");
        assert!(repository.get(&old_key).unwrap().is_some());

        // Configure atomic file injector for parent sync fault (committed durability uncertain)
        repository
            .set_atomic_file_injector(Some(std::sync::Arc::new(
                crate::infra::fs::ParentSyncFault("injected sync fault"),
            )))
            .expect("set atomic injector");

        // Install bounded hook on the worker
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_edit_worker_hook(Some(hook))
            .expect("set edit hook");

        let lease = operations.accept("write_game").unwrap();
        let replacement = "[Event \"Updated\"]\n\n1. d4 d5 1-0\n".to_string();
        let expected_stamp = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &repository,
        )
        .await
        .expect("read initial game")
        .stamp;
        let caller_task = tokio::spawn(write_game_core(
            lease,
            resolved,
            0,
            replacement,
            WriteExpectation::Game {
                stamp: expected_stamp,
            },
            repository.clone(),
            None,
        ));

        // Wait until worker is actively inside the blocking edit task
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("timeout waiting for worker entry")
            .expect("worker must enter blocking task");

        // Drop the caller future
        caller_task.abort();
        let _ = caller_task.await;

        // Release the worker
        drop(release);

        let drained = tokio::task::spawn_blocking(move || {
            operations.wait_for_drain(Duration::from_secs(5)).unwrap()
        })
        .await
        .unwrap();
        assert!(drained, "operations must drain after held write");

        // Assert exact old cached identity was invalidated despite durability uncertainty
        assert!(
            repository.get(&old_key).unwrap().is_none(),
            "cache identity must be invalidated on committed durability uncertainty"
        );

        let content = std::fs::read_to_string(&path).expect("read committed file");
        assert!(
            content.contains("[Event \"Updated\"]"),
            "committed file must be on disk"
        );
    }

    async fn queued_edit_shutdown_preserves_file(write: bool) {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join(if write {
            "queued-write.pgn"
        } else {
            "queued-delete.pgn"
        });
        let original = b"[Event \"First\"]\n\n1. e4\n\n[Event \"Second\"]\n\n1. d4\n";
        std::fs::write(&path, original).expect("write PGN");
        let resolved = writable_for(&directory, &path);
        let snapshot = resolved.pgn_snapshot().expect("snapshot");
        let identity = snapshot.identity.clone();
        let app = mock_app();
        let state = app.state::<AppState>();
        let repository = state.pgn_repository.clone();
        let operations = state.operations.clone();
        let (old_key, _) = scan_current(snapshot, &repository, &CancellationToken::new())
            .await
            .expect("warm cache");
        let lock = repository.edit_lock(identity).expect("edit lock");
        let held = lock.lock().await;
        let waiting = repository
            .observe_edit_lock_wait()
            .expect("observe edit wait");
        let expected = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &repository,
        )
        .await
        .expect("read game before queued edit");
        let lease = operations
            .accept(if write { "write_game" } else { "delete_game" })
            .expect("accept edit");
        let task = if write {
            let write_repository = repository.clone();
            tokio::spawn(async move {
                write_game_core(
                    lease,
                    resolved,
                    0,
                    "[Event \"Replacement\"]\n\n1. c4\n".into(),
                    WriteExpectation::Game {
                        stamp: expected.stamp.clone(),
                    },
                    write_repository,
                    None,
                )
                .await
                .map(|_| ())
            })
        } else {
            tokio::spawn(delete_game_core(
                lease,
                resolved,
                0,
                expected.stamp,
                expected.revision,
                repository.clone(),
                None,
            ))
        };
        tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .expect("edit wait timeout")
            .expect("edit reached held lock");
        operations
            .seal_and_request_cancellation()
            .expect("request shutdown cancellation");
        let error = tokio::time::timeout(Duration::from_secs(5), task)
            .await
            .expect("queued edit must stop while lock remains held")
            .expect("join queued edit")
            .expect_err("queued edit must cancel");
        assert!(matches!(error, Error::Cancellation));
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
        assert!(
            repository.get(&old_key).expect("read cache").is_some(),
            "pre-mutation cancellation must preserve the current scan cache"
        );
        drop(held);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn shutdown_cancels_write_queued_at_actual_edit_lock() {
        queued_edit_shutdown_preserves_file(true).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn shutdown_cancels_delete_queued_at_actual_edit_lock() {
        queued_edit_shutdown_preserves_file(false).await;
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn active_production_scan_serializes_as_cancellation() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("cancelled.pgn");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4\n").expect("write PGN");
        let repository = PgnRepository::default();
        let (hook, entered, release) = BoundedHook::new();
        repository
            .set_scan_line_hook(Some(hook))
            .expect("set scan hook");
        let cancellation = CancellationToken::new();
        let worker_token = cancellation.clone();
        let task = tokio::spawn(async move {
            count_pgn_games_core(resolved_for(&directory, &path), &worker_token, &repository).await
        });
        tokio::time::timeout(Duration::from_secs(5), entered)
            .await
            .expect("scan entry timeout")
            .expect("scan entered");
        cancellation.cancel();
        release.send(()).expect("release scan");
        let error = task
            .await
            .expect("join active scan")
            .expect_err("cancelled scan must fail");
        assert!(matches!(error, Error::Cancellation));
        let serialized = serde_json::to_value(&error).expect("serialize cancellation");
        assert_eq!(serialized["category"], "cancellation");
    }

    #[test]
    fn malformed_scans_remain_io_errors() {
        let malformed = scan_games(Cursor::new(b"[Event \"A\"]\n\n{ open\n"))
            .expect_err("unclosed comment must be malformed");
        assert_eq!(malformed.kind(), io::ErrorKind::InvalidData);
        let serialized = serde_json::to_value(Error::from(malformed)).expect("serialize I/O");
        assert_eq!(serialized["category"], "io");
    }

    #[test]
    fn read_and_seek_errors_propagate_without_retrying() {
        struct FailingRead;
        impl Read for FailingRead {
            fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
                Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "read failure",
                ))
            }
        }
        impl Seek for FailingRead {
            fn seek(&mut self, _: SeekFrom) -> io::Result<u64> {
                Ok(0)
            }
        }
        struct FailingSeek;
        impl Read for FailingSeek {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                let bom = [0xEF, 0xBB, 0xBF];
                buffer[..bom.len()].copy_from_slice(&bom);
                Ok(bom.len())
            }
        }
        impl Seek for FailingSeek {
            fn seek(&mut self, _: SeekFrom) -> io::Result<u64> {
                Err(io::Error::other("seek failure"))
            }
        }
        assert_eq!(
            scan_games(FailingRead).expect_err("read error").kind(),
            io::ErrorKind::PermissionDenied
        );
        assert_eq!(
            scan_games(FailingSeek).expect_err("seek error").kind(),
            io::ErrorKind::Other
        );
    }

    fn single_scan_range_bytes(data: &[u8]) -> Vec<u8> {
        let ranges = scan_games(Cursor::new(data)).expect("scan range");
        assert_eq!(ranges.len(), 1, "fixture must be one scanner range");
        data[ranges[0].start as usize..ranges[0].end as usize].to_vec()
    }

    fn lex_scanned_range(data: &[u8]) -> Result<Vec<crate::lexer::Token>, Error> {
        let range = single_scan_range_bytes(data);
        let text = std::str::from_utf8(&range).expect("range is UTF-8");
        crate::lexer::lex_pgn_cancellable(text, None)
    }

    fn for_each_line_ending(pgn: &str, mut body: impl FnMut(&[u8])) {
        body(pgn.as_bytes());
        body(pgn.replace('\n', "\r\n").as_bytes());
    }

    fn assert_more_than_one_game(result: Result<Vec<crate::lexer::Token>, Error>) {
        assert!(
            matches!(
                result,
                Err(Error::InvalidInput(ref message)) if message == MORE_THAN_ONE_GAME
            ),
            "expected more-than-one-game refusal, got {result:?}"
        );
    }

    #[test]
    fn headed_blank_line_range_lexes_all_four_moves() {
        for_each_line_ending("[Event \"A\"]\n\n1. e4 e5\n\n2. Nf3 Nc6 *\n", |data| {
            let tokens = lex_scanned_range(data).expect("headed blank-line game");
            let sans: Vec<_> = tokens
                .iter()
                .filter_map(|token| match token {
                    crate::lexer::Token::San(san) => Some(san.as_str()),
                    _ => None,
                })
                .collect();
            assert_eq!(sans, ["e4", "e5", "Nf3", "Nc6"], "data={data:?}");
        });
    }

    #[test]
    fn refuse_multi_game_range_allows_empty_and_one_game() {
        assert!(matches!(
            refuse_multi_game_range(b"  \n% escape\n\n"),
            Ok(())
        ));
        assert!(matches!(refuse_multi_game_range(b"1. e4 *\n"), Ok(())));
        let error = refuse_multi_game_range(b"1. e4 *\n\n1. d4 *\n").unwrap_err();
        assert!(
            matches!(
                error,
                Error::InvalidInput(ref message) if message == MORE_THAN_ONE_GAME
            ),
            "expected more-than-one-game refusal, got {error:?}"
        );
    }

    #[test]
    fn tagless_two_game_range_is_refused() {
        for_each_line_ending("1. e4 *\n\n1. d4 *\n", |data| {
            assert_more_than_one_game(lex_scanned_range(data));
        });
    }

    #[test]
    fn clk_line_range_is_refused() {
        for_each_line_ending(
            "[Event \"A\"]\n\n1. e4 e5\n[%clk 0:01]\n2. Nf3 Nc6 *\n",
            |data| {
                assert_more_than_one_game(lex_scanned_range(data));
            },
        );
    }

    #[test]
    fn comment_and_semicolon_remainders_are_refused() {
        for remainder in ["{comment}", "; comment"] {
            for_each_line_ending(&format!("1. e4 *\n\n{remainder}\n"), |data| {
                assert_more_than_one_game(lex_scanned_range(data));
            });
        }
    }

    #[test]
    fn percent_escape_and_whitespace_remainders_are_accepted() {
        for remainder in ["% escape", "   \n\t"] {
            for_each_line_ending(&format!("1. e4 *\n\n{remainder}\n"), |data| {
                let tokens = lex_scanned_range(data)
                    .unwrap_or_else(|error| panic!("accepted remainder {remainder:?}: {error}"));
                let sans: Vec<_> = tokens
                    .iter()
                    .filter_map(|token| match token {
                        crate::lexer::Token::San(san) => Some(san.as_str()),
                        _ => None,
                    })
                    .collect();
                assert_eq!(sans, ["e4"], "remainder {remainder:?} data={data:?}");
            });
        }
    }

    #[test]
    fn cancelling_during_remainder_check_returns_cancellation() {
        let pgn = "1. e4 *\n\n1. d4 *\n";
        let token = CancellationToken::new();
        let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
        let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
        let thread_token = token.clone();
        let pgn_owned = pgn.to_string();
        let worker = std::thread::spawn(move || {
            set_test_remainder_check_hook(Some(RemainderCheckHook {
                entered: entered_tx,
                release: release_rx,
            }));
            struct Cleanup;
            impl Drop for Cleanup {
                fn drop(&mut self) {
                    set_test_remainder_check_hook(None);
                }
            }
            let _cleanup = Cleanup;
            crate::lexer::lex_pgn_cancellable(&pgn_owned, Some(&thread_token))
        });
        entered_rx
            .recv_timeout(Duration::from_secs(5))
            .expect("remainder check must start");
        token.cancel();
        let _ = release_tx.send(());
        let result = worker.join().expect("worker thread must complete");
        assert!(
            matches!(result, Err(Error::Cancellation)),
            "expected cancellation during remainder check, got {result:?}"
        );
    }

    #[tokio::test]
    async fn write_game_core_refuses_a_two_game_range_without_changing_bytes() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("two-game.pgn");
        let original = b"1. e4 *\n\n1. d4 *\n";
        std::fs::write(&path, original).expect("write two-game PGN");
        let app = mock_app();
        let state = app.state::<AppState>();
        let current = read_game_core(
            writable_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read original range");
        let lease = state.operations.accept("write_game").expect("accept write");
        let result = write_game_core(
            lease,
            writable_for(&directory, &path),
            0,
            "1. c4 *\n".into(),
            WriteExpectation::Game {
                stamp: current.stamp,
            },
            state.pgn_repository.clone(),
            None,
        )
        .await;
        assert!(
            matches!(
                result,
                Err(Error::InvalidInput(ref message)) if message == MORE_THAN_ONE_GAME
            ),
            "expected save refusal, got {result:?}"
        );
        assert_eq!(std::fs::read(&path).expect("read unchanged PGN"), original);
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn write_game_core_replaces_a_one_game_range() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("one-game.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write one-game PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
        let submitted = "[Event \"B\"]\n\n1. d4 *\n";
        write_through_capability(&app, &handle, 0, submitted.into())
            .await
            .expect("write over one-game range");
        assert_eq!(
            std::fs::read_to_string(&path)
                .expect("read written PGN")
                .trim(),
            submitted.trim()
        );
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn write_game_core_still_appends() {
        use crate::infra::path_authority::PathAuthority;

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("append.pgn");
        let registry = directory.path().join("registry.json");
        std::fs::write(&path, b"[Event \"A\"]\n\n1. e4 *\n").expect("write one-game PGN");
        let mut authority = PathAuthority::open(registry, vec![]).expect("open authority");
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state
            .pgn_path_authority
            .install(authority)
            .expect("path authority lock");
        append_through_capability(&app, &handle, 1, "[Event \"B\"]\n\n1. d4 *\n".into())
            .await
            .expect("append after one-game range");
        let body = std::fs::read_to_string(&path).expect("read appended PGN");
        assert!(body.contains("[Event \"A\"]"));
        assert!(body.contains("[Event \"B\"]"));
    }

    #[tokio::test]
    #[cfg(unix)]
    async fn a_game_edit_saves_the_file_before_it_once_per_hour() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, PathAuthority,
        };

        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("edit.pgn");
        let original = "[Event \"A\"]\n\n1. e4 *\n";
        std::fs::write(&path, original).expect("write one-game PGN");
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        let store = Arc::new(crate::version_history::store::VersionStore::open(
            ensure_app_owned_default_dir(
                &AppDataDir::for_test(directory.path()),
                AppOwnedDefaultRoot::VersionHistory,
            )
            .unwrap(),
        ));
        state
            .pgn_repository
            .initialize_version_history(Arc::clone(&store))
            .unwrap();
        let key = handle.path_ref().id.clone();

        write_through_capability(&app, &handle, 0, "[Event \"B\"]\n\n1. d4 *\n".into())
            .await
            .unwrap();
        write_through_capability(&app, &handle, 0, "[Event \"C\"]\n\n1. c4 *\n".into())
            .await
            .unwrap();
        let versions = store.list(&key).unwrap();
        assert_eq!(
            versions.len(),
            1,
            "the second edit within the hour adds no version"
        );
        assert_eq!(versions[0].game_count, 1);
        let saved = store
            .with_version(&key, &versions[0].id, |access| {
                let mut text = String::new();
                std::io::Read::read_to_string(&mut access.open_payload()?, &mut text)?;
                Ok(text)
            })
            .unwrap();
        assert_eq!(
            saved, original,
            "the version holds the file before the first edit"
        );
        assert!(std::fs::read_to_string(&path)
            .unwrap()
            .contains("[Event \"C\"]"));
    }

    #[test]
    fn streaming_pgn_game_counter_matches_scan_game_ranges_at_every_split_point() {
        let payload = concat!(
            "\u{FEFF}",
            "; leading line comment\r\n",
            "% escape line before first game\r\n",
            "[Event \"Cup {Final}\"]\r\n",
            "[White \"Łukasz\"]\r\n",
            "[Black \"Müller\"]\r\n",
            "\r\n",
            "1. e4 e5 { multi-line comment\r\n",
            "[Event \"Fake inside brace comment\"]\r\n",
            "still comment } 2. Nf3 Nc6 1-0\r\n",
            "\r\n",
            "; [Event \"Commented out game\"]\r\n",
            "% [Event \"Escaped out game\"]\r\n",
            "[Event \"Second Game\"]\r\n",
            "[Site \"https://lichess.org/AbCdEfGh\"]\r\n",
            "\r\n",
            "1. d4 d5 1/2-1/2\r\n",
            "\r\n",
            "[Event \"Third Game\"]\n",
            "\n",
            "1. c4 *"
        )
        .as_bytes();
        let expected = scan_game_ranges(io::Cursor::new(payload), &CancellationToken::new())
            .expect("valid PGN payload must scan")
            .len() as u32;
        assert_eq!(expected, 3);

        for split in 0..=payload.len() {
            let mut counter = StreamingPgnGameCounter::new();
            counter.push_bytes(&payload[..split]);
            counter.push_bytes(&payload[split..]);
            assert_eq!(
                counter.finish(),
                expected,
                "count mismatch at 2-way split {split}"
            );
        }

        for chunk_size in [1, 2, 3, 7, 19] {
            let mut counter = StreamingPgnGameCounter::new();
            for chunk in payload.chunks(chunk_size) {
                counter.push_bytes(chunk);
            }
            assert_eq!(
                counter.finish(),
                expected,
                "count mismatch for chunk_size {chunk_size}"
            );
        }
    }

    #[test]
    fn streaming_pgn_game_counter_stops_on_overlong_line_and_reads_non_utf8_lines() {
        let mut overlong_counter = StreamingPgnGameCounter::new();
        overlong_counter.push_bytes(b"[Event \"One\"]\n\n1. e4 e5 *\n\n");
        assert_eq!(overlong_counter.count, 1);
        let huge = vec![b'a'; MAX_LINE_LEN + 16];
        overlong_counter.push_bytes(&huge);
        overlong_counter.push_bytes(b"\n[Event \"Two\"]\n\n1. d4 d5 *\n");
        assert_eq!(overlong_counter.finish(), 1);

        let mut utf8_counter = StreamingPgnGameCounter::new();
        utf8_counter.push_bytes(b"[Event \"One\"]\n\n1. e4 e5 *\n\n");
        assert_eq!(utf8_counter.count, 1);
        utf8_counter.push_bytes(b"\xff\xfe\n[Event \"Two\"]\n\n1. d4 d5 *\n");
        assert_eq!(utf8_counter.finish(), 2);
    }

    // f-20261202-06 / d-20261203-14: Windows-1252 (Latin-1) PGN files in the file library.
    const LATIN1_GAME: &[u8] =
        b"[White \"M\xfcller\"]\r\n[Black \"M\xc3\xb6ller\"]\r\n\r\n1. e4 {Er\xf6ffnung \x80} *\r\n\r\n";
    const LATIN1_GAME_TEXT: &str =
        "[White \"M\u{fc}ller\"]\r\n[Black \"M\u{f6}ller\"]\r\n\r\n1. e4 {Er\u{f6}ffnung \u{20ac}} *\r\n\r\n";
    const UTF8_GAME: &[u8] = b"[White \"B\"]\n\n1. d4 *\n";

    fn latin1_file() -> Vec<u8> {
        [LATIN1_GAME, UTF8_GAME].concat()
    }

    #[test]
    fn decode_pgn_lines_reads_each_line_on_its_own_and_keeps_line_ends() {
        assert!(matches!(
            crate::db::decode_pgn_lines(UTF8_GAME),
            std::borrow::Cow::Borrowed(_)
        ));
        // One game mixing a UTF-8 line ("Möller") with Windows-1252 lines: a whole-slice decode
        // would turn the UTF-8 line into mojibake.
        assert_eq!(crate::db::decode_pgn_lines(LATIN1_GAME), LATIN1_GAME_TEXT);
    }

    #[test]
    fn latin1_file_scans_and_counts_to_raw_byte_ranges() {
        let data = latin1_file();
        let ranges = scan_games(Cursor::new(&data)).expect("Latin-1 file scans");
        let second = LATIN1_GAME.len() as u64;
        let ranges: Vec<_> = ranges
            .iter()
            .map(|range| (range.start, range.end))
            .collect();
        assert_eq!(ranges, vec![(0, second), (second, data.len() as u64)]);
        let mut counter = StreamingPgnGameCounter::new();
        counter.push_bytes(&data);
        assert_eq!(counter.finish(), 2);
    }

    #[tokio::test]
    async fn latin1_games_read_as_text_with_raw_byte_stamps() {
        let directory = tempfile::tempdir().expect("temporary directory");
        let path = directory.path().join("latin1.pgn");
        std::fs::write(&path, latin1_file()).expect("write PGN");
        let app = mock_app();
        let state = app.state::<AppState>();

        let page = read_games_core(
            resolved_for(&directory, &path),
            0,
            1,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read Latin-1 page");
        assert_eq!(page.len(), 2);
        assert_eq!(page[0].pgn, LATIN1_GAME_TEXT);
        assert_eq!(page[0].stamp, game_stamp(LATIN1_GAME));
        assert_eq!(page[1].pgn.as_bytes(), UTF8_GAME);
        assert_eq!(page[1].stamp, game_stamp(UTF8_GAME));

        let single = read_game_core(
            resolved_for(&directory, &path),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .expect("read Latin-1 game");
        assert_eq!(single.pgn, LATIN1_GAME_TEXT);
        assert_eq!(single.stamp, game_stamp(LATIN1_GAME));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn latin1_game_saves_and_tag_edits_with_its_read_stamp() {
        use crate::infra::path_authority::{PathAuthority, PathOperation};
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("latin1-edit.pgn");
        let original = [LATIN1_GAME, LATIN1_GAME, UTF8_GAME].concat();
        std::fs::write(&path, &original).unwrap();
        let mut authority =
            PathAuthority::open(directory.path().join("registry.json"), vec![]).unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();

        let read = read_game_core(
            resolve_pgn(&state, &handle, PathOperation::ReadPgn).unwrap(),
            0,
            &CancellationToken::new(),
            &state.pgn_repository,
        )
        .await
        .unwrap();
        set_game_section(
            handle.clone(),
            0,
            Some("Er\u{f6}ffnung".into()),
            read.stamp,
            read.revision,
            app.state(),
        )
        .await
        .expect("tag edit with the stamp a read returned");
        let edited = "[White \"M\u{fc}ller\"]\r\n[Black \"M\u{f6}ller\"]\r\n[Section \"Er\u{f6}ffnung\"]\r\n\r\n1. e4 {Er\u{f6}ffnung \u{20ac}} *\r\n\r\n";
        assert_eq!(
            std::fs::read(&path).unwrap(),
            [edited.as_bytes(), LATIN1_GAME, UTF8_GAME].concat(),
            "the edited game is written as UTF-8 and the other games keep their bytes"
        );

        write_through_capability(
            &app,
            &handle,
            1,
            "[White \"W\"]\r\n\r\n1. c4 *\r\n\r\n".into(),
        )
        .await
        .expect("save with the stamp a read returned");
        assert_eq!(
            std::fs::read(&path).unwrap(),
            [
                edited.as_bytes(),
                b"[White \"W\"]\r\n\r\n1. c4 *\r\n\r\n",
                UTF8_GAME
            ]
            .concat()
        );
    }

    #[test]
    fn line_move_carries_a_latin1_heading_as_text() {
        // A Windows-1252 byte before the heading shifts decoded offsets against raw offsets.
        let games: [&[u8]; 3] = [
            b"[Event \"M\xfcller\"]\n[Section \"Er\xf6ffnung\"]\n\n1. e4 *\n\n",
            b"[Event \"B\"]\n\n1. d4 *\n\n",
            b"[Event \"C\"]\n[Section \"Zweite\"]\n\n1. c4 *\n\n",
        ];
        let data = games.concat();
        let mut source = Cursor::new(data.clone());
        let ranges = scan_games(&mut source).expect("scan Latin-1 sections");
        assert_eq!(ranges.len(), 3);
        let mut prepared = prepare_move(
            &mut source,
            &ranges,
            &movement(GameMoveKind::Line, 0, 2, false),
            &CancellationToken::new(),
        )
        .expect("prepare move");
        assert!(prepared.result.changed);
        assert_eq!(prepared.target.end, ranges[1].end);
        let mut replacement = Vec::new();
        prepared
            .replacement
            .as_file_mut()
            .seek(SeekFrom::Start(0))
            .unwrap();
        prepared
            .replacement
            .as_file_mut()
            .read_to_end(&mut replacement)
            .unwrap();
        assert_eq!(
            String::from_utf8(replacement).expect("rewritten games are UTF-8"),
            "[Event \"B\"]\n[Section \"Er\u{f6}ffnung\"]\n\n1. d4 *\n\n[Event \"M\u{fc}ller\"]\n\n1. e4 *\n\n"
        );
        assert_eq!(&data[ranges[2].start as usize..], games[2]);

        // A Latin-1 game moved behind another game without a heading change keeps its bytes
        // (the header check after index 0 reads it line by line).
        let plain: [&[u8]; 2] = [
            b"[Event \"M\xfcller\"]\n\n1. e4 *\n\n",
            b"[Event \"B\"]\n\n1. d4 *\n\n",
        ];
        let mut source = Cursor::new(plain.concat());
        let ranges = scan_games(&mut source).expect("scan Latin-1 lines");
        let mut prepared = prepare_move(
            &mut source,
            &ranges,
            &movement(GameMoveKind::Line, 0, 2, false),
            &CancellationToken::new(),
        )
        .expect("prepare move");
        assert!(prepared.result.changed);
        let mut replacement = Vec::new();
        let file = prepared.replacement.as_file_mut();
        file.seek(SeekFrom::Start(0)).unwrap();
        file.read_to_end(&mut replacement).unwrap();
        assert_eq!(replacement, [plain[1], plain[0]].concat());
    }

    async fn run_test_batch(
        state: &AppState,
        handle: &crate::infra::path_authority::FileWorkspaceHandle,
        revision: String,
        batch: PgnBatch,
    ) -> Result<PgnBatchResult, Error> {
        let lease = state.operations.accept("apply_pgn_batch")?;
        refuse_positional_collection_write(state, handle)?;
        let resolved = resolve_pgn(
            state,
            handle,
            crate::infra::path_authority::PathOperation::WritePgn,
        )?;
        let repository = state.pgn_repository.clone();
        let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), handle);
        apply_pgn_batch_core(lease, resolved, revision, batch, repository, rebind).await
    }

    fn fresh_revision_and_stamps(path: &std::path::Path) -> (String, Vec<String>) {
        let bytes = std::fs::read(path).unwrap();
        let ranges = scan_games(Cursor::new(&bytes)).unwrap();
        let stamps = ranges
            .iter()
            .map(|range| game_stamp(&bytes[range.start as usize..range.end as usize]))
            .collect();
        let directory = path.parent().unwrap();
        let snapshot = snapshot_for_dir(directory, path);
        (revision_string(&snapshot), stamps)
    }

    fn snapshot_for_dir(
        directory: &std::path::Path,
        path: &std::path::Path,
    ) -> crate::infra::path_authority::PgnSnapshot {
        let mut authority = crate::infra::path_authority::PathAuthority::open(
            directory.join("snapshot-helper-registry.json"),
            vec![],
        )
        .unwrap();
        let handle = promote_pgn_file(&mut authority, path);
        let resolved = authority
            .resolve(
                handle.path_ref(),
                crate::infra::path_authority::PathOperation::ReadPgn,
                &[],
            )
            .unwrap();
        resolved.pgn_snapshot().unwrap()
    }

    fn batch_test_setup(
        content: &[u8],
    ) -> (
        tempfile::TempDir,
        std::path::PathBuf,
        tauri::AppHandle<tauri::test::MockRuntime>,
        crate::infra::path_authority::FileWorkspaceHandle,
    ) {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("batch.pgn");
        std::fs::write(&path, content).unwrap();
        let mut authority = crate::infra::path_authority::PathAuthority::open(
            directory.path().join("registry.json"),
            vec![],
        )
        .unwrap();
        let handle = promote_pgn_file(&mut authority, &path);
        let app = mock_app();
        let state = app.state::<AppState>();
        state.pgn_path_authority.install(authority).unwrap();
        (directory, path, app, handle)
    }

    async fn run_test_pause(
        state: &AppState,
        handle: &crate::infra::path_authority::FileWorkspaceHandle,
        revision: String,
        games: Option<Vec<GameStampRef>>,
        paused: bool,
    ) -> Result<PgnBatchResult, Error> {
        let lease = state.operations.accept("set_training_paused")?;
        let resolved = resolve_pgn(
            state,
            handle,
            crate::infra::path_authority::PathOperation::WritePgn,
        )?;
        let repository = state.pgn_repository.clone();
        let rebind = PgnCapabilityRebind::new(state.pgn_path_authority.clone(), handle);
        set_training_paused_core(lease, resolved, revision, games, paused, repository, rebind).await
    }

    #[test]
    fn training_pause_reads_the_last_training_tag_ignoring_case_and_spaces() {
        assert!(training_paused_in(
            b"[Event \"A\"]\n[Training \"paused\"]\n\n1. e4 *\n"
        ));
        assert!(training_paused_in(b"[Training \" PAUSED \"]\n\n1. e4 *\n"));
        assert!(!training_paused_in(b"[Training \"later\"]\n\n1. e4 *\n"));
        assert!(!training_paused_in(b"[Event \"A\"]\n\n1. e4 *\n"));
        assert!(!training_paused_in(
            b"[Training \"paused\"]\n[Training \"other\"]\n\n1. e4 *\n"
        ));
        assert!(training_paused_in(
            b"[Training \"other\"]\n[Training \"Paused\"]\n\n1. e4 *\n"
        ));
        // A tag-like comment after the moves is not an opening tag.
        assert!(!training_paused_in(
            b"[Event \"A\"]\n\n1. e4 {[Training \"paused\"]} *\n"
        ));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn set_training_paused_pauses_every_game_and_keeps_paused_ones_byte_for_byte() {
        let original: &[u8] = b"[Event \"A\"]\r\n\r\n1. e4 c5 *\r\n\r\n[Event \"B\"]\r\n[Training \"PAUSED\"]\r\n\r\n1. e4 c6 *\r\n\r\n[Event \"C\"]\r\n[Training \"paused\"]\r\n[Training \"no\"]\r\n\r\n1. d4 *\r\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, _) = fresh_revision_and_stamps(&path);
        let original_games = scan_games(Cursor::new(original)).unwrap();
        let game_b = &original[original_games[1].start as usize..original_games[1].end as usize];

        let result = run_test_pause(&state, &handle, revision, None, true)
            .await
            .unwrap();
        let written = std::fs::read(&path).unwrap();
        let ranges = scan_games(Cursor::new(&written)).unwrap();
        assert_eq!(ranges.len(), 3);
        let game =
            |index: usize| &written[ranges[index].start as usize..ranges[index].end as usize];
        assert!(
            training_paused_in(game(0)),
            "{}",
            String::from_utf8_lossy(game(0))
        );
        assert_eq!(
            game(1),
            game_b,
            "an already paused game is kept byte for byte"
        );
        let third = String::from_utf8_lossy(game(2));
        assert_eq!(third.matches("[Training ").count(), 1, "{third}");
        assert!(third.contains("[Training \"paused\"]\r\n"), "{third}");
        assert!(!String::from_utf8_lossy(&written)
            .replace("\r\n", "")
            .contains('\n'));
        let (fresh, stamps) = fresh_revision_and_stamps(&path);
        assert_eq!(result.revision, Some(fresh.clone()));
        assert_eq!(result.stamps, Some(stamps));

        // Pausing again changes nothing and writes nothing.
        let again = run_test_pause(&state, &handle, fresh.clone(), None, true)
            .await
            .unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), written);
        assert_eq!(again.revision, Some(fresh));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn set_training_paused_resumes_named_games_and_refuses_stale_ones_without_writing() {
        let original: &[u8] = b"[Event \"A\"]\n[Training \"paused\"]\n\n1. e4 c5 *\n\n[Event \"B\"]\n[Training \"paused\"]\n\n1. e4 c6 *\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);

        let stale = run_test_pause(
            &state,
            &handle,
            revision.clone(),
            Some(vec![GameStampRef {
                n: 1,
                stamp: stamps[0].clone(),
            }]),
            false,
        )
        .await
        .unwrap_err();
        assert!(matches!(
            stale,
            Error::PgnBatch(PgnBatchRefusal {
                game: 1,
                reason: PgnBatchRefusalReason::Stale
            })
        ));
        let old_revision = run_test_pause(&state, &handle, "old".into(), None, false)
            .await
            .unwrap_err();
        assert!(matches!(old_revision, Error::StaleGame), "{old_revision:?}");
        assert_eq!(std::fs::read(&path).unwrap(), original);

        run_test_pause(
            &state,
            &handle,
            revision,
            Some(vec![GameStampRef {
                n: 1,
                stamp: stamps[1].clone(),
            }]),
            false,
        )
        .await
        .unwrap();
        let written = std::fs::read(&path).unwrap();
        let ranges = scan_games(Cursor::new(&written)).unwrap();
        let game =
            |index: usize| &written[ranges[index].start as usize..ranges[index].end as usize];
        let original_ranges = scan_games(Cursor::new(original)).unwrap();
        assert_eq!(
            game(0),
            &original[original_ranges[0].start as usize..original_ranges[0].end as usize]
        );
        assert!(!training_paused_in(game(1)));
        assert!(!String::from_utf8_lossy(game(1)).contains("Training"));
        assert!(String::from_utf8_lossy(game(1)).contains("1. e4 c6 *"));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn set_training_paused_pauses_one_named_game_and_replaces_or_removes_every_training_tag()
    {
        let original: &[u8] = b"[Event \"A\"]\n[Training \"other\"]\n[Training \"later\"]\n\n1. e4 c5 *\n\n[Event \"B\"]\n\n1. e4 c6 *\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);
        let original_ranges = scan_games(Cursor::new(original)).unwrap();
        let original_b =
            &original[original_ranges[1].start as usize..original_ranges[1].end as usize];

        let paused = run_test_pause(
            &state,
            &handle,
            revision,
            Some(vec![GameStampRef {
                n: 0,
                stamp: stamps[0].clone(),
            }]),
            true,
        )
        .await
        .unwrap();
        let written = std::fs::read(&path).unwrap();
        let ranges = scan_games(Cursor::new(&written)).unwrap();
        let game = |bytes: &[u8], index: usize| -> String {
            let ranges = scan_games(Cursor::new(bytes)).unwrap();
            String::from_utf8_lossy(
                &bytes[ranges[index].start as usize..ranges[index].end as usize],
            )
            .into_owned()
        };
        let first = game(&written, 0);
        assert_eq!(first.matches("[Training ").count(), 1, "{first}");
        assert!(first.contains("[Training \"paused\"]"), "{first}");
        assert!(first.contains("1. e4 c5 *"), "{first}");
        assert_eq!(
            &written[ranges[1].start as usize..ranges[1].end as usize],
            original_b,
            "an unnamed game is kept byte for byte"
        );

        // A game holding two Training tags loses both on resume.
        let twice = b"[Event \"A\"]\n[Training \"paused\"]\n[Training \"Paused\"]\n\n1. e4 c5 *\n";
        std::fs::write(&path, twice).unwrap();
        let (revision, _) = fresh_revision_and_stamps(&path);
        run_test_pause(&state, &handle, revision, None, false)
            .await
            .unwrap();
        let resumed = std::fs::read(&path).unwrap();
        let resumed = game(&resumed, 0);
        assert!(!resumed.contains("Training"), "{resumed}");
        assert!(resumed.contains("1. e4 c5 *"), "{resumed}");
        assert!(paused.revision.is_some());
    }

    #[test]
    fn prepare_training_pause_refuses_unknown_repeated_and_merged_games() {
        let bytes = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n".to_vec();
        let ranges = scan_games(Cursor::new(&bytes)).unwrap();
        let stamp = |index: usize| {
            game_stamp(&bytes[ranges[index].start as usize..ranges[index].end as usize])
        };
        let size = bytes.len() as u64;
        let prepare = |ranges: &[GameRange], targets: &[GameStampRef]| {
            prepare_training_pause(
                &mut Cursor::new(bytes.clone()),
                ranges,
                size,
                Some(targets),
                true,
                &CancellationToken::new(),
            )
        };

        let beyond = prepare(
            &ranges,
            &[GameStampRef {
                n: 2,
                stamp: stamp(0),
            }],
        );
        assert!(matches!(
            beyond,
            Err(Error::PgnBatch(PgnBatchRefusal {
                game: 2,
                reason: PgnBatchRefusalReason::Stale
            }))
        ));
        let repeated = prepare(
            &ranges,
            &[
                GameStampRef {
                    n: 1,
                    stamp: stamp(1),
                },
                GameStampRef {
                    n: 1,
                    stamp: stamp(1),
                },
            ],
        );
        assert!(matches!(repeated, Err(Error::InvalidInput(_))));

        // One range that holds both games (a stale index) is refused, not rewritten as one game.
        let merged = [GameRange {
            start: 0,
            end: size,
        }];
        let whole = game_stamp(&bytes);
        let several = prepare(&merged, &[GameStampRef { n: 0, stamp: whole }]);
        assert!(matches!(
            several,
            Err(Error::PgnBatch(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::SeveralGames
            }))
        ));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_refuses_invalid_inputs_stale_and_multi_game_range_without_writing() {
        let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);

        // 1. Replacement holding two games -> NotOneGame, names game 0.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: stamps[0].clone(),
                    pgn: "[Event \"A1\"]\n\n1. e4 *\n\n[Event \"A2\"]\n\n1. c4 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::NotOneGame,
            })
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 2. Replacement holding an unclosed comment -> UnclosedComment, names game 1.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps[1].clone(),
                    pgn: "[Event \"B\"]\n\n1. d4 { unclosed".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 1,
                reason: PgnBatchRefusalReason::UnclosedComment,
            })
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 3. Replacement holding a line over 1 MiB -> LineTooLong, names game 0.
        let over_line = format!(
            "[Event \"A\"]\n\n1. e4 {{ {} }} *",
            "a".repeat(MAX_LINE_LEN)
        );
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: stamps[0].clone(),
                    pgn: over_line,
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::LineTooLong,
            })
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 4. Stale revision -> Error::StaleGame.
        let err = run_test_batch(
            &state,
            &handle,
            "0:0:0:0:0".into(),
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: stamps[0].clone(),
                    pgn: "[Event \"A\"]\n\n1. e4 e5 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, Error::StaleGame), "{err:?}");
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 5. Stale stamp -> Stale, names game 1.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: "0".repeat(64),
                    pgn: "[Event \"B\"]\n\n1. d4 d5 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 1,
                reason: PgnBatchRefusalReason::Stale,
            })
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 6. Line that only exceeds 1 MiB AFTER CRLF conversion -> LineTooLong, names game 0.
        let crlf_original = b"[Event \"A\"]\r\n\r\n1. e4 *\r\n";
        let (_dir2, crlf_path, crlf_app, crlf_handle) = batch_test_setup(crlf_original);
        let crlf_state = crlf_app.state::<AppState>();
        let (crlf_rev, crlf_stamps) = fresh_revision_and_stamps(&crlf_path);
        // Content of the move line is MAX_LINE_LEN - 1 bytes, so with LF it is MAX_LINE_LEN (ok),
        // but after CRLF conversion it is MAX_LINE_LEN + 1 bytes (too long).
        let prefix = "1. e4 { ";
        let suffix = " } *";
        let fill = MAX_LINE_LEN - 1 - prefix.len() - suffix.len();
        let exact_lf_line = format!("[Event \"A\"]\n\n{prefix}{}{suffix}\n", "x".repeat(fill));
        let err = run_test_batch(
            &crlf_state,
            &crlf_handle,
            crlf_rev,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: crlf_stamps[0].clone(),
                    pgn: exact_lf_line,
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::LineTooLong,
            })
        );
        assert_eq!(std::fs::read(&crlf_path).unwrap(), crlf_original);

        // 7. Replaced range holding two games -> SeveralGames, names game 0.
        let multi_range = b"[Event \"A\"]\n\n1. e4 *\n\n1. d4 *\n";
        let (_dir3, multi_path, multi_app, multi_handle) = batch_test_setup(multi_range);
        let multi_state = multi_app.state::<AppState>();
        let (multi_rev, multi_stamps) = fresh_revision_and_stamps(&multi_path);
        assert_eq!(multi_stamps.len(), 1);
        let err = run_test_batch(
            &multi_state,
            &multi_handle,
            multi_rev,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: multi_stamps[0].clone(),
                    pgn: "[Event \"A\"]\n\n1. e4 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::SeveralGames,
            })
        );
        assert_eq!(std::fs::read(&multi_path).unwrap(), multi_range);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_preserves_bom_crlf_untouched_games_and_returns_fresh_stamps() {
        let bom_crlf = b"\xEF\xBB\xBF[Event \"A\"]\r\n\r\n1. e4 *\r\n\r\n[Event \"B\"]\r\n\r\n1. d4 *\r\n\r\n[Event \"C\"]\r\n\r\n1. c4 *\r\n";
        let (_dir, path, app, handle) = batch_test_setup(bom_crlf);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);
        assert_eq!(stamps.len(), 3);

        let result = run_test_batch(
            &state,
            &handle,
            revision,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps[1].clone(),
                    pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
                }],
                delete: vec![],
                append: vec!["[Event \"D\"]\n\n1. Nf3 *".into()],
            },
        )
        .await
        .unwrap();

        let written = std::fs::read(&path).unwrap();
        assert!(written.starts_with(&[0xEF, 0xBB, 0xBF]));
        // Every line break in the written file is CRLF.
        assert!(!written
            .windows(2)
            .any(|pair| pair[1] == b'\n' && pair[0] != b'\r'));

        let (fresh_rev, fresh_stamps) = fresh_revision_and_stamps(&path);
        assert_eq!(result.revision.as_deref(), Some(fresh_rev.as_str()));
        assert_eq!(result.stamps.as_ref(), Some(&fresh_stamps));
        assert_eq!(fresh_stamps.len(), 4);
        // Untouched game 0 kept its exact bytes and stamp.
        assert_eq!(fresh_stamps[0], stamps[0]);
        // Untouched original last game (game 2) already ended in one \r\n, so appending
        // game 3 padded it with one \r\n to end in a blank line.
        assert_ne!(fresh_stamps[2], stamps[2]);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_handles_no_trailing_newline_header_only_interior_single_lf_and_percent_prefix(
    ) {
        // 1. Replacing the last game of a file without a final line break, and appending after it.
        let no_eof_nl = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *";
        let (_dir1, path1, app1, handle1) = batch_test_setup(no_eof_nl);
        let state1 = app1.state::<AppState>();
        let (rev1, stamps1) = fresh_revision_and_stamps(&path1);
        let res1 = run_test_batch(
            &state1,
            &handle1,
            rev1,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps1[1].clone(),
                    pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
                }],
                delete: vec![],
                append: vec!["[Event \"C\"]\n\n1. c4 *".into()],
            },
        )
        .await
        .unwrap();
        let (_, fresh1) = fresh_revision_and_stamps(&path1);
        assert_eq!(fresh1.len(), 3);
        assert_eq!(res1.stamps.as_ref(), Some(&fresh1));
        assert_eq!(fresh1[0], stamps1[0]);

        // 2. Appending after a header-only last game scans to two games.
        let header_only = b"[Event \"OnlyHeader\"]\n";
        let (_dir2, path2, app2, handle2) = batch_test_setup(header_only);
        let state2 = app2.state::<AppState>();
        let (rev2, _) = fresh_revision_and_stamps(&path2);
        let res2 = run_test_batch(
            &state2,
            &handle2,
            rev2,
            PgnBatch {
                append: vec!["[Event \"Second\"]\n\n1. e4 *".into()],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let (_, fresh2) = fresh_revision_and_stamps(&path2);
        assert_eq!(fresh2.len(), 2);
        assert_eq!(res2.stamps.as_ref(), Some(&fresh2));

        // 3. CR-4: untouched interior game separated from the next game by a single line break
        // (no blank line) stays byte-identical when the next game is replaced.
        let single_lf_interior = b"[Event \"A\"]\n\n1. e4 *\n[Event \"B\"]\n\n1. d4 *\n";
        let (_dir3, path3, app3, handle3) = batch_test_setup(single_lf_interior);
        let state3 = app3.state::<AppState>();
        let (rev3, stamps3) = fresh_revision_and_stamps(&path3);
        assert_eq!(stamps3.len(), 2);
        let res3 = run_test_batch(
            &state3,
            &handle3,
            rev3,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps3[1].clone(),
                    pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let written3 = std::fs::read(&path3).unwrap();
        let ranges3 = scan_games(Cursor::new(&written3)).unwrap();
        assert_eq!(ranges3.len(), 2);
        assert_eq!(
            &written3[ranges3[0].start as usize..ranges3[0].end as usize],
            b"[Event \"A\"]\n\n1. e4 *\n"
        );
        let (_, fresh3) = fresh_revision_and_stamps(&path3);
        assert_eq!(fresh3[0], stamps3[0]);
        assert_eq!(res3.stamps.as_ref(), Some(&fresh3));

        // 4. A replacement starting with a `%` line passes the boundary check.
        let (_dir4, path4, app4, handle4) =
            batch_test_setup(b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n");
        let state4 = app4.state::<AppState>();
        let (rev4, stamps4) = fresh_revision_and_stamps(&path4);
        let res4 = run_test_batch(
            &state4,
            &handle4,
            rev4,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps4[1].clone(),
                    pgn: "% escape line\n[Event \"B2\"]\n\n1. d4 d5 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let (_, fresh4) = fresh_revision_and_stamps(&path4);
        assert_eq!(fresh4.len(), 2);
        assert_eq!(res4.stamps.as_ref(), Some(&fresh4));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_crash_before_rename_leaves_original_intact() {
        use crate::infra::fs::{AtomicFileFaultPoint, AtomicWriterInjector};

        struct FailRename;
        impl AtomicWriterInjector for FailRename {
            fn inject(&self, point: AtomicFileFaultPoint) -> io::Result<()> {
                if point == AtomicFileFaultPoint::Rename {
                    return Err(io::Error::other("injected crash before rename"));
                }
                Ok(())
            }
        }

        let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);
        state
            .pgn_repository
            .set_atomic_file_injector(Some(Arc::new(FailRename)))
            .unwrap();

        let err = run_test_batch(
            &state,
            &handle,
            revision,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: stamps[0].clone(),
                    pgn: "[Event \"A2\"]\n\n1. e4 e5 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        state.pgn_repository.set_atomic_file_injector(None).unwrap();
        assert!(matches!(err, Error::Io(_)), "{err:?}");
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_practice_delete_keeps_file_deck_and_interrupted_journal_resolves() {
        use crate::infra::path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot,
        };

        let original = b"[Event \"G0\"]\n\n1. e4 *\n\n[Event \"G1\"]\n\n1. d4 *\n\n[Event \"G2\"]\n\n1. c4 *\n\n[Event \"G3\"]\n\n1. Nf3 *\n";
        let (dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let appdata = dir.path().join("appdata");
        std::fs::create_dir_all(&appdata).unwrap();
        let practice = ensure_app_owned_default_dir(
            &AppDataDir::for_test(&appdata),
            AppOwnedDefaultRoot::Practice,
        )
        .unwrap();
        let practice = Arc::new(practice);
        state.pgn_repository.inner().unwrap().practice_directory = Some(practice.clone());
        let file_id = handle.path_ref().id.clone();

        // Create the file deck first, then populate per-game decks 0..4.
        crate::practice::create_practice_file_deck_in(
            &practice,
            &file_id,
            None,
            &[],
            r#"{"positions":[{"fen":"file-deck-card"}]}"#,
        )
        .unwrap();
        for ordinal in 0..4 {
            let doc = format!(r#"{{"positions":[{{"fen":"g{ordinal}"}}]}}"#);
            crate::practice::sync_practice_positions_in(&practice, &file_id, ordinal, 0, 0, &doc)
                .unwrap();
        }

        // Batch deleting game 1 and replacing game 3.
        let (revision, stamps) = fresh_revision_and_stamps(&path);
        let res = run_test_batch(
            &state,
            &handle,
            revision,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 3,
                    stamp: stamps[3].clone(),
                    pgn: "[Event \"G3-new\"]\n\n1. Nf3 d5 *".into(),
                }],
                delete: vec![PgnBatchDelete {
                    n: 1,
                    stamp: stamps[1].clone(),
                }],
                append: vec![],
            },
        )
        .await
        .unwrap();
        let (_, fresh) = fresh_revision_and_stamps(&path);
        assert_eq!(fresh.len(), 3);
        assert_eq!(res.stamps.as_ref(), Some(&fresh));
        assert!(!crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());

        // Per-game decks: 0 -> g0, 1 -> g2, 2 -> g3; file deck untouched.
        assert!(
            crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 0)
                .unwrap()
                .deck
                .unwrap()
                .positions_document
                .contains("g0")
        );
        assert!(
            crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 1)
                .unwrap()
                .deck
                .unwrap()
                .positions_document
                .contains("g2")
        );
        assert!(
            crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 2)
                .unwrap()
                .deck
                .unwrap()
                .positions_document
                .contains("g3")
        );
        assert!(crate::practice::load_practice_deck_in(
            &practice,
            &file_id,
            crate::practice::FILE_DECK_NUMBER,
        )
        .unwrap()
        .unwrap()
        .positions_document
        .contains("file-deck-card"));
        // Deleted game 1's per-game deck (deck number 1) was actually retired from storage.
        assert!(
            crate::practice::load_practice_deck_in(&practice, &file_id, 1)
                .unwrap()
                .is_none()
        );

        // Simulate an interrupted batch delete journal where the file DID land on disk,
        // and verify recovery resolves it by digest on the next batch call.
        let current_bytes = std::fs::read(&path).unwrap();
        let current_digest = game_stamp(&current_bytes);
        let fake_original_digest = "0".repeat(64);
        crate::practice::prepare_batch_delete_in(
            &practice,
            &file_id,
            3,
            &[0],
            0,
            fake_original_digest,
            current_digest,
        )
        .unwrap();
        assert!(crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());

        let (rev_after, _) = fresh_revision_and_stamps(&path);
        run_test_batch(&state, &handle, rev_after, PgnBatch::default())
            .await
            .unwrap();
        assert!(!crate::practice::has_pending_structural_mutation(&practice, &file_id).unwrap());
        // Game 0 was retired by recovery, so ordinal 0 now points to g2.
        assert!(
            crate::practice::load_mapped_practice_deck_in(&practice, &file_id, 0)
                .unwrap()
                .deck
                .unwrap()
                .positions_document
                .contains("g2")
        );
    }

    // The linked-collection fixture is Unix-only, like the module's other collection tests.
    #[cfg(unix)]
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_refuses_linked_collection_source() {
        use crate::{db::linked_collections::tests::Fixture, file_workspace::WorkspaceFileType};

        let fixture = Fixture::new();
        let games = fixture.create(
            "linked-games",
            "[Event \"A\"]\n\n1. e4 *\n",
            WorkspaceFileType::Game,
        );
        assert_eq!(fixture.list().len(), 1);
        let (revision, stamps) = fresh_revision_and_stamps(&fixture.path("linked-games"));

        let err = run_test_batch(
            &fixture.state,
            &games,
            revision,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 0,
                    stamp: stamps[0].clone(),
                    pgn: "[Event \"A2\"]\n\n1. d4 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, Error::StaleGame), "{err:?}");
        assert_eq!(
            std::fs::read(fixture.path("linked-games")).unwrap(),
            b"[Event \"A\"]\n\n1. e4 *\n"
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_swallowed_segment_blames_current_segment_and_keeps_file() {
        let original =
            b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n\n[Event \"C\"]\n\n1. c4 *\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);

        let err = run_test_batch(
            &state,
            &handle,
            revision,
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps[1].clone(),
                    pgn: "1. d4 *".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 1,
                reason: PgnBatchRefusalReason::Boundary,
            })
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_separates_prefix_without_newline_and_pads_kept_last_game_without_newline(
    ) {
        // 1. Prefix-only file (`% Created by ChessBase` with no newline) + append -> 1 game,
        // `%` line kept.
        let (_dir1, path1, app1, handle1) = batch_test_setup(b"% Created by ChessBase");
        let state1 = app1.state::<AppState>();
        let (rev1, stamps1) = fresh_revision_and_stamps(&path1);
        assert!(stamps1.is_empty());
        let res1 = run_test_batch(
            &state1,
            &handle1,
            rev1,
            PgnBatch {
                append: vec!["[Event \"First\"]\n\n1. e4 *".into()],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let written1 = std::fs::read(&path1).unwrap();
        assert!(written1.starts_with(b"% Created by ChessBase\n"));
        let (_, fresh1) = fresh_revision_and_stamps(&path1);
        assert_eq!(fresh1.len(), 1);
        assert_eq!(res1.stamps.as_ref(), Some(&fresh1));

        // 2. Kept original last game has NO trailing newline and a game is appended ->
        // exercises the `!tail.ends_with(b"\n")` padding branch and scans to 2 games.
        let (_dir2, path2, app2, handle2) = batch_test_setup(b"[Event \"A\"]\n\n1. e4 *");
        let state2 = app2.state::<AppState>();
        let (rev2, _) = fresh_revision_and_stamps(&path2);
        let res2 = run_test_batch(
            &state2,
            &handle2,
            rev2,
            PgnBatch {
                append: vec!["[Event \"B\"]\n\n1. d4 *".into()],
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let written2 = std::fs::read(&path2).unwrap();
        assert_eq!(
            written2,
            b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n"
        );
        let (_, fresh2) = fresh_revision_and_stamps(&path2);
        assert_eq!(fresh2.len(), 2);
        assert_eq!(res2.stamps.as_ref(), Some(&fresh2));
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn apply_pgn_batch_refuses_invalid_append_and_delete_entries() {
        let original = b"[Event \"A\"]\n\n1. e4 *\n\n[Event \"B\"]\n\n1. d4 *\n";
        let (_dir, path, app, handle) = batch_test_setup(original);
        let state = app.state::<AppState>();
        let (revision, stamps) = fresh_revision_and_stamps(&path);

        // 1. Append holding two games at offset i = 1 -> game = count + 1 = 3, NotOneGame.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                append: vec![
                    "[Event \"C\"]\n\n1. c4 *".into(),
                    "[Event \"D1\"]\n\n1. Nf3 *\n\n[Event \"D2\"]\n\n1. f4 *".into(),
                ],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 3,
                reason: PgnBatchRefusalReason::NotOneGame,
            })
        );
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 2. Delete with stale stamp -> Stale, names game 0.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                delete: vec![PgnBatchDelete {
                    n: 0,
                    stamp: "0".repeat(64),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::Stale,
            })
        );

        // 3. Delete out-of-range index -> Stale, names game 5.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                delete: vec![PgnBatchDelete {
                    n: 5,
                    stamp: stamps[0].clone(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 5,
                reason: PgnBatchRefusalReason::Stale,
            })
        );

        // 4. Duplicate index across replace and delete -> InvalidInput.
        let err = run_test_batch(
            &state,
            &handle,
            revision.clone(),
            PgnBatch {
                replace: vec![PgnBatchReplace {
                    n: 1,
                    stamp: stamps[1].clone(),
                    pgn: "[Event \"B2\"]\n\n1. d4 d5 *".into(),
                }],
                delete: vec![PgnBatchDelete {
                    n: 1,
                    stamp: stamps[1].clone(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert!(matches!(err, Error::InvalidInput(_)), "{err:?}");
        assert_eq!(std::fs::read(&path).unwrap(), original);

        // 5. Delete of a range holding two games -> SeveralGames, names game 0.
        let multi = b"[Event \"A\"]\n\n1. e4 *\n\n1. d4 *\n";
        let (_dir2, multi_path, multi_app, multi_handle) = batch_test_setup(multi);
        let multi_state = multi_app.state::<AppState>();
        let (multi_rev, multi_stamps) = fresh_revision_and_stamps(&multi_path);
        let err = run_test_batch(
            &multi_state,
            &multi_handle,
            multi_rev,
            PgnBatch {
                delete: vec![PgnBatchDelete {
                    n: 0,
                    stamp: multi_stamps[0].clone(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.pgn_batch_refusal(),
            Some(PgnBatchRefusal {
                game: 0,
                reason: PgnBatchRefusalReason::SeveralGames,
            })
        );
        assert_eq!(std::fs::read(&multi_path).unwrap(), multi);
    }
}
