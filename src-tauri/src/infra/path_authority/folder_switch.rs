//! Folder-switch orchestration for Databases, Engines, and Puzzles:
//! choose/restore classification, DialogGrant-backed single-use grants with replay,
//! preflight checks, quiesce coordination, same-volume rename / cross-volume verified copy,
//! `.ecsi`/`.integrity` rebinding, identity-preserving registry rebase, write-ahead journal,
//! explicit rollback, and startup recovery.

use std::collections::{BTreeMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use specta::Type;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

use super::answering::Answers;
use super::move_proof::{copies_without_original, remove_partial_copy, CopiedOriginals, CopyProof};
use super::*;
use crate::error::{Error, FolderSwitchFailure, RootFailure};
use crate::infra::fs::{
    atomic_replace, create_dir_at, create_regular_at, entry_identity_at, open_directory_at,
    open_regular_at, open_verified_directory, read_directory_entries_at, remove_empty_directory_at,
    remove_entry_at, rename_entry_at, require_durable, DirectoryEntryKind, NewEntryAccess,
    RegularFileAccess, VerifiedDir,
};

pub(super) const JOURNAL_VERSION: u32 = 1;
pub(super) const COPY_BUFFER_BYTES: usize = 64 * 1024;
/// A copy is flushed after this many bytes. Otherwise the system's write cache takes a whole
/// database at once, and the progress and Cancel both wait for one long flush at its end.
const COPY_FLUSH_BYTES: u64 = 64 * 1024 * 1024;
/// The highest progress a copy reports. 100 says that the move can no longer be stopped.
const MAX_COPY_PERCENT: f32 = 99.0;
const COMMIT_PERCENT: f32 = 100.0;
const MAX_ANCESTOR_WALK_DEPTH: usize = 256;
pub(super) const MAX_COPY_TREE_DEPTH: usize = 64;

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Deserialize, Serialize, Type,
)]
#[serde(rename_all = "camelCase")]
pub enum FolderSwitchKind {
    Database,
    Engine,
    Puzzle,
}

impl FolderSwitchKind {
    pub(crate) const ALL: [Self; 3] = [Self::Database, Self::Engine, Self::Puzzle];

    pub(crate) fn visible_default_kind(self) -> VisibleDefaultKind {
        match self {
            Self::Database => VisibleDefaultKind::Databases,
            Self::Engine => VisibleDefaultKind::Engines,
            Self::Puzzle => VisibleDefaultKind::Puzzles,
        }
    }

    pub(crate) fn legacy_default_root(self) -> AppOwnedDefaultRoot {
        match self {
            Self::Database => AppOwnedDefaultRoot::Databases,
            Self::Engine => AppOwnedDefaultRoot::Engines,
            Self::Puzzle => AppOwnedDefaultRoot::Puzzles,
        }
    }

    pub(crate) fn root_operation(self) -> PathOperation {
        match self {
            Self::Database => PathOperation::DatabaseRead,
            Self::Engine => PathOperation::EngineInstall,
            Self::Puzzle => PathOperation::PuzzleRead,
        }
    }

