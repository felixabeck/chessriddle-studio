//! Single-actor Library sync worker, lifecycle, scheduling and event throttling (S-5, S-6).

use crate::{
    chessriddle::{AccountError, AccountOwner},
    db::{sync_export::is_deferred_database_error, DatabaseRepository},
    infra::{
        blocking::BLOCKING_GATEWAY,
        path_authority::{
            ensure_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, AuthorizedDir,
            DatabaseHandle, DatabaseRootHandle, FileWorkspaceHandle, FolderSwitchCoordinator,
            FolderSwitchKind, SharedPathAuthority,
        },
    },
    library_sync::{
        planner::{
            account_listing_fingerprint, base_from, plan_reconcile, settle_removals,
            settle_sent_uploads, RejectedUploadPolicy, SyncAction, SyncDecision,
        },
        rejected_game::rejected_game_header,
        scan::{
            database_folder_change, has_unmatched_entries, match_candidates_to_entries,
            read_candidate_bytes_blocking, scan_workspace_blocking, CandidateFingerprint,
            CandidateReadOutcome, DatabaseFolderChange, DatabaseReach, ScanHashCache,
            ScanReadPolicy, ScanResult, ScannedCandidate,
        },
        state::{
            FileRejection, KeptSync, RejectedRequest, SentUpload, StoredLocator, SyncBase,
            SyncEntry, SyncMode, SyncSource, SyncState,
        },
        transfer::{self, TransferContext, TransferOutcome},
        wire::{
            LibraryContentResponse, LibraryFileKind, LibraryPrecondition, LibraryPutResponse,
            LibraryRejectionCode, LibraryRequestError, LibrarySource, StudioLibraryFile,
            StudioLibraryList,
        },
        LibrarySyncAttemptFailure, LibrarySyncChanged, LibrarySyncDatabaseFolderAnswer,
        LibrarySyncError, LibrarySyncFile, LibrarySyncFileStatus, LibrarySyncGameHeader,
        LibrarySyncHandle, LibrarySyncRefusal, LibrarySyncRemoteFile, LibrarySyncRemoteSource,
        LibrarySyncRemoteStatus, LibrarySyncResolution, LibrarySyncSnapshot, LibrarySyncState,
        LibrarySyncTransferProblem, LibrarySyncTurnOffMode, ABSENCE_DELETE_THRESHOLD,
    },
};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    ffi::OsString,
    future::Future,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_specta::Event as _;
use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

const WORKER_QUEUE_CAPACITY: usize = 32;
const DEFAULT_SCAN_INTERVAL: Duration = Duration::from_secs(20);
const DEFAULT_BACKOFF_BASE: Duration = Duration::from_secs(30);
const DEFAULT_BACKOFF_MAX: Duration = Duration::from_secs(15 * 60);
const DEFAULT_BUSY_RETRY_WAIT: Duration = Duration::from_secs(1);
const DEFAULT_EVENT_MIN_INTERVAL: Duration = Duration::from_millis(250);
/// How often an idle sync asks the website whether another device changed a file.
const DEFAULT_REMOTE_CHECK_INTERVAL: Duration = Duration::from_secs(60);
const MAX_TRANSIENT_RETRIES: u32 = 5;
/// How many runs in a row that failed on the keyring are tried again by themselves. Each may open
/// the keyring's prompt, so a dismissed one must not come back without end.
const MAX_KEYRING_RETRIES: u32 = 3;

type EventEmitter = Arc<dyn Fn(LibrarySyncChanged) + Send + Sync>;

#[derive(Clone, Debug)]
struct WorkerConfig {
    scan_interval: Duration,
    backoff_base: Duration,
    backoff_max: Duration,
    busy_retry_wait: Duration,
    event_min_interval: Duration,
    remote_check_interval: Duration,
    /// Optional cap on server `Retry-After` waits in tests.
    retry_after_cap: Option<Duration>,
    /// Optional shorter database migration gate timeout in tests.
    migration_wait_timeout: Option<Duration>,
}

impl Default for WorkerConfig {
    fn default() -> Self {
        Self {
            scan_interval: DEFAULT_SCAN_INTERVAL,
            backoff_base: DEFAULT_BACKOFF_BASE,
            backoff_max: DEFAULT_BACKOFF_MAX,
            busy_retry_wait: DEFAULT_BUSY_RETRY_WAIT,
            event_min_interval: DEFAULT_EVENT_MIN_INTERVAL,
            remote_check_interval: DEFAULT_REMOTE_CHECK_INTERVAL,
            retry_after_cap: None,
            migration_wait_timeout: None,
        }
    }
}

/// Shared pure mapping from one scanned candidate to its per-file status.
fn candidate_file_status(
    candidate: &ScannedCandidate,
    selected: bool,
    entry: Option<&SyncEntry>,
    override_status: Option<&LibrarySyncFileStatus>,
    default_selected_status: LibrarySyncFileStatus,
) -> LibrarySyncFileStatus {
    if candidate.empty {
        return LibrarySyncFileStatus::Empty;
    }
    if candidate.too_many_games {
        return LibrarySyncFileStatus::TooManyGames;
    }
    if candidate.oversized {
        return LibrarySyncFileStatus::TooLarge;
    }
    if candidate.invalid_pgn {
        return LibrarySyncFileStatus::local_invalid_pgn();
    }
    if candidate.unreadable {
        return LibrarySyncFileStatus::Unreadable;
    }
    if candidate.deferred {
        return LibrarySyncFileStatus::Pending;
    }
    if !selected {
        return LibrarySyncFileStatus::NotSelected;
    }
    if entry.is_some_and(|entry| entry.removed_elsewhere) {
        return LibrarySyncFileStatus::RemovedElsewhere;
    }
    if let Some(status) = override_status {
        return status.clone();
    }
    if candidate.without_games && entry.is_none_or(|entry| entry.base.is_none()) {
        return LibrarySyncFileStatus::NoGamesYet;
    }
    if let Some(rej) = entry.and_then(|e| e.last_rejection.as_ref()) {
        if candidate.content_sha256.as_deref() == Some(rej.content_sha256.as_str()) {
            return rej.file_status();
        }
    }
    default_selected_status
}

fn resolve_account_connected(result: Result<bool, AccountError>, last_known: bool) -> bool {
    match result {
        Ok(connected) => connected,
        Err(AccountError::Busy | AccountError::Storage) => last_known,
        Err(_) => false,
    }
}

/// Shared active-mode snapshot projection for both `LibrarySyncOwner::snapshot` and
/// `SyncActor::current_snapshot_for`. Removing mode (and any state pausing it) applies across
/// every workspace; active sync for another folder reports `OtherFolder`.
#[allow(clippy::too_many_arguments)]
fn project_active_snapshot(
    mode: SyncMode,
    synced_workspace: Option<&FileWorkspaceHandle>,
    workspace: FileWorkspaceHandle,
    revision: u32,
    available: bool,
    overall_state: LibrarySyncState,
    files: Vec<LibrarySyncFile>,
    remote_files: Vec<LibrarySyncRemoteFile>,
) -> LibrarySyncSnapshot {
    let same_workspace = synced_workspace == Some(&workspace);
    if mode == SyncMode::Removing || same_workspace {
        let removing = mode == SyncMode::Removing;
        LibrarySyncSnapshot {
            workspace,
            revision,
            available,
            active: true,
            state: overall_state,
            files: if removing { Vec::new() } else { files },
            remote_files: if removing { Vec::new() } else { remote_files },
        }
    } else {
        LibrarySyncSnapshot {
            workspace,
            revision,
            available: true,
            active: true,
            state: LibrarySyncState::OtherFolder,
            files: Vec::new(),
            remote_files: Vec::new(),
        }
    }
}

fn project_off_snapshot(
    workspace: FileWorkspaceHandle,
    revision: u32,
    available: bool,
    state: LibrarySyncState,
    files: Vec<LibrarySyncFile>,
) -> LibrarySyncSnapshot {
    LibrarySyncSnapshot {
        workspace,
        revision,
        available,
        active: false,
        state,
        files,
        remote_files: Vec::new(),
    }
}

/// The turn-on list. An item sync knew when it was turned off with "keep" has the tick it had then.
fn off_files_from_scan(
    scan: &ScanResult,
    workspace: &FileWorkspaceHandle,
    kept: Option<&KeptSync>,
) -> Vec<LibrarySyncFile> {
    let kept_ticks: HashMap<(SyncSource, &[OsString]), bool> = kept
        .into_iter()
        .flat_map(|kept| {
            kept.entries.values().filter(|entry| {
                kept.same_folder(
                    entry.source,
                    Some(workspace),
                    scan.databases.root.as_deref(),
                )
            })
        })
        .map(|entry| ((entry.source, entry.locator.as_slice()), entry.selected))
        .collect();
    scan.candidates
        .iter()
        .map(|c| {
            let selected = kept_ticks
                .get(&(c.source, c.locator.as_slice()))
                .copied()
                .unwrap_or_else(|| c.default_selected());
            LibrarySyncFile {
                handle: c.handle.clone(),
                name: c.name.clone(),
                folder_label: c.folder_label.clone(),
                selected,
                status: candidate_file_status(
                    c,
                    selected,
                    None,
                    None,
                    LibrarySyncFileStatus::Pending,
                ),
            }
        })
        .collect()
}

/// Shared gated workspace+database scan used by both off-mode `snapshot` and `SyncActor`.
/// Awaits the Database folder-switch migration gate before entering the blocking scan; a wait
/// error isolates to the database side (`db_migration_ready = false`) rather than failing PGN.
#[allow(clippy::too_many_arguments)]
async fn scan_workspace_with_gate(
    folder_switch: &FolderSwitchCoordinator,
    migration_wait_timeout: Option<Duration>,
    authority: SharedPathAuthority,
    workspace_mutation: Arc<Mutex<()>>,
    workspace: FileWorkspaceHandle,
    db_repo: Arc<DatabaseRepository>,
    entries: Option<std::collections::BTreeMap<String, SyncEntry>>,
    pending_deselected_handles: HashSet<LibrarySyncHandle>,
    pending_deselected_locators: HashSet<Vec<OsString>>,
    hash_cache: ScanHashCache,
    cancel: CancellationToken,
) -> Result<ScanResult, crate::error::Error> {
    let wait_result = match migration_wait_timeout {
        Some(timeout) => {
            folder_switch
                .wait_for_migration_with_timeout(FolderSwitchKind::Database, Some(&cancel), timeout)
                .await
        }
        None => {
            folder_switch
                .wait_for_migration(FolderSwitchKind::Database, Some(&cancel))
                .await
        }
    };
    let db_migration_ready = match wait_result {
        Ok(()) => true,
        Err(_) if cancel.is_cancelled() => return Err(crate::error::Error::Cancellation),
        Err(error) => {
            log::warn!("library sync database migration gate failed: {error}");
            false
        }
    };

    BLOCKING_GATEWAY
        .spawn_cancellable(cancel, move |token| {
            let policy = match entries.as_ref() {
                Some(entries) => ScanReadPolicy::SelectedOrDefault {
                    entries,
                    pending_deselected_handles: &pending_deselected_handles,
                    pending_deselected_locators: &pending_deselected_locators,
                },
                None => ScanReadPolicy::CheapInfoOnly,
            };
            scan_workspace_blocking(
                &authority,
                &workspace_mutation,
                &workspace,
                &db_repo,
                db_migration_ready,
                policy,
                &hash_cache,
                token,
            )
        })
        .await
}

enum WorkerMessage {
    TurnOn {
        workspace: FileWorkspaceHandle,
        deselected: Vec<LibrarySyncHandle>,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    TurnOff {
        workspace: FileWorkspaceHandle,
        mode: LibrarySyncTurnOffMode,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    SetFileSelected {
        workspace: FileWorkspaceHandle,
        file: LibrarySyncHandle,
        selected: bool,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    SyncNow {
        workspace: FileWorkspaceHandle,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    GetRemote {
        workspace: FileWorkspaceHandle,
        ids: Vec<String>,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    ResolveConflict {
        workspace: FileWorkspaceHandle,
        file: LibrarySyncHandle,
        request: ResolutionRequest,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    AnswerDatabaseFolder {
        workspace: FileWorkspaceHandle,
        answer: LibrarySyncDatabaseFolderAnswer,
        reply: oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
    },
    AccountConnected,
    AccountDisconnected,
}

/// Logs why a workspace scan failed. A cancelled scan is the worker shutting down and stays silent.
fn log_scan_failure(operation: &str, error: &crate::error::Error) {
    if !matches!(error, crate::error::Error::Cancellation) {
        log::warn!("library sync {operation} failed: {error}");
    }
}

/// How many website copies "Turn off, remove" may have to delete.
fn removal_total(state: &SyncState) -> u32 {
    (state.entries.len() + state.pending_removals.len()).min(u32::MAX as usize) as u32
}

fn initial_overall_state(state: &SyncState) -> LibrarySyncState {
    match state.mode {
        SyncMode::Off => LibrarySyncState::Off,
        SyncMode::On => LibrarySyncState::Synced,
        SyncMode::Removing => LibrarySyncState::Removing {
            done: 0,
            total: removal_total(state),
        },
    }
}

/// The Library whose files a folder move must leave in place while sync is on.
fn synced_library(state: &SyncState) -> Option<FileWorkspaceHandle> {
    state
        .workspace
        .clone()
        .filter(|_| state.mode == SyncMode::On)
}

#[derive(Clone)]
struct PublishedView {
    revision: u32,
    account_connected: bool,
    account_matches: bool,
    mode: SyncMode,
    synced_workspace: Option<FileWorkspaceHandle>,
    overall_state: LibrarySyncState,
    files: Vec<LibrarySyncFile>,
    remote_files: Vec<LibrarySyncRemoteFile>,
    kept: Option<Arc<KeptSync>>,
}

impl PublishedView {
    fn from_state(state: &SyncState, account_connected: bool) -> Self {
        Self {
            revision: 1,
            account_connected,
            account_matches: true,
            mode: state.mode,
            synced_workspace: state.workspace.clone(),
            overall_state: initial_overall_state(state),
            files: Vec::new(),
            remote_files: Vec::new(),
            kept: state.kept.clone().map(Arc::new),
        }
    }

    fn effective_active(&self) -> bool {
        self.mode != SyncMode::Off && self.account_matches
    }

    fn available(&self) -> bool {
        self.account_connected || self.effective_active()
    }
}

/// Finds the database root a database from the website is created in, creating the default one
/// on a fresh installation.
type DatabaseRootProvider = Arc<
    dyn Fn(&SharedPathAuthority) -> Result<DatabaseRootHandle, crate::error::Error> + Send + Sync,
>;

struct ActorDeps {
    transfer: TransferContext,
    database_root: DatabaseRootProvider,
    state_dir: Arc<AuthorizedDir>,
    authority: SharedPathAuthority,
    workspace_mutation: Arc<Mutex<()>>,
    database_repository: Arc<DatabaseRepository>,
    folder_switch: FolderSwitchCoordinator,
    account: Arc<std::sync::OnceLock<AccountOwner>>,
    published: Arc<Mutex<PublishedView>>,
    emit: EventEmitter,
    config: WorkerConfig,
    cancel: CancellationToken,
}

pub(crate) struct LibrarySyncOwner {
    sender: mpsc::Sender<WorkerMessage>,
    cancel: CancellationToken,
    join: tokio::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
    published: Arc<Mutex<PublishedView>>,
    authority: SharedPathAuthority,
    workspace_mutation: Arc<Mutex<()>>,
    database_repository: Arc<DatabaseRepository>,
    folder_switch: FolderSwitchCoordinator,
    migration_wait_timeout: Option<Duration>,
    account: Arc<std::sync::OnceLock<AccountOwner>>,
}

impl LibrarySyncOwner {
    #[allow(clippy::too_many_arguments)]
    fn start(
        state_dir: Arc<AuthorizedDir>,
        initial_state: SyncState,
        authority: SharedPathAuthority,
        workspace_mutation: Arc<Mutex<()>>,
        database_repository: Arc<DatabaseRepository>,
        pgn_repository: crate::pgn::PgnRepository,
        search_cache: Arc<crate::SearchCache>,
        database_root: DatabaseRootProvider,
        folder_switch: FolderSwitchCoordinator,
        account: Arc<std::sync::OnceLock<AccountOwner>>,
        emit: EventEmitter,
        config: WorkerConfig,
    ) -> Self {
        let cancel = CancellationToken::new();
        let (sender, receiver) = mpsc::channel(WORKER_QUEUE_CAPACITY);
        folder_switch.set_synced_library(synced_library(&initial_state));
        let published = Arc::new(Mutex::new(PublishedView::from_state(&initial_state, false)));
        let migration_wait_timeout = config.migration_wait_timeout;
        let deps = ActorDeps {
            transfer: TransferContext {
                authority: authority.clone(),
                workspace_mutation: Arc::clone(&workspace_mutation),
                pgn_repository,
                database_repository: Arc::clone(&database_repository),
                search_cache,
                state_dir: Arc::clone(&state_dir),
            },
            database_root,
            state_dir,
            authority: authority.clone(),
            workspace_mutation: Arc::clone(&workspace_mutation),
            database_repository: Arc::clone(&database_repository),
            folder_switch: folder_switch.clone(),
            account: Arc::clone(&account),
            published: Arc::clone(&published),
            emit,
            config,
            cancel: cancel.clone(),
        };
        if let Some(account) = account.get() {
            // Weak: the account must not keep this worker running.
            let worker = sender.downgrade();
            account.on_sign_in_stored(move || {
                let Some(worker) = worker.upgrade() else {
                    return;
                };
                if let Err(error) = worker.try_send(WorkerMessage::AccountConnected) {
                    log::warn!(
                        "library sync worker could not accept connect notification: {error}"
                    );
                }
            });
        }
        let join = tauri::async_runtime::spawn(async move {
            let mut actor = SyncActor::new(deps, initial_state);
            actor.run_loop(receiver).await;
        });
        Self {
            sender,
            cancel,
            join: tokio::sync::Mutex::new(Some(join)),
            published,
            authority,
            workspace_mutation,
            database_repository,
            folder_switch,
            migration_wait_timeout,
            account,
        }
    }

    pub(crate) fn notify_account_disconnected(&self) {
        if let Err(error) = self.sender.try_send(WorkerMessage::AccountDisconnected) {
            log::warn!("library sync worker could not accept disconnect notification: {error}");
        }
    }

    pub(crate) async fn shutdown(&self) {
        self.cancel.cancel();
        let handle = self.join.lock().await.take();
        if let Some(handle) = handle {
            let _ = handle.await;
        }
    }

    pub(crate) async fn snapshot(
        &self,
        workspace: FileWorkspaceHandle,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        let view = self
            .published
            .lock()
            .map_err(|_| LibrarySyncError::Unavailable)?
            .clone();

        if view.effective_active() {
            return Ok(project_active_snapshot(
                view.mode,
                view.synced_workspace.as_ref(),
                workspace,
                view.revision,
                view.available(),
                view.overall_state,
                view.files,
                view.remote_files,
            ));
        }

        // Sync is off (or bound to a different account): check account availability without
        // collapsing transient Busy/Storage errors into "not connected", and scan the shown
        // folder reporting FolderUnavailable if the scan fails.
        let account_connected = match self.account.get() {
            Some(owner) if owner.is_available() => {
                resolve_account_connected(owner.is_connected().await, view.account_connected)
            }
            _ => false,
        };
        let scan = scan_workspace_with_gate(
            &self.folder_switch,
            self.migration_wait_timeout,
            self.authority.clone(),
            Arc::clone(&self.workspace_mutation),
            workspace.clone(),
            Arc::clone(&self.database_repository),
            None,
            HashSet::new(),
            HashSet::new(),
            HashMap::new(),
            self.cancel.clone(),
        )
        .await;

        let (state, files) = match scan {
            Ok(result) => (
                LibrarySyncState::Off,
                off_files_from_scan(&result, &workspace, view.kept.as_deref()),
            ),
            Err(error) => {
                log_scan_failure("snapshot workspace scan", &error);
                (LibrarySyncState::FolderUnavailable, Vec::new())
            }
        };

        Ok(project_off_snapshot(
            workspace,
            view.revision,
            account_connected,
            state,
            files,
        ))
    }

    async fn send_command(
        &self,
        build: impl FnOnce(
            oneshot::Sender<Result<LibrarySyncSnapshot, LibrarySyncError>>,
        ) -> WorkerMessage,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        let (reply, rx) = oneshot::channel();
        self.sender
            .try_send(build(reply))
            .map_err(|_| LibrarySyncError::Busy)?;
        rx.await.map_err(|_| LibrarySyncError::Unavailable)?
    }

    pub(crate) async fn turn_on(
        &self,
        workspace: FileWorkspaceHandle,
        deselected: Vec<LibrarySyncHandle>,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::TurnOn {
            workspace,
            deselected,
            reply,
        })
        .await
    }

    pub(crate) async fn turn_off(
        &self,
        workspace: FileWorkspaceHandle,
        mode: LibrarySyncTurnOffMode,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::TurnOff {
            workspace,
            mode,
            reply,
        })
        .await
    }

    pub(crate) async fn set_file_selected(
        &self,
        workspace: FileWorkspaceHandle,
        file: LibrarySyncHandle,
        selected: bool,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::SetFileSelected {
            workspace,
            file,
            selected,
            reply,
        })
        .await
    }

    pub(crate) async fn sync_now(
        &self,
        workspace: FileWorkspaceHandle,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::SyncNow { workspace, reply })
            .await
    }

    pub(crate) async fn get_remote(
        &self,
        workspace: FileWorkspaceHandle,
        ids: Vec<String>,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::GetRemote {
            workspace,
            ids,
            reply,
        })
        .await
    }

    pub(crate) async fn answer_database_folder(
        &self,
        workspace: FileWorkspaceHandle,
        answer: LibrarySyncDatabaseFolderAnswer,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::AnswerDatabaseFolder {
            workspace,
            answer,
            reply,
        })
        .await
    }

    pub(crate) async fn resolve_conflict(
        &self,
        workspace: FileWorkspaceHandle,
        file: LibrarySyncHandle,
        request: ResolutionRequest,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.send_command(|reply| WorkerMessage::ResolveConflict {
            workspace,
            file,
            request,
            reply,
        })
        .await
    }
}

pub(crate) fn initialize(
    app: &tauri::AppHandle,
    state: &crate::StudioState,
) -> Result<LibrarySyncOwner, crate::error::Error> {
    let app_handle = app.clone();
    let (state_dir, initial_state) = tauri::async_runtime::block_on(
        BLOCKING_GATEWAY.spawn_cancellable(CancellationToken::new(), move |_| {
            let app_data = AppDataDir::for_app(&app_handle)?;
            let dir = ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::LibrarySync)?;
            let loaded = SyncState::load(&dir);
            Ok((Arc::new(dir), loaded))
        }),
    )?;

    let emit_app = app.clone();
    let emit: EventEmitter = Arc::new(move |event| {
        if let Err(error) = event.emit(&emit_app) {
            log::warn!("could not emit library sync change event: {error}");
        }
    });

    let lookup_app = app.clone();
    let database_root: DatabaseRootProvider = Arc::new(move |authority| {
        crate::infra::path_authority::with_app_default_lookups(&lookup_app, |lookups| {
            crate::workspace_commands::ensure_database_root_blocking(authority, lookups)
        })
    });
    Ok(LibrarySyncOwner::start(
        state_dir,
        initial_state,
        state.pgn_path_authority.clone(),
        Arc::clone(&state.workspace_mutation),
        Arc::clone(&state.database_repository),
        state.pgn_repository.clone(),
        Arc::clone(&state.search_cache),
        database_root,
        state.folder_switch.clone(),
        Arc::clone(&state.chessriddle),
        emit,
        WorkerConfig::default(),
    ))
}

pub(crate) async fn shutdown(state: &crate::StudioState) {
    if let Some(owner) = state.library_sync.get() {
        owner.shutdown().await;
    }
}

/// The user's choice for one conflict, kept until the next run checks it is still current.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ResolutionRequest {
    pub choice: LibrarySyncResolution,
    pub server_version: u32,
    pub local_sha: String,
}

#[derive(Clone, Debug)]
struct ConflictInfo {
    server_version: u32,
    local_sha: String,
    last_attempt: Option<LibrarySyncAttemptFailure>,
}

/// Another Databases folder is active and synced databases are not in it: database sync waits for
/// the user's answer.
#[derive(Clone, Debug, PartialEq, Eq)]
struct DatabasePause {
    /// Registry id of the active folder.
    root: String,
    /// Website ids of the databases that did not come along.
    missing: Vec<String>,
}

/// Local writes since the last emitted change event. Apart from [`RemoteState`]: turning sync off
/// or changing the folder or account does not undo them, so open views must still hear of them.
#[derive(Default)]
struct PendingWrites {
    databases: Vec<DatabaseHandle>,
    workspace: Option<FileWorkspaceHandle>,
    files: Vec<FileWorkspaceHandle>,
}

/// Multi-device sync state that lives only in memory: losing it on a restart only shows a choice
/// or a file to get again.
#[derive(Default)]
struct RemoteState {
    /// The website serves file content (from the last list).
    content_download: bool,
    /// The last list's files, for the Get list and command checks.
    last_list: Vec<StudioLibraryFile>,
    /// Website files the user asked to get onto this device.
    get_requests: BTreeSet<String>,
    /// Get progress or failure per website file, with the listed version it applies to.
    remote_status: HashMap<String, (u32, LibrarySyncRemoteStatus)>,
    resolutions: HashMap<String, ResolutionRequest>,
    conflicts: HashMap<String, ConflictInfo>,
    /// A pull that failed for (id → server version): not retried automatically for that version.
    failed_pulls: HashMap<String, (u32, LibrarySyncFileStatus)>,
    database_pause: Option<DatabasePause>,
    /// "Keep both" copies made in this session, by (id, server version).
    copies_made: HashSet<(String, u32)>,
    next_remote_check_at: Option<Instant>,
    /// This run may not ask for an immediate follow-up run: it already did, or it is one.
    follow_up_used: bool,
    /// The next run is the one immediate follow-up run a previous run asked for.
    follow_up_queued: bool,
}

enum RunOutcome {
    Done,
    Interrupted,
    ScheduleBackoff,
    ImmediateRerun,
    StopUntilTrigger,
}

struct PutTarget {
    studio_file_id: String,
    handle: LibrarySyncHandle,
    /// Name and kind sent to the website (the website's own unless they changed here).
    name: String,
    kind: LibraryFileKind,
    precondition: LibraryPrecondition,
    /// The local item's own name and kind, recorded in the base after the upload.
    local_name: String,
    local_kind: LibraryFileKind,
}

struct SyncActor {
    transfer: TransferContext,
    database_root: DatabaseRootProvider,
    /// In-memory multi-device state (cleared when sync stops, the folder or the account changes).
    remote: RemoteState,
    pending_writes: PendingWrites,
    state_dir: Arc<AuthorizedDir>,
    state: SyncState,
    authority: SharedPathAuthority,
    workspace_mutation: Arc<Mutex<()>>,
    database_repository: Arc<DatabaseRepository>,
    folder_switch: FolderSwitchCoordinator,
    account: Arc<std::sync::OnceLock<AccountOwner>>,
    published: Arc<Mutex<PublishedView>>,
    emit: EventEmitter,
    config: WorkerConfig,
    cancel: CancellationToken,

    account_connected: bool,
    account_matches: bool,
    overall_state: LibrarySyncState,
    last_candidates: Vec<ScannedCandidate>,
    last_matched_ids: Vec<Option<String>>,
    last_fingerprints: Option<Vec<CandidateFingerprint>>,
    hash_cache: ScanHashCache,
    file_statuses: HashMap<String, LibrarySyncFileStatus>,
    pending_deselected_handles: HashSet<LibrarySyncHandle>,
    pending_selected_handles: HashSet<LibrarySyncHandle>,
    last_complete_file_scan_at: Option<Instant>,
    last_complete_db_scan_at: Option<Instant>,
    /// The Databases folder problem logged last: scans repeat it, the log names it once.
    logged_database_failure: Option<String>,
    backoff_step: u32,
    /// Runs that failed on the keyring since the account last answered or a pause was lifted.
    keyring_failures: u32,
    next_backoff_at: Option<Instant>,
    next_scan_at: Option<Instant>,
    run_requested: bool,
    /// Set by "Sync now" and taken by the next plan: retry files the website rejected before.
    retry_rejected_uploads: bool,
    /// Files a retrying run plans to upload while they carry a remembered rejection (bytes
    /// changed since or not) and the run has not reached a final answer for them yet. Any left when the run ends
    /// re-arm `retry_rejected_uploads` for the next run.
    unanswered_retried_uploads: HashSet<String>,
    paused_until_trigger: bool,
    unsupported_server: bool,
    /// A command handled during the current run changed what the run was planned on. The run still
    /// records the answer to the request it had sent, then ends without writing any status.
    run_superseded: bool,
    /// A request to the website runs. A list or a removal runs inside the account's queue, which
    /// answers nothing else before it ended.
    request_running: bool,

    revision: u32,
    last_emit_at: Option<Instant>,
    pending_emit_revision: Option<u32>,
}

impl SyncActor {
    fn new(deps: ActorDeps, initial_state: SyncState) -> Self {
        let initial_mode = initial_state.mode;
        let overall_state = initial_overall_state(&initial_state);
        Self {
            transfer: deps.transfer,
            database_root: deps.database_root,
            remote: RemoteState::default(),
            pending_writes: PendingWrites::default(),
            state_dir: deps.state_dir,
            state: initial_state,
            authority: deps.authority,
            workspace_mutation: deps.workspace_mutation,
            database_repository: deps.database_repository,
            folder_switch: deps.folder_switch,
            account: deps.account,
            published: deps.published,
            emit: deps.emit,
            config: deps.config,
            cancel: deps.cancel,
            account_connected: false,
            account_matches: true,
            overall_state,
            last_candidates: Vec::new(),
            last_matched_ids: Vec::new(),
            last_fingerprints: None,
            hash_cache: HashMap::new(),
            file_statuses: HashMap::new(),
            pending_deselected_handles: HashSet::new(),
            pending_selected_handles: HashSet::new(),
            last_complete_file_scan_at: None,
            last_complete_db_scan_at: None,
            logged_database_failure: None,
            backoff_step: 0,
            keyring_failures: 0,
            next_backoff_at: None,
            next_scan_at: None,
            run_requested: initial_mode != SyncMode::Off,
            retry_rejected_uploads: false,
            unanswered_retried_uploads: HashSet::new(),
            paused_until_trigger: false,
            unsupported_server: false,
            run_superseded: false,
            request_running: false,
            revision: 1,
            last_emit_at: None,
            pending_emit_revision: None,
        }
    }

    async fn run_loop(&mut self, mut receiver: mpsc::Receiver<WorkerMessage>) {
        self.refresh_account_connected().await;
        self.publish(false);

        loop {
            if self.cancel.is_cancelled() {
                break;
            }

            while let Ok(msg) = receiver.try_recv() {
                self.handle_message(msg).await;
                if self.cancel.is_cancelled() {
                    return;
                }
            }

            self.flush_pending_emit_if_due();

            if self.run_requested && self.state.mode != SyncMode::Off {
                self.run_requested = false;
                self.run_superseded = false;
                self.next_backoff_at = None;
                let outcome = match self.state.mode {
                    SyncMode::On => self.execute_sync_run(&mut receiver).await,
                    SyncMode::Removing => self.execute_removing_run(&mut receiver).await,
                    SyncMode::Off => RunOutcome::Done,
                };
                // A "Sync now" retry survives a run that stops before the website answered a
                // retried file (offline, busy, local error), so the next run uploads it once.
                if !std::mem::take(&mut self.unanswered_retried_uploads).is_empty() {
                    self.retry_rejected_uploads = true;
                }
                if self.cancel.is_cancelled() {
                    break;
                }
                match outcome {
                    RunOutcome::Done => {
                        self.lift_pause();
                        self.remote.next_remote_check_at =
                            Some(Instant::now() + self.config.remote_check_interval);
                        if self.state.mode == SyncMode::On {
                            self.next_scan_at = Some(Instant::now() + self.config.scan_interval);
                        } else {
                            self.next_scan_at = None;
                        }
                    }
                    // A control message (such as AccountDisconnected) interrupted the run; preserve
                    // whatever pause/run/timer flags that handler set.
                    RunOutcome::Interrupted => {}
                    RunOutcome::ImmediateRerun => {
                        self.run_requested = true;
                    }
                    RunOutcome::ScheduleBackoff => {
                        let delay = self.next_backoff_delay();
                        self.next_backoff_at = Some(Instant::now() + delay);
                        if self.state.mode == SyncMode::On {
                            self.next_scan_at = Some(Instant::now() + self.config.scan_interval);
                        }
                    }
                    RunOutcome::StopUntilTrigger => {
                        self.paused_until_trigger = true;
                        self.next_backoff_at = None;
                        self.next_scan_at = None;
                    }
                }
                continue;
            }

            let now = Instant::now();
            let emit_due = self
                .pending_emit_revision
                .and(self.last_emit_at)
                .map(|last| last + self.config.event_min_interval);
            let backoff_due = if self.state.mode != SyncMode::Off && !self.paused_until_trigger {
                self.next_backoff_at
            } else {
                None
            };
            let scan_due = if self.state.mode == SyncMode::On
                && !self.paused_until_trigger
                && !self.unsupported_server
                && self.account_matches
            {
                self.next_scan_at
            } else {
                None
            };

            let next_deadline = [emit_due, backoff_due, scan_due]
                .into_iter()
                .flatten()
                .min();

            match next_deadline {
                Some(deadline) => {
                    let wait = deadline.saturating_duration_since(now);
                    tokio::select! {
                        biased;
                        _ = self.cancel.cancelled() => break,
                        msg = receiver.recv() => {
                            match msg {
                                Some(msg) => self.handle_message(msg).await,
                                None => break,
                            }
                        }
                        _ = tokio::time::sleep(wait) => {
                            self.flush_pending_emit_if_due();
                            let now = Instant::now();
                            if self.next_backoff_at.is_some_and(|t| now >= t) {
                                self.next_backoff_at = None;
                                self.run_requested = true;
                            } else if self.next_scan_at.is_some_and(|t| now >= t) {
                                self.next_scan_at = None;
                                self.periodic_scan_check().await;
                            }
                        }
                    }
                }
                None => {
                    tokio::select! {
                        biased;
                        _ = self.cancel.cancelled() => break,
                        msg = receiver.recv() => {
                            match msg {
                                Some(msg) => self.handle_message(msg).await,
                                None => break,
                            }
                        }
                    }
                }
            }
        }
    }

    fn next_backoff_delay(&mut self) -> Duration {
        let shift = self.backoff_step.min(10);
        let factor = 1u32.checked_shl(shift).unwrap_or(u32::MAX);
        let delay = self
            .config
            .backoff_base
            .saturating_mul(factor)
            .min(self.config.backoff_max);
        self.backoff_step = self.backoff_step.saturating_add(1);
        delay
    }

    /// Ends a stop or a backoff and forgets the failures that led to it.
    fn lift_pause(&mut self) {
        self.paused_until_trigger = false;
        self.backoff_step = 0;
        self.keyring_failures = 0;
        self.next_backoff_at = None;
    }

    async fn refresh_account_connected(&mut self) {
        if self.request_running {
            // The question would wait for the request. The last answer holds: a sign-in or
            // sign-out reports itself.
            return;
        }
        self.account_connected = match self.account.get() {
            Some(owner) if owner.is_available() => {
                tokio::select! {
                    biased;
                    _ = self.cancel.cancelled() => self.account_connected,
                    res = owner.is_connected() => {
                        resolve_account_connected(res, self.account_connected)
                    }
                }
            }
            _ => false,
        };
    }

    fn is_pending_deselected(&self, candidate: &ScannedCandidate) -> bool {
        self.pending_deselected_handles.contains(&candidate.handle)
            || self
                .state
                .pending_deselected_locators
                .iter()
                .any(|stored| stored.0 == candidate.locator)
    }

    fn is_pending_selected(&self, candidate: &ScannedCandidate) -> bool {
        self.pending_selected_handles.contains(&candidate.handle)
            || self
                .state
                .pending_selected_locators
                .iter()
                .any(|stored| stored.0 == candidate.locator)
    }

    fn build_files_view(&self) -> Vec<LibrarySyncFile> {
        let mut out = Vec::with_capacity(self.last_candidates.len());
        for (idx, candidate) in self.last_candidates.iter().enumerate() {
            let entry_id = self.last_matched_ids.get(idx).and_then(|id| id.as_ref());
            let entry = entry_id.and_then(|id| self.state.entries.get(id));
            let selected = match entry {
                Some(entry) => entry.selected,
                None => {
                    if candidate.fails_cheap_gate() {
                        self.is_pending_selected(candidate)
                    } else {
                        !self.is_pending_deselected(candidate)
                    }
                }
            };
            let override_status = entry_id.and_then(|id| self.file_statuses.get(id));
            let status = candidate_file_status(
                candidate,
                selected,
                entry,
                override_status,
                LibrarySyncFileStatus::Pending,
            );
            out.push(LibrarySyncFile {
                handle: candidate.handle.clone(),
                name: candidate.name.clone(),
                folder_label: candidate.folder_label.clone(),
                selected,
                status,
            });
        }
        out
    }

    fn current_snapshot_for(&self, workspace: FileWorkspaceHandle) -> LibrarySyncSnapshot {
        let effective_active = self.state.mode != SyncMode::Off && self.account_matches;
        if effective_active {
            return project_active_snapshot(
                self.state.mode,
                self.state.workspace.as_ref(),
                workspace,
                self.revision,
                true,
                self.overall_state.clone(),
                self.build_files_view(),
                self.remote_files_view(),
            );
        }
        project_off_snapshot(
            workspace,
            self.revision,
            self.account_connected,
            self.overall_state.clone(),
            self.build_files_view(),
        )
    }

    fn publish(&mut self, emit_change: bool) {
        if emit_change {
            self.revision = self.revision.wrapping_add(1).max(1);
        }
        let files = self.build_files_view();
        let remote_files = self.remote_files_view();
        self.folder_switch
            .set_synced_library(synced_library(&self.state));
        if let Ok(mut view) = self.published.lock() {
            view.revision = self.revision;
            view.account_connected = self.account_connected;
            view.account_matches = self.account_matches;
            view.mode = self.state.mode;
            view.synced_workspace = self.state.workspace.clone();
            view.overall_state = self.overall_state.clone();
            view.files = files;
            view.remote_files = remote_files;
            if view.kept.as_deref() != self.state.kept.as_ref() {
                view.kept = self.state.kept.clone().map(Arc::new);
            }
        }
        if emit_change {
            self.schedule_emit(self.revision);
        }
    }

    fn schedule_emit(&mut self, revision: u32) {
        let now = Instant::now();
        let can_emit_now = self
            .last_emit_at
            .is_none_or(|last| now.duration_since(last) >= self.config.event_min_interval);
        if can_emit_now {
            self.last_emit_at = Some(now);
            self.pending_emit_revision = None;
            let event = self.change_event(revision);
            (self.emit)(event);
        } else {
            self.pending_emit_revision = Some(revision);
        }
    }

    fn flush_pending_emit_if_due(&mut self) {
        let Some(rev) = self.pending_emit_revision else {
            return;
        };
        let now = Instant::now();
        let due = self
            .last_emit_at
            .is_none_or(|last| now.duration_since(last) >= self.config.event_min_interval);
        if due {
            self.last_emit_at = Some(now);
            self.pending_emit_revision = None;
            let event = self.change_event(rev);
            (self.emit)(event);
        }
    }

    /// The change event for `revision`, carrying (and clearing) the writes since the last one.
    fn change_event(&mut self, revision: u32) -> LibrarySyncChanged {
        let writes = std::mem::take(&mut self.pending_writes);
        LibrarySyncChanged {
            revision,
            written_databases: writes.databases,
            written_workspace: writes.workspace,
            written_files: writes.files,
        }
    }

    async fn persist_state(&self, candidate: SyncState) -> Result<(), LibrarySyncError> {
        let dir = Arc::clone(&self.state_dir);
        let cancel = self.cancel.clone();
        BLOCKING_GATEWAY
            .spawn_cancellable(cancel, move |_| candidate.save(&dir))
            .await
            .map_err(|error| {
                log::warn!("library sync state write failed: {error}");
                LibrarySyncError::LocalStorage
            })
    }

    /// Records what happened to the entry `id`, see [`Self::record_state`].
    async fn record_entry(
        &mut self,
        id: &str,
        change: impl FnOnce(&mut SyncEntry),
    ) -> Result<(), RunOutcome> {
        let mut next_state = self.state.clone();
        if let Some(entry) = next_state.known_entry_mut(id) {
            change(entry);
        }
        self.record_state(next_state).await
    }

    /// Takes over a state that says what already happened on this device or on the website. It
    /// holds also when it cannot be saved: the next run decides by it and saves it first. By the
    /// older state it would create the same item again, or take its own write for a change.
    async fn record_state(&mut self, next_state: SyncState) -> Result<(), RunOutcome> {
        let saved = self.persist_state(next_state.clone()).await;
        self.state = next_state;
        saved.map_err(|_| self.enter_local_error())
    }

    /// The sync state could not be saved. The next try repeats no upload: every run saves the
    /// state before its first request that changes the website, and an upload is noted before it
    /// is sent.
    fn enter_local_error(&mut self) -> RunOutcome {
        if self.run_superseded {
            // The status belongs to the command now. The next save writes this state too.
            return RunOutcome::Interrupted;
        }
        self.overall_state = LibrarySyncState::LocalError;
        self.publish(true);
        RunOutcome::ScheduleBackoff
    }

    async fn scan_workspace(
        &self,
        workspace: &FileWorkspaceHandle,
        export_selected_databases: bool,
    ) -> Result<ScanResult, crate::error::Error> {
        let (entries, pending_deselected_handles, pending_deselected_locators) =
            if export_selected_databases {
                let locators = self
                    .state
                    .pending_deselected_locators
                    .iter()
                    .map(|stored| stored.0.clone())
                    .collect();
                (
                    Some(self.state.entries.clone()),
                    self.pending_deselected_handles.clone(),
                    locators,
                )
            } else {
                (None, HashSet::new(), HashSet::new())
            };
        scan_workspace_with_gate(
            &self.folder_switch,
            self.config.migration_wait_timeout,
            self.authority.clone(),
            Arc::clone(&self.workspace_mutation),
            workspace.clone(),
            Arc::clone(&self.database_repository),
            entries,
            pending_deselected_handles,
            pending_deselected_locators,
            self.hash_cache.clone(),
            self.cancel.clone(),
        )
        .await
    }

    async fn handle_message(&mut self, msg: WorkerMessage) {
        match msg {
            WorkerMessage::TurnOn {
                workspace,
                deselected,
                reply,
            } => {
                let result = self.handle_turn_on(workspace, deselected).await;
                let _ = reply.send(result);
            }
            WorkerMessage::TurnOff {
                workspace,
                mode,
                reply,
            } => {
                let result = self.handle_turn_off(workspace, mode).await;
                let _ = reply.send(result);
            }
            WorkerMessage::SetFileSelected {
                workspace,
                file,
                selected,
                reply,
            } => {
                let result = self
                    .handle_set_file_selected(workspace, file, selected)
                    .await;
                let _ = reply.send(result);
            }
            WorkerMessage::SyncNow { workspace, reply } => {
                let result = self.handle_sync_now(workspace).await;
                let _ = reply.send(result);
            }
            WorkerMessage::GetRemote {
                workspace,
                ids,
                reply,
            } => {
                let result = self.handle_get_remote(workspace, ids);
                let _ = reply.send(result);
            }
            WorkerMessage::ResolveConflict {
                workspace,
                file,
                request,
                reply,
            } => {
                let result = self.handle_resolve_conflict(workspace, file, request);
                let _ = reply.send(result);
            }
            WorkerMessage::AnswerDatabaseFolder {
                workspace,
                answer,
                reply,
            } => {
                let result = self.handle_answer_database_folder(workspace, answer).await;
                let _ = reply.send(result);
            }
            WorkerMessage::AccountConnected => {
                self.account_connected = true;
                self.lift_pause();
                self.unsupported_server = false;
                if self.state.mode != SyncMode::Off {
                    self.run_requested = true;
                }
                self.publish(true);
            }
            WorkerMessage::AccountDisconnected => {
                self.account_connected = false;
                self.run_requested = false;
                self.next_backoff_at = None;
                self.next_scan_at = None;
                if self.state.mode != SyncMode::Off && self.account_matches {
                    self.overall_state = LibrarySyncState::SignInNeeded;
                    self.paused_until_trigger = true;
                }
                self.publish(true);
            }
        }
    }

    async fn handle_turn_on(
        &mut self,
        workspace: FileWorkspaceHandle,
        deselected: Vec<LibrarySyncHandle>,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.refresh_account_connected().await;
        let scan = self
            .scan_workspace(&workspace, false)
            .await
            .map_err(|error| {
                log_scan_failure("turn-on workspace scan", &error);
                LibrarySyncError::InvalidWorkspace
            })?;

        // Do not mint ids before the first server list, so that matching server files can be
        // adopted. Key initial deselections by both handle and locator, and record any
        // gate-failing databases the user explicitly kept checked as positive pending-selected.
        let deselected_handles: HashSet<LibrarySyncHandle> = deselected.into_iter().collect();
        let pending_deselected_locators: Vec<StoredLocator> = scan
            .candidates
            .iter()
            .filter(|c| deselected_handles.contains(&c.handle))
            .map(|c| StoredLocator(c.locator.clone()))
            .collect();
        let pending_selected_handles: HashSet<LibrarySyncHandle> = scan
            .candidates
            .iter()
            .filter(|c| c.fails_cheap_gate() && !deselected_handles.contains(&c.handle))
            .map(|c| c.handle.clone())
            .collect();
        let pending_selected_locators: Vec<StoredLocator> = scan
            .candidates
            .iter()
            .filter(|c| c.fails_cheap_gate() && !deselected_handles.contains(&c.handle))
            .map(|c| StoredLocator(c.locator.clone()))
            .collect();

        let next_state = SyncState {
            version: crate::library_sync::state::STATE_VERSION,
            account_id: None,
            mode: SyncMode::On,
            workspace: Some(workspace.clone()),
            databases_root: None,
            pending_removals: Default::default(),
            entries: Default::default(),
            pending_deselected_locators,
            pending_selected_locators,
            remembered_deselections: Vec::new(),
            kept: self.state.kept.clone(),
        };
        self.persist_state(next_state.clone()).await?;

        // Requests and notes belong to the folder and account synced so far. Forgotten only now: a
        // command that failed leaves the sync, and an open question, as it was.
        self.clear_remote();
        self.state = next_state;
        self.pending_deselected_handles = deselected_handles;
        self.pending_selected_handles = pending_selected_handles;
        self.account_matches = true;
        self.unsupported_server = false;
        self.lift_pause();
        self.last_fingerprints = Some(scan.fingerprints());
        self.last_complete_file_scan_at = None;
        self.last_complete_db_scan_at = None;
        self.hash_cache = scan.updated_hash_cache;
        self.last_matched_ids = vec![None; scan.candidates.len()];
        self.last_candidates = scan.candidates;
        self.file_statuses.clear();
        self.overall_state = LibrarySyncState::Syncing { done: 0, total: 0 };
        self.run_requested = true;
        self.publish(true);
        Ok(self.current_snapshot_for(workspace))
    }

    async fn handle_turn_off(
        &mut self,
        workspace: FileWorkspaceHandle,
        mode: LibrarySyncTurnOffMode,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        match mode {
            LibrarySyncTurnOffMode::Keep => {
                let next_state = SyncState {
                    kept: self.state.clone().into_kept(),
                    ..SyncState::off()
                };
                self.persist_state(next_state.clone()).await?;
                self.clear_remote();
                self.state = next_state;
                self.pending_deselected_handles.clear();
                self.pending_selected_handles.clear();
                self.account_matches = true;
                self.file_statuses.clear();
                self.last_candidates.clear();
                self.last_matched_ids.clear();
                self.last_fingerprints = None;
                self.last_complete_file_scan_at = None;
                self.last_complete_db_scan_at = None;
                self.run_requested = false;
                self.lift_pause();
                self.next_scan_at = None;
                self.refresh_account_connected().await;

                // Return the same off-state snapshot with candidate files as `snapshot`.
                let mut files = Vec::new();
                match self.scan_workspace(&workspace, false).await {
                    Ok(scan) => {
                        files = off_files_from_scan(&scan, &workspace, self.state.kept.as_ref());
                        self.hash_cache = scan.updated_hash_cache;
                        self.overall_state = LibrarySyncState::Off;
                    }
                    Err(error) => {
                        log_scan_failure("turn-off workspace scan", &error);
                        self.overall_state = LibrarySyncState::FolderUnavailable;
                    }
                }
                self.publish(true);
                Ok(project_off_snapshot(
                    workspace,
                    self.revision,
                    self.account_connected,
                    self.overall_state.clone(),
                    files,
                ))
            }
            LibrarySyncTurnOffMode::Remove => {
                if self.state.mode == SyncMode::Off || !self.account_matches {
                    return Err(LibrarySyncError::NotActive);
                }
                let mut next_state = self.state.clone();
                next_state.mode = SyncMode::Removing;
                self.persist_state(next_state.clone()).await?;
                self.clear_remote();
                self.state = next_state;
                self.lift_pause();
                self.next_scan_at = None;
                let total = removal_total(&self.state);
                self.overall_state = LibrarySyncState::Removing { done: 0, total };
                self.run_requested = true;
                self.publish(true);
                Ok(self.current_snapshot_for(workspace))
            }
        }
    }

    async fn handle_set_file_selected(
        &mut self,
        workspace: FileWorkspaceHandle,
        file: LibrarySyncHandle,
        selected: bool,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        if self.state.mode != SyncMode::On
            || !self.account_matches
            || self.state.workspace.as_ref() != Some(&workspace)
        {
            return Err(LibrarySyncError::NotActive);
        }
        let mut next_state = self.state.clone();
        let mut found_id = next_state
            .entries
            .iter()
            .find(|(_, entry)| entry.handle.as_ref() == Some(&file))
            .map(|(id, _)| id.clone());
        if found_id.is_none() {
            if let Some(idx) = self.last_candidates.iter().position(|c| c.handle == file) {
                found_id = self.last_matched_ids.get(idx).and_then(|id| id.clone());
            }
        }
        if let Some(mut id) = found_id {
            if !selected {
                // Not this device's website file: unticking leaves it alone. Unless "Keep mine" is
                // replacing it right now: once that arrived, the file goes like any other.
                let being_replaced = next_state
                    .entries
                    .get(&id)
                    .is_some_and(|entry| entry.sent.is_some());
                if !being_replaced {
                    if let Some(own_id) = next_state.release_name_link(&id) {
                        id = own_id;
                    }
                }
            }
            if let Some(entry) = next_state.entries.get_mut(&id) {
                entry.select(selected);
            }
            self.persist_state(next_state.clone()).await?;
            self.state = next_state;
            let shown = self.last_candidates.iter().position(|c| c.handle == file);
            if let Some(matched) = shown.and_then(|idx| self.last_matched_ids.get_mut(idx)) {
                *matched = Some(id.clone());
            }
            if selected {
                self.file_statuses
                    .insert(id, LibrarySyncFileStatus::Pending);
            } else {
                self.file_statuses
                    .insert(id, LibrarySyncFileStatus::NotSelected);
            }
        } else if let Some(cand) = self.last_candidates.iter().find(|c| c.handle == file) {
            // Selection toggled before the first list minted/adopted entries. Mutate in-memory
            // state only after `persist_state` succeeds (S-2).
            let mut next_pending_handles = self.pending_deselected_handles.clone();
            let mut next_pending_selected = self.pending_selected_handles.clone();
            if selected {
                next_pending_handles.remove(&file);
                next_state
                    .pending_deselected_locators
                    .retain(|stored| stored.0 != cand.locator);
                if cand.fails_cheap_gate() {
                    next_pending_selected.insert(file);
                    if !next_state
                        .pending_selected_locators
                        .iter()
                        .any(|stored| stored.0 == cand.locator)
                    {
                        next_state
                            .pending_selected_locators
                            .push(StoredLocator(cand.locator.clone()));
                    }
                }
            } else {
                next_pending_handles.insert(file.clone());
                if !next_state
                    .pending_deselected_locators
                    .iter()
                    .any(|stored| stored.0 == cand.locator)
                {
                    next_state
                        .pending_deselected_locators
                        .push(StoredLocator(cand.locator.clone()));
                }
                if cand.fails_cheap_gate() {
                    next_pending_selected.remove(&file);
                    next_state
                        .pending_selected_locators
                        .retain(|stored| stored.0 != cand.locator);
                }
            }
            self.persist_state(next_state.clone()).await?;
            self.state = next_state;
            self.pending_deselected_handles = next_pending_handles;
            self.pending_selected_handles = next_pending_selected;
        } else {
            return Err(LibrarySyncError::InvalidWorkspace);
        }

        self.lift_pause();
        self.run_requested = true;
        self.publish(true);
        Ok(self.current_snapshot_for(workspace))
    }

    /// Multi-device commands act only on the folder and account this device syncs.
    fn require_active_folder(
        &self,
        workspace: &FileWorkspaceHandle,
    ) -> Result<(), LibrarySyncError> {
        if self.state.mode != SyncMode::On
            || !self.account_matches
            || self.state.workspace.as_ref() != Some(workspace)
        {
            return Err(LibrarySyncError::NotActive);
        }
        Ok(())
    }

    fn handle_get_remote(
        &mut self,
        workspace: FileWorkspaceHandle,
        ids: Vec<String>,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.require_active_folder(&workspace)?;
        for id in ids {
            let listed = self.remote.last_list.iter().any(|f| f.studio_file_id == id);
            if listed && self.state.offers_row(&id) {
                self.remote.remote_status.remove(&id);
                self.remote.get_requests.insert(id);
            }
        }
        self.request_user_run();
        self.publish(true);
        Ok(self.current_snapshot_for(workspace))
    }

    fn handle_resolve_conflict(
        &mut self,
        workspace: FileWorkspaceHandle,
        file: LibrarySyncHandle,
        request: ResolutionRequest,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.require_active_folder(&workspace)?;
        let id = self
            .last_candidates
            .iter()
            .position(|c| c.handle == file)
            .and_then(|idx| self.last_matched_ids.get(idx).cloned().flatten());
        // A request for a conflict that is no longer the one shown changes nothing: the snapshot
        // shows the current state.
        if let Some(id) = id {
            let current = self.remote.conflicts.get(&id).is_some_and(|conflict| {
                conflict.server_version == request.server_version
                    && conflict.local_sha == request.local_sha
            });
            if current {
                self.remote.resolutions.insert(id, request);
                self.request_user_run();
                self.publish(true);
            }
        }
        Ok(self.current_snapshot_for(workspace))
    }

    /// Carries out what the user wants for the website copies of the databases that are not in the
    /// new Databases folder. Database sync then goes on there. Without a pending question the
    /// snapshot shows the current state.
    async fn handle_answer_database_folder(
        &mut self,
        workspace: FileWorkspaceHandle,
        answer: LibrarySyncDatabaseFolderAnswer,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        self.require_active_folder(&workspace)?;
        let Some(pause) = self.remote.database_pause.clone() else {
            return Ok(self.current_snapshot_for(workspace));
        };
        let mut next_state = self.state.clone();
        for id in pause.missing {
            next_state.drop_entry(&id);
            if answer == LibrarySyncDatabaseFolderAnswer::Remove {
                next_state.pending_removals.insert(id);
            }
        }
        // The run this starts moves the other databases to the new folder, by the rules for a
        // changed folder: until then the state belongs to the old one.
        self.persist_state(next_state.clone()).await?;
        self.state = next_state;
        self.remote.database_pause = None;
        self.overall_state = LibrarySyncState::Syncing { done: 0, total: 0 };
        self.request_user_run();
        self.publish(true);
        Ok(self.current_snapshot_for(workspace))
    }

    /// A run the user asked for (a Get, a conflict or folder answer) starts now, also after a pause or
    /// during a backoff, as "Sync now" does.
    fn request_user_run(&mut self) {
        self.lift_pause();
        self.run_requested = true;
    }

    async fn handle_sync_now(
        &mut self,
        workspace: FileWorkspaceHandle,
    ) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
        if self.state.mode == SyncMode::Off {
            return Err(LibrarySyncError::NotActive);
        }
        self.refresh_account_connected().await;
        self.lift_pause();
        self.unsupported_server = false;
        self.run_requested = true;
        self.retry_rejected_uploads = true;
        self.publish(true);
        Ok(self.current_snapshot_for(workspace))
    }

    fn log_database_failure(&mut self, failure: Option<&str>) {
        if self.logged_database_failure.as_deref() != failure {
            if let Some(failure) = failure {
                log::warn!("library sync cannot read the Databases folder: {failure}");
            }
            self.logged_database_failure = failure.map(str::to_owned);
        }
    }

    async fn periodic_scan_check(&mut self) {
        let Some(workspace) = self.state.workspace.clone() else {
            return;
        };
        match self.scan_workspace(&workspace, true).await {
            Ok(scan) => {
                self.log_database_failure(scan.databases.failure.as_deref());
                let new_fp = scan.fingerprints();
                let changed = self.last_fingerprints.as_ref() != Some(&new_fp);
                // Re-run on an unchanged fingerprint when a complete scan sees an unmatched state
                // entry and no backoff is pending (so absence counting and deletion advance without
                // overriding exponential backoff, S-4/S-5/D5).
                let needs_absence_run = (scan.files_complete || scan.databases.complete())
                    && self.next_backoff_at.is_none()
                    && has_unmatched_entries(
                        &scan.candidates,
                        &self.state,
                        scan.files_complete,
                        &scan.databases,
                    );
                // Another folder is looked at once, also when the same databases are in it.
                let paused_root = self
                    .remote
                    .database_pause
                    .as_ref()
                    .map(|pause| pause.root.as_str());
                let databases_folder_changed = self.next_backoff_at.is_none()
                    && scan.databases.complete()
                    && self
                        .state
                        .is_other_databases_root(scan.databases.root.as_deref())
                    && scan.databases.root.as_deref() != paused_root;
                // The shown folder note no longer holds.
                let folder_note_outdated = match self.overall_state {
                    LibrarySyncState::FolderUnavailable => true,
                    LibrarySyncState::DatabaseFolderUnavailable => scan.databases.complete(),
                    LibrarySyncState::DatabaseFolderChanged { .. } => {
                        scan.databases.reach == DatabaseReach::Unavailable
                    }
                    _ => false,
                };
                self.hash_cache = scan.updated_hash_cache;
                // Another device may have changed a file while this folder stayed the same.
                let remote_check_due = self.next_backoff_at.is_none()
                    && self.account_matches
                    && self
                        .remote
                        .next_remote_check_at
                        .is_none_or(|at| Instant::now() >= at);
                if changed
                    || needs_absence_run
                    || databases_folder_changed
                    || folder_note_outdated
                    || remote_check_due
                {
                    self.run_requested = true;
                } else {
                    self.next_scan_at = Some(Instant::now() + self.config.scan_interval);
                }
            }
            Err(crate::error::Error::Cancellation) => {}
            Err(error) => {
                // The check repeats every scan interval: log the failure when the folder becomes
                // unavailable, not on every repeat while it stays so.
                if self.overall_state != LibrarySyncState::FolderUnavailable {
                    log_scan_failure("periodic workspace scan", &error);
                }
                self.overall_state = LibrarySyncState::FolderUnavailable;
                self.publish(true);
                self.next_scan_at = Some(Instant::now() + self.config.scan_interval);
            }
        }
    }

    /// Carries out a command that arrives during a run, and notes when it changes what the run was
    /// planned on (deselection, turn off, another folder, a new request).
    async fn handle_message_during_run(&mut self, msg: WorkerMessage) {
        let mode = self.state.mode;
        self.handle_message(msg).await;
        if self.state.mode != mode || self.paused_until_trigger || self.run_requested {
            self.run_superseded = true;
        }
    }

    /// Waits for `work` while carrying out commands at once, so that none waits for a slow
    /// request. `Err` when the worker ends, and with `stop_when_superseded` also when a command
    /// changed what the run was planned on.
    async fn answer_commands_during<T>(
        &mut self,
        work: impl Future<Output = T>,
        stop_when_superseded: bool,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<T, RunOutcome> {
        tokio::pin!(work);
        let cancel = self.cancel.clone();
        loop {
            tokio::select! {
                biased;
                _ = cancel.cancelled() => return Err(RunOutcome::Interrupted),
                output = &mut work => return Ok(output),
                msg = receiver.recv() => match msg {
                    Some(msg) => {
                        self.handle_message_during_run(msg).await;
                        if stop_when_superseded && self.run_superseded {
                            return Err(RunOutcome::Interrupted);
                        }
                    }
                    None => return Err(RunOutcome::Interrupted),
                },
            }
        }
    }

    fn effective_retry_after(&self, server_duration: Duration) -> Duration {
        self.config
            .retry_after_cap
            .map_or(server_duration, |cap| server_duration.min(cap))
    }

    /// Shared retry loop for every call against the account worker. Commands are carried out while
    /// a request runs. An answer still comes back then, for the caller to record before it checks
    /// `run_superseded`; a request that failed is not repeated.
    async fn run_with_retries<T, F, Fut>(
        &mut self,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
        mut op: F,
    ) -> Result<T, RunOutcome>
    where
        F: FnMut(AccountOwner) -> Fut,
        Fut: Future<Output = Result<T, LibraryRequestError>>,
    {
        let Some(account) = self.account.get().cloned() else {
            self.overall_state = LibrarySyncState::Unavailable;
            self.publish(true);
            return Err(RunOutcome::StopUntilTrigger);
        };
        if !account.is_available() {
            self.overall_state = LibrarySyncState::Unavailable;
            self.publish(true);
            return Err(RunOutcome::StopUntilTrigger);
        }

        for attempt in 0..=MAX_TRANSIENT_RETRIES {
            self.request_running = true;
            let answered = self
                .answer_commands_during(op(account.clone()), false, receiver)
                .await;
            self.request_running = false;
            let outcome = answered?;
            if self.run_superseded && outcome.is_err() {
                return Err(RunOutcome::Interrupted);
            }
            match outcome {
                Ok(value) => {
                    // No token is handed out while its keyring write is still owed.
                    self.keyring_failures = 0;
                    return Ok(value);
                }
                Err(LibraryRequestError::Busy { retry_after })
                | Err(LibraryRequestError::RateLimited { retry_after }) => {
                    if attempt == MAX_TRANSIENT_RETRIES {
                        self.overall_state = LibrarySyncState::ServerBusy;
                        self.publish(true);
                        return Err(RunOutcome::ScheduleBackoff);
                    }
                    let wait = self.effective_retry_after(retry_after);
                    self.answer_commands_during(tokio::time::sleep(wait), true, receiver)
                        .await?;
                }
                Err(LibraryRequestError::Unsupported) => {
                    self.unsupported_server = true;
                    self.overall_state = LibrarySyncState::Unavailable;
                    self.publish(true);
                    return Err(RunOutcome::StopUntilTrigger);
                }
                Err(LibraryRequestError::AccountChanged) => {
                    return Err(RunOutcome::ImmediateRerun);
                }
                Err(LibraryRequestError::Account(AccountError::Busy)) => {
                    if attempt == MAX_TRANSIENT_RETRIES {
                        self.overall_state = LibrarySyncState::ServerBusy;
                        self.publish(true);
                        return Err(RunOutcome::ScheduleBackoff);
                    }
                    let wait = self.config.busy_retry_wait;
                    self.answer_commands_during(tokio::time::sleep(wait), true, receiver)
                        .await?;
                }
                Err(LibraryRequestError::Account(error)) => {
                    return Err(self.handle_account_error(error));
                }
            }
        }
        Err(RunOutcome::ScheduleBackoff)
    }

    async fn list_with_retries(
        &mut self,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<(u64, StudioLibraryList), RunOutcome> {
        self.run_with_retries(
            receiver,
            |account| async move { account.library_list().await },
        )
        .await
    }

    async fn delete_with_retries(
        &mut self,
        epoch: u64,
        studio_file_id: String,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<(), RunOutcome> {
        self.run_with_retries(receiver, move |account| {
            let id = studio_file_id.clone();
            async move { account.library_delete(epoch, id).await }
        })
        .await
    }

    fn handle_account_error(&mut self, error: AccountError) -> RunOutcome {
        match error {
            AccountError::Network => {
                self.overall_state = LibrarySyncState::Offline;
                self.publish(true);
                RunOutcome::ScheduleBackoff
            }
            AccountError::NotConnected
            | AccountError::InvalidGrant
            | AccountError::Authentication => {
                if matches!(error, AccountError::NotConnected) {
                    self.account_connected = false;
                }
                self.overall_state = LibrarySyncState::SignInNeeded;
                self.publish(true);
                RunOutcome::StopUntilTrigger
            }
            AccountError::Storage => {
                self.overall_state = LibrarySyncState::KeyringError;
                self.publish(true);
                self.keyring_failures = self.keyring_failures.saturating_add(1);
                if self.keyring_failures > MAX_KEYRING_RETRIES {
                    RunOutcome::StopUntilTrigger
                } else {
                    RunOutcome::ScheduleBackoff
                }
            }
            AccountError::Unavailable => {
                self.overall_state = LibrarySyncState::Unavailable;
                self.publish(true);
                RunOutcome::StopUntilTrigger
            }
            _ => {
                self.overall_state = LibrarySyncState::ServerError;
                self.publish(true);
                RunOutcome::ScheduleBackoff
            }
        }
    }

    async fn execute_sync_run(
        &mut self,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> RunOutcome {
        let Some(workspace) = self.state.workspace.clone() else {
            self.overall_state = LibrarySyncState::FolderUnavailable;
            self.publish(true);
            return RunOutcome::ScheduleBackoff;
        };

        // 1. Scan workspace (and databases).
        let mut scan = match self.scan_workspace(&workspace, true).await {
            Ok(scan) => scan,
            Err(crate::error::Error::Cancellation) => return RunOutcome::Interrupted,
            Err(error) => {
                log::warn!("library sync workspace scan failed: {error}");
                self.overall_state = LibrarySyncState::FolderUnavailable;
                self.publish(true);
                return RunOutcome::ScheduleBackoff;
            }
        };
        self.log_database_failure(scan.databases.failure.as_deref());
        self.hash_cache = scan.updated_hash_cache.clone();
        self.last_fingerprints = Some(scan.fingerprints());

        // 2. List server files (binds account_id and connection epoch).
        let (epoch, mut list) = match self.list_with_retries(receiver).await {
            Ok(pair) => pair,
            Err(outcome) => return outcome,
        };
        if self.run_superseded {
            return RunOutcome::Interrupted;
        }

        // Verify or bind server account_id.
        let mut working_state = self.state.clone();
        match working_state.account_id.as_deref() {
            None => {
                working_state.account_id = Some(list.account_id.clone());
                self.account_matches = true;
            }
            Some(stored) if stored == list.account_id => {
                self.account_matches = true;
            }
            Some(_) => {
                self.account_matches = false;
                self.clear_remote();
                self.overall_state = LibrarySyncState::Off;
                self.publish(true);
                return RunOutcome::StopUntilTrigger;
            }
        }

        // Nothing happens to databases in another folder until every synced one was found there or
        // the user answered for the others.
        let change = database_folder_change(
            &scan.candidates,
            &working_state,
            &list.files,
            &scan.databases,
        );
        let databases_held = change != DatabaseFolderChange::Follow;
        // Taken out, so that matching does not move the entries to a folder still in question.
        let held_root = scan.databases.root.take_if(|_| databases_held);
        let open_question = self.remote.database_pause.take();
        self.remote.database_pause = match change {
            DatabaseFolderChange::Follow => None,
            DatabaseFolderChange::Ask(missing) => {
                held_root.map(|root| DatabasePause { root, missing })
            }
            // A database in use does not take back the question the user may be answering.
            DatabaseFolderChange::Wait => open_question.filter(|pause| {
                scan.databases.reach != DatabaseReach::Unavailable
                    && Some(&pause.root) == held_root.as_ref()
            }),
        };
        if databases_held {
            scan.candidates
                .retain(|candidate| candidate.source == SyncSource::File);
            if self.remote.database_pause.is_some() {
                scan.databases.reach = DatabaseReach::Held;
            } else if scan.databases.complete() {
                scan.databases.reach = DatabaseReach::Busy;
            }
        }

        // 3. Match candidates to entries (adopting website files) and persist BEFORE
        // sending any write request.
        let can_increment_file_missed = scan.files_complete
            && self
                .last_complete_file_scan_at
                .is_none_or(|t| t.elapsed() >= self.config.scan_interval);
        let can_increment_db_missed = scan.databases.complete()
            && self
                .last_complete_db_scan_at
                .is_none_or(|t| t.elapsed() >= self.config.scan_interval);
        let initial_deselected_locators: HashSet<Vec<OsString>> = working_state
            .pending_deselected_locators
            .iter()
            .map(|stored| stored.0.clone())
            .collect();
        let initial_selected_locators: HashSet<Vec<OsString>> = working_state
            .pending_selected_locators
            .iter()
            .map(|stored| stored.0.clone())
            .collect();
        let matched_ids = match_candidates_to_entries(
            &scan.candidates,
            &mut working_state,
            Some(&list.files),
            scan.files_complete,
            &scan.databases,
            can_increment_file_missed,
            can_increment_db_missed,
            &self.pending_deselected_handles,
            &initial_deselected_locators,
            &self.pending_selected_handles,
            &initial_selected_locators,
        );
        settle_sent_uploads(&mut working_state, &list.files);
        settle_removals(&mut working_state, &list);
        // Drop pending turn-on overlays only once matched or once a complete scan proved the item
        // is gone.
        let mut next_pending_deselected = self.pending_deselected_handles.clone();
        let mut next_pending_selected = self.pending_selected_handles.clone();
        let now = Instant::now();
        if scan.files_complete {
            self.last_complete_file_scan_at = Some(now);
        }
        if scan.databases.complete() {
            self.last_complete_db_scan_at = Some(now);
        }
        if scan.complete() {
            let unread_unmatched_handles: HashSet<&LibrarySyncHandle> = scan
                .candidates
                .iter()
                .zip(matched_ids.iter())
                .filter_map(|(c, id)| (c.awaits_first_read() && id.is_none()).then_some(&c.handle))
                .collect();
            let unread_unmatched_locators: HashSet<&Vec<OsString>> = scan
                .candidates
                .iter()
                .zip(matched_ids.iter())
                .filter_map(|(c, id)| (c.awaits_first_read() && id.is_none()).then_some(&c.locator))
                .collect();
            working_state
                .pending_deselected_locators
                .retain(|stored| unread_unmatched_locators.contains(&stored.0));
            working_state
                .pending_selected_locators
                .retain(|stored| unread_unmatched_locators.contains(&stored.0));
            next_pending_deselected.retain(|handle| unread_unmatched_handles.contains(handle));
            next_pending_selected.retain(|handle| unread_unmatched_handles.contains(handle));
        } else {
            let matched_handles: HashSet<&LibrarySyncHandle> = scan
                .candidates
                .iter()
                .zip(matched_ids.iter())
                .filter_map(|(c, id)| id.as_ref().map(|_| &c.handle))
                .collect();
            let matched_locators: HashSet<&Vec<OsString>> = scan
                .candidates
                .iter()
                .zip(matched_ids.iter())
                .filter_map(|(c, id)| id.as_ref().map(|_| &c.locator))
                .collect();
            working_state
                .pending_deselected_locators
                .retain(|stored| !matched_locators.contains(&stored.0));
            working_state
                .pending_selected_locators
                .retain(|stored| !matched_locators.contains(&stored.0));
            next_pending_deselected.retain(|handle| !matched_handles.contains(handle));
            next_pending_selected.retain(|handle| !matched_handles.contains(handle));
        }

        working_state
            .pending_removals
            .retain(|id| list.files.iter().any(|file| file.studio_file_id == *id));

        if self.persist_state(working_state.clone()).await.is_err() {
            return self.enter_local_error();
        }
        self.state = working_state;
        self.pending_deselected_handles = next_pending_deselected;
        self.pending_selected_handles = next_pending_selected;
        self.last_candidates = scan.candidates.clone();
        self.last_matched_ids = matched_ids.clone();

        // 4. Multi-device requests and the reconcile plan.
        self.remote.content_download = list.content_download;
        self.remote.last_list = list.files.clone();
        // A follow-up run asks for no further one: after it, the normal timer applies.
        self.remote.follow_up_used = std::mem::take(&mut self.remote.follow_up_queued);
        self.prune_remote_requests();
        if let Err(outcome) = self
            .execute_gets(epoch, &list, &workspace, databases_held, receiver)
            .await
        {
            return outcome;
        }

        let rejected_uploads = if std::mem::take(&mut self.retry_rejected_uploads) {
            RejectedUploadPolicy::Retry
        } else {
            RejectedUploadPolicy::Skip
        };
        let plan = plan_reconcile(
            &scan.candidates,
            &matched_ids,
            &self.state,
            &list.files,
            scan.files_complete,
            scan.databases.complete(),
            rejected_uploads,
            list.content_download,
        );
        let candidate_of: HashMap<String, ScannedCandidate> = scan
            .candidates
            .iter()
            .zip(matched_ids.iter())
            .filter_map(|(candidate, id)| id.clone().map(|id| (id, candidate.clone())))
            .collect();
        let mut actions: Vec<SyncAction> = self
            .state
            .pending_removals
            .iter()
            .map(|id| SyncAction::Delete {
                studio_file_id: id.clone(),
            })
            .collect();
        actions.extend(plan.actions);
        // A pull that failed for this server version waits for "Sync now" or a newer version.
        if rejected_uploads == RejectedUploadPolicy::Retry {
            self.remote.failed_pulls.clear();
        }
        if let Err(outcome) = self.apply_decisions(&plan.decisions).await {
            return outcome;
        }
        // Conflicts the user answered become requests, if the answer still fits. An answer stays
        // stored until it is carried out, so a run that stops early keeps it for the next run;
        // one whose file no longer conflicts this way (or vanished) is dropped now.
        let mut resolution_actions = Vec::new();
        let mut fitting = HashSet::new();
        for decision in &plan.decisions {
            let SyncDecision::Conflict {
                studio_file_id,
                server_version,
                local_sha256,
            } = decision
            else {
                continue;
            };
            let Some(request) = self.remote.resolutions.get(studio_file_id) else {
                continue;
            };
            if request.server_version != *server_version || request.local_sha != *local_sha256 {
                continue;
            }
            if let Some(candidate) = candidate_of.get(studio_file_id) {
                fitting.insert(studio_file_id.clone());
                resolution_actions.push((
                    studio_file_id.clone(),
                    candidate.clone(),
                    request.clone(),
                ));
            }
        }
        self.remote.resolutions.retain(|id, _| fitting.contains(id));

        if rejected_uploads == RejectedUploadPolicy::Retry {
            self.unanswered_retried_uploads = actions
                .iter()
                .filter_map(|action| match action {
                    SyncAction::Put { studio_file_id, .. } => Some(studio_file_id),
                    SyncAction::Delete { .. } | SyncAction::Pull { .. } => None,
                })
                .filter(|id| {
                    self.state
                        .entries
                        .get(id.as_str())
                        .is_some_and(|entry| entry.last_rejection.is_some())
                })
                .cloned()
                .collect();
        }
        actions.retain(|action| match action {
            SyncAction::Pull {
                studio_file_id,
                server_version,
                ..
            } => self
                .remote
                .failed_pulls
                .get(studio_file_id)
                .is_none_or(|(failed_version, _)| failed_version != server_version),
            _ => true,
        });

        let action_ids: HashSet<String> = actions
            .iter()
            .map(|a| match a {
                SyncAction::Delete { studio_file_id }
                | SyncAction::Put { studio_file_id, .. }
                | SyncAction::Pull { studio_file_id, .. } => studio_file_id.clone(),
            })
            .chain(resolution_actions.iter().map(|(id, _, _)| id.clone()))
            .collect();
        self.file_statuses.clear();
        for (candidate, maybe_id) in scan.candidates.iter().zip(matched_ids.iter()) {
            let Some(id) = maybe_id.as_ref() else {
                continue;
            };
            let Some(entry) = self.state.entries.get(id) else {
                continue;
            };
            // An open conflict or a remembered transfer failure outranks an older upload
            // rejection: it is what the user can act on now.
            let remote_status = if action_ids.contains(id.as_str()) {
                None
            } else {
                self.remote_status_for(id)
            };
            let default_status = if action_ids.contains(id.as_str()) {
                LibrarySyncFileStatus::Pending
            } else {
                LibrarySyncFileStatus::Synced
            };
            let status = candidate_file_status(
                candidate,
                entry.selected,
                Some(entry),
                remote_status.as_ref(),
                default_status,
            );
            self.file_statuses.insert(id.clone(), status);
        }

        let deferred_selected_count = scan
            .candidates
            .iter()
            .zip(matched_ids.iter())
            .filter(|(c, id)| {
                c.deferred
                    && id
                        .as_ref()
                        .and_then(|id| self.state.entries.get(id))
                        .is_some_and(|e| e.selected)
            })
            .count()
            .min(u32::MAX as usize) as u32;
        let deferred_unmatched_selected_count = scan
            .candidates
            .iter()
            .zip(matched_ids.iter())
            .filter(|(c, id)| {
                c.source == SyncSource::Database
                    && c.deferred
                    && id.is_none()
                    && !self.is_pending_deselected(c)
            })
            .count()
            .min(u32::MAX as usize) as u32;
        let has_selected_databases = self
            .state
            .entries
            .values()
            .any(|e| e.source == SyncSource::Database && e.selected);
        let databases_waiting =
            scan.databases.reach == DatabaseReach::Busy && has_selected_databases;
        let databases_unavailable =
            scan.databases.reach == DatabaseReach::Unavailable && has_selected_databases;

        let total = (actions.len() + resolution_actions.len()).min(u32::MAX as usize) as u32;
        let mut done: u32 = 0;
        let mut pending_count: u32 = deferred_selected_count
            .saturating_add(deferred_unmatched_selected_count)
            .saturating_add(u32::from(databases_waiting));
        let mut capacity_stop: Option<LibrarySyncFileStatus> = None;

        if total > 0 {
            self.overall_state = LibrarySyncState::Syncing { done: 0, total };
            self.publish(true);
        }

        // 5. Execute one request at a time.
        for action in actions {
            if let Err(outcome) = self.drain_before_request(receiver).await {
                return outcome;
            }

            match action {
                SyncAction::Delete { studio_file_id } => {
                    match self
                        .delete_with_retries(epoch, studio_file_id.clone(), receiver)
                        .await
                    {
                        Ok(()) => {
                            done = done.saturating_add(1);
                            // The row is gone: it must not show as a file to get.
                            self.remote
                                .last_list
                                .retain(|row| row.studio_file_id != studio_file_id);
                            let mut next_state = self.state.clone();
                            next_state.pending_removals.remove(&studio_file_id);
                            if let Some(entry) = next_state.known_entry_mut(&studio_file_id) {
                                if entry.missed_scans >= ABSENCE_DELETE_THRESHOLD {
                                    next_state.drop_entry(&studio_file_id);
                                } else {
                                    // Deleted once; a row another device re-creates stays. An item
                                    // ticked again during the request is uploaded like a new one.
                                    if entry.selected {
                                        entry.forget_base();
                                    } else {
                                        entry.mark_removed_by_deselect();
                                    }
                                }
                            }
                            if let Err(outcome) = self.record_state(next_state).await {
                                return outcome;
                            }
                            if self.run_superseded {
                                return RunOutcome::Interrupted;
                            }
                            self.overall_state = LibrarySyncState::Syncing { done, total };
                            self.publish(true);
                        }
                        Err(outcome) => return outcome,
                    }
                }
                SyncAction::Pull {
                    studio_file_id,
                    server_version,
                    ..
                } => {
                    let (Some(candidate), Some(server_file)) = (
                        candidate_of.get(&studio_file_id).cloned(),
                        list.files
                            .iter()
                            .find(|f| f.studio_file_id == studio_file_id)
                            .cloned(),
                    ) else {
                        continue;
                    };
                    match self
                        .pull_into(epoch, &candidate, &server_file, server_version, receiver)
                        .await
                    {
                        Ok(PullStep::Done) => {
                            self.file_statuses
                                .insert(studio_file_id, LibrarySyncFileStatus::Synced);
                        }
                        Ok(PullStep::Moved) => {
                            pending_count = pending_count.saturating_add(1);
                            self.file_statuses
                                .insert(studio_file_id, LibrarySyncFileStatus::Pending);
                            self.request_follow_up();
                        }
                        Ok(PullStep::Waiting) => {
                            pending_count = pending_count.saturating_add(1);
                            self.file_statuses
                                .insert(studio_file_id, LibrarySyncFileStatus::Pending);
                        }
                        Ok(PullStep::Failed(status)) => {
                            self.remote
                                .failed_pulls
                                .insert(studio_file_id.clone(), (server_version, status.clone()));
                            self.file_statuses.insert(studio_file_id, status);
                        }
                        Err(outcome) => return outcome,
                    }
                    done = done.saturating_add(1);
                    self.overall_state = LibrarySyncState::Syncing { done, total };
                    self.publish(true);
                }
                SyncAction::Put {
                    studio_file_id,
                    handle,
                    name,
                    kind,
                    precondition,
                } => {
                    let is_create = matches!(precondition, LibraryPrecondition::Create);
                    if is_create {
                        if let Some(status) = capacity_stop.clone() {
                            // The website answered for the whole account this run: a "Sync now"
                            // retry of this file is spent, not carried into the automatic runs.
                            self.unanswered_retried_uploads.remove(&studio_file_id);
                            self.file_statuses.insert(studio_file_id, status);
                            done = done.saturating_add(1);
                            self.overall_state = LibrarySyncState::Syncing { done, total };
                            self.publish(true);
                            continue;
                        }
                    }
                    let Some(candidate) = candidate_of.get(&studio_file_id).cloned() else {
                        continue;
                    };
                    self.file_statuses
                        .insert(studio_file_id.clone(), LibrarySyncFileStatus::Uploading);
                    self.publish(true);
                    let target = PutTarget {
                        studio_file_id: studio_file_id.clone(),
                        handle,
                        name,
                        kind,
                        precondition,
                        local_name: candidate.normalized_name.clone(),
                        local_kind: candidate.kind,
                    };
                    match self.put_target(epoch, &mut list, target, receiver).await {
                        PutStepOutcome::Done => {
                            self.file_statuses
                                .insert(studio_file_id, LibrarySyncFileStatus::Synced);
                            done = done.saturating_add(1);
                        }
                        PutStepOutcome::Pending => {
                            pending_count = pending_count.saturating_add(1);
                            self.file_statuses
                                .insert(studio_file_id, LibrarySyncFileStatus::Pending);
                        }
                        PutStepOutcome::FileStatus { status, capacity } => {
                            if is_create && capacity {
                                capacity_stop = Some(status.clone());
                            }
                            // A final answer for this run (also a local read failure): the retry
                            // is spent.
                            self.unanswered_retried_uploads.remove(&studio_file_id);
                            self.file_statuses.insert(studio_file_id, status);
                            done = done.saturating_add(1);
                        }
                        PutStepOutcome::AbortRun(outcome) => return outcome,
                    }
                    self.overall_state = LibrarySyncState::Syncing { done, total };
                    self.publish(true);
                }
            }
        }

        // 6. Conflicts the user answered.
        for (studio_file_id, candidate, request) in resolution_actions {
            if let Err(outcome) = self.drain_before_request(receiver).await {
                return outcome;
            }
            let Some(server_file) = list
                .files
                .iter()
                .find(|f| f.studio_file_id == studio_file_id)
                .cloned()
            else {
                continue;
            };
            let answer = match self
                .resolve_conflict(
                    epoch,
                    &mut list,
                    &workspace,
                    &candidate,
                    &server_file,
                    request.clone(),
                    receiver,
                )
                .await
            {
                Ok(answer) => answer,
                Err(outcome) => return outcome,
            };
            match answer {
                AnswerState::Settled => {
                    // Only this answer goes: a newer one the user sent meanwhile stays.
                    if self.remote.resolutions.get(&studio_file_id) == Some(&request) {
                        self.remote.resolutions.remove(&studio_file_id);
                    }
                }
                AnswerState::Pending => pending_count = pending_count.saturating_add(1),
            }
            done = done.saturating_add(1);
            self.overall_state = LibrarySyncState::Syncing { done, total };
            self.publish(true);
        }

        // Compute final overall state: never publish `Synced` while any file remains pending.
        // An item without an entry is not synced yet, so there is nothing to act on.
        let attention_count = self
            .build_files_view()
            .iter()
            .zip(&self.last_matched_ids)
            .filter(|(f, id)| id.is_some() && f.selected && f.status.is_attention())
            .count()
            .min(u32::MAX as usize) as u32;
        // The folder notes come before the file count: the list shows each file's own problem, but
        // nothing else says why databases are missing from it.
        self.overall_state = if let Some(pause) = self
            .remote
            .database_pause
            .as_ref()
            .filter(|_| pending_count == 0)
        {
            LibrarySyncState::DatabaseFolderChanged {
                count: pause.missing.len().min(u32::MAX as usize) as u32,
            }
        } else if pending_count == 0 && databases_unavailable {
            LibrarySyncState::DatabaseFolderUnavailable
        } else if attention_count > 0 {
            LibrarySyncState::Attention {
                count: attention_count,
            }
        } else if pending_count > 0 {
            LibrarySyncState::Syncing { done, total }
        } else {
            LibrarySyncState::Synced
        };
        self.publish(true);

        if pending_count > 0 {
            RunOutcome::ScheduleBackoff
        } else {
            RunOutcome::Done
        }
    }

    /// Drops requests the fresh list settled: Get ids no longer listed or now linked to a local
    /// item, statuses of rows that are gone, failure notes for versions that moved on.
    fn prune_remote_requests(&mut self) {
        let listed: HashMap<&str, &StudioLibraryFile> = self
            .remote
            .last_list
            .iter()
            .map(|f| (f.studio_file_id.as_str(), f))
            .collect();
        let state = &self.state;
        self.remote
            .get_requests
            .retain(|id| listed.contains_key(id.as_str()) && state.offers_row(id));
        self.remote.remote_status.retain(|id, (version, status)| {
            listed
                .get(id.as_str())
                .is_some_and(|row| row.version == *version)
                && state.offers_row(id)
                && !matches!(status, LibrarySyncRemoteStatus::Downloading)
        });
        self.remote.failed_pulls.retain(|id, (version, _)| {
            listed
                .get(id.as_str())
                .is_some_and(|row| row.version == *version)
        });
        self.remote
            .conflicts
            .retain(|id, _| state.entries.contains_key(id));
    }

    /// Carries out commands that arrived between two requests. One that changes what the run was
    /// planned on ends it, so no request goes out on a stale plan.
    async fn drain_before_request(
        &mut self,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<(), RunOutcome> {
        if self.cancel.is_cancelled() {
            return Err(RunOutcome::Interrupted);
        }
        while let Ok(msg) = receiver.try_recv() {
            self.handle_message_during_run(msg).await;
            if self.cancel.is_cancelled() || self.run_superseded {
                return Err(RunOutcome::Interrupted);
            }
        }
        Ok(())
    }

    /// Asks for one immediate follow-up run after state moved under this run.
    fn request_follow_up(&mut self) {
        if self.run_superseded {
            // The command decides whether there is a next run.
            return;
        }
        if !std::mem::replace(&mut self.remote.follow_up_used, true) {
            self.remote.follow_up_queued = true;
            self.run_requested = true;
        }
    }

    /// The status a file shows for an open conflict or a remembered failed download.
    fn remote_status_for(&self, id: &str) -> Option<LibrarySyncFileStatus> {
        if let Some(conflict) = self.remote.conflicts.get(id) {
            return Some(LibrarySyncFileStatus::Conflict {
                server_version: conflict.server_version,
                local_sha: conflict.local_sha.clone(),
                last_attempt: conflict.last_attempt.clone(),
                same_name: self.state.entries.get(id).is_some_and(|e| e.name_linked),
            });
        }
        self.remote
            .failed_pulls
            .get(id)
            .map(|(_, status)| status.clone())
    }

    fn remote_files_view(&self) -> Vec<LibrarySyncRemoteFile> {
        if !self.remote.content_download || self.state.mode != SyncMode::On || !self.account_matches
        {
            return Vec::new();
        }
        self.remote
            .last_list
            .iter()
            .filter(|row| self.state.offers_row(&row.studio_file_id))
            .map(|row| LibrarySyncRemoteFile {
                id: row.studio_file_id.clone(),
                name: row.name.clone(),
                source: match row.source {
                    Some(LibrarySource::Database) => LibrarySyncRemoteSource::Database,
                    _ => LibrarySyncRemoteSource::File,
                },
                status: self
                    .remote
                    .remote_status
                    .get(&row.studio_file_id)
                    .map(|(_, status)| status.clone())
                    .unwrap_or(LibrarySyncRemoteStatus::Available),
            })
            .collect()
    }

    /// Forgets every in-memory multi-device request, note and status.
    fn clear_remote(&mut self) {
        self.remote = RemoteState::default();
    }

    /// Records request-free decisions: adopted bases are persisted, conflicts remembered.
    async fn apply_decisions(&mut self, decisions: &[SyncDecision]) -> Result<(), RunOutcome> {
        let mut next_state = self.state.clone();
        let mut changed = false;
        let mut open_conflicts = HashSet::new();
        for decision in decisions {
            match decision {
                SyncDecision::AdoptBase {
                    studio_file_id,
                    base,
                } => {
                    if let Some(entry) = next_state.entries.get_mut(studio_file_id) {
                        entry.agree(base.clone());
                        changed = true;
                    }
                    self.remote.conflicts.remove(studio_file_id);
                }
                SyncDecision::Conflict {
                    studio_file_id,
                    server_version,
                    local_sha256,
                } => {
                    open_conflicts.insert(studio_file_id.clone());
                    let last_attempt = self
                        .remote
                        .conflicts
                        .get(studio_file_id)
                        .filter(|c| {
                            c.server_version == *server_version && c.local_sha == *local_sha256
                        })
                        .and_then(|c| c.last_attempt.clone());
                    self.remote.conflicts.insert(
                        studio_file_id.clone(),
                        ConflictInfo {
                            server_version: *server_version,
                            local_sha: local_sha256.clone(),
                            last_attempt,
                        },
                    );
                }
                SyncDecision::PullUnavailable { studio_file_id } => {
                    self.remote.failed_pulls.insert(
                        studio_file_id.clone(),
                        (
                            self.remote
                                .last_list
                                .iter()
                                .find(|f| &f.studio_file_id == studio_file_id)
                                .map_or(0, |f| f.version),
                            LibrarySyncFileStatus::DownloadFailed {
                                problem: LibrarySyncTransferProblem::NeedsNewerWebsite,
                            },
                        ),
                    );
                }
            }
        }
        self.remote
            .conflicts
            .retain(|id, _| open_conflicts.contains(id));
        if changed {
            if self.persist_state(next_state.clone()).await.is_err() {
                return Err(self.enter_local_error());
            }
            self.state = next_state;
        }
        Ok(())
    }

    /// Downloads one website file for this run's connection.
    async fn download(
        &mut self,
        epoch: u64,
        studio_file_id: &str,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<LibraryContentResponse, RunOutcome> {
        let id = studio_file_id.to_owned();
        let content = self
            .run_with_retries(receiver, move |account| {
                let id = id.clone();
                async move { account.library_content(epoch, id).await }
            })
            .await?;
        if self.run_superseded {
            // Nothing is written yet, and the user may no longer want it.
            return Err(RunOutcome::Interrupted);
        }
        Ok(content)
    }

    /// Downloads `server_file` at `expected_version` and writes it into the local item of
    /// `candidate`, recording the new base.
    async fn pull_into(
        &mut self,
        epoch: u64,
        candidate: &ScannedCandidate,
        server_file: &StudioLibraryFile,
        expected_version: u32,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<PullStep, RunOutcome> {
        let id = server_file.studio_file_id.clone();
        if matches!(candidate.handle, LibrarySyncHandle::Database(_))
            && !self.database_migration_gate("download").await?
        {
            return Ok(PullStep::Waiting);
        }
        self.file_statuses
            .insert(id.clone(), LibrarySyncFileStatus::Downloading);
        self.publish(true);
        let bytes = match self.download(epoch, &id, receiver).await? {
            LibraryContentResponse::Content { bytes, version } if version == expected_version => {
                bytes
            }
            LibraryContentResponse::Content { .. } | LibraryContentResponse::FileGone => {
                return Ok(PullStep::Moved);
            }
            LibraryContentResponse::TooLarge => {
                return Ok(PullStep::Failed(LibrarySyncFileStatus::DownloadFailed {
                    problem: LibrarySyncTransferProblem::TooLarge,
                }));
            }
            LibraryContentResponse::Corrupt => {
                return Ok(PullStep::Failed(LibrarySyncFileStatus::DownloadFailed {
                    problem: LibrarySyncTransferProblem::Corrupt,
                }));
            }
        };
        let Some(revision) = candidate.revision.clone() else {
            return Ok(PullStep::Moved);
        };
        let outcome = match &candidate.handle {
            LibrarySyncHandle::File(file) => {
                transfer::apply_pgn_download(
                    &self.transfer,
                    file,
                    revision,
                    bytes,
                    self.cancel.clone(),
                )
                .await
            }
            LibrarySyncHandle::Database(database) => {
                let Some(expected) = crate::library_sync::scan::database_data_revision(&revision)
                else {
                    return Ok(PullStep::Moved);
                };
                let Some(store) = self.transfer.pgn_repository.version_store().ok().flatten()
                else {
                    return Ok(PullStep::Failed(LibrarySyncFileStatus::UpdateFailed {
                        problem: LibrarySyncTransferProblem::SafetyVersion,
                    }));
                };
                let context = self.transfer.clone();
                let database = database.clone();
                BLOCKING_GATEWAY
                    .spawn_cancellable(self.cancel.clone(), move |token| {
                        transfer::apply_database_download_blocking(
                            &context, &store, &database, expected, &bytes, token,
                        )
                    })
                    .await
            }
        };
        match outcome {
            Ok(TransferOutcome::Done(local_sha)) => {
                // Before the state is saved: the item is written also when that save fails.
                self.record_write(&candidate.handle);
                self.record_entry(&id, |entry| {
                    let base = base_from(server_file, &local_sha, candidate, entry.base.as_ref());
                    entry.agree(base);
                    entry.last_content_sha256 = Some(local_sha);
                    entry.last_rejection = None;
                })
                .await?;
                self.remote.conflicts.remove(&id);
                self.remote.failed_pulls.remove(&id);
                Ok(PullStep::Done)
            }
            Ok(TransferOutcome::Stale) => Ok(PullStep::Moved),
            Ok(TransferOutcome::Failed(problem)) => Ok(PullStep::Failed(match problem {
                LibrarySyncTransferProblem::SafetyVersion
                | LibrarySyncTransferProblem::LocalWrite => {
                    LibrarySyncFileStatus::UpdateFailed { problem }
                }
                problem => LibrarySyncFileStatus::DownloadFailed { problem },
            })),
            Err(crate::error::Error::Cancellation) => Err(RunOutcome::Interrupted),
            Err(error) if is_deferred_database_error(&error) => Ok(PullStep::Moved),
            Err(error) => {
                log::warn!("library sync download could not be applied: {error}");
                Ok(PullStep::Failed(LibrarySyncFileStatus::UpdateFailed {
                    problem: LibrarySyncTransferProblem::LocalWrite,
                }))
            }
        }
    }

    /// Notes a local write for the next change event.
    fn record_write(&mut self, handle: &LibrarySyncHandle) {
        match handle {
            LibrarySyncHandle::Database(database) => {
                if !self.pending_writes.databases.contains(database) {
                    self.pending_writes.databases.push(database.clone());
                }
            }
            LibrarySyncHandle::File(file) => {
                self.pending_writes.workspace = self.state.workspace.clone();
                if !self.pending_writes.files.contains(file) {
                    self.pending_writes.files.push(file.clone());
                }
            }
        }
    }

    /// Creates the items the user asked to get onto this device and links them.
    async fn execute_gets(
        &mut self,
        epoch: u64,
        list: &StudioLibraryList,
        workspace: &FileWorkspaceHandle,
        databases_held: bool,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<(), RunOutcome> {
        if !list.content_download {
            return Ok(());
        }
        let ids: Vec<String> = self.remote.get_requests.iter().cloned().collect();
        for id in ids {
            self.drain_before_request(receiver).await?;
            let Some(row) = list.files.iter().find(|f| f.studio_file_id == id).cloned() else {
                self.remote.get_requests.remove(&id);
                continue;
            };
            if !self.state.offers_row(&id) {
                self.remote.get_requests.remove(&id);
                continue;
            }
            if databases_held && row.source == Some(LibrarySource::Database) {
                // Stays requested until database sync goes on.
                continue;
            }
            self.remote.remote_status.insert(
                id.clone(),
                (row.version, LibrarySyncRemoteStatus::Downloading),
            );
            self.publish(true);
            let result = self
                .create_from_website(epoch, &row, workspace, None, receiver)
                .await;
            match result {
                Ok(CreateStep::Created) => {
                    self.remote.get_requests.remove(&id);
                    self.remote.remote_status.remove(&id);
                    // The next run scans the new item, so the file list shows it at once.
                    self.run_requested = true;
                }
                Ok(CreateStep::Waiting) => {
                    // Stays requested for a later run.
                    self.remote.remote_status.insert(
                        id.clone(),
                        (row.version, LibrarySyncRemoteStatus::Available),
                    );
                }
                Ok(CreateStep::Moved) => {
                    // Waits for the next run, which lists the newer version.
                    self.remote.remote_status.insert(
                        id.clone(),
                        (row.version, LibrarySyncRemoteStatus::Available),
                    );
                    self.request_follow_up();
                }
                Ok(CreateStep::Failed(problem)) => {
                    self.remote.get_requests.remove(&id);
                    self.remote.remote_status.insert(
                        id.clone(),
                        (row.version, LibrarySyncRemoteStatus::Failed { problem }),
                    );
                }
                Err(outcome) => {
                    // The run stops here; the list must not keep showing "Downloading". A command
                    // that ended this sync has cleared the note already.
                    if let Some((_, status)) = self.remote.remote_status.get_mut(&id) {
                        *status = LibrarySyncRemoteStatus::Available;
                        self.publish(true);
                    }
                    return Err(outcome);
                }
            }
            self.publish(true);
        }
        Ok(())
    }

    /// Downloads `row` (pinned to its listed version) and creates a new local item from it. With
    /// `copy_name` the item is a "Keep both" copy: a new file of its own, not linked to `row`,
    /// unless `row` is an unanswered name link. Then the copy takes the link over, and the item
    /// linked so far gets an id of its own.
    async fn create_from_website(
        &mut self,
        epoch: u64,
        row: &StudioLibraryFile,
        workspace: &FileWorkspaceHandle,
        copy_name: Option<String>,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<CreateStep, RunOutcome> {
        if row.source == Some(LibrarySource::Database)
            && !self.database_migration_gate("download").await?
        {
            return Ok(CreateStep::Waiting);
        }
        let bytes = match self.download(epoch, &row.studio_file_id, receiver).await? {
            LibraryContentResponse::Content { bytes, version } if version == row.version => bytes,
            LibraryContentResponse::Content { .. } => return Ok(CreateStep::Moved),
            LibraryContentResponse::FileGone => {
                return Ok(CreateStep::Failed(LibrarySyncTransferProblem::Gone));
            }
            LibraryContentResponse::TooLarge => {
                return Ok(CreateStep::Failed(LibrarySyncTransferProblem::TooLarge));
            }
            LibraryContentResponse::Corrupt => {
                return Ok(CreateStep::Failed(LibrarySyncTransferProblem::Corrupt));
            }
        };
        let linked = copy_name.is_none()
            || self
                .state
                .entries
                .get(&row.studio_file_id)
                .is_some_and(|entry| entry.name_linked);
        let name = copy_name.unwrap_or_else(|| row.name.clone());
        let as_database = row.source == Some(LibrarySource::Database);
        let context = self.transfer.clone();
        let database_root = Arc::clone(&self.database_root);
        let workspace = workspace.clone();
        let kind = row.kind;
        let created = BLOCKING_GATEWAY
            .spawn_cancellable(self.cancel.clone(), move |token| {
                if as_database {
                    let root = database_root(&context.authority)?;
                    Ok(
                        match transfer::create_database_from_download_blocking(
                            &context, root, &name, &bytes, token,
                        )? {
                            TransferOutcome::Done((file, leaf, sha)) => TransferOutcome::Done((
                                LibrarySyncHandle::Database(file),
                                SyncSource::Database,
                                leaf,
                                crate::library_sync::scan::normalize_library_name(&name),
                                LibraryFileKind::Games,
                                sha,
                            )),
                            TransferOutcome::Stale => TransferOutcome::Stale,
                            TransferOutcome::Failed(problem) => TransferOutcome::Failed(problem),
                        },
                    )
                } else {
                    let sha = transfer::sha256_hex(&bytes);
                    Ok(
                        match transfer::create_pgn_from_download_blocking(
                            &context, &workspace, &name, kind, &bytes, token,
                        )? {
                            TransferOutcome::Done((file, leaf)) => TransferOutcome::Done((
                                LibrarySyncHandle::File(file),
                                SyncSource::File,
                                leaf.clone(),
                                crate::library_sync::scan::normalize_library_name(&leaf),
                                kind,
                                sha,
                            )),
                            TransferOutcome::Stale => TransferOutcome::Stale,
                            TransferOutcome::Failed(problem) => TransferOutcome::Failed(problem),
                        },
                    )
                }
            })
            .await;
        let (handle, source, leaf, local_name, local_kind, sha) = match created {
            Ok(TransferOutcome::Done(created)) => created,
            Ok(TransferOutcome::Stale) => return Ok(CreateStep::Moved),
            Ok(TransferOutcome::Failed(problem)) => return Ok(CreateStep::Failed(problem)),
            Err(crate::error::Error::Cancellation) => return Err(RunOutcome::Interrupted),
            Err(error) => {
                log::warn!("library sync could not create a downloaded item: {error}");
                return Ok(CreateStep::Failed(LibrarySyncTransferProblem::LocalWrite));
            }
        };
        self.record_write(&handle);
        if !linked {
            // This "Keep both" copy is an ordinary new item: the next scan mints and uploads it.
            return Ok(CreateStep::Created);
        }
        let mut next_state = self.state.clone();
        let own_id = next_state.release_name_link(&row.studio_file_id);
        next_state.entries.insert(
            row.studio_file_id.clone(),
            SyncEntry {
                handle: Some(handle),
                last_content_sha256: Some(sha.clone()),
                base: Some(SyncBase {
                    server_version: row.version,
                    server_sha256: row.content_sha256.clone(),
                    local_sha256: sha,
                    local_name,
                    local_kind,
                }),
                ..SyncEntry::new(source, vec![OsString::from(leaf)], true)
            },
        );
        if let Some(own_id) = own_id {
            for id in self.last_matched_ids.iter_mut().flatten() {
                if *id == row.studio_file_id {
                    id.clone_from(&own_id);
                }
            }
            self.file_statuses
                .insert(own_id, LibrarySyncFileStatus::Pending);
        }
        self.record_state(next_state).await?;
        Ok(CreateStep::Created)
    }

    /// Carries out the user's answer to one conflict that this run found unchanged.
    #[allow(clippy::too_many_arguments)]
    async fn resolve_conflict(
        &mut self,
        epoch: u64,
        list: &mut StudioLibraryList,
        workspace: &FileWorkspaceHandle,
        candidate: &ScannedCandidate,
        server_file: &StudioLibraryFile,
        request: ResolutionRequest,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<AnswerState, RunOutcome> {
        let id = server_file.studio_file_id.clone();
        let needs_download = request.choice != LibrarySyncResolution::KeepMine;
        let step = if needs_download && !list.content_download {
            // An older website serves no content: nothing is requested.
            ResolveStep::Failed(LibrarySyncAttemptFailure::Transfer {
                problem: LibrarySyncTransferProblem::NeedsNewerWebsite,
            })
        } else {
            match request.choice {
                LibrarySyncResolution::UseWebsite => match self
                    .pull_into(
                        epoch,
                        candidate,
                        server_file,
                        request.server_version,
                        receiver,
                    )
                    .await?
                {
                    PullStep::Done => ResolveStep::Done,
                    PullStep::Moved => {
                        self.request_follow_up();
                        ResolveStep::Pending
                    }
                    PullStep::Waiting => ResolveStep::Pending,
                    PullStep::Failed(status) => ResolveStep::Failed(transfer_failure(&status)),
                },
                LibrarySyncResolution::KeepMine => {
                    self.keep_mine(epoch, list, candidate, server_file, receiver)
                        .await?
                }
                LibrarySyncResolution::KeepBoth => {
                    let name_linked = self.state.entries.get(&id).is_some_and(|e| e.name_linked);
                    let key = (id.clone(), request.server_version);
                    let copied = if self.remote.copies_made.contains(&key) {
                        ResolveStep::Done
                    } else {
                        let copy_name = format!("{} (ChessRiddle)", server_file.name);
                        match self
                            .create_from_website(
                                epoch,
                                server_file,
                                workspace,
                                Some(copy_name),
                                receiver,
                            )
                            .await?
                        {
                            CreateStep::Created if name_linked => {
                                // The copy is the website file now. The next run uploads the
                                // local file as a new one.
                                self.remote.conflicts.remove(&id);
                                self.remote.resolutions.remove(&id);
                                self.run_requested = true;
                                return Ok(AnswerState::Pending);
                            }
                            CreateStep::Created => {
                                self.remote.copies_made.insert(key);
                                ResolveStep::Done
                            }
                            CreateStep::Moved => {
                                self.request_follow_up();
                                ResolveStep::Pending
                            }
                            CreateStep::Waiting => ResolveStep::Pending,
                            CreateStep::Failed(problem) => {
                                ResolveStep::Failed(LibrarySyncAttemptFailure::Transfer { problem })
                            }
                        }
                    };
                    match copied {
                        ResolveStep::Done => {
                            self.keep_mine(epoch, list, candidate, server_file, receiver)
                                .await?
                        }
                        other => other,
                    }
                }
            }
        };
        match step {
            ResolveStep::Done => {
                self.remote.conflicts.remove(&id);
                self.file_statuses.insert(id, LibrarySyncFileStatus::Synced);
                Ok(AnswerState::Settled)
            }
            ResolveStep::Pending => {
                self.file_statuses
                    .insert(id, LibrarySyncFileStatus::Pending);
                Ok(AnswerState::Pending)
            }
            ResolveStep::Failed(failure) => {
                if let Some(conflict) = self.remote.conflicts.get_mut(&id) {
                    conflict.last_attempt = Some(failure);
                }
                if let Some(status) = self.remote_status_for(&id) {
                    self.file_statuses.insert(id, status);
                }
                Ok(AnswerState::Settled)
            }
        }
    }

    /// Uploads this device's version over the conflict's website version.
    async fn keep_mine(
        &mut self,
        epoch: u64,
        list: &mut StudioLibraryList,
        candidate: &ScannedCandidate,
        server_file: &StudioLibraryFile,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> Result<ResolveStep, RunOutcome> {
        let id = server_file.studio_file_id.clone();
        let target = PutTarget {
            studio_file_id: id.clone(),
            handle: candidate.handle.clone(),
            name: candidate.normalized_name.clone(),
            kind: candidate.kind,
            precondition: LibraryPrecondition::Replace(server_file.version),
            local_name: candidate.normalized_name.clone(),
            local_kind: candidate.kind,
        };
        match self.put_target(epoch, list, target, receiver).await {
            PutStepOutcome::Done => Ok(ResolveStep::Done),
            PutStepOutcome::Pending => Ok(ResolveStep::Pending),
            PutStepOutcome::FileStatus { status, .. } => Ok(ResolveStep::Failed(
                LibrarySyncAttemptFailure::WebsiteRefused {
                    status: refusal_of(&status),
                },
            )),
            PutStepOutcome::AbortRun(outcome) => Err(outcome),
        }
    }

    /// Waits until no database folder move is running, before anything reads or writes a
    /// database. `Ok(false)`: the wait failed and the item waits for a later run.
    async fn database_migration_gate(&self, purpose: &str) -> Result<bool, RunOutcome> {
        let wait_result = match self.config.migration_wait_timeout {
            Some(timeout) => {
                self.folder_switch
                    .wait_for_migration_with_timeout(
                        FolderSwitchKind::Database,
                        Some(&self.cancel),
                        timeout,
                    )
                    .await
            }
            None => {
                self.folder_switch
                    .wait_for_migration(FolderSwitchKind::Database, Some(&self.cancel))
                    .await
            }
        };
        match wait_result {
            Ok(_) => Ok(true),
            Err(_) if self.cancel.is_cancelled() => Err(RunOutcome::Interrupted),
            Err(error) => {
                log::warn!("library sync database migration gate failed before {purpose}: {error}");
                Ok(false)
            }
        }
    }

    /// Uploads one item. A 412 (another device wrote first) leaves it pending and asks for one
    /// follow-up run, which decides through the three-way table.
    async fn put_target(
        &mut self,
        epoch: u64,
        list: &mut StudioLibraryList,
        target: PutTarget,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> PutStepOutcome {
        if matches!(target.handle, LibrarySyncHandle::Database(_)) {
            match self.database_migration_gate("upload").await {
                Ok(true) => {}
                Ok(false) => return PutStepOutcome::Pending,
                Err(outcome) => return PutStepOutcome::AbortRun(outcome),
            }
        }

        let authority = self.authority.clone();
        let db_repo = Arc::clone(&self.database_repository);
        let read_handle = target.handle.clone();
        let cancel = self.cancel.clone();
        let read_result = BLOCKING_GATEWAY
            .spawn_cancellable(cancel, move |token| {
                read_candidate_bytes_blocking(&authority, &db_repo, &read_handle, token)
            })
            .await;
        let (bytes, actual_sha) = match read_result {
            Ok(CandidateReadOutcome::Bytes { bytes, sha256 }) => (bytes, sha256),
            Ok(CandidateReadOutcome::Deferred) => {
                return PutStepOutcome::Pending;
            }
            Ok(CandidateReadOutcome::TooLarge) => {
                return PutStepOutcome::FileStatus {
                    status: LibrarySyncFileStatus::TooLarge,
                    capacity: false,
                };
            }
            Ok(CandidateReadOutcome::TooManyGames) => {
                return PutStepOutcome::FileStatus {
                    status: LibrarySyncFileStatus::TooManyGames,
                    capacity: false,
                };
            }
            Ok(CandidateReadOutcome::Empty) => {
                return PutStepOutcome::FileStatus {
                    status: LibrarySyncFileStatus::Empty,
                    capacity: false,
                };
            }
            Ok(CandidateReadOutcome::InvalidPgn) => {
                return PutStepOutcome::FileStatus {
                    status: LibrarySyncFileStatus::local_invalid_pgn(),
                    capacity: false,
                };
            }
            Ok(CandidateReadOutcome::Unreadable) => {
                return PutStepOutcome::FileStatus {
                    status: LibrarySyncFileStatus::Unreadable,
                    capacity: false,
                };
            }
            Err(error) if matches!(error.unlabelled(), crate::error::Error::Cancellation) => {
                return PutStepOutcome::AbortRun(RunOutcome::Interrupted);
            }
            Err(error) if is_deferred_database_error(&error) => {
                return PutStepOutcome::Pending;
            }
            Err(error) => {
                log::warn!("library sync candidate read failed: {error}");
                return PutStepOutcome::FileStatus {
                    status: LibrarySyncFileStatus::Unreadable,
                    capacity: false,
                };
            }
        };

        // Before the request: when its answer is lost, the next run recognises the row by it.
        let sent = SentUpload {
            content_sha256: actual_sha.clone(),
            name: target.name.clone(),
            kind: target.kind,
            local_name: target.local_name.clone(),
            local_kind: target.local_kind,
        };
        // Nothing is sent yet, so without the save the note does not count either.
        let mut noted = self.state.clone();
        if let Some(entry) = noted.entries.get_mut(&target.studio_file_id) {
            entry.sent = Some(sent);
        }
        if self.persist_state(noted.clone()).await.is_err() {
            return PutStepOutcome::AbortRun(self.enter_local_error());
        }
        self.state = noted;

        let current_epoch = epoch;
        let id = target.studio_file_id.clone();
        let name = target.name.clone();
        let kind = target.kind;
        let precondition = target.precondition;
        let source = match target.handle {
            LibrarySyncHandle::File(_) => LibrarySource::File,
            LibrarySyncHandle::Database(_) => LibrarySource::Database,
        };
        let payload = bytes.clone();
        let result = self
            .run_with_retries(receiver, move |account| {
                let id = id.clone();
                let name = name.clone();
                let payload = payload.clone();
                async move {
                    account
                        .library_put(current_epoch, id, name, kind, source, payload, precondition)
                        .await
                }
            })
            .await;

        let step = match result {
            Ok(LibraryPutResponse::Saved(saved)) => {
                self.unanswered_retried_uploads
                    .remove(&target.studio_file_id);
                let base = SyncBase {
                    server_version: saved.version,
                    server_sha256: saved.content_sha256.clone(),
                    local_sha256: actual_sha.clone(),
                    local_name: target.local_name.clone(),
                    local_kind: target.local_kind,
                };
                if let Some(existing) = list
                    .files
                    .iter_mut()
                    .find(|f| f.studio_file_id == saved.studio_file_id)
                {
                    *existing = saved;
                } else {
                    list.files.push(saved);
                }
                if let Err(outcome) = self
                    .record_entry(&target.studio_file_id, |entry| {
                        entry.last_rejection = None;
                        entry.agree(base);
                    })
                    .await
                {
                    return PutStepOutcome::AbortRun(outcome);
                }
                self.remote.conflicts.remove(&target.studio_file_id);
                PutStepOutcome::Done
            }
            Ok(LibraryPutResponse::PreconditionFailed { .. }) => {
                // Another device wrote (or removed) the row since this run listed it: the
                // follow-up run lists again and decides through the three-way table, so a
                // newer website version becomes a pull or a conflict, never an overwrite. `sent`
                // stays: the newer version may be this upload, stored before a retry.
                self.request_follow_up();
                PutStepOutcome::Pending
            }
            Ok(LibraryPutResponse::Rejected {
                code,
                game_number,
                problem,
            }) => {
                self.unanswered_retried_uploads
                    .remove(&target.studio_file_id);
                let rejection = FileRejection {
                    content_sha256: actual_sha.clone(),
                    code,
                    game_number,
                    problem,
                    header: self
                        .read_rejected_game_header(
                            &target.studio_file_id,
                            &bytes,
                            code,
                            game_number,
                        )
                        .await,
                    request: Some(RejectedRequest {
                        name: target.name.clone(),
                        kind: target.kind,
                    }),
                    account_listing: Some(account_listing_fingerprint(&list.files)),
                };
                let status = rejection.file_status();
                // Every rejection is remembered under its key, so automatic runs do not send the
                // same upload again (f-20261209-10); "Sync now" retries it once.
                if let Err(outcome) = self
                    .record_entry(&target.studio_file_id, |entry| {
                        entry.last_rejection = Some(rejection);
                        entry.sent = None;
                    })
                    .await
                {
                    return PutStepOutcome::AbortRun(outcome);
                }
                PutStepOutcome::FileStatus {
                    status,
                    capacity: code.is_account_capacity(),
                }
            }
            Err(outcome) => PutStepOutcome::AbortRun(outcome),
        };
        if self.run_superseded {
            return PutStepOutcome::AbortRun(RunOutcome::Interrupted);
        }
        step
    }

    /// Reads the header of the game an invalid-PGN rejection names, off the async workers; a
    /// failed read only loses the header, never the rejection.
    async fn read_rejected_game_header(
        &self,
        studio_file_id: &str,
        bytes: &[u8],
        code: LibraryRejectionCode,
        game_number: Option<u32>,
    ) -> Option<LibrarySyncGameHeader> {
        let number = game_number.filter(|_| code == LibraryRejectionCode::InvalidPgn)?;
        let bytes = bytes.to_vec();
        BLOCKING_GATEWAY
            .spawn(move || Ok(rejected_game_header(&bytes, number)))
            .await
            .unwrap_or_else(|error| {
                log::warn!(
                    "library sync could not read the header of rejected game {number} in \
                     {studio_file_id}: {error}"
                );
                None
            })
    }

    async fn execute_removing_run(
        &mut self,
        receiver: &mut mpsc::Receiver<WorkerMessage>,
    ) -> RunOutcome {
        let (epoch, list) = match self.list_with_retries(receiver).await {
            Ok(pair) => pair,
            Err(outcome) => return outcome,
        };
        if self.run_superseded {
            return RunOutcome::Interrupted;
        }
        if let Some(stored) = self.state.account_id.as_deref() {
            if stored != list.account_id {
                self.account_matches = false;
                self.clear_remote();
                self.overall_state = LibrarySyncState::Off;
                self.publish(true);
                return RunOutcome::StopUntilTrigger;
            }
        }
        self.account_matches = true;

        let server_ids: HashSet<&str> = list
            .files
            .iter()
            .map(|f| f.studio_file_id.as_str())
            .collect();
        // A row this device already removed when the user deselected it belongs to the other
        // devices now (one may have created it again): it stays. So does the row of an unanswered
        // name link, which was never this device's.
        let to_delete: Vec<String> = self
            .state
            .entries
            .iter()
            .filter(|(_, entry)| !entry.removed_by_deselect && !entry.name_linked)
            .map(|(id, _)| id)
            .chain(&self.state.pending_removals)
            .filter(|id| server_ids.contains(id.as_str()))
            .cloned()
            .collect();
        let total = to_delete.len().min(u32::MAX as usize) as u32;
        let mut done: u32 = 0;

        self.overall_state = LibrarySyncState::Removing { done, total };
        self.publish(true);

        for id in to_delete {
            if let Err(outcome) = self.drain_before_request(receiver).await {
                return outcome;
            }
            if let Err(outcome) = self.delete_with_retries(epoch, id.clone(), receiver).await {
                return outcome;
            }
            let mut next_state = self.state.clone();
            next_state.entries.remove(&id);
            next_state.pending_removals.remove(&id);
            if let Err(outcome) = self.record_state(next_state).await {
                return outcome;
            }
            if self.run_superseded {
                return RunOutcome::Interrupted;
            }
            done = done.saturating_add(1);
            self.overall_state = LibrarySyncState::Removing { done, total };
            self.publish(true);
        }

        let off = SyncState::off();
        if self.persist_state(off.clone()).await.is_err() {
            return self.enter_local_error();
        }
        self.state = off;
        self.pending_deselected_handles.clear();
        self.pending_selected_handles.clear();
        self.overall_state = LibrarySyncState::Off;
        self.file_statuses.clear();
        self.last_candidates.clear();
        self.last_matched_ids.clear();
        self.last_fingerprints = None;
        self.last_complete_file_scan_at = None;
        self.last_complete_db_scan_at = None;
        self.publish(true);
        RunOutcome::Done
    }
}

enum PullStep {
    Done,
    /// The website or the local item moved since this run planned; a follow-up run decides.
    Moved,
    /// The databases are moving to another folder; a later run tries again.
    Waiting,
    Failed(LibrarySyncFileStatus),
}

enum CreateStep {
    Created,
    /// The website moved since this run listed it; a follow-up run decides.
    Moved,
    /// The databases are moving to another folder; a later run tries again.
    Waiting,
    Failed(LibrarySyncTransferProblem),
}

/// Whether a conflict answer is finished (carried out, or failed and the conflict shows why) or
/// waits for a later run.
enum AnswerState {
    Settled,
    Pending,
}

/// How far one conflict answer got in this run.
enum ResolveStep {
    Done,
    Pending,
    Failed(LibrarySyncAttemptFailure),
}

fn transfer_failure(status: &LibrarySyncFileStatus) -> LibrarySyncAttemptFailure {
    let problem = match status {
        LibrarySyncFileStatus::DownloadFailed { problem }
        | LibrarySyncFileStatus::UpdateFailed { problem } => *problem,
        _ => LibrarySyncTransferProblem::LocalWrite,
    };
    LibrarySyncAttemptFailure::Transfer { problem }
}

fn refusal_of(status: &LibrarySyncFileStatus) -> LibrarySyncRefusal {
    match status {
        LibrarySyncFileStatus::TooLarge => LibrarySyncRefusal::TooLarge,
        LibrarySyncFileStatus::TooManyGames => LibrarySyncRefusal::TooManyGames,
        LibrarySyncFileStatus::TooManyMoves => LibrarySyncRefusal::TooManyMoves,
        LibrarySyncFileStatus::InvalidPgn { .. } => LibrarySyncRefusal::InvalidPgn,
        LibrarySyncFileStatus::LibraryFull => LibrarySyncRefusal::LibraryFull,
        LibrarySyncFileStatus::StorageFull => LibrarySyncRefusal::StorageFull,
        _ => LibrarySyncRefusal::Other,
    }
}

enum PutStepOutcome {
    Done,
    Pending,
    FileStatus {
        status: LibrarySyncFileStatus,
        capacity: bool,
    },
    AbortRun(RunOutcome),
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library_sync::state::STATE_FILE_NAME;
    use crate::{
        credentials::{ChessRiddleCredentials, CredentialStore, MemoryCredentialStore},
        infra::{
            path_authority::{PathAuthority, PathClass, PathOperation, PathRef},
            test_server::FaultyStore,
        },
        library_sync::{
            wire::{
                LibraryFileKind, StudioLibraryFile, StudioLibraryList,
                LIBRARY_LIST_MAX_RESPONSE_BYTES,
            },
            LibrarySyncGameProblem,
        },
    };
    use axum::{
        extract::{Path as AxumPath, State},
        http::{HeaderMap, StatusCode},
        response::{IntoResponse, Response},
        routing::{get, post, put},
        Json, Router,
    };
    use serde_json::json;
    use sha2::{Digest, Sha256};
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

    #[derive(Clone, Debug)]
    struct RecordedPut {
        studio_file_id: String,
        if_none_match: Option<String>,
        if_match: Option<String>,
        body: Vec<u8>,
    }

    /// Holds one request: tells that it arrived, then waits until it may go on.
    type RequestGate = Mutex<Option<(oneshot::Sender<()>, oneshot::Receiver<()>)>>;

    async fn pass(gate: &RequestGate) {
        let held = gate.lock().unwrap().take();
        if let Some((entered_tx, release_rx)) = held {
            let _ = entered_tx.send(());
            let _ = release_rx.await;
        }
    }

    struct MockServerState {
        account_id: Mutex<String>,
        files: Mutex<HashMap<String, StudioLibraryFile>>,
        recorded_puts: Mutex<Vec<RecordedPut>>,
        /// Uploaded bytes per id, served by the content route.
        contents: Mutex<HashMap<String, Vec<u8>>>,
        content_count: AtomicU32,
        /// Answers content requests with a body whose hash header does not match.
        corrupt_content: AtomicBool,
        /// Lists without `content_download`, like a website before the content route.
        list_without_download: AtomicBool,
        /// Added to the content route's ETag version, as if the file moved after the list.
        content_version_skew: AtomicU32,
        /// Answers every PUT of the file with this name with 503 (busy) while set.
        busy_put_name: Mutex<Option<String>>,
        deleted_ids: Mutex<Vec<String>>,
        /// Files a Studio removed and none uploaded again.
        removed_ids: Mutex<BTreeSet<String>>,
        /// Keeps and lists no removals, like a website before it remembered them.
        forgets_removals: AtomicBool,
        list_count: AtomicU32,
        put_count: AtomicU32,
        delete_count: AtomicU32,
        fail_next_put_401: AtomicBool,
        fail_next_put_412_count: AtomicU32,
        fail_next_put_503_count: AtomicU32,
        fail_all_403_forbidden: AtomicBool,
        fail_all_500: AtomicBool,
        fail_delete_404: AtomicBool,
        fail_next_put_with_lost_answer: AtomicBool,
        reject_invalid_pgn_name: Mutex<Option<String>>,
        /// Answers every PUT of the file with this name with a `name_invalid` 422 while set.
        reject_name_invalid_name: Mutex<Option<String>>,
        enforce_file_limit: AtomicU32,
        force_always_401: AtomicBool,
        list_oversized: AtomicBool,
        on_put_success: Mutex<Option<Box<dyn FnOnce() + Send>>>,
        on_delete_success: Mutex<Option<Box<dyn FnOnce() + Send>>>,
        /// Runs once when the content route is next asked, before it answers.
        on_content_request: Mutex<Option<Box<dyn FnOnce() + Send>>>,
        block_next_put: RequestGate,
        block_next_delete: RequestGate,
        block_next_list: RequestGate,
        block_next_content: RequestGate,
    }

    impl MockServerState {
        fn new(account_id: &str) -> Arc<Self> {
            Arc::new(Self {
                account_id: Mutex::new(account_id.to_owned()),
                files: Mutex::new(HashMap::new()),
                recorded_puts: Mutex::new(Vec::new()),
                contents: Mutex::new(HashMap::new()),
                content_count: AtomicU32::new(0),
                corrupt_content: AtomicBool::new(false),
                list_without_download: AtomicBool::new(false),
                content_version_skew: AtomicU32::new(0),
                busy_put_name: Mutex::new(None),
                deleted_ids: Mutex::new(Vec::new()),
                removed_ids: Mutex::new(BTreeSet::new()),
                forgets_removals: AtomicBool::new(false),
                list_count: AtomicU32::new(0),
                put_count: AtomicU32::new(0),
                delete_count: AtomicU32::new(0),
                fail_next_put_401: AtomicBool::new(false),
                fail_next_put_412_count: AtomicU32::new(0),
                fail_next_put_503_count: AtomicU32::new(0),
                fail_all_403_forbidden: AtomicBool::new(false),
                fail_all_500: AtomicBool::new(false),
                fail_delete_404: AtomicBool::new(false),
                fail_next_put_with_lost_answer: AtomicBool::new(false),
                reject_invalid_pgn_name: Mutex::new(None),
                reject_name_invalid_name: Mutex::new(None),
                enforce_file_limit: AtomicU32::new(0),
                force_always_401: AtomicBool::new(false),
                list_oversized: AtomicBool::new(false),
                on_put_success: Mutex::new(None),
                on_delete_success: Mutex::new(None),
                on_content_request: Mutex::new(None),
                block_next_put: Mutex::new(None),
                block_next_delete: Mutex::new(None),
                block_next_list: Mutex::new(None),
                block_next_content: Mutex::new(None),
            })
        }
    }

    fn extract_multipart_part(body: &[u8], field_name: &str) -> Option<Vec<u8>> {
        let needle = format!("name=\"{field_name}\"");
        let start = body
            .windows(needle.len())
            .position(|window| window == needle.as_bytes())?;
        let after_name = &body[start + needle.len()..];
        let header_end = after_name
            .windows(4)
            .position(|window| window == b"\r\n\r\n")?;
        let content_start = &after_name[header_end + 4..];
        let end = content_start
            .windows(4)
            .position(|window| window == b"\r\n--")?;
        Some(content_start[..end].to_vec())
    }

    async fn mock_token() -> Response {
        (
            StatusCode::OK,
            Json(json!({
                "access_token": "tok-access",
                "refresh_token": "tok-refresh",
                "expires_in": 3600,
                "token_type": "Bearer"
            })),
        )
            .into_response()
    }

    async fn mock_revoke() -> StatusCode {
        StatusCode::NO_CONTENT
    }

    async fn mock_list(State(s): State<Arc<MockServerState>>) -> Response {
        s.list_count.fetch_add(1, Ordering::SeqCst);
        pass(&s.block_next_list).await;
        if s.force_always_401.load(Ordering::SeqCst) {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        if s.fail_all_403_forbidden.load(Ordering::SeqCst) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": { "code": "FORBIDDEN", "details": { "reason": "desktop_route_forbidden" } }
                })),
            )
                .into_response();
        }
        if s.fail_all_500.load(Ordering::SeqCst) {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        if s.list_oversized.load(Ordering::SeqCst) {
            let big = "a".repeat(LIBRARY_LIST_MAX_RESPONSE_BYTES + 1024);
            return (StatusCode::OK, big).into_response();
        }
        let account_id = s.account_id.lock().unwrap().clone();
        let files: Vec<StudioLibraryFile> = s.files.lock().unwrap().values().cloned().collect();
        (
            StatusCode::OK,
            Json(StudioLibraryList {
                account_id,
                files,
                content_download: !s.list_without_download.load(Ordering::SeqCst),
                removed_studio_file_ids: s.removed_ids.lock().unwrap().iter().cloned().collect(),
            }),
        )
            .into_response()
    }

    async fn mock_put(
        State(s): State<Arc<MockServerState>>,
        AxumPath(id): AxumPath<String>,
        headers: HeaderMap,
        body: axum::body::Bytes,
    ) -> Response {
        s.put_count.fetch_add(1, Ordering::SeqCst);
        s.recorded_puts.lock().unwrap().push(RecordedPut {
            studio_file_id: id.clone(),
            if_none_match: headers
                .get("if-none-match")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned),
            if_match: headers
                .get("if-match")
                .and_then(|v| v.to_str().ok())
                .map(str::to_owned),
            body: body.to_vec(),
        });
        pass(&s.block_next_put).await;
        if s.force_always_401.load(Ordering::SeqCst)
            || s.fail_next_put_401.swap(false, Ordering::SeqCst)
        {
            return StatusCode::UNAUTHORIZED.into_response();
        }
        if s.fail_all_403_forbidden.load(Ordering::SeqCst) {
            return (
                StatusCode::FORBIDDEN,
                Json(json!({
                    "error": { "code": "FORBIDDEN", "details": { "reason": "desktop_route_forbidden" } }
                })),
            )
                .into_response();
        }
        if s.fail_next_put_503_count
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| v.checked_sub(1))
            .is_ok()
        {
            let mut resp = (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": { "code": "LIBRARY_BUSY" } })),
            )
                .into_response();
            resp.headers_mut()
                .insert("retry-after", "30".parse().unwrap());
            return resp;
        }
        if s.fail_next_put_412_count
            .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |v| v.checked_sub(1))
            .is_ok()
        {
            let mut files = s.files.lock().unwrap();
            let next_v = files.get(&id).map_or(2, |f| f.version + 1);
            files.insert(
                id.clone(),
                StudioLibraryFile {
                    studio_file_id: id,
                    name: "Old".into(),
                    kind: LibraryFileKind::Games,
                    version: next_v,
                    content_sha256: Some("old-sha".into()),
                    source: None,
                },
            );
            return (
                StatusCode::PRECONDITION_FAILED,
                Json(json!({
                    "error": {
                        "code": "PRECONDITION_FAILED",
                        "details": { "error_code": "version_mismatch", "version": next_v }
                    }
                })),
            )
                .into_response();
        }

        let name = extract_multipart_part(&body, "name")
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_else(|| "File".into());
        if s.busy_put_name.lock().unwrap().as_deref() == Some(name.as_str()) {
            let mut resp = (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": { "code": "LIBRARY_BUSY" } })),
            )
                .into_response();
            resp.headers_mut()
                .insert("retry-after", "30".parse().unwrap());
            return resp;
        }
        let kind_str = extract_multipart_part(&body, "kind")
            .and_then(|b| String::from_utf8(b).ok())
            .unwrap_or_else(|| "games".into());
        let kind = if kind_str == "repertoire" {
            LibraryFileKind::Repertoire
        } else {
            LibraryFileKind::Games
        };
        let file_bytes = extract_multipart_part(&body, "file").unwrap_or_default();
        let sha = format!("{:x}", Sha256::digest(&file_bytes));

        if s.reject_name_invalid_name.lock().unwrap().as_deref() == Some(name.as_str()) {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "details": { "error_code": "name_invalid" }
                    }
                })),
            )
                .into_response();
        }
        if s.reject_invalid_pgn_name
            .lock()
            .unwrap()
            .as_deref()
            .is_some_and(|bad| bad == name)
        {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({
                    "error": {
                        "code": "VALIDATION_ERROR",
                        "details": {
                            "error_code": "invalid_pgn",
                            "game_number": 2,
                            "reason": "illegal_move"
                        }
                    }
                })),
            )
                .into_response();
        }

        let mut files = s.files.lock().unwrap();
        let limit = s.enforce_file_limit.load(Ordering::SeqCst) as usize;
        if headers.contains_key("if-none-match") {
            if let Some(existing) = files.get(&id) {
                return (
                    StatusCode::PRECONDITION_FAILED,
                    Json(json!({
                        "error": {
                            "code": "PRECONDITION_FAILED",
                            "details": { "error_code": "version_mismatch", "version": existing.version }
                        }
                    })),
                )
                    .into_response();
            }
            if limit > 0 && files.len() >= limit {
                return (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(json!({
                        "error": {
                            "code": "VALIDATION_ERROR",
                            "details": { "error_code": "account_file_limit" }
                        }
                    })),
                )
                    .into_response();
            }
        }
        let next_version = files.get(&id).map_or(1, |f| f.version + 1);
        let source = match extract_multipart_part(&body, "source").as_deref() {
            Some(b"file") => Some(LibrarySource::File),
            Some(b"database") => Some(LibrarySource::Database),
            _ => files.get(&id).and_then(|f| f.source),
        };
        let file = StudioLibraryFile {
            studio_file_id: id.clone(),
            name,
            kind,
            version: next_version,
            content_sha256: Some(sha),
            source,
        };
        s.contents
            .lock()
            .unwrap()
            .insert(id.clone(), file_bytes.clone());
        s.removed_ids.lock().unwrap().remove(&id);
        files.insert(id, file.clone());

        if s.fail_next_put_with_lost_answer
            .swap(false, Ordering::SeqCst)
        {
            // Simulate answer lost after server stored the file.
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        if let Some(hook) = s.on_put_success.lock().unwrap().take() {
            hook();
        }
        let status = if next_version == 1 {
            StatusCode::CREATED
        } else {
            StatusCode::OK
        };
        (status, Json(file)).into_response()
    }

    async fn mock_delete(
        State(s): State<Arc<MockServerState>>,
        AxumPath(id): AxumPath<String>,
    ) -> Response {
        s.delete_count.fetch_add(1, Ordering::SeqCst);
        s.deleted_ids.lock().unwrap().push(id.clone());
        pass(&s.block_next_delete).await;
        if s.fail_all_500.load(Ordering::SeqCst) {
            return StatusCode::INTERNAL_SERVER_ERROR.into_response();
        }
        if s.fail_delete_404.load(Ordering::SeqCst) {
            return StatusCode::NOT_FOUND.into_response();
        }
        let existed = s.files.lock().unwrap().remove(&id).is_some();
        if existed && !s.forgets_removals.load(Ordering::SeqCst) {
            s.removed_ids.lock().unwrap().insert(id);
        }
        if let Some(hook) = s.on_delete_success.lock().unwrap().take() {
            hook();
        }
        StatusCode::NO_CONTENT.into_response()
    }

    async fn mock_content(
        State(s): State<Arc<MockServerState>>,
        AxumPath(id): AxumPath<String>,
    ) -> Response {
        s.content_count.fetch_add(1, Ordering::SeqCst);
        pass(&s.block_next_content).await;
        if let Some(hook) = s.on_content_request.lock().unwrap().take() {
            hook();
        }
        let version = s.files.lock().unwrap().get(&id).map(|f| f.version);
        let bytes = s.contents.lock().unwrap().get(&id).cloned();
        let (Some(version), Some(bytes)) = (version, bytes) else {
            return (
                StatusCode::NOT_FOUND,
                Json(json!({
                    "error": { "code": "NOT_FOUND", "details": { "resource": "studio_file" } }
                })),
            )
                .into_response();
        };
        let hash = if s.corrupt_content.load(Ordering::SeqCst) {
            "0".repeat(64)
        } else {
            format!("{:x}", Sha256::digest(&bytes))
        };
        let mut response = (StatusCode::OK, bytes).into_response();
        let headers = response.headers_mut();
        let version = version + s.content_version_skew.load(Ordering::SeqCst);
        headers.insert("etag", format!("\"{version}\"").parse().unwrap());
        headers.insert("x-content-sha256", hash.parse().unwrap());
        response
    }

    /// How many PUTs the mock received for the file with this name.
    fn puts_named(server: &MockServerState, name: &str) -> usize {
        server
            .recorded_puts
            .lock()
            .unwrap()
            .iter()
            .filter(|put| {
                extract_multipart_part(&put.body, "name").as_deref() == Some(name.as_bytes())
            })
            .count()
    }

    /// The status of the snapshot's file with this name, if it lists one.
    fn status_named(snap: &LibrarySyncSnapshot, name: &str) -> Option<LibrarySyncFileStatus> {
        snap.files
            .iter()
            .find(|f| f.name == name)
            .map(|f| f.status.clone())
    }

    /// Stores `bytes` as the website's newest version of `id`, as another device's upload would.
    fn mock_remote_write(
        server: &MockServerState,
        id: &str,
        name: &str,
        kind: LibraryFileKind,
        source: Option<LibrarySource>,
        bytes: &[u8],
    ) -> u32 {
        let mut files = server.files.lock().unwrap();
        server.removed_ids.lock().unwrap().remove(id);
        let version = files.get(id).map_or(1, |f| f.version + 1);
        files.insert(
            id.to_owned(),
            StudioLibraryFile {
                studio_file_id: id.to_owned(),
                name: name.to_owned(),
                kind,
                version,
                content_sha256: Some(format!("{:x}", Sha256::digest(bytes))),
                source,
            },
        );
        server
            .contents
            .lock()
            .unwrap()
            .insert(id.to_owned(), bytes.to_vec());
        version
    }

    async fn start_mock_server(state: Arc<MockServerState>) -> String {
        let app = Router::new()
            .route("/api/v1/desktop-auth/token", post(mock_token))
            .route("/api/v1/desktop-auth/revoke", post(mock_revoke))
            .route("/api/v1/library/studio-files", get(mock_list))
            .route(
                "/api/v1/library/studio-files/:id",
                put(mock_put).delete(mock_delete),
            )
            .route(
                "/api/v1/library/studio-files/:id/content",
                get(mock_content),
            )
            .with_state(state);
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::Server::from_tcp(listener)
                .unwrap()
                .serve(app.into_make_service())
                .await;
        });
        format!("http://127.0.0.1:{}", addr.port())
    }

    fn register_test_workspace(
        pa: &mut PathAuthority,
        dir: &std::path::Path,
    ) -> FileWorkspaceHandle {
        let temp = pa
            .grant_dialog_operations(
                dir,
                "Library",
                PathClass::BoundedDialogGrant,
                vec![PathOperation::ReadPgn, PathOperation::WritePgn],
                Duration::from_secs(60),
                1,
            )
            .expect("grant dialog");
        let committed = pa
            .promote_dialog(
                &temp,
                PathClass::PersistentCustomRoot,
                "Library",
                vec![PathOperation::ReadPgn, PathOperation::WritePgn],
            )
            .expect("promote dialog");
        FileWorkspaceHandle::new(committed.id)
    }

    fn fast_config() -> WorkerConfig {
        WorkerConfig {
            scan_interval: Duration::from_secs(60),
            backoff_base: Duration::from_millis(30),
            backoff_max: Duration::from_millis(120),
            busy_retry_wait: Duration::from_millis(10),
            event_min_interval: Duration::from_millis(1),
            remote_check_interval: Duration::from_secs(60),
            retry_after_cap: Some(Duration::from_millis(10)),
            migration_wait_timeout: Some(Duration::from_millis(50)),
        }
    }

    struct TestHarness {
        _temp: tempfile::TempDir,
        workspace_dir: std::path::PathBuf,
        db_dir: std::path::PathBuf,
        state_dir: Arc<AuthorizedDir>,
        authority: SharedPathAuthority,
        database_repository: Arc<DatabaseRepository>,
        folder_switch: FolderSwitchCoordinator,
        workspace: FileWorkspaceHandle,
        other_workspace: FileWorkspaceHandle,
        account: Arc<std::sync::OnceLock<AccountOwner>>,
        owner: LibrarySyncOwner,
        events: Arc<Mutex<Vec<u32>>>,
        /// Every change event, with the written handles.
        changes: Arc<Mutex<Vec<LibrarySyncChanged>>>,
        pgn_repository: crate::pgn::PgnRepository,
    }

    const ALPHA_PGN: &[u8] =
        b"[Event \"T\"]\n[White \"A\"]\n[Black \"B\"]\n[Result \"*\"]\n\n1. e4 e5 *\n";
    const BETA_PGN: &[u8] =
        b"[Event \"B\"]\n[White \"C\"]\n[Black \"D\"]\n[Result \"*\"]\n\n1. d4 d5 *\n";

    async fn build_harness_with_config(
        origin: &str,
        initial_state: SyncState,
        connected: bool,
        files: &[(&str, &[u8])],
        config: WorkerConfig,
    ) -> TestHarness {
        build_harness_with_config_and_db_repo(
            origin,
            initial_state,
            connected,
            files,
            config,
            Arc::new(DatabaseRepository::default()),
        )
        .await
    }

    async fn build_harness_with_config_and_db_repo(
        origin: &str,
        initial_state: SyncState,
        connected: bool,
        files: &[(&str, &[u8])],
        config: WorkerConfig,
        database_repository: Arc<DatabaseRepository>,
    ) -> TestHarness {
        build_harness_inner(
            origin,
            initial_state,
            connected,
            files,
            config,
            database_repository,
            true,
            Arc::new(MemoryCredentialStore::default()),
        )
        .await
    }

    /// A connected device whose keyring is `store`.
    async fn device_with_keyring(
        origin: &str,
        files: &[(&str, &[u8])],
        store: Arc<FaultyStore>,
        config: WorkerConfig,
    ) -> TestHarness {
        build_harness_inner(
            origin,
            SyncState::off(),
            true,
            files,
            config,
            Arc::new(DatabaseRepository::default()),
            true,
            store,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn build_harness_inner(
        origin: &str,
        initial_state: SyncState,
        connected: bool,
        files: &[(&str, &[u8])],
        config: WorkerConfig,
        database_repository: Arc<DatabaseRepository>,
        version_history: bool,
        credential_store: Arc<dyn CredentialStore>,
    ) -> TestHarness {
        let temp = tempfile::tempdir().unwrap();
        let app_data = AppDataDir::for_test(temp.path());
        let state_dir = Arc::new(
            ensure_app_owned_default_dir(&app_data, AppOwnedDefaultRoot::LibrarySync).unwrap(),
        );
        let workspace_dir = temp.path().join("library");
        let other_dir = temp.path().join("other-library");
        let db_dir = temp.path().join("databases");
        std::fs::create_dir_all(&workspace_dir).unwrap();
        std::fs::create_dir_all(&other_dir).unwrap();
        std::fs::create_dir_all(&db_dir).unwrap();
        for (name, bytes) in files {
            std::fs::write(workspace_dir.join(name), bytes).unwrap();
        }

        let authority = SharedPathAuthority::uninitialized();
        let mut pa = PathAuthority::open(temp.path().join("path-authority.json"), vec![]).unwrap();
        let workspace = register_test_workspace(&mut pa, &workspace_dir);
        let other_workspace = register_test_workspace(&mut pa, &other_dir);
        authority.install(pa).unwrap();

        let folder_switch = FolderSwitchCoordinator::default();

        let creds = Arc::new(ChessRiddleCredentials::with_store(credential_store));
        creds.initialize(&app_data).unwrap();
        if connected {
            creds
                .store("ChessRiddle".into(), "tok-refresh".into())
                .await
                .unwrap();
        }
        let http = reqwest::Client::builder().no_proxy().build().unwrap();
        let account_owner = AccountOwner::start_for_test(creds, origin, http);
        let account_lock = Arc::new(std::sync::OnceLock::new());
        let _ = account_lock.set(account_owner);

        let events = Arc::new(Mutex::new(Vec::new()));
        let events_clone = Arc::clone(&events);
        let changes = Arc::new(Mutex::new(Vec::new()));
        let changes_clone = Arc::clone(&changes);
        let emit: EventEmitter = Arc::new(move |ev| {
            events_clone.lock().unwrap().push(ev.revision);
            changes_clone.lock().unwrap().push(ev);
        });

        let pgn_repository = crate::pgn::PgnRepository::default();
        if version_history {
            pgn_repository
                .initialize_version_history(Arc::new(
                    crate::version_history::store::VersionStore::open(
                        ensure_app_owned_default_dir(
                            &app_data,
                            AppOwnedDefaultRoot::VersionHistory,
                        )
                        .unwrap(),
                    ),
                ))
                .unwrap();
        }
        let owner = LibrarySyncOwner::start(
            Arc::clone(&state_dir),
            initial_state,
            authority.clone(),
            Arc::new(Mutex::new(())),
            Arc::clone(&database_repository),
            pgn_repository.clone(),
            Arc::new(crate::SearchCache::default()),
            test_database_root(),
            folder_switch.clone(),
            Arc::clone(&account_lock),
            emit,
            config,
        );

        TestHarness {
            _temp: temp,
            workspace_dir,
            db_dir,
            state_dir,
            authority,
            database_repository,
            folder_switch,
            workspace,
            other_workspace,
            account: account_lock,
            owner,
            events,
            changes,
            pgn_repository,
        }
    }

    /// The active database root, as on an installation where Databases was opened once.
    fn test_database_root() -> DatabaseRootProvider {
        Arc::new(|authority| {
            authority
                .with_mut(|authority| authority.active_database_root())??
                .ok_or_else(|| crate::error::Error::Conflict("no database root".into()))
        })
    }

    async fn build_harness(origin: &str, initial_state: SyncState, connected: bool) -> TestHarness {
        build_harness_with_config(
            origin,
            initial_state,
            connected,
            &[("Alpha.pgn", ALPHA_PGN)],
            fast_config(),
        )
        .await
    }

    /// Under `cargo test --bins` the worker shares the host with ~4,300 other tests: per-wait
    /// budgets of 2-5 s timed out there while the same tests passed alone in 3.8 s
    /// (f-20261129-01). So the waits below carry no performance budget. They poll for a
    /// condition that, once reached, stays reached until the test acts again (a counter
    /// threshold, a terminal state, or a state the test holds open with a long backoff or
    /// scan interval), so a loaded machine only makes them slower. Never wait for a state
    /// that a short real timer ends on its own. This bound only turns a genuine hang into a
    /// failure that prints the last observed state instead of a suite that never finishes.
    const HANG_GUARD: Duration = Duration::from_secs(120);
    const POLL_INTERVAL: Duration = Duration::from_millis(15);
    /// A backoff or interval that never expires during a test, so a state it guards holds
    /// until the test's own action ends it.
    const HELD_OPEN: Duration = Duration::from_secs(3600);
    // The shutdown-cancellation test proves cancellation against a 300 s backoff with
    // `elapsed < HANG_GUARD`; a guard at or above that backoff would make it vacuous.
    const _: () = assert!(HANG_GUARD.as_secs() < 300);

    /// The state the worker stored last. A plain [`SyncState::load`] reads as "sync off" when it
    /// lands while the worker replaces the file, because Windows refuses the read then
    /// (CI run 52552192123), so a refused read is repeated within the hang guard.
    fn stored_state(directory: &AuthorizedDir) -> SyncState {
        let deadline = Instant::now() + HANG_GUARD;
        loop {
            match SyncState::try_load(directory) {
                Ok(state) => return state,
                Err(error) => assert!(
                    Instant::now() < deadline,
                    "the stored state stayed unreadable: {error}"
                ),
            }
            // Blocks the test's runtime; a save that has begun ends on the blocking pool.
            std::thread::sleep(POLL_INTERVAL);
        }
    }

    /// Makes `path` refuse readers until the returned action runs. On Windows an exclusive handle
    /// does, which a reader meets as it meets a file being replaced.
    fn refuse_readers(path: &std::path::Path) -> impl FnOnce() + Send {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let path = path.to_path_buf();
            let readable = std::fs::metadata(&path).unwrap().permissions();
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o000)).unwrap();
            move || std::fs::set_permissions(&path, readable).unwrap()
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::OpenOptionsExt;
            let held = std::fs::OpenOptions::new()
                .read(true)
                .share_mode(0)
                .open(path)
                .unwrap();
            move || drop(held)
        }
    }

    #[tokio::test]
    async fn the_stored_state_is_read_again_while_the_file_refuses_readers() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = device(&origin, &[]).await;
        harness.owner.shutdown().await;
        let mut state = SyncState::off();
        state.mode = SyncMode::On;
        state.save(&harness.state_dir).unwrap();
        let release = refuse_readers(&harness.state_dir.path().join(STATE_FILE_NAME));
        assert!(SyncState::try_load(&harness.state_dir).is_err());
        std::thread::scope(|scope| {
            scope.spawn(|| {
                // Long enough for a first, refused read.
                std::thread::sleep(2 * POLL_INTERVAL);
                release();
            });
            assert_eq!(stored_state(&harness.state_dir), state);
        });
    }

    /// Whether `path` currently holds `expected`, for a poll predicate. A failed read counts as
    /// "not yet": on Windows a read that lands while the worker replaces the file fails with
    /// ERROR_SHARING_VIOLATION (os error 32), which an `unwrap` turned into a red
    /// `rust-windows-test` (f-20261208-03).
    fn file_reads_as(path: &std::path::Path, expected: &[u8]) -> bool {
        std::fs::read(path).is_ok_and(|bytes| bytes == expected)
    }

    /// Replaces `path` with `bytes` while the worker scans the folder every few milliseconds. A
    /// plain `std::fs::write` truncates first, so a scan in that window hashed the empty file and
    /// published a conflict for bytes the file never kept; an answer to that conflict is then
    /// correctly dropped as outdated and the test waited forever (f-20261209-02). The bytes are
    /// staged outside the synced folder and renamed in, so a scan sees the old or the new file. The
    /// same holds for a file that comes back: seen half written, it has no game to upload yet, and
    /// the sync counts as done (CI run 52536162486).
    /// On Windows the rename fails while a scan holds the file open without share-delete, so it
    /// retries within the hang guard.
    async fn edit_while_syncing(path: &std::path::Path, bytes: &[u8]) {
        let leaf = path.file_name().unwrap().to_string_lossy();
        let staged = path
            .parent()
            .and_then(std::path::Path::parent)
            .unwrap()
            .join(format!("{leaf}.staged"));
        std::fs::write(&staged, bytes).unwrap();
        let deadline = Instant::now() + HANG_GUARD;
        while let Err(error) = std::fs::rename(&staged, path) {
            assert!(
                error.kind() != std::io::ErrorKind::NotFound && Instant::now() < deadline,
                "could not replace {}: {error}",
                path.display()
            );
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    async fn wait_for_state(
        owner: &LibrarySyncOwner,
        workspace: &FileWorkspaceHandle,
        predicate: impl Fn(&LibrarySyncSnapshot) -> bool,
    ) -> LibrarySyncSnapshot {
        let deadline = Instant::now() + HANG_GUARD;
        loop {
            let snap = owner.snapshot(workspace.clone()).await.unwrap();
            if predicate(&snap) {
                return snap;
            }
            assert!(
                Instant::now() < deadline,
                "worker never reached the awaited state; last snapshot: {:?}; files: {:?}",
                snap.state,
                snap.files
                    .iter()
                    .map(|f| (f.name.as_str(), f.selected, &f.status))
                    .collect::<Vec<_>>(),
            );
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    /// Waits until a mock-server request counter satisfies `predicate`, under the same
    /// progress-only contract as [`wait_for_state`].
    async fn wait_for_count(counter: &AtomicU32, what: &str, predicate: impl Fn(u32) -> bool) {
        let deadline = Instant::now() + HANG_GUARD;
        loop {
            let value = counter.load(Ordering::SeqCst);
            if predicate(value) {
                return;
            }
            assert!(Instant::now() < deadline, "{what}; last count: {value}");
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    #[tokio::test]
    async fn turn_on_rebuilds_multipart_after_401_and_handles_503_and_412_as_conflict() {
        let server = MockServerState::new("acct-1");
        server.fail_next_put_401.store(true, Ordering::SeqCst);
        server.fail_next_put_503_count.store(1, Ordering::SeqCst);
        // The 412 stands for another device creating the row first with other bytes: this device
        // never saw that version, so it must ask instead of overwriting it.
        server.fail_next_put_412_count.store(1, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            fast_config(),
        )
        .await;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        // The summary state is published apart from the file statuses, so the wait covers both.
        let conflicted = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.files
                .first()
                .is_some_and(|f| matches!(f.status, LibrarySyncFileStatus::Conflict { .. }))
                && matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        let LibrarySyncFileStatus::Conflict {
            server_version,
            local_sha,
            last_attempt,
            same_name,
        } = conflicted.files[0].status.clone()
        else {
            unreachable!()
        };
        assert_eq!(server_version, 2);
        assert_eq!(last_attempt, None);
        assert!(!same_name);
        assert_eq!(server.put_count.load(Ordering::SeqCst), 3);

        harness
            .owner
            .resolve_conflict(
                harness.workspace.clone(),
                conflicted.files[0].handle.clone(),
                ResolutionRequest {
                    choice: LibrarySyncResolution::KeepMine,
                    server_version,
                    local_sha,
                },
            )
            .await
            .unwrap();
        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(snap.files[0].status, LibrarySyncFileStatus::Synced);

        let puts = server.recorded_puts.lock().unwrap().clone();
        // 1: 401 (If-None-Match: *), 2: 503 (rebuilt body), 3: 412, then the conflict, then
        // 4: "Keep mine" pinned to the version the user saw (If-Match: "2") -> 200.
        assert_eq!(puts.len(), 4, "recorded puts: {puts:?}");
        for put in &puts {
            assert_eq!(put.studio_file_id, puts[0].studio_file_id);
            let file_part = extract_multipart_part(&put.body, "file").expect("multipart file part");
            assert_eq!(file_part, ALPHA_PGN, "multipart body must match file bytes");
            assert_eq!(
                extract_multipart_part(&put.body, "source").as_deref(),
                Some(b"file".as_slice())
            );
        }
        assert_eq!(puts[0].if_none_match.as_deref(), Some("*"));
        assert_eq!(puts[1].if_none_match.as_deref(), Some("*"));
        assert_eq!(puts[2].if_none_match.as_deref(), Some("*"));
        assert_eq!(puts[3].if_match.as_deref(), Some("\"2\""));
        assert!(!harness.events.lock().unwrap().is_empty());

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn turn_on_adopts_matching_server_file_and_never_uploads_deselected_file() {
        let server = MockServerState::new("acct-1");
        let existing_id = "22222222-2222-4222-8222-222222222222";
        let alpha_sha = format!("{:x}", Sha256::digest(ALPHA_PGN));
        server.files.lock().unwrap().insert(
            existing_id.into(),
            StudioLibraryFile {
                studio_file_id: existing_id.into(),
                name: "Alpha".into(),
                kind: LibraryFileKind::Games,
                version: 1,
                content_sha256: Some(alpha_sha),
                source: None,
            },
        );
        let origin = start_mock_server(Arc::clone(&server)).await;

        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[
                ("Alpha.pgn", ALPHA_PGN),
                ("Skip.pgn", b"[Event \"S\"]\n\n1. d4 d5 *\n"),
            ],
            fast_config(),
        )
        .await;

        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let skip_handle = off_snap
            .files
            .iter()
            .find(|f| f.name == "Skip")
            .unwrap()
            .handle
            .clone();

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![skip_handle])
            .await
            .unwrap();

        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        // Alpha was adopted (0 PUTs), Skip was deselected at turn-on (0 PUTs).
        assert_eq!(server.put_count.load(Ordering::SeqCst), 0);
        let persisted = stored_state(&harness.state_dir);
        assert!(persisted.entries.contains_key(existing_id));
        let skip_file = snap.files.iter().find(|f| f.name == "Skip").unwrap();
        assert!(!skip_file.selected);
        assert_eq!(skip_file.status, LibrarySyncFileStatus::NotSelected);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn periodic_scan_uploads_edited_file_and_deletes_removed_file_after_two_complete_scans() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        // Edit file on disk: periodic scan detects revision change and replaces it.
        edit_while_syncing(
            &harness.workspace_dir.join("Alpha.pgn"),
            b"[Event \"T\"]\n\n1. e4 c5 *\n",
        )
        .await;
        wait_for_count(
            &server.put_count,
            "periodic scan did not upload edit",
            |n| n >= 2,
        )
        .await;

        // Remove file from disk: two consecutive complete scans (at least one interval apart)
        // must trigger exactly one DELETE even though the fingerprint stops changing after miss 1.
        remove_while_syncing(&harness, &harness.workspace_dir.join("Alpha.pgn")).await;
        wait_for_count(
            &server.delete_count,
            "removed file was not deleted after two periodic scans",
            |n| n >= 1,
        )
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert_eq!(server.deleted_ids.lock().unwrap().len(), 1);
        assert!(server.files.lock().unwrap().is_empty());
        // The deleted row is not offered as a file to get onto this device.
        let after = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert!(after.remote_files.is_empty(), "{:?}", after.remote_files);

        harness.owner.shutdown().await;
    }

    #[test]
    fn memoised_rejection_shows_its_header_and_reason_until_the_bytes_change() {
        let candidate = ScannedCandidate {
            source: SyncSource::File,
            handle: LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef { id: "bad".into() })),
            locator: vec![OsString::from("Bad.pgn")],
            name: "Bad".into(),
            normalized_name: "Bad".into(),
            folder_label: String::new(),
            kind: LibraryFileKind::Games,
            revision: Some("r1".into()),
            content_sha256: Some("sha-bad".into()),
            oversized: false,
            unreadable: false,
            too_many_games: false,
            empty: false,
            invalid_pgn: false,
            deferred: false,
            without_games: false,
            storage_key: None,
        };
        let header = LibrarySyncGameHeader {
            white: Some("Müller".into()),
            black: Some("Beck".into()),
            event: None,
            date: Some("2026.10.12".into()),
            round: None,
        };
        let entry = SyncEntry {
            last_rejection: Some(FileRejection {
                content_sha256: "sha-bad".into(),
                code: LibraryRejectionCode::InvalidPgn,
                game_number: Some(65),
                problem: Some(LibrarySyncGameProblem::IllegalMove),
                header: Some(header.clone()),
                request: None,
                account_listing: None,
            }),
            ..SyncEntry::new(SyncSource::File, vec![OsString::from("Bad.pgn")], true)
        };
        assert_eq!(
            candidate_file_status(
                &candidate,
                true,
                Some(&entry),
                None,
                LibrarySyncFileStatus::Synced
            ),
            LibrarySyncFileStatus::InvalidPgn {
                game_number: Some(65),
                problem: Some(LibrarySyncGameProblem::IllegalMove),
                header: Some(header),
            }
        );
        let changed = ScannedCandidate {
            content_sha256: Some("sha-fixed".into()),
            ..candidate
        };
        assert_eq!(
            candidate_file_status(
                &changed,
                true,
                Some(&entry),
                None,
                LibrarySyncFileStatus::Pending
            ),
            LibrarySyncFileStatus::Pending
        );

        // A remembered account-full or request rejection shows its reason too, also after a
        // restart, where the run has not answered it again (f-20261209-10).
        for (code, status) in [
            (
                LibraryRejectionCode::AccountStorageLimit,
                LibrarySyncFileStatus::StorageFull,
            ),
            (
                LibraryRejectionCode::AccountFileLimit,
                LibrarySyncFileStatus::LibraryFull,
            ),
            (
                LibraryRejectionCode::NameInvalid,
                LibrarySyncFileStatus::Rejected,
            ),
        ] {
            let remembered = SyncEntry {
                last_rejection: Some(FileRejection {
                    content_sha256: "sha-bad".into(),
                    code,
                    game_number: None,
                    problem: None,
                    header: None,
                    request: Some(RejectedRequest {
                        name: "Bad".into(),
                        kind: LibraryFileKind::Games,
                    }),
                    account_listing: Some("listing".into()),
                }),
                ..entry.clone()
            };
            assert_eq!(
                candidate_file_status(
                    &changed.clone(),
                    true,
                    Some(&remembered),
                    None,
                    LibrarySyncFileStatus::Synced
                ),
                LibrarySyncFileStatus::Synced,
                "other bytes are not the rejected upload"
            );
            let same = ScannedCandidate {
                content_sha256: Some("sha-bad".into()),
                ..changed.clone()
            };
            assert_eq!(
                candidate_file_status(
                    &same,
                    true,
                    Some(&remembered),
                    None,
                    LibrarySyncFileStatus::Synced
                ),
                status
            );
        }

        // An earlier Studio uploaded new files without a game: that refusal is not shown.
        let new_file = ScannedCandidate {
            content_sha256: Some("sha-bad".into()),
            without_games: true,
            ..changed
        };
        assert_eq!(
            candidate_file_status(
                &new_file,
                true,
                Some(&entry),
                None,
                LibrarySyncFileStatus::Synced
            ),
            LibrarySyncFileStatus::NoGamesYet
        );
    }

    /// f-20261209-10: a create the website refused because the account is full is not sent
    /// again by the automatic runs the remote check starts, only after the account changed or on
    /// "Sync now", and a "Sync now" retry is spent once the run answered every file.
    #[tokio::test]
    async fn account_full_rejection_is_not_resent_by_automatic_runs() {
        const OTHER_DEVICE_ID: &str = "77777777-7777-4777-8777-777777777777";
        let server = MockServerState::new("acct-1");
        server.enforce_file_limit.store(2, Ordering::SeqCst);
        mock_remote_write(
            &server,
            OTHER_DEVICE_ID,
            "Other device",
            LibraryFileKind::Games,
            Some(LibrarySource::File),
            b"1. e4 c5 *\n",
        );
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(30);
        cfg.remote_check_interval = Duration::from_millis(30);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[
                ("A_Fits.pgn", b"1. e4 e5 *\n"),
                ("B_Full.pgn", b"1. d4 d5 *\n"),
                ("C_Full.pgn", b"1. c4 c5 *\n"),
            ],
            cfg,
        )
        .await;
        let status_of = status_named;
        let puts_named = |name: &str| puts_named(&server, name);
        let full = Some(LibrarySyncFileStatus::LibraryFull);

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        // The first run sends B (refused) and skips C behind the full account; the next
        // automatic run sends C once, which is refused too.
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            status_of(s, "A_Fits") == Some(LibrarySyncFileStatus::Synced)
                && status_of(s, "B_Full") == full
                && status_of(s, "C_Full") == full
                && puts_named("C_Full") == 1
        })
        .await;

        // Several automatic runs, each started by the remote check, send nothing again and keep
        // the reason on the rows.
        wait_for_lists(&harness, &server, 4).await;
        let snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(
            puts_named("B_Full"),
            1,
            "an automatic run resent the refused file"
        );
        assert_eq!(
            puts_named("C_Full"),
            1,
            "an automatic run resent the refused file"
        );
        assert_eq!(status_of(&snap, "B_Full"), full);
        assert_eq!(status_of(&snap, "C_Full"), full);
        assert!(matches!(
            snap.state,
            LibrarySyncState::Attention { count: 2 }
        ));

        // "Sync now" tries B once more and skips C behind the full account; the automatic runs
        // after it send neither again.
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |_| {
            puts_named("B_Full") == 2
        })
        .await;
        wait_for_lists(&harness, &server, 4).await;
        assert_eq!(
            puts_named("B_Full"),
            2,
            "an automatic run after Sync now resent B"
        );
        assert_eq!(
            puts_named("C_Full"),
            1,
            "an automatic run after Sync now resent C"
        );

        // A "Sync now" whose run stops before the website answered B (busy past every in-run
        // retry) keeps its retry for one automatic run, and no more.
        server
            .fail_next_put_503_count
            .store(MAX_TRANSIENT_RETRIES + 1, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let expected_b = 2 + MAX_TRANSIENT_RETRIES as usize + 2;
        wait_for_state(&harness.owner, &harness.workspace, |_| {
            puts_named("B_Full") >= expected_b
        })
        .await;
        wait_for_lists(&harness, &server, 4).await;
        assert_eq!(puts_named("B_Full"), expected_b);
        assert_eq!(puts_named("C_Full"), 1);

        // Another device removes its file: the account changed, so both are sent once more; B
        // fits, C is refused again and then left alone.
        server.files.lock().unwrap().remove(OTHER_DEVICE_ID);
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            status_of(s, "B_Full") == Some(LibrarySyncFileStatus::Synced)
                && puts_named("C_Full") == 2
        })
        .await;
        wait_for_lists(&harness, &server, 4).await;
        assert_eq!(puts_named("B_Full"), expected_b + 1);
        assert_eq!(puts_named("C_Full"), 2);
        let snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(status_of(&snap, "C_Full"), full);
        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_new_file_waits_quietly_for_its_first_game() {
        let server = MockServerState::new("acct-1");
        *server.reject_invalid_pgn_name.lock().unwrap() = Some("Endgames".into());
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Endgames.pgn", b"*"), ("Alpha.pgn", ALPHA_PGN)]).await;
        let waiting = turn_on_synced(&b).await;
        assert_eq!(
            status_named(&waiting, "Endgames"),
            Some(LibrarySyncFileStatus::NoGamesYet)
        );
        assert!(waiting.files.iter().all(|file| file.selected));
        let lists = server.list_count.load(Ordering::SeqCst);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && server.list_count.load(Ordering::SeqCst) > lists
        })
        .await;
        assert_eq!(puts_named(&server, "Endgames"), 0);

        // The first game uploads it by itself, and what the website refuses then is shown.
        edit_while_syncing(
            &b.workspace_dir.join("Endgames.pgn"),
            b"[Event \"E\"]\n\n1. e5 *\n",
        )
        .await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        assert_eq!(puts_named(&server, "Endgames"), 1);
        *server.reject_invalid_pgn_name.lock().unwrap() = None;
        edit_while_syncing(&b.workspace_dir.join("Endgames.pgn"), BETA_PGN).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            status_named(s, "Endgames") == Some(LibrarySyncFileStatus::Synced)
        })
        .await;
        b.owner.shutdown().await;
    }

    /// f-20261209-10: a name the website refused is not sent again until the file is renamed.
    #[tokio::test]
    async fn name_rejection_is_not_resent_until_the_file_is_renamed() {
        let server = MockServerState::new("acct-1");
        *server.reject_name_invalid_name.lock().unwrap() = Some("Refused".into());
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(30);
        cfg.remote_check_interval = Duration::from_millis(30);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Refused.pgn", b"1. e4 e5 *\n")],
            cfg,
        )
        .await;
        let status_of = status_named;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            status_of(s, "Refused") == Some(LibrarySyncFileStatus::Rejected)
        })
        .await;
        wait_for_lists(&harness, &server, 4).await;
        assert_eq!(
            puts_named(&server, "Refused"),
            1,
            "an automatic run resent the name"
        );

        change_while_syncing(&harness, || {
            std::fs::rename(
                harness.workspace_dir.join("Refused.pgn"),
                harness.workspace_dir.join("Accepted.pgn"),
            )
        })
        .await;
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            status_of(s, "Accepted") == Some(LibrarySyncFileStatus::Synced)
        })
        .await;
        assert_eq!(puts_named(&server, "Accepted"), 1);
        assert_eq!(puts_named(&server, "Refused"), 1);
        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn rejection_422_and_account_file_limit_behave_per_spec() {
        let server = MockServerState::new("acct-1");
        server.enforce_file_limit.store(1, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[
                ("A_First.pgn", b"1. e4 e5 *\n"),
                (
                    "B_Bad.pgn",
                    "[White \"A\"]\n[Black \"B\"]\n\n1. d4 d5 *\n\n[White \"Müller\"]\n[Black \"Beck\"]\n[Event \"Club\"]\n[Date \"2026.10.12\"]\n[Round \"3\"]\n\n1. e4 e5 *\n"
                        .as_bytes(),
                ),
                ("C_Full1.pgn", b"1. c4 c5 *\n"),
                ("D_Full2.pgn", b"1. Nf3 Nf6 *\n"),
            ],
            fast_config(),
        )
        .await;
        *server.reject_invalid_pgn_name.lock().unwrap() = Some("B_Bad".into());

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            matches!(s.state, LibrarySyncState::Attention { count: 3 })
        })
        .await;
        // C_Full1 hit account_file_limit -> D_Full2 was NOT attempted in the same run (only 3 PUTs).
        assert_eq!(server.put_count.load(Ordering::SeqCst), 3);
        let status_of = |name: &str| {
            snap.files
                .iter()
                .find(|f| f.name == name)
                .unwrap()
                .status
                .clone()
        };
        assert_eq!(status_of("A_First"), LibrarySyncFileStatus::Synced);
        let bad_status = LibrarySyncFileStatus::InvalidPgn {
            game_number: Some(2),
            problem: Some(LibrarySyncGameProblem::IllegalMove),
            header: Some(LibrarySyncGameHeader {
                white: Some("Müller".into()),
                black: Some("Beck".into()),
                event: Some("Club".into()),
                date: Some("2026.10.12".into()),
                round: Some("3".into()),
            }),
        };
        assert_eq!(status_of("B_Bad"), bad_status);
        // The header and reason survive a restart with the memoised rejection.
        let stored = stored_state(&harness.state_dir);
        assert!(stored
            .entries
            .values()
            .filter_map(|entry| entry.last_rejection.as_ref())
            .any(|rejection| rejection.file_status() == bad_status));
        assert_eq!(status_of("C_Full1"), LibrarySyncFileStatus::LibraryFull);
        assert_eq!(status_of("D_Full2"), LibrarySyncFileStatus::LibraryFull);

        // Free space on server and press "Sync now": C_Full1 and D_Full2 are retried (not
        // memoised), and B_Bad is retried too because the website may accept it now.
        server.enforce_file_limit.store(10, Ordering::SeqCst);
        let puts_before = server.put_count.load(Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let snap2 = wait_for_state(&harness.owner, &harness.workspace, |s| {
            matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst) - puts_before, 3);
        assert_eq!(
            snap2
                .files
                .iter()
                .find(|f| f.name == "B_Bad")
                .unwrap()
                .status,
            bad_status
        );

        // The retry belongs to that one "Sync now": the automatic run a deselection starts skips
        // the still-rejected B_Bad again and still shows its memoised header and reason.
        let puts_before_deselect = server.put_count.load(Ordering::SeqCst);
        let lists_before_deselect = server.list_count.load(Ordering::SeqCst);
        let d_handle = snap2
            .files
            .iter()
            .find(|f| f.name == "D_Full2")
            .unwrap()
            .handle
            .clone();
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), d_handle, false)
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            server.list_count.load(Ordering::SeqCst) > lists_before_deselect
                && s.files
                    .iter()
                    .any(|f| f.name == "D_Full2" && f.status == LibrarySyncFileStatus::NotSelected)
                && s.files
                    .iter()
                    .any(|f| f.name == "B_Bad" && f.status == bad_status)
                && matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        assert_eq!(
            server.put_count.load(Ordering::SeqCst),
            puts_before_deselect
        );

        // A "Sync now" whose run stops before B_Bad is answered (the website stays busy past
        // every in-run retry) keeps its retry: the automatic backoff run uploads B_Bad once.
        let puts_before_busy = server.put_count.load(Ordering::SeqCst);
        server
            .fail_next_put_503_count
            .store(MAX_TRANSIENT_RETRIES + 1, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let expected_puts = puts_before_busy + MAX_TRANSIENT_RETRIES + 2;
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            server.put_count.load(Ordering::SeqCst) >= expected_puts
                && matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), expected_puts);

        // A "Sync now" whose run answers B_Bad (422) and then stops on a later busy file does
        // not upload B_Bad again in the automatic backoff runs that follow.
        let puts_named = |name: &str| puts_named(&server, name);
        edit_while_syncing(&harness.workspace_dir.join("C_Full1.pgn"), b"1. c4 e5 *\n").await;
        *server.busy_put_name.lock().unwrap() = Some("C_Full1".into());
        let bad_puts_before = puts_named("B_Bad");
        let busy_puts_before = puts_named("C_Full1");
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let attempts_per_run = MAX_TRANSIENT_RETRIES as usize + 1;
        wait_for_state(&harness.owner, &harness.workspace, |_| {
            puts_named("C_Full1") >= busy_puts_before + 2 * attempts_per_run
        })
        .await;
        assert_eq!(puts_named("B_Bad"), bad_puts_before + 1);
        *server.busy_put_name.lock().unwrap() = None;
        assert_eq!(
            snap2
                .files
                .iter()
                .find(|f| f.name == "C_Full1")
                .unwrap()
                .status,
            LibrarySyncFileStatus::Synced
        );
        assert_eq!(
            snap2
                .files
                .iter()
                .find(|f| f.name == "D_Full2")
                .unwrap()
                .status,
            LibrarySyncFileStatus::Synced
        );

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn set_file_selected_deletes_at_once_and_reselect_uploads_again_and_lost_create_deletes()
    {
        let server = MockServerState::new("acct-1");
        server
            .fail_next_put_with_lost_answer
            .store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        // The retry backoff never expires during the test, so the ServerError state after the
        // lost answer holds until the deselection below.
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            WorkerConfig {
                backoff_base: HELD_OPEN,
                backoff_max: HELD_OPEN,
                ..fast_config()
            },
        )
        .await;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        // First create answer was lost (500), even though the server stored the file.
        let err_snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        assert_eq!(server.files.lock().unwrap().len(), 1);
        let file_handle = err_snap.files[0].handle.clone();

        // Deselecting immediately deletes the server file because the entry was persisted before PUT.
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), file_handle.clone(), false)
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files[0].status == LibrarySyncFileStatus::NotSelected
        })
        .await;
        assert!(server.files.lock().unwrap().is_empty());

        // Reselecting uploads it again.
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), file_handle, true)
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files[0].status == LibrarySyncFileStatus::Synced
        })
        .await;
        assert_eq!(server.files.lock().unwrap().len(), 1);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn turn_off_keep_returns_candidate_files_and_other_folder_and_removing_semantics() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Another workspace sees OtherFolder while mode is On.
        let other_snap = harness
            .owner
            .snapshot(harness.other_workspace.clone())
            .await
            .unwrap();
        assert_eq!(other_snap.state, LibrarySyncState::OtherFolder);

        // A folder move must leave the files of this Library in place, also while another is shown.
        let other = harness.other_workspace.clone();
        assert_eq!(
            harness.folder_switch.libraries_in_use(Some(other.clone())),
            [other.clone(), harness.workspace.clone()]
        );

        // Turn off with Keep returns the candidate files immediately.
        let keep_snap = harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Keep)
            .await
            .unwrap();
        assert_eq!(keep_snap.state, LibrarySyncState::Off);
        assert_eq!(
            harness.folder_switch.libraries_in_use(Some(other.clone())),
            [other]
        );
        assert_eq!(keep_snap.files.len(), 1);
        assert_eq!(keep_snap.files[0].name, "Alpha");

        // Turn back on, then turn off with Remove from another workspace -> Removing is reported
        // for every workspace, pauses on error, survives restart, and finishes.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        server.fail_all_500.store(true, Ordering::SeqCst);
        let rem_snap = harness
            .owner
            .turn_off(
                harness.other_workspace.clone(),
                LibrarySyncTurnOffMode::Remove,
            )
            .await
            .unwrap();
        assert!(matches!(rem_snap.state, LibrarySyncState::Removing { .. }));

        wait_for_state(&harness.owner, &harness.other_workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;

        // Simulate restart: shut down worker, reload persisted Removing state into a fresh worker,
        // restore server, and verify removal completes.
        harness.owner.shutdown().await;
        let persisted = stored_state(&harness.state_dir);
        assert_eq!(persisted.mode, SyncMode::Removing);
        server.fail_all_500.store(false, Ordering::SeqCst);

        let restarted = LibrarySyncOwner::start(
            Arc::clone(&harness.state_dir),
            persisted,
            harness.authority.clone(),
            Arc::new(Mutex::new(())),
            Arc::clone(&harness.database_repository),
            crate::pgn::PgnRepository::default(),
            Arc::new(crate::SearchCache::default()),
            test_database_root(),
            harness.folder_switch.clone(),
            Arc::clone(&harness.account),
            Arc::new(|_| {}),
            fast_config(),
        );
        wait_for_state(&restarted, &harness.other_workspace, |s| {
            s.state == LibrarySyncState::Off
        })
        .await;
        assert!(server.files.lock().unwrap().is_empty());
        assert_eq!(stored_state(&harness.state_dir).mode, SyncMode::Off);
        restarted.shutdown().await;
    }

    #[tokio::test]
    async fn delete_404_is_success_and_remove_mode_clears_state() {
        let server = MockServerState::new("acct-1");
        server.fail_delete_404.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let harness = build_harness(&origin, SyncState::off(), true).await;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap();
        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Off
        })
        .await;
        assert_eq!(snap.state, LibrarySyncState::Off);
        assert!(server.delete_count.load(Ordering::SeqCst) >= 1);
        assert_eq!(stored_state(&harness.state_dir).mode, SyncMode::Off);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn unsupported_server_and_second_401_and_list_bound_and_other_account() {
        let server = MockServerState::new("acct-1");
        server.fail_all_403_forbidden.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Unavailable
        })
        .await;

        server.fail_all_403_forbidden.store(false, Ordering::SeqCst);
        server.force_always_401.store(true, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::SignInNeeded
        })
        .await;

        // Connect notification resumes a SignInNeeded worker.
        server.force_always_401.store(false, Ordering::SeqCst);
        server.list_oversized.store(true, Ordering::SeqCst);
        harness
            .owner
            .sender
            .try_send(WorkerMessage::AccountConnected)
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;

        // Normal sync binds acct-1, then another account sees Off and uploads nothing.
        server.list_oversized.store(false, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        let puts_before = server.put_count.load(Ordering::SeqCst);
        *server.account_id.lock().unwrap() = "acct-2".into();
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Off
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn disconnect_during_retry_wait_stays_paused_as_sign_in_needed() {
        let server = MockServerState::new("acct-1");
        server.fail_next_put_503_count.store(1, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(30);
        cfg.retry_after_cap = Some(Duration::from_secs(10));
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        // Wait until the first PUT (503) has entered the retry wait.
        wait_for_count(&server.put_count, "first PUT never arrived", |n| n >= 1).await;
        let lists_at_disconnect = server.list_count.load(Ordering::SeqCst);
        harness
            .account
            .get()
            .unwrap()
            .disconnect_for_test()
            .await
            .unwrap();
        harness.owner.notify_account_disconnected();

        // On a slow machine the retry ends before this message arrives: the run starts again, finds
        // no account and reports SignInNeeded, and the disconnect reports it a second time. The
        // worker handles messages in order, so once it has refused this one, which reports nothing,
        // both are counted.
        let other_folder = FileWorkspaceHandle::new(PathRef {
            id: "nonexistent-workspace".to_owned(),
        });
        assert_eq!(
            harness.owner.get_remote(other_folder, vec![]).await.err(),
            Some(LibrarySyncError::NotActive)
        );
        let disconnected_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(disconnected_snap.state, LibrarySyncState::SignInNeeded);
        let rev_at_disconnect = disconnected_snap.revision;

        // Edit the file on disk and wait more than two scan intervals: if the disconnect did not
        // stay paused, the periodic scan would observe the changed fingerprint and start a run.
        std::fs::write(
            harness.workspace_dir.join("Alpha.pgn"),
            b"[Event \"Edited\"]\n\n1. d4 d5 *\n",
        )
        .unwrap();
        tokio::time::sleep(Duration::from_millis(120)).await;
        let after_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(after_snap.state, LibrarySyncState::SignInNeeded);
        assert_eq!(after_snap.revision, rev_at_disconnect);
        assert_eq!(
            server.list_count.load(Ordering::SeqCst),
            lists_at_disconnect
        );

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn off_state_unavailable_folder_reports_folder_unavailable() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;

        let invalid = FileWorkspaceHandle::new(PathRef {
            id: "nonexistent-workspace".to_owned(),
        });
        let snap = harness.owner.snapshot(invalid).await.unwrap();
        assert_eq!(snap.state, LibrarySyncState::FolderUnavailable);
        assert!(snap.files.is_empty());

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn stale_epoch_and_non_uuid_ids_are_refused_before_http() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        let account = harness.account.get().unwrap();
        let (epoch, _) = account.library_list().await.expect("expected listed");

        // Non-UUID studio_file_id is refused before HTTP for both PUT and DELETE.
        let puts_before = server.put_count.load(Ordering::SeqCst);
        let deletes_before = server.delete_count.load(Ordering::SeqCst);
        assert_eq!(
            account
                .library_put(
                    epoch,
                    "../evil".into(),
                    "Alpha".into(),
                    LibraryFileKind::Games,
                    LibrarySource::File,
                    b"1. e4 *".to_vec(),
                    LibraryPrecondition::Create,
                )
                .await,
            Err(LibraryRequestError::Account(AccountError::InvalidRequest))
        );
        assert_eq!(
            account.library_delete(epoch, "../evil".into()).await,
            Err(LibraryRequestError::Account(AccountError::InvalidRequest))
        );
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), deletes_before);

        // Stale epoch refused before HTTP for both PUT and DELETE.
        account.disconnect_for_test().await.unwrap();
        let valid_id = "11111111-1111-4111-8111-111111111111";
        assert_eq!(
            account
                .library_put(
                    epoch,
                    valid_id.into(),
                    "Alpha".into(),
                    LibraryFileKind::Games,
                    LibrarySource::File,
                    b"1. e4 *".to_vec(),
                    LibraryPrecondition::Create,
                )
                .await,
            Err(LibraryRequestError::AccountChanged)
        );
        assert_eq!(
            account.library_delete(epoch, valid_id.into()).await,
            Err(LibraryRequestError::AccountChanged)
        );
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), deletes_before);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn offline_backoff_retries_immediately_on_sync_now_and_shutdown_cancels_wait() {
        let server = MockServerState::new("acct-1");
        server.fail_all_500.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            WorkerConfig {
                scan_interval: Duration::from_secs(300),
                backoff_base: Duration::from_secs(300),
                backoff_max: Duration::from_secs(300),
                ..fast_config()
            },
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;

        // Immediate retry on trigger even while inside a 300s backoff.
        server.fail_all_500.store(false, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Trigger another 300s backoff and verify shutdown cancels immediately.
        server.fail_all_500.store(true, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;

        // Cancellation is proven against the 300 s backoff, not against a tight budget that a
        // loaded machine could exceed.
        let started = Instant::now();
        harness.owner.shutdown().await;
        assert!(started.elapsed() < HANG_GUARD);
    }

    #[tokio::test]
    async fn removed_file_during_same_interval_sync_now_is_deleted_by_later_periodic_scans() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        // Long enough that no periodic scan lands between the removal and `sync_now` below,
        // even when the test task is descheduled for a while.
        cfg.scan_interval = Duration::from_secs(1);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        // Remove the file immediately (well within one scan_interval of the last complete scan)
        // and trigger `sync_now`. That run stores the new empty fingerprint without incrementing
        // `missed_scans` yet; later periodic scans must still run and delete the server file.
        remove_while_syncing(&harness, &harness.workspace_dir.join("Alpha.pgn")).await;
        let lists_before = server.list_count.load(Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_count(
            &server.list_count,
            "sync_now never listed the server",
            |n| n > lists_before,
        )
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);

        // Without any further disk change, subsequent periodic scans count both misses and delete it.
        wait_for_count(
            &server.delete_count,
            "removed file whose first absence happened during an intra-interval run was never deleted",
            |n| n >= 1,
        )
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert!(server.files.lock().unwrap().is_empty());

        harness.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn entry_at_threshold_waits_through_incomplete_scans_then_deletes_when_complete() {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        let missing_id = "44444444-4444-4444-8444-444444444444";
        server.files.lock().unwrap().insert(
            missing_id.into(),
            StudioLibraryFile {
                studio_file_id: missing_id.into(),
                name: "Gone".into(),
                kind: LibraryFileKind::Games,
                version: 1,
                content_sha256: Some("abc".into()),
                source: None,
            },
        );
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(50);
        let harness =
            build_harness_with_config(&origin, SyncState::off(), true, &[], cfg.clone()).await;

        // Create an unreadable subdirectory so scans are incomplete initially.
        let blocked_dir = harness.workspace_dir.join("blocked");
        std::fs::create_dir_all(&blocked_dir).unwrap();
        std::fs::set_permissions(&blocked_dir, std::fs::Permissions::from_mode(0o000)).unwrap();

        // Persist a state whose entry is already at ABSENCE_DELETE_THRESHOLD and restart the worker.
        harness.owner.shutdown().await;
        let mut persisted = SyncState {
            version: crate::library_sync::state::STATE_VERSION,
            account_id: Some("acct-1".into()),
            mode: SyncMode::On,
            workspace: Some(harness.workspace.clone()),
            databases_root: None,
            pending_removals: Default::default(),
            entries: Default::default(),
            pending_deselected_locators: Vec::new(),
            pending_selected_locators: Vec::new(),
            remembered_deselections: Vec::new(),
            kept: None,
        };
        persisted.entries.insert(
            missing_id.into(),
            SyncEntry {
                last_content_sha256: Some("abc".into()),
                missed_scans: ABSENCE_DELETE_THRESHOLD,
                ..SyncEntry::new(SyncSource::File, vec![OsString::from("Gone.pgn")], true)
            },
        );
        persisted.save(&harness.state_dir).unwrap();

        let owner = LibrarySyncOwner::start(
            Arc::clone(&harness.state_dir),
            persisted,
            harness.authority.clone(),
            Arc::new(Mutex::new(())),
            Arc::clone(&harness.database_repository),
            crate::pgn::PgnRepository::default(),
            Arc::new(crate::SearchCache::default()),
            test_database_root(),
            harness.folder_switch.clone(),
            Arc::clone(&harness.account),
            Arc::new(|_| {}),
            cfg,
        );
        // A folder move is told of the synced Library before the worker's first run.
        assert_eq!(
            harness.folder_switch.libraries_in_use(None),
            std::slice::from_ref(&harness.workspace)
        );

        // Startup run completes its incomplete scan: must NOT delete, and subsequent incomplete
        // periodic scans must NOT keep listing the server every interval.
        wait_for_count(
            &server.list_count,
            "startup run never listed the server",
            |n| n >= 1,
        )
        .await;
        tokio::time::sleep(Duration::from_millis(130)).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(
            server.list_count.load(Ordering::SeqCst),
            1,
            "incomplete periodic scans must not list the server for absence alone"
        );

        // Restore directory readability: next complete periodic scan runs and deletes the file
        // even though the file fingerprint (empty) did not change.
        std::fs::set_permissions(&blocked_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        wait_for_count(
            &server.delete_count,
            "entry already at threshold was not deleted once scans became complete",
            |n| n >= 1,
        )
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert!(server.files.lock().unwrap().is_empty());

        owner.shutdown().await;
    }

    #[tokio::test]
    async fn oversized_file_is_never_uploaded_and_reported_as_too_large_while_other_files_sync() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let big_bytes = vec![b' '; (crate::library_sync::wire::LIBRARY_MAX_BYTES + 1) as usize];

        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Big.pgn", &big_bytes), ("Small.pgn", ALPHA_PGN)],
            fast_config(),
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        let big = snap.files.iter().find(|f| f.name == "Big").unwrap();
        let small = snap.files.iter().find(|f| f.name == "Small").unwrap();
        assert_eq!(big.status, LibrarySyncFileStatus::TooLarge);
        assert_eq!(small.status, LibrarySyncFileStatus::Synced);

        harness.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn set_file_selected_before_first_list_toggles_both_ways_and_preserves_state_on_write_failure(
    ) {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        server.fail_all_500.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.backoff_base = Duration::from_secs(60);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)],
            cfg,
        )
        .await;

        let turn_on_snap = harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let alpha_handle = turn_on_snap
            .files
            .iter()
            .find(|f| f.name == "Alpha")
            .unwrap()
            .handle
            .clone();
        let beta_handle = turn_on_snap
            .files
            .iter()
            .find(|f| f.name == "Beta")
            .unwrap()
            .handle
            .clone();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        // First list failed -> no entries minted yet.
        assert!(stored_state(&harness.state_dir).entries.is_empty());

        // Deselect Alpha before first list, then reselect, then deselect again.
        let s1 = harness
            .owner
            .set_file_selected(harness.workspace.clone(), alpha_handle.clone(), false)
            .await
            .unwrap();
        assert!(
            !s1.files
                .iter()
                .find(|f| f.name == "Alpha")
                .unwrap()
                .selected
        );
        let s2 = harness
            .owner
            .set_file_selected(harness.workspace.clone(), alpha_handle.clone(), true)
            .await
            .unwrap();
        assert!(
            s2.files
                .iter()
                .find(|f| f.name == "Alpha")
                .unwrap()
                .selected
        );
        let s3 = harness
            .owner
            .set_file_selected(harness.workspace.clone(), alpha_handle.clone(), false)
            .await
            .unwrap();
        assert!(
            !s3.files
                .iter()
                .find(|f| f.name == "Alpha")
                .unwrap()
                .selected
        );

        // Failed persist_state in BOTH directions must leave in-memory state unchanged:
        // (1) Alpha: deselected -> selected fails; Alpha stays deselected.
        // (2) Beta: selected -> deselected fails; Beta stays selected in snapshot and is uploaded.
        std::fs::set_permissions(
            harness.state_dir.path(),
            std::fs::Permissions::from_mode(0o500),
        )
        .unwrap();
        let err_select = harness
            .owner
            .set_file_selected(harness.workspace.clone(), alpha_handle, true)
            .await
            .unwrap_err();
        let err_deselect = harness
            .owner
            .set_file_selected(harness.workspace.clone(), beta_handle, false)
            .await
            .unwrap_err();
        std::fs::set_permissions(
            harness.state_dir.path(),
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        assert_eq!(err_select, LibrarySyncError::LocalStorage);
        assert_eq!(err_deselect, LibrarySyncError::LocalStorage);

        let after_failed_writes = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert!(
            !after_failed_writes
                .files
                .iter()
                .find(|f| f.name == "Alpha")
                .unwrap()
                .selected
        );
        assert!(
            after_failed_writes
                .files
                .iter()
                .find(|f| f.name == "Beta")
                .unwrap()
                .selected
        );

        // Unblock server: first list succeeds; Alpha is NOT uploaded, Beta IS uploaded.
        server.fail_all_500.store(false, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let final_snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        let alpha_final = final_snap.files.iter().find(|f| f.name == "Alpha").unwrap();
        let beta_final = final_snap.files.iter().find(|f| f.name == "Beta").unwrap();
        assert!(!alpha_final.selected);
        assert_eq!(alpha_final.status, LibrarySyncFileStatus::NotSelected);
        assert!(beta_final.selected);
        assert_eq!(beta_final.status, LibrarySyncFileStatus::Synced);

        harness.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn failed_persist_state_enters_local_error_at_rejection_clear_and_delete_prune() {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        *server.reject_invalid_pgn_name.lock().unwrap() = Some("Alpha".into());
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_secs(300);
        // The retry after a failed save waits, so each step sees what that save left behind.
        cfg.backoff_base = Duration::from_secs(300);
        cfg.backoff_max = Duration::from_secs(300);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg.clone(),
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;

        // The refusal was an answer: no upload is open.
        let refused = stored_state(&harness.state_dir);
        let entry = refused.entries.values().next().unwrap();
        assert!(entry.last_rejection.is_some());
        assert_eq!(entry.sent, None);

        // 1. Rejection-clear site: edit file so it retries, allow upload, and make state_dir
        // unwritable inside `mock_put` (after the pre-PUT state write succeeded) so the
        // rejection-clear `persist_state` fails and enters LocalError with the old file on disk.
        edit_while_syncing(
            &harness.workspace_dir.join("Alpha.pgn"),
            b"[Event \"Fixed\"]\n\n1. e4 c5 *\n",
        )
        .await;
        *server.reject_invalid_pgn_name.lock().unwrap() = None;
        let state_dir_for_put = harness.state_dir.path().to_path_buf();
        *server.on_put_success.lock().unwrap() = Some(Box::new(move || {
            std::fs::set_permissions(&state_dir_for_put, std::fs::Permissions::from_mode(0o500))
                .unwrap();
        }));
        let puts_before = server.put_count.load(Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::LocalError
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before + 1);
        std::fs::set_permissions(
            harness.state_dir.path(),
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        let unsaved = stored_state(&harness.state_dir);
        let entry = unsaved.entries.values().next().unwrap();
        assert!(entry.last_rejection.is_some() && entry.sent.is_some());
        // The website stored the upload, but neither its answer nor the cleared rejection could be
        // saved. The next run still knows both, saves them and sends nothing.
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before + 1);
        let settled = stored_state(&harness.state_dir);
        let entry = settled.entries.values().next().unwrap();
        assert_eq!(entry.last_rejection, None);
        assert!(entry.base.is_some());

        // Editing the file again uploads it and saves the answer.
        edit_while_syncing(
            &harness.workspace_dir.join("Alpha.pgn"),
            b"[Event \"Fixed 2\"]\n\n1. d4 d5 *\n",
        )
        .await;
        let puts_before_second = server.put_count.load(Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && server.put_count.load(Ordering::SeqCst) > puts_before_second
        })
        .await;
        assert_eq!(
            server.put_count.load(Ordering::SeqCst),
            puts_before_second + 1
        );
        assert!(stored_state(&harness.state_dir)
            .entries
            .values()
            .next()
            .unwrap()
            .last_rejection
            .is_none());

        // 2. Delete-prune site: restart with missed_scans already at threshold and make state_dir
        // unwritable inside `mock_delete` (after the pre-DELETE state write succeeded).
        let entry_id = stored_state(&harness.state_dir)
            .entries
            .keys()
            .next()
            .unwrap()
            .clone();
        remove_while_syncing(&harness, &harness.workspace_dir.join("Alpha.pgn")).await;
        harness.owner.shutdown().await;
        let mut persisted = stored_state(&harness.state_dir);
        persisted.entries.get_mut(&entry_id).unwrap().missed_scans = ABSENCE_DELETE_THRESHOLD;
        persisted.save(&harness.state_dir).unwrap();

        let state_dir_for_del = harness.state_dir.path().to_path_buf();
        *server.on_delete_success.lock().unwrap() = Some(Box::new(move || {
            std::fs::set_permissions(&state_dir_for_del, std::fs::Permissions::from_mode(0o500))
                .unwrap();
        }));
        let deletes_before = server.delete_count.load(Ordering::SeqCst);
        let owner = LibrarySyncOwner::start(
            Arc::clone(&harness.state_dir),
            persisted,
            harness.authority.clone(),
            Arc::new(Mutex::new(())),
            Arc::clone(&harness.database_repository),
            crate::pgn::PgnRepository::default(),
            Arc::new(crate::SearchCache::default()),
            test_database_root(),
            harness.folder_switch.clone(),
            Arc::clone(&harness.account),
            Arc::new(|_| {}),
            cfg,
        );
        wait_for_state(&owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::LocalError
        })
        .await;
        assert_eq!(
            server.delete_count.load(Ordering::SeqCst),
            deletes_before + 1
        );
        std::fs::set_permissions(
            harness.state_dir.path(),
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        assert!(stored_state(&harness.state_dir)
            .entries
            .contains_key(&entry_id));

        // The row was deleted, also when that could not be saved: one that another device creates
        // again stays, and the next run saves the removal.
        server.files.lock().unwrap().insert(
            entry_id.clone(),
            StudioLibraryFile {
                studio_file_id: entry_id.clone(),
                name: "Alpha".into(),
                kind: LibraryFileKind::Games,
                version: 3,
                content_sha256: Some("sha".into()),
                source: None,
            },
        );
        owner.sync_now(harness.workspace.clone()).await.unwrap();
        wait_for_state(&owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(
            server.delete_count.load(Ordering::SeqCst),
            deletes_before + 1
        );
        assert!(!stored_state(&harness.state_dir)
            .entries
            .contains_key(&entry_id));
        owner.shutdown().await;
    }

    #[tokio::test]
    async fn backoff_is_kept_while_file_is_absent_and_deletes_after_recovery() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(35);
        // Far longer than the 200 ms observation window below, so a descheduled test task cannot
        // see the backoff expire there; the recovery wait still exercises the expiry itself.
        cfg.backoff_base = Duration::from_secs(3);
        cfg.backoff_max = Duration::from_secs(3);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        // Remove the file while the server is failing with 500: the first run after removal
        // stores the new empty fingerprint and enters backoff. Subsequent periodic scans during
        // the backoff window must NOT override backoff or hit the server.
        server.fail_all_500.store(true, Ordering::SeqCst);
        remove_while_syncing(&harness, &harness.workspace_dir.join("Alpha.pgn")).await;
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        let lists_at_error = server.list_count.load(Ordering::SeqCst);

        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            server.list_count.load(Ordering::SeqCst),
            lists_at_error,
            "periodic scan must not override backoff while a file is absent"
        );

        // Recover the server; once backoff elapses the worker retries and deletes the file.
        server.fail_all_500.store(false, Ordering::SeqCst);
        wait_for_count(
            &server.delete_count,
            "recovered worker never deleted the file",
            |n| n >= 1,
        )
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn turn_on_other_folder_does_not_inherit_absence() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        cfg.backoff_base = Duration::from_millis(250);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;

        std::fs::write(
            harness._temp.path().join("other-library").join("Beta.pgn"),
            BETA_PGN,
        )
        .unwrap();
        let workspace2 = harness.other_workspace.clone();

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Remove Alpha in folder 1 and trigger a run so folder 1 has an unmatched entry.
        let lists_before_absence = server.list_count.load(Ordering::SeqCst);
        remove_while_syncing(&harness, &harness.workspace_dir.join("Alpha.pgn")).await;
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_count(
            &server.list_count,
            "sync_now never listed the server",
            |n| n > lists_before_absence,
        )
        .await;

        // Turn sync on for folder 2: once folder 2 is synced, periodic scans must not list again.
        harness
            .owner
            .turn_on(workspace2.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &workspace2, |s| {
            s.state == LibrarySyncState::Synced && server.put_count.load(Ordering::SeqCst) == 2
        })
        .await;
        let lists_after_ws2 = server.list_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(220)).await;
        assert_eq!(
            server.list_count.load(Ordering::SeqCst),
            lists_after_ws2,
            "folder 2 must not inherit unmatched absence from folder 1"
        );

        harness.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn periodic_scan_recovers_from_folder_unavailable_without_file_change() {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        cfg.backoff_base = Duration::from_secs(60);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Make the folder unreadable so periodic_scan_check publishes FolderUnavailable.
        std::fs::set_permissions(
            &harness.workspace_dir,
            std::fs::Permissions::from_mode(0o000),
        )
        .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::FolderUnavailable
        })
        .await;

        // Restore permissions with nothing changed: periodic scan must recover to Synced.
        std::fs::set_permissions(
            &harness.workspace_dir,
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        harness.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn pending_deselection_survives_incomplete_first_scan() {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        server.fail_all_500.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_secs(300);
        cfg.backoff_base = Duration::from_secs(60);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;

        let sub_dir = harness.workspace_dir.join("sub");
        std::fs::create_dir(&sub_dir).unwrap();
        std::fs::write(sub_dir.join("Hidden.pgn"), BETA_PGN).unwrap();

        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let hidden_handle = off_snap
            .files
            .iter()
            .find(|f| f.name == "Hidden")
            .unwrap()
            .handle
            .clone();

        // Turn on with Hidden deselected while the server is returning 500 so entries are not
        // minted yet and the deselection remains in the pending sets.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![hidden_handle])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;

        // Make `sub` unreadable during the first successful run (incomplete scan omits Hidden).
        std::fs::set_permissions(&sub_dir, std::fs::Permissions::from_mode(0o000)).unwrap();
        server.fail_all_500.store(false, Ordering::SeqCst);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        // Make `sub` readable again and sync: Hidden must be minted deselected and never uploaded.
        std::fs::set_permissions(&sub_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let final_snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.files.iter().any(|f| f.name == "Hidden")
        })
        .await;
        assert_eq!(
            server.put_count.load(Ordering::SeqCst),
            1,
            "file deselected at turn-on inside an unreadable folder must not be uploaded later"
        );
        let hidden = final_snap
            .files
            .iter()
            .find(|f| f.name == "Hidden")
            .unwrap();
        assert!(!hidden.selected);
        assert_eq!(hidden.status, LibrarySyncFileStatus::NotSelected);

        harness.owner.shutdown().await;
    }

    #[test]
    fn resolve_account_connected_keeps_last_known_on_busy_and_storage() {
        assert!(resolve_account_connected(Ok(true), false));
        assert!(!resolve_account_connected(Ok(false), true));
        assert!(resolve_account_connected(Err(AccountError::Busy), true));
        assert!(!resolve_account_connected(Err(AccountError::Busy), false));
        assert!(resolve_account_connected(Err(AccountError::Storage), true));
        assert!(!resolve_account_connected(
            Err(AccountError::Storage),
            false
        ));
        assert!(!resolve_account_connected(
            Err(AccountError::NotConnected),
            true
        ));
    }

    #[tokio::test]
    async fn turn_off_remove_while_off_returns_not_active() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;

        let err = harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap_err();
        assert_eq!(err, LibrarySyncError::NotActive);

        let snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert!(!snap.active);
        assert_eq!(snap.state, LibrarySyncState::Off);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn turn_off_remove_when_account_mismatches_returns_not_active() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;

        harness
            .owner
            .turn_on(harness.workspace.clone(), Vec::new())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        *server.account_id.lock().unwrap() = "acct-2".into();
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let off_snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Off
        })
        .await;
        assert!(!off_snap.active);

        let err = harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap_err();
        assert_eq!(err, LibrarySyncError::NotActive);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn snapshot_active_flag_covers_every_snapshot_kind() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;

        // Off snapshot (normal and folderUnavailable) reports active == false.
        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert!(!off_snap.active);
        assert_eq!(off_snap.state, LibrarySyncState::Off);

        let invalid = FileWorkspaceHandle::new(PathRef {
            id: "missing-workspace".to_owned(),
        });
        let off_missing = harness.owner.snapshot(invalid).await.unwrap();
        assert!(!off_missing.active);
        assert_eq!(off_missing.state, LibrarySyncState::FolderUnavailable);

        // Turn on -> synced snapshot and otherFolder snapshot both report active == true.
        harness
            .owner
            .turn_on(harness.workspace.clone(), Vec::new())
            .await
            .unwrap();
        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert!(synced.active);

        let other = harness
            .owner
            .snapshot(harness.other_workspace.clone())
            .await
            .unwrap();
        assert!(other.active);
        assert_eq!(other.state, LibrarySyncState::OtherFolder);

        // Removing mode reports active == true until finished.
        server.fail_all_500.store(true, Ordering::SeqCst);
        let removing = harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap();
        assert!(removing.active);
        assert!(matches!(removing.state, LibrarySyncState::Removing { .. }));

        // Keep turns sync off and reports active == false.
        let kept = harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Keep)
            .await
            .unwrap();
        assert!(!kept.active);
        assert_eq!(kept.state, LibrarySyncState::Off);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn deselecting_queued_file_while_first_put_is_in_flight_interrupts_stale_plan() {
        let server = MockServerState::new("acct-1");
        let (entered_rx, release_tx) = hold_next(&server.block_next_put);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)],
            fast_config(),
        )
        .await;

        let turn_on_snap = harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let beta_handle = turn_on_snap
            .files
            .iter()
            .find(|f| f.name == "Beta")
            .unwrap()
            .handle
            .clone();

        // Wait until the first PUT (Alpha) is in flight on the server.
        entered_rx.await.expect("first PUT should enter server");

        // The click is answered while Alpha's PUT is still blocked.
        let unticked = during_request(harness.owner.set_file_selected(
            harness.workspace.clone(),
            beta_handle,
            false,
        ))
        .await
        .unwrap();
        assert_eq!(
            status_named(&unticked, "Beta"),
            Some(LibrarySyncFileStatus::NotSelected)
        );

        let _ = release_tx.send(());

        // The interrupted run immediately triggers a fresh run (list_count >= 2) that plans from
        // the updated state and settles at Synced without ever uploading Beta.
        let final_snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced && server.list_count.load(Ordering::SeqCst) >= 2
        })
        .await;

        let puts = server.recorded_puts.lock().unwrap().clone();
        assert_eq!(
            puts.len(),
            1,
            "expected only Alpha to be uploaded: {puts:?}"
        );
        let uploaded_name =
            extract_multipart_part(&puts[0].body, "name").and_then(|b| String::from_utf8(b).ok());
        assert_eq!(uploaded_name.as_deref(), Some("Alpha"));

        let beta = final_snap.files.iter().find(|f| f.name == "Beta").unwrap();
        assert!(!beta.selected);
        assert_eq!(beta.status, LibrarySyncFileStatus::NotSelected);
        // The answer to the held upload was recorded, so nothing is asked or sent again for it.
        let state = stored_state(&harness.state_dir);
        let alpha = &state.entries[&puts[0].studio_file_id];
        assert_eq!(alpha.base.as_ref().map(|base| base.server_version), Some(1));
        assert_eq!(alpha.sent, None);

        harness.owner.shutdown().await;
    }

    /// A command sent while the server holds a request must be answered before the release.
    async fn during_request<T>(command: impl Future<Output = T>) -> T {
        tokio::time::timeout(HANG_GUARD, command)
            .await
            .expect("the command waited for the running request")
    }

    /// One synced-to-be device whose first PUT the server holds until the sender fires.
    async fn device_with_held_put(
        server: &Arc<MockServerState>,
        files: &[(&str, &[u8])],
    ) -> (TestHarness, oneshot::Sender<()>) {
        let (entered_rx, release_tx) = hold_next(&server.block_next_put);
        let origin = start_mock_server(Arc::clone(server)).await;
        let harness =
            build_harness_with_config(&origin, SyncState::off(), true, files, fast_config()).await;
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        entered_rx.await.expect("first PUT should enter server");
        (harness, release_tx)
    }

    #[tokio::test]
    async fn turning_sync_off_during_an_upload_is_done_at_once_and_stays_off() {
        for (lost_answer, refused) in [(false, false), (true, false), (false, true)] {
            let server = MockServerState::new("acct-1");
            server
                .fail_next_put_with_lost_answer
                .store(lost_answer, Ordering::SeqCst);
            if refused {
                *server.reject_invalid_pgn_name.lock().unwrap() = Some("Alpha".into());
            }
            let (harness, release) =
                device_with_held_put(&server, &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)])
                    .await;

            turn_off_while_held(&harness, release).await;
            assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

            let kept = stored_state(&harness.state_dir).kept.unwrap();
            let id = server.recorded_puts.lock().unwrap()[0]
                .studio_file_id
                .clone();
            let entry = &kept.entries[&id];
            assert_eq!(entry.base.is_some(), !lost_answer && !refused);
            assert_eq!(entry.sent.is_some(), lost_answer);
            assert_eq!(entry.last_rejection.is_some(), refused);
            harness.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn removing_the_copies_during_an_upload_also_removes_the_held_one() {
        let server = MockServerState::new("acct-1");
        let (harness, release) =
            device_with_held_put(&server, &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)])
                .await;
        let removing = during_request(
            harness
                .owner
                .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Remove),
        )
        .await
        .unwrap();
        assert!(matches!(removing.state, LibrarySyncState::Removing { .. }));
        release.send(()).unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Off
        })
        .await;
        assert!(server.files.lock().unwrap().is_empty());
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_file_unticked_during_its_own_upload_is_removed_from_the_website() {
        let server = MockServerState::new("acct-1");
        let (harness, release) = device_with_held_put(&server, &[("Alpha.pgn", ALPHA_PGN)]).await;
        let shown = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let unticked = during_request(harness.owner.set_file_selected(
            harness.workspace.clone(),
            shown.files[0].handle.clone(),
            false,
        ))
        .await
        .unwrap();
        assert!(!unticked.files[0].selected);
        release.send(()).unwrap();
        wait_for_count(&server.delete_count, "the copy was never removed", |n| {
            n == 1
        })
        .await;
        let done = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(done.files[0].status, LibrarySyncFileStatus::NotSelected);
        assert!(server.files.lock().unwrap().is_empty());

        // Ticked and unticked again: a tick during the removal brings the copy back.
        let file = done.files[0].handle.clone();
        let select = |selected| {
            harness
                .owner
                .set_file_selected(harness.workspace.clone(), file.clone(), selected)
        };
        select(true).await.unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files[0].status == LibrarySyncFileStatus::Synced
        })
        .await;
        let (entered_rx, release_tx) = hold_next(&server.block_next_delete);
        select(false).await.unwrap();
        entered_rx.await.unwrap();
        during_request(select(true)).await.unwrap();
        release_tx.send(()).unwrap();
        wait_for_count(&server.put_count, "the copy never came back", |n| n == 3).await;
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.files.lock().unwrap().len(), 1);
        let state = stored_state(&harness.state_dir);
        let entry = state.entries.values().next().unwrap();
        assert!(entry.base.is_some() && !entry.removed_by_deselect);

        // Unticked, and sync turned off during the removal: it is remembered as done.
        let (entered, release) = hold_next(&server.block_next_delete);
        select(false).await.unwrap();
        entered.await.unwrap();
        turn_off_while_held(&harness, release).await;
        let kept = stored_state(&harness.state_dir).kept.unwrap();
        let entry = kept.entries.values().next().unwrap();
        assert!(entry.base.is_none() && entry.removed_by_deselect);
        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_file_unticked_while_its_upload_waits_for_a_retry_is_not_sent_again() {
        let server = MockServerState::new("acct-1");
        server.fail_next_put_503_count.store(1, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.retry_after_cap = Some(Duration::from_secs(10));
        let files: &[(&str, &[u8])] = &[("Alpha.pgn", ALPHA_PGN)];
        let harness = build_harness_with_config(&origin, SyncState::off(), true, files, cfg).await;
        let shown = harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_count(&server.put_count, "first PUT never arrived", |n| n == 1).await;
        let file = shown.files[0].handle.clone();
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), file, false)
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        harness.owner.shutdown().await;
    }

    /// Makes the server hold the next request `gate` belongs to: the first receiver tells that it
    /// arrived, the sender lets it go on.
    fn hold_next(gate: &RequestGate) -> (oneshot::Receiver<()>, oneshot::Sender<()>) {
        let (entered_tx, entered_rx) = oneshot::channel();
        let (release_tx, release_rx) = oneshot::channel();
        *gate.lock().unwrap() = Some((entered_tx, release_rx));
        (entered_rx, release_tx)
    }

    /// Turns sync off while a request is held, lets the request go on, and checks that nothing is
    /// published over "Off".
    async fn turn_off_while_held(harness: &TestHarness, release: oneshot::Sender<()>) {
        let off = during_request(
            harness
                .owner
                .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Keep),
        )
        .await
        .unwrap();
        assert_eq!(off.state, LibrarySyncState::Off);
        release.send(()).unwrap();
        // Time for the answer to arrive.
        tokio::time::sleep(Duration::from_millis(200)).await;
        let after = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(after.state, LibrarySyncState::Off);
        assert_eq!(after.revision, off.revision);
    }

    #[tokio::test]
    async fn turning_sync_off_during_a_list_a_download_or_a_removal_ends_the_run() {
        // The first list: nothing is uploaded after it.
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (entered, release) = hold_next(&server.block_next_list);
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        a.owner.turn_on(a.workspace.clone(), vec![]).await.unwrap();
        entered.await.unwrap();
        turn_off_while_held(&a, release).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 0);

        // The removal of the copies: the second one stays.
        std::fs::write(a.workspace_dir.join("Beta.pgn"), BETA_PGN).unwrap();
        turn_on_synced(&a).await;
        let (entered, release) = hold_next(&server.block_next_delete);
        a.owner
            .turn_off(a.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap();
        entered.await.unwrap();
        turn_off_while_held(&a, release).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert_eq!(server.files.lock().unwrap().len(), 1);
        a.owner.shutdown().await;

        // A download: no file is written.
        let b = device(&origin, &[]).await;
        let listed = turn_on_synced(&b).await;
        let (entered, release) = hold_next(&server.block_next_content);
        b.owner
            .get_remote(b.workspace.clone(), vec![listed.remote_files[0].id.clone()])
            .await
            .unwrap();
        entered.await.unwrap();
        turn_off_while_held(&b, release).await;
        assert_eq!(std::fs::read_dir(&b.workspace_dir).unwrap().count(), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn turn_on_second_folder_while_first_put_is_in_flight_drops_old_folder_actions() {
        let server = MockServerState::new("acct-1");
        let (entered_rx, release_tx) = hold_next(&server.block_next_put);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)],
            fast_config(),
        )
        .await;
        std::fs::write(
            harness._temp.path().join("other-library").join("Gamma.pgn"),
            b"[Event \"G\"]\n\n1. c4 c5 *\n",
        )
        .unwrap();

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        entered_rx.await.expect("first PUT should enter server");

        during_request(
            harness
                .owner
                .turn_on(harness.other_workspace.clone(), vec![]),
        )
        .await
        .unwrap();
        let _ = release_tx.send(());

        let other_snap = wait_for_state(&harness.owner, &harness.other_workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files
                    .iter()
                    .any(|f| f.name == "Gamma" && f.status == LibrarySyncFileStatus::Synced)
        })
        .await;
        assert_eq!(other_snap.files.len(), 1);

        let uploaded_names: Vec<String> = server
            .recorded_puts
            .lock()
            .unwrap()
            .iter()
            .filter_map(|p| {
                extract_multipart_part(&p.body, "name").and_then(|b| String::from_utf8(b).ok())
            })
            .collect();
        assert_eq!(
            uploaded_names,
            vec!["Alpha".to_owned(), "Gamma".to_owned()],
            "old folder's remaining Beta file must never be uploaded after TurnOn for another folder"
        );

        harness.owner.shutdown().await;
    }

    #[test]
    fn project_active_snapshot_omits_files_in_removing_mode_and_keeps_them_when_on() {
        let ws = FileWorkspaceHandle::new(PathRef {
            id: "ws-1".to_owned(),
        });
        let file = LibrarySyncFile {
            handle: LibrarySyncHandle::File(FileWorkspaceHandle::new(PathRef {
                id: "file-1".to_owned(),
            })),
            name: "Alpha".to_owned(),
            folder_label: String::new(),
            selected: true,
            status: LibrarySyncFileStatus::Synced,
        };

        let paused_removing = project_active_snapshot(
            SyncMode::Removing,
            Some(&ws),
            ws.clone(),
            4,
            true,
            LibrarySyncState::Offline,
            vec![file.clone()],
            Vec::new(),
        );
        assert!(paused_removing.active);
        assert_eq!(paused_removing.state, LibrarySyncState::Offline);
        assert!(paused_removing.files.is_empty());

        let active_on = project_active_snapshot(
            SyncMode::On,
            Some(&ws),
            ws.clone(),
            5,
            true,
            LibrarySyncState::Offline,
            vec![file],
            Vec::new(),
        );
        assert!(active_on.active);
        assert_eq!(active_on.state, LibrarySyncState::Offline);
        assert_eq!(active_on.files.len(), 1);
        assert_eq!(active_on.files[0].name, "Alpha");
    }

    fn activate_test_db_root(harness: &TestHarness) {
        activate_db_root_at(harness, &harness.db_dir);
    }

    fn activate_db_root_at(harness: &TestHarness, directory: &std::path::Path) {
        use crate::infra::path_authority::DatabaseRootHandle;
        harness
            .authority
            .with_mut(|pa| {
                let grant = pa
                    .grant_dialog_operations(
                        directory,
                        "Databases",
                        PathClass::BoundedDialogGrant,
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseMutate,
                        ],
                        Duration::from_secs(60),
                        1,
                    )
                    .unwrap();
                let committed = pa
                    .promote_dialog(
                        &grant,
                        PathClass::PersistentCustomRoot,
                        "Databases",
                        vec![
                            PathOperation::DatabaseRead,
                            PathOperation::DatabaseCreate,
                            PathOperation::DatabaseExport,
                            PathOperation::DatabaseMutate,
                        ],
                    )
                    .unwrap();
                let root = DatabaseRootHandle::new(committed.id);
                pa.set_active_database_root(&root).unwrap();
            })
            .unwrap();
    }

    fn seed_test_db(
        path: &std::path::Path,
        title: Option<&str>,
        declared_game_count: Option<&str>,
        actual_games: usize,
    ) {
        use diesel::{
            connection::SimpleConnection, sql_query, sql_types::Text, Connection, RunQueryDsl,
            SqliteConnection,
        };
        let mut conn = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
        // A running worker may be reading the file while it is written.
        conn.batch_execute("PRAGMA busy_timeout = 10000;").unwrap();
        conn.batch_execute(include_str!("../db/create.sql"))
            .unwrap();
        sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Version', ?)")
            .bind::<diesel::sql_types::Text, _>(crate::db::TEST_DATABASE_VERSION)
            .execute(&mut conn)
            .unwrap();
        sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Description', '')")
            .execute(&mut conn)
            .unwrap();
        if let Some(t) = title {
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('Title', ?)")
                .bind::<Text, _>(t)
                .execute(&mut conn)
                .unwrap();
        }
        if let Some(gc) = declared_game_count {
            sql_query("INSERT OR REPLACE INTO Info (Name, Value) VALUES ('GameCount', ?)")
                .bind::<Text, _>(gc)
                .execute(&mut conn)
                .unwrap();
        }
        if actual_games > 0 {
            conn.batch_execute("BEGIN IMMEDIATE;").unwrap();
            for i in 0..actual_games {
                sql_query(
                    "INSERT INTO Games (EventID, SiteID, Date, Round, WhiteID, BlackID, WhiteMaterial, BlackMaterial, Result, Moves, PlyCount) \
                     VALUES (0, 0, '2026.01.01', ?, 0, 0, 0, 0, '*', X'', 0)",
                )
                .bind::<Text, _>((i + 1).to_string())
                .execute(&mut conn)
                .unwrap();
            }
            conn.batch_execute("COMMIT;").unwrap();
        }
    }

    fn read_db_journal_mode(path: &std::path::Path) -> String {
        use diesel::{
            sql_query, sql_types::Text, Connection, QueryableByName, RunQueryDsl, SqliteConnection,
        };
        #[derive(QueryableByName)]
        struct ModeRow {
            #[diesel(sql_type = Text)]
            journal_mode: String,
        }
        let mut conn = SqliteConnection::establish(path.to_str().unwrap()).unwrap();
        sql_query("PRAGMA journal_mode;")
            .get_result::<ModeRow>(&mut conn)
            .unwrap()
            .journal_mode
    }

    #[tokio::test]
    async fn database_off_mode_over_cap_defaults_unselected_and_keep_restores_unchecked() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        activate_test_db_root(&harness);
        seed_test_db(
            &harness.db_dir.join("mega.db3"),
            Some("Mega"),
            Some("5001"),
            0,
        );

        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(off_snap.state, LibrarySyncState::Off);
        let mega = off_snap.files.iter().find(|f| f.name == "Mega").unwrap();
        assert!(matches!(mega.handle, LibrarySyncHandle::Database(_)));
        assert!(!mega.selected);
        assert_eq!(mega.status, LibrarySyncFileStatus::TooManyGames);

        // Turn on leaving Mega unchecked (included in deselected) -> no Attention.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![mega.handle.clone()])
            .await
            .unwrap();
        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        let mega_on = synced.files.iter().find(|f| f.name == "Mega").unwrap();
        assert!(!mega_on.selected);
        assert_eq!(mega_on.status, LibrarySyncFileStatus::TooManyGames);

        // Turn off (Keep) -> Mega returns to unchecked TooManyGames in Off mode.
        let keep_snap = harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Keep)
            .await
            .unwrap();
        assert_eq!(keep_snap.state, LibrarySyncState::Off);
        let mega_keep = keep_snap.files.iter().find(|f| f.name == "Mega").unwrap();
        assert!(!mega_keep.selected);
        assert_eq!(mega_keep.status, LibrarySyncFileStatus::TooManyGames);

        // Turn on with Mega explicitly checked (omitted from deselected) -> selected + Attention.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let attn = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        let mega_checked = attn.files.iter().find(|f| f.name == "Mega").unwrap();
        assert!(mega_checked.selected);
        assert_eq!(mega_checked.status, LibrarySyncFileStatus::TooManyGames);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_on_mode_unselected_in_cap_is_not_exported_until_reselected() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;
        activate_test_db_root(&harness);
        let db_path = harness.db_dir.join("personal.db3");
        seed_test_db(&db_path, Some("Personal"), Some("2"), 2);
        assert_eq!(
            read_db_journal_mode(&db_path).to_ascii_lowercase(),
            "delete"
        );

        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let db_file = off_snap
            .files
            .iter()
            .find(|f| f.name == "Personal")
            .unwrap();
        assert!(db_file.selected);

        // Deselect at TurnOn; let sync settle and periodic scans run.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![db_file.handle.clone()])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        tokio::time::sleep(Duration::from_millis(120)).await;

        // Journal mode stays `delete` -> export (which opens a WAL pooled connection via
        // `DatabaseRepository::connection`) never ran while unselected.
        assert_eq!(
            read_db_journal_mode(&db_path).to_ascii_lowercase(),
            "delete"
        );
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        // Re-select -> exports (switching DB to WAL) and uploads as kind=games.
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), db_file.handle.clone(), true)
            .await
            .unwrap();
        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files
                    .iter()
                    .any(|f| f.name == "Personal" && f.status == LibrarySyncFileStatus::Synced)
        })
        .await;
        assert!(synced
            .files
            .iter()
            .any(|f| f.name == "Personal" && f.selected));
        assert_eq!(read_db_journal_mode(&db_path).to_ascii_lowercase(), "wal");
        assert_eq!(server.put_count.load(Ordering::SeqCst), 2);
        {
            let uploaded = server.files.lock().unwrap();
            assert!(uploaded
                .values()
                .any(|f| f.name == "Personal" && f.kind == LibraryFileKind::Games));
        }

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_new_over_cap_while_on_defaults_unselected_and_empty_never_synced() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        activate_test_db_root(&harness);

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Drop a new over-cap DB and an empty DB while sync is already On.
        seed_test_db(
            &harness.db_dir.join("mega_later.db3"),
            Some("Mega Later"),
            Some("5001"),
            0,
        );
        seed_test_db(
            &harness.db_dir.join("empty.db3"),
            Some("Empty DB"),
            Some("0"),
            0,
        );
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();

        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| f.name == "Mega Later")
                && s.files.iter().any(|f| f.name == "Empty DB")
        })
        .await;
        let mega = snap.files.iter().find(|f| f.name == "Mega Later").unwrap();
        assert!(!mega.selected);
        assert_eq!(mega.status, LibrarySyncFileStatus::TooManyGames);

        let empty = snap.files.iter().find(|f| f.name == "Empty DB").unwrap();
        assert!(!empty.selected);
        assert_eq!(empty.status, LibrarySyncFileStatus::Empty);

        // Selecting an empty DB keeps it Empty (never Synced) and raises Attention.
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), empty.handle.clone(), true)
            .await
            .unwrap();
        let attn = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        let empty_selected = attn.files.iter().find(|f| f.name == "Empty DB").unwrap();
        assert!(empty_selected.selected);
        assert_eq!(empty_selected.status, LibrarySyncFileStatus::Empty);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_150_games_exported_as_games_hashed_and_uploaded() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        activate_test_db_root(&harness);
        seed_test_db(
            &harness.db_dir.join("personal150.db3"),
            Some("Club Games"),
            Some("150"),
            150,
        );

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files
                    .iter()
                    .any(|f| f.name == "Club Games" && f.status == LibrarySyncFileStatus::Synced)
        })
        .await;
        assert!(snap
            .files
            .iter()
            .any(|f| f.name == "Club Games" && matches!(f.handle, LibrarySyncHandle::Database(_))));

        let puts = server.recorded_puts.lock().unwrap().clone();
        let db_put = puts
            .iter()
            .find(|p| {
                extract_multipart_part(&p.body, "name")
                    .and_then(|b| String::from_utf8(b).ok())
                    .as_deref()
                    == Some("Club Games")
            })
            .expect("expected PUT for Club Games");
        let kind =
            extract_multipart_part(&db_put.body, "kind").and_then(|b| String::from_utf8(b).ok());
        assert_eq!(kind.as_deref(), Some("games"));
        let pgn = String::from_utf8(extract_multipart_part(&db_put.body, "file").unwrap()).unwrap();
        assert_eq!(pgn.matches("[Round \"").count(), 150);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_scan_time_invalid_fen_is_invalid_pgn_never_synced_or_unreadable() {
        use diesel::{
            connection::SimpleConnection, sql_query, Connection, RunQueryDsl, SqliteConnection,
        };

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        activate_test_db_root(&harness);
        let bad_path = harness.db_dir.join("bad_fen.db3");
        seed_test_db(&bad_path, Some("Broken FEN"), Some("1"), 0);
        {
            let mut conn = SqliteConnection::establish(bad_path.to_str().unwrap()).unwrap();
            conn.batch_execute("BEGIN IMMEDIATE;").unwrap();
            sql_query(
                "INSERT INTO Games (EventID, SiteID, Date, Round, WhiteID, BlackID, WhiteMaterial, BlackMaterial, Result, FEN, Moves, PlyCount) \
                 VALUES (0, 0, '2026.01.01', '1', 0, 0, 0, 0, '*', 'not-a-valid-fen', X'', 0)",
            )
            .execute(&mut conn)
            .unwrap();
            conn.batch_execute("COMMIT;").unwrap();
        }

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let attn = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        let broken = attn.files.iter().find(|f| f.name == "Broken FEN").unwrap();
        assert_eq!(broken.status, LibrarySyncFileStatus::local_invalid_pgn());

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_busy_during_scan_stays_pending_then_uploads_at_same_revision_after_clear() {
        use crate::{
            db::resolve_database,
            infra::path_authority::PathOperation,
            library_sync::scan::{scan_workspace_blocking, ScanReadPolicy},
        };

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(50);
        cfg.backoff_base = Duration::from_secs(60);
        cfg.backoff_max = Duration::from_secs(60);
        let db_repo = Arc::new(DatabaseRepository::with_pool_connection_timeout(
            Duration::from_millis(100),
        ));
        let harness = build_harness_with_config_and_db_repo(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
            db_repo,
        )
        .await;
        activate_test_db_root(&harness);
        let db_path = harness.db_dir.join("busy_scan.db3");
        seed_test_db(&db_path, Some("Busy DB"), Some("2"), 2);

        // Exhaust the read-write pool before turn_on. That leaves read_cheap_database_info
        // (SqliteMode::ReadOnly) Eligible with Title "Busy DB" and Some(revision), while
        // export_database_pgn_bounded (repository.connection()) hits pool timeout -> Deferred.
        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let db_handle = off_snap
            .files
            .iter()
            .find_map(|f| match &f.handle {
                LibrarySyncHandle::Database(h) if f.name == "Busy DB" => Some(h.clone()),
                _ => None,
            })
            .expect("Busy DB handle in off snapshot");
        let target = resolve_database(
            &harness.authority,
            &db_handle,
            PathOperation::DatabaseExport,
        )
        .unwrap();
        let held_connections = harness
            .database_repository
            .hold_all_connections_for_test(&target)
            .unwrap();

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        let pending = wait_for_state(&harness.owner, &harness.workspace, |s| {
            server.put_count.load(Ordering::SeqCst) >= 1
                && s.files.iter().any(|f| {
                    matches!(f.handle, LibrarySyncHandle::Database(_))
                        && f.status == LibrarySyncFileStatus::Pending
                })
        })
        .await;
        assert_ne!(
            pending.state,
            LibrarySyncState::Synced,
            "overall must not be Synced while a selected database is deferred"
        );
        let busy_row = pending
            .files
            .iter()
            .find(|f| matches!(f.handle, LibrarySyncHandle::Database(_)))
            .unwrap();
        assert_eq!(busy_row.name, "Busy DB");
        assert_eq!(busy_row.status, LibrarySyncFileStatus::Pending);
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .all(|e| e.source != SyncSource::Database),
            "deferred database must stay unmatched without persisting an entry while held"
        );

        // Verify the deferred scan candidate already carries Title "Busy DB" and Some(revision).
        let pending_scan = scan_workspace_blocking(
            &harness.authority,
            &Mutex::new(()),
            &harness.workspace,
            &harness.database_repository,
            true,
            ScanReadPolicy::SelectedOrDefault {
                entries: &std::collections::BTreeMap::new(),
                pending_deselected_handles: &HashSet::new(),
                pending_deselected_locators: &HashSet::new(),
            },
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        let pending_db = pending_scan
            .candidates
            .iter()
            .find(|c| c.source == crate::library_sync::state::SyncSource::Database)
            .unwrap();
        assert_eq!(pending_db.name, "Busy DB");
        assert!(
            pending_db.revision.is_some(),
            "pending database candidate must already carry revision"
        );
        assert!(pending_db.deferred);
        let pending_revision = pending_db.revision.clone();

        // Release pool connections without modifying the database (exact same revision R).
        // Periodic scan detects `deferred` cleared in CandidateFingerprint and re-runs
        // execute_sync_run.
        drop(held_connections);

        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files
                    .iter()
                    .any(|f| f.name == "Busy DB" && f.status == LibrarySyncFileStatus::Synced)
        })
        .await;
        assert_eq!(synced.state, LibrarySyncState::Synced);
        assert_eq!(server.put_count.load(Ordering::SeqCst), 2);
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .any(|e| e.source == SyncSource::Database && e.selected),
            "in-cap busy database must mint selected:true once eligible"
        );

        // Confirm the database revision did not change across the unblocked upload.
        let synced_scan = scan_workspace_blocking(
            &harness.authority,
            &Mutex::new(()),
            &harness.workspace,
            &harness.database_repository,
            true,
            ScanReadPolicy::CheapInfoOnly,
            &HashMap::new(),
            &CancellationToken::new(),
        )
        .unwrap();
        let synced_db = synced_scan
            .candidates
            .iter()
            .find(|c| c.source == crate::library_sync::state::SyncSource::Database)
            .unwrap();
        assert_eq!(synced_db.name, "Busy DB");
        assert_eq!(synced_db.revision, pending_revision);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_busy_inside_put_stays_pending_with_backoff_then_uploads() {
        let server = MockServerState::new("acct-1");
        let (entered_rx, release_tx) = hold_next(&server.block_next_put);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.backoff_base = Duration::from_millis(200);
        cfg.backoff_max = Duration::from_millis(400);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;
        activate_test_db_root(&harness);
        let db_path = harness.db_dir.join("busy_put.db3");
        seed_test_db(&db_path, Some("Put Busy DB"), Some("2"), 2);
        let canonical_db_path = db_path.canonicalize().unwrap_or_else(|_| db_path.clone());

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        // Wait until Alpha.pgn's PUT enters the mock server (scan already hashed Put Busy DB).
        entered_rx.await.unwrap();

        // Insert a repository tombstone so Put Busy DB's export open inside put_target hits
        // Error::Conflict -> BoundedDatabaseExport::Deferred -> PutStepOutcome::Pending.
        harness
            .database_repository
            .insert_tombstone_for_test(canonical_db_path.clone());
        let _ = release_tx.send(());

        let pending = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.files
                .iter()
                .any(|f| f.name == "Alpha" && f.status == LibrarySyncFileStatus::Synced)
                && s.files
                    .iter()
                    .any(|f| f.name == "Put Busy DB" && f.status == LibrarySyncFileStatus::Pending)
                && matches!(s.state, LibrarySyncState::Syncing { done: 1, total: 2 })
        })
        .await;
        assert_ne!(pending.state, LibrarySyncState::Synced);

        // Remove tombstone -> backoff run uploads Put Busy DB and settles at Synced.
        harness
            .database_repository
            .remove_tombstone_for_test(&canonical_db_path);

        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert!(synced
            .files
            .iter()
            .any(|f| f.name == "Put Busy DB" && f.status == LibrarySyncFileStatus::Synced));

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn set_file_selected_on_gate_failing_db_before_first_list_survives_minting() {
        let server = MockServerState::new("acct-1");
        // Fail the initial list so no entries are minted yet when set_file_selected runs.
        server.fail_all_500.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;

        let mut cfg = fast_config();
        cfg.backoff_base = Duration::from_secs(60);
        cfg.backoff_max = Duration::from_secs(60);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;
        activate_test_db_root(&harness);
        seed_test_db(
            &harness.db_dir.join("mega.db3"),
            Some("Mega"),
            Some("5001"),
            0,
        );

        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let mega_handle = off_snap
            .files
            .iter()
            .find(|f| f.name == "Mega")
            .unwrap()
            .handle
            .clone();

        // Turn on with Mega deselected; initial list fails with ServerError before entries are minted.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![mega_handle.clone()])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        assert!(
            stored_state(&harness.state_dir).entries.is_empty(),
            "entries must still be empty before the first list succeeds"
        );

        // Restore server and select Mega via set_file_selected before entries are minted.
        server.fail_all_500.store(false, Ordering::SeqCst);
        harness
            .owner
            .set_file_selected(harness.workspace.clone(), mega_handle.clone(), true)
            .await
            .unwrap();

        let attn = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        let mega = attn.files.iter().find(|f| f.name == "Mega").unwrap();
        assert!(mega.selected);
        assert_eq!(mega.status, LibrarySyncFileStatus::TooManyGames);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_migration_wait_error_and_root_listing_failure_isolate_from_pgn_and_prevent_delete(
    ) {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;
        activate_test_db_root(&harness);
        seed_test_db(
            &harness.db_dir.join("personal.db3"),
            Some("Personal"),
            Some("2"),
            2,
        );

        // 1. Off-mode snapshot while Database migration gate is raised (times out): PGN still
        //    succeeds as Off (no FolderUnavailable), DB candidates omitted.
        {
            let _gate = harness
                .folder_switch
                .raise_migration_gate(FolderSwitchKind::Database, HashSet::new());
            let snap = harness
                .owner
                .snapshot(harness.workspace.clone())
                .await
                .unwrap();
            assert_eq!(snap.state, LibrarySyncState::Off);
            assert_eq!(snap.files.len(), 1);
            assert_eq!(snap.files[0].name, "Alpha");
        }

        // 2. Lift gate, turn on -> both Alpha.pgn and Personal.db3 sync cleanly.
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files
                    .iter()
                    .any(|f| f.name == "Personal" && f.status == LibrarySyncFileStatus::Synced)
        })
        .await;
        assert_eq!(server.files.lock().unwrap().len(), 2);

        // 3. Raise Database migration gate while On: PGN is NOT FolderUnavailable, overall is NOT
        //    Synced while selected database entry exists.
        {
            let _gate = harness
                .folder_switch
                .raise_migration_gate(FolderSwitchKind::Database, HashSet::new());
            harness
                .owner
                .sync_now(harness.workspace.clone())
                .await
                .unwrap();
            let snap = wait_for_state(&harness.owner, &harness.workspace, |s| {
                matches!(s.state, LibrarySyncState::Syncing { .. })
            })
            .await;
            assert_ne!(snap.state, LibrarySyncState::FolderUnavailable);
            assert_ne!(snap.state, LibrarySyncState::Synced);
        }

        // 4. Mark unresolved Database journal so active_database_root() fails across > 2 scan
        //    intervals: PGN is NOT FolderUnavailable, Personal is NOT deleted, overall NOT Synced.
        harness
            .authority
            .with_mut(|pa| pa.mark_unresolved_journal(FolderSwitchKind::Database))
            .unwrap();
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(160)).await;
        let after_root_err = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        // An interrupted folder move is waited for, not reported as an unreadable folder.
        assert!(
            matches!(after_root_err.state, LibrarySyncState::Syncing { .. }),
            "{:?}",
            after_root_err.state
        );
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(server.files.lock().unwrap().len(), 2);

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_busy_first_appearance_over_cap_never_persists_selected_then_mints_unselected()
    {
        use crate::{db::resolve_database, library_sync::wire::LIBRARY_MAX_GAMES};

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(50);
        cfg.backoff_base = Duration::from_secs(60);
        cfg.backoff_max = Duration::from_secs(60);
        let db_repo = Arc::new(DatabaseRepository::with_pool_connection_timeout(
            Duration::from_millis(100),
        ));
        let harness = build_harness_with_config_and_db_repo(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
            db_repo,
        )
        .await;
        activate_test_db_root(&harness);
        // Stale GameCount = 10 keeps cheap-info Eligible while 5001 actual rows fail bounded
        // export with TooManyGames once the pool block clears.
        let db_path = harness.db_dir.join("busy_mega.db3");
        seed_test_db(
            &db_path,
            Some("Busy Mega"),
            Some("10"),
            LIBRARY_MAX_GAMES + 1,
        );

        let off_snap = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        let db_handle = off_snap
            .files
            .iter()
            .find_map(|f| match &f.handle {
                LibrarySyncHandle::Database(h) if f.name == "Busy Mega" => Some(h.clone()),
                _ => None,
            })
            .expect("Busy Mega handle in off snapshot");
        let target = resolve_database(
            &harness.authority,
            &db_handle,
            PathOperation::DatabaseExport,
        )
        .unwrap();
        let held_connections = harness
            .database_repository
            .hold_all_connections_for_test(&target)
            .unwrap();

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        let pending = wait_for_state(&harness.owner, &harness.workspace, |s| {
            server.put_count.load(Ordering::SeqCst) >= 1
                && s.files.iter().any(|f| {
                    matches!(f.handle, LibrarySyncHandle::Database(_))
                        && f.status == LibrarySyncFileStatus::Pending
                })
        })
        .await;
        assert_ne!(
            pending.state,
            LibrarySyncState::Synced,
            "overall must not be Synced while an unmatched deferred database is pending"
        );
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .all(|e| e.source != SyncSource::Database),
            "busy first appearance of an over-cap DB must not persist selected:true"
        );

        drop(held_connections);

        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| {
                    f.name == "Busy Mega" && f.status == LibrarySyncFileStatus::TooManyGames
                })
        })
        .await;
        let mega = synced.files.iter().find(|f| f.name == "Busy Mega").unwrap();
        assert!(!mega.selected);
        assert_eq!(mega.status, LibrarySyncFileStatus::TooManyGames);
        assert_eq!(synced.state, LibrarySyncState::Synced);
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .any(|e| e.source == SyncSource::Database && !e.selected),
            "after block clears, minted over-cap entry must be persisted unselected"
        );

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_export_gate_badges_survive_periodic_skip_export_scans() {
        use crate::library_sync::wire::LIBRARY_MAX_GAMES;
        use diesel::{
            connection::SimpleConnection, sql_query, sql_types::Text, Connection, RunQueryDsl,
            SqliteConnection,
        };

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        let harness = build_harness_with_config(&origin, SyncState::off(), true, &[], cfg).await;
        activate_test_db_root(&harness);

        seed_test_db(
            &harness.db_dir.join("stale_empty.db3"),
            Some("Stale Empty"),
            Some("1"),
            0,
        );
        seed_test_db(
            &harness.db_dir.join("stale_overcap.db3"),
            Some("Stale Overcap"),
            Some("10"),
            LIBRARY_MAX_GAMES + 1,
        );
        let large_path = harness.db_dir.join("too_large.db3");
        seed_test_db(&large_path, Some("Too Large DB"), Some("100"), 0);
        {
            let mut conn = SqliteConnection::establish(large_path.to_str().unwrap()).unwrap();
            let big_event = "E".repeat(64 * 1024);
            sql_query("INSERT INTO Events (ID, Name) VALUES (1, ?)")
                .bind::<Text, _>(&big_event)
                .execute(&mut conn)
                .unwrap();
            conn.batch_execute("BEGIN IMMEDIATE;").unwrap();
            for i in 0..100usize {
                sql_query(
                    "INSERT INTO Games (EventID, SiteID, Date, Round, WhiteID, BlackID, WhiteMaterial, BlackMaterial, Result, Moves, PlyCount) \
                     VALUES (1, 0, '2026.01.01', ?, 0, 0, 0, 0, '*', X'', 0)",
                )
                .bind::<Text, _>((i + 1).to_string())
                .execute(&mut conn)
                .unwrap();
            }
            conn.batch_execute("COMMIT;").unwrap();
        }

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let initial = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| f.name == "Too Large DB")
                && s.files.iter().any(|f| f.name == "Stale Overcap")
                && s.files.iter().any(|f| f.name == "Stale Empty")
        })
        .await;
        for (name, expected) in [
            ("Too Large DB", LibrarySyncFileStatus::TooLarge),
            ("Stale Overcap", LibrarySyncFileStatus::TooManyGames),
            ("Stale Empty", LibrarySyncFileStatus::Empty),
        ] {
            let row = initial.files.iter().find(|f| f.name == name).unwrap();
            assert!(!row.selected, "{name} must default-unselect");
            assert_eq!(row.status, expected);
        }

        // Let several periodic_scan_check ticks run while entries have selected=false.
        tokio::time::sleep(Duration::from_millis(160)).await;
        let after_periodic = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(after_periodic.state, LibrarySyncState::Synced);
        for (name, expected) in [
            ("Too Large DB", LibrarySyncFileStatus::TooLarge),
            ("Stale Overcap", LibrarySyncFileStatus::TooManyGames),
            ("Stale Empty", LibrarySyncFileStatus::Empty),
        ] {
            let row = after_periodic
                .files
                .iter()
                .find(|f| f.name == name)
                .unwrap();
            assert!(!row.selected);
            assert_eq!(
                row.status, expected,
                "{name} badge must not flip to NotSelected after skip-export periodic scan"
            );
        }

        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn database_wal_data_revision_bump_triggers_replacement_put_without_main_file_metadata_change(
    ) {
        use crate::db::resolve_database;
        use diesel::connection::SimpleConnection;

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(40);
        let harness = build_harness_with_config(&origin, SyncState::off(), true, &[], cfg).await;
        activate_test_db_root(&harness);

        let db_path = harness.db_dir.join("wal_sync.db3");
        seed_test_db(&db_path, Some("WAL Sync"), Some("1"), 1);

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let synced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files
                    .iter()
                    .any(|f| f.name == "WAL Sync" && f.status == LibrarySyncFileStatus::Synced)
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        let first_put_id = server.recorded_puts.lock().unwrap()[0]
            .studio_file_id
            .clone();

        let db_handle = synced
            .files
            .iter()
            .find_map(|f| match &f.handle {
                LibrarySyncHandle::Database(h) if f.name == "WAL Sync" => Some(h.clone()),
                _ => None,
            })
            .expect("WAL Sync handle");
        let target = resolve_database(
            &harness.authority,
            &db_handle,
            PathOperation::DatabaseMutate,
        )
        .unwrap();
        let token = CancellationToken::new();

        // Checkpoint WAL so baseline main-file length and mtime are settled.
        {
            let mut conn = harness
                .database_repository
                .connection(&target, Some(&token))
                .unwrap();
            conn.batch_execute("PRAGMA wal_checkpoint(TRUNCATE);")
                .unwrap();
        }
        // Let any scan triggered by checkpointing settle without issuing another PUT.
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        let before_probe = target.probe_current().unwrap();

        // Keep a pooled connection open with autocheckpoint disabled so the WAL write mutates
        // Games and Info.DataRevision without changing main-file length or mtime.
        let mut conn = harness
            .database_repository
            .connection(&target, Some(&token))
            .unwrap();
        conn.batch_execute(
            "PRAGMA wal_autocheckpoint = 0;
             INSERT INTO Games (EventID, SiteID, Date, Round, WhiteID, BlackID, WhiteMaterial, BlackMaterial, Result, Moves, PlyCount)
             VALUES (0, 0, '2026.01.02', '2', 0, 0, 0, 0, '*', X'', 0);
             INSERT OR REPLACE INTO Info (Name, Value) VALUES ('DataRevision', '42');",
        )
        .unwrap();

        let after_probe = target.probe_current().unwrap();
        assert_eq!(after_probe.length, before_probe.length);
        assert_eq!(after_probe.modified, before_probe.modified);

        // Next periodic scan must observe the DataRevision bump, re-export, and issue a
        // replacement PUT for the same studio_file_id.
        let replaced = wait_for_state(&harness.owner, &harness.workspace, |s| {
            server.put_count.load(Ordering::SeqCst) >= 2 && s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(replaced.state, LibrarySyncState::Synced);
        assert_eq!(server.put_count.load(Ordering::SeqCst), 2);
        let puts = server.recorded_puts.lock().unwrap().clone();
        assert_eq!(puts.len(), 2);
        assert_eq!(puts[1].studio_file_id, first_put_id);
        assert!(
            puts[1].if_match.is_some(),
            "second PUT must be a replacement with If-Match"
        );

        drop(conn);
        harness.owner.shutdown().await;
    }

    fn database_entries(harness: &TestHarness) -> Vec<SyncEntry> {
        stored_state(&harness.state_dir)
            .entries
            .into_values()
            .filter(|entry| entry.source == SyncSource::Database)
            .collect()
    }

    /// Sync is on and a new database file is there, created but not filled yet.
    async fn harness_with_database_being_filled(
        server: &Arc<MockServerState>,
    ) -> (TestHarness, std::path::PathBuf, LibrarySyncHandle) {
        let origin = start_mock_server(Arc::clone(server)).await;
        let harness = build_harness(&origin, SyncState::off(), true).await;
        activate_test_db_root(&harness);
        let path = harness.db_dir.join("importing.db3");
        std::fs::File::create_new(&path).unwrap();
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        let snapshot = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        let row = snapshot
            .files
            .iter()
            .find(|f| matches!(f.handle, LibrarySyncHandle::Database(_)))
            .expect("the database is listed while it is filled");
        assert_eq!(row.status, LibrarySyncFileStatus::Unreadable);
        assert!(database_entries(&harness).is_empty());
        let handle = row.handle.clone();
        (harness, path, handle)
    }

    /// Syncs until the only database is listed with `status` and nothing is left to do.
    async fn sync_until_database_is(
        harness: &TestHarness,
        status: LibrarySyncFileStatus,
    ) -> LibrarySyncSnapshot {
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| {
                    matches!(f.handle, LibrarySyncHandle::Database(_)) && f.status == status
                })
        })
        .await
    }

    #[tokio::test]
    async fn a_large_database_seen_while_it_is_filled_is_not_ticked_afterwards() {
        let server = MockServerState::new("acct-1");
        let (harness, path, handle) = harness_with_database_being_filled(&server).await;
        seed_test_db(&path, Some("Large"), Some("5001"), 0);
        let filled = sync_until_database_is(&harness, LibrarySyncFileStatus::TooManyGames).await;
        let row = filled.files.iter().find(|f| f.handle == handle).unwrap();
        assert!(!row.selected);
        assert!(!database_entries(&harness)[0].selected);
        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_small_database_seen_while_it_is_filled_uploads_unless_unticked_meanwhile() {
        for unticked in [false, true] {
            let server = MockServerState::new("acct-1");
            let (harness, path, handle) = harness_with_database_being_filled(&server).await;
            let puts = server.put_count.load(Ordering::SeqCst);
            if unticked {
                let lists = server.list_count.load(Ordering::SeqCst);
                harness
                    .owner
                    .set_file_selected(harness.workspace.clone(), handle.clone(), false)
                    .await
                    .unwrap();
                wait_for_count(&server.list_count, "the first run", |n| n > lists).await;
                // The next run starts only after that one, which could not read the database, has
                // ended, and it still knows the choice.
                let lists = server.list_count.load(Ordering::SeqCst);
                harness
                    .owner
                    .sync_now(harness.workspace.clone())
                    .await
                    .unwrap();
                wait_for_count(&server.list_count, "the next run", |n| n > lists).await;
            }
            seed_test_db(&path, Some("Small"), Some("10"), 10);
            let expected = if unticked {
                LibrarySyncFileStatus::NotSelected
            } else {
                LibrarySyncFileStatus::Synced
            };
            sync_until_database_is(&harness, expected).await;
            assert_eq!(database_entries(&harness)[0].selected, !unticked);
            assert_eq!(
                server.put_count.load(Ordering::SeqCst) - puts,
                u32::from(!unticked)
            );
            harness.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn a_synced_database_that_becomes_unreadable_needs_attention() {
        let server = MockServerState::new("acct-1");
        let (harness, path, _) = harness_with_database_being_filled(&server).await;
        seed_test_db(&path, Some("Club"), Some("2"), 2);
        sync_until_database_is(&harness, LibrarySyncFileStatus::Synced).await;
        let moved = path.with_extension("old");
        change_while_syncing(&harness, || std::fs::rename(&path, &moved)).await;
        std::fs::write(&path, b"damaged").unwrap();
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        assert_eq!(database_entries(&harness).len(), 1);
        harness.owner.shutdown().await;
    }

    #[tokio::test]
    async fn deferred_unmatched_database_uncheck_survives_complete_scan_and_mints_unselected() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut cfg = fast_config();
        cfg.scan_interval = Duration::from_millis(50);
        cfg.backoff_base = Duration::from_secs(60);
        cfg.backoff_max = Duration::from_secs(60);
        let harness = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            cfg,
        )
        .await;
        activate_test_db_root(&harness);
        let db_path = harness.db_dir.join("busy_uncheck.db3");
        seed_test_db(&db_path, Some("Busy Uncheck"), Some("2"), 2);
        let canonical_db_path = db_path.canonicalize().unwrap_or_else(|_| db_path.clone());

        // Tombstone the database so read_cheap_database_info defers regardless of whether export
        // is skipped after unchecking.
        harness
            .database_repository
            .insert_tombstone_for_test(canonical_db_path.clone());

        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();

        // 2. Database row is visible, unmatched, Pending, selected=true; overall != Synced.
        let pending = wait_for_state(&harness.owner, &harness.workspace, |s| {
            server.put_count.load(Ordering::SeqCst) >= 1
                && s.files.iter().any(|f| {
                    matches!(f.handle, LibrarySyncHandle::Database(_))
                        && f.status == LibrarySyncFileStatus::Pending
                        && f.selected
                })
        })
        .await;
        assert_ne!(
            pending.state,
            LibrarySyncState::Synced,
            "overall must not be Synced while an unmatched selected database is deferred"
        );
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .all(|e| e.source != SyncSource::Database),
            "deferred database must remain unmatched with no persisted Database SyncEntry"
        );
        let db_handle = pending
            .files
            .iter()
            .find(|f| matches!(f.handle, LibrarySyncHandle::Database(_)))
            .expect("deferred database row")
            .handle
            .clone();
        let alpha_put_count = server.put_count.load(Ordering::SeqCst);

        // 3. Uncheck the deferred unmatched database while still held.
        let after_uncheck = harness
            .owner
            .set_file_selected(harness.workspace.clone(), db_handle.clone(), false)
            .await
            .unwrap();
        let unchecked_row = after_uncheck
            .files
            .iter()
            .find(|f| f.handle == db_handle)
            .expect("database row after uncheck");
        assert!(
            !unchecked_row.selected,
            "snapshot must show selected=false immediately after unchecking"
        );
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .all(|e| e.source != SyncSource::Database),
            "unchecking a deferred unmatched database must not persist a Database SyncEntry"
        );

        // 4. Complete scan while still held: pending_deselected must be retained across the
        //    complete scan, database must stay unmatched and deselected, and overall must settle
        //    to Synced instead of staying Syncing for a deselected deferred DB.
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();
        let synced_while_held = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| f.handle == db_handle && !f.selected)
        })
        .await;
        assert_eq!(synced_while_held.state, LibrarySyncState::Synced);
        assert!(
            stored_state(&harness.state_dir)
                .entries
                .values()
                .all(|e| e.source != SyncSource::Database),
            "deferred database must remain unmatched after a complete scan while still held"
        );
        assert_eq!(
            server.put_count.load(Ordering::SeqCst),
            alpha_put_count,
            "no PUT must happen for the deselected deferred database"
        );

        // 5. Release contention: next scan mints the Database SyncEntry with selected=false,
        //    without any PUT and without gate-failure statuses.
        harness
            .database_repository
            .remove_tombstone_for_test(&canonical_db_path);
        harness
            .owner
            .sync_now(harness.workspace.clone())
            .await
            .unwrap();

        let minted = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| {
                    f.handle == db_handle
                        && f.name == "Busy Uncheck"
                        && !f.selected
                        && f.status == LibrarySyncFileStatus::NotSelected
                })
                && stored_state(&harness.state_dir)
                    .entries
                    .values()
                    .any(|e| e.source == SyncSource::Database)
        })
        .await;
        let db_row = minted
            .files
            .iter()
            .find(|f| f.handle == db_handle)
            .expect("minted database row");
        assert!(!db_row.selected);
        assert_eq!(db_row.status, LibrarySyncFileStatus::NotSelected);
        assert_eq!(minted.state, LibrarySyncState::Synced);

        let persisted_db_entries: Vec<_> = stored_state(&harness.state_dir)
            .entries
            .into_values()
            .filter(|e| e.source == SyncSource::Database)
            .collect();
        assert_eq!(persisted_db_entries.len(), 1);
        assert!(
            !persisted_db_entries[0].selected,
            "minted Database SyncEntry must preserve selected=false from retained pending overlay"
        );
        assert_eq!(
            server.put_count.load(Ordering::SeqCst),
            alpha_put_count,
            "deselected database must never be PUT after contention clears"
        );

        harness.owner.shutdown().await;
    }

    // ---- Library sync on several devices (sheet row 50) ----

    /// A configuration whose periodic scan and website check run quickly, as on an idle device
    /// whose folder does not change.
    fn multi_device_config() -> WorkerConfig {
        let mut config = fast_config();
        config.scan_interval = Duration::from_millis(40);
        config.remote_check_interval = Duration::from_millis(40);
        config
    }

    async fn device(origin: &str, files: &[(&str, &[u8])]) -> TestHarness {
        build_harness_with_config(origin, SyncState::off(), true, files, multi_device_config())
            .await
    }

    async fn turn_on_synced(harness: &TestHarness) -> LibrarySyncSnapshot {
        harness
            .owner
            .turn_on(harness.workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await
    }

    fn only_server_id(server: &MockServerState) -> String {
        let files = server.files.lock().unwrap();
        assert_eq!(files.len(), 1, "server files: {files:?}");
        files.keys().next().unwrap().clone()
    }

    #[tokio::test]
    async fn second_device_gets_the_file_linked_and_follows_the_other_device_while_idle() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        let id = only_server_id(&server);

        // Device B starts empty and sees A's file as one to get.
        let b = device(&origin, &[]).await;
        let listed = turn_on_synced(&b).await;
        assert_eq!(listed.remote_files.len(), 1);
        assert_eq!(listed.remote_files[0].id, id);
        assert_eq!(listed.remote_files[0].source, LibrarySyncRemoteSource::File);
        assert_eq!(
            listed.remote_files[0].status,
            LibrarySyncRemoteStatus::Available
        );

        let puts_before = server.put_count.load(Ordering::SeqCst);
        b.owner
            .get_remote(b.workspace.clone(), vec![id.clone()])
            .await
            .unwrap();
        let got = wait_for_state(&b.owner, &b.workspace, |s| {
            s.remote_files.is_empty() && s.files.len() == 1 && s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(got.files[0].name, "Alpha");
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            ALPHA_PGN
        );
        // Open file lists hear that this folder was written.
        assert!(b
            .changes
            .lock()
            .unwrap()
            .iter()
            .any(|change| change.written_workspace.as_ref() == Some(&b.workspace)));
        // Linked to the same website file: no second file, no upload from B.
        assert_eq!(only_server_id(&server), id);
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before);

        // A edits; B's folder stays the same and still follows within the remote check.
        b.changes.lock().unwrap().clear();
        edit_while_syncing(&a.workspace_dir.join("Alpha.pgn"), BETA_PGN).await;
        wait_for_state(&b.owner, &b.workspace, |_| {
            file_reads_as(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN)
        })
        .await;
        let settled = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(settled.files[0].status, LibrarySyncFileStatus::Synced);
        // Open views of this file hear that it was written.
        assert_eq!(wait_for_written_file(&b).await, settled.files[0].handle);
        // B only downloaded; every upload came from A.
        let puts = server.recorded_puts.lock().unwrap().clone();
        assert_eq!(puts.len(), 2, "recorded puts: {puts:?}");
        assert_eq!(
            extract_multipart_part(&puts[1].body, "file").unwrap(),
            BETA_PGN
        );

        // One download is named once, not again by a later change.
        let events_before = b.changes.lock().unwrap().len();
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        let deadline = Instant::now() + HANG_GUARD;
        while b.changes.lock().unwrap().len() == events_before {
            assert!(Instant::now() < deadline, "no later change event");
            tokio::time::sleep(POLL_INTERVAL).await;
        }
        let changes = b.changes.lock().unwrap().clone();
        let named = changes.iter().filter(|c| !c.written_files.is_empty());
        assert_eq!(named.count(), 1, "changes: {changes:?}");

        a.owner.shutdown().await;
        b.owner.shutdown().await;
    }

    /// The one file named by the first change event that names a written file.
    async fn wait_for_written_file(harness: &TestHarness) -> LibrarySyncHandle {
        let deadline = Instant::now() + HANG_GUARD;
        loop {
            let written = harness
                .changes
                .lock()
                .unwrap()
                .iter()
                .find(|change| !change.written_files.is_empty())
                .cloned();
            if let Some(LibrarySyncChanged {
                written_files,
                written_workspace,
                ..
            }) = written
            {
                assert_eq!(written_files.len(), 1, "written files: {written_files:?}");
                // The renderer signals the files after refreshing this folder's listing.
                assert_eq!(written_workspace.as_ref(), Some(&harness.workspace));
                return LibrarySyncHandle::File(written_files[0].clone());
            }
            assert!(Instant::now() < deadline, "no change event named a file");
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    /// The sync state cannot be saved from the next download on. The download itself is written
    /// through the scratch folder, which stays usable.
    #[cfg(unix)]
    fn refuse_saves_after_next_download(server: &MockServerState, harness: &TestHarness) {
        use std::os::unix::fs::PermissionsExt;

        harness
            .state_dir
            .ensure_child(std::ffi::OsStr::new(transfer::SCRATCH_DIR))
            .unwrap();
        let state_dir = harness.state_dir.path().to_path_buf();
        *server.on_content_request.lock().unwrap() = Some(Box::new(move || {
            std::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        }));
    }

    #[cfg(unix)]
    async fn accept_saves_after_a_failed_one(harness: &TestHarness) {
        use std::os::unix::fs::PermissionsExt;

        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::LocalError
        })
        .await;
        std::fs::set_permissions(
            harness.state_dir.path(),
            std::fs::Permissions::from_mode(0o700),
        )
        .unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_database_download_whose_state_cannot_be_saved_is_neither_repeated_nor_asked_about() {
        const REMOTE_ID: &str = "55555555-5555-4555-8555-555555555555";
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        activate_test_db_root(&b);
        let write = |bytes: &[u8]| {
            mock_remote_write(
                &server,
                REMOTE_ID,
                "Club",
                LibraryFileKind::Games,
                Some(LibrarySource::Database),
                bytes,
            )
        };
        write(ALPHA_PGN);
        turn_on_synced(&b).await;

        // The database's own PGN export differs from the website's bytes, so only the recorded
        // state links the two.
        refuse_saves_after_next_download(&server, &b);
        b.owner
            .get_remote(b.workspace.clone(), vec![REMOTE_ID.into()])
            .await
            .unwrap();
        accept_saves_after_a_failed_one(&b).await;
        let got = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && !s.files.is_empty()
        })
        .await;
        assert_eq!(got.files.len(), 1, "files: {:?}", got.files);

        refuse_saves_after_next_download(&server, &b);
        write(BETA_PGN);
        accept_saves_after_a_failed_one(&b).await;
        let updated = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(updated.files.len(), 1, "files: {:?}", updated.files);
        assert_eq!(updated.files[0].status, LibrarySyncFileStatus::Synced);
        assert_eq!(server.content_count.load(Ordering::SeqCst), 2);
        assert_eq!(server.put_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_download_names_its_file_also_when_the_sync_state_cannot_be_saved() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        let handle = turn_on_synced(&b).await.files[0].handle.clone();
        let id = only_server_id(&server);
        b.changes.lock().unwrap().clear();

        refuse_saves_after_next_download(&server, &b);
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        accept_saves_after_a_failed_one(&b).await;

        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            BETA_PGN
        );
        assert_eq!(wait_for_written_file(&b).await, handle);
        b.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn turn_off_remove_deletes_a_row_once_also_when_that_cannot_be_saved() {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);
        let state_dir = b.state_dir.path().to_path_buf();
        let (website, row) = (Arc::clone(&server), id.clone());
        // The save after the deletion fails, and another device creates the row again before one
        // succeeds: it is not this device's.
        *server.on_delete_success.lock().unwrap() = Some(Box::new(move || {
            std::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o500)).unwrap();
            let kind = LibraryFileKind::Games;
            mock_remote_write(&website, &row, "Alpha", kind, None, BETA_PGN);
        }));
        b.owner
            .turn_off(b.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap();
        accept_saves_after_a_failed_one(&b).await;
        wait_for_state(&b.owner, &b.workspace, |s| s.state == LibrarySyncState::Off).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert_eq!(only_server_id(&server), id);
        b.owner.shutdown().await;
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_failed_state_save_is_retried_without_a_command_and_repeats_no_upload() {
        use std::os::unix::fs::PermissionsExt;

        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        let state_dir = b.state_dir.path().to_path_buf();
        let blocked_dir = state_dir.clone();
        *server.on_put_success.lock().unwrap() = Some(Box::new(move || {
            std::fs::set_permissions(&blocked_dir, std::fs::Permissions::from_mode(0o500)).unwrap();
        }));
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::LocalError
        })
        .await;

        // While the folder stays read-only, runs go on and send nothing.
        let lists = server.list_count.load(Ordering::SeqCst);
        wait_for_count(&server.list_count, "no automatic run", |n| n >= lists + 3).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);

        std::fs::set_permissions(&state_dir, std::fs::Permissions::from_mode(0o700)).unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_keyring_that_fails_once_at_the_renewal_delays_the_upload_only() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let store = Arc::new(FaultyStore::default());
        let b = device_with_keyring(
            &origin,
            &[("Alpha.pgn", ALPHA_PGN)],
            Arc::clone(&store),
            multi_device_config(),
        )
        .await;
        store.refuse_next_write.store(true, Ordering::SeqCst);
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(store.refused_writes.load(Ordering::SeqCst), 1);
        assert_eq!(server.put_count.load(Ordering::SeqCst), 1);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_new_sign_in_stored_by_a_status_read_resumes_sync_without_a_command() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let store = Arc::new(FaultyStore::default());
        let b = device_with_keyring(
            &origin,
            &[("Alpha.pgn", ALPHA_PGN)],
            Arc::clone(&store),
            multi_device_config(),
        )
        .await;
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        let account = b.owner.account.get().unwrap();
        account.disconnect_for_test().await.unwrap();
        b.owner.notify_account_disconnected();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::SignInNeeded
        })
        .await;

        store.refuse_next_write.store(true, Ordering::SeqCst);
        assert!(account.connect_for_test().await.0.is_err());
        account.status_for_test().await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn only_keyring_failures_in_a_row_count_toward_its_limit() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let store = Arc::new(FaultyStore::default());
        let b = device_with_keyring(
            &origin,
            &[("Alpha.pgn", ALPHA_PGN)],
            Arc::clone(&store),
            multi_device_config(),
        )
        .await;
        // No run ends as done, so only the answered list request starts the count again.
        *server.busy_put_name.lock().unwrap() = Some("Alpha".into());
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        for failure in 1..=MAX_KEYRING_RETRIES as usize + 2 {
            let lists = server.list_count.load(Ordering::SeqCst);
            wait_for_count(&server.list_count, "sync stopped", |n| n > lists).await;
            // The next upload attempt is answered with 401, and its renewal cannot be stored.
            store.refuse_next_write.store(true, Ordering::SeqCst);
            server.fail_next_put_401.store(true, Ordering::SeqCst);
            let deadline = Instant::now() + HANG_GUARD;
            while store.refused_writes.load(Ordering::SeqCst) < failure {
                assert!(Instant::now() < deadline, "no renewal {failure}");
                tokio::time::sleep(POLL_INTERVAL).await;
            }
        }
        *server.busy_put_name.lock().unwrap() = None;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn runs_started_by_an_edit_during_the_pause_count_toward_the_keyring_limit() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let store = Arc::new(FaultyStore::default());
        // The pause itself never ends here: only an edit starts the next run.
        let mut config = multi_device_config();
        config.backoff_base = HELD_OPEN;
        config.backoff_max = HELD_OPEN;
        let b = device_with_keyring(
            &origin,
            &[("Alpha.pgn", ALPHA_PGN)],
            Arc::clone(&store),
            config,
        )
        .await;
        store.refuse_writes.store(true, Ordering::SeqCst);
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        let attempts = MAX_KEYRING_RETRIES as usize + 1;
        for attempt in 1..=attempts {
            let deadline = Instant::now() + HANG_GUARD;
            while store.refused_writes.load(Ordering::SeqCst) < attempt {
                assert!(Instant::now() < deadline, "no attempt {attempt}");
                tokio::time::sleep(POLL_INTERVAL).await;
            }
            let pgn = format!("[Event \"Edit {attempt}\"]\n\n1. e4 e5 *\n");
            edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), pgn.as_bytes()).await;
        }
        // Several scans after the last edit.
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(store.refused_writes.load(Ordering::SeqCst), attempts);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_keyring_that_keeps_failing_is_asked_a_limited_number_of_times() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let store = Arc::new(FaultyStore::default());
        let b = device_with_keyring(
            &origin,
            &[("Alpha.pgn", ALPHA_PGN)],
            Arc::clone(&store),
            multi_device_config(),
        )
        .await;
        store.refuse_writes.store(true, Ordering::SeqCst);
        let attempts = MAX_KEYRING_RETRIES as usize + 1;

        // A command starts a new count.
        for round in 1..=2 {
            if round == 1 {
                b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
            } else {
                b.owner.sync_now(b.workspace.clone()).await.unwrap();
            }
            let deadline = Instant::now() + HANG_GUARD;
            while store.refused_writes.load(Ordering::SeqCst) < round * attempts {
                assert!(Instant::now() < deadline, "the keyring was not asked again");
                tokio::time::sleep(POLL_INTERVAL).await;
            }
            // Longer than the longest backoff and several scans, with a changed file.
            let changed = if round == 1 { BETA_PGN } else { ALPHA_PGN };
            edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), changed).await;
            tokio::time::sleep(Duration::from_millis(400)).await;
            assert_eq!(
                store.refused_writes.load(Ordering::SeqCst),
                round * attempts
            );
            let snapshot = b.owner.snapshot(b.workspace.clone()).await.unwrap();
            assert_eq!(snapshot.state, LibrarySyncState::KeyringError);
        }
        assert_eq!(server.list_count.load(Ordering::SeqCst), 0);

        store.refuse_writes.store(false, Ordering::SeqCst);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_download_is_still_named_when_sync_is_turned_off_before_the_next_event() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut config = multi_device_config();
        // Long enough that the event for the download still waits when sync is turned off.
        config.event_min_interval = Duration::from_secs(1);
        let b = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            config,
        )
        .await;
        let handle = turn_on_synced(&b).await.files[0].handle.clone();
        let id = only_server_id(&server);

        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && file_reads_as(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN)
        })
        .await;
        b.owner
            .turn_off(b.workspace.clone(), LibrarySyncTurnOffMode::Keep)
            .await
            .unwrap();

        assert_eq!(wait_for_written_file(&b).await, handle);
        b.owner.shutdown().await;
    }

    async fn conflicted_device(
        server: &Arc<MockServerState>,
        origin: &str,
    ) -> (TestHarness, String) {
        let b = device(origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(server);
        // Another device writes a new version while B's local copy changes too.
        mock_remote_write(server, &id, "Alpha", LibraryFileKind::Games, None, BETA_PGN);
        edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), b"1. c4 c5 *\n").await;
        (b, id)
    }

    fn conflict_of(snapshot: &LibrarySyncSnapshot) -> Option<(u32, String)> {
        snapshot.files.first().and_then(|f| match &f.status {
            LibrarySyncFileStatus::Conflict {
                server_version,
                local_sha,
                ..
            } => Some((*server_version, local_sha.clone())),
            _ => None,
        })
    }

    #[tokio::test]
    async fn both_changed_is_a_conflict_without_upload_and_use_website_replaces_the_file() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, _) = conflicted_device(&server, &origin).await;
        let puts_before = server.put_count.load(Ordering::SeqCst);
        // The summary state is published apart from the file statuses, so the wait covers both.
        let snapshot = wait_for_state(&b.owner, &b.workspace, |s| {
            conflict_of(s).is_some() && matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        let (server_version, local_sha) = conflict_of(&snapshot).unwrap();
        assert_eq!(server_version, 2);
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before);

        // An answer for an outdated conflict changes nothing.
        b.owner
            .resolve_conflict(
                b.workspace.clone(),
                snapshot.files[0].handle.clone(),
                ResolutionRequest {
                    choice: LibrarySyncResolution::UseWebsite,
                    server_version,
                    local_sha: "0".repeat(64),
                },
            )
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            b"1. c4 c5 *\n"
        );

        b.owner
            .resolve_conflict(
                b.workspace.clone(),
                snapshot.files[0].handle.clone(),
                ResolutionRequest {
                    choice: LibrarySyncResolution::UseWebsite,
                    server_version,
                    local_sha,
                },
            )
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            BETA_PGN
        );
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts_before);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn keep_both_saves_the_website_version_as_a_copy_and_uploads_mine() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = conflicted_device(&server, &origin).await;
        let snapshot = wait_for_state(&b.owner, &b.workspace, |s| conflict_of(s).is_some()).await;
        let (server_version, local_sha) = conflict_of(&snapshot).unwrap();
        b.owner
            .resolve_conflict(
                b.workspace.clone(),
                snapshot.files[0].handle.clone(),
                ResolutionRequest {
                    choice: LibrarySyncResolution::KeepBoth,
                    server_version,
                    local_sha,
                },
            )
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.files.len() == 2
        })
        .await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha (ChessRiddle).pgn")).unwrap(),
            BETA_PGN
        );
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            b"1. c4 c5 *\n"
        );
        let files = server.files.lock().unwrap().clone();
        assert_eq!(files.len(), 2, "the copy uploads as a new file: {files:?}");
        assert_eq!(files[&id].version, 3);
        let puts = server.recorded_puts.lock().unwrap().clone();
        assert!(puts
            .iter()
            .any(|p| p.studio_file_id == id && p.if_match.as_deref() == Some("\"2\"")));
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_corrupt_download_changes_nothing_and_is_not_refetched_until_sync_now() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);
        server.corrupt_content.store(true, Ordering::SeqCst);
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        // The summary state is published apart from the file statuses, so the wait covers both.
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.files.first().is_some_and(|f| {
                f.status
                    == LibrarySyncFileStatus::DownloadFailed {
                        problem: LibrarySyncTransferProblem::Corrupt,
                    }
            }) && matches!(s.state, LibrarySyncState::Attention { count: 1 })
        })
        .await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            ALPHA_PGN
        );
        let fetched = server.content_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(server.content_count.load(Ordering::SeqCst), fetched);
        let still = b.owner.snapshot(b.workspace.clone()).await.unwrap();
        assert!(matches!(
            still.files[0].status,
            LibrarySyncFileStatus::DownloadFailed { .. }
        ));

        server.corrupt_content.store(false, Ordering::SeqCst);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |_| {
            file_reads_as(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN)
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_older_website_without_downloads_never_pulls_and_never_stops_sync() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);
        server.list_without_download.store(true, Ordering::SeqCst);
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        mock_remote_write(
            &server,
            "44444444-4444-4444-8444-444444444444",
            "Other device",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        let shown = wait_for_state(&b.owner, &b.workspace, |s| {
            s.files.first().is_some_and(|f| {
                f.status
                    == LibrarySyncFileStatus::DownloadFailed {
                        problem: LibrarySyncTransferProblem::NeedsNewerWebsite,
                    }
            })
        })
        .await;
        assert!(shown.remote_files.is_empty());
        assert!(!matches!(shown.state, LibrarySyncState::Unavailable));
        assert_eq!(server.content_count.load(Ordering::SeqCst), 0);
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            ALPHA_PGN
        );
        // "Sync now" keeps the note: the newer version still cannot be downloaded.
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        let lists = server.list_count.load(Ordering::SeqCst);
        let again = wait_for_state(&b.owner, &b.workspace, |s| {
            server.list_count.load(Ordering::SeqCst) > lists
                && matches!(s.state, LibrarySyncState::Attention { .. })
        })
        .await;
        assert_eq!(
            again.files[0].status,
            LibrarySyncFileStatus::DownloadFailed {
                problem: LibrarySyncTransferProblem::NeedsNewerWebsite,
            }
        );
        // Uploads go on: a new local file reaches the website.
        std::fs::write(
            b.workspace_dir.join("New.pgn"),
            b"[Event \"N\"]\n[Result \"*\"]\n\n1. Nf3 d5 *\n",
        )
        .unwrap();
        wait_for_state(&b.owner, &b.workspace, |_| {
            server
                .files
                .lock()
                .unwrap()
                .values()
                .any(|f| f.name == "New")
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_rename_on_one_device_is_not_reverted_by_the_other() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        let id = only_server_id(&server);
        let b = device(&origin, &[]).await;
        turn_on_synced(&b).await;
        b.owner
            .get_remote(b.workspace.clone(), vec![id.clone()])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| s.files.len() == 1).await;

        // B renames its copy and uploads the new name; A keeps its own file name.
        change_while_syncing(&b, || {
            std::fs::rename(
                b.workspace_dir.join("Alpha.pgn"),
                b.workspace_dir.join("Renamed.pgn"),
            )
        })
        .await;
        wait_for_state(&b.owner, &b.workspace, |_| {
            server.files.lock().unwrap()[&id].name == "Renamed"
        })
        .await;
        let puts = server.put_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(server.files.lock().unwrap()[&id].name, "Renamed");
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        assert!(a.workspace_dir.join("Alpha.pgn").exists());
        a.owner.shutdown().await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_rename_elsewhere_downloads_nothing_and_never_asks_about_an_edit_here() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);

        mock_remote_write(
            &server,
            &id,
            "Theirs",
            LibraryFileKind::Games,
            None,
            ALPHA_PGN,
        );
        // A run that listed before the rename is over.
        wait_for_lists(&b, &server, 2).await;
        edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            assert_eq!(conflict_of(s), None);
            server.files.lock().unwrap()[&id].version == 3
        })
        .await;
        assert_eq!(server.files.lock().unwrap()[&id].name, "Theirs");
        assert_eq!(server.contents.lock().unwrap()[&id], BETA_PGN);
        assert_eq!(server.content_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_rename_here_is_sent_after_the_newer_content_from_elsewhere_arrived() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);

        // Offline, B renames its file while another device sends newer content.
        server.fail_all_500.store(true, Ordering::SeqCst);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        change_while_syncing(&b, || {
            std::fs::rename(
                b.workspace_dir.join("Alpha.pgn"),
                b.workspace_dir.join("Renamed.pgn"),
            )
        })
        .await;
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        server.fail_all_500.store(false, Ordering::SeqCst);

        wait_for_state(&b.owner, &b.workspace, |_| {
            server.files.lock().unwrap()[&id].name == "Renamed"
        })
        .await;
        assert_eq!(server.contents.lock().unwrap()[&id], BETA_PGN);
        assert!(file_reads_as(
            &b.workspace_dir.join("Renamed.pgn"),
            BETA_PGN
        ));
        b.owner.shutdown().await;
    }

    /// A device whose retry waits until "Sync now", so that a test can edit in between.
    async fn device_waiting_after_a_failure(origin: &str) -> TestHarness {
        build_harness_with_config(
            origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            WorkerConfig {
                scan_interval: HELD_OPEN,
                backoff_base: HELD_OPEN,
                backoff_max: HELD_OPEN,
                ..fast_config()
            },
        )
        .await
    }

    /// Uploads the file of `b`, stored by the website, whose answer is lost.
    async fn upload_with_lost_answer(b: &TestHarness, server: &MockServerState) {
        server
            .fail_next_put_with_lost_answer
            .store(true, Ordering::SeqCst);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
    }

    async fn sync_now_until(b: &TestHarness, state: LibrarySyncState) -> LibrarySyncSnapshot {
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| s.state == state).await
    }

    fn last_if_match(server: &MockServerState) -> Option<String> {
        let puts = server.recorded_puts.lock().unwrap();
        puts.last().and_then(|put| put.if_match.clone())
    }

    #[tokio::test]
    async fn an_edit_after_a_lost_answer_replaces_the_own_upload() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device_waiting_after_a_failure(&origin).await;
        let file = b.workspace_dir.join("Alpha.pgn");

        // The first upload of a file.
        server
            .fail_next_put_with_lost_answer
            .store(true, Ordering::SeqCst);
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        let id = only_server_id(&server);
        assert!(stored_state(&b.state_dir).entries[&id].sent.is_some());
        edit_while_syncing(&file, BETA_PGN).await;
        sync_now_until(&b, LibrarySyncState::Synced).await;
        assert_eq!(last_if_match(&server).as_deref(), Some("\"1\""));
        assert_eq!(server.contents.lock().unwrap()[&id], BETA_PGN);
        assert_eq!(stored_state(&b.state_dir).entries[&id].sent, None);

        // An upload of a file synced before.
        edit_while_syncing(&file, b"1. c4 c5 *\n").await;
        upload_with_lost_answer(&b, &server).await;
        edit_while_syncing(&file, b"1. c4 e5 *\n").await;
        sync_now_until(&b, LibrarySyncState::Synced).await;
        assert_eq!(last_if_match(&server).as_deref(), Some("\"3\""));
        assert_eq!(server.contents.lock().unwrap()[&id], b"1. c4 e5 *\n");
        assert_eq!(server.content_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn content_put_back_after_a_lost_answer_stays_and_is_uploaded() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device_waiting_after_a_failure(&origin).await;
        let file = b.workspace_dir.join("Alpha.pgn");
        turn_on_synced(&b).await;
        let id = only_server_id(&server);

        edit_while_syncing(&file, BETA_PGN).await;
        upload_with_lost_answer(&b, &server).await;
        assert_eq!(server.contents.lock().unwrap()[&id], BETA_PGN);
        edit_while_syncing(&file, ALPHA_PGN).await;
        sync_now_until(&b, LibrarySyncState::Synced).await;
        assert!(file_reads_as(&file, ALPHA_PGN));
        assert_eq!(server.contents.lock().unwrap()[&id], ALPHA_PGN);
        assert_eq!(server.content_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn another_devices_change_after_a_lost_answer_is_still_a_conflict() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device_waiting_after_a_failure(&origin).await;
        let file = b.workspace_dir.join("Alpha.pgn");
        turn_on_synced(&b).await;
        let id = only_server_id(&server);

        edit_while_syncing(&file, BETA_PGN).await;
        upload_with_lost_answer(&b, &server).await;
        let theirs = b"1. c4 c5 *\n";
        mock_remote_write(&server, &id, "Alpha", LibraryFileKind::Games, None, theirs);
        edit_while_syncing(&file, b"1. c4 e5 *\n").await;
        let snapshot = sync_now_until(&b, LibrarySyncState::Attention { count: 1 }).await;
        assert!(conflict_of(&snapshot).is_some());
        assert_eq!(server.contents.lock().unwrap()[&id], theirs);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_refused_retry_still_recognises_the_upload_that_arrived_before_it() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device_waiting_after_a_failure(&origin).await;
        let (entered_rx, release_tx) = hold_next(&server.block_next_put);
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        entered_rx.await.unwrap();
        // An earlier attempt of this upload was stored, so this one answers 412.
        let id = server.recorded_puts.lock().unwrap()[0]
            .studio_file_id
            .clone();
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            ALPHA_PGN,
        );
        edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN).await;
        release_tx.send(()).unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            assert_eq!(conflict_of(s), None);
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.contents.lock().unwrap()[&id], BETA_PGN);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn deselecting_on_one_device_removes_once_and_never_fights_the_other() {
        let server = MockServerState::new("acct-1");
        // A website before it remembered removals: B cannot know of A's and creates the row again.
        server.forgets_removals.store(true, Ordering::SeqCst);
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        let a_snapshot = turn_on_synced(&a).await;
        let id = only_server_id(&server);
        let b = device(&origin, &[]).await;
        turn_on_synced(&b).await;
        b.owner
            .get_remote(b.workspace.clone(), vec![id.clone()])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| s.files.len() == 1).await;

        a.owner
            .set_file_selected(
                a.workspace.clone(),
                a_snapshot.files[0].handle.clone(),
                false,
            )
            .await
            .unwrap();
        // A deletes once; B (still syncing the file) creates it again; A leaves it alone.
        wait_for_state(&a.owner, &a.workspace, |_| {
            server.delete_count.load(Ordering::SeqCst) == 1
                && server.files.lock().unwrap().contains_key(&id)
        })
        .await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert!(server.files.lock().unwrap().contains_key(&id));
        // Deleting the deselected file on A later sends no second removal.
        remove_while_syncing(&a, &a.workspace_dir.join("Alpha.pgn")).await;
        let lists = server.list_count.load(Ordering::SeqCst);
        wait_for_state(&a.owner, &a.workspace, |_| {
            server.list_count.load(Ordering::SeqCst) >= lists + 4
        })
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert!(server.files.lock().unwrap().contains_key(&id));
        // Back on A with the same content, it is still deselected and leaves B's row alone, which
        // stays listed as a file to get.
        wait_for_state(&a.owner, &a.workspace, |_| {
            stored_state(&a.state_dir).entries.is_empty()
        })
        .await;
        edit_while_syncing(&a.workspace_dir.join("Alpha.pgn"), ALPHA_PGN).await;
        let back = wait_for_state(&a.owner, &a.workspace, |s| {
            s.files.len() == 1 && !stored_state(&a.state_dir).entries.is_empty()
        })
        .await;
        assert!(!back.files[0].selected);
        let lists = server.list_count.load(Ordering::SeqCst);
        let settled = wait_for_state(&a.owner, &a.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && server.list_count.load(Ordering::SeqCst) >= lists + 4
        })
        .await;
        assert_eq!(settled.remote_files.len(), 1);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert!(server.files.lock().unwrap().contains_key(&id));
        // Turning sync off on A with "remove" leaves the row B keeps.
        a.owner
            .turn_off(a.workspace.clone(), LibrarySyncTurnOffMode::Remove)
            .await
            .unwrap();
        wait_for_state(&a.owner, &a.workspace, |s| s.state == LibrarySyncState::Off).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert!(server.files.lock().unwrap().contains_key(&id));
        a.owner.shutdown().await;
        b.owner.shutdown().await;
    }

    /// Two devices that sync the same `Alpha.pgn`, and the id of its website file.
    async fn two_synced_devices(
        server: &Arc<MockServerState>,
        origin: &str,
    ) -> (TestHarness, TestHarness, String) {
        let a = device(origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        let id = only_server_id(server);
        // The same content is adopted, not uploaded a second time.
        let b = device(origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        assert_eq!(only_server_id(server), id);
        (a, b, id)
    }

    /// Waits until the only item shows that another device removed its website copy.
    async fn wait_until_removed_elsewhere(harness: &TestHarness) -> LibrarySyncHandle {
        let snapshot = wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        assert_eq!(
            status_named(&snapshot, "Alpha"),
            Some(LibrarySyncFileStatus::RemovedElsewhere)
        );
        assert!(snapshot.files[0].selected);
        snapshot.files[0].handle.clone()
    }

    #[tokio::test]
    async fn a_file_removed_on_one_device_stays_removed_until_the_other_uploads_it_again() {
        #[derive(Clone, Copy, Debug)]
        enum Removal {
            TurnOff,
            Untick,
            Trash,
        }
        for removal in [Removal::TurnOff, Removal::Untick, Removal::Trash] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let (a, b, id) = two_synced_devices(&server, &origin).await;

            match removal {
                Removal::TurnOff => {
                    a.owner
                        .turn_off(a.workspace.clone(), LibrarySyncTurnOffMode::Remove)
                        .await
                        .unwrap();
                }
                Removal::Untick => untick_only_item(&a, &server).await,
                Removal::Trash => {
                    remove_while_syncing(&a, &a.workspace_dir.join("Alpha.pgn")).await;
                }
            }
            let handle = wait_until_removed_elsewhere(&b).await;
            // From here on every list is B's.
            a.owner.shutdown().await;
            wait_for_lists(&b, &server, 3).await;
            assert_eq!(server.put_count.load(Ordering::SeqCst), 1, "{removal:?}");
            assert!(server.files.lock().unwrap().is_empty(), "{removal:?}");
            assert!(file_reads_as(&b.workspace_dir.join("Alpha.pgn"), ALPHA_PGN));

            b.owner
                .set_file_selected(b.workspace.clone(), handle, true)
                .await
                .unwrap();
            wait_for_state(&b.owner, &b.workspace, |s| {
                s.state == LibrarySyncState::Synced
                    && s.files[0].status == LibrarySyncFileStatus::Synced
            })
            .await;
            assert_eq!(only_server_id(&server), id, "{removal:?}");
            assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
            b.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn a_file_deleted_on_the_website_itself_comes_back() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        let id = only_server_id(&server);
        server.files.lock().unwrap().remove(&id);
        wait_for_count(&server.put_count, "the second upload", |puts| puts == 2).await;
        assert_eq!(only_server_id(&server), id);
        a.owner.shutdown().await;
    }

    #[tokio::test]
    async fn unticking_a_file_removed_elsewhere_sends_nothing_and_leaves_a_later_row_alone() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (a, b, id) = two_synced_devices(&server, &origin).await;
        untick_only_item(&a, &server).await;
        let handle = wait_until_removed_elsewhere(&b).await;
        // From here on every list is B's.
        a.owner.shutdown().await;

        b.owner
            .set_file_selected(b.workspace.clone(), handle, false)
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert!(stored_state(&b.state_dir).entries[&id].removed_by_deselect);
        // Another device uploads the file again: B does not remove it.
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            Some(LibrarySource::File),
            ALPHA_PGN,
        );
        wait_for_lists(&b, &server, 5).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert_eq!(only_server_id(&server), id);
        b.owner.shutdown().await;
    }

    /// Unticks the only listed item and waits until its website copy is gone.
    async fn untick_only_item(harness: &TestHarness, server: &MockServerState) {
        let snapshot = harness
            .owner
            .snapshot(harness.workspace.clone())
            .await
            .unwrap();
        assert_eq!(snapshot.files.len(), 1);
        harness
            .owner
            .set_file_selected(
                harness.workspace.clone(),
                snapshot.files[0].handle.clone(),
                false,
            )
            .await
            .unwrap();
        wait_for_state(&harness.owner, &harness.workspace, |s| {
            s.state == LibrarySyncState::Synced && server.files.lock().unwrap().is_empty()
        })
        .await;
    }

    #[tokio::test]
    async fn an_unticked_file_that_was_away_is_not_uploaded_when_it_comes_back() {
        for unticked in [true, false] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
            turn_on_synced(&a).await;
            if unticked {
                untick_only_item(&a, &server).await;
            }
            let path = a.workspace_dir.join("Alpha.pgn");
            remove_while_syncing(&a, &path).await;
            wait_for_state(&a.owner, &a.workspace, |_| {
                stored_state(&a.state_dir).entries.is_empty()
            })
            .await;
            let puts = server.put_count.load(Ordering::SeqCst);
            edit_while_syncing(&path, ALPHA_PGN).await;
            let back = wait_for_state(&a.owner, &a.workspace, |s| {
                s.state == LibrarySyncState::Synced
                    && s.files.len() == 1
                    && !stored_state(&a.state_dir).entries.is_empty()
            })
            .await;
            assert_eq!(back.files[0].selected, !unticked);
            assert_eq!(
                server.put_count.load(Ordering::SeqCst) - puts,
                u32::from(!unticked)
            );
            a.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn an_unticked_database_renamed_on_disk_is_not_uploaded() {
        for uploaded_before in [true, false] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let a = device(&origin, &[]).await;
            activate_test_db_root(&a);
            let folder = a.db_dir.join("Private");
            std::fs::create_dir(&folder).unwrap();
            let path = folder.join("club.db3");
            seed_test_db(&path, Some("Club"), Some("2"), 2);
            if uploaded_before {
                turn_on_synced(&a).await;
                untick_only_item(&a, &server).await;
                // Edited since, so its content does not identify it.
                let edit = rusqlite::Connection::open(&path).unwrap();
                edit.busy_timeout(Duration::from_secs(10)).unwrap();
                edit.execute_batch(
                    "UPDATE Games SET Date = '2026.02.02';
                     INSERT OR REPLACE INTO Info (Name, Value) VALUES ('DataRevision', '42');",
                )
                .unwrap();
            } else {
                let listed = a.owner.snapshot(a.workspace.clone()).await.unwrap();
                a.owner
                    .turn_on(a.workspace.clone(), vec![listed.files[0].handle.clone()])
                    .await
                    .unwrap();
                wait_for_state(&a.owner, &a.workspace, |s| {
                    s.state == LibrarySyncState::Synced
                })
                .await;
            }
            let puts = server.put_count.load(Ordering::SeqCst);
            let ids = || -> Vec<String> {
                let state = stored_state(&a.state_dir);
                state.entries.into_keys().collect()
            };
            let known = ids();
            assert_eq!(known.len(), 1);

            for (from, to) in [
                (path.clone(), folder.join("other.db3")),
                (folder.clone(), a.db_dir.join("Renamed")),
            ] {
                change_while_syncing(&a, || std::fs::rename(&from, &to)).await;
                let locator: Vec<OsString> = to
                    .strip_prefix(&a.db_dir)
                    .unwrap()
                    .iter()
                    .map(OsString::from)
                    .collect();
                wait_for_state(&a.owner, &a.workspace, |s| {
                    s.state == LibrarySyncState::Synced
                        && database_entries(&a)
                            .iter()
                            .any(|entry| entry.locator.starts_with(&locator))
                })
                .await;
                assert_eq!(ids(), known, "the same entry follows the file");
                assert!(!database_entries(&a)[0].selected);
            }
            assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
            a.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn an_unticked_file_trashed_before_its_removal_reached_the_website_stays_unticked() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        let id = only_server_id(&server);
        a.owner.shutdown().await;
        let path = a.workspace_dir.join("Alpha.pgn");
        std::fs::remove_file(&path).unwrap();
        let mut state = stored_state(&a.state_dir);
        let entry = state.entries.get_mut(&id).unwrap();
        entry.selected = false;
        entry.missed_scans = ABSENCE_DELETE_THRESHOLD;
        a.owner = LibrarySyncOwner::start(
            Arc::clone(&a.state_dir),
            state,
            a.authority.clone(),
            Arc::new(Mutex::new(())),
            Arc::clone(&a.database_repository),
            a.pgn_repository.clone(),
            Arc::new(crate::SearchCache::default()),
            test_database_root(),
            a.folder_switch.clone(),
            Arc::clone(&a.account),
            Arc::new(|_| {}),
            multi_device_config(),
        );
        wait_for_state(&a.owner, &a.workspace, |_| {
            stored_state(&a.state_dir).entries.is_empty()
        })
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);

        let puts = server.put_count.load(Ordering::SeqCst);
        edit_while_syncing(&path, ALPHA_PGN).await;
        let back = wait_for_state(&a.owner, &a.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.files.len() == 1
        })
        .await;
        assert!(!back.files[0].selected);
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        a.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_database_arrives_as_a_database_titled_after_the_website_file() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        activate_test_db_root(&b);
        mock_remote_write(
            &server,
            "55555555-5555-4555-8555-555555555555",
            "Club: Open?",
            LibraryFileKind::Games,
            Some(LibrarySource::Database),
            BETA_PGN,
        );
        let listed = turn_on_synced(&b).await;
        assert_eq!(
            listed.remote_files[0].source,
            LibrarySyncRemoteSource::Database
        );
        b.owner
            .get_remote(
                b.workspace.clone(),
                vec!["55555555-5555-4555-8555-555555555555".into()],
            )
            .await
            .unwrap();
        let done = wait_for_state(&b.owner, &b.workspace, |s| {
            s.remote_files.is_empty()
                || matches!(
                    s.remote_files[0].status,
                    LibrarySyncRemoteStatus::Failed { .. }
                )
        })
        .await;
        assert!(
            done.remote_files.is_empty(),
            "get failed: {:?}",
            done.remote_files
        );
        let created = b.db_dir.join("Club_ Open_.db3");
        assert!(
            created.exists(),
            "databases: {:?}",
            std::fs::read_dir(&b.db_dir).unwrap().collect::<Vec<_>>()
        );
        let connection = rusqlite::Connection::open(&created).unwrap();
        let title: String = connection
            .query_row("SELECT Value FROM Info WHERE Name = 'Title'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "Club: Open?");
        let games: i64 = connection
            .query_row("SELECT count(*) FROM Games", [], |row| row.get(0))
            .unwrap();
        assert_eq!(games, 1);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_database_follows_the_website_and_keeps_its_title() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        activate_test_db_root(&b);
        let path = b.db_dir.join("club.db3");
        seed_test_db(&path, Some("Club Games"), Some("1"), 1);
        rusqlite::Connection::open(&path)
            .unwrap()
            .execute(
                "UPDATE Info SET Value = 'Thursday club' WHERE Name = 'Description'",
                [],
            )
            .unwrap();
        let synced = turn_on_synced(&b).await;
        let id = only_server_id(&server);
        let puts = server.put_count.load(Ordering::SeqCst);
        let LibrarySyncHandle::Database(database) = synced.files[0].handle.clone() else {
            panic!("expected a database handle");
        };

        mock_remote_write(
            &server,
            &id,
            "Club Games",
            LibraryFileKind::Games,
            Some(LibrarySource::Database),
            BETA_PGN,
        );
        // `None` while the worker holds the database (SQLITE_BUSY, or a Windows sharing
        // violation): the poll tries again instead of failing (f-20261208-03).
        let plies = || -> Option<i64> {
            rusqlite::Connection::open(&path)
                .ok()?
                .query_row("SELECT max(PlyCount) FROM Games", [], |row| row.get(0))
                .ok()
        };
        wait_for_state(&b.owner, &b.workspace, |s| {
            plies() == Some(2) && s.state == LibrarySyncState::Synced
        })
        .await;
        let connection = rusqlite::Connection::open(&path).unwrap();
        let title: String = connection
            .query_row("SELECT Value FROM Info WHERE Name = 'Title'", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(title, "Club Games");
        let description: String = connection
            .query_row(
                "SELECT Value FROM Info WHERE Name = 'Description'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(description, "Thursday club");
        let games: i64 = connection
            .query_row("SELECT count(*) FROM Games", [], |row| row.get(0))
            .unwrap();
        assert_eq!(games, 1);
        // Open views of this database hear that it was written.
        assert!(b
            .changes
            .lock()
            .unwrap()
            .iter()
            .any(|change| change.written_databases.contains(&database)));
        // The pulled content is the agreed state: nothing is uploaded back.
        let settled = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(settled.files.len(), 1);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        // No scratch database is left behind.
        let scratch = b.state_dir.path().join("downloads");
        let leftovers: Vec<_> = std::fs::read_dir(&scratch)
            .map(|entries| entries.flatten().map(|e| e.file_name()).collect())
            .unwrap_or_default();
        assert!(leftovers.is_empty(), "scratch files left: {leftovers:?}");
        b.owner.shutdown().await;
    }

    // ---- Another or an unreachable Databases folder (f-20261228-05, f-20261228-17) ----

    fn second_db_dir(harness: &TestHarness) -> std::path::PathBuf {
        let directory = harness.db_dir.with_file_name("other-databases");
        std::fs::create_dir(&directory).unwrap();
        directory
    }

    /// A device with `club.db3` synced and its website id.
    async fn device_with_synced_database(
        server: &Arc<MockServerState>,
        origin: &str,
    ) -> (TestHarness, String) {
        let harness = device(origin, &[]).await;
        activate_test_db_root(&harness);
        seed_test_db(&harness.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&harness).await;
        let id = only_server_id(server);
        (harness, id)
    }

    /// Moves or deletes synced files while the worker scans their folder. Windows refuses that
    /// while anything holds the file open without sharing deletion: a pooled database connection, a
    /// scan reading a path's identity (`windows_identity`), or another program. So idle connections
    /// go first and the change repeats within the hang guard. A plain `std::fs` call with an
    /// `unwrap` made `rust-windows-test` red (CI run 53037395820).
    async fn change_while_syncing(harness: &TestHarness, change: impl Fn() -> std::io::Result<()>) {
        let deadline = Instant::now() + HANG_GUARD;
        loop {
            harness.database_repository.retire_idle_entries_for_test();
            match change() {
                Ok(()) => return,
                Err(error) => assert!(
                    error.kind() != std::io::ErrorKind::NotFound && Instant::now() < deadline,
                    "change refused: {error}"
                ),
            }
            tokio::time::sleep(POLL_INTERVAL).await;
        }
    }

    async fn remove_while_syncing(harness: &TestHarness, path: &std::path::Path) {
        change_while_syncing(harness, || std::fs::remove_file(path)).await;
    }

    /// Lists enough for the absence threshold to pass several times.
    const LISTS_PAST_THRESHOLD: u32 = 4 * ABSENCE_DELETE_THRESHOLD;

    /// A device whose Databases folder was changed to an empty one while `club.db3` is synced, so
    /// that Studio asks about its website copy; with the new folder and the website id.
    async fn device_asked_about_its_databases(
        server: &Arc<MockServerState>,
        origin: &str,
    ) -> (TestHarness, std::path::PathBuf, String) {
        let (b, id) = device_with_synced_database(server, origin).await;
        let other = second_db_dir(&b);
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;
        (b, other, id)
    }

    async fn answer(b: &TestHarness, answer: LibrarySyncDatabaseFolderAnswer) {
        b.owner
            .answer_database_folder(b.workspace.clone(), answer)
            .await
            .unwrap();
    }

    #[tokio::test]
    async fn another_databases_folder_pauses_databases_and_the_old_one_ends_the_pause() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, other, id) = device_asked_about_its_databases(&server, &origin).await;
        let puts = server.put_count.load(Ordering::SeqCst);

        // Nothing is uploaded from the new folder or deleted, while PGN files go on.
        seed_test_db(&other.join("new.db3"), Some("New"), Some("3"), 3);
        std::fs::write(b.workspace_dir.join("Alpha.pgn"), ALPHA_PGN).unwrap();
        wait_for_count(&server.put_count, "the PGN file's upload", |n| n > puts).await;
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        let paused = b.owner.snapshot(b.workspace.clone()).await.unwrap();
        assert_eq!(
            paused.state,
            LibrarySyncState::DatabaseFolderChanged { count: 1 }
        );
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts + 1);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert!(server.files.lock().unwrap().contains_key(&id));
        // The question waits for the user: the state still belongs to the old folder.
        assert!(stored_state(&b.state_dir).entries.contains_key(&id));

        activate_db_root_at(&b, &b.db_dir);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.files.iter().any(|f| f.name == "Club")
        })
        .await;
        // Without a question an answer changes nothing.
        answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts + 1);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_database_in_use_does_not_take_back_the_open_question() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, other, id) = device_asked_about_its_databases(&server, &origin).await;
        let path = other.join("new.db3");
        seed_test_db(&path, Some("New"), Some("3"), 3);
        let writer = hold_database(&path);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_lists(&b, &server, 2).await;
        answer(&b, LibrarySyncDatabaseFolderAnswer::Keep).await;
        assert!(!stored_state(&b.state_dir).entries.contains_key(&id));
        drop(writer);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn kept_copies_stay_on_the_website_and_can_be_got_into_the_new_folder() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, other, id) = device_asked_about_its_databases(&server, &origin).await;
        seed_test_db(&other.join("new.db3"), Some("New"), Some("3"), 3);

        answer(&b, LibrarySyncDatabaseFolderAnswer::Keep).await;
        let kept = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| f.name == "New")
                && s.remote_files.len() == 1
        })
        .await;
        assert_eq!(kept.remote_files[0].id, id);
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(server.files.lock().unwrap().len(), 2);

        b.owner
            .get_remote(b.workspace.clone(), vec![id])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.remote_files.is_empty()
        })
        .await;
        assert!(other.join("Club.db3").exists());
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn removed_copies_are_deleted_even_when_the_first_try_fails() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, other, id) = device_asked_about_its_databases(&server, &origin).await;
        seed_test_db(&other.join("new.db3"), Some("New"), Some("3"), 3);

        server.fail_all_500.store(true, Ordering::SeqCst);
        answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        // The answer is stored, so it also survives a restart.
        let stored = stored_state(&b.state_dir);
        assert!(stored.pending_removals.contains(&id));
        assert!(!stored.entries.contains_key(&id));
        assert!(server.files.lock().unwrap().contains_key(&id));
        // Not to be got meanwhile, also when asked for by its id.
        let waiting = b
            .owner
            .get_remote(b.workspace.clone(), vec![id.clone()])
            .await
            .unwrap();
        assert!(waiting.remote_files.is_empty());
        server.fail_all_500.store(false, Ordering::SeqCst);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        // Never offered for download while it waits for its removal.
        let removed = wait_for_state(&b.owner, &b.workspace, |s| {
            assert!(s.remote_files.is_empty(), "{:?}", s.remote_files);
            s.state == LibrarySyncState::Synced
                && s.files.iter().any(|f| f.name == "New")
                && !server.files.lock().unwrap().contains_key(&id)
        })
        .await;
        assert_eq!(removed.files.len(), 1);
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 1);
        assert_eq!(server.files.lock().unwrap().len(), 1);
        assert!(stored_state(&b.state_dir).pending_removals.is_empty());
        assert_eq!(server.content_count.load(Ordering::SeqCst), 0);
        assert!(b.db_dir.join("club.db3").exists());
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_answer_for_one_database_does_not_loosen_the_match_of_the_others() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("alpha.db3"), Some("Alpha"), Some("1"), 1);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&b).await;
        let club = server
            .files
            .lock()
            .unwrap()
            .values()
            .find(|file| file.name == "Club")
            .unwrap()
            .clone();

        // Club came along under another name, and another database took its old name.
        let other = second_db_dir(&b);
        b.database_repository.retire_idle_entries_for_test();
        std::fs::copy(b.db_dir.join("club.db3"), other.join("club-copy.db3")).unwrap();
        seed_test_db(&other.join("club.db3"), Some("Unrelated"), Some("3"), 3);
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;
        answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.files.len() == 2
        })
        .await;
        let files = server.files.lock().unwrap().clone();
        assert_eq!(files.get(&club.studio_file_id), Some(&club));
        assert_eq!(files.len(), 2, "{files:?}");
        b.owner.shutdown().await;
    }

    /// Holds `path` so that a scan finds the database in use.
    fn hold_database(path: &std::path::Path) -> rusqlite::Connection {
        let writer = rusqlite::Connection::open(path).unwrap();
        writer
            .execute_batch("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE;")
            .unwrap();
        writer
    }

    #[tokio::test]
    async fn a_new_folder_with_a_database_in_use_deletes_and_asks_nothing_yet() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = device_with_synced_database(&server, &origin).await;
        let other = second_db_dir(&b);
        seed_test_db(&other.join("busy.db3"), Some("Busy"), Some("3"), 3);
        let writer = hold_database(&other.join("busy.db3"));
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, |s| {
            matches!(s.state, LibrarySyncState::Syncing { .. })
        })
        .await;
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert!(stored_state(&b.state_dir).entries.contains_key(&id));
        drop(writer);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;

        // The question belongs to that folder: in a third one it is not open.
        let third = b.db_dir.with_file_name("third-databases");
        std::fs::create_dir(&third).unwrap();
        seed_test_db(&third.join("busy.db3"), Some("Busy"), Some("4"), 4);
        let writer = hold_database(&third.join("busy.db3"));
        activate_db_root_at(&b, &third);
        wait_for_state(&b.owner, &b.workspace, |s| {
            matches!(s.state, LibrarySyncState::Syncing { .. })
        })
        .await;
        answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
        assert!(stored_state(&b.state_dir).entries.contains_key(&id));
        drop(writer);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_copy_that_left_the_website_by_itself_is_no_longer_waited_for() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, _, id) = device_asked_about_its_databases(&server, &origin).await;
        server.fail_all_500.store(true, Ordering::SeqCst);
        answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::ServerError
        })
        .await;
        server.files.lock().unwrap().remove(&id);
        server.fail_all_500.store(false, Ordering::SeqCst);
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && stored_state(&b.state_dir).pending_removals.is_empty()
        })
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_download_waits_while_the_question_is_open_and_other_folders_drop_it() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut config = multi_device_config();
        config.remote_check_interval = HELD_OPEN;
        let b = build_harness_with_config(&origin, SyncState::off(), true, &[], config).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&b).await;
        let theirs = "55555555-5555-4555-8555-555555555555";
        mock_remote_write(
            &server,
            theirs,
            "Theirs",
            LibraryFileKind::Games,
            Some(LibrarySource::Database),
            BETA_PGN,
        );
        let asked = |s: &LibrarySyncSnapshot| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        };
        let other = second_db_dir(&b);
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, asked).await;
        b.owner
            .get_remote(b.workspace.clone(), vec![theirs.into()])
            .await
            .unwrap();
        wait_for_lists(&b, &server, 1).await;
        wait_for_state(&b.owner, &b.workspace, asked).await;
        assert_eq!(server.content_count.load(Ordering::SeqCst), 0);

        // The folder in question can no longer be read: nothing is asked about it.
        let gone = other.with_file_name("gone");
        change_while_syncing(&b, || std::fs::rename(&other, &gone)).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderUnavailable
        })
        .await;
        let lists = server.list_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(server.list_count.load(Ordering::SeqCst), lists);
        // Back in the old folder everything goes on, without a website check in between.
        activate_db_root_at(&b, &b.db_dir);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && b.db_dir.join("Theirs.db3").exists()
        })
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn the_old_folder_ends_the_question_without_a_website_check() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut config = multi_device_config();
        config.remote_check_interval = HELD_OPEN;
        let b = build_harness_with_config(&origin, SyncState::off(), true, &[], config).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&b).await;
        let other = second_db_dir(&b);
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;
        // While the question is open the website is not asked at every scan.
        let lists = server.list_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(server.list_count.load(Ordering::SeqCst), lists);
        activate_db_root_at(&b, &b.db_dir);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Another Library folder is not the one that asks.
        let elsewhere = b
            .owner
            .answer_database_folder(
                b.other_workspace.clone(),
                LibrarySyncDatabaseFolderAnswer::Keep,
            )
            .await;
        assert_eq!(elsewhere.unwrap_err(), LibrarySyncError::NotActive);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn turning_sync_off_removes_or_forgets_the_copies_still_waiting_for_removal() {
        for mode in [LibrarySyncTurnOffMode::Remove, LibrarySyncTurnOffMode::Keep] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let (b, _, id) = device_asked_about_its_databases(&server, &origin).await;
            server.fail_all_500.store(true, Ordering::SeqCst);
            answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
            wait_for_state(&b.owner, &b.workspace, |s| {
                s.state == LibrarySyncState::ServerError
            })
            .await;
            b.owner.turn_off(b.workspace.clone(), mode).await.unwrap();
            server.fail_all_500.store(false, Ordering::SeqCst);
            wait_for_state(&b.owner, &b.workspace, |s| s.state == LibrarySyncState::Off).await;
            assert_eq!(stored_state(&b.state_dir), SyncState::off());
            assert_eq!(
                server.files.lock().unwrap().contains_key(&id),
                mode == LibrarySyncTurnOffMode::Keep
            );
            b.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn an_answer_that_cannot_be_stored_leaves_the_question_open() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, _, id) = device_asked_about_its_databases(&server, &origin).await;
        // A directory in the state file's place refuses the replacement. The worker may save
        // between the two steps, which are repeated then.
        let state_file = b.state_dir.path().join(STATE_FILE_NAME);
        let deadline = Instant::now() + HANG_GUARD;
        loop {
            let removed = std::fs::remove_file(&state_file);
            let Err(error) = std::fs::create_dir(&state_file) else {
                break;
            };
            assert!(
                Instant::now() < deadline,
                "no directory in the state file's place: {error}; removing the file: {removed:?}"
            );
            tokio::time::sleep(POLL_INTERVAL).await;
        }
        let refused = b
            .owner
            .answer_database_folder(b.workspace.clone(), LibrarySyncDatabaseFolderAnswer::Remove)
            .await;
        assert_eq!(refused.unwrap_err(), LibrarySyncError::LocalStorage);
        let turned_off = b
            .owner
            .turn_off(b.workspace.clone(), LibrarySyncTurnOffMode::Keep)
            .await;
        assert_eq!(turned_off.unwrap_err(), LibrarySyncError::LocalStorage);
        assert!(server.files.lock().unwrap().contains_key(&id));
        std::fs::remove_dir(&state_file).unwrap();
        // The question is still open and can be answered at once.
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        answer(&b, LibrarySyncDatabaseFolderAnswer::Remove).await;
        wait_for_count(&server.delete_count, "the removed copy", |n| n == 1).await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_unreachable_databases_folder_lets_pgn_files_sync_and_its_successor_deletes_nothing()
    {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut config = multi_device_config();
        // A retried run would wait this long: the periodic checks must carry on instead.
        config.backoff_base = HELD_OPEN;
        config.backoff_max = HELD_OPEN;
        let b = build_harness_with_config(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            config,
        )
        .await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&b).await;
        let alpha = server
            .files
            .lock()
            .unwrap()
            .values()
            .find(|file| file.name == "Alpha")
            .unwrap()
            .studio_file_id
            .clone();

        let unplugged = b.db_dir.with_file_name("unplugged");
        change_while_syncing(&b, || std::fs::rename(&b.db_dir, &unplugged)).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderUnavailable
        })
        .await;
        mock_remote_write(
            &server,
            &alpha,
            "Alpha",
            LibraryFileKind::Games,
            Some(LibrarySource::File),
            BETA_PGN,
        );
        let path = b.workspace_dir.join("Alpha.pgn");
        wait_for_state(&b.owner, &b.workspace, |_| file_reads_as(&path, BETA_PGN)).await;

        // Back again: nothing happened.
        change_while_syncing(&b, || std::fs::rename(&unplugged, &b.db_dir)).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;

        // Gone for good, so another folder is chosen without any dialog.
        change_while_syncing(&b, || std::fs::rename(&b.db_dir, &unplugged)).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderUnavailable
        })
        .await;
        activate_db_root_at(&b, &second_db_dir(&b));
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(server.files.lock().unwrap().len(), 2);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn databases_copied_into_the_new_folder_keep_their_rows_and_deletions_there_count() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = device_with_synced_database(&server, &origin).await;
        let puts = server.put_count.load(Ordering::SeqCst);

        let other = second_db_dir(&b);
        b.database_repository.retire_idle_entries_for_test();
        std::fs::copy(b.db_dir.join("club.db3"), other.join("club.db3")).unwrap();
        activate_db_root_at(&b, &other);
        wait_for_lists(&b, &server, LISTS_PAST_THRESHOLD).await;
        let moved = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(moved.files.len(), 1);
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(only_server_id(&server), id);

        remove_while_syncing(&b, &other.join("club.db3")).await;
        wait_for_count(&server.delete_count, "the removed database's copy", |n| {
            n == 1
        })
        .await;
        assert!(server.files.lock().unwrap().is_empty());
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_moved_databases_folder_is_followed_without_a_website_check() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut config = multi_device_config();
        config.remote_check_interval = HELD_OPEN;
        let b = build_harness_with_config(&origin, SyncState::off(), true, &[], config).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&b).await;
        let puts = server.put_count.load(Ordering::SeqCst);
        let first_root = stored_state(&b.state_dir).databases_root;
        assert!(first_root.is_some());

        // Renamed as a whole, the databases look exactly as before to a scan.
        let other = b.db_dir.with_file_name("other-databases");
        change_while_syncing(&b, || std::fs::rename(&b.db_dir, &other)).await;
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && stored_state(&b.state_dir).databases_root != first_root
        })
        .await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);

        remove_while_syncing(&b, &other.join("club.db3")).await;
        wait_for_count(&server.delete_count, "the removed database's copy", |n| {
            n == 1
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_deselected_database_left_behind_is_not_reported() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = device_with_synced_database(&server, &origin).await;
        untick_only_item(&b, &server).await;
        activate_db_root_at(&b, &second_db_dir(&b));
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.is_empty()
                && !stored_state(&b.state_dir).entries.contains_key(&id)
        })
        .await;
        b.owner.shutdown().await;
    }

    /// An unreadable folder inside the Databases folder, empty so that no file entry changes.
    #[cfg(unix)]
    #[tokio::test]
    async fn a_part_that_becomes_readable_again_ends_the_note_without_a_website_check() {
        use std::os::unix::fs::PermissionsExt;
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let mut config = multi_device_config();
        config.remote_check_interval = HELD_OPEN;
        let b = build_harness_with_config(&origin, SyncState::off(), true, &[], config).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        turn_on_synced(&b).await;
        let locked = b.db_dir.join("Locked");
        std::fs::create_dir(&locked).unwrap();
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
        if std::fs::read_dir(&locked).is_ok() {
            // A privileged user reads it all the same.
            b.owner.shutdown().await;
            return;
        }
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderUnavailable
        })
        .await;
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn the_folder_notes_come_before_the_count_of_files_with_a_problem() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let too_large = vec![b'x'; crate::library_sync::wire::LIBRARY_MAX_BYTES as usize + 1];
        let b = device(&origin, &[("Huge.pgn", &too_large)]).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Attention { count: 1 }
        })
        .await;
        let unplugged = b.db_dir.with_file_name("unplugged");
        change_while_syncing(&b, || std::fs::rename(&b.db_dir, &unplugged)).await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderUnavailable
        })
        .await;
        activate_db_root_at(&b, &second_db_dir(&b));
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;
        b.owner.shutdown().await;
    }

    /// The old copy of a database linked to a PGN file stays in the folder.
    #[cfg(unix)]
    #[tokio::test]
    async fn after_linking_one_database_the_others_still_sync_and_their_deletions_count() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        activate_test_db_root(&b);
        seed_test_db(&b.db_dir.join("club.db3"), Some("Club"), Some("2"), 2);
        seed_test_db(&b.db_dir.join("linked.db3"), Some("Linked"), Some("3"), 3);
        let synced = turn_on_synced(&b).await;
        assert_eq!(server.files.lock().unwrap().len(), 2);
        let linked = synced
            .files
            .iter()
            .find(|file| file.name == "Linked")
            .unwrap();
        let LibrarySyncHandle::Database(linked) = linked.handle.clone() else {
            panic!("expected a database handle");
        };

        let collections = crate::db::linked_collections::CollectionService::open(
            ensure_app_owned_default_dir(
                &AppDataDir::for_test(b._temp.path()),
                AppOwnedDefaultRoot::Collections,
            )
            .unwrap(),
            Arc::new(Mutex::new(())),
            Arc::clone(&b.database_repository),
            Arc::new(crate::SearchCache::default()),
            b.pgn_repository.clone(),
        );
        collections.insert_retired_database_for_test(linked);
        b.authority.install_collections(collections).unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.files.len() == 1
                && server.files.lock().unwrap().len() == 1
        })
        .await;
        remove_while_syncing(&b, &b.db_dir.join("club.db3")).await;
        wait_for_count(&server.delete_count, "the removed database's copy", |n| {
            n == 2
        })
        .await;
        assert!(b.db_dir.join("linked.db3").exists());
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_unrelated_database_of_the_same_name_never_replaces_the_website_copy() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = device_with_synced_database(&server, &origin).await;
        let before = server.files.lock().unwrap()[&id].clone();

        let other = second_db_dir(&b);
        seed_test_db(&other.join("club.db3"), Some("Club"), Some("3"), 3);
        activate_db_root_at(&b, &other);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::DatabaseFolderChanged { count: 1 }
        })
        .await;
        answer(&b, LibrarySyncDatabaseFolderAnswer::Keep).await;
        // The name alone does not say whether it is the same database: Studio asks.
        wait_for_state(&b.owner, &b.workspace, is_asked_about_the_name).await;
        let files = server.files.lock().unwrap().clone();
        assert_eq!(files.len(), 1);
        assert_eq!(files[&id], before);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    fn remote_status_of(
        snapshot: &LibrarySyncSnapshot,
        id: &str,
    ) -> Option<LibrarySyncRemoteStatus> {
        snapshot
            .remote_files
            .iter()
            .find(|f| f.id == id)
            .map(|f| f.status.clone())
    }

    const REMOTE_ONLY_ID: &str = "66666666-6666-4666-8666-666666666666";

    /// A device whose Get of a website-only file failed on a corrupt download.
    async fn device_with_failed_get(server: &Arc<MockServerState>, origin: &str) -> TestHarness {
        let b = device(origin, &[]).await;
        mock_remote_write(
            server,
            REMOTE_ONLY_ID,
            "Away",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        turn_on_synced(&b).await;
        server.corrupt_content.store(true, Ordering::SeqCst);
        b.owner
            .get_remote(b.workspace.clone(), vec![REMOTE_ONLY_ID.into()])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            remote_status_of(s, REMOTE_ONLY_ID)
                == Some(LibrarySyncRemoteStatus::Failed {
                    problem: LibrarySyncTransferProblem::Corrupt,
                })
        })
        .await;
        server.corrupt_content.store(false, Ordering::SeqCst);
        b
    }

    #[tokio::test]
    async fn a_newer_website_version_retries_a_failed_pull_and_clears_a_failed_get() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);
        server.corrupt_content.store(true, Ordering::SeqCst);
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.files
                .first()
                .is_some_and(|f| matches!(f.status, LibrarySyncFileStatus::DownloadFailed { .. }))
        })
        .await;
        server.corrupt_content.store(false, Ordering::SeqCst);
        // No Sync now: the next version alone ends the remembered failure.
        let newer: &[u8] = b"[Event \"N\"]\n[Result \"*\"]\n\n1. c4 e5 *\n";
        mock_remote_write(&server, &id, "Alpha", LibraryFileKind::Games, None, newer);
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && file_reads_as(&b.workspace_dir.join("Alpha.pgn"), newer)
        })
        .await;
        b.owner.shutdown().await;

        let c = device_with_failed_get(&server, &origin).await;
        mock_remote_write(
            &server,
            REMOTE_ONLY_ID,
            "Away",
            LibraryFileKind::Games,
            None,
            newer,
        );
        let cleared = wait_for_state(&c.owner, &c.workspace, |s| {
            remote_status_of(s, REMOTE_ONLY_ID) == Some(LibrarySyncRemoteStatus::Available)
        })
        .await;
        assert_eq!(
            cleared.files.len(),
            0,
            "a cleared failure does not get the file by itself"
        );
        c.owner.shutdown().await;
    }

    /// Waits until the website was listed `more` further times.
    async fn wait_for_lists(harness: &TestHarness, server: &MockServerState, more: u32) {
        let lists = server.list_count.load(Ordering::SeqCst);
        wait_for_state(&harness.owner, &harness.workspace, |_| {
            server.list_count.load(Ordering::SeqCst) >= lists + more
        })
        .await;
    }

    #[tokio::test]
    async fn a_get_for_a_file_that_left_the_website_is_dropped() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        mock_remote_write(
            &server,
            REMOTE_ONLY_ID,
            "Away",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        turn_on_synced(&b).await;
        // While the website serves no content, a Get waits in the queue.
        server.list_without_download.store(true, Ordering::SeqCst);
        wait_for_lists(&b, &server, 2).await;
        b.owner
            .get_remote(b.workspace.clone(), vec![REMOTE_ONLY_ID.into()])
            .await
            .unwrap();
        wait_for_lists(&b, &server, 2).await;

        // The file leaves the website and later comes back under the same id.
        server.files.lock().unwrap().remove(REMOTE_ONLY_ID);
        wait_for_lists(&b, &server, 2).await;
        mock_remote_write(
            &server,
            REMOTE_ONLY_ID,
            "Away",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        server.list_without_download.store(false, Ordering::SeqCst);
        wait_for_lists(&b, &server, 3).await;
        let listed = b.owner.snapshot(b.workspace.clone()).await.unwrap();
        assert_eq!(
            remote_status_of(&listed, REMOTE_ONLY_ID),
            Some(LibrarySyncRemoteStatus::Available)
        );
        assert_eq!(
            server.content_count.load(Ordering::SeqCst),
            0,
            "the old Get ran"
        );
        assert!(listed.files.is_empty());
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn another_folder_or_another_account_forgets_failed_gets() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device_with_failed_get(&server, &origin).await;

        // Another folder, then back: the failure note is gone.
        b.owner
            .turn_on(b.other_workspace.clone(), vec![])
            .await
            .unwrap();
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        let back = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && remote_status_of(s, REMOTE_ONLY_ID).is_some()
        })
        .await;
        assert_eq!(
            remote_status_of(&back, REMOTE_ONLY_ID),
            Some(LibrarySyncRemoteStatus::Available)
        );
        b.owner.shutdown().await;

        let c = device_with_failed_get(&server, &origin).await;
        // The website now answers for another account.
        *server.account_id.lock().unwrap() = "acct-2".into();
        wait_for_state(&c.owner, &c.workspace, |s| s.state == LibrarySyncState::Off).await;
        *server.account_id.lock().unwrap() = "acct-1".into();
        c.owner.sync_now(c.workspace.clone()).await.unwrap();
        let again = wait_for_state(&c.owner, &c.workspace, |s| {
            s.state == LibrarySyncState::Synced && remote_status_of(s, REMOTE_ONLY_ID).is_some()
        })
        .await;
        assert_eq!(
            remote_status_of(&again, REMOTE_ONLY_ID),
            Some(LibrarySyncRemoteStatus::Available)
        );
        c.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_pgn_download_for_a_changed_file_writes_nothing() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        let synced = turn_on_synced(&b).await;
        b.owner.shutdown().await;
        let LibrarySyncHandle::File(file) = synced.files[0].handle.clone() else {
            panic!("expected a PGN file handle");
        };
        let context = TransferContext {
            authority: b.authority.clone(),
            workspace_mutation: Arc::new(Mutex::new(())),
            pgn_repository: b.pgn_repository.clone(),
            database_repository: Arc::clone(&b.database_repository),
            search_cache: Arc::new(crate::SearchCache::default()),
            state_dir: Arc::clone(&b.state_dir),
        };
        let outcome = transfer::apply_pgn_download(
            &context,
            &file,
            "a revision the file no longer has".into(),
            BETA_PGN.to_vec(),
            CancellationToken::new(),
        )
        .await
        .unwrap();
        assert!(matches!(outcome, TransferOutcome::Stale));
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            ALPHA_PGN
        );
    }

    #[tokio::test]
    async fn without_a_safety_version_a_download_changes_neither_a_pgn_file_nor_a_database() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = build_harness_inner(
            &origin,
            SyncState::off(),
            true,
            &[("Alpha.pgn", ALPHA_PGN)],
            multi_device_config(),
            Arc::new(DatabaseRepository::default()),
            false,
            Arc::new(MemoryCredentialStore::default()),
        )
        .await;
        activate_test_db_root(&b);
        let path = b.db_dir.join("club.db3");
        seed_test_db(&path, Some("Club Games"), Some("1"), 1);
        let synced = turn_on_synced(&b).await;
        assert_eq!(synced.files.len(), 2);
        let ids: Vec<String> = server.files.lock().unwrap().keys().cloned().collect();
        for id in &ids {
            let (name, source) = {
                let files = server.files.lock().unwrap();
                (files[id].name.clone(), files[id].source)
            };
            mock_remote_write(&server, id, &name, LibraryFileKind::Games, source, BETA_PGN);
        }
        // The summary state is published apart from the file statuses, so the wait covers both.
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.files.len() == 2
                && s.files.iter().all(|f| {
                    f.status
                        == LibrarySyncFileStatus::UpdateFailed {
                            problem: LibrarySyncTransferProblem::SafetyVersion,
                        }
                })
                && matches!(s.state, LibrarySyncState::Attention { count: 2 })
        })
        .await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            ALPHA_PGN
        );
        let plies: i64 = rusqlite::Connection::open(&path)
            .unwrap()
            .query_row("SELECT max(PlyCount) FROM Games", [], |row| row.get(0))
            .unwrap();
        assert_ne!(plies, 2, "the database kept its own game");
        b.owner.shutdown().await;
    }

    async fn resolve(b: &TestHarness, choice: LibrarySyncResolution) -> LibrarySyncSnapshot {
        let snapshot = wait_for_state(&b.owner, &b.workspace, |s| conflict_of(s).is_some()).await;
        let (server_version, local_sha) = conflict_of(&snapshot).unwrap();
        b.owner
            .resolve_conflict(
                b.workspace.clone(),
                snapshot.files[0].handle.clone(),
                ResolutionRequest {
                    choice,
                    server_version,
                    local_sha,
                },
            )
            .await
            .unwrap();
        snapshot
    }

    fn last_attempt_of(snapshot: &LibrarySyncSnapshot) -> Option<LibrarySyncAttemptFailure> {
        snapshot.files.first().and_then(|f| match &f.status {
            LibrarySyncFileStatus::Conflict { last_attempt, .. } => last_attempt.clone(),
            _ => None,
        })
    }

    #[tokio::test]
    async fn use_website_shows_the_file_synced_and_a_failed_download_keeps_the_conflict() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, _) = conflicted_device(&server, &origin).await;
        server.corrupt_content.store(true, Ordering::SeqCst);
        resolve(&b, LibrarySyncResolution::UseWebsite).await;
        let failed = wait_for_state(&b.owner, &b.workspace, |s| last_attempt_of(s).is_some()).await;
        assert_eq!(
            last_attempt_of(&failed),
            Some(LibrarySyncAttemptFailure::Transfer {
                problem: LibrarySyncTransferProblem::Corrupt,
            })
        );
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            b"1. c4 c5 *\n"
        );

        server.corrupt_content.store(false, Ordering::SeqCst);
        resolve(&b, LibrarySyncResolution::UseWebsite).await;
        let done = wait_for_state(&b.owner, &b.workspace, |s| {
            file_reads_as(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN)
                && s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(done.files[0].status, LibrarySyncFileStatus::Synced);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_answer_for_an_older_website_version_is_dropped() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = conflicted_device(&server, &origin).await;
        let snapshot = wait_for_state(&b.owner, &b.workspace, |s| conflict_of(s).is_some()).await;
        let (old_version, local_sha) = conflict_of(&snapshot).unwrap();
        // Another device writes again before the answer is carried out.
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            b"1. d4 *\n",
        );
        wait_for_state(&b.owner, &b.workspace, |s| {
            conflict_of(s).is_some_and(|(version, _)| version == old_version + 1)
        })
        .await;
        b.owner
            .resolve_conflict(
                b.workspace.clone(),
                snapshot.files[0].handle.clone(),
                ResolutionRequest {
                    choice: LibrarySyncResolution::UseWebsite,
                    server_version: old_version,
                    local_sha,
                },
            )
            .await
            .unwrap();
        let fetched = server.content_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(300)).await;
        assert_eq!(server.content_count.load(Ordering::SeqCst), fetched);
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            b"1. c4 c5 *\n"
        );
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_refused_keep_mine_keeps_the_conflict_and_keep_both_copies_only_once() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, id) = conflicted_device(&server, &origin).await;
        *server.reject_invalid_pgn_name.lock().unwrap() = Some("Alpha".into());
        resolve(&b, LibrarySyncResolution::KeepMine).await;
        let refused =
            wait_for_state(&b.owner, &b.workspace, |s| last_attempt_of(s).is_some()).await;
        assert_eq!(
            last_attempt_of(&refused),
            Some(LibrarySyncAttemptFailure::WebsiteRefused {
                status: LibrarySyncRefusal::InvalidPgn,
            })
        );
        assert_eq!(server.files.lock().unwrap()[&id].version, 2);

        // "Keep both" saves the copy, the upload is refused again; a second answer makes no
        // second copy.
        for _ in 0..2 {
            let before = server.put_count.load(Ordering::SeqCst);
            resolve(&b, LibrarySyncResolution::KeepBoth).await;
            wait_for_state(&b.owner, &b.workspace, |_| {
                server.put_count.load(Ordering::SeqCst) > before
            })
            .await;
        }
        let copies: Vec<_> = std::fs::read_dir(&b.workspace_dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("Alpha (ChessRiddle") && name.ends_with(".pgn"))
            .collect();
        assert_eq!(copies, vec!["Alpha (ChessRiddle).pgn".to_owned()]);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn without_downloads_on_the_website_use_website_sends_nothing_and_sync_goes_on() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (b, _) = conflicted_device(&server, &origin).await;
        wait_for_state(&b.owner, &b.workspace, |s| conflict_of(s).is_some()).await;
        server.list_without_download.store(true, Ordering::SeqCst);
        // A run between the website write and the local edit may already have fetched the new
        // version (the edit then makes that pull stale and the conflict follows); only the
        // answer itself must request nothing.
        let fetched_before = server.content_count.load(Ordering::SeqCst);
        resolve(&b, LibrarySyncResolution::UseWebsite).await;
        let shown = wait_for_state(&b.owner, &b.workspace, |s| last_attempt_of(s).is_some()).await;
        assert_eq!(
            last_attempt_of(&shown),
            Some(LibrarySyncAttemptFailure::Transfer {
                problem: LibrarySyncTransferProblem::NeedsNewerWebsite,
            })
        );
        assert_eq!(server.content_count.load(Ordering::SeqCst), fetched_before);
        assert!(!matches!(shown.state, LibrarySyncState::Unavailable));
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_get_whose_file_keeps_moving_asks_for_one_follow_up_run_only() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b =
            build_harness_with_config(&origin, SyncState::off(), true, &[], fast_config()).await;
        mock_remote_write(
            &server,
            REMOTE_ONLY_ID,
            "Away",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        turn_on_synced(&b).await;
        server.content_version_skew.store(1, Ordering::SeqCst);
        b.owner
            .get_remote(b.workspace.clone(), vec![REMOTE_ONLY_ID.into()])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |_| {
            server.content_count.load(Ordering::SeqCst) >= 2
        })
        .await;
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(
            server.content_count.load(Ordering::SeqCst),
            2,
            "the run and one follow-up"
        );
        assert!(!b.workspace_dir.join("Away.pgn").exists());
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_get_keeps_kind_and_bytes_takes_a_free_name_and_refuses_an_unreadable_file() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Away.pgn", ALPHA_PGN)]).await;
        // Windows-1252 bytes in a comment stay exactly as they are.
        let repertoire: &[u8] = b"[Event \"R\"]\n[Result \"*\"]\n\n1. e4 { caf\xe9 } e5 *\n";
        mock_remote_write(
            &server,
            REMOTE_ONLY_ID,
            "Away",
            LibraryFileKind::Repertoire,
            None,
            repertoire,
        );
        const BROKEN_ID: &str = "77777777-7777-4777-8777-777777777777";
        mock_remote_write(
            &server,
            BROKEN_ID,
            "Broken",
            LibraryFileKind::Games,
            None,
            b"[Event \"X\"]\n[Result \"*\"]\n\n1. e4 e5 2. Ke3 *\n",
        );
        turn_on_synced(&b).await;
        b.owner
            .get_remote(
                b.workspace.clone(),
                vec![REMOTE_ONLY_ID.into(), BROKEN_ID.into()],
            )
            .await
            .unwrap();
        let done = wait_for_state(&b.owner, &b.workspace, |s| {
            s.files.len() == 2
                && remote_status_of(s, BROKEN_ID)
                    .is_some_and(|status| matches!(status, LibrarySyncRemoteStatus::Failed { .. }))
                && s.state != LibrarySyncState::Syncing { done: 0, total: 0 }
        })
        .await;
        assert_eq!(
            remote_status_of(&done, BROKEN_ID),
            Some(LibrarySyncRemoteStatus::Failed {
                problem: LibrarySyncTransferProblem::Invalid,
            })
        );
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Away (2).pgn")).unwrap(),
            repertoire
        );
        assert!(!b.workspace_dir.join("Broken.pgn").exists());
        // Linked as it is: no rename or kind upload follows.
        let puts = server.put_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        assert_eq!(
            server.files.lock().unwrap()[REMOTE_ONLY_ID].kind,
            LibraryFileKind::Repertoire
        );
        let scratch = b.state_dir.path().join("downloads");
        let leftovers: Vec<_> = std::fs::read_dir(&scratch)
            .map(|entries| entries.flatten().map(|e| e.file_name()).collect())
            .unwrap_or_default();
        assert!(leftovers.is_empty(), "scratch files left: {leftovers:?}");
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_database_download_for_a_changed_database_writes_nothing() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        activate_test_db_root(&b);
        let path = b.db_dir.join("club.db3");
        seed_test_db(&path, Some("Club Games"), Some("1"), 1);
        let synced = turn_on_synced(&b).await;
        b.owner.shutdown().await;
        let LibrarySyncHandle::Database(database) = synced.files[0].handle.clone() else {
            panic!("expected a database handle");
        };
        let context = TransferContext {
            authority: b.authority.clone(),
            workspace_mutation: Arc::new(Mutex::new(())),
            pgn_repository: b.pgn_repository.clone(),
            database_repository: Arc::clone(&b.database_repository),
            search_cache: Arc::new(crate::SearchCache::default()),
            state_dir: Arc::clone(&b.state_dir),
        };
        let store = b.pgn_repository.version_store().unwrap().unwrap();
        let outcome = tokio::task::spawn_blocking(move || {
            transfer::apply_database_download_blocking(
                &context,
                &store,
                &database,
                999,
                BETA_PGN,
                &CancellationToken::new(),
            )
        })
        .await
        .unwrap()
        .unwrap();
        assert!(matches!(outcome, TransferOutcome::Stale));
        let plies: i64 = rusqlite::Connection::open(&path)
            .unwrap()
            .query_row("SELECT max(PlyCount) FROM Games", [], |row| row.get(0))
            .unwrap();
        assert_ne!(plies, 2, "the database kept its own game");
    }

    #[tokio::test]
    async fn an_answer_survives_a_run_that_stops_before_carrying_it_out() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)]).await;
        turn_on_synced(&b).await;
        let alpha = server
            .files
            .lock()
            .unwrap()
            .values()
            .find(|f| f.name == "Alpha")
            .unwrap()
            .studio_file_id
            .clone();
        mock_remote_write(
            &server,
            &alpha,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), b"1. c4 c5 *\n").await;
        // Beta's upload comes first in the run and the website is busy for it.
        *server.busy_put_name.lock().unwrap() = Some("Beta".into());
        edit_while_syncing(&b.workspace_dir.join("Beta.pgn"), b"1. Nf3 Nf6 *\n").await;
        resolve(&b, LibrarySyncResolution::KeepMine).await;
        let busy_puts = server.put_count.load(Ordering::SeqCst);
        wait_for_state(&b.owner, &b.workspace, |_| {
            server.put_count.load(Ordering::SeqCst) > busy_puts
        })
        .await;
        *server.busy_put_name.lock().unwrap() = None;
        b.owner.sync_now(b.workspace.clone()).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && server
                    .contents
                    .lock()
                    .unwrap()
                    .get(&alpha)
                    .map(Vec::as_slice)
                    == Some(b"1. c4 c5 *\n".as_slice())
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_open_conflict_outranks_an_earlier_refusal_of_the_same_bytes() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);
        *server.reject_invalid_pgn_name.lock().unwrap() = Some("Alpha".into());
        edit_while_syncing(&b.workspace_dir.join("Alpha.pgn"), b"1. c4 c5 *\n").await;
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.files
                .first()
                .is_some_and(|f| matches!(f.status, LibrarySyncFileStatus::InvalidPgn { .. }))
        })
        .await;
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        let snapshot = wait_for_state(&b.owner, &b.workspace, |s| conflict_of(s).is_some()).await;
        assert_eq!(conflict_of(&snapshot).unwrap().0, 2);
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_pull_whose_download_moved_on_writes_nothing_until_it_matches() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&b).await;
        let id = only_server_id(&server);
        server.content_version_skew.store(1, Ordering::SeqCst);
        mock_remote_write(
            &server,
            &id,
            "Alpha",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        wait_for_state(&b.owner, &b.workspace, |_| {
            server.content_count.load(Ordering::SeqCst) >= 2
        })
        .await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Alpha.pgn")).unwrap(),
            ALPHA_PGN
        );
        server.content_version_skew.store(0, Ordering::SeqCst);
        wait_for_state(&b.owner, &b.workspace, |_| {
            file_reads_as(&b.workspace_dir.join("Alpha.pgn"), BETA_PGN)
        })
        .await;
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn a_website_name_ending_in_pgn_gets_the_extension_once() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = device(&origin, &[]).await;
        mock_remote_write(
            &server,
            REMOTE_ONLY_ID,
            "Tournament.PGN",
            LibraryFileKind::Games,
            None,
            BETA_PGN,
        );
        turn_on_synced(&b).await;
        b.owner
            .get_remote(b.workspace.clone(), vec![REMOTE_ONLY_ID.into()])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.files.len() == 1 && s.state == LibrarySyncState::Synced
        })
        .await;
        assert_eq!(
            std::fs::read(b.workspace_dir.join("Tournament.pgn")).unwrap(),
            BETA_PGN
        );
        // Linked under the file's real name: the scan finds it, nothing is uploaded again.
        let puts = server.put_count.load(Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(400)).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), puts);
        assert_eq!(server.files.lock().unwrap().len(), 1);
        b.owner.shutdown().await;
    }

    const MINE_PGN: &[u8] = b"1. c4 c5 *\n";
    const THEIR_ID: &str = "99999999-9999-4999-8999-999999999999";

    fn is_asked_about_the_name(snapshot: &LibrarySyncSnapshot) -> bool {
        snapshot.files.iter().any(|f| {
            matches!(
                f.status,
                LibrarySyncFileStatus::Conflict {
                    same_name: true,
                    ..
                }
            )
        }) && matches!(snapshot.state, LibrarySyncState::Attention { count: 1 })
    }

    async fn turn_off_keep(harness: &TestHarness) -> LibrarySyncSnapshot {
        harness
            .owner
            .turn_off(harness.workspace.clone(), LibrarySyncTurnOffMode::Keep)
            .await
            .unwrap()
    }

    /// Enough lists after now for a missing file to be given up.
    async fn past_absence(harness: &TestHarness, server: &MockServerState) {
        let lists = server.list_count.load(Ordering::SeqCst);
        wait_for_state(&harness.owner, &harness.workspace, |_| {
            server.list_count.load(Ordering::SeqCst) > lists + LISTS_PAST_THRESHOLD
        })
        .await;
    }

    #[tokio::test]
    async fn turning_sync_off_with_keep_and_on_again_goes_on_with_the_same_website_file() {
        for edited in [true, false] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
            turn_on_synced(&a).await;
            let id = only_server_id(&server);
            turn_off_keep(&a).await;
            if edited {
                std::fs::write(a.workspace_dir.join("Alpha.pgn"), MINE_PGN).unwrap();
            }
            turn_on_synced(&a).await;
            assert_eq!(only_server_id(&server), id);
            assert_eq!(
                server.files.lock().unwrap()[&id].version,
                1 + u32::from(edited)
            );
            assert_eq!(stored_state(&a.state_dir).kept, None);
            a.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn a_file_deleted_while_sync_was_off_keeps_its_website_copy() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN), ("Beta.pgn", BETA_PGN)]).await;
        turn_on_synced(&a).await;
        turn_off_keep(&a).await;
        remove_while_syncing(&a, &a.workspace_dir.join("Beta.pgn")).await;
        turn_on_synced(&a).await;
        past_absence(&a, &server).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        assert_eq!(server.files.lock().unwrap().len(), 2);
        a.owner.shutdown().await;
    }

    #[tokio::test]
    async fn the_turn_on_list_keeps_the_ticks_of_the_same_folder() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        untick_only_item(&a, &server).await;
        std::fs::write(a.workspace_dir.join("Beta.pgn"), BETA_PGN).unwrap();
        std::fs::write(
            a.workspace_dir
                .parent()
                .unwrap()
                .join("other-library/Alpha.pgn"),
            ALPHA_PGN,
        )
        .unwrap();
        let ticks = |snapshot: LibrarySyncSnapshot| {
            snapshot
                .files
                .into_iter()
                .map(|f| (f.name, f.selected))
                .collect::<Vec<_>>()
        };
        let expected = [("Alpha".to_owned(), false), ("Beta".to_owned(), true)];
        assert_eq!(ticks(turn_off_keep(&a).await), expected);
        let shown = a.owner.snapshot(a.workspace.clone()).await.unwrap();
        assert_eq!(ticks(shown), expected);
        let other = a.owner.snapshot(a.other_workspace.clone()).await.unwrap();
        assert_eq!(ticks(other), [("Alpha".to_owned(), true)]);
        a.owner.shutdown().await;

        let state = stored_state(&a.state_dir);
        let restarted = PublishedView::from_state(&state, false);
        assert_eq!(restarted.kept.as_deref(), state.kept.as_ref());
        assert!(state.kept.is_some());
    }

    #[tokio::test]
    async fn the_turn_on_list_keeps_the_tick_of_a_database_in_its_own_folder_only() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let (a, _) = device_with_synced_database(&server, &origin).await;
        untick_only_item(&a, &server).await;
        assert!(!turn_off_keep(&a).await.files[0].selected);
        let other = second_db_dir(&a);
        seed_test_db(&other.join("club.db3"), Some("Club"), Some("2"), 2);
        activate_db_root_at(&a, &other);
        let shown = a.owner.snapshot(a.workspace.clone()).await.unwrap();
        assert!(shown.files[0].selected);
        a.owner.shutdown().await;
    }

    #[tokio::test]
    async fn an_unticked_file_leaves_an_equal_website_file_alone_and_joins_it_when_ticked() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        mock_remote_write(
            &server,
            THEIR_ID,
            "Alpha",
            LibraryFileKind::Games,
            Some(LibrarySource::File),
            ALPHA_PGN,
        );
        let b = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        let off = b.owner.snapshot(b.workspace.clone()).await.unwrap();
        let file = off.files[0].handle.clone();
        b.owner
            .turn_on(b.workspace.clone(), vec![file.clone()])
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.remote_files.len() == 1
        })
        .await;
        past_absence(&b, &server).await;
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);

        b.owner
            .set_file_selected(b.workspace.clone(), file, true)
            .await
            .unwrap();
        wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced
                && s.remote_files.is_empty()
                && s.files[0].status == LibrarySyncFileStatus::Synced
        })
        .await;
        assert_eq!(only_server_id(&server), THEIR_ID);
        assert_eq!(server.put_count.load(Ordering::SeqCst), 0);
        b.owner.shutdown().await;
    }

    /// A second computer whose older `Alpha.pgn` differs from the website's; Studio asks.
    async fn second_computer(server: &Arc<MockServerState>, origin: &str) -> TestHarness {
        mock_remote_write(
            server,
            THEIR_ID,
            "Alpha",
            LibraryFileKind::Games,
            Some(LibrarySource::File),
            BETA_PGN,
        );
        let b = device(origin, &[("Alpha.pgn", MINE_PGN)]).await;
        b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
        wait_for_state(&b.owner, &b.workspace, is_asked_about_the_name).await;
        assert_eq!(server.put_count.load(Ordering::SeqCst), 0);
        b
    }

    #[tokio::test]
    async fn an_unanswered_name_link_never_deletes_the_website_file() {
        for ending in ["delete", "untick", "remove", "keep"] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let b = second_computer(&server, &origin).await;
            let snapshot = b.owner.snapshot(b.workspace.clone()).await.unwrap();
            let file = snapshot.files[0].handle.clone();
            match ending {
                "delete" => {
                    remove_while_syncing(&b, &b.workspace_dir.join("Alpha.pgn")).await;
                    past_absence(&b, &server).await;
                    assert!(stored_state(&b.state_dir).entries.is_empty());
                }
                "untick" => {
                    let unticked = b
                        .owner
                        .set_file_selected(b.workspace.clone(), file.clone(), false)
                        .await
                        .unwrap();
                    assert!(!unticked.files[0].selected);
                    let free = wait_for_state(&b.owner, &b.workspace, |s| {
                        s.state == LibrarySyncState::Synced && s.remote_files.len() == 1
                    })
                    .await;
                    assert_eq!(free.files[0].status, LibrarySyncFileStatus::NotSelected);
                    past_absence(&b, &server).await;
                    // Ticked again, the same question comes back.
                    b.owner
                        .set_file_selected(b.workspace.clone(), file, true)
                        .await
                        .unwrap();
                    wait_for_state(&b.owner, &b.workspace, is_asked_about_the_name).await;
                }
                "remove" => {
                    b.owner
                        .turn_off(b.workspace.clone(), LibrarySyncTurnOffMode::Remove)
                        .await
                        .unwrap();
                    wait_for_state(&b.owner, &b.workspace, |s| s.state == LibrarySyncState::Off)
                        .await;
                }
                _ => {
                    turn_off_keep(&b).await;
                    b.owner.turn_on(b.workspace.clone(), vec![]).await.unwrap();
                    wait_for_state(&b.owner, &b.workspace, is_asked_about_the_name).await;
                }
            }
            assert_eq!(server.delete_count.load(Ordering::SeqCst), 0, "{ending}");
            assert_eq!(server.put_count.load(Ordering::SeqCst), 0, "{ending}");
            assert_eq!(server.files.lock().unwrap()[THEIR_ID].version, 1);
            b.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn website_or_mine_answers_a_name_link_and_makes_it_an_ordinary_one() {
        for (choice, content, version) in [
            (LibrarySyncResolution::UseWebsite, BETA_PGN, 1),
            (LibrarySyncResolution::KeepMine, MINE_PGN, 2),
        ] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let b = second_computer(&server, &origin).await;
            resolve(&b, choice).await;
            wait_for_state(&b.owner, &b.workspace, |s| {
                s.state == LibrarySyncState::Synced
            })
            .await;
            assert_eq!(only_server_id(&server), THEIR_ID);
            assert_eq!(server.files.lock().unwrap()[THEIR_ID].version, version);
            assert_eq!(server.contents.lock().unwrap()[THEIR_ID], content);
            assert!(file_reads_as(&b.workspace_dir.join("Alpha.pgn"), content));
            let entry = stored_state(&b.state_dir).entries[THEIR_ID].clone();
            assert!(!entry.name_linked && entry.base.is_some());
            b.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn unticking_a_name_link_while_mine_is_sent_leaves_no_own_copy_on_the_website() {
        for answer in ["saved", "saved, answer lost", "refused", "other version"] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let b = second_computer(&server, &origin).await;
            match answer {
                "saved, answer lost" => server
                    .fail_next_put_with_lost_answer
                    .store(true, Ordering::SeqCst),
                "refused" => {
                    *server.reject_invalid_pgn_name.lock().unwrap() = Some("Alpha".into());
                }
                "other version" => server.fail_next_put_412_count.store(1, Ordering::SeqCst),
                _ => {}
            }
            let (entered_rx, release_tx) = hold_next(&server.block_next_put);
            let shown = resolve(&b, LibrarySyncResolution::KeepMine).await;
            entered_rx.await.unwrap();
            during_request(b.owner.set_file_selected(
                b.workspace.clone(),
                shown.files[0].handle.clone(),
                false,
            ))
            .await
            .unwrap();
            release_tx.send(()).unwrap();
            let done = wait_for_state(&b.owner, &b.workspace, |s| {
                s.state == LibrarySyncState::Synced
                    && s.files[0].status == LibrarySyncFileStatus::NotSelected
            })
            .await;
            if !answer.starts_with("saved") {
                // Still the other computer's file: it stays, and can be got here again.
                assert_eq!(server.contents.lock().unwrap()[THEIR_ID], BETA_PGN);
                assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
                assert_eq!(done.remote_files.len(), 1);
            } else {
                assert!(server.files.lock().unwrap().is_empty());
            }
            b.owner.shutdown().await;
        }
    }

    #[tokio::test]
    async fn keep_both_for_a_name_link_links_the_copy_and_uploads_mine_as_a_new_file() {
        for refused in [false, true] {
            let server = MockServerState::new("acct-1");
            let origin = start_mock_server(Arc::clone(&server)).await;
            let b = second_computer(&server, &origin).await;
            if refused {
                *server.reject_invalid_pgn_name.lock().unwrap() = Some("Alpha".into());
            }
            resolve(&b, LibrarySyncResolution::KeepBoth).await;
            let done = wait_for_state(&b.owner, &b.workspace, |s| {
                s.files.len() == 2
                    && if refused {
                        s.state == LibrarySyncState::Attention { count: 1 }
                    } else {
                        s.state == LibrarySyncState::Synced
                    }
            })
            .await;
            let copy = b.workspace_dir.join("Alpha (ChessRiddle).pgn");
            assert!(file_reads_as(&copy, BETA_PGN));
            assert!(file_reads_as(&b.workspace_dir.join("Alpha.pgn"), MINE_PGN));
            assert_eq!(
                status_named(&done, "Alpha (ChessRiddle)"),
                Some(LibrarySyncFileStatus::Synced)
            );
            assert_eq!(
                matches!(
                    status_named(&done, "Alpha"),
                    Some(LibrarySyncFileStatus::InvalidPgn { .. })
                ),
                refused
            );
            let files = server.files.lock().unwrap().clone();
            assert_eq!(files.len(), if refused { 1 } else { 2 }, "{files:?}");
            assert_eq!(files[THEIR_ID].version, 1);
            assert_eq!(files[THEIR_ID].name, "Alpha");
            let puts = server.recorded_puts.lock().unwrap().clone();
            assert!(puts
                .iter()
                .all(|put| put.studio_file_id != THEIR_ID && put.if_none_match.is_some()));

            // The copy is the website file now: its edits go there.
            *server.reject_invalid_pgn_name.lock().unwrap() = None;
            edit_while_syncing(&copy, ALPHA_PGN).await;
            wait_for_state(&b.owner, &b.workspace, |_| {
                server.files.lock().unwrap()[THEIR_ID].version == 2
            })
            .await;
            assert_eq!(server.files.lock().unwrap()[THEIR_ID].name, "Alpha");
            b.owner.shutdown().await;
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn keep_both_for_a_name_link_links_the_copy_also_when_that_cannot_be_saved() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let b = second_computer(&server, &origin).await;
        refuse_saves_after_next_download(&server, &b);
        resolve(&b, LibrarySyncResolution::KeepBoth).await;
        accept_saves_after_a_failed_one(&b).await;

        let done = wait_for_state(&b.owner, &b.workspace, |s| {
            s.state == LibrarySyncState::Synced && s.files.len() >= 2
        })
        .await;
        assert_eq!(done.files.len(), 2, "files: {:?}", done.files);
        let copy = b.workspace_dir.join("Alpha (ChessRiddle).pgn");
        assert!(file_reads_as(&copy, BETA_PGN));
        assert!(file_reads_as(&b.workspace_dir.join("Alpha.pgn"), MINE_PGN));
        // The website's file is untouched, and mine is there as a new one.
        assert_eq!(server.files.lock().unwrap().len(), 2);
        assert_eq!(server.files.lock().unwrap()[THEIR_ID].version, 1);
        assert_eq!(server.contents.lock().unwrap()[THEIR_ID], BETA_PGN);
        let puts = server.recorded_puts.lock().unwrap().clone();
        assert!(puts
            .iter()
            .all(|put| put.studio_file_id != THEIR_ID && put.if_none_match.is_some()));
        b.owner.shutdown().await;
    }

    #[tokio::test]
    async fn another_folder_with_a_different_file_at_the_same_place_replaces_nothing() {
        let server = MockServerState::new("acct-1");
        let origin = start_mock_server(Arc::clone(&server)).await;
        let a = device(&origin, &[("Alpha.pgn", ALPHA_PGN)]).await;
        turn_on_synced(&a).await;
        let id = only_server_id(&server);
        turn_off_keep(&a).await;
        std::fs::write(
            a.workspace_dir
                .parent()
                .unwrap()
                .join("other-library/Alpha.pgn"),
            MINE_PGN,
        )
        .unwrap();
        a.owner
            .turn_on(a.other_workspace.clone(), vec![])
            .await
            .unwrap();
        wait_for_state(&a.owner, &a.other_workspace, is_asked_about_the_name).await;
        assert_eq!(only_server_id(&server), id);
        assert_eq!(server.files.lock().unwrap()[&id].version, 1);
        assert_eq!(server.delete_count.load(Ordering::SeqCst), 0);
        a.owner.shutdown().await;
    }
}