    fn journal_filename(self) -> &'static str {
        match self {
            Self::Database => "folder-switch-database.json",
            Self::Engine => "folder-switch-engine.json",
            Self::Puzzle => "folder-switch-puzzle.json",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct FolderSwitchGrant {
    pub id: PathRef,
    pub kind: FolderSwitchKind,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum FolderSwitchMode {
    Move,
    UseOnly,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum WorkspaceChoice<D> {
    Activated {
        descriptor: D,
    },
    Pending {
        grant: FolderSwitchGrant,
        #[serde(rename = "displayName")]
        display_name: String,
        #[serde(rename = "itemCount")]
        item_count: u32,
    },
}

/// RAII guard for a root-scoped engine quiesce barrier in `PathAuthority`.
/// Lifts the barrier on explicit `lift()` or on `Drop` (never panics).
pub(crate) struct EngineRootQuiesceGuard {
    quiesced: Arc<std::sync::Mutex<HashSet<(u64, u64)>>>,
    root_identity: (u64, u64),
    lifted: bool,
}

impl EngineRootQuiesceGuard {
    pub(crate) fn lift(mut self) {
        self.lift_inner();
    }

    fn lift_inner(&mut self) {
        if self.lifted {
            return;
        }
        self.lifted = true;
        self.quiesced
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .remove(&self.root_identity);
    }
}

impl Drop for EngineRootQuiesceGuard {
    fn drop(&mut self) {
        self.lift_inner();
    }
}

/// Stored inside the existing `DialogGrant` registry (no second registry).
#[derive(Clone)]
pub(super) struct FolderSwitchGrantMetadata {
    pub(super) kind: FolderSwitchKind,
    pub(super) source_root: PathRef,
    pub(super) source_identity: Identity,
    pub(super) target_expected_identity: Option<Identity>,
    pub(super) committed_status: Option<FolderStatus>,
}

const MIGRATION_GATE_WAIT_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Clone, Debug, Default)]
struct MigrationGateState {
    gated: bool,
    engine_descendants: Arc<HashSet<PathRef>>,
}

struct LegacyMigrationGates {
    database: watch::Sender<MigrationGateState>,
    engine: watch::Sender<MigrationGateState>,
    puzzle: watch::Sender<MigrationGateState>,
    shutdown: CancellationToken,
    task: Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl Default for LegacyMigrationGates {
    fn default() -> Self {
        Self {
            database: watch::channel(MigrationGateState::default()).0,
            engine: watch::channel(MigrationGateState::default()).0,
            puzzle: watch::channel(MigrationGateState::default()).0,
            shutdown: CancellationToken::new(),
            task: Mutex::new(None),
        }
    }
}

impl LegacyMigrationGates {
    fn sender(&self, kind: FolderSwitchKind) -> &watch::Sender<MigrationGateState> {
        match kind {
            FolderSwitchKind::Database => &self.database,
            FolderSwitchKind::Engine => &self.engine,
            FolderSwitchKind::Puzzle => &self.puzzle,
        }
    }
}

/// RAII guard for one kind's startup legacy-migration gate. Releases the gate on explicit
/// `release()` or on `Drop` (including panic unwind), without ever panicking.
pub struct MigrationGateGuard {
    gates: Arc<LegacyMigrationGates>,
    kind: FolderSwitchKind,
    released: bool,
}

impl MigrationGateGuard {
    pub(crate) fn release(mut self) {
        self.release_inner();
    }

    fn release_inner(&mut self) {
        if self.released {
            return;
        }
        self.released = true;
        let _ = self
            .gates
            .sender(self.kind)
            .send_replace(MigrationGateState::default());
    }
}

impl Drop for MigrationGateGuard {
    fn drop(&mut self) {
        self.release_inner();
    }
}

/// One kind selected synchronously at startup for one-time migration from the legacy app-data
/// default to the visible home default.
#[derive(Clone, Debug)]
pub struct LegacyMigrationCandidate {
    pub kind: FolderSwitchKind,
    pub source_root: PathRef,
    pub source_path: PathBuf,
    pub source_identity: (u64, u64),
    pub engine_descendants: HashSet<PathRef>,
}

/// Source of default-directory lookups for async folder moves and startup migrations.
/// Production uses `App(AppHandle)`; tests may supply custom home/app-data lookups.
pub enum DefaultDirSource<R: tauri::Runtime> {
    App(tauri::AppHandle<R>),
    #[cfg(test)]
    Custom {
        home: Arc<dyn Fn() -> Result<HomeDir, Error> + Send + Sync>,
        app_data: Arc<dyn Fn() -> Result<AppDataDir, Error> + Send + Sync>,
    },
}

impl<R: tauri::Runtime> Clone for DefaultDirSource<R> {
    fn clone(&self) -> Self {
        match self {
            Self::App(app) => Self::App(app.clone()),
            #[cfg(test)]
            Self::Custom { home, app_data } => Self::Custom {
                home: Arc::clone(home),
                app_data: Arc::clone(app_data),
            },
        }
    }
}

impl<R: tauri::Runtime> DefaultDirSource<R> {
    pub(crate) fn with_lookups<T>(
        &self,
        f: impl FnOnce(&DefaultDirLookups<'_>) -> Result<T, Error>,
    ) -> Result<T, Error> {
        match self {
            Self::App(app) => with_app_default_lookups(app, f),
            #[cfg(test)]
            Self::Custom { home, app_data } => {
                let home_fn = || (home)();
                let app_data_fn = || (app_data)();
                f(&DefaultDirLookups::new(&home_fn, &app_data_fn))
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum StopPhase {
    Open,
    Requested,
    /// The registry commit comes next, so the move can no longer be stopped.
    Closed,
}

/// Lets the player stop a running move until its registry commit. Closing the app ends the move as
/// well, and `is_requested` tells the two apart: a move the player stopped is undone at once, a move
/// ended by closing leaves its journal for the next start.
#[derive(Clone)]
pub(crate) struct FolderMoveStop {
    phase: Arc<Mutex<StopPhase>>,
    cancellation: CancellationToken,
}

impl FolderMoveStop {
    pub(crate) fn new(parent: &CancellationToken) -> Self {
        Self {
            phase: Arc::new(Mutex::new(StopPhase::Open)),
            cancellation: parent.child_token(),
        }
    }

    pub(crate) fn cancellation(&self) -> &CancellationToken {
        &self.cancellation
    }

    fn phase(&self) -> std::sync::MutexGuard<'_, StopPhase> {
        self.phase
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Does nothing after `close_before_commit`.
    pub(crate) fn request(&self) {
        let mut phase = self.phase();
        if *phase == StopPhase::Open {
            *phase = StopPhase::Requested;
            self.cancellation.cancel();
        }
    }

    fn is_requested(&self) -> bool {
        *self.phase() == StopPhase::Requested
    }

    /// Ends the time in which the player can stop the move. `false` when they stopped it first.
    fn close_before_commit(&self) -> bool {
        let mut phase = self.phase();
        if *phase == StopPhase::Requested {
            return false;
        }
        *phase = StopPhase::Closed;
        true
    }
}

/// What a caller has of a running move: the way to stop it and its progress in percent.
pub(crate) struct FolderMoveControl {
    pub(super) stop: FolderMoveStop,
    pub(super) report: Box<dyn FnMut(f32) + Send>,
    pub(super) report_interval: Duration,
    /// Copies on one drive too. Unlike `ForceCopyMode` it reaches the worker thread of a command.
    #[cfg(test)]
    pub(super) force_copy: bool,
}

impl FolderMoveControl {
    pub(crate) fn new(stop: FolderMoveStop, report: impl FnMut(f32) + Send + 'static) -> Self {
        Self {
            stop,
            report: Box::new(report),
            report_interval: crate::progress::COUNT_EMIT_INTERVAL,
            #[cfg(test)]
            force_copy: false,
        }
    }

    /// A move nobody watches. It ends early only with `parent`.
    pub(crate) fn unwatched(parent: &CancellationToken) -> Self {
        Self::new(FolderMoveStop::new(parent), |_| {})
    }

    pub(crate) fn cancellation(&self) -> &CancellationToken {
        self.stop.cancellation()
    }
}

/// Enforces one writer per `FolderSwitchKind` across choose, restore, apply, recovery and
/// migration, holds the way to stop a running move and the Library that website sync keeps in step,
/// and owns the per-kind startup legacy-migration gates. Non-blocking writer acquisition refuses concurrent callers with `SwitchInProgress`.
#[derive(Clone, Default)]
pub struct FolderSwitchCoordinator {
    in_flight: InFlightSwitches,
    migration: Arc<LegacyMigrationGates>,
    synced_library: Arc<Mutex<Option<FileWorkspaceHandle>>>,
}

/// The kinds with a writer, each with the move the player may stop. The writer's guard removes both.
type InFlightSwitches =
    Arc<Mutex<BTreeMap<FolderSwitchKind, Option<(FolderSwitchGrant, FolderMoveStop)>>>>;

pub struct KindWriterGuard {
    in_flight: InFlightSwitches,
    kind: FolderSwitchKind,
}

impl KindWriterGuard {
    /// Lets `FolderSwitchCoordinator::request_stop` reach the move of `grant` while this guard lives.
    pub(crate) fn offer_stop(&self, grant: &FolderSwitchGrant) -> FolderMoveStop {
        let stop = FolderMoveStop::new(&CancellationToken::new());
        self.in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(self.kind, Some((grant.clone(), stop.clone())));
        stop
    }
}

impl Drop for KindWriterGuard {
    fn drop(&mut self) {
        let mut guard = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.remove(&self.kind);
    }
}

impl FolderSwitchCoordinator {
    /// Website sync says here which Library it keeps in step, `None` while it is off.
    pub fn set_synced_library(&self, library: Option<FileWorkspaceHandle>) {
        *self
            .synced_library
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner()) = library;
    }

    /// The Libraries a move must not take files from: the one shown, and the one website sync keeps
    /// in step, which stays the old one after another was chosen. Sync deletes the website copy of a
    /// file that is gone from it.
    pub fn libraries_in_use(&self, shown: Option<FileWorkspaceHandle>) -> Vec<FileWorkspaceHandle> {
        let synced = self
            .synced_library
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone();
        let synced = synced.filter(|synced| shown.as_ref() != Some(synced));
        shown.into_iter().chain(synced).collect()
    }

    pub fn try_acquire(&self, kind: FolderSwitchKind) -> Result<KindWriterGuard, Error> {
        let mut guard = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.contains_key(&kind) {
            return Err(Error::FolderSwitch(FolderSwitchFailure::SwitchInProgress));
        }
        guard.insert(kind, None);
        Ok(KindWriterGuard {
            in_flight: Arc::clone(&self.in_flight),
            kind,
        })
    }

    /// Asks the running move of `grant` to stop. `false` when no such move runs.
    pub(crate) fn request_stop(&self, grant: &FolderSwitchGrant) -> bool {
        let guard = self
            .in_flight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        match guard.get(&grant.kind) {
            Some(Some((running, stop))) if running == grant => {
                stop.request();
                true
            }
            _ => false,
        }
    }

    pub fn raise_migration_gate(
        &self,
        kind: FolderSwitchKind,
        engine_descendants: HashSet<PathRef>,
    ) -> MigrationGateGuard {
        let state = MigrationGateState {
            gated: true,
            engine_descendants: Arc::new(engine_descendants),
        };
        let _ = self.migration.sender(kind).send_replace(state);
        MigrationGateGuard {
            gates: Arc::clone(&self.migration),
            kind,
            released: false,
        }
    }

    pub fn raise_migration_gates(
        &self,
        candidates: Vec<LegacyMigrationCandidate>,
    ) -> Vec<(LegacyMigrationCandidate, MigrationGateGuard)> {
        candidates
            .into_iter()
            .map(|candidate| {
                let guard =
                    self.raise_migration_gate(candidate.kind, candidate.engine_descendants.clone());
                (candidate, guard)
            })
            .collect()
    }

    #[cfg(test)]
    pub(crate) fn is_migration_gated(&self, kind: FolderSwitchKind) -> bool {
        self.migration.sender(kind).borrow().gated
    }

    pub(crate) fn migration_cancellation(&self) -> CancellationToken {
        self.migration.shutdown.clone()
    }

    pub fn cancel_migrations(&self) {
        self.migration.shutdown.cancel();
    }

    pub fn set_migration_task(&self, handle: tauri::async_runtime::JoinHandle<()>) {
        let mut slot = self
            .migration
            .task
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        *slot = Some(handle);
    }

    pub async fn shutdown_migrations(&self, budget: Duration) {
        self.cancel_migrations();
        let handle = {
            let mut slot = self
                .migration
                .task
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            slot.take()
        };
        let Some(handle) = handle else {
            return;
        };
        match tokio::time::timeout(budget, handle).await {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
                log::warn!("legacy default migration task join failed during shutdown: {error}");
            }
            Err(_) => {
                log::warn!(
                    "legacy default migration did not finish within shutdown budget; journal recovery will settle on next start"
                );
            }
        }
    }

    pub async fn wait_for_migration(
        &self,
        kind: FolderSwitchKind,
        cancellation: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        self.wait_for_migration_with_timeout(kind, cancellation, MIGRATION_GATE_WAIT_TIMEOUT)
            .await
    }

    pub async fn wait_for_migration_with_timeout(
        &self,
        kind: FolderSwitchKind,
        cancellation: Option<&CancellationToken>,
        timeout: Duration,
    ) -> Result<(), Error> {
        let mut rx = self.migration.sender(kind).subscribe();
        if !rx.borrow().gated {
            return Ok(());
        }
        wait_on_gate_receiver(
            &mut rx,
            &self.migration.shutdown,
            None,
            cancellation,
            timeout,
        )
        .await
    }

    pub(crate) fn is_engine_admission_gated(&self, path_refs: &[&PathRef]) -> bool {
        let current = self.migration.sender(FolderSwitchKind::Engine).borrow();
        current.gated
            && path_refs
                .iter()
                .any(|path_ref| current.engine_descendants.contains(*path_ref))
    }

    pub(crate) async fn wait_for_engine_admission(
        &self,
        path_refs: &[&PathRef],
        admission_cancel: Option<&CancellationToken>,
        operation_cancel: Option<&CancellationToken>,
    ) -> Result<(), Error> {
        let mut rx = self.migration.sender(FolderSwitchKind::Engine).subscribe();
        {
            let current = rx.borrow();
            if !current.gated
                || !path_refs
                    .iter()
                    .any(|path_ref| current.engine_descendants.contains(*path_ref))
            {
                return Ok(());
            }
        }
        wait_on_gate_receiver(
            &mut rx,
            &self.migration.shutdown,
            admission_cancel,
            operation_cancel,
            MIGRATION_GATE_WAIT_TIMEOUT,
        )
        .await
    }
}

async fn wait_on_gate_receiver(
    rx: &mut watch::Receiver<MigrationGateState>,
    shutdown: &CancellationToken,
    admission_cancel: Option<&CancellationToken>,
    operation_cancel: Option<&CancellationToken>,
    timeout: Duration,
) -> Result<(), Error> {
    let admission_fut = async {
        match admission_cancel {
            Some(token) => token.cancelled().await,
            None => std::future::pending::<()>().await,
        }
    };
    let operation_fut = async {
        match operation_cancel {
            Some(token) => token.cancelled().await,
            None => std::future::pending::<()>().await,
        }
    };
    tokio::select! {
        biased;
        _ = shutdown.cancelled() => Err(Error::Cancellation),
        _ = admission_fut => Err(Error::Cancellation),
        _ = operation_fut => Err(Error::Cancellation),
        result = tokio::time::timeout(timeout, rx.wait_for(|state| !state.gated)) => {
            match result {
                Ok(Ok(_)) | Ok(Err(_)) => Ok(()),
                Err(_) => Err(Error::FolderSwitch(FolderSwitchFailure::SwitchInProgress)),
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum TransferMode {
    Rename,
    Copy,
}

/// Recovery asks the registry whether a move was committed. `Committed` beside a registry that still
/// names the previous folder means that the commit did not survive a power loss.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum JournalStage {
    Prepared,
    Transferring,
    Committed,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct JournalItem {
    pub(crate) leaf: NativePath,
    pub(crate) is_dir: bool,
    pub(crate) is_primary_db: bool,
    pub(crate) source_identity: Identity,
    pub(crate) target_identity: Option<Identity>,
    /// Of a file on a drive without lasting inodes, to recognise it after the drive was unplugged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) creation: Option<u64>,
}

impl JournalItem {
    fn new(leaf: &OsStr, is_dir: bool, is_primary_db: bool, (a, b): (u64, u64)) -> Self {
        Self {
            leaf: NativePath::from_path(Path::new(leaf)),
            is_dir,
            is_primary_db,
            source_identity: Identity { a, b },
            target_identity: None,
            creation: None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FolderSwitchJournal {
    pub(crate) version: u32,
    pub(crate) kind: FolderSwitchKind,
    pub(crate) mode: TransferMode,
    pub(crate) source_root_path: NativePath,
    pub(crate) source_root_identity: Identity,
    pub(crate) target_root_path: NativePath,
    pub(crate) target_root_identity: Identity,
    pub(crate) stage: JournalStage,
    /// When the copying began, by the clock of the previous folder. Journals of earlier versions
    /// have none.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) copying_began: Option<SystemTime>,
    pub(crate) items: Vec<JournalItem>,
}

/// Best-effort drop backstop that logs if a move exited without running explicit commit/rollback.
/// Never panics, even during unwinding.
pub(super) struct MoveBackstopGuard {
    kind: FolderSwitchKind,
    disarmed: bool,
}

impl MoveBackstopGuard {
    pub(super) fn new(kind: FolderSwitchKind) -> Self {
        Self {
            kind,
            disarmed: false,
        }
    }

    fn disarm(&mut self) {
        self.disarmed = true;
    }
}

impl Drop for MoveBackstopGuard {
    fn drop(&mut self) {
        if !self.disarmed {
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                #[cfg(test)]
                if take_test_fault(FolderSwitchTestFault::PanicInBackstop) {
                    panic!("injected panic in backstop drop");
                }
                log::warn!(
                    "folder switch backstop dropped before explicit finish for {:?}; journal recovery will settle on next start",
                    self.kind
                );
            }));
            if result.is_err() {
                // Never panic or double-panic inside Drop.
            }
        }
    }
}

#[cfg(test)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum FolderSwitchTestFault {
    ForceCopyMode,
    FailJournalWrite,
    FailTransferAfterFirst,
    FailCopyMidFile,
    FailCopyMidTree,
    FullDiskMidFile,
    FailTargetFolderSync,
    FailCommit,
    UncertainCommit,
    FailRollback,
    FailCleanup,
    SimulateExdevOnFirstRename,
    PanicInBackstop,
    CorruptCopiedEngineFileBeforeCommit,
}

#[cfg(test)]
std::thread_local! {
    static FOLDER_SWITCH_FAULTS: std::cell::RefCell<Vec<FolderSwitchTestFault>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

#[cfg(test)]
pub(crate) struct FolderSwitchFaultReset;

#[cfg(test)]
impl Drop for FolderSwitchFaultReset {
    fn drop(&mut self) {
        FOLDER_SWITCH_FAULTS.with(|slot| slot.borrow_mut().clear());
    }
}

#[cfg(test)]
pub(crate) fn install_folder_switch_fault(fault: FolderSwitchTestFault) -> FolderSwitchFaultReset {
    install_folder_switch_faults(&[fault])
}

#[cfg(test)]
pub(crate) fn install_folder_switch_faults(
    faults: &[FolderSwitchTestFault],
) -> FolderSwitchFaultReset {
    FOLDER_SWITCH_FAULTS.with(|slot| {
        let mut list = slot.borrow_mut();
        list.clear();
        list.extend_from_slice(faults);
    });
    FolderSwitchFaultReset
}

#[cfg(test)]
pub(crate) fn is_test_fault_pending(expected: FolderSwitchTestFault) -> bool {
    FOLDER_SWITCH_FAULTS.with(|slot| slot.borrow().contains(&expected))
}

#[cfg(test)]
static CROSS_THREAD_CANCEL_AFTER_FIRST: Mutex<Vec<((u64, u64), CancellationToken)>> =
    Mutex::new(Vec::new());

#[cfg(test)]
pub(crate) struct CrossThreadCancelReset {
    source_identity: (u64, u64),
}

#[cfg(test)]
impl Drop for CrossThreadCancelReset {
    fn drop(&mut self) {
        if let Ok(mut slot) = CROSS_THREAD_CANCEL_AFTER_FIRST.lock() {
            slot.retain(|(id, _)| *id != self.source_identity);
        }
    }
}

#[cfg(test)]
pub(crate) fn arm_cancel_after_first_transfer(
    source_identity: (u64, u64),
    token: CancellationToken,
) -> CrossThreadCancelReset {
    let mut slot = CROSS_THREAD_CANCEL_AFTER_FIRST
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    slot.push((source_identity, token));
    CrossThreadCancelReset { source_identity }
}

#[cfg(test)]
fn trigger_cross_thread_cancel_after_first(source_identity: (u64, u64)) -> bool {
    let mut slot = CROSS_THREAD_CANCEL_AFTER_FIRST
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(pos) = slot.iter().position(|(id, _)| *id == source_identity) {
        let (_, token) = slot.remove(pos);
        token.cancel();
        true
    } else {
        false
    }
}

#[cfg(test)]
fn take_test_fault(expected: FolderSwitchTestFault) -> bool {
    FOLDER_SWITCH_FAULTS.with(|slot| {
        let mut list = slot.borrow_mut();
        if let Some(pos) = list.iter().position(|f| *f == expected) {
            list.remove(pos);
            true
        } else {
            false
        }
    })
}

/// Decides same-volume vs cross-volume from opened-handle device / volume serial identity.
pub(crate) fn same_volume_identities(source: (u64, u64), target: (u64, u64)) -> bool {
    source.0 == target.0
}

/// A rename refused because source and target are on different devices or volumes.
pub(crate) fn is_cross_device_error(error: &Error) -> bool {
    let Error::Io(io_err) = error.unlabelled() else {
        return false;
    };
    match io_err.raw_os_error() {
        Some(code) => {
            #[cfg(unix)]
            {
                code == libc::EXDEV
            }
            #[cfg(windows)]
            {
                use windows_sys::Win32::Foundation::ERROR_NOT_SAME_DEVICE;
                code == ERROR_NOT_SAME_DEVICE as i32
            }
        }
        None => false,
    }
}

/// Folds a single leaf filename according to the active target filesystem's collision rules:
/// Windows `RtlUpcaseUnicodeChar` per UTF-16 unit (as in `bound_sqlite.rs`),
/// macOS case-insensitive APFS default (NFC + lowercase), Linux byte-exact.
pub(crate) fn fold_leaf_name_for_collision(leaf: &OsStr) -> Vec<u8> {
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Wdk::System::SystemServices::RtlUpcaseUnicodeChar;
        let mut out = Vec::new();
        for unit in leaf.encode_wide() {
            let folded = unsafe { RtlUpcaseUnicodeChar(unit) };
            out.extend_from_slice(&folded.to_le_bytes());
        }
        out
    }
    #[cfg(target_os = "macos")]
    {
        match leaf.to_str() {
            Some(text) => text.nfc().collect::<String>().to_lowercase().into_bytes(),
            None => {
                use std::os::unix::ffi::OsStrExt;
                leaf.as_bytes().to_vec()
            }
        }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        use std::os::unix::ffi::OsStrExt;
        leaf.as_bytes().to_vec()
    }
}

#[cfg(test)]
std::thread_local! {
    /// The entries whose folders `relative_from_ancestor_identity` opened.
    pub(super) static WALKED_FROM: std::cell::RefCell<Vec<PathBuf>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// Computes `entry_path` relative to `root_identity` by live directory identity rather than
/// textual path spelling, so case- or normalization-variant root spellings still match.
fn relative_from_ancestor_identity(
    entry_path: &Path,
    entry_parent_identity: Option<&Identity>,
    root_identity: (u64, u64),
) -> Option<PathBuf> {
    if entry_parent_identity.is_some_and(|id| (id.a, id.b) == root_identity) {
        return entry_path.file_name().map(PathBuf::from);
    }
    let mut reversed_components: Vec<OsString> = Vec::new();
    let mut current: &Path = entry_path;
    let mut depth = 0usize;
    #[cfg(test)]
    WALKED_FROM.with(|walked| walked.borrow_mut().push(entry_path.to_path_buf()));
    while depth < MAX_ANCESTOR_WALK_DEPTH {
        depth += 1;
        let leaf = current.file_name()?;
        reversed_components.push(leaf.to_os_string());
        let parent = current.parent()?;
        if let Ok(parent_file) = open_directory_nofollow_readonly(parent) {
            if let Ok(id) = opened_file_identity(&parent_file) {
                if id == root_identity {
                    let mut rel = PathBuf::new();
                    for comp in reversed_components.into_iter().rev() {
                        rel.push(comp);
                    }
                    return Some(rel);
                }
            }
        }
        if parent == current {
            break;
        }
        current = parent;
    }
    None
}

/// The path names nothing, or something other than the expected file or folder.
pub(super) fn is_absent_or_other_kind(error: &Error) -> bool {
    error.is_missing_entry() || matches!(error.unlabelled(), Error::InvalidInput(_))
}

fn ancestor_identities(path: &Path) -> Result<Vec<(u64, u64)>, Error> {
    let mut ancestors = Vec::new();
    let mut current = path.parent();
    let mut depth = 0usize;
    while let Some(dir) = current {
        if depth >= MAX_ANCESTOR_WALK_DEPTH {
            break;
        }
        depth += 1;
        let file = open_directory_nofollow_readonly(dir)?;
        let id = opened_file_identity(&file)?;
        if ancestors.last() == Some(&id) {
            break;
        }
        ancestors.push(id);
        current = dir.parent();
    }
    Ok(ancestors)
}

#[cfg(unix)]
pub(crate) fn open_directory_nofollow_readonly(path: &Path) -> Result<fs::File, Error> {
    use rustix::fs::{self as rfs, Mode, OFlags};
    let fd = rfs::open(
        path,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::NOFOLLOW | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|error| Error::Io(Box::new(error.into())))?;
    Ok(fs::File::from(fd))
}

#[cfg(windows)]
pub(crate) fn open_directory_nofollow_readonly(path: &Path) -> Result<fs::File, Error> {
    open_windows_nofollow(path, false)
}

/// Opens a directory for identity probing (following symlinks/junctions in `path` so alias
/// spellings resolve to the underlying directory identity, while setting
/// `FILE_FLAG_BACKUP_SEMANTICS` on Windows and `O_DIRECTORY` on Unix).
#[cfg(unix)]
pub(crate) fn open_directory_for_identity_probe(path: &Path) -> Result<fs::File, Error> {
    use rustix::fs::{self as rfs, Mode, OFlags};
    let fd = rfs::open(
        path,
        OFlags::RDONLY | OFlags::DIRECTORY | OFlags::CLOEXEC,
        Mode::empty(),
    )
    .map_err(|error| Error::Io(Box::new(error.into())))?;
    Ok(fs::File::from(fd))
}

#[cfg(windows)]
pub(crate) fn open_directory_for_identity_probe(path: &Path) -> Result<fs::File, Error> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_FLAG_BACKUP_SEMANTICS, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    };
    let mut options = fs::OpenOptions::new();
    options
        .read(true)
        .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
        .custom_flags(FILE_FLAG_BACKUP_SEMANTICS);
    let file = options.open(path)?;
    if !file.metadata()?.is_dir() {
        return Err(Error::InvalidInput("expected a directory".into()));
    }
    Ok(file)
}

#[cfg(unix)]
fn open_directory_nofollow_writable(path: &Path) -> Result<fs::File, Error> {
    open_directory_nofollow_readonly(path)
}

#[cfg(windows)]
fn open_directory_nofollow_writable(path: &Path) -> Result<fs::File, Error> {
    // `remove_empty_directory_at` calls `sync_all` (`FlushFileBuffers`) on the parent handle,
    // which requires `GENERIC_WRITE` on Windows.
    open_windows_nofollow(path, true)
}

/// Proves that entries can be created in `dir`, and returns when, by the clock of its file system. A
/// probe file that cannot be removed is only logged.
fn probe_writable(dir: &fs::File) -> Result<SystemTime, Error> {
    let probe_name = format!(".chessriddle-probe-{}", Uuid::new_v4());
    let leaf = OsStr::new(&probe_name);
    let (file, identity) = create_regular_at(dir, leaf, NewEntryAccess::Private)?;
    let written = file.metadata().and_then(|metadata| metadata.modified());
    drop(file);
    if let Err(error) = remove_entry_at(dir, leaf, identity, false) {
        log::warn!(
            "folder switch write probe cleanup failed: {}",
            error.diagnostic()
        );
    }
    Ok(written?)
}

pub(super) fn is_db3_leaf(leaf: &OsStr) -> bool {
    Path::new(leaf)
        .extension()
        .and_then(OsStr::to_str)
        .is_some_and(|ext| ext.eq_ignore_ascii_case("db3"))
}

/// Every sidecar leaf a `.db3` database may have, in a fixed order.
pub(crate) fn db3_sidecar_candidates(db_leaf: &OsStr) -> Vec<OsString> {
    let mut candidates = Vec::with_capacity(5);
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut name = db_leaf.to_os_string();
        name.push(suffix);
        candidates.push(name);
    }
    let preferred = crate::db::preferred_sidecar_leaf(db_leaf);
    let integrity = crate::db::integrity_stamp_leaf(db_leaf);
    candidates.push(preferred);
    candidates.push(integrity);
    candidates
}

/// Checks a tree for links and unreadable entries, as a move would meet them.
fn verify_tree_has_no_links(dir: &fs::File, depth: usize) -> Result<(), Error> {
    if depth >= MAX_COPY_TREE_DEPTH {
        return Err(Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable));
    }
    let entries = read_directory_entries_at(dir, &CancellationToken::new(), None, &mut |_| true)
        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
    for entry in entries {
        match entry.kind {
            DirectoryEntryKind::Directory => {
                let child_dir = open_directory_at(dir, &entry.name, false).map_err(|error| {
                    if matches!(error.unlabelled(), Error::InvalidInput(_)) {
                        Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree)
                    } else {
                        Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable)
                    }
                })?;
                if opened_file_identity(&child_dir)
                    .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?
                    != entry.identity
                {
                    return Err(Error::FolderSwitch(FolderSwitchFailure::IdentityChanged));
                }
                verify_tree_has_no_links(&child_dir, depth + 1)?;
            }
            DirectoryEntryKind::RegularFile => {}
            DirectoryEntryKind::Other => {
                return Err(Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree));
            }
        }
    }
    Ok(())
}

/// How many databases at the top of `source_dir` and, with `include_folders`, in its visible folders
/// the player is asked about. Unlike the move, the question passes over what cannot be moved:
/// using the new folder without moving anything must stay possible.
fn count_databases(source_dir: &fs::File, include_folders: bool) -> Result<u32, Error> {
    let entries =
        read_directory_entries_at(source_dir, &CancellationToken::new(), None, &mut |_| true)
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
    let mut count: u32 = 0;
    for entry in entries {
        if entry.kind != DirectoryEntryKind::Directory {
            count = count.saturating_add(u32::from(is_db3_leaf(&entry.name)));
        } else if include_folders && !super::database_tree::is_hidden_leaf(&entry.name) {
            count =
                count.saturating_add(count_files_below(source_dir, &entry.name, 1, is_db3_leaf));
        }
    }
    Ok(count)
}

/// How many files below the folder `leaf` have a name that `counts`. What cannot be read has none.
fn count_files_below(
    parent: &fs::File,
    leaf: &OsStr,
    depth: usize,
    counts: fn(&OsStr) -> bool,
) -> u32 {
    if depth >= MAX_COPY_TREE_DEPTH {
        return 0;
    }
    let entries = open_directory_at(parent, leaf, false).and_then(|folder| {
        let entries =
            read_directory_entries_at(&folder, &CancellationToken::new(), None, &mut |_| true)?;
        Ok((folder, entries))
    });
    let Ok((folder, entries)) = entries else {
        return 0;
    };
    entries.iter().fold(0, |count: u32, entry| {
        count.saturating_add(match entry.kind {
            DirectoryEntryKind::RegularFile => u32::from(counts(&entry.name)),
            DirectoryEntryKind::Directory => {
                count_files_below(&folder, &entry.name, depth + 1, counts)
            }
            DirectoryEntryKind::Other => 0,
        })
    })
}

/// The databases at the top of `source_dir` with their sidecars and, with `include_folders`
/// (the Databases folder, whose Library shows folders), every folder that is not hidden, moved
/// whole with what it holds. Hidden folders stay where they are.
fn enumerate_database_movable(
    source_dir: &fs::File,
    include_folders: bool,
) -> Result<Vec<JournalItem>, Error> {
    let entries =
        read_directory_entries_at(source_dir, &CancellationToken::new(), None, &mut |_| true)
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
    let mut db_leaves = Vec::new();
    let mut folders = Vec::new();
    for entry in entries {
        if include_folders
            && entry.kind == DirectoryEntryKind::Directory
            && !super::database_tree::is_hidden_leaf(&entry.name)
        {
            folders.push(entry);
            continue;
        }
        if !is_db3_leaf(&entry.name) {
            continue;
        }
        match entry.kind {
            DirectoryEntryKind::RegularFile => db_leaves.push(entry.name),
            DirectoryEntryKind::Directory => {}
            DirectoryEntryKind::Other => {
                return Err(Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree));
            }
        }
    }
    db_leaves.sort();

    let mut items = Vec::new();
    let mut seen_leaves = HashSet::new();
    for db_leaf in &db_leaves {
        let id = entry_identity_at(source_dir, db_leaf, false).map_err(|error| {
            if matches!(error.unlabelled(), Error::InvalidInput(_)) {
                Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree)
            } else {
                Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable)
            }
        })?;
        if seen_leaves.insert(db_leaf.clone()) {
            items.push(JournalItem::new(db_leaf, false, true, id));
        }
        for sidecar in db3_sidecar_candidates(db_leaf) {
            if !seen_leaves.insert(sidecar.clone()) {
                continue;
            }
            match entry_identity_at(source_dir, &sidecar, false) {
                Ok(sidecar_id) => {
                    items.push(JournalItem::new(&sidecar, false, false, sidecar_id));
                }
                Err(error) if error.is_missing_entry() => {}
                Err(error) if matches!(error.unlabelled(), Error::InvalidInput(_)) => {
                    return Err(Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree));
                }
                Err(_) => {
                    return Err(Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable));
                }
            }
        }
    }
    folders.sort_by(|left, right| left.name.cmp(&right.name));
    for folder in folders {
        let directory = open_directory_at(source_dir, &folder.name, false).map_err(|error| {
            if matches!(error.unlabelled(), Error::InvalidInput(_)) {
                Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree)
            } else {
                Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable)
            }
        })?;
        let identity = opened_file_identity(&directory)
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
        if identity != folder.identity {
            return Err(Error::FolderSwitch(FolderSwitchFailure::IdentityChanged));
        }
        verify_tree_has_no_links(&directory, 1)?;
        items.push(JournalItem::new(&folder.name, true, false, identity));
    }
    Ok(items)
}

/// The bytes a copy of `leaf` reads, with everything below a folder.
pub(super) fn bytes_to_copy(
    parent: &fs::File,
    leaf: &OsStr,
    is_dir: bool,
    depth: usize,
    cancellation: &CancellationToken,
) -> Result<u64, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    if !is_dir {
        let file = open_regular_at(parent, leaf, RegularFileAccess::ReadOnly)?;
        return Ok(file.metadata()?.len());
    }
    if depth >= MAX_COPY_TREE_DEPTH {
        return Err(Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable));
    }
    let directory = open_directory_at(parent, leaf, false)?;
    let mut total: u64 = 0;
    for entry in read_directory_entries_at(&directory, cancellation, None, &mut |_| true)? {
        let is_dir = match entry.kind {
            DirectoryEntryKind::Directory => true,
            DirectoryEntryKind::RegularFile => false,
            DirectoryEntryKind::Other => {
                return Err(Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree));
            }
        };
        total = total.saturating_add(bytes_to_copy(
            &directory,
            &entry.name,
            is_dir,
            depth + 1,
            cancellation,
        )?);
    }
    Ok(total)
}

/// How far the copying of a whole move is, and whether it has to end. Every byte counts twice, once
/// copied and once checked.
pub(super) struct CopyRun<'a> {
    cancellation: &'a CancellationToken,
    control: &'a mut FolderMoveControl,
    /// Known once the move has turned out to be a copy.
    total: Option<u64>,
    done: u64,
    reported_at: Option<Instant>,
    originals: CopiedOriginals,
    /// The folder that is being copied, below the previous folder.
    folder: PathBuf,
}

impl<'a> CopyRun<'a> {
    pub(super) fn new(
        cancellation: &'a CancellationToken,
        control: &'a mut FolderMoveControl,
    ) -> Self {
        Self {
            cancellation,
            control,
            total: None,
            done: 0,
            reported_at: None,
            originals: CopiedOriginals::default(),
            folder: PathBuf::new(),
        }
    }

    fn check(&self) -> Result<(), Error> {
        if self.cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        Ok(())
    }

    fn measure_once(&mut self, source: &fs::File, items: &[JournalItem]) -> Result<(), Error> {
        if self.total.is_some() {
            return Ok(());
        }
        let mut bytes: u64 = 0;
        for item in items {
            let leaf = item.leaf.to_path()?;
            bytes = bytes.saturating_add(bytes_to_copy(
                source,
                leaf.as_os_str(),
                item.is_dir,
                0,
                self.cancellation,
            )?);
        }
        self.total = Some(bytes.saturating_mul(2));
        Ok(())
    }

    fn advance(&mut self, bytes: usize) {
        self.done = self.done.saturating_add(bytes as u64);
        let Some(total) = self.total else {
            return;
        };
        let now = Instant::now();
        if self
            .reported_at
            .is_some_and(|at| now.saturating_duration_since(at) < self.control.report_interval)
        {
            return;
        }
        self.reported_at = Some(now);
        // A file that grew since it was measured must not reach `COMMIT_PERCENT`.
        let percent = (self.done as f64 / total.max(1) as f64 * 100.0) as f32;
        (self.control.report)(percent.min(MAX_COPY_PERCENT));
    }
}

fn copy_and_verify_file_at(
    source_parent: &fs::File,
    target_parent: &fs::File,
    leaf: &OsStr,
    expected_source: Option<(u64, u64)>,
    run: &mut CopyRun<'_>,
    on_created: &mut dyn FnMut((u64, u64)) -> Result<(), Error>,
) -> Result<(u64, u64), Error> {
    run.check()?;
    let mut source_file = open_regular_at(source_parent, leaf, RegularFileAccess::ReadOnly)
        .map_err(|error| {
            if matches!(error.unlabelled(), Error::InvalidInput(_)) {
                Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree)
            } else {
                error
            }
        })?;
    let actual_source = opened_file_identity(&source_file)?;
    if let Some(expected) = expected_source {
        if actual_source != expected {
            return Err(Error::Conflict(
                "source file identity changed during copy".into(),
            ));
        }
    }
    run.originals
        .note_file(run.folder.join(leaf), &source_file)?;
    #[cfg(unix)]
    let source_mode = {
        use std::os::unix::fs::PermissionsExt;
        source_file.metadata()?.permissions().mode() & 0o777
    };
    let (mut dest_file, dest_identity) =
        create_regular_at(target_parent, leaf, NewEntryAccess::Private)?;
    let write_and_verify = (|| -> Result<(), Error> {
        on_created(dest_identity)?;
        let mut hasher = Sha256::new();
        let mut total_bytes: u64 = 0;
        let mut unflushed_bytes: u64 = 0;
        let mut buf = vec![0u8; COPY_BUFFER_BYTES];
        loop {
            run.check()?;
            let read = source_file.read(&mut buf)?;
            if read == 0 {
                break;
            }
            dest_file.write_all(&buf[..read])?;
            hasher.update(&buf[..read]);
            total_bytes = total_bytes.saturating_add(read as u64);
            unflushed_bytes = unflushed_bytes.saturating_add(read as u64);
            if unflushed_bytes >= COPY_FLUSH_BYTES {
                dest_file.sync_all()?;
                unflushed_bytes = 0;
            }
            run.advance(read);
            #[cfg(test)]
            if take_test_fault(FolderSwitchTestFault::FullDiskMidFile) {
                return Err(Error::Io(Box::new(std::io::ErrorKind::StorageFull.into())));
            }
            #[cfg(test)]
            if take_test_fault(FolderSwitchTestFault::FailCopyMidFile) {
                return Err(Error::Io(Box::new(std::io::Error::other(
                    "injected mid-file copy failure",
                ))));
            }
        }
        #[cfg(unix)]
        {
            let mode = crate::infra::fs::raw_mode_from(source_mode)?;
            crate::infra::fs::set_mode_where_supported(&dest_file, mode)?;
        }
        dest_file.sync_all()?;
        drop(dest_file);
        let expected_hash = hasher.finalize();

        // Re-open destination read-only (no-follow) and verify identity, size, and SHA-256.
        let mut verify_file = open_regular_at(target_parent, leaf, RegularFileAccess::ReadOnly)?;
        if opened_file_identity(&verify_file)? != dest_identity {
            return Err(Error::Conflict(
                "copied file identity changed before verification".into(),
            ));
        }
        let meta_len = verify_file.metadata()?.len();
        if meta_len != total_bytes {
            return Err(Error::Io(Box::new(std::io::Error::other(
                "copied file size mismatch",
            ))));
        }
        let mut verify_hasher = Sha256::new();
        let mut verified_bytes: u64 = 0;
        loop {
            run.check()?;
            let read = verify_file.read(&mut buf)?;
            if read == 0 {
                break;
            }
            verify_hasher.update(&buf[..read]);
            verified_bytes = verified_bytes.saturating_add(read as u64);
            run.advance(read);
        }
        if verified_bytes != total_bytes || verify_hasher.finalize() != expected_hash {
            return Err(Error::Io(Box::new(std::io::Error::other(
                "copied file content hash mismatch",
            ))));
        }
        Ok(())
    })();
    if let Err(error) = write_and_verify {
        remove_partial_copy(
            source_parent,
            target_parent,
            leaf,
            actual_source,
            dest_identity,
            false,
        );
        return Err(error);
    }
    Ok(dest_identity)
}

pub(super) fn copy_and_verify_tree_at(
    source_parent: &fs::File,
    target_parent: &fs::File,
    leaf: &OsStr,
    expected_source: Option<(u64, u64)>,
    depth: usize,
    run: &mut CopyRun<'_>,
    on_created: &mut dyn FnMut((u64, u64)) -> Result<(), Error>,
) -> Result<(u64, u64), Error> {
    run.check()?;
    if depth >= MAX_COPY_TREE_DEPTH {
        return Err(Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable));
    }
    let source_dir = open_directory_at(source_parent, leaf, false).map_err(|error| {
        if matches!(error.unlabelled(), Error::InvalidInput(_)) {
            Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree)
        } else {
            error
        }
    })?;
    let source_id = opened_file_identity(&source_dir)?;
    if expected_source.is_some_and(|expected| source_id != expected) {
        return Err(Error::Conflict(
            "source directory identity changed during copy".into(),
        ));
    }
    create_dir_at(target_parent, leaf, NewEntryAccess::Private)?;
    let target_dir = open_directory_at(target_parent, leaf, true)?;
    let target_id = opened_file_identity(&target_dir)?;
    run.folder.push(leaf);
    run.originals.note_folder(run.folder.clone());

    let populate = (|| -> Result<(), Error> {
        on_created(target_id)?;
        let entries =
            read_directory_entries_at(&source_dir, run.cancellation, None, &mut |_| true)?;
        for entry in entries {
            run.check()?;
            match entry.kind {
                DirectoryEntryKind::Directory => {
                    copy_and_verify_tree_at(
                        &source_dir,
                        &target_dir,
                        &entry.name,
                        Some(entry.identity),
                        depth + 1,
                        run,
                        &mut |_| Ok(()),
                    )?;
                }
                DirectoryEntryKind::RegularFile => {
                    copy_and_verify_file_at(
                        &source_dir,
                        &target_dir,
                        &entry.name,
                        Some(entry.identity),
                        run,
                        &mut |_| Ok(()),
                    )?;
                    #[cfg(test)]
                    if take_test_fault(FolderSwitchTestFault::FailCopyMidTree) {
                        return Err(Error::Io(Box::new(std::io::Error::other(
                            "injected mid-tree copy failure",
                        ))));
                    }
                }
                DirectoryEntryKind::Other => {
                    return Err(Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree));
                }
            }
        }
        // Like a rename, the copy keeps the folder's own permissions.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let source_mode = source_dir.metadata()?.permissions().mode() & 0o777;
            let mode = crate::infra::fs::raw_mode_from(source_mode)?;
            crate::infra::fs::set_mode_where_supported(&target_dir, mode)?;
        }
        crate::infra::fs::sync_file(&target_dir)?;
        Ok(())
    })();
    drop(target_dir);
    run.folder.pop();
    if let Err(error) = populate {
        remove_partial_copy(
            source_parent,
            target_parent,
            leaf,
            source_id,
            target_id,
            true,
        );
        return Err(error);
    }
    Ok(target_id)
}

fn check_collisions(target_dir: &fs::File, items: &[JournalItem]) -> Result<(), Error> {
    let entries =
        read_directory_entries_at(target_dir, &CancellationToken::new(), None, &mut |_| true)
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::TargetUnwritable))?;
    let mut existing = HashSet::new();
    for entry in entries {
        existing.insert(fold_leaf_name_for_collision(&entry.name));
    }
    let mut collisions: u32 = 0;
    for item in items {
        let leaf_path = item
            .leaf
            .to_path()
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
        if existing.contains(&fold_leaf_name_for_collision(leaf_path.as_os_str())) {
            collisions = collisions.saturating_add(1);
        }
    }
    if collisions > 0 {
        return Err(Error::FolderSwitch(FolderSwitchFailure::NameCollision {
            count: collisions,
        }));
    }
    Ok(())
}

/// Explicit, error-returning rollback of a transfer before commit. A rename stops at the first
/// item it cannot put back. A copy removes every copy it can and returns the first failure. A copy
/// whose original is gone stays and is no failure: the previous folder then is as the player or
/// another program left it.
pub(super) fn rollback_transfer(
    journal: &mut FolderSwitchJournal,
    source_dir: &fs::File,
    target_dir: &fs::File,
) -> Result<(), Error> {
    #[cfg(test)]
    if take_test_fault(FolderSwitchTestFault::FailRollback) {
        return Err(Error::Io(Box::new(std::io::Error::other(
            "injected rollback failure",
        ))));
    }
    let mut first_copy_failure = None;
    let kept_copies = match journal.mode {
        TransferMode::Rename => HashSet::new(),
        TransferMode::Copy => copies_without_original(&journal.items, source_dir, target_dir)?,
    };
    if !kept_copies.is_empty() {
        log::warn!(
            "the undo of a folder move for {:?} leaves {} copies whose originals are gone",
            journal.kind,
            kept_copies.len()
        );
    }
    for (position, item) in journal.items.iter_mut().enumerate().rev() {
        let leaf_path = item.leaf.to_path()?;
        let leaf = leaf_path.as_os_str();
        match journal.mode {
            TransferMode::Rename => {
                // Same-volume rename preserves `source_identity`. Check `target_dir` also for an
                // item without `target_identity`, so a crash between `rename_entry_at` and
                // `write_journal_file` still recovers the item back to `source_dir`.
                let expected_target = item
                    .target_identity
                    .as_ref()
                    .map(|id| (id.a, id.b))
                    .unwrap_or((item.source_identity.a, item.source_identity.b));
                match entry_identity_at(target_dir, leaf, item.is_dir) {
                    Ok(actual) if actual == expected_target => {
                        let outcome = rename_entry_at(
                            target_dir,
                            leaf,
                            expected_target,
                            item.is_dir,
                            source_dir,
                            leaf,
                        )?;
                        let _ = outcome;
                        item.target_identity = None;
                    }
                    Err(error) if error.is_missing_entry() => {
                        // Prove the item is actually back in `source_dir` before settling.
                        let source_id = entry_identity_at(source_dir, leaf, item.is_dir)?;
                        if source_id != (item.source_identity.a, item.source_identity.b) {
                            return Err(Error::Conflict(
                                "source entry identity mismatch during rename rollback".into(),
                            ));
                        }
                        item.target_identity = None;
                    }
                    Ok(_) => {
                        return Err(Error::Conflict(
                            "target entry identity mismatch during rollback".into(),
                        ));
                    }
                    Err(error) => return Err(error),
                }
            }
            TransferMode::Copy => {
                let Some(target_id) = item.target_identity.as_ref() else {
                    continue;
                };
                if kept_copies.contains(&position) {
                    continue;
                }
                match remove_entry_at(target_dir, leaf, (target_id.a, target_id.b), item.is_dir) {
                    Ok(()) => {
                        item.target_identity = None;
                    }
                    Err(error) if error.is_missing_entry() => {
                        item.target_identity = None;
                    }
                    Err(error) => {
                        first_copy_failure.get_or_insert(error);
                    }
                }
            }
        }
    }
    first_copy_failure.map_or(Ok(()), Err)
}

/// Gives a rename journal the current numbers of its folders and items where a drive has changed
/// them since. What is not found again keeps its old number, and the undo then refuses it.
fn renew_journal(
    journal: &mut FolderSwitchJournal,
    source_path: &Path,
    target_path: &Path,
) -> Result<(), Error> {
    for (path, identity) in [
        (source_path, &mut journal.source_root_identity),
        (target_path, &mut journal.target_root_identity),
    ] {
        if let Some(current) = creation::found_again(path, identity, true, None) {
            *identity = current;
        }
    }
    for item in &mut journal.items {
        let leaf = item.leaf.to_path()?;
        let current = [target_path, source_path].into_iter().find_map(|folder| {
            creation::found_again(
                &folder.join(&leaf),
                &item.source_identity,
                item.is_dir,
                item.creation,
            )
        });
        if let Some(current) = current {
            if let Some(target_identity) = &mut item.target_identity {
                *target_identity = current.clone();
            }
            item.source_identity = current;
        }
    }
    Ok(())
}

fn live_legacy_default_identity(
    lookups: &DefaultDirLookups<'_>,
    kind: FolderSwitchKind,
) -> Option<(u64, u64)> {
    let app_data = (lookups.app_data)().ok()?;
    let legacy_path = app_data.path.join(kind.legacy_default_root().leaf());
    let file = open_directory_nofollow_readonly(&legacy_path).ok()?;
    opened_file_identity(&file).ok()
}

/// Deletes the originals `proof` covers. An original without a proof stays, which is an error once
/// everything else is deleted. `proof` is `None` after a rename, which leaves no originals.
fn cleanup_after_commit(
    journal: &FolderSwitchJournal,
    proof: Option<&CopyProof<'_>>,
    source_dir: VerifiedDir,
    source_path: &Path,
    lookups: &DefaultDirLookups<'_>,
) -> Result<(), Error> {
    #[cfg(test)]
    if take_test_fault(FolderSwitchTestFault::FailCleanup) {
        return Err(Error::Io(Box::new(std::io::Error::other(
            "injected cleanup failure",
        ))));
    }
    if let Some(proof) = proof {
        proof.remove_originals(source_dir.as_file(), &journal.items)?;
    }

    // Remove the old root directory ONLY if it is the legacy app-data default (by identity),
    // is NOT the current visible default (by identity), and is now empty.
    let source_id = (
        journal.source_root_identity.a,
        journal.source_root_identity.b,
    );
    let is_empty = read_directory_entries_at(
        source_dir.as_file(),
        &CancellationToken::new(),
        Some(1),
        &mut |_| true,
    )
    .map(|entries| entries.is_empty())
    .unwrap_or(false);
    // Close `source_dir` before attempting to remove `source_path` so Windows does not fail with
    // ERROR_SHARING_VIOLATION.
    drop(source_dir);

    let is_legacy =
        live_legacy_default_identity(lookups, journal.kind).is_some_and(|id| id == source_id);
    let is_current_default =
        live_visible_default_identity(lookups, journal.kind.visible_default_kind())
            .is_some_and(|id| (id.a, id.b) == source_id);
    if is_empty && is_legacy && !is_current_default {
        if let (Some(parent), Some(leaf)) = (source_path.parent(), source_path.file_name()) {
            if let Ok(parent_dir) = open_directory_nofollow_writable(parent) {
                if let Err(error) = remove_empty_directory_at(&parent_dir, leaf, source_id) {
                    log::warn!(
                        "could not remove empty legacy default folder after move: {}",
                        error.diagnostic()
                    );
                }
            }
        }
    }
    Ok(())
}

fn update_rebound_sidecar_identity(
    authority: &SharedPathAuthority,
    journal: &mut FolderSwitchJournal,
    target_dir: &fs::File,
    sidecar_leaf: &OsStr,
) -> Result<(), Error> {
    let new_id = entry_identity_at(target_dir, sidecar_leaf, false)?;
    let folded_leaf = fold_leaf_name_for_collision(sidecar_leaf);
    for item in &mut journal.items {
        if let Ok(item_leaf) = item.leaf.to_path() {
            if fold_leaf_name_for_collision(item_leaf.as_os_str()) == folded_leaf {
                item.target_identity = Some(Identity {
                    a: new_id.0,
                    b: new_id.1,
                });
                break;
            }
        }
    }
    authority.with_mut(|auth| auth.write_journal_file(journal))??;
    Ok(())
}

pub(super) fn rebind_copied_database_sidecars(
    authority: &SharedPathAuthority,
    source_dir: &fs::File,
    target_dir: &fs::File,
    journal: &mut FolderSwitchJournal,
) -> Result<(), Error> {
    let primary_leaves: Vec<OsString> = journal
        .items
        .iter()
        .filter(|item| item.is_primary_db)
        .filter_map(|item| item.leaf.to_path().ok().map(|p| p.into_os_string()))
        .collect();

    for db_leaf_owned in primary_leaves {
        rebind_database_sidecars_at(source_dir, target_dir, &db_leaf_owned, &mut |rebound| {
            update_rebound_sidecar_identity(authority, journal, target_dir, rebound)
        })?;
    }
    // Databases inside moved folders: the folder item's identity is what rollback and cleanup
    // check, so their rebound sidecars need no journal entry of their own.
    let folders: Vec<OsString> = journal
        .items
        .iter()
        .filter(|item| item.is_dir)
        .filter_map(|item| item.leaf.to_path().ok().map(|p| p.into_os_string()))
        .collect();
    for folder in folders {
        let source = open_directory_at(source_dir, &folder, false)?;
        // The rebind rewrites sidecars in the copy; on Windows that needs a writable handle.
        let target = open_directory_at(target_dir, &folder, true)?;
        rebind_copied_database_folder(&source, &target, 1)?;
    }
    Ok(())
}

fn rebind_copied_database_folder(
    source_dir: &fs::File,
    target_dir: &fs::File,
    depth: usize,
) -> Result<(), Error> {
    if depth >= MAX_COPY_TREE_DEPTH {
        return Err(Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable));
    }
    for entry in
        read_directory_entries_at(source_dir, &CancellationToken::new(), None, &mut |_| true)?
    {
        match entry.kind {
            DirectoryEntryKind::Directory => {
                let source = open_directory_at(source_dir, &entry.name, false)?;
                let target = open_directory_at(target_dir, &entry.name, true)?;
                rebind_copied_database_folder(&source, &target, depth + 1)?;
            }
            DirectoryEntryKind::RegularFile if is_db3_leaf(&entry.name) => {
                rebind_database_sidecars_at(source_dir, target_dir, &entry.name, &mut |_| Ok(()))?;
            }
            _ => {}
        }
    }
    Ok(())
}

/// Rebinds the copied `.ecsi` index and `.integrity` stamp of the copy of `db_leaf` to the
/// copy. `on_rebound` gets each sidecar leaf directly after its replacement.
fn rebind_database_sidecars_at(
    source_dir: &fs::File,
    target_dir: &fs::File,
    db_leaf: &OsStr,
    on_rebound: &mut dyn FnMut(&OsStr) -> Result<(), Error>,
) -> Result<(), Error> {
    let src_file = open_regular_at(source_dir, db_leaf, RegularFileAccess::ReadOnly)?;
    let src_object = opened_file_identity(&src_file)?;
    let src_meta = src_file.metadata()?;
    let src_len = src_meta.len();
    let src_modified = src_meta.modified()?;
    drop(src_file);

    let db_file = open_regular_at(target_dir, db_leaf, RegularFileAccess::ReadOnly)?;
    let new_object = opened_file_identity(&db_file)?;
    let meta = db_file.metadata()?;
    let new_len = meta.len();
    let new_modified = meta.modified()?;
    drop(db_file);

    let src_stamp = crate::db::SidecarFileStamp {
        object: src_object,
        length: src_len,
        modified: src_modified,
    };
    let dst_stamp = crate::db::SidecarFileStamp {
        object: new_object,
        length: new_len,
        modified: new_modified,
    };

    // Rebind `.db3.ecsi` if present and valid for source.
    let preferred = crate::db::preferred_sidecar_leaf(db_leaf);
    if crate::db::rebind_index_source_at(target_dir, &preferred, src_stamp, dst_stamp)? {
        on_rebound(&preferred)?;
    }
    // Rebind `.db3.integrity` stamp if present and valid for source.
    if crate::db::rebind_stamp_at(target_dir, db_leaf, src_stamp, dst_stamp)? {
        on_rebound(&crate::db::integrity_stamp_leaf(db_leaf))?;
    }
    Ok(())
}

pub(crate) enum FolderSwitchGrantLookup {
    Replay(FolderStatus),
    Live {
        kind: FolderSwitchKind,
        source_root: PathRef,
        source_identity: Identity,
        target_path: PathBuf,
        target_identity: Identity,
        target_display_name: String,
        target_expected_identity: Option<Identity>,
    },
}

#[derive(Debug)]
pub(crate) struct PreparedFolderMove {
    pub(crate) kind: FolderSwitchKind,
    pub(crate) source_root: PathRef,
    pub(crate) source_path: PathBuf,
    pub(crate) source_identity: (u64, u64),
    pub(crate) target_path: PathBuf,
    pub(crate) target_identity: (u64, u64),
    pub(crate) target_display_name: String,
    pub(crate) target_expected_identity: Option<Identity>,
    /// The Libraries that must keep their files, for a move the player asked for.
    pub(crate) libraries: Vec<FileWorkspaceHandle>,
}

impl PreparedFolderMove {
    pub(crate) fn for_legacy_migration(
        kind: FolderSwitchKind,
        source_root: PathRef,
        source_path: PathBuf,
        source_identity: (u64, u64),
        target_path: PathBuf,
        target_identity: (u64, u64),
        target_display_name: String,
    ) -> Self {
        Self {
            kind,
            source_root,
            source_path,
            source_identity,
            target_path,
            target_identity,
            target_display_name,
            target_expected_identity: Some(Identity {
                a: target_identity.0,
                b: target_identity.1,
            }),
            libraries: Vec::new(),
        }
    }
}

impl PathAuthority {
    pub(crate) fn quiesce_engine_root(&self, root_identity: (u64, u64)) -> EngineRootQuiesceGuard {
        self.quiesced_engine_roots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .insert(root_identity);
        EngineRootQuiesceGuard {
            quiesced: Arc::clone(&self.quiesced_engine_roots),
            root_identity,
            lifted: false,
        }
    }

    pub(super) fn is_engine_root_quiesced(&self, root_identity: (u64, u64)) -> bool {
        self.quiesced_engine_roots
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .contains(&root_identity)
    }

    pub(super) fn is_under_quiesced_engine_root(
        &self,
        path: &Path,
        identity: Option<(u64, u64)>,
        parent_identity: Option<(u64, u64)>,
    ) -> bool {
        let quiesced: Vec<(u64, u64)> = {
            let guard = self
                .quiesced_engine_roots
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if guard.is_empty() {
                return false;
            }
            guard.iter().copied().collect()
        };
        if identity.is_some_and(|id| quiesced.contains(&id))
            || parent_identity.is_some_and(|id| quiesced.contains(&id))
        {
            return true;
        }
        // Walk ancestors tolerating missing intermediate directories (e.g., `{old_root}/{install_dir}`
        // already renamed to `{new_root}/{install_dir}` during the rename-to-commit window of an
        // interactive same-volume Engine Move while `{old_root}` still exists and is quiesced).
        let mut last_id: Option<(u64, u64)> = None;
        let mut current = path.parent();
        let mut depth = 0usize;
        while let Some(dir) = current {
            if depth >= MAX_ANCESTOR_WALK_DEPTH {
                break;
            }
            depth += 1;
            match open_directory_nofollow_readonly(dir) {
                Ok(file) => {
                    if let Ok(id) = opened_file_identity(&file) {
                        if quiesced.contains(&id) {
                            return true;
                        }
                        if last_id == Some(id) {
                            break;
                        }
                        last_id = Some(id);
                    }
                }
                Err(error) if error.is_missing_entry() => {}
                Err(_) => break,
            }
            current = dir.parent();
        }
        false
    }

    /// The registered engine files, for [`SharedPathAuthority::wait_for_answers`].
    pub(crate) fn engine_refs(&self) -> Vec<PathRef> {
        self.persistent
            .values()
            .filter(|entry| {
                entry.stored.operations.iter().any(|operation| {
                    matches!(
                        operation,
                        PathOperation::EngineExecute
                            | PathOperation::EngineConfigure
                            | PathOperation::EngineResourceRead
                    )
                })
            })
            .map(|entry| entry.stored.id.clone())
            .collect()
    }

    /// `silent` names the entries that do not answer.
    ///
    /// Collects all registered engine executable/configure and resource `PathRef`s currently
    /// residing under `source_identity` (matched by live ancestor directory identity).
    pub(crate) fn collect_engine_refs_under_root(
        &self,
        source_identity: (u64, u64),
        silent: &[PathRef],
    ) -> Result<(HashSet<PathRef>, HashSet<PathRef>), Error> {
        let mut executable_refs = HashSet::new();
        let mut resource_refs = HashSet::new();
        for entry in self.persistent.values() {
            let is_exec = entry.stored.operations.iter().any(|op| {
                matches!(
                    op,
                    PathOperation::EngineExecute | PathOperation::EngineConfigure
                )
            });
            let is_resource = entry
                .stored
                .operations
                .contains(&PathOperation::EngineResourceRead);
            if !is_exec && !is_resource {
                continue;
            }
            if silent.contains(&entry.stored.id)
                || self.startup_check_is_outstanding(&entry.stored.id.id)
            {
                // An entry on another volume than the source is not below it. One on the same volume
                // may be a running engine, which must not be overlooked.
                if entry.stored.identity.a != source_identity.0 {
                    continue;
                }
                if silent.contains(&entry.stored.id) {
                    return Err(does_not_answer());
                }
            }
            if let Ok(entry_path) = entry.stored.path.to_path() {
                if relative_from_ancestor_identity(
                    &entry_path,
                    entry.stored.parent_identity.as_ref(),
                    source_identity,
                )
                .is_some()
                {
                    if is_exec {
                        executable_refs.insert(entry.stored.id.clone());
                    }
                    if is_resource {
                        resource_refs.insert(entry.stored.id.clone());
                    }
                }
            }
        }
        Ok((executable_refs, resource_refs))
    }

    pub fn journal_path(&self, kind: FolderSwitchKind) -> PathBuf {
        self.registry_path
            .parent()
            .unwrap_or_else(|| Path::new("."))
            .join(kind.journal_filename())
    }

    pub(crate) fn has_unresolved_journal(&self, kind: FolderSwitchKind) -> bool {
        self.unresolved_journals.contains(&kind) || self.journal_path(kind).exists()
    }

    pub(crate) fn interrupted_move_root_error() -> Error {
        Error::FolderSwitch(FolderSwitchFailure::InterruptedMove)
            .with_root_failure(RootFailure::InterruptedMove)
    }

    pub(crate) fn entry_matches_identity(&self, id: &PathRef, expected: (u64, u64)) -> bool {
        self.persistent
            .get(&id.id)
            .is_some_and(|entry| (entry.stored.identity.a, entry.stored.identity.b) == expected)
    }

    /// Synchronously decides (purely by directory identity, never by path spelling) which kinds
    /// have the legacy app-data default active while the resolver's visible default is a different
    /// directory. Kinds with an unresolved journal, custom roots, unset roots, or where the
    /// resolver falls back to the legacy leaf are skipped.
    pub fn plan_legacy_default_migrations(
        &self,
        lookups: &DefaultDirLookups<'_>,
    ) -> Vec<LegacyMigrationCandidate> {
        let mut candidates = Vec::new();
        for kind in FolderSwitchKind::ALL {
            if self.has_unresolved_journal(kind) {
                continue;
            }
            let Some(active_id) = self.active_root_id_for_kind(kind) else {
                continue;
            };
            let Some(entry) = self.persistent.get(&active_id.id) else {
                continue;
            };
            let Ok(source_path) = entry.stored.path.to_path() else {
                continue;
            };
            let stored_identity = (entry.stored.identity.a, entry.stored.identity.b);
            let Some(legacy_identity) = live_legacy_default_identity(lookups, kind) else {
                continue;
            };
            if stored_identity != legacy_identity {
                continue;
            }
            if open_verified_directory(&source_path, legacy_identity).is_err() {
                continue;
            }
            if live_visible_default_identity(lookups, kind.visible_default_kind())
                .is_some_and(|id| (id.a, id.b) == legacy_identity)
            {
                // Resolver falls back to the legacy leaf (home unusable) or resolves to the same
                // directory: legacy == default, nothing to migrate.
                continue;
            }
            let engine_descendants = if kind == FolderSwitchKind::Engine {
                // No entry is named as silent, so nothing is refused.
                let (mut execs, resources) = self
                    .collect_engine_refs_under_root(legacy_identity, &[])
                    .unwrap_or_default();
                execs.extend(resources);
                execs
            } else {
                HashSet::new()
            };
            candidates.push(LegacyMigrationCandidate {
                kind,
                source_root: active_id,
                source_path,
                source_identity: legacy_identity,
                engine_descendants,
            });
        }
        candidates
    }

    pub fn active_root_id_for_kind(&self, kind: FolderSwitchKind) -> Option<PathRef> {
        match kind {
            FolderSwitchKind::Database => self.active_database_root.clone(),
            FolderSwitchKind::Engine => self.active_engine_root.clone(),
            FolderSwitchKind::Puzzle => self.active_puzzle_root.clone(),
        }
    }

    pub(super) fn write_journal_file(&self, journal: &FolderSwitchJournal) -> Result<(), Error> {
        #[cfg(test)]
        if take_test_fault(FolderSwitchTestFault::FailJournalWrite) {
            return Err(Error::FolderSwitch(FolderSwitchFailure::JournalWriteFailed));
        }
        let path = self.journal_path(journal.kind);
        let bytes = serde_json::to_vec(journal).map_err(|error| {
            log::error!("folder switch journal encode failed: {error}");
            Error::FolderSwitch(FolderSwitchFailure::JournalWriteFailed)
        })?;
        let outcome = atomic_replace(&path, |file| file.write_all(&bytes).map_err(Error::from))
            .map_err(|error| {
                log::error!("folder switch journal write failed: {}", error.diagnostic());
                Error::FolderSwitch(FolderSwitchFailure::JournalWriteFailed)
            })?;
        require_durable(outcome, crate::error::DurabilityStage::RegistryReplacement).map_err(
            |error| {
                log::error!(
                    "folder switch journal durability failed: {}",
                    error.diagnostic()
                );
                Error::FolderSwitch(FolderSwitchFailure::JournalWriteFailed)
            },
        )
    }

    fn remove_journal_file(&mut self, kind: FolderSwitchKind) {
        let path = self.journal_path(kind);
        match fs::remove_file(&path) {
            Ok(()) => {
                self.unresolved_journals.remove(&kind);
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                self.unresolved_journals.remove(&kind);
            }
            Err(error) => {
                log::warn!(
                    "failed to remove completed folder switch journal for {kind:?}: {error}"
                );
            }
        }
    }

    /// Runs at startup before any root of any kind is served. Settles any leftover move journal
    /// idempotently (rollback if active root is still source; finish cleanup if active root is
    /// target).
    ///
    /// The move itself never touches the originals of an uncommitted copy, and after a commit the new
    /// folder is complete. Undoing the one and cleaning up after the other therefore get this one
    /// attempt, and delete only what the other folder still has (`move_proof`). A copy whose commit
    /// did not survive is left in both folders. Then the journal goes, because a journal that
    /// outlives the next switch could delete the wrong copies. A half-done rename, an unreadable journal or an
    /// unknown active folder marks the kind unresolved, so it surfaces as
    /// `RootFailure::InterruptedMove` and retries on the next start.
    pub fn recover_folder_switch_journals(&mut self, lookups: &DefaultDirLookups<'_>) {
        self.recover_folder_switch_journals_asking(lookups, &Answers::new());
    }

    /// The window opens after this, so a folder that does not answer counts as one that cannot be
    /// opened (`d-20261222-22`). `answers` bounds the wait, for all journals together.
    pub(super) fn recover_folder_switch_journals_asking(
        &mut self,
        lookups: &DefaultDirLookups<'_>,
        answers: &Answers,
    ) {
        let journals: Vec<_> = FolderSwitchKind::ALL
            .into_iter()
            .filter_map(|kind| self.read_journal_for_recovery(kind))
            .collect();
        let silent = self.silent_journal_folders(&journals, answers);
        for journal in journals {
            self.settle_journal(journal, lookups, &silent);
        }
    }

    /// `None` without a journal, and for one that cannot be read, which marks the kind unresolved.
    fn read_journal_for_recovery(&mut self, kind: FolderSwitchKind) -> Option<FolderSwitchJournal> {
        let path = self.journal_path(kind);
        if !path.exists() {
            return None;
        }
        let refusal = match fs::read(&path) {
            Ok(raw) => match serde_json::from_slice::<FolderSwitchJournal>(&raw) {
                Ok(journal) if journal.version == JOURNAL_VERSION && journal.kind == kind => {
                    return Some(journal);
                }
                Ok(_) => "unsupported metadata".to_owned(),
                Err(error) => format!("corrupt: {error}"),
            },
            Err(error) => format!("could not be read: {error}"),
        };
        log::error!("folder switch journal for {kind:?} during startup recovery: {refusal}");
        self.unresolved_journals.insert(kind);
        None
    }

    fn silent_journal_folders(
        &self,
        journals: &[FolderSwitchJournal],
        answers: &Answers,
    ) -> HashSet<PathBuf> {
        let folders: Vec<PathBuf> = journals
            .iter()
            .flat_map(|journal| [&journal.source_root_path, &journal.target_root_path])
            .filter_map(|folder| folder.to_path().ok())
            .collect();
        let places: Vec<_> = folders.iter().map(|folder| Place::Picked(folder)).collect();
        match answers.silent(
            self.whereabouts(&places),
            answers.deadline(),
            &CancellationToken::new(),
        ) {
            Ok(silent) => silent
                .into_iter()
                .map(|asked| asked.into_location())
                .collect(),
            Err(error) => {
                log::error!(
                    "the folders of an interrupted move could not be asked: {}",
                    error.diagnostic()
                );
                folders.into_iter().collect()
            }
        }
    }

    /// Whether `kind`'s active root is the folder a journal recorded as `path` with `identity`. The
    /// registry renews the number of a folder on a drive without lasting inodes, a journal keeps the
    /// old one.
    fn active_root_is(
        &self,
        kind: FolderSwitchKind,
        path: &NativePath,
        identity: &Identity,
    ) -> bool {
        self.active_root_id_for_kind(kind)
            .and_then(|id| self.persistent.get(&id.id))
            .is_some_and(|entry| {
                entry.stored.identity == *identity
                    || path.to_path().is_ok_and(|path| {
                        creation::may_get_another_number(&path, identity)
                            && entry
                                .stored
                                .path
                                .to_path()
                                .is_ok_and(|active| active == path)
                    })
            })
    }

    fn settle_journal(
        &mut self,
        mut journal: FolderSwitchJournal,
        lookups: &DefaultDirLookups<'_>,
        silent: &HashSet<PathBuf>,
    ) {
        let kind = journal.kind;
        let active_is_target = self.active_root_is(
            kind,
            &journal.target_root_path,
            &journal.target_root_identity,
        );
        let active_is_source = self.active_root_is(
            kind,
            &journal.source_root_path,
            &journal.source_root_identity,
        );
        if !active_is_target && !active_is_source && self.active_root_may_be_lost(kind) {
            // A committed switch would look uncommitted, and its rollback would move the
            // user's files out of the folder they chose. An active source proves it was not.
            log::error!(
                "folder switch journal for {kind:?} left unresolved: the active folder is unknown"
            );
            self.unresolved_journals.insert(kind);
            return;
        }

        let outcome: Result<(), Error> = (|| {
            let source_path = journal.source_root_path.to_path()?;
            let target_path = journal.target_root_path.to_path()?;
            if silent.contains(&source_path) || silent.contains(&target_path) {
                return Err(does_not_answer());
            }
            if active_is_target {
                return self.finish_committed_move(&journal, &source_path, &target_path, lookups);
            }
            if journal.mode == TransferMode::Copy && journal.stage == JournalStage::Committed {
                log::warn!(
                    "the commit of a folder move for {kind:?} did not survive, both folders keep their files"
                );
                return Ok(());
            }
            if journal.mode == TransferMode::Rename {
                renew_journal(&mut journal, &source_path, &target_path)?;
            }
            let source_dir =
                open_verified_directory(&source_path, journal.source_root_identity.pair())?;
            let target_dir =
                open_verified_directory(&target_path, journal.target_root_identity.pair())?;
            rollback_transfer(&mut journal, source_dir.as_file(), target_dir.as_file())
        })();

        match outcome {
            Ok(()) => {
                self.remove_journal_file(kind);
                log::info!(
                    "recovered interrupted folder switch for {kind:?} (committed={active_is_target})"
                );
            }
            Err(error) if active_is_target || journal.mode == TransferMode::Copy => {
                log::warn!(
                    "folder switch recovery for {kind:?} left {} behind: {}",
                    if active_is_target {
                        "originals in the previous folder"
                    } else {
                        "copies in the folder that was chosen"
                    },
                    error.diagnostic()
                );
                self.remove_journal_file(kind);
            }
            Err(error) => {
                log::error!(
                    "startup folder switch recovery failed for {kind:?} (committed={active_is_target}): {}",
                    error.diagnostic()
                );
                self.unresolved_journals.insert(kind);
            }
        }
    }

    fn finish_committed_move(
        &self,
        journal: &FolderSwitchJournal,
        source_path: &Path,
        target_path: &Path,
        lookups: &DefaultDirLookups<'_>,
    ) -> Result<(), Error> {
        let source_dir =
            match open_verified_directory(source_path, journal.source_root_identity.pair()) {
                Ok(source_dir) => source_dir,
                // Source directory already gone (e.g. empty legacy default removed).
                Err(error) if error.is_missing_entry() => return Ok(()),
                Err(error) => return Err(error),
            };
        if journal.mode == TransferMode::Rename {
            return cleanup_after_commit(journal, None, source_dir, source_path, lookups);
        }
        let target_dir = open_verified_directory(target_path, journal.target_root_identity.pair())?;
        let copying_began = match journal.copying_began {
            Some(began) => began,
            // An earlier version wrote the journal, last of all after the copying. An original of
            // exactly that time still counts as older, hence the smallest step all systems have.
            None => {
                fs::metadata(self.journal_path(journal.kind))?.modified()?
                    + Duration::from_micros(1)
            }
        };
        let proof = CopyProof::Found {
            copies: target_dir.as_file(),
            copying_began,
        };
        cleanup_after_commit(journal, Some(&proof), source_dir, source_path, lookups)
    }

    pub(super) fn issue_folder_switch_grant(
        &mut self,
        kind: FolderSwitchKind,
        source_root: PathRef,
        source_identity: Identity,
        target_acquired: AcquiredTarget,
        target_display_name: String,
        target_expected_identity: Option<Identity>,
    ) -> Result<FolderSwitchGrant, Error> {
        let id = self.insert_dialog_grant(
            target_acquired,
            target_display_name,
            PathClass::SingleDialogGrant,
            vec![kind.root_operation()],
            (PICKER_DIALOG_GRANT_TTL, 1),
            Some(FolderSwitchGrantMetadata {
                kind,
                source_root,
                source_identity,
                target_expected_identity,
                committed_status: None,
            }),
        )?;
        Ok(FolderSwitchGrant { id, kind })
    }

    pub(crate) fn cancel_folder_switch_grant(&mut self, grant: &FolderSwitchGrant) {
        self.evict_dialogs();
        let should_remove = self.dialogs.get(&grant.id.id).is_some_and(|entry| {
            entry
                .folder_switch
                .as_ref()
                .is_some_and(|meta| meta.kind == grant.kind && meta.committed_status.is_none())
        });
        if should_remove {
            self.dialogs.remove(&grant.id.id);
        }
    }

    pub(crate) fn lookup_folder_switch_grant(
        &mut self,
        grant: &FolderSwitchGrant,
    ) -> Result<FolderSwitchGrantLookup, Error> {
        self.evict_dialogs();
        let entry = self
            .dialogs
            .get(&grant.id.id)
            .ok_or(Error::FolderSwitch(FolderSwitchFailure::ExpiredGrant))?;
        let meta = entry
            .folder_switch
            .as_ref()
            .filter(|meta| meta.kind == grant.kind)
            .ok_or(Error::FolderSwitch(FolderSwitchFailure::ExpiredGrant))?;
        if let Some(status) = &meta.committed_status {
            return Ok(FolderSwitchGrantLookup::Replay(status.clone()));
        }
        if entry.uses_left == 0 {
            return Err(Error::FolderSwitch(FolderSwitchFailure::ExpiredGrant));
        }
        let target_path = entry
            .entry
            .stored
            .path
            .to_path()
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::IdentityChanged))?;
        Ok(FolderSwitchGrantLookup::Live {
            kind: meta.kind,
            source_root: meta.source_root.clone(),
            source_identity: meta.source_identity.clone(),
            target_path,
            target_identity: entry.entry.stored.identity.clone(),
            target_display_name: entry.entry.stored.display_name.clone(),
            target_expected_identity: meta.target_expected_identity.clone(),
        })
    }

    pub(crate) fn mark_folder_switch_grant_committed(
        &mut self,
        grant: &FolderSwitchGrant,
        status: FolderStatus,
    ) {
        if let Some(entry) = self.dialogs.get_mut(&grant.id.id) {
            entry.uses_left = 0;
            if let Some(meta) = entry.folder_switch.as_mut() {
                meta.committed_status = Some(status);
            }
        }
    }

    pub(crate) fn folder_status_for_kind(
        &mut self,
        kind: FolderSwitchKind,
        lookups: &DefaultDirLookups<'_>,
    ) -> Result<FolderStatus, Error> {
        match kind {
            FolderSwitchKind::Database => self.database_folder_status(lookups),
            FolderSwitchKind::Engine => self.engine_folder_status(lookups),
            FolderSwitchKind::Puzzle => self.puzzle_folder_status(lookups),
        }
    }

    /// Evaluates choosing `target_path` for `kind`. Returns `Ok(None)` when the target was
    /// immediately activated (empty/unusable/missing/silent/same source), or `Ok(Some((grant, display_name, item_count)))`
    /// when movable content exists and the user must choose Move / Use new folder only / Cancel.
    pub(crate) fn choose_folder_switch(
        &mut self,
        kind: FolderSwitchKind,
        target_path: &Path,
        target_display_name: String,
        target_expected_identity: Option<VerifiedIdentity>,
        silent: &[PathRef],
    ) -> Result<Option<(FolderSwitchGrant, String, u32)>, Error> {
        // InterruptedMove ALWAYS takes precedence over every other result, including Activated.
        if self.has_unresolved_journal(kind) {
            return Err(Error::FolderSwitch(FolderSwitchFailure::InterruptedMove));
        }
        let target_acquired = acquire_target(target_path, AcquireShape::Root)?;
        reject_disagreeing_expected_identity(&target_acquired.identity, target_expected_identity)?;

        let active_id = self.active_root_id_for_kind(kind);
        let source_resolved = match active_id {
            // A folder that does not answer is as unusable as a missing one.
            Some(ref id) if silent.contains(id) => None,
            Some(ref id) => match self.resolve_active_root(Some(id.clone()), kind.root_operation())
            {
                Ok(Some(valid_id)) => Some(valid_id),
                Ok(None) | Err(_) => None,
            },
            None => None,
        };

        let Some(source_root_id) = source_resolved else {
            // No active root or current root is unusable/missing -> activate target directly.
            self.activate_root_directly(
                kind,
                &target_acquired.path,
                target_display_name,
                target_expected_identity,
            )?;
            return Ok(None);
        };

        let source_entry = self
            .persistent
            .get(&source_root_id.id)
            .cloned()
            .ok_or_else(|| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
        let source_identity = source_entry.stored.identity.clone();

        if source_identity == target_acquired.identity {
            // Already active on this exact directory -> Activated without a grant.
            return Ok(None);
        }

        let source_path = source_entry
            .stored
            .path
            .to_path()
            .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
        let source_dir =
            open_verified_directory(&source_path, (source_identity.a, source_identity.b))
                .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;

        let item_count =
            self.count_movable_for_kind(kind, source_dir.as_file(), source_identity.clone())?;

        if item_count == 0 {
            self.activate_root_directly(
                kind,
                &target_acquired.path,
                target_display_name,
                target_expected_identity,
            )?;
            return Ok(None);
        }

        let grant = self.issue_folder_switch_grant(
            kind,
            source_root_id,
            source_identity,
            target_acquired,
            target_display_name.clone(),
            target_expected_identity.map(|v| {
                let (a, b) = v.pair();
                Identity { a, b }
            }),
        )?;
        Ok(Some((grant, target_display_name, item_count)))
    }

    pub(crate) fn activate_root_directly(
        &mut self,
        kind: FolderSwitchKind,
        target_path: &Path,
        target_display_name: String,
        target_expected_identity: Option<VerifiedIdentity>,
    ) -> Result<PathRef, Error> {
        let root = self.get_or_create_root_for_kind(
            kind,
            target_path,
            target_display_name,
            target_expected_identity,
        )?;
        match kind {
            FolderSwitchKind::Database => {
                self.set_active_database_root(&DatabaseRootHandle::new(root.clone()))?;
            }
            FolderSwitchKind::Engine => {
                self.set_active_engine_root(&EngineRootHandle::new(root.clone()))?;
            }
            FolderSwitchKind::Puzzle => {
                self.set_active_puzzle_root(&PuzzleRootHandle::new(root.clone()))?;
            }
        }
        Ok(root)
    }

    fn get_or_create_root_for_kind(
        &mut self,
        kind: FolderSwitchKind,
        path: &Path,
        display_name: String,
        expected_identity: Option<VerifiedIdentity>,
    ) -> Result<PathRef, Error> {
        Ok(match kind {
            FolderSwitchKind::Database => self
                .get_or_create_database_root(path, display_name, expected_identity)?
                .path_ref()
                .clone(),
            FolderSwitchKind::Engine => self
                .get_or_create_engine_root(path, display_name, expected_identity)?
                .path_ref()
                .clone(),
            FolderSwitchKind::Puzzle => self
                .get_or_create_puzzle_root(path, display_name, expected_identity)?
                .path_ref()
                .clone(),
        })
    }

    /// The source folder's stored path, provided `source_root` is still the active root and its
    /// entry still names the directory the grant captured.
    fn granted_source_path(
        &self,
        kind: FolderSwitchKind,
        source_root: &PathRef,
        source_identity: &Identity,
    ) -> Result<PathBuf, Error> {
        let changed = || Error::FolderSwitch(FolderSwitchFailure::IdentityChanged);
        if self.active_root_id_for_kind(kind).as_ref() != Some(source_root) {
            return Err(changed());
        }
        let source = self.persistent.get(&source_root.id).ok_or_else(changed)?;
        if source.stored.identity != *source_identity {
            return Err(changed());
        }
        source.stored.path.to_path().map_err(|_| changed())
    }

    fn count_movable_for_kind(
        &self,
        kind: FolderSwitchKind,
        source_dir: &fs::File,
        source_identity: Identity,
    ) -> Result<u32, Error> {
        match kind {
            FolderSwitchKind::Database => count_databases(source_dir, true),
            FolderSwitchKind::Puzzle => count_databases(source_dir, false),
            FolderSwitchKind::Engine => {
                let installed = self
                    .catalog_install_leaves_for_root(source_identity)
                    .into_iter()
                    .filter(|leaf| {
                        !entry_identity_at(source_dir, leaf, true)
                            .is_err_and(|error| error.is_missing_entry())
                    })
                    .count();
                Ok(u32::try_from(installed).unwrap_or(u32::MAX))
            }
        }
    }

    pub(crate) fn enumerate_movable_for_kind(
        &self,
        kind: FolderSwitchKind,
        source_dir: &fs::File,
        source_identity: (u64, u64),
    ) -> Result<Vec<JournalItem>, Error> {
        match kind {
            FolderSwitchKind::Database => enumerate_database_movable(source_dir, true),
            FolderSwitchKind::Puzzle => enumerate_database_movable(source_dir, false),
            FolderSwitchKind::Engine => {
                let leaves = self.catalog_install_leaves_for_root(Identity {
                    a: source_identity.0,
                    b: source_identity.1,
                });
                let mut items = Vec::new();
                for leaf in leaves {
                    match entry_identity_at(source_dir, &leaf, true) {
                        Ok(dir_id) => {
                            let child_dir =
                                open_directory_at(source_dir, &leaf, false).map_err(|error| {
                                    if matches!(error.unlabelled(), Error::InvalidInput(_)) {
                                        Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree)
                                    } else {
                                        Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable)
                                    }
                                })?;
                            verify_tree_has_no_links(&child_dir, 0)?;
                            items.push(JournalItem::new(&leaf, true, false, dir_id));
                        }
                        Err(error) if error.is_missing_entry() => {}
                        Err(error) if matches!(error.unlabelled(), Error::InvalidInput(_)) => {
                            return Err(Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree));
                        }
                        Err(_) => {
                            return Err(Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable));
                        }
                    }
                }
                Ok(items)
            }
        }
    }

    /// Re-proves grant, collects metadata needed for quiesce and transfer without holding
    /// the authority lock across blocking filesystem copy or async quiesce.
    pub(crate) fn prepare_folder_move(
        &mut self,
        grant: &FolderSwitchGrant,
    ) -> Result<Result<PreparedFolderMove, FolderStatus>, Error> {
        if self.has_unresolved_journal(grant.kind) {
            return Err(Error::FolderSwitch(FolderSwitchFailure::InterruptedMove));
        }
        let lookup = self.lookup_folder_switch_grant(grant)?;
        match lookup {
            FolderSwitchGrantLookup::Replay(status) => Ok(Err(status)),
            FolderSwitchGrantLookup::Live {
                kind,
                source_root,
                source_identity,
                target_path,
                target_identity,
                target_display_name,
                target_expected_identity,
            } => {
                // Re-prove source root is still the active root and matches identity.
                let source_path = self.granted_source_path(kind, &source_root, &source_identity)?;

                Ok(Ok(PreparedFolderMove {
                    kind,
                    source_root,
                    source_path,
                    source_identity: (source_identity.a, source_identity.b),
                    target_path,
                    target_identity: (target_identity.a, target_identity.b),
                    target_display_name,
                    target_expected_identity,
                    libraries: Vec::new(),
                }))
            }
        }
    }

    /// Executes `useOnly` mode: re-proves both source and target identities, activates target root
    /// without moving any files, marks grant committed for lost-reply replay, and returns the new
    /// `FolderStatus`.
    pub(crate) fn apply_folder_switch_use_only(
        &mut self,
        grant: &FolderSwitchGrant,
        lookups: &DefaultDirLookups<'_>,
    ) -> Result<FolderStatus, Error> {
        if self.has_unresolved_journal(grant.kind) {
            return Err(Error::FolderSwitch(FolderSwitchFailure::InterruptedMove));
        }
        match self.lookup_folder_switch_grant(grant)? {
            FolderSwitchGrantLookup::Replay(status) => Ok(status),
            FolderSwitchGrantLookup::Live {
                kind,
                source_root,
                source_identity,
                target_path,
                target_identity,
                target_display_name,
                target_expected_identity,
            } => {
                // Re-prove source root is still active and its live directory identity matches.
                let source_path = self.granted_source_path(kind, &source_root, &source_identity)?;
                let _source_dir =
                    open_verified_directory(&source_path, (source_identity.a, source_identity.b))
                        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::IdentityChanged))?;

                let target_acquired = acquire_target(&target_path, AcquireShape::Root)
                    .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::IdentityChanged))?;
                if target_acquired.identity != target_identity {
                    return Err(Error::FolderSwitch(FolderSwitchFailure::IdentityChanged));
                }
                let expected =
                    target_expected_identity.map(|id| VerifiedIdentity::from_pair((id.a, id.b)));
                self.activate_root_directly(
                    kind,
                    &target_acquired.path,
                    target_display_name,
                    expected,
                )?;
                let status = self.folder_status_for_kind(kind, lookups)?;
                self.mark_folder_switch_grant_committed(grant, status.clone());
                Ok(status)
            }
        }
    }

    /// Commits a completed move: ensures/reuses the target root entry (Step 1), then rebases every
    /// moved descendant entry in place keeping its `PathRef` id (re-observing live identity and
    /// parent identity at the destination, or marking it unavailable under its new path when
    /// nothing of its kind was there before the move), rewrites `catalog_installs` /
    /// `catalog_uses` for engines, switches the active root in one atomic registry replacement
    /// (Step 2), and marks the grant committed for replay.
    ///
    /// `copied_from` is the still present source folder of a copied move, and `None` after a
    /// rename. After a copy, a file that differs from the registry or an install inventory in the
    /// target must differ in the source the same way. Otherwise the commit is refused.
    ///
    /// After an uncertain commit the old registry can come back with a power loss, so the caller
    /// must not delete the originals.
    pub(crate) fn commit_folder_move(
        &mut self,
        grant: Option<&FolderSwitchGrant>,
        prepared: &PreparedFolderMove,
        moved_items: &[JournalItem],
        copied_from: Option<&fs::File>,
        lookups: &DefaultDirLookups<'_>,
    ) -> Result<(FolderStatus, CommitDurability), Error> {
        #[cfg(test)]
        if take_test_fault(FolderSwitchTestFault::FailCommit) {
            return Err(Error::Io(Box::new(std::io::Error::other(
                "injected commit failure",
            ))));
        }
        let kind = prepared.kind;
        let expected_target = prepared
            .target_expected_identity
            .as_ref()
            .map(|id| VerifiedIdentity::from_pair((id.a, id.b)));

        // Step 1: ensure or reuse the target root entry in the registry by live identity.
        let target_root_id = self.get_or_create_root_for_kind(
            kind,
            &prepared.target_path,
            prepared.target_display_name.clone(),
            expected_target,
        )?;

        let target_root_stored = self
            .persistent
            .get(&target_root_id.id)
            .ok_or_else(|| Error::Conflict("target root disappeared before commit".into()))?
            .stored
            .clone();
        // The items were moved into the directory the grant captured, not into one that has
        // replaced it at the same path since.
        let target_identity = &target_root_stored.identity;
        if (target_identity.a, target_identity.b) != prepared.target_identity {
            return Err(Error::FolderSwitch(FolderSwitchFailure::IdentityChanged));
        }

        let target_root_path = target_root_stored.path.to_path()?;

        // Build folded set of moved top-level leaves so foreign entries are untouched and
        // case/normalization variants still match on Windows and macOS.
        let moved_leaves_folded: HashSet<Vec<u8>> = moved_items
            .iter()
            .filter_map(|item| {
                item.leaf
                    .to_path()
                    .ok()
                    .map(|p| fold_leaf_name_for_collision(p.as_os_str()))
            })
            .collect();

        let mut candidate = self.persistent.clone();
        let mut identity_map: BTreeMap<(PathBuf, u64, u64), (PathBuf, u64, u64)> = BTreeMap::new();

        for entry in candidate.values_mut() {
            if entry.stored.id == prepared.source_root || entry.stored.id == target_root_id {
                continue;
            }
            let Ok(old_path) = entry.stored.path.to_path() else {
                continue;
            };
            // The walk opens every folder above the entry, and one on a drive that no longer
            // answers would hold the authority lock. The previous folder's own volume has just
            // answered. An entry on another volume is only below it when a drive is mounted there.
            if entry.stored.identity.a != prepared.source_identity.0
                && !old_path.starts_with(&prepared.source_path)
            {
                continue;
            }
            let Some(rel) = relative_from_ancestor_identity(
                &old_path,
                entry.stored.parent_identity.as_ref(),
                prepared.source_identity,
            ) else {
                continue;
            };
            let Some(first_comp) = rel.components().next() else {
                continue;
            };
            if !moved_leaves_folded.contains(&fold_leaf_name_for_collision(first_comp.as_os_str()))
            {
                continue;
            }
            let new_path = prepared.target_path.join(&rel);
            let shape = AcquireShape::for_persistent_class(
                entry.stored.class,
                parent_access_for_operations(&entry.stored.operations),
            );
            let acquired = match acquire_target(&new_path, shape) {
                Ok(acquired) => acquired,
                Err(error)
                    if is_absent_or_other_kind(&error)
                        && (copied_from.is_none()
                            || acquire_target(&old_path, shape)
                                .is_err_and(|error| is_absent_or_other_kind(&error))) =>
                {
                    // Nothing of its kind was there before the move: the entry follows its folder and
                    // stays unavailable. The path is not opened, so it builds on the canonical root.
                    log::warn!(
                        "folder switch keeps entry {} unavailable, nothing of its kind was there before the move",
                        entry.stored.id.id
                    );
                    let followed_path = target_root_path.join(&rel);
                    if entry.stored.parent_identity.is_some() {
                        if let Some(parent) = followed_path.parent().and_then(|parent| {
                            open_directory_nofollow_readonly(parent)
                                .and_then(|parent| identity_from_open_file(&parent))
                                .ok()
                        }) {
                            entry.stored.parent_identity = Some(parent);
                        }
                    }
                    let (a, b) = (entry.stored.identity.a, entry.stored.identity.b);
                    identity_map.insert((old_path, a, b), (followed_path.clone(), a, b));
                    entry.stored.path = NativePath::from_path(&followed_path);
                    entry.availability = PathAvailability::Unavailable;
                    continue;
                }
                Err(error) => return Err(error),
            };
            let old_key = (old_path, entry.stored.identity.a, entry.stored.identity.b);
            let new_val = (
                acquired.path.clone(),
                acquired.identity.a,
                acquired.identity.b,
            );
            identity_map.insert(old_key, new_val);

            entry.stored.path = NativePath::from_path(&acquired.path);
            entry.stored.identity = acquired.identity;
            entry.stored.parent_identity = acquired.parent_identity;
            entry.availability = PathAvailability::Available;
        }

        // For engines: rewrite catalog_installs and catalog_uses before committing.
        let prev_catalog_installs = self.catalog_installs.clone();
        let prev_catalog_uses = self.catalog_uses.clone();
        if kind == FolderSwitchKind::Engine {
            if let Err(error) = self.rebase_catalog_installs_for_move(
                Identity {
                    a: prepared.source_identity.0,
                    b: prepared.source_identity.1,
                },
                &target_root_stored,
                &moved_leaves_folded,
                &identity_map,
                copied_from,
            ) {
                self.catalog_installs = prev_catalog_installs;
                self.catalog_uses = prev_catalog_uses;
                return Err(error);
            }
        }

        let (active_db, active_puzzle, active_engine) = match kind {
            FolderSwitchKind::Database => (
                Some(target_root_id.clone()),
                self.active_puzzle_root.clone(),
                self.active_engine_root.clone(),
            ),
            FolderSwitchKind::Puzzle => (
                self.active_database_root.clone(),
                Some(target_root_id.clone()),
                self.active_engine_root.clone(),
            ),
            FolderSwitchKind::Engine => (
                self.active_database_root.clone(),
                self.active_puzzle_root.clone(),
                Some(target_root_id.clone()),
            ),
        };

        let commit_result = self.commit_state(
            candidate,
            active_db,
            active_puzzle,
            active_engine,
            self.pending_artifacts.clone(),
            None,
        );
        let durability = match commit_result {
            Ok(durability) => durability,
            Err(error) => {
                if kind == FolderSwitchKind::Engine {
                    self.catalog_installs = prev_catalog_installs;
                    self.catalog_uses = prev_catalog_uses;
                }
                return Err(error);
            }
        };
        #[cfg(test)]
        let durability = if take_test_fault(FolderSwitchTestFault::UncertainCommit) {
            CommitDurability::DurabilityUncertain(
                crate::error::DurabilityStage::RegistryReplacement,
            )
        } else {
            durability
        };

        let status = self.folder_status_for_kind(kind, lookups)?;
        if let Some(grant) = grant {
            self.mark_folder_switch_grant_committed(grant, status.clone());
        }
        Ok((status, durability))
    }

    pub fn mark_unresolved_journal(&mut self, kind: FolderSwitchKind) {
        self.unresolved_journals.insert(kind);
    }
}

/// Rolls back a failed or stopped transfer or a failed commit, settles the journal, disarms the
/// backstop, and maps the outcome to the appropriate closed `FolderSwitchFailure`. A move the
/// player stopped (`Error::Cancellation`) keeps that error once everything is back.
fn settle_failed_move(
    authority: &SharedPathAuthority,
    phase: &str,
    primary: Error,
    journal: &mut FolderSwitchJournal,
    source_dir: &fs::File,
    target_dir: &fs::File,
    backstop: &mut MoveBackstopGuard,
) -> Error {
    let kind = journal.kind;
    let rolled_back = match primary.unlabelled() {
        Error::FolderSwitch(FolderSwitchFailure::SymlinkInTree) => {
            FolderSwitchFailure::SymlinkInTree
        }
        _ if primary.is_database_disk_full() => FolderSwitchFailure::DiskFull,
        _ => FolderSwitchFailure::TransferFailedRolledBack,
    };
    let stopped = matches!(primary.unlabelled(), Error::Cancellation);
    if stopped {
        log::info!("folder switch stopped by the player ({phase}) for {kind:?}");
    } else {
        log::error!(
            "folder switch {phase} failed for {kind:?}: {}",
            primary.diagnostic()
        );
    }
    match rollback_transfer(journal, source_dir, target_dir) {
        Ok(()) => {
            let _ = authority.with_mut(|auth| auth.remove_journal_file(kind));
            backstop.disarm();
            if stopped {
                return Error::Cancellation;
            }
            Error::FolderSwitch(rolled_back)
        }
        Err(rollback_err) => {
            log::error!(
                "folder switch rollback after {phase} failure incomplete for {kind:?}: primary={}; rollback={}",
                primary.diagnostic(),
                rollback_err.diagnostic()
            );
            let _ = authority.with_mut(|auth| {
                let _ = auth.write_journal_file(journal);
                auth.mark_unresolved_journal(kind);
            });
            backstop.disarm();
            Error::FolderSwitch(FolderSwitchFailure::RollbackIncomplete)
        }
    }
}

/// Whether moving `items` would take files away from the Library or from another active folder, which
/// stay where they are. A Library that lies in a moved folder moves whole, and its entries follow.
fn takes_files_of_another_folder(
    authority: &SharedPathAuthority,
    prepared: &PreparedFolderMove,
    source_dir: &fs::File,
    source_ancestors: &[(u64, u64)],
    items: &[JournalItem],
    cancellation: &CancellationToken,
) -> Result<bool, Error> {
    let source = prepared.source_identity;
    let others: &[FolderSwitchKind] = match prepared.kind {
        FolderSwitchKind::Database => &[FolderSwitchKind::Puzzle, FolderSwitchKind::Engine],
        FolderSwitchKind::Puzzle => &[FolderSwitchKind::Database],
        FolderSwitchKind::Engine => &[],
    };
    for &kind in others {
        let id = authority.with_mut(|auth| auth.active_root_id_for_kind(kind))?;
        let folders = folder_and_ancestors(authority, id, kind.root_operation(), cancellation)?;
        let moves_along = folders.iter().any(|folder| {
            items.iter().any(|item| {
                item.is_dir && (item.source_identity.a, item.source_identity.b) == *folder
            })
        });
        if folders.first() == Some(&source) || moves_along {
            return Ok(true);
        }
    }
    if prepared.kind != FolderSwitchKind::Database {
        return Ok(false);
    }
    let mut inside_library = false;
    for library in &prepared.libraries {
        let id = Some(library.path_ref().clone());
        let folders = folder_and_ancestors(authority, id, PathOperation::ReadPgn, cancellation)?;
        inside_library |= folders
            .first()
            .is_some_and(|library| *library == source || source_ancestors.contains(library));
    }
    if !inside_library {
        return Ok(false);
    }
    for item in items.iter().filter(|item| item.is_dir) {
        let leaf = item.leaf.to_path()?;
        if count_files_below(source_dir, leaf.as_os_str(), 1, |name| {
            is_pgn_path(Path::new(name))
        }) > 0
        {
            return Ok(true);
        }
    }
    Ok(false)
}

/// The identities of the folder `id` and of those above it, the folder first. Empty without a folder
/// and for one that cannot be used now, which holds nothing a move could take.
fn folder_and_ancestors(
    authority: &SharedPathAuthority,
    id: Option<PathRef>,
    operation: PathOperation,
    cancellation: &CancellationToken,
) -> Result<Vec<(u64, u64)>, Error> {
    let Some(id) = id else {
        return Ok(Vec::new());
    };
    let found = authority
        .with_paths_cancellable(&[Place::Stored(&id)], cancellation, |auth| {
            auth.root_path(&id, operation)
        })
        .and_then(|path| path)
        .and_then(|path| {
            let folder = opened_file_identity(&open_directory_nofollow_readonly(&path)?)?;
            let mut folders = vec![folder];
            folders.extend(ancestor_identities(&path)?);
            Ok(folders)
        });
    match found {
        Ok(folders) => Ok(folders),
        Err(error) if matches!(error.unlabelled(), Error::Cancellation) => Err(error),
        Err(error) => {
            log::info!(
                "folder switch passes over another folder that is unavailable: {}",
                error.diagnostic()
            );
            Ok(Vec::new())
        }
    }
}

/// Executes the blocking preflight + journal + transfer + commit + cleanup phase of a folder move.
/// Caller holds the per-kind writer guard and all quiesce barriers (databases / engines / puzzles).
/// `cancellation` is the token of the running operation: it ends when `control`'s token ends and when
/// the app closes.
pub(crate) fn execute_folder_move_blocking(
    authority: &SharedPathAuthority,
    grant: Option<&FolderSwitchGrant>,
    prepared: &PreparedFolderMove,
    lookups: &DefaultDirLookups<'_>,
    cancellation: &CancellationToken,
    control: &mut FolderMoveControl,
) -> Result<FolderStatus, Error> {
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    // 1. Re-prove both directories and identities.
    let source_dir = open_verified_directory(&prepared.source_path, prepared.source_identity)
        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::IdentityChanged))?;
    let target_dir = open_verified_directory(&prepared.target_path, prepared.target_identity)
        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::IdentityChanged))?;

    // 2. Preflight: same folder, nested either way, target writable, enumerate + symlink check, collisions.
    if prepared.source_identity == prepared.target_identity {
        return Err(Error::FolderSwitch(FolderSwitchFailure::SameFolder));
    }
    let source_ancestors = ancestor_identities(&prepared.source_path)
        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::SourceUnreadable))?;
    let target_ancestors = ancestor_identities(&prepared.target_path)
        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::TargetUnwritable))?;
    if target_ancestors.contains(&prepared.source_identity)
        || source_ancestors.contains(&prepared.target_identity)
    {
        return Err(Error::FolderSwitch(FolderSwitchFailure::NestedFolders));
    }

    probe_writable(target_dir.as_file())
        .map_err(|_| Error::FolderSwitch(FolderSwitchFailure::TargetUnwritable))?;

    let mut items = authority.with_paths(&[Place::ActiveRoot(prepared.kind)], |auth| {
        auth.enumerate_movable_for_kind(
            prepared.kind,
            source_dir.as_file(),
            prepared.source_identity,
        )
    })??;

    // The startup migration has no dialog that could offer the other way.
    if grant.is_some()
        && takes_files_of_another_folder(
            authority,
            prepared,
            source_dir.as_file(),
            &source_ancestors,
            &items,
            cancellation,
        )?
    {
        return Err(Error::FolderSwitch(FolderSwitchFailure::SharedFolder));
    }

    check_collisions(target_dir.as_file(), &items)?;

    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }

    // 3. Decide TransferMode from opened-handle device/volume identity.
    #[cfg(test)]
    let force_copy = control.force_copy || take_test_fault(FolderSwitchTestFault::ForceCopyMode);
    #[cfg(not(test))]
    let force_copy = false;

    let initial_mode = if !force_copy
        && same_volume_identities(prepared.source_identity, prepared.target_identity)
    {
        TransferMode::Rename
    } else {
        TransferMode::Copy
    };
    // A copy deletes the originals after the commit. A source folder that cannot be
    // written to is refused here, with the same answer a refused rename gives.
    let probe_source_writable = || {
        probe_writable(source_dir.as_file()).map_err(|error| {
            log::error!(
                "folder switch cannot remove the originals of {:?} after a copy: {}",
                prepared.kind,
                error.diagnostic()
            );
            Error::FolderSwitch(FolderSwitchFailure::TransferFailedRolledBack)
        })
    };
    let copying_began = match initial_mode {
        TransferMode::Copy => Some(probe_source_writable()?),
        TransferMode::Rename => None,
    };
    for item in items.iter_mut().filter(|item| !item.is_dir) {
        item.creation = creation::of_file(
            &prepared.source_path.join(item.leaf.to_path()?),
            &item.source_identity,
        );
    }

    let mut journal = FolderSwitchJournal {
        version: JOURNAL_VERSION,
        kind: prepared.kind,
        mode: initial_mode,
        source_root_path: NativePath::from_path(&prepared.source_path),
        source_root_identity: Identity {
            a: prepared.source_identity.0,
            b: prepared.source_identity.1,
        },
        target_root_path: NativePath::from_path(&prepared.target_path),
        target_root_identity: Identity {
            a: prepared.target_identity.0,
            b: prepared.target_identity.1,
        },
        stage: JournalStage::Prepared,
        copying_began,
        items,
    };

    // 4. Write durable write-ahead journal BEFORE the first filesystem mutation.
    authority.with_mut(|auth| auth.write_journal_file(&journal))??;

    let mut backstop = MoveBackstopGuard::new(prepared.kind);

    // 5. Perform transfer.
    let transfer_result: Result<CopiedOriginals, Error> = (|| {
        journal.stage = JournalStage::Transferring;
        let mut run = CopyRun::new(cancellation, control);
        let mut idx = 0usize;
        while idx < journal.items.len() {
            if cancellation.is_cancelled() {
                return Err(Error::Cancellation);
            }
            #[cfg(test)]
            if idx > 0 && trigger_cross_thread_cancel_after_first(prepared.source_identity) {
                cancellation.cancel();
                return Err(Error::Cancellation);
            }
            #[cfg(test)]
            if idx > 0 && take_test_fault(FolderSwitchTestFault::FailTransferAfterFirst) {
                return Err(Error::Io(Box::new(std::io::Error::other(
                    "injected transfer failure",
                ))));
            }
            let leaf_path = journal.items[idx].leaf.to_path()?;
            let leaf = leaf_path.as_os_str();
            let is_dir = journal.items[idx].is_dir;
            let expected_source = (
                journal.items[idx].source_identity.a,
                journal.items[idx].source_identity.b,
            );
            match journal.mode {
                TransferMode::Rename => {
                    #[cfg(test)]
                    let rename_res = if idx == 0
                        && take_test_fault(FolderSwitchTestFault::SimulateExdevOnFirstRename)
                    {
                        #[cfg(unix)]
                        let err = std::io::Error::from_raw_os_error(libc::EXDEV);
                        #[cfg(windows)]
                        let err = std::io::Error::from_raw_os_error(
                            windows_sys::Win32::Foundation::ERROR_NOT_SAME_DEVICE as i32,
                        );
                        Err(Error::Io(Box::new(err)))
                    } else {
                        rename_entry_at(
                            source_dir.as_file(),
                            leaf,
                            expected_source,
                            is_dir,
                            target_dir.as_file(),
                            leaf,
                        )
                    };
                    #[cfg(not(test))]
                    let rename_res = rename_entry_at(
                        source_dir.as_file(),
                        leaf,
                        expected_source,
                        is_dir,
                        target_dir.as_file(),
                        leaf,
                    );
                    match rename_res {
                        Ok(_outcome) => {
                            journal.items[idx].target_identity =
                                Some(journal.items[idx].source_identity.clone());
                            authority.with_mut(|auth| auth.write_journal_file(&journal))??;
                            idx += 1;
                        }
                        Err(error) if idx == 0 && is_cross_device_error(&error) => {
                            // Cross-device fallback on first rename -> switch to verified Copy mode.
                            journal.copying_began = Some(probe_source_writable()?);
                            journal.mode = TransferMode::Copy;
                            authority.with_mut(|auth| auth.write_journal_file(&journal))??;
                            // Retry same idx in Copy mode.
                        }
                        Err(error) => return Err(error),
                    }
                }
                TransferMode::Copy => {
                    run.measure_once(source_dir.as_file(), &journal.items)?;
                    let mut record_created = |dest_id: (u64, u64)| -> Result<(), Error> {
                        journal.items[idx].target_identity = Some(Identity {
                            a: dest_id.0,
                            b: dest_id.1,
                        });
                        authority.with_mut(|auth| auth.write_journal_file(&journal))??;
                        Ok(())
                    };
                    let target_id = if is_dir {
                        copy_and_verify_tree_at(
                            source_dir.as_file(),
                            target_dir.as_file(),
                            leaf,
                            Some(expected_source),
                            0,
                            &mut run,
                            &mut record_created,
                        )?
                    } else {
                        copy_and_verify_file_at(
                            source_dir.as_file(),
                            target_dir.as_file(),
                            leaf,
                            Some(expected_source),
                            &mut run,
                            &mut record_created,
                        )?
                    };
                    journal.items[idx].target_identity = Some(Identity {
                        a: target_id.0,
                        b: target_id.1,
                    });
                    authority.with_mut(|auth| auth.write_journal_file(&journal))??;
                    idx += 1;
                }
            }
        }

        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }

        // For copied databases, rebind `.ecsi` and `.integrity` headers before commit and persist
        // their new identities in the journal so rollback stays exact.
        if journal.mode == TransferMode::Copy && prepared.kind == FolderSwitchKind::Database {
            rebind_copied_database_sidecars(
                authority,
                source_dir.as_file(),
                target_dir.as_file(),
                &mut journal,
            )?;
        }
        // Each copied file is flushed, but its name lives in the target folder. The originals are
        // deleted right after the commit, so the names have to be durable first. A rename flushes
        // both folders itself.
        if journal.mode == TransferMode::Copy {
            #[cfg(test)]
            if take_test_fault(FolderSwitchTestFault::FailTargetFolderSync) {
                return Err(Error::Io(Box::new(std::io::Error::other(
                    "injected target folder sync failure",
                ))));
            }
            crate::infra::fs::sync_file(target_dir.as_file())?;
        }
        Ok(run.originals)
    })();

    let abandon_cancelled_move = |phase: &str, backstop: &mut MoveBackstopGuard| -> Error {
        log::info!(
            "folder switch cancelled {phase} for {:?}; journal recovery will settle on next start",
            prepared.kind
        );
        let _ = authority.with_mut(|auth| auth.mark_unresolved_journal(prepared.kind));
        backstop.disarm();
        Error::Cancellation
    };

    // If transfer failed, explicitly roll back in-process.
    // When the app closes, leave the durable write-ahead journal on disk so next-start recovery
    // settles the tree without blocking shutdown. A move the player stopped is rolled back here.
    let originals = match transfer_result {
        Ok(originals) => originals,
        Err(primary) => {
            if matches!(primary.unlabelled(), Error::Cancellation) && !control.stop.is_requested() {
                return Err(abandon_cancelled_move("during transfer", &mut backstop));
            }
            return Err(settle_failed_move(
                authority,
                "transfer",
                primary,
                &mut journal,
                source_dir.as_file(),
                target_dir.as_file(),
                &mut backstop,
            ));
        }
    };

    if !control.stop.close_before_commit() {
        return Err(settle_failed_move(
            authority,
            "before commit",
            Error::Cancellation,
            &mut journal,
            source_dir.as_file(),
            target_dir.as_file(),
            &mut backstop,
        ));
    }
    if cancellation.is_cancelled() {
        return Err(abandon_cancelled_move("before commit", &mut backstop));
    }
    (control.report)(COMMIT_PERCENT);

    // 6. Commit the rebased entries and active-root switch.
    #[cfg(test)]
    if prepared.kind == FolderSwitchKind::Engine
        && take_test_fault(FolderSwitchTestFault::CorruptCopiedEngineFileBeforeCommit)
    {
        if let Some(first_item) = journal.items.first() {
            if let Ok(leaf) = first_item.leaf.to_path() {
                let _ = fs::write(
                    prepared.target_path.join(leaf).join("nnue/net.nnue"),
                    b"corrupted-after-copy",
                );
            }
        }
    }
    let copied_from = (journal.mode == TransferMode::Copy).then(|| source_dir.as_file());
    let commit_result = authority.with_paths_unasked(|auth| {
        auth.commit_folder_move(grant, prepared, &journal.items, copied_from, lookups)
    })?;

    let (mut status, durability) = match commit_result {
        Ok(committed) => committed,
        Err(primary) => {
            return Err(settle_failed_move(
                authority,
                "registry commit",
                primary,
                &mut journal,
                source_dir.as_file(),
                target_dir.as_file(),
                &mut backstop,
            ));
        }
    };

    // 7. Post-commit cleanup.
    journal.stage = JournalStage::Committed;
    let _ = authority.with_mut(|auth| auth.write_journal_file(&journal));
    if cancellation.is_cancelled() {
        return Err(abandon_cancelled_move("before cleanup", &mut backstop));
    }
    let proof = (journal.mode == TransferMode::Copy).then_some(CopyProof::Noted(&originals));
    let cleanup = match durability {
        CommitDurability::DurabilityUncertain(stage) if proof.is_some() => {
            Err(Error::CommittedDurabilityUncertain(stage))
        }
        _ => cleanup_after_commit(
            &journal,
            proof.as_ref(),
            source_dir,
            &prepared.source_path,
            lookups,
        ),
    };
    if let Err(error) = cleanup {
        // The new folder is complete and active. A journal kept for a later attempt would block the
        // kind, and after another switch it could delete the wrong copies.
        log::warn!(
            "folder switch left originals in the previous folder of {:?}: {}",
            prepared.kind,
            error.diagnostic()
        );
    }
    if let Ok(Ok(updated)) = authority.with_paths_unasked(|auth| {
        auth.remove_journal_file(prepared.kind);
        let updated = auth.folder_status_for_kind(prepared.kind, lookups)?;
        if let Some(grant) = grant {
            auth.mark_folder_switch_grant_committed(grant, updated.clone());
        }
        Ok::<FolderStatus, Error>(updated)
    }) {
        status = updated;
    }
    backstop.disarm();
    Ok(status)
}
