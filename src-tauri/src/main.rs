#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]
#![cfg_attr(test, allow(clippy::disallowed_methods))]

// A glob, so that `crate::db` and its siblings keep naming the core's modules throughout this crate,
// and because each command's generated macros are exported at the core's crate root.
use chessriddle_studio::*;

mod book;
mod chessriddle;
mod chessriddle_training;
mod clipboard_game;
mod coach;
mod feedback;

mod library_sync;
mod pgn_drop;
mod second_window;
mod spell_check;
mod studio_state;
mod system_appearance;
mod unsaved_games;
mod voice;
mod workspace_session;

#[cfg(any(test, debug_assertions))]
use std::path::Path;
use std::{
    sync::{atomic::Ordering, Arc},
    time::Duration,
};

use db::{ConvertProgress, DatabaseContentFailure};
use progress::{clear_progress, failed_progress_snapshot, get_progress, ProgressEvent};

use log::LevelFilter;
use shutdown::{
    seal_and_drain_engine_image_issuances, shutdown_backend_with_attachments,
    shutdown_engine_launch_root, shutdown_with_catalog_authority, SoundServerLifecycle,
    SHUTDOWN_BUDGET,
};
#[cfg(debug_assertions)]
use specta_typescript::{BigIntExportBehavior, Typescript};
use studio_state::{manage_state, StudioState};
use sysinfo::SystemExt;
use tauri::{Manager, WebviewWindow, Window};
use tauri_plugin_log::{Target, TargetKind};

use crate::chess::{
    admit_engine_binary, analyze_game, cancel_analysis, get_engine_config, get_engine_logs,
    kill_engine, kill_engines, prepare_analysis, prepare_engine_search, release_engine_search,
    report_sacrifice_flags, retire_engine, retire_engine_binary, stop_engine,
};
use crate::chesscom::get_public_chess_com_json;
use crate::db::{
    cancel_conversion, clear_games, convert_pgn, copy_games_to_database, create_database_folder,
    create_indexes, delete_database, delete_database_folder, delete_db_game, delete_empty_games,
    delete_indexes, export_to_pgn, fill_player_elos, get_player, get_player_elo_games,
    get_player_tournaments, get_players_game_info, get_tournament_cross_table_games,
    get_tournaments, merge_databases, move_database_entry, preload_reference_db,
    prepare_conversion, release_conversion, rename_database_folder, renumber_games,
    search_position, search_positions_counts, search_positions_stats,
};
use crate::error::Error;
use crate::game::{
    abort_game, get_game_engine_logs, get_game_state, make_game_move, resign_game, start_game,
    take_back_game_move, ClockUpdateEvent, GameMoveEvent, GameOverEvent,
};
use crate::infra::blocking::BLOCKING_GATEWAY;
use crate::infra::operations::OperationRegistry;

use crate::feedback::submit_feedback;
use crate::file_workspace::{
    create_workspace_directory, create_workspace_file, delete_workspace_trash_item,
    empty_workspace_trash, get_default_file_workspace, get_file_folder_status,
    issue_file_workspace, list_file_workspace, list_workspace_trash, move_workspace_entry,
    open_file_workspace, rename_workspace_file, rename_workspace_folder,
    restore_workspace_trash_item, trash_workspace_entry, write_workspace_file_metadata,
};
use crate::lexer::{lex_pgn, lex_pgn_games};
use crate::lichess::{
    get_authenticated_lichess_account, get_authenticated_lichess_explorer, get_public_lichess_json,
};
use crate::oauth::{
    authenticate, get_authentication_status, list_lichess_accounts, migrate_legacy_lichess_token,
    remove_lichess_account, revoke_legacy_lichess_token,
};
use crate::pgn::{
    apply_pgn_batch, count_pgn_games, delete_game, export_pgn_file, file_revision, move_games,
    read_game, read_games, set_game_names, set_game_orientation, set_game_section,
    set_games_orientation, set_training_paused, write_game,
};
use crate::practice::{
    acknowledge_practice_orphans, create_practice_file_deck, list_practice_decks,
    load_practice_deck, load_practice_reviews, practice_epoch, record_practice_review,
    repair_practice_deck, reset_practice_deck, sync_practice_positions,
};
use crate::puzzle::{
    delete_puzzle_database, get_puzzle, get_puzzle_folder_status, get_puzzle_themes,
    get_puzzle_workspace, get_themes_for_puzzle, issue_puzzle_download_destination,
    issue_puzzle_workspace, list_puzzle_databases, open_puzzle_workspace, restore_puzzle_workspace,
};
use crate::sound::get_sound_server_port;
use crate::unsaved_games::{clear_unsaved_games, list_unsaved_games, remove_unsaved_game};
use crate::workspace_commands::{
    apply_folder_switch, cancel_folder_switch, create_workspace_database,
    database_download_destination, download_destination_is_known, engine_resource_available,
    get_database_folder_status, get_database_workspace, get_engine_folder_status,
    get_engine_workspace, issue_database_workspace, issue_download_destination,
    issue_engine_binary, issue_engine_image, issue_engine_resource, issue_engine_workspace,
    issue_import_workspace, issue_opening_book, issue_pgn_export_destination, issue_pgn_workspace,
    list_workspace_databases, open_database_workspace, open_engine_workspace, read_engine_image,
    restore_database_workspace, restore_engine_workspace, save_board_snapshot, save_engine_logs,
};
use crate::workspace_session::{
    clear_workspace_session, list_workspace_session_names, quarantine_workspace_session_leaves,
    read_workspace_session_fixed, read_workspace_session_leaves, remove_workspace_session_leaf,
    write_workspace_session_leaf,
};
use crate::{
    chess::{get_best_moves, next_best_moves},
    db::{
        delete_duplicated_games, edit_db_info, get_adjacent_game, get_db_game, get_db_info,
        get_game_position, get_games, get_players, insert_db_game, merge_players, write_db_game,
        write_db_game_headers,
    },
    fs::{
        cancel_download, cancel_download_for_progress, download_file, file_exists,
        prepare_download, release_download, verify_signed_bytes,
    },
    opening::{get_opening_from_fens, get_opening_from_name, search_opening_name},
};

fn cancel_destroyed_window_operations(state: &StudioState, label: &str) {
    cancel_destroyed_window_operations_in_registry(
        &state.operations,
        &state.engine_supervisor,
        label,
    );
    state.sign_ins.cancel_window(label);
    coach::clear_window_dropped_photos(state, label);
    coach::material_file::clear_window_chosen_files(state, label);
    state.speech.end_window_sessions(label);
}

fn cancel_destroyed_window_operations_in_registry(
    operations: &OperationRegistry,
    supervisor: &crate::engine::EngineSupervisor,
    label: &str,
) {
    match operations.cancel_owner(label) {
        Ok(cancelled) if !cancelled.is_empty() => {
            let ids = signal_cancelled_analyses(supervisor, &cancelled);
            log::info!(
                "destroyed webview {label} cancelled native reads/downloads: {}",
                ids
            );
        }
        Ok(_) => {}
        Err(error) => {
            log::error!(
                "could not cancel native reads/downloads for destroyed webview {label}: {error}"
            )
        }
    }
}

#[tauri::command]
#[specta::specta]
async fn release_previous_document_operations(
    window: WebviewWindow,
    state: tauri::State<'_, StudioState>,
) -> Result<(), Error> {
    let label = window.label();
    let released = release_previous_document_operations_in_registry(
        &state.operations,
        &state.engine_supervisor,
        label,
    );
    let aborted = state.game_manager.abort_owner_games(label).await;
    if aborted > 0 {
        log::info!("reloaded webview {label} aborted {aborted} live game session(s)");
    }
    state.live_results.end_reader();
    // A sign-in the replaced document started has nobody left to answer to.
    state.sign_ins.cancel_window(label);
    coach::clear_window_dropped_photos(&state, label);
    coach::material_file::clear_window_chosen_files(&state, label);
    state.speech.end_window_sessions(label);
    released
}

fn release_previous_document_operations_in_registry(
    operations: &OperationRegistry,
    supervisor: &crate::engine::EngineSupervisor,
    label: &str,
) -> Result<(), Error> {
    let cancelled = operations.cancel_owner_reservations(label)?;
    if !cancelled.is_empty() {
        let ids = signal_cancelled_analyses(supervisor, &cancelled);
        log::info!(
            "reloaded webview {label} cancelled native reservations: {}",
            ids
        );
    }
    Ok(())
}

fn signal_cancelled_analyses(
    supervisor: &crate::engine::EngineSupervisor,
    cancelled: &[crate::infra::operations::CancelledOperation],
) -> String {
    for operation in cancelled {
        if operation.kind == crate::infra::operations::CancelledOperationKind::Analysis {
            if let Err(error) = chess::cancel_analysis_engine(supervisor, &operation.id) {
                log::error!("could not cancel analysis engine {}: {error}", operation.id);
            }
        }
    }
    cancelled
        .iter()
        .map(|operation| operation.id.as_str())
        .collect::<Vec<_>>()
        .join(",")
}

mod window_cloak {
    //! Keeps the hidden main window out of desktop composition on Windows until its reveal.
    //!
    //! The window-state plugin restores a saved maximized state while the main window is still
    //! hidden. On Windows tao implements that maximize with `ShowWindow(SW_MAXIMIZE)`, which
    //! shows and activates a hidden window before tao hides it again, so the empty window
    //! appeared for a moment on every maximized start. Every tao maximize path, including the
    //! builder's own `maximized` attribute, goes through the same call, so no ordering of tao
    //! calls avoids it. A DWM-cloaked window keeps its Win32 state (shown, maximized, focused)
    //! but is not drawn, so the main window is cloaked as soon as it exists — before the
    //! window-state plugin's `on_window_ready` restores it — and uncloaked at the reveal. Linux
    //! and macOS do not take this path; the functions are no-ops there.

    use tauri::plugin::TauriPlugin;
    use tauri::Runtime;

    /// The label of the one window that is cloaked at creation and uncloaked at its reveal.
    pub(crate) const MAIN_WINDOW_LABEL: &str = "main";

    /// Cloaks the main window as it is created. Must be registered before the window-state plugin:
    /// plugins' window-ready hooks run in registration order.
    pub(crate) fn plugin<R: Runtime>() -> TauriPlugin<R> {
        tauri::plugin::Builder::new("main-window-cloak")
            .on_window_ready(|window| {
                if window.label() == MAIN_WINDOW_LABEL {
                    set_cloaked(&window, true);
                }
            })
            .build()
    }

    /// Lets the main window be drawn again. Called before every reveal, so a reveal retried after a
    /// failed show uncloaks again; uncloaking a window that is not cloaked is a no-op.
    pub(crate) fn uncloak<R: Runtime>(window: &tauri::Window<R>) {
        set_cloaked(window, false);
    }

    fn set_cloaked<R: Runtime>(window: &tauri::Window<R>, cloaked: bool) {
        #[cfg(test)]
        test_record::push(window.label(), cloaked);
        set_platform_cloak(window, cloaked);
    }

    /// Best effort in both directions, logged on failure. A failed cloak leaves the old brief
    /// appearance; a failed uncloak cannot be retried to better effect, and the show that follows
    /// must still happen, because a window that was never cloaked has to appear.
    #[cfg(windows)]
    fn set_platform_cloak<R: Runtime>(window: &tauri::Window<R>, cloaked: bool) {
        let hwnd = match window.hwnd() {
            Ok(hwnd) => hwnd.0,
            Err(error) => {
                log::warn!(
                    "could not get the main window handle to set its cloak to {cloaked}: {error:?}"
                );
                return;
            }
        };
        let result = set_hwnd_cloaked(hwnd, cloaked);
        if result < 0 {
            log::warn!(
                "DwmSetWindowAttribute(DWMWA_CLOAK, {cloaked}) failed with HRESULT {result:#010x}"
            );
        }
    }

    #[cfg(not(windows))]
    fn set_platform_cloak<R: Runtime>(_window: &tauri::Window<R>, _cloaked: bool) {}

    /// Sets or clears the application cloak of `hwnd` and returns the call's HRESULT.
    #[cfg(windows)]
    pub(super) fn set_hwnd_cloaked(
        hwnd: windows_sys::Win32::Foundation::HWND,
        cloaked: bool,
    ) -> windows_sys::core::HRESULT {
        use windows_sys::core::BOOL;
        use windows_sys::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_CLOAK};

        let value = BOOL::from(cloaked);
        // SAFETY: the attribute pointer and size describe the local `BOOL` for the duration of
        // the call and DWM does not retain the pointer; an invalid `hwnd` is reported through the
        // returned HRESULT, not undefined behaviour.
        unsafe {
            DwmSetWindowAttribute(
                hwnd,
                DWMWA_CLOAK as u32,
                (&value as *const BOOL).cast(),
                std::mem::size_of::<BOOL>() as u32,
            )
        }
    }

    /// Records every cloak decision on the calling thread, so tests can observe which window was
    /// cloaked or uncloaked on platforms where the native call is a no-op. Mock window creation
    /// and the reveal run on the test's own thread.
    #[cfg(test)]
    pub(super) mod test_record {
        use std::cell::RefCell;

        thread_local! {
            static CALLS: RefCell<Vec<(String, bool)>> = const { RefCell::new(Vec::new()) };
        }

        pub(in crate::window_cloak) fn push(label: &str, cloaked: bool) {
            CALLS.with(|calls| calls.borrow_mut().push((label.to_owned(), cloaked)));
        }

        /// Returns and clears the calls recorded on this thread.
        pub(crate) fn take() -> Vec<(String, bool)> {
            CALLS.with(|calls| std::mem::take(&mut *calls.borrow_mut()))
        }
    }
}

fn show_labeled_main_window<R: tauri::Runtime>(
    manager: &impl tauri::Manager<R>,
) -> Result<(), Error> {
    let window = manager
        .get_webview_window(window_cloak::MAIN_WINDOW_LABEL)
        .ok_or_else(|| Error::InvalidInput("no window labeled 'main' found".into()))?;
    // Uncloaking a hidden window draws nothing; the show that follows makes it appear, already
    // painted and in its restored maximized state.
    window_cloak::uncloak(&window.as_ref().window());
    window.show()?;
    Ok(())
}

/// Whether the main window's startup reveal has happened, managed by setup before the window is
/// built. The fallback decides on this flag rather than on `is_visible()`, so a window the user
/// hid or minimised after a normal reveal is never re-shown, and a failing visibility probe can
/// never keep a hidden window hidden.
#[derive(Debug, Default)]
struct MainWindowReveal {
    revealed: std::sync::atomic::AtomicBool,
}

impl MainWindowReveal {
    fn record(&self) {
        self.revealed.store(true, Ordering::SeqCst);
    }

    /// Atomically claims the reveal: `true` only for the first caller, while it has not happened.
    fn claim(&self) -> bool {
        !self.revealed.swap(true, Ordering::SeqCst)
    }

    /// Returns a claim whose show failed, so the flag never records a reveal that did not happen.
    fn release_claim(&self) {
        self.revealed.store(false, Ordering::SeqCst);
    }

    fn is_revealed(&self) -> bool {
        self.revealed.load(Ordering::SeqCst)
    }
}

/// This instance's listener for game links from second launches, when it has one: only the
/// holder of the application data lock listens. Managed by setup, stopped on application exit.
struct GameLinkHandoff(Option<infra::game_link_handoff::HandoffOwner>);

impl GameLinkHandoff {
    /// A failure to listen is logged and leaves the application without handoff: a second launch
    /// then shows the "already running" dialog, as it did before handoff existed.
    fn start<R: tauri::Runtime>(
        app: &tauri::AppHandle<R>,
        app_data: &crate::infra::path_authority::AppDataDir,
        app_data_locked: bool,
    ) -> Self {
        if !app_data_locked {
            return Self(None);
        }
        let intake = app.clone();
        let started = app_data.handoff_directory().and_then(|directory| {
            infra::game_link_handoff::HandoffOwner::start(
                directory,
                Arc::new(move |raw: &str| accept_game_link(&intake, raw)),
            )
        });
        match started {
            Ok(owner) => Self(Some(owner)),
            Err(error) => {
                log::warn!(
                    "game links from a second launch are unavailable: {}",
                    error.diagnostic()
                );
                Self(None)
            }
        }
    }

    async fn shutdown(&self) {
        if let Some(owner) = &self.0 {
            owner.shutdown().await;
        }
    }
}

/// The one intake every game-link arrival ends in: parse and enqueue, then tell the main window
/// and ask for the user's attention. A link that arrives before the window exists or before the
/// renderer listens is found by the renderer's drain at startup, so the event is only a wake-up.
fn accept_game_link<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
    raw: &str,
) -> infra::game_link::Intake {
    use tauri_specta::Event as _;
    let Some(state) = app.try_state::<StudioState>() else {
        log::warn!("dropped a game link: the application state is not managed yet");
        return infra::game_link::Intake::Refused;
    };
    let intake = state.game_links.offer(raw);
    if intake != infra::game_link::Intake::Queued {
        return intake;
    }
    if let Err(error) = (infra::game_link::GameLinkPending {}).emit_to(app, "main") {
        log::warn!("could not announce a waiting game link to the main window: {error}");
    }
    // Both requests are best effort (a compositor may refuse focus).
    if let Some(window) = revealed_main_window(app) {
        if let Err(error) = window.unminimize().and_then(|()| window.set_focus()) {
            log::warn!("could not bring the main window forward for a game link: {error}");
        }
    }
    intake
}

/// The main window once the renderer's startup reveal has happened. Before that a game link
/// must not bring the window forward: that would show it ahead of the reveal.
fn revealed_main_window<R: tauri::Runtime>(
    app: &tauri::AppHandle<R>,
) -> Option<tauri::WebviewWindow<R>> {
    app.try_state::<MainWindowReveal>()
        .is_some_and(|reveal| reveal.is_revealed())
        .then(|| app.get_webview_window("main"))
        .flatten()
}

/// The renderer's reveal: show the main window, then record the reveal for the fallback.
fn reveal_main_window_for_renderer<R: tauri::Runtime>(
    manager: &impl tauri::Manager<R>,
) -> Result<(), Error> {
    show_labeled_main_window(manager)?;
    match manager.try_state::<MainWindowReveal>() {
        Some(reveal) => reveal.record(),
        // Only reachable if setup's registration is removed; the fallback then shows the window
        // again, which is a no-op on a visible window.
        None => log::warn!("main window reveal state is not managed; the reveal is not recorded"),
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
async fn close_splashscreen(window: Window) -> Result<(), Error> {
    reveal_main_window_for_renderer(&window)
}

/// How long setup waits for the renderer's `close_splashscreen` before revealing the main window
/// itself, so a renderer that never boots (bundle load failure, early script error) does not
/// leave an invisible running process.
const MAIN_WINDOW_REVEAL_FALLBACK: Duration = Duration::from_secs(5);

#[derive(Debug, PartialEq, Eq)]
enum FallbackReveal {
    /// The renderer already revealed the window; nothing to do.
    AlreadyRevealed,
    /// The reveal had not been recorded and the window has now been shown.
    Revealed,
    /// The reveal had not been recorded and showing the window failed (logged).
    Failed,
}

/// The fallback's whole lifetime: wait `delay`, then show the main window unless the renderer's
/// reveal was recorded. Fails open: every path on which no reveal was recorded ends in an attempt
/// to show. Holds no lock across the await and never panics on missing state or window.
async fn run_main_window_reveal_fallback<R: tauri::Runtime>(
    app: tauri::AppHandle<R>,
    delay: Duration,
) -> FallbackReveal {
    tokio::time::sleep(delay).await;
    let reveal = app.try_state::<MainWindowReveal>();
    match &reveal {
        Some(reveal) if !reveal.claim() => return FallbackReveal::AlreadyRevealed,
        Some(_) => {}
        None => log::warn!(
            "main window reveal state is not managed; the native fallback shows the window unconditionally"
        ),
    }
    match show_labeled_main_window(&app) {
        Ok(()) => {
            log::warn!(
                "the renderer did not reveal the main window within {delay:?}; shown by the native fallback"
            );
            FallbackReveal::Revealed
        }
        Err(error) => {
            if let Some(reveal) = &reveal {
                reveal.release_claim();
            }
            // Native log only: Debug keeps the platform detail that Display redacts for the
            // renderer.
            log::warn!(
                "main window reveal fallback failed to show the main window after {delay:?}: {error:?}"
            );
            FallbackReveal::Failed
        }
    }
}

/// Owned by setup: one detached task, no lock held, ends after its single decision (or with the
/// runtime at application exit).
fn arm_main_window_reveal_fallback<R: tauri::Runtime>(app: tauri::AppHandle<R>) {
    tauri::async_runtime::spawn(run_main_window_reveal_fallback(
        app,
        MAIN_WINDOW_REVEAL_FALLBACK,
    ));
}

/// Reconciles the path entries the renderer still owns, once per start. The notebook names the ones
/// its jobs and its undo records refer to; it is read before the blocking reconciliation starts.
#[tauri::command]
#[specta::specta]
async fn reconcile_startup_path_owners(
    owners: crate::infra::path_authority::StartupPathOwners,
    state: tauri::State<'_, StudioState>,
) -> Result<(), Error> {
    let native = match state.notebook.coach_kept_path_ids().await {
        Ok(ids) => Some(
            ids.into_iter()
                .map(|id| crate::infra::path_authority::PathRef { id })
                .collect(),
        ),
        Err(error) => {
            log::warn!(
                "startup path owners: the notebook is unreadable, keeping its files: {error}"
            );
            None
        }
    };
    startup_owners::reconcile_reported_path_owners(owners, native, state.inner()).await
}

#[tauri::command]
#[specta::specta]
async fn reconcile_engine_attachments(
    action: crate::infra::path_authority::EngineAttachmentAction,
    app: tauri::AppHandle,
    state: tauri::State<'_, StudioState>, // caller's managed state
) -> Result<(), Error> {
    state
        .folder_switch
        .wait_for_migration(crate::infra::path_authority::FolderSwitchKind::Engine, None)
        .await?;
    let startup = matches!(
        &action,
        crate::infra::path_authority::EngineAttachmentAction::Reconcile { startup: true, .. }
    );
    let authority = state.pgn_path_authority.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "reconcile_engine_attachments",
        move || {
            authority.with_paths_unasked(|authority| {
                authority.reconcile_engine_attachments(action)?;
                if startup {
                    let image_dir = crate::infra::path_authority::ensure_app_owned_default_dir(
                        &crate::infra::path_authority::AppDataDir::for_app(&app)?,
                        crate::infra::path_authority::AppOwnedDefaultRoot::EngineImages,
                    )?;
                    authority.cleanup_engine_images(&image_dir, false)?;
                }
                Ok(())
            })?
        },
    )
    .await
}

macro_rules! app_log_file_stem {
    () => {
        "chessriddle-studio"
    };
}
const APP_LOG_FILE_STEM: &str = app_log_file_stem!();
const APP_LOG_FILE_NAME: &str = concat!(app_log_file_stem!(), ".log");

/// Opens the application-owned log file without exposing its native path to the renderer.
#[tauri::command]
#[specta::specta]
async fn open_app_log(app: tauri::AppHandle) -> Result<(), Error> {
    let operations = app.state::<StudioState>().operations.clone();
    crate::infra::operations::run_accepted_blocking(&operations, "open_app_log", move || {
        open_app_log_blocking(app)
    })
    .await
}

fn open_app_log_blocking(app: tauri::AppHandle) -> Result<(), Error> {
    let path = app.path().app_log_dir()?.join(APP_LOG_FILE_NAME);
    crate::infra::system_open::open_path(&app, &path).map_err(Error::from)
}

/// Validates and opens an external `http`, `https` or `mailto` URL in the system handler.
#[tauri::command]
#[specta::specta]
async fn open_external_url(app: tauri::AppHandle, url: String) -> Result<(), Error> {
    let parsed = crate::infra::external_url::validate_external_url(&url)?;
    let operations = app.state::<StudioState>().operations.clone();
    crate::infra::operations::run_accepted_blocking(&operations, "open_external_url", move || {
        open_external_url_blocking(app, parsed)
    })
    .await
}

fn open_external_url_blocking(app: tauri::AppHandle, url: url::Url) -> Result<(), Error> {
    let scheme = url.scheme().to_owned();
    crate::infra::system_open::open_url(&app, url.as_str()).map_err(|error| {
        log::warn!("failed to open external {scheme} URL: {error}");
        Error::from(error)
    })
}

/// Ends the calling window at quit, once its page has finished its closing work (`quitWindow.ts`).
///
/// On Linux the page process is killed before its window goes. Left to exit on its own, it crashes
/// about every fifth time in Mesa's EGL teardown and leaves a core dump (f-20260830-50).
/// Async, so the kill never runs inside WebKit's handler of this very request.
#[tauri::command]
#[specta::specta]
async fn close_settled_window(window: tauri::WebviewWindow) -> Result<(), Error> {
    close_settled_window_with(&window)
}

#[cfg(target_os = "linux")]
fn close_settled_window_with<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> Result<(), Error> {
    end_page_process(window);
    if let Err(error) = window.destroy() {
        // The page can no longer show this or fall back, so the app shuts down from here.
        log::error!("the settled window could not be destroyed: {error}");
        window.app_handle().exit(0);
    }
    Ok(())
}

#[cfg(not(target_os = "linux"))]
fn close_settled_window_with<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> Result<(), Error> {
    Ok(window.destroy()?)
}

#[cfg(target_os = "linux")]
fn end_page_process<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let ended = window.with_webview(|platform| {
        use webkit2gtk::WebViewExt;
        let page = platform.inner();
        // WebKit reports the end itself; `scripts/verify-app.mjs` asserts this line.
        page.connect_web_process_terminated(|_, reason| {
            log::info!("Page process ended before its window: {reason:?}");
        });
        page.terminate_web_process();
    });
    if let Err(error) = ended {
        log::warn!("the page process is left to exit on its own: {error}");
    }
}

/// Opens the platform print dialog for the calling webview, which shows the renderer's print
/// document. The dialog runs on the event loop after this returns; nothing reports its end.
#[tauri::command]
#[specta::specta]
fn print_webview(webview: tauri::Webview) -> Result<(), Error> {
    print_webview_with(&webview)
}

/// The printed page's margin on every side, as `PrintDocument.module.css` asks with `@page`.
#[cfg(target_os = "linux")]
const PRINT_MARGIN_MM: f64 = 15.0;

/// WebKitGTK prints with the margins of the GTK page setup and ignores the document's `@page`
/// margin, and Tauri's `print()` passes no page setup, which leaves GTK's default of about 6 mm.
/// So on Linux the print operation is created here, with the margins the document asks for; the
/// dialog still offers paper size and orientation.
#[cfg(target_os = "linux")]
fn print_webview_with<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> Result<(), Error> {
    webview
        .with_webview(|platform| {
            use webkit2gtk::PrintOperationExt;
            let operation = webkit2gtk::PrintOperation::new(&platform.inner());
            operation.set_page_setup(&print_page_setup());
            operation.run_dialog(None::<&gtk::Window>);
        })
        .map_err(print_failure)
}

#[cfg(target_os = "linux")]
fn print_page_setup() -> gtk::PageSetup {
    let setup = gtk::PageSetup::new();
    setup.set_top_margin(PRINT_MARGIN_MM, gtk::Unit::Mm);
    setup.set_bottom_margin(PRINT_MARGIN_MM, gtk::Unit::Mm);
    setup.set_left_margin(PRINT_MARGIN_MM, gtk::Unit::Mm);
    setup.set_right_margin(PRINT_MARGIN_MM, gtk::Unit::Mm);
    setup
}

/// WebView2 and WKWebView print through Tauri's own call; Chromium applies the document's
/// `@page` margin.
#[cfg(not(target_os = "linux"))]
fn print_webview_with<R: tauri::Runtime>(webview: &tauri::Webview<R>) -> Result<(), Error> {
    webview.print().map_err(print_failure)
}

/// The renderer payload redacts a platform error, so the cause is logged here.
fn print_failure(error: tauri::Error) -> Error {
    log::error!("could not open the print dialog: {error}");
    Error::from(error)
}

const EXIT_IDLE: u8 = 0;
const EXIT_RUNNING: u8 = 1;
const EXIT_DONE: u8 = 2;
/// The cleanup runs, and an exit that arrived meanwhile was held back.
const EXIT_RUNNING_EXIT_HELD: u8 = 3;

#[derive(Debug, PartialEq, Eq)]
enum ExitDecision {
    StartCleanup,
    PreventExit,
    AllowExit,
}

#[derive(Default)]
struct ExitGuard(std::sync::atomic::AtomicU8);

impl ExitGuard {
    fn request(&self) -> ExitDecision {
        use std::sync::atomic::Ordering::SeqCst;
        match self
            .0
            .compare_exchange(EXIT_IDLE, EXIT_RUNNING, SeqCst, SeqCst)
        {
            Ok(_) => return ExitDecision::StartCleanup,
            Err(EXIT_DONE) => return ExitDecision::AllowExit,
            Err(_) => {}
        }
        match self
            .0
            .compare_exchange(EXIT_RUNNING, EXIT_RUNNING_EXIT_HELD, SeqCst, SeqCst)
        {
            // The cleanup ended between the two looks.
            Err(EXIT_DONE) => ExitDecision::AllowExit,
            _ => ExitDecision::PreventExit,
        }
    }

    /// Lets every later exit pass. Returns whether an exit was held back during the cleanup.
    fn finish(&self) -> bool {
        self.0.swap(EXIT_DONE, std::sync::atomic::Ordering::SeqCst) == EXIT_RUNNING_EXIT_HELD
    }
}

/// Runs the whole shutdown cleanup, in its own task so that a panic inside it arrives here as a
/// `JoinError` and the caller still ends the process.
async fn clean_up_before_exit(app: &tauri::AppHandle) {
    if let Err(error) = tauri::async_runtime::spawn(shutdown_cleanup(app.clone())).await {
        log::error!("shutdown cleanup did not finish: {error}");
    }
}

async fn shutdown_cleanup(app: tauri::AppHandle) {
    // First, so a launch during shutdown waits for the instance lock (`admit_instance`) instead
    // of handing its link to an instance that is leaving.
    if let Some(handoff) = app.try_state::<GameLinkHandoff>() {
        handoff.shutdown().await;
    }
    if let Some(sweep) = app.try_state::<coach::ScoresheetPhotoSweep>() {
        sweep.shutdown().await;
    }
    let state = app.state::<StudioState>();
    state.folder_switch.cancel_migrations();
    shutdown_with_catalog_authority(
        shutdown_backend_with_attachments(
            state.engine_supervisor.as_ref(),
            &state.game_manager,
            app.try_state::<SoundServerLifecycle>().as_deref(),
            &state.operations,
            async {
                // A sign-in that still waits for its browser ends here,
                // with its listener, before the process does. One that
                // is revoking a token must not use up the others' budget.
                let sign_ins = state.sign_ins.shutdown();
                if tokio::time::timeout(SHUTDOWN_BUDGET / 4, sign_ins)
                    .await
                    .is_err()
                {
                    log::warn!("a sign-in was still ending at shutdown");
                }
                state.review_cache.shutdown().await;
                state.notebook.shutdown().await;
                state.material_files.shutdown().await;
                state.practice_sessions.shutdown().await;
                state.saved_conversations.shutdown().await;
                state.repertoire_checks.shutdown().await;
                // The speech helper is a child process: reaped here.
                state.speech.shutdown().await;
                library_sync::shutdown(&state).await;
                state
                    .folder_switch
                    .shutdown_migrations(SHUTDOWN_BUDGET / 2)
                    .await;
                shutdown_engine_attachments(app.clone())
                    .await
                    .map_err(|error| error.diagnostic())
            },
            {
                let authority = state.pgn_path_authority.clone();
                async move {
                    shutdown_engine_launch_root(authority)
                        .await
                        .map_err(|error| error.diagnostic())
                }
            },
            SHUTDOWN_BUDGET,
        ),
        state.pgn_path_authority.clone(),
        SHUTDOWN_BUDGET,
    )
    .await;
}

/// Whether the end of this process starts Studio again (`restartStudio` in `quitWindow.ts`).
#[derive(Default)]
struct RestartAtExit(std::sync::atomic::AtomicBool);

/// Makes the next ordinary exit start Studio again, or takes that back. Tauri's own restart is no
/// substitute: it ignores `prevent_exit`, so the shutdown cleanup would never run.
#[tauri::command]
#[specta::specta]
fn set_restart_at_exit(restart: tauri::State<'_, RestartAtExit>, wanted: bool) {
    restart.0.store(wanted, std::sync::atomic::Ordering::SeqCst);
}

/// Runs the shutdown cleanup before the Windows updater's `install()`, which ends the process
/// without an exit event. Engines, stores and native work are closed for good afterwards, so the
/// caller has to install or restart.
#[tauri::command]
#[specta::specta]
async fn shut_down_before_update(app: tauri::AppHandle) -> Result<(), Error> {
    let guard = app.state::<ExitGuard>();
    if guard.request() != ExitDecision::StartCleanup {
        return Err(Error::Conflict("the application is already closing".into()));
    }
    clean_up_before_exit(&app).await;
    if guard.finish() {
        // The exit that was held back meanwhile has nobody else to carry it out.
        app.exit(0);
        return Err(Error::Cancellation);
    }
    // The installer starts Studio again with this process's arguments.
    let remembered = tauri::async_runtime::spawn_blocking(move || {
        let app_data = crate::infra::path_authority::AppDataDir::for_app(&app)?;
        infra::game_link_handoff::remember_opened_launch_link(&app_data, std::env::args_os())
    })
    .await;
    match remembered {
        Ok(Ok(())) => {}
        Ok(Err(error)) => log::warn!(
            "the opened game link could not be remembered for the restart: {}",
            error.diagnostic()
        ),
        Err(error) => log::warn!("remembering the opened game link failed: {error}"),
    }
    Ok(())
}

/// The environment of the restarted process, without the arguments of this one: a game link this
/// run was started with has been opened already.
fn restart_environment(mut environment: tauri::Env) -> tauri::Env {
    environment.args_os.truncate(1);
    environment
}

/// Ends the process by starting Studio again, when that was asked for. The new process may meet
/// the instance lock this one still holds for a moment, and waits for it (`admit_instance`).
fn restart_if_wanted(app: &tauri::AppHandle) {
    if app
        .state::<RestartAtExit>()
        .0
        .load(std::sync::atomic::Ordering::SeqCst)
    {
        app.cleanup_before_exit();
        tauri::process::restart(&restart_environment(app.env()));
    }
}

async fn shutdown_engine_attachments(app: tauri::AppHandle) -> Result<(), Error> {
    let authority = app.state::<StudioState>().pgn_path_authority.clone();
    seal_and_drain_engine_image_issuances(authority.clone()).await?;
    BLOCKING_GATEWAY
        .spawn(move || {
            let app_data = crate::infra::path_authority::AppDataDir::for_app(&app)?;
            authority.with_paths_unasked(|authority| {
                let image_dir = crate::infra::path_authority::ensure_app_owned_default_dir(
                    &app_data,
                    crate::infra::path_authority::AppOwnedDefaultRoot::EngineImages,
                )?;
                authority.cleanup_engine_images(&image_dir, false)
            })?
        })
        .await
}

/// Native log sinks. The webview is absent on purpose: a diagnostic that names a
/// path, SQL fragment or keyring error stays on stdout (and, in release, the log
/// directory) and is never emitted on `log://log`. `TargetKind::Webview` is not a
/// variant, so it cannot be configured without a compile error here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum NativeLogSink {
    Stdout,
    LogDir,
}

const NATIVE_LOG_SINKS: &[NativeLogSink] = &[NativeLogSink::Stdout, NativeLogSink::LogDir];
/// Bound: 2 MiB per file plus 2 archived files (~6 MiB of native log on disk).
const NATIVE_LOG_MAX_FILE_SIZE: u128 = 2 * 1024 * 1024;
const NATIVE_LOG_ROTATION_KEEP: usize = 2;

fn native_log_sinks() -> &'static [NativeLogSink] {
    #[cfg(debug_assertions)]
    {
        &NATIVE_LOG_SINKS[..1]
    }
    #[cfg(not(debug_assertions))]
    {
        NATIVE_LOG_SINKS
    }
}

fn target_for_sink(sink: NativeLogSink) -> Target {
    match sink {
        NativeLogSink::Stdout => Target::new(TargetKind::Stdout),
        NativeLogSink::LogDir => Target::new(TargetKind::LogDir {
            file_name: Some(String::from(APP_LOG_FILE_STEM)),
        }),
    }
}

fn native_log_targets() -> Vec<Target> {
    native_log_sinks()
        .iter()
        .copied()
        .map(target_for_sink)
        .collect()
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    if let Some(code) = coach::scoresheet_pdf::maybe_run_from_args() {
        std::process::exit(code);
    }
    let specta_builder = tauri_specta::Builder::new()
        .commands(tauri_specta::collect_commands!(
            chessriddle::chessriddle_account,
            chessriddle::connect_chessriddle,
            chessriddle::waiting_chessriddle_sign_in,
            crate::infra::sign_in_attempts::cancel_sign_in,
            chessriddle::disconnect_chessriddle,
            chessriddle::chessriddle_training_available,
            chessriddle::chessriddle_training_next,
            chessriddle::chessriddle_mistake_count,
            chessriddle::chessriddle_training_submit,
            chessriddle::chessriddle_training_hint,
            chessriddle::chessriddle_training_solving_aid,
            chessriddle::chessriddle_training_classify,
            chessriddle::chessriddle_coordinates_submit,
            chessriddle::chessriddle_open_page,
            chessriddle::chessriddle_active_run,
            chessriddle::chessriddle_training_plans,
            chessriddle::chessriddle_start_run,
            chessriddle::chessriddle_read_run,
            chessriddle::chessriddle_submit_run,
            chessriddle::chessriddle_abort_run,
            chessriddle::chessriddle_run_feedback,
            endgame::endgame_catalog,
            endgame::endgame_next_exercise,
            endgame::endgame_judge_move,
            endgame::issue_endgame_table_download_destination,
            chessriddle::chessriddle_training_settings,
            chessriddle::chessriddle_save_training_settings,
            chessriddle::chessriddle_training_motifs,
            chessriddle::chessriddle_training_openings,
            library_sync::commands::library_sync_snapshot,
            library_sync::commands::library_sync_turn_on,
            library_sync::commands::library_sync_turn_off,
            library_sync::commands::library_sync_set_file_selected,
            library_sync::commands::library_sync_now,
            library_sync::commands::library_sync_get_remote,
            library_sync::commands::library_sync_resolve_conflict,
            library_sync::commands::library_sync_answer_database_folder,
            version_history::commands::list_versions,
            version_history::commands::set_database_version_history,
            version_history::commands::restore_file_version,
            version_history::commands::restore_database_version,
            version_history::commands::restore_version_as_copy,
            version_history::commands::delete_removed_versions,
            version_history::commands::version_history_overview,
            version_history::commands::delete_all_versions,
            coach::coach_available,
            coach::coach_connection_handles,
            coach::coach_connections,
            coach::coach_save_api_connection,
            coach::coach_remove_connection,
            coach::coach_models,
            coach::personal_turn,
            coach::coach_job,
            coach::coach_job_change,
            coach::coach_job_undo,
            coach::coach_job_step,
            coach::personal_tool_answer::<tauri::Wry>,
            coach::coach_sign_in_chatgpt,
            coach::coach_begin_grok_sign_in,
            coach::coach_finish_grok_sign_in,
            coach::coach_open_usage,
            coach::scoresheet_pick_photos,
            coach::scoresheet_paste_photo,
            coach::scoresheet_take_dropped_photos,
            coach::scoresheet_read,
            coach::scoresheet_store_photos,
            coach::scoresheet_read_photos,
            coach::coach_paste_picture,
            coach::coach_choose_picture,
            coach::coach_chat_choose_pictures,
            coach::coach_chat_take_dropped_pictures,
            coach::coach_read_position,
            coach::coach_read_book_moves,
            coach::coach_pick_document,
            coach::material_file::coach_attach_material_file,
            coach::material_file::coach_choose_material_file,
            coach::material_file::coach_attach_chosen_material_file,
            coach::material_file::coach_discard_chosen_material_file,
            coach::material_file::coach_remove_material_file,
            coach::material_file::coach_read_material_file,
            coach::material_file::coach_save_material_text,
            coach::practice_sessions::coach_practice_session_append,
            coach::practice_sessions::coach_practice_session_end,
            coach::practice_sessions::coach_practice_session_run,
            coach::puzzle_notes::coach_practice_puzzle,
            coach::puzzle_notes::coach_practice_attempt_note,
            coach::puzzle_notes::coach_practice_attempt_note_read,
            coach::saved_conversations::coach_conversations_list,
            coach::saved_conversations::coach_conversation_read,
            coach::saved_conversations::coach_conversation_save,
            coach::saved_conversations::coach_conversation_rename,
            coach::saved_conversations::coach_conversation_delete,
            coach::repertoire_checks::coach_chessdb_answers,
            coach::repertoire_checks::coach_chessdb_answer_save,
            coach::coach_import_part,
            coach::coach_import_compare,
            coach::coach_read_game_note,
            coach::coach_read_tracking_sheet_part,
            close_splashscreen,
            second_window::close_second_window,
            second_window::focus_second_window,
            second_window::second_window_screen_connected,
            spell_check::set_spell_check,
            verify_signed_bytes,
            app_state::prepare_native_read,
            app_state::cancel_native_read,
            release_previous_document_operations,
            prepare_analysis,
            reconcile_startup_path_owners,
            reconcile_engine_attachments,
            issue_pgn_workspace,
            issue_import_workspace,
            issue_pgn_export_destination,
            save_board_snapshot,
            save_engine_logs,
            open_app_log,
            open_external_url,
            print_webview,
            close_settled_window,
            set_restart_at_exit,
            shut_down_before_update,
            issue_download_destination,
            download_destination_is_known,
            issue_database_workspace,
            restore_database_workspace,
            get_database_workspace,
            get_database_folder_status,
            list_workspace_databases,
            create_workspace_database,
            database_download_destination,
            issue_engine_workspace,
            restore_engine_workspace,
            apply_folder_switch,
            cancel_folder_switch,
            get_engine_workspace,
            get_engine_folder_status,
            issue_engine_binary,
            issue_engine_resource,
            engine_resource_available,
            issue_engine_image,
            read_engine_image,
            issue_opening_book,
            workspace_commands::add_explorer_book,
            workspace_commands::read_opening_book,
            book::book_open,
            book::book_info,
            book::book_render_page,
            book::book_render_sharp_page,
            book::book_contents,
            book::book_search,
            book::book_recognize_region,
            open_engine_workspace,
            open_database_workspace,
            issue_file_workspace,
            get_default_file_workspace,
            get_file_folder_status,
            open_file_workspace,
            list_file_workspace,
            create_workspace_file,
            create_workspace_directory,
            move_workspace_entry,
            rename_workspace_file,
            rename_workspace_folder,
            write_workspace_file_metadata,
            trash_workspace_entry,
            list_workspace_trash,
            empty_workspace_trash,
            restore_workspace_trash_item,
            delete_workspace_trash_item,
            get_best_moves,
            next_best_moves,
            prepare_engine_search,
            analyze_game,
            cancel_analysis,
            report_sacrifice_flags,
            stop_engine,
            release_engine_search,
            kill_engine,
            kill_engines,
            retire_engine,
            admit_engine_binary,
            retire_engine_binary,
            get_engine_logs,
            memory_size,
            get_puzzle,
            issue_puzzle_download_destination,
            issue_puzzle_workspace,
            restore_puzzle_workspace,
            get_puzzle_workspace,
            get_puzzle_folder_status,
            open_puzzle_workspace,
            list_puzzle_databases,
            load_practice_deck,
            practice_epoch,
            record_practice_review,
            sync_practice_positions,
            reset_practice_deck,
            load_practice_reviews,
            acknowledge_practice_orphans,
            repair_practice_deck,
            create_practice_file_deck,
            list_practice_decks,
            list_unsaved_games,
            remove_unsaved_game,
            clear_unsaved_games,
            write_workspace_session_leaf,
            read_workspace_session_fixed,
            read_workspace_session_leaves,
            list_workspace_session_names,
            remove_workspace_session_leaf,
            quarantine_workspace_session_leaves,
            clear_workspace_session,
            search_opening_name,
            get_opening_from_fens,
            get_opening_from_name,
            get_players_game_info,
            get_engine_config,
            file_exists,
            merge_players,
            convert_pgn,
            merge_databases,
            prepare_conversion,
            cancel_conversion,
            release_conversion,
            get_player,
            db::infer_game_orientation,
            count_pgn_games,
            file_revision,
            read_game,
            db::linked_collections::list_linked_collections,
            db::linked_collections::resolve_linked_game,
            db::linked_collections::collection_for_database,
            db::linked_collections::linked_games_newest_first,
            db::linked_collections::migrate_linked_collection,
            db::linked_collections::prepare_account_collection,
            infra::operations::accounts::import_account_games,
            infra::operations::accounts::pending_account_completions,
            infra::operations::accounts::acknowledge_account_completion,
            infra::operations::opponents::import_opponent_games,
            db::linked_collections::batch::append_collection_games,
            db::linked_collections::edit_linked_collection,
            db::linked_collections::linked_collections_supported,
            db::linked_collections::rebuild_linked_collection,
            db::linked_collections::reselect_linked_collection,
            db::linked_collections::remove_missing_collection,
            db::linked_collections::restore_collection_archive,
            read_games,
            lex_pgn,
            lex_pgn_games,
            clipboard_game::read_clipboard_game,
            is_bmi2_compatible,
            delete_game,
            move_games,
            apply_pgn_batch,
            export_pgn_file,
            delete_duplicated_games,
            delete_empty_games,
            clear_games,
            delete_indexes,
            create_indexes,
            edit_db_info,
            delete_db_game,
            write_db_game,
            write_db_game_headers,
            insert_db_game,
            delete_database,
            create_database_folder,
            rename_database_folder,
            delete_database_folder,
            move_database_entry,
            export_to_pgn,
            copy_games_to_database,
            renumber_games,
            authenticate,
            get_authentication_status,
            list_lichess_accounts,
            remove_lichess_account,
            migrate_legacy_lichess_token,
            revoke_legacy_lichess_token,
            get_authenticated_lichess_account,
            get_authenticated_lichess_explorer,
            get_public_lichess_json,
            write_game,
            set_game_section,
            set_game_orientation,
            set_games_orientation,
            set_game_names,
            set_training_paused,
            download_file,
            fs::install_engine_workflow,
            fs::pending_engine_completions,
            fs::retire_engine_completion,
            fs::acknowledge_engine_completion,
            cancel_download,
            cancel_download_for_progress,
            prepare_download,
            release_download,
            get_tournaments,
            get_tournament_cross_table_games,
            get_player_tournaments,
            get_player_elo_games,
            fill_player_elos,
            get_db_info::<tauri::Wry>,
            get_games,
            db::game_patterns::index_game_patterns,
            db::game_patterns::list_game_patterns,
            get_db_game,
            get_game_position,
            get_adjacent_game,
            search_position,
            search_positions_stats,
            search_positions_counts,
            get_players,
            get_puzzle_themes,
            get_themes_for_puzzle,
            delete_puzzle_database,
            start_game,
            get_game_state,
            make_game_move,
            take_back_game_move,
            resign_game,
            abort_game,
            get_game_engine_logs,
            preload_reference_db,
            get_progress,
            failed_progress_snapshot,
            clear_progress,
            get_sound_server_port,
            voice::prepare_voice_clips,
            speech::speech_installed,
            speech::speech_install,
            speech::speech_remove,
            speech::speech_play,
            speech::speech_playback_control,
            speech::speech_detect_language,
            speech::voice_input_start,
            speech::voice_input_stop,
            speech::voice_input_cancel,
            get_public_chess_com_json,
            submit_feedback,
            infra::game_link::take_pending_game_links,
            coach::review_cache::review_cache_reconcile_source,
            coach::review_cache::review_cache_settled_games,
            coach::review_cache::review_cache_prune_sources,
            coach::review_cache::review_cache_get_analysis,
            coach::review_cache::review_cache_put_analysis,
            coach::review_cache::review_cache_put_game_summary,
            coach::review_cache::review_cache_report_invalid,
            coach::review_cache::review_cache_query_reviewed_window,
            coach::review_cache::review_cache_lookup_by_analysis_key,
            coach::notebook::notebook_list_entries,
            coach::notebook::notebook_create_entry,
            coach::notebook::notebook_import_check,
            coach::notebook::notebook_import_save,
            coach::notebook::notebook_update_entry,
            coach::notebook::notebook_set_entry_archived,
            coach::notebook::notebook_set_principle_focus,
            coach::notebook::notebook_delete_entry,
            coach::notebook::notebook_kept_repertoire_moves,
            coach::notebook::notebook_lesson_training_items,
            coach::notebook::notebook_record_lesson_review,
            coach::notebook::notebook_export_markdown,
            coach::notebook::notebook_damaged_status,
            coach::notebook::notebook_restore_backup,
            coach::notebook::notebook_start_empty,
            coach::notebook::notebook_list_mistake_categories,
            coach::notebook::notebook_create_mistake_category,
            coach::notebook::notebook_rename_mistake_category,
            coach::notebook::notebook_reorder_mistake_categories,
            coach::notebook::notebook_delete_mistake_category,
            coach::notebook::notebook_game_notes_exist,
            coach::notebook::notebook_get_game_note,
            coach::notebook::notebook_save_game_note,
            coach::notebook::notebook_save_game_notes,
            coach::notebook::notebook_import_game_notes,
            coach::notebook::notebook_delete_game_note,
            coach::notebook::notebook_list_game_notes,
            coach::notebook::notebook_mistake_tally,
            coach::notebook::notebook_principle_counts,
            coach::notebook::notebook_get_training_plan,
            coach::notebook::notebook_dismiss_training_setup,
            coach::notebook::notebook_save_training_plan,
            coach::notebook::notebook_list_materials,
            coach::notebook::notebook_create_material,
            coach::notebook::notebook_update_material,
            coach::notebook::notebook_set_material_status,
            coach::notebook::notebook_delete_material,
            coach::notebook::notebook_list_session_notes,
            coach::notebook::notebook_create_session_note,
            coach::notebook::notebook_update_session_note,
            coach::notebook::notebook_delete_session_note,
            coach::notebook::notebook_training_minutes_summary,
            coach::notebook::auto_log::games::notebook_get_auto_log,
            coach::notebook::auto_log::games::notebook_log_played_games,
            coach::notebook::auto_log::games::notebook_played_games_since,
            coach::notebook::auto_log::games::notebook_record_analysis_time,
            coach::notebook::auto_log::games::notebook_set_auto_log,
            coach::notebook::auto_log::notebook_log_pending_sessions,
            coach::notebook::auto_log::account::notebook_log_account_training,
            coach::notebook::notebook_training_review_offer_facts,
            coach::notebook::notebook_create_training_review,
            coach::notebook::notebook_skip_training_review,
            coach::notebook::notebook_update_training_review,
            coach::notebook::notebook_fill_training_review_facts,
            coach::notebook::notebook_delete_training_review,
            coach::notebook::notebook_list_training_reviews,
            coach::notebook::notebook_get_training_review,
            coach::notebook::notebook_earlier_monthly_ratings,
            coach::notebook::notebook_game_note_facts_summary,
            coach::notebook::notebook_list_coach_changes,
            coach::notebook::notebook_undo_coach_change,
            coach::notebook::notebook_undo_coach_turn,
            coach::notebook::profile::notebook_get_player_profile,
            coach::notebook::profile::notebook_set_player_profile_field,
            coach::notebook::calendar::notebook_list_calendar,
            coach::notebook::calendar::notebook_create_tasks,
            coach::notebook::calendar::notebook_update_task,
            coach::notebook::calendar::notebook_set_task_done,
            coach::notebook::calendar::notebook_set_task_comment,
            coach::notebook::calendar::notebook_delete_task,
            coach::notebook::calendar::notebook_create_event,
            coach::notebook::calendar::notebook_update_event,
            coach::notebook::calendar::notebook_skip_event_day,
            coach::notebook::calendar::notebook_delete_event,
            coach::notebook::calendar::notebook_export_calendar,
            coach::notebook::calendar::notebook_add_proposed_tasks
        ))
        .events(tauri_specta::collect_events!(
            native_databases::NativeDatabaseSelected,
            speech::playback::SpeechPlayback,
            speech::capture::VoiceInput,
            ConvertProgress,
            DatabaseContentFailure,
            ProgressEvent,
            infra::operations::completions::CompletionChanged,
            GameMoveEvent,
            ClockUpdateEvent,
            GameOverEvent,
            infra::game_link::GameLinkPending,
            infra::sign_in_link::SignInLink,
            coach::PersonalTurnEvent,
            coach::personal_bridge::PersonalToolRequest,
            coach::personal_bridge::PersonalToolCancel,
            coach::ScoresheetPhotosDropped,
            library_sync::LibrarySyncChanged,
            second_window::SecondWindowChanged,
            coach::game_comments::CoachGameChanged,
            coach::jobs::CoachJobChanged,
            coach::folder_tools::CoachFolderRenamed,
            pgn_drop::PgnFileDrag
        ));

    #[cfg(debug_assertions)]
    {
        let rendered = specta_builder
            .export_str(Typescript::default().bigint(BigIntExportBehavior::BigInt))
            .map_err(|error| format!("failed to render TypeScript bindings: {error}"))?;
        // Specta leaves spaces at line ends around doc comments, which `git diff --check` refuses.
        let rendered: String = rendered
            .lines()
            .flat_map(|line| [line.trim_end(), "\n"])
            .collect();
        // `atomic_replace` refuses a parent path with `..`, so resolve the repository root here.
        let repository = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .ok_or("the manifest directory has no parent")?;
        crate::infra::fs::write_if_changed(
            &repository.join("src/bindings/generated.ts"),
            &rendered,
        )
        // Debug, not Display: `Error::Io` displays only a renderer-safe "I/O failure", and this
        // CLI export needs the cause.
        .map_err(|error| format!("failed to export TypeScript bindings: {error:?}"))?;
    }

    #[cfg(debug_assertions)]
    if std::env::args_os().any(|argument| argument == "--export-bindings-only") {
        return Ok(());
    }

    // Hoisted so the credential store can be constructed with the bundle identifier below; the
    // `--config` merge that `pnpm dev` applies is already resolved in here.
    let context = tauri::generate_context!();

    let app = tauri::Builder::default()
        .on_window_event(|window, event| {
            if let Err(error) = second_window::handle_window_event(window, event) {
                log::warn!("could not report a change of the second window: {error}");
            }
            if let tauri::WindowEvent::DragDrop(event) = event {
                if let Err(error) = native_databases::handle_drop(window, event) {
                    log::warn!("could not emit the dropped database selection: {error}");
                }
                if let Err(error) = coach::handle_scoresheet_drop(window, event) {
                    log::warn!("could not emit scoresheet photo drop: {error}");
                }
                if let Err(error) = pgn_drop::handle_drop(window, event) {
                    log::warn!("could not emit PGN file drag: {error}");
                }
            }
        })
        // Visibility is not restored: the main window stays hidden until the renderer reveals
        // it through `close_splashscreen` (or the bounded fallback armed in setup), so the
        // user never sees the empty document before the first paint. On Windows restoring a
        // maximized state shows the hidden window for a moment, so the cloak plugin, whose
        // window-ready hook runs first, keeps it undrawn until that reveal.
        .plugin(window_cloak::plugin())
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_process::init())
        .plugin(
            tauri_plugin_log::Builder::default()
                .targets(native_log_targets())
                .max_file_size(NATIVE_LOG_MAX_FILE_SIZE)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepSome(
                    NATIVE_LOG_ROTATION_KEEP,
                ))
                .level(LevelFilter::Info)
                .build(),
        )
        .invoke_handler(specta_builder.invoke_handler())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            log::info!("Setting up application");
            // A debug build that carries the release identifier writes the installed release's
            // databases, engines and keyring entries.  `pnpm dev` merges tauri.dev.conf.json to
            // prevent that; `pnpm tauri dev` and a bare `cargo run` do not, and nothing else in the
            // process would say so.
            if cfg!(debug_assertions) && !app.config().identifier.ends_with(".dev") {
                log::warn!(
                    "development build running under the release identifier {} — it reads and \
                     writes the installed release's data. Start it with `pnpm dev`.",
                    app.config().identifier
                );
            }
            // Credential initialization reaches the filesystem through the same descriptor doors
            // as unix: `ensure_app_owned_default_dir`, the `open_regular_relative` walk, and
            // `atomic_replace_leaf_identified` are all ungated, so Windows materialises
            // `credentials/` and commits the registry instead of failing at the root.
            let app_data = crate::infra::path_authority::AppDataDir::for_app(app.handle())
                .map_err(|error| {
                    log::error!("application data directory could not be acquired: {error}");
                    "application data directory could not be acquired"
                })?;
            let admission = crate::infra::path_authority::admit_instance(app.handle(), &app_data)
                .map_err(|_| {
                "application data directory instance lock could not be acquired"
            })?;
            let app_data_locked = match admission {
                crate::infra::path_authority::InstanceAdmission::Owned(guard) => {
                    let app_data_locked = guard.app_data_locked();
                    app.manage(guard);
                    app_data_locked
                }
                crate::infra::path_authority::InstanceAdmission::Unguarded => false,
                crate::infra::path_authority::InstanceAdmission::HeldElsewhere => {
                    // A launch that only carries a game link hands it to the running instance
                    // and leaves without a dialog; every other refused launch is told why.
                    if infra::game_link_handoff::hand_launch_link_to_owner(&app_data) {
                        std::process::exit(0);
                    }
                    use tauri_plugin_dialog::DialogExt;
                    app.dialog()
                        .message(
                            "ChessRiddle Studio is already open. Switch to its window to continue.",
                        )
                        .title("ChessRiddle Studio is already running")
                        // Skip the window-state exit hook, which would save this refused launch's cache.
                        .show(|_| std::process::exit(0));
                    return Ok(());
                }
            };
            app_data.load_volume_numbers().map_err(|error| {
                log::error!("the volume numbers of stored folders could not be read: {error}");
                "the volume numbers of stored folders could not be read"
            })?;
            app.manage(GameLinkHandoff::start(
                app.handle(),
                &app_data,
                app_data_locked,
            ));
            let launch_link =
                infra::game_link_handoff::launch_link_to_open(&app_data, std::env::args_os());
            infra::appimage_handler::reconcile_in_background();
            // Each credential store backs one optional feature. A store that cannot be opened
            // leaves that feature unavailable for this run instead of keeping the application
            // from starting (f-20261201-05); its registry stays on disk for the next start.
            if let Err(error) = app
                .state::<StudioState>()
                .credentials
                .initialize(&app_data)
            {
                // `Debug`, not `Display`: the display text of a credential failure leaves its
                // cause out.
                log::error!(
                    "Lichess credential storage could not be initialized, Lichess sign-in is unavailable: {error:?}"
                );
            }
            // The keyring may ask for its password, so this runs beside the start.
            let lichess_app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = lichess_app.state::<StudioState>();
                crate::oauth::finish_interrupted_at_start(&state).await;
            });
            let authority_registry = app.path().app_config_dir()?.join("path-authority.json");
            match crate::chessriddle::initialize(app.handle()) {
                Ok(chessriddle) => app
                    .state::<StudioState>()
                    .chessriddle
                    .set(chessriddle)
                    .map_err(|_| "ChessRiddle token owner was already initialized")?,
                Err(error) => log::error!(
                    "ChessRiddle account storage could not be initialized, the ChessRiddle connection is unavailable: {error:?}"
                ),
            }
            match crate::coach::initialize(app.handle()) {
                Ok(coach) => app
                    .state::<StudioState>()
                    .coach
                    .set(coach)
                    .map_err(|_| "Coach was already initialized")?,
                Err(error) => log::error!(
                    "Coach connection storage could not be initialized, Coach is unavailable: {error:?}"
                ),
            }
            app.state::<StudioState>()
                .review_cache
                .configure_for_app(app.handle(), app_data_locked)
                .map_err(|_| "application data directory could not be acquired")?;
            app.state::<StudioState>()
                .notebook
                .configure_for_app(app.handle(), app_data_locked)
                .map_err(|_| "application data directory could not be acquired")?;
            app.state::<StudioState>()
                .material_files
                .configure_for_app(app.handle(), app_data_locked)
                .map_err(|_| "application data directory could not be acquired")?;
            app.state::<StudioState>()
                .practice_sessions
                .configure_for_app(app.handle(), app_data_locked)
                .map_err(|_| "application data directory could not be acquired")?;
            if app_data_locked {
                // Bounded by its two stores: their shutdown ends it.
                let state = app.state::<StudioState>();
                tauri::async_runtime::spawn(coach::puzzle_notes::copy_old_notes_at_start(
                    Arc::clone(&state.practice_sessions),
                    Arc::clone(&state.notebook),
                ));
            }
            app.state::<StudioState>()
                .saved_conversations
                .configure_for_app(app.handle(), app_data_locked)
                .map_err(|_| "application data directory could not be acquired")?;
            app.state::<StudioState>()
                .repertoire_checks
                .configure_for_app(app.handle(), app_data_locked)
                .map_err(|_| "application data directory could not be acquired")?;
            app.state::<StudioState>().pgn_repository.initialize_practice(
                crate::infra::path_authority::ensure_app_owned_default_dir(
                    &app_data,
                    crate::infra::path_authority::AppOwnedDefaultRoot::Practice,
                )?,
            )?;
            // Version history is optional: without its directory Studio runs without versions.
            let version_directory = crate::infra::path_authority::ensure_app_owned_default_dir(
                &app_data,
                crate::infra::path_authority::AppOwnedDefaultRoot::VersionHistory,
            );
            if let Err(error) = &version_directory {
                log::warn!("version history is unavailable: {error}");
            }
            let version_store = version_directory
                .ok()
                .map(|directory| Arc::new(crate::version_history::store::VersionStore::open(directory)));
            if let Some(store) = version_store.clone() {
                app.state::<StudioState>()
                    .pgn_repository
                    .initialize_version_history(Arc::clone(&store))?;
                app.state::<StudioState>()
                    .database_repository
                    .initialize_version_history(store);
            }
            // Stored position counts are optional: without their directory the counts are kept
            // for the session only.
            match crate::infra::path_authority::ensure_app_owned_default_dir(
                &app_data,
                crate::infra::path_authority::AppOwnedDefaultRoot::PositionStatistics,
            ) {
                Ok(directory) => app
                    .state::<StudioState>()
                    .search_cache
                    .position_counts
                    .attach_directory(directory),
                Err(error) => {
                    log::warn!("stored position statistics are unavailable: {error}");
                }
            }
            // Voice output is optional: without its directory only the voice stays silent.
            let voice_dir = match crate::infra::path_authority::ensure_app_owned_default_dir(
                &app_data,
                crate::infra::path_authority::AppOwnedDefaultRoot::VoiceClips,
            ) {
                Ok(directory) => {
                    let directory = Arc::new(directory);
                    app.state::<StudioState>()
                        .voice
                        .attach_directory(Arc::clone(&directory));
                    Some(directory)
                }
                Err(error) => {
                    log::warn!("the voice directory is unavailable: {error}");
                    None
                }
            };
            #[cfg(target_os = "macos")]
            let mut authority = {
                let launch_root =
                    crate::infra::path_authority::initialize_engine_launch_root(&app_data)
                        .map_err(|error| {
                            format!("engine launch root initialization failed: {error}")
                        })?;
                crate::infra::path_authority::PathAuthority::open_for_app(
                    authority_registry,
                    vec![],
                    Some(launch_root),
                )
                .map_err(|error| format!("path authority initialization failed: {error}"))?
            };
            #[cfg(not(target_os = "macos"))]
            let mut authority = crate::infra::path_authority::PathAuthority::open_for_app(
                authority_registry,
                vec![],
                (),
            )
            .map_err(|error| format!("path authority initialization failed: {error}"))?;
            let startup_sweeps_enabled = app_data_locked;
            authority.set_engine_image_sweep_root(app_data_locked.then_some(app_data));
            let legacy_migrations =
                crate::infra::path_authority::with_app_default_lookups(app.handle(), |lookups| {
                    authority.recover_folder_switch_journals(lookups);
                    Ok::<_, Error>(authority.plan_legacy_default_migrations(lookups))
                })
                .map_err(|error| format!("folder switch recovery failed: {error}"))?;
            let pending_legacy_migrations = app
                .state::<StudioState>()
                .folder_switch
                .raise_migration_gates(legacy_migrations);
            app.state::<StudioState>()
                .pgn_path_authority
                .install(authority)
                .map_err(|_| "path authority lock poisoned")?;
            app.manage(coach::ScoresheetPhotoSweep::start(
                app.handle(),
                app.state::<StudioState>().pgn_path_authority.clone(),
                app.state::<StudioState>().folder_switch.clone(),
                Arc::clone(&app.state::<StudioState>().startup_owners_reconciled),
                version_store,
                startup_sweeps_enabled,
            ));
            infra::archive_staging_sweep::start(
                crate::infra::path_authority::AppDataDir::for_app(app.handle()),
                &app.state::<StudioState>(),
                startup_sweeps_enabled,
            );
            if !pending_legacy_migrations.is_empty() {
                let migration_state = app.state::<StudioState>().core.clone();
                let migration_dirs =
                    crate::infra::path_authority::DefaultDirSource::App(app.handle().clone());
                let handle = tauri::async_runtime::spawn(async move {
                    workspace_commands::run_legacy_default_migrations(
                        migration_state,
                        migration_dirs,
                        pending_legacy_migrations,
                    )
                    .await;
                });
                app.state::<StudioState>()
                    .folder_switch
                    .set_migration_task(handle);
            }
            db::linked_collections::initialize(app.handle(), &app.state::<StudioState>())
                .map_err(|error| format!("collection service initialization failed: {error}"))?;

            // #[cfg(any(windows, target_os = "macos"))]
            // set_shadow(&app.get_webview_window("main").unwrap(), true).unwrap();

            specta_builder.mount_events(app);

            let library_sync =
                crate::library_sync::initialize(app.handle(), &app.state::<StudioState>())
                    .map_err(|error| format!("Library sync initialization failed: {error}"))?;
            app.state::<StudioState>()
                .library_sync
                .set(library_sync)
                .map_err(|_| "Library sync was already initialized")?;

            // sound-startup — sliced by sound_startup_keeps_all_four_outcomes_distinguishable
            let (port, lifecycle) =
                match crate::infra::path_authority::ResourceDir::for_app(app.handle()) {
                    Err(error) => {
                        log::warn!("sound resource root could not be resolved: {error}");
                        (0, SoundServerLifecycle::new(None, None))
                    }
                    Ok(resource_dir) => {
                        match crate::infra::path_authority::open_app_owned_resource_dir(
                            &resource_dir,
                        ) {
                            Err(error) if error.is_missing_entry() => {
                                log::info!(
                                    "no bundled sound resources found, sound stays disabled"
                                );
                                (0, SoundServerLifecycle::new(None, None))
                            }
                            Err(error) => {
                                log::warn!("bundled sound resources could not be opened: {error}");
                                (0, SoundServerLifecycle::new(None, None))
                            }
                            Ok(sound_dir) => {
                                let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel();
                                // Port 0 means "no sound server"; the renderer skips playback rather
                                // than requesting http://127.0.0.1:0/. A construction failure is logged
                                // because it is otherwise indistinguishable from a build without sound
                                // resources — that silence is how the reactor panic in this very call
                                // reached a release.
                                match sound::create_sound_server(sound_dir, voice_dir, shutdown_rx)
                                {
                                    Ok((port, server)) => {
                                        let join = tauri::async_runtime::spawn(server);
                                        (
                                            port,
                                            SoundServerLifecycle::new(
                                                Some(shutdown_tx),
                                                Some(join),
                                            ),
                                        )
                                    }
                                    Err(error) => {
                                        log::error!("sound server could not be started: {error}");
                                        (0, SoundServerLifecycle::new(None, None))
                                    }
                                }
                            }
                        }
                    }
                };
            app.manage(sound::SoundServerPort(port));
            app.manage(lifecycle);
            // sound-startup-end — sliced by sound_startup_keeps_all_four_outcomes_distinguishable

            // WebKitGTK only follows a desktop light/dark switch through GtkSettings.
            system_appearance::follow_desktop_color_scheme();

            // A link this launch was started with waits in the queue until the renderer's
            // startup drain. The log line never contains the link.
            if let Some(link) = launch_link {
                if accept_game_link(app.handle(), &link) == infra::game_link::Intake::Queued {
                    log::info!("queued a game link from the command line");
                }
            }

            app.manage(MainWindowReveal::default());
            let main_window = app
                .config()
                .app
                .windows
                .first()
                .ok_or("main window configuration is missing")?;
            app.manage(second_window::ReportedScreen::default());
            let opener = app.handle().clone();
            let main_window =
                tauri::WebviewWindowBuilder::from_config(app.handle(), main_window)?
                    .on_new_window(move |url, features| {
                        second_window::open(&opener, &url, features)
                    })
                    .on_page_load(|window, payload| {
                        second_window::end_with_document(window.app_handle(), payload.event())
                    })
                    .build()?;
            second_window::allow_scripted_open(&main_window);
            arm_main_window_reveal_fallback(app.handle().clone());

            log::info!("Finished rust initialization");

            Ok(())
        })
        .build(context)?;

    // The OS credential manager is shared by every build on the machine, so the store is
    // constructed with the running bundle identifier. Build the application and its logging
    // plugin before the process-lifetime clients so startup can record construction failures.
    let app_state = StudioState::try_new(Arc::new(crate::credentials::CredentialManager::new(
        Arc::new(crate::credentials::OsCredentialStore::new(
            &app.config().identifier,
        )),
    )))
    .map_err(|error| {
        log::error!("application state could not be initialized: {error}");
        error
    })?;
    manage_state(&app, app_state);
    // The endgame trainer's tablebase service; its tables are built on first use, and its
    // downloaded sets are read from the app-owned endgame-tables directory.
    let endgame_handle = app.handle().clone();
    app.manage(Arc::new(endgame::EndgameTables::new(
        endgame::AppOwnedSetDirectory::new(move || {
            crate::infra::path_authority::AppDataDir::for_app(&endgame_handle)
        }),
    )));
    app.manage(ExitGuard::default());
    app.manage(RestartAtExit::default());
    app.run({
        move |app, event| {
            if let tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } = &event
            {
                cancel_destroyed_window_operations(&app.state::<StudioState>(), label);
                second_window::end_with_main_window(app, label);
            }
            // macOS delivers a clicked link to the running or starting application as an event,
            // never as an argument.
            #[cfg(target_os = "macos")]
            {
                if let tauri::RunEvent::Opened { urls } = &event {
                    for url in urls {
                        accept_game_link(app, url.as_str());
                    }
                }
            }
            // The plugins have had this event already, so the window state is saved.
            if let tauri::RunEvent::Exit = &event {
                restart_if_wanted(app);
            }
            let tauri::RunEvent::ExitRequested { api, .. } = &event else {
                return;
            };
            match app.state::<ExitGuard>().request() {
                ExitDecision::StartCleanup => api.prevent_exit(),
                ExitDecision::PreventExit => {
                    api.prevent_exit();
                    return;
                }
                ExitDecision::AllowExit => return,
            }
            // Tao calls `process::exit` from inside `run()`, so nothing after
            // this point gets a second chance: the event loop has to stay
            // alive until the children are reaped.
            let app_handle = app.clone();
            tauri::async_runtime::spawn(async move {
                clean_up_before_exit(&app_handle).await;
                // Unconditional, and outside the budget: a cleanup that hung
                // or panicked must never leave a windowless process running.
                app_handle.state::<ExitGuard>().finish();
                app_handle.exit(0);
            });
        }
    });

    Ok(())
}

#[tauri::command]
#[specta::specta]
fn is_bmi2_compatible() -> bool {
    #[cfg(any(target_arch = "x86", target_arch = "x86_64"))]
    if is_x86_feature_detected!("bmi2") {
        return true;
    }
    false
}

#[tauri::command]
#[specta::specta]
fn memory_size() -> u32 {
    // `new_all` would also read every process, disk and network, on the window's own thread.
    let mut system = sysinfo::System::new();
    system.refresh_memory();
    let total_bytes = system.total_memory();
    (total_bytes / 1024 / 1024) as u32
}

#[cfg(test)]
mod native_window_operation_wiring_tests {
    use super::*;

    #[test]
    fn previous_document_command_uses_actual_owner_and_shared_analysis_signal() {
        use crate::infra::blocking::source_scan::body_at_indent;
        let source = include_str!("main.rs");
        let command = body_at_indent(source, "fn release_previous_document_operations(");
        assert_eq!(command.matches("window.label()").count(), 1, "{command}");
        let compact: String = command.chars().filter(|c| !c.is_whitespace()).collect();
        assert!(compact.contains("letlabel=window.label();"), "{command}");
        assert!(compact.contains("letreleased=release_previous_document_operations_in_registry(&state.operations,&state.engine_supervisor,label,)"), "{command}");
        assert!(
            compact.contains("letaborted=state.game_manager.abort_owner_games(label).await;"),
            "{command}"
        );
        assert!(
            compact.contains("state.live_results.end_reader();"),
            "{command}"
        );
        for signature in [
            "fn release_previous_document_operations_in_registry(",
            "fn cancel_destroyed_window_operations_in_registry(",
        ] {
            let body = body_at_indent(source, signature);
            assert_eq!(
                body.matches("signal_cancelled_analyses(supervisor, &cancelled)")
                    .count(),
                1,
                "{body}"
            );
        }
        let signal = body_at_indent(source, "fn signal_cancelled_analyses(");
        assert!(
            signal.contains("chess::cancel_analysis_engine(supervisor, &operation.id)"),
            "{signal}"
        );
        let destroy = body_at_indent(source, "fn cancel_destroyed_window_operations(");
        assert!(destroy.contains("&state.engine_supervisor"), "{destroy}");
        // A sign-in waits for a person in a browser: the window's end and the end of its
        // document both end the ones it started. Pending dropped-photo grants are window-owned
        // and cleared on the same two lifecycle boundaries.
        assert!(
            destroy.contains("state.sign_ins.cancel_window(label);"),
            "{destroy}"
        );
        assert!(
            destroy.contains("coach::clear_window_dropped_photos(state, label);"),
            "{destroy}"
        );
        assert!(
            destroy.contains("coach::material_file::clear_window_chosen_files(state, label);"),
            "{destroy}"
        );
        // A voice recording holds the microphone: it ends on the same two boundaries.
        assert!(
            destroy.contains("state.speech.end_window_sessions(label);"),
            "{destroy}"
        );
        assert!(
            command.contains("state.sign_ins.cancel_window(label);"),
            "{command}"
        );
        assert!(
            command.contains("coach::clear_window_dropped_photos(&state, label);"),
            "{command}"
        );
        assert!(
            command.contains("coach::material_file::clear_window_chosen_files(&state, label);"),
            "{command}"
        );
        assert!(
            command.contains("state.speech.end_window_sessions(label);"),
            "{command}"
        );
        let prod = crate::infra::blocking::source_scan::production_region(source);
        assert!(
            prod.contains("coach::handle_scoresheet_drop(window, event)"),
            "main.rs production code must register coach::handle_scoresheet_drop in the window DragDrop handler"
        );
        let drag_drop = body_at_indent(
            &prod,
            "if let tauri::WindowEvent::DragDrop(event) = event {",
        );
        assert!(
            drag_drop.contains("pgn_drop::handle_drop(window, event)"),
            "main.rs production code must register pgn_drop::handle_drop in the window DragDrop handler: {drag_drop}"
        );
        let cancel = body_at_indent(include_str!("chess.rs"), "pub async fn cancel_analysis(");
        assert!(
            cancel.contains("cancel_analysis_engine(&state.engine_supervisor, &id)"),
            "{cancel}"
        );
    }

    #[tokio::test]
    async fn lifecycle_cancellation_signals_the_exact_supervised_analysis() {
        for destroyed in [false, true] {
            let operations = OperationRegistry::default();
            let supervisor = crate::engine::EngineSupervisor::default();
            let id = operations.prepare_analysis("main", "tab").unwrap();
            let lease = operations
                .claim_analysis(&id, "main", "tab", "analysis")
                .unwrap();
            let other_id = operations.prepare_analysis("other", "tab").unwrap();
            let other_lease = operations
                .claim_analysis(&other_id, "other", "tab", "other analysis")
                .unwrap();
            let mut processes = Vec::new();
            for id in [&id, &other_id] {
                let key = crate::engine::EngineKey::new("analysis".into(), id.clone()).unwrap();
                let (actor, _) = crate::engine::EngineActor::recording_test_actor(&[]);
                processes.push(
                    supervisor
                        .replace_handle(
                            key,
                            actor,
                            id.clone(),
                            crate::infra::path_authority::PathRef {
                                id: "test-engine".into(),
                            },
                        )
                        .await
                        .unwrap(),
                );
            }

            if destroyed {
                cancel_destroyed_window_operations_in_registry(&operations, &supervisor, "main");
            } else {
                release_previous_document_operations_in_registry(&operations, &supervisor, "main")
                    .unwrap();
            }
            assert!(lease.token().is_cancelled());
            assert!(!other_lease.token().is_cancelled());
            assert!(processes[0]
                .cancelled
                .load(std::sync::atomic::Ordering::SeqCst));
            // Publication consults the supervisor signal independently of the registry token.
            assert!(!processes[0].try_publish(|| Ok::<_, Error>(())).unwrap());
            assert!(processes[1].try_publish(|| Ok::<_, Error>(())).unwrap());
            supervisor.terminate_all().await.unwrap();
        }
    }

    #[test]
    fn previous_document_sweep_returns_typed_registry_failure() {
        let operations = OperationRegistry::default();
        operations.poison_for_test();
        assert!(matches!(
            release_previous_document_operations_in_registry(
                &operations,
                &crate::engine::EngineSupervisor::default(),
                "main"
            ),
            Err(Error::Conflict(_))
        ));
    }

    #[test]
    fn destroyed_window_dispatches_its_actual_label() {
        let source = include_str!("main.rs");
        let event_loop = source
            .split("move |app, event| {")
            .nth(1)
            .expect("application event loop must exist")
            .split("let tauri::RunEvent::ExitRequested")
            .next()
            .expect("window event branch must precede exit handling");
        assert!(event_loop.contains("WindowEvent::Destroyed"));
        assert!(event_loop.contains("cancel_destroyed_window_operations"));
        assert!(event_loop.contains(", label);"));
        assert!(!event_loop
            .contains("cancel_destroyed_window_operations(&app.state::<StudioState>(), \"main\")"));
    }

    #[tokio::test]
    async fn destroyed_window_core_cancels_held_worker_but_not_other_owners() {
        let operations = OperationRegistry::default();
        let destroyed_ticket = operations.prepare_read("destroyed").unwrap();
        let destroyed = operations
            .claim_read(&destroyed_ticket, "destroyed", "held worker")
            .unwrap();
        let other_ticket = operations.prepare_read("other").unwrap();
        let other = operations
            .claim_read(&other_ticket, "other", "other worker")
            .unwrap();
        let accepted = operations.accept("accepted").unwrap();

        let cancellation = destroyed.token();
        let worker_token = cancellation.clone();
        let (started_tx, started_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let worker = tokio::spawn(crate::infra::operations::run_native_operation(
            destroyed,
            "held worker",
            async move {
                BLOCKING_GATEWAY
                    .spawn_cancellable(worker_token, move |token| {
                        let _ = started_tx.send(());
                        release_rx
                            .recv_timeout(Duration::from_secs(5))
                            .map_err(|_| Error::Conflict("test worker release timed out".into()))?;
                        if token.is_cancelled() {
                            Err::<(), _>(Error::Cancellation)
                        } else {
                            Ok(())
                        }
                    })
                    .await
            },
        ));
        tokio::time::timeout(Duration::from_secs(5), started_rx)
            .await
            .unwrap()
            .unwrap();

        cancel_destroyed_window_operations_in_registry(
            &operations,
            &crate::engine::EngineSupervisor::default(),
            "destroyed",
        );

        assert!(cancellation.is_cancelled());
        assert!(operations
            .outstanding_labels()
            .unwrap()
            .contains(&"held worker".to_string()));
        assert!(!other.token().is_cancelled());
        assert!(!accepted.token().is_cancelled());
        release_tx.send(()).unwrap();
        assert!(matches!(
            tokio::time::timeout(Duration::from_secs(5), worker)
                .await
                .unwrap()
                .unwrap(),
            Err(Error::Cancellation)
        ));
        assert!(!operations
            .outstanding_labels()
            .unwrap()
            .contains(&"held worker".to_string()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn native_log_targets_never_include_the_webview() {
        use crate::infra::blocking::source_scan::body_at_indent;

        assert_eq!(
            NATIVE_LOG_SINKS,
            &[NativeLogSink::Stdout, NativeLogSink::LogDir]
        );
        assert_eq!(native_log_sinks(), &[NativeLogSink::Stdout]);
        assert_eq!(native_log_targets().len(), native_log_sinks().len());
        let _ = target_for_sink(NativeLogSink::LogDir);
        assert_eq!(APP_LOG_FILE_STEM, "chessriddle-studio");
        assert_eq!(APP_LOG_FILE_NAME, "chessriddle-studio.log");
        assert_eq!(APP_LOG_FILE_NAME, format!("{APP_LOG_FILE_STEM}.log"));
        assert_eq!(NATIVE_LOG_MAX_FILE_SIZE, 2 * 1024 * 1024);
        assert_eq!(NATIVE_LOG_ROTATION_KEEP, 2);

        let source = include_str!("main.rs");
        let sinks = body_at_indent(source, "fn native_log_sinks()");
        let map = body_at_indent(source, "fn target_for_sink(");
        let targets = body_at_indent(source, "fn native_log_targets()");
        let opener = body_at_indent(source, "fn open_app_log_blocking(");
        assert!(
            !sinks.contains("Webview") && !map.contains("Webview") && !targets.contains("Webview"),
            "a path-bearing native log must not have a webview sink"
        );
        assert!(
            targets.contains("native_log_sinks()") && targets.contains("target_for_sink"),
            "plugin sinks must be exactly NativeLogSink, which has no webview: {targets}"
        );
        assert!(
            map.contains("APP_LOG_FILE_STEM") && opener.contains("APP_LOG_FILE_NAME"),
            "log-dir uses the plugin stem; open_app_log reads the derived active file"
        );
        assert!(
            !map.contains("APP_LOG_FILE_NAME"),
            "LogDir file_name is the stem; the plugin appends .log: {map}"
        );

        let main = body_at_indent(source, "fn main()");
        assert!(
            main.contains("native_log_targets()"),
            "the plugin must take sinks only from native_log_targets: {main}"
        );
        assert!(
            !main.contains("TargetKind::Webview"),
            "main must not reintroduce the webview log target: {main}"
        );
        assert!(
            main.contains(".max_file_size(NATIVE_LOG_MAX_FILE_SIZE)"),
            "the plugin must take the named max-file-size bound: {main}"
        );
        assert!(
            main.contains("RotationStrategy::KeepSome(")
                && main.contains("NATIVE_LOG_ROTATION_KEEP"),
            "the plugin must keep the named archive count: {main}"
        );
    }

    #[test]
    fn main_dispatches_scoresheet_pdf_helper_as_first_statement() {
        use crate::infra::blocking::source_scan::{body_at_indent, compact, normalise, Literals};

        let source = include_str!("main.rs");
        let main = body_at_indent(source, "fn main()");
        let normalised = normalise(main, Literals::Keep);
        let opening = normalised
            .find('{')
            .expect("fn main must have an opening brace");
        let body = compact(&normalised[opening + 1..]);
        let expected_prefix = compact(
            "if let Some(code) = coach::scoresheet_pdf::maybe_run_from_args() { std::process::exit(code); }",
        );
        assert!(
            body.starts_with(&expected_prefix),
            "helper dispatch must be the very first statement of fn main(): {body}"
        );
    }

    #[test]
    fn exit_requests_are_blocked_until_cleanup_is_done() {
        let guard = ExitGuard::default();
        assert!(
            matches!(guard.request(), ExitDecision::StartCleanup),
            "the first request must run the cleanup"
        );
        assert!(
            matches!(guard.request(), ExitDecision::PreventExit),
            "a second request must remain blocked while cleanup runs"
        );
        assert!(guard.finish(), "the held exit has to be carried out");
        assert!(matches!(guard.request(), ExitDecision::AllowExit));
    }

    #[test]
    fn a_cleanup_without_a_held_exit_leaves_the_process_to_its_caller() {
        let guard = ExitGuard::default();
        assert_eq!(guard.request(), ExitDecision::StartCleanup);
        assert!(!guard.finish());
        assert_eq!(guard.request(), ExitDecision::AllowExit);
    }

    #[test]
    fn memory_size_reads_the_memory_alone() {
        use crate::infra::blocking::source_scan::body_at_indent;
        assert!(memory_size() > 0);
        let body = body_at_indent(include_str!("main.rs"), "fn memory_size()");
        assert!(!body.contains("System::new_all("), "{body}");
    }

    #[test]
    fn the_restarted_process_gets_no_argument_of_this_one() {
        let mut environment = tauri::Env::default();
        environment.args_os = ["studio", "chessriddle-studio://import?url=x"]
            .map(std::ffi::OsString::from)
            .to_vec();
        assert_eq!(restart_environment(environment).args_os, ["studio"]);
    }

    #[test]
    fn a_wanted_restart_happens_only_at_the_exit_event_after_the_guard() {
        use crate::infra::blocking::source_scan::body_at_indent;
        let source = include_str!("main.rs");
        let main = body_at_indent(source, "fn main()");
        assert_eq!(main.matches("restart_if_wanted(app);").count(), 1);
        assert!(main.contains(
            "if let tauri::RunEvent::Exit = &event {\n                restart_if_wanted(app);"
        ));
        assert!(body_at_indent(source, "fn restart_if_wanted(")
            .contains("tauri::process::restart(&restart_environment(app.env()));"));
    }
}

#[cfg(test)]
mod blocking_offload_scans {
    use crate::infra::blocking::source_scan::{
        body_at_indent, enclosing_function, file_workspace_source, for_each_production_region,
        fs_source,
    };

    /// The `db` command modules followed by `db/mod.rs`, scanned as one source: the
    /// command surface is split across these files, and each definition exists once.
    const DB_SOURCES: &str = concat!(
        include_str!("db/import.rs"),
        "\n",
        include_str!("db/queries.rs"),
        "\n",
        include_str!("db/player_statistics.rs"),
        "\n",
        include_str!("db/player_tournaments.rs"),
        "\n",
        include_str!("db/tournament_cross_table.rs"),
        "\n",
        include_str!("db/player_elo_fill.rs"),
        "\n",
        include_str!("db/deletion.rs"),
        "\n",
        include_str!("db/export.rs"),
        "\n",
        include_str!("db/merge.rs"),
        "\n",
        include_str!("db/mod.rs"),
    );

    /// The runner in `db/mod.rs` every ticketed database conversion goes through. The scans check
    /// its gate, claim and gateway once, and each command's call of it.
    const TICKETED_CONVERSION_RUNNER: &str = "run_ticketed_conversion";

    fn ticketed_conversion_runner() -> &'static str {
        body_at_indent(
            include_str!("db/mod.rs"),
            &format!("async fn {TICKETED_CONVERSION_RUNNER}<"),
        )
    }

    /// Byte offset of the `)` matching the `(` at `open`. Shared so the gateway-closure scan
    /// and the engine-image lock-across-read scan cannot diverge.
    fn closing_paren(source: &str, open: usize) -> Option<usize> {
        let mut depth = 0usize;
        for (offset, character) in source[open..].char_indices() {
            match character {
                '(' => depth += 1,
                ')' => {
                    depth -= 1;
                    if depth == 0 {
                        return Some(open + offset);
                    }
                }
                _ => {}
            }
        }
        None
    }

    /// The argument text of the `BLOCKING_GATEWAY.spawn*(…)` call in `body`. Position alone is
    /// not enough: `BLOCKING_GATEWAY.spawn(|| Ok(())).await?;` followed by a direct call to the
    /// worker puts that call after the gateway token and still runs it on the command future.
    fn gateway_closure(body: &'static str, signature: &str) -> &'static str {
        let gateway = body
            .find("BLOCKING_GATEWAY")
            .unwrap_or_else(|| panic!("{signature} must acquire BLOCKING_GATEWAY: {body}"));
        let rest = &body[gateway..];
        let spawn = rest
            .find(".spawn")
            .unwrap_or_else(|| panic!("{signature} must call .spawn on the gateway: {body}"));
        let open = spawn
            + rest[spawn..]
                .find('(')
                .unwrap_or_else(|| panic!("{signature} must open the spawn call: {body}"));
        let close = closing_paren(rest, open)
            .unwrap_or_else(|| panic!("{signature} has an unbalanced spawn call: {body}"));
        &rest[open + 1..close]
    }

    fn call_arguments<'a>(body: &'a str, signature: &str, call: &str) -> &'a str {
        let start = body
            .find(call)
            .unwrap_or_else(|| panic!("{signature} must call {call}: {body}"));
        let rest = &body[start..];
        let open = rest
            .find('(')
            .unwrap_or_else(|| panic!("{signature} must open the {call} call: {body}"));
        let close = closing_paren(rest, open)
            .unwrap_or_else(|| panic!("{signature} has an unbalanced {call} call: {body}"));
        &rest[open + 1..close]
    }

    /// `body_at_indent` panics when its needle is absent. Runtime-generic
    /// helpers are `fn name<R: …>(`, so the plain `fn {name}(` needle misses
    /// them. Prefer the generic form when it exists. One copy for every scan;
    /// `_blocking` workers reach it through `blocking_fn_signature`, which adds
    /// the suffix and the check that it survived resolution.
    fn fn_signature(source: &str, name: &str) -> String {
        let generic = format!("fn {name}<");
        if source.contains(&generic) {
            generic
        } else {
            format!("fn {name}(")
        }
    }

    /// The `_blocking` needle for `name`, with the one rule that the resolved signature really
    /// targets the worker rather than the command it wraps. Asserted here rather than at each
    /// caller: at the 21-name loop below the name is a loop variable and the only other check
    /// is that the body is non-empty, so a dropped suffix would resolve `fn get_db_info(`
    /// against the command and silently retire that half of the scan for every name.
    fn blocking_fn_signature(source: &str, name: &str) -> String {
        let signature = fn_signature(source, &format!("{name}_blocking"));
        assert!(
            signature.ends_with("_blocking(") || signature.ends_with("_blocking<"),
            "the resolved needle must target {name}_blocking, not the command it wraps: \
             {signature}"
        );
        signature
    }

    /// Follow either the direct gateway dispatch used by transient reads or the accepted helper
    /// dispatch used by completion-owned commands. The worker must occur exactly once and inside
    /// the dispatched argument, so removing real delegation or adding a second direct call fails.
    fn assert_offloads(source: &'static str, signature: &str, worker: &str) {
        let body = body_at_indent(source, signature);
        assert_body_offloads(body, signature, worker);
    }

    fn command_dispatch_body(source: &'static str, name: &str) -> &'static str {
        let generic = format!("pub async fn {name}<");
        let signature = if source.contains(&generic) {
            generic
        } else {
            format!("pub async fn {name}(")
        };
        let body = body_at_indent(source, &signature);
        let core_call = format!("{name}_command_core(");
        if body.contains(&core_call) {
            assert_eq!(body.matches(&core_call).count(), 1, "{body}");
            assert!(!body.contains(&format!("{name}_blocking(")), "{body}");
            body_at_indent(source, &format!("async fn {name}_command_core"))
        } else {
            body
        }
    }

    /// The arguments of the call that hands a command's work to a blocking thread: a shared
    /// dispatcher where the command uses one, otherwise its own gateway call.
    fn dispatch_arguments(body: &'static str, signature: &str) -> &'static str {
        for dispatcher in ["run_accepted_blocking", TICKETED_CONVERSION_RUNNER] {
            if body.contains(&format!("{dispatcher}(")) {
                return call_arguments(body, signature, dispatcher);
            }
        }
        gateway_closure(body, signature)
    }

    fn assert_body_offloads(body: &'static str, signature: &str, worker: &str) {
        let call = format!("{worker}(");
        let occurrences = body.matches(call.as_str()).count();
        assert_eq!(
            occurrences, 1,
            "{signature} must call {call} exactly once, so the closure scan cannot be \
             satisfied while a second call runs on the command future: {body}"
        );
        let closure = dispatch_arguments(body, signature);
        assert!(
            closure.contains(call.as_str()),
            "{signature} must call {call} inside its native dispatch, not on the command \
             future; dispatched arguments were {closure:?}: {body}"
        );
    }

    #[test]
    fn accepted_blocking_helper_owns_the_real_gateway_dispatch() {
        let operations = include_str!("infra/operations.rs");
        let body = body_at_indent(operations, "pub async fn run_accepted_blocking");
        let accept = body
            .find("registry.accept(label)")
            .expect("accepted admission");
        let native = body
            .find("run_native_operation(lease")
            .expect("native workflow ownership");
        let gateway = body
            .find("BLOCKING_GATEWAY")
            .expect("blocking gateway dispatch");
        let workflow = gateway_closure(body, "run_accepted_blocking");
        assert!(accept < native && native < gateway, "{body}");
        assert_eq!(workflow.trim(), "workflow", "{body}");
    }

    #[test]
    fn download_claims_record_their_progress_id_and_webview_owner_once() {
        let fs = fs_source();
        let file_command = body_at_indent(fs, "pub async fn download_file(");
        assert_eq!(
            file_command.matches("download_file_runtime(").count(),
            1,
            "{file_command}"
        );
        assert_eq!(
            file_command.matches("window.label()").count(),
            1,
            "{file_command}"
        );
        assert_eq!(
            file_command.matches("claim_download(").count(),
            0,
            "{file_command}"
        );
        for (source, signature, owner, label, progress_id, admission_key, exclusive) in [
            (
                fs,
                "async fn download_file_runtime<",
                "owner",
                "download publication",
                "id",
                "id",
                false,
            ),
            (
                fs,
                "async fn download_lichess_games_runtime<",
                "owner",
                "download_lichess_games",
                "job_id",
                "admission_key",
                true,
            ),
            (
                include_str!("chesscom.rs"),
                "async fn download_chess_com_games_runtime<",
                "owner",
                "download_chess_com_games",
                "job_id",
                "admission_key",
                true,
            ),
        ] {
            let body = body_at_indent(source, signature);
            assert_eq!(
                body.matches("claim_download(").count(),
                1,
                "{signature}: {body}"
            );
            let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
            let compact_label: String = label.chars().filter(|c| !c.is_whitespace()).collect();
            assert!(
                compact.contains(&format!(
                    "claim_download(&job_id,{owner},\"{compact_label}\",&{progress_id},&{admission_key},{exclusive},"
                )),
                "{signature}: {body}"
            );
        }

        let lichess_command = body_at_indent(
            include_str!("infra/operations/accounts.rs"),
            "async fn import_account_games(",
        );
        assert_eq!(
            lichess_command.matches("window.label()").count(),
            1,
            "{lichess_command}"
        );
        let lichess = body_at_indent(fs, "async fn download_lichess_games_runtime<");
        assert_eq!(
            lichess
                .chars()
                .filter(|character| !character.is_whitespace())
                .collect::<String>()
                .matches("format!(\"lichess_")
                .count(),
            1,
            "{lichess}"
        );
        assert!(
            lichess.find("let admission_key =").unwrap() < lichess.find("claim_download(").unwrap(),
            "{lichess}"
        );
        let compact: String = lichess.chars().filter(|c| !c.is_whitespace()).collect();
        assert!(
            compact.contains(
                "letadmission_key=format!(\"lichess_{}\",crate::lichess::lichess_user_segment(&player)?.to_ascii_lowercase());"
            ),
            "{lichess}"
        );
        assert!(
            compact.contains("download_to_destination(&job_id,"),
            "{lichess}"
        );
        let destination = body_at_indent(fs, "async fn download_to_destination_inner<");
        let compact_destination: String =
            destination.chars().filter(|c| !c.is_whitespace()).collect();
        assert!(
            compact_destination.contains(
                "begin_progress_with_count(&state.progress_state,app,id.to_owned(),initial_count,)"
            ),
            "{destination}"
        );

        let chesscom = include_str!("chesscom.rs");
        let command = body_at_indent(chesscom, "async fn download_chess_com_games_runtime<");
        assert_eq!(
            command.matches("format!(\"chesscom_").count(),
            1,
            "{command}"
        );
        assert!(
            command.find("let admission_key =").unwrap() < command.find("claim_download(").unwrap(),
            "{command}"
        );
        let compact: String = command.chars().filter(|c| !c.is_whitespace()).collect();
        assert!(
            compact
                .contains("letadmission_key=format!(\"chesscom_{}\",player.to_ascii_lowercase());"),
            "{command}"
        );
        assert!(
            compact.contains("download_chess_com_games_core(destination,filename,job_id,"),
            "{command}"
        );
        let core = body_at_indent(chesscom, "async fn download_chess_com_games_core<");
        assert!(
            core.contains(
                "begin_progress_with_count(&state.progress_state, &app, job_id, initial_count)"
            ),
            "{core}"
        );
        assert!(!core.contains("format!(\"chesscom_"), "{core}");

        // The opponent import claims under its ticket, which is also its progress id.
        let opponents = include_str!("infra/operations/opponents.rs");
        let opponent_command = body_at_indent(opponents, "pub async fn import_opponent_games(");
        assert_eq!(
            opponent_command.matches("window.label()").count(),
            1,
            "{opponent_command}"
        );
        assert_eq!(
            opponent_command.matches("claim_download(").count(),
            0,
            "{opponent_command}"
        );
        let opponent_runtime = body_at_indent(opponents, "async fn import_opponent_games_runtime<");
        assert_eq!(
            opponent_runtime.matches("claim_download(").count(),
            1,
            "{opponent_runtime}"
        );
        let compact: String = opponent_runtime
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();
        assert!(
            compact.contains(
                "claim_download(&ticket,owner,\"import_opponent_games\",&ticket,&admission_key,true,"
            ),
            "{opponent_runtime}"
        );
        assert!(
            opponent_runtime.find("let admission_key =").unwrap()
                < opponent_runtime.find("claim_download(").unwrap(),
            "{opponent_runtime}"
        );
        assert!(
            opponent_runtime
                .contains("begin_progress(&state.progress_state, &app, ticket.clone())"),
            "{opponent_runtime}"
        );
        assert!(
            opponent_runtime.contains("run_native_operation(lease,"),
            "import_opponent_games_runtime must run under its claimed lease: {opponent_runtime}"
        );
        // Its conversion is blocking work and runs on the gateway, never on the command future.
        assert_body_offloads(
            body_at_indent(opponents, "async fn import_core<"),
            "import_core",
            "import_staged_blocking",
        );

        for (signature, call) in [
            (
                "pub async fn cancel_download(",
                "cancel_download(&id,window.label())",
            ),
            (
                "pub fn cancel_download_for_progress(",
                "cancel_download_for_progress(&progress_id,window.label())",
            ),
        ] {
            let body = body_at_indent(fs, signature);
            let compact: String = body.chars().filter(|c| !c.is_whitespace()).collect();
            assert_eq!(compact.matches(call).count(), 1, "{body}");
            assert_eq!(body.matches("window.label()").count(), 1, "{body}");
        }
    }

    #[test]
    fn phase4_accepted_command_inventory_reaches_one_native_owner() {
        for (file, source, commands) in [
            (
                "db",
                DB_SOURCES,
                &[
                    "convert_pgn",
                    "create_indexes",
                    "delete_indexes",
                    "edit_db_info",
                    "delete_database",
                    "delete_duplicated_games",
                    "delete_empty_games",
                    "export_to_pgn",
                    "delete_db_game",
                    "write_db_game",
                    "write_db_game_headers",
                    "merge_players",
                    "merge_databases",
                ][..],
            ),
            (
                "file_workspace.rs",
                file_workspace_source(),
                &[
                    "create_workspace_file",
                    "create_workspace_directory",
                    "move_workspace_entry",
                    "rename_workspace_file",
                    "write_workspace_file_metadata",
                    "trash_workspace_entry",
                    "list_workspace_trash",
                    "empty_workspace_trash",
                    "restore_workspace_trash_item",
                    "delete_workspace_trash_item",
                ][..],
            ),
        ] {
            for command in commands {
                let body = command_dispatch_body(source, command);
                assert!(
                    body.contains("run_native_operation(")
                        || body.contains("run_accepted_blocking(")
                        || body.contains(&format!("{TICKETED_CONVERSION_RUNNER}(")),
                    "{file}::{command} must dispatch through one native owner: {body}"
                );
            }
        }

        let conversion_runner = ticketed_conversion_runner();
        assert_eq!(
            conversion_runner.matches("run_native_operation(").count(),
            1,
            "{conversion_runner}"
        );

        for (file, source, command) in [
            (
                "puzzle.rs",
                include_str!("puzzle.rs"),
                "delete_puzzle_database",
            ),
            (
                "chesscom.rs",
                include_str!("chesscom.rs"),
                "download_chess_com_games_runtime<R: tauri::Runtime>",
            ),
        ] {
            let body = body_at_indent(source, &format!("async fn {command}("));
            assert!(
                body.contains("run_native_operation(") || body.contains("run_accepted_blocking("),
                "{file}::{command} must dispatch through one native owner: {body}"
            );
        }

        for (source, command, route) in [
            (
                include_str!("workspace_commands.rs"),
                "save_board_snapshot",
                "save_native_export(",
            ),
            (
                include_str!("workspace_commands.rs"),
                "save_engine_logs",
                "save_native_export(",
            ),
        ] {
            let body = body_at_indent(source, &format!("async fn {command}("));
            assert_eq!(body.matches(route).count(), 1, "{command}: {body}");
        }

        let fs = fs_source();
        let file_runtime = body_at_indent(fs, "async fn download_file_runtime<");
        assert_eq!(
            file_runtime
                .matches("download_to_destination_with_failure(")
                .count(),
            1,
            "{file_runtime}"
        );
        let download_owner = body_at_indent(fs, "async fn download_to_destination_with_failure<");
        assert!(
            download_owner.contains("run_native_operation("),
            "{download_owner}"
        );
        let lichess_runtime = body_at_indent(fs, "async fn download_lichess_games_runtime");
        assert_eq!(
            lichess_runtime.matches("download_to_destination(").count(),
            1,
            "{lichess_runtime}"
        );

        let pgn = include_str!("pgn.rs");
        // The command and the Coach's game writes share one owner that takes the app state.
        let write_command = body_at_indent(pgn, "pub async fn write_game(");
        assert_eq!(
            write_command.matches("write_game_with_state(").count(),
            1,
            "{write_command}"
        );
        for (signature, command, core_name, owner_name) in [
            // The `delete_game` command delegates to this helper, which the Coach's deletion also
            // uses (d-20261220-20); the delegation is pinned below.
            (
                "pub(crate) async fn",
                "delete_workspace_game",
                "delete_game_core",
                "delete_game_core",
            ),
            (
                "pub async fn",
                "move_games",
                "move_games_core",
                "move_games_core",
            ),
            (
                "pub async fn",
                "apply_pgn_batch",
                "apply_pgn_batch_core",
                "rewrite_pgn_file",
            ),
            (
                "pub async fn",
                "set_training_paused",
                "set_training_paused_core",
                "rewrite_pgn_file",
            ),
            (
                "pub async fn",
                "set_games_orientation",
                "rewrite_pgn_file",
                "rewrite_pgn_file",
            ),
            (
                "pub(crate) async fn",
                "write_game_with_state",
                "write_game_core",
                "mutate_game_core",
            ),
            (
                "pub async fn",
                "set_game_section",
                "edit_game_tags",
                "mutate_game_core",
            ),
            (
                "pub async fn",
                "set_game_orientation",
                "edit_game_tags",
                "mutate_game_core",
            ),
            (
                "pub async fn",
                "set_game_names",
                "edit_game_tags",
                "mutate_game_core",
            ),
        ] {
            let body = body_at_indent(pgn, &format!("{signature} {command}("));
            let core = format!("{core_name}(");
            assert!(
                body.contains("state.operations.accept("),
                "{command}: {body}"
            );
            assert_eq!(body.matches(&core).count(), 1, "{command}: {body}");
            let core_body = body_at_indent(pgn, &format!("async fn {owner_name}("));
            assert!(
                core_body.contains("run_native_operation("),
                "{command}: {core_body}"
            );
        }
        let delete_command = body_at_indent(pgn, "pub async fn delete_game(");
        assert_eq!(
            delete_command.matches("delete_workspace_game(").count(),
            1,
            "{delete_command}"
        );
        assert!(
            !delete_command.contains("delete_game_core(")
                && !delete_command.contains("state.operations.accept("),
            "{delete_command}"
        );
    }

    #[test]
    fn exit_requested_dispatches_the_production_shutdown_core() {
        let source = include_str!("main.rs");
        let exit = source
            .split("let tauri::RunEvent::ExitRequested")
            .nth(1)
            .expect("ExitRequested event branch");
        let dispatch = body_at_indent(exit, "tauri::async_runtime::spawn(async move {");
        let update = body_at_indent(source, "async fn shut_down_before_update(");
        for caller in [dispatch, update] {
            let cleaned = caller.find("clean_up_before_exit(&app").expect("cleanup");
            assert!(cleaned < caller.find(".finish()").unwrap(), "{caller}");
        }
        assert!(body_at_indent(source, "async fn clean_up_before_exit(")
            .contains("spawn(shutdown_cleanup(app.clone())).await"),);
        let cleanup = call_arguments(
            body_at_indent(source, "async fn shutdown_cleanup("),
            "shutdown cleanup",
            "shutdown_backend_with_attachments",
        );
        for argument in [
            "state.engine_supervisor.as_ref()",
            "&state.game_manager",
            "&state.operations",
            "shutdown_engine_attachments",
            "SHUTDOWN_BUDGET",
        ] {
            assert!(cleanup.contains(argument), "missing {argument}: {cleanup}");
        }
        // Sign-ins that still wait for their browser end inside the shutdown budget, before the
        // engine attachments.
        let sign_ins = cleanup
            .find("state.sign_ins.shutdown()")
            .unwrap_or_else(|| panic!("sign-ins are not ended at exit: {cleanup}"));
        let attachments = cleanup.find("shutdown_engine_attachments").unwrap();
        assert!(sign_ins < attachments, "{cleanup}");
        // The speech helper is a child process and a voice recording holds the microphone.
        assert!(
            cleanup.contains("state.speech.shutdown().await;"),
            "the speech service is not shut down at exit: {cleanup}"
        );
        assert!(
            cleanup.contains("state.repertoire_checks.shutdown().await;"),
            "the repertoire checks' store is not closed at exit: {cleanup}"
        );
        assert!(dispatch.contains("app_handle.exit(0)"), "{dispatch}");
        assert!(
            source.contains(
                "                .repertoire_checks\n                .configure_for_app(app.handle(), app_data_locked)"
            ),
            "the repertoire checks' store is not configured at startup"
        );
    }

    #[test]
    fn shutdown_cleanup_dispatch_preserves_native_error_diagnostics() {
        let dispatch = body_at_indent(include_str!("main.rs"), "async fn shutdown_cleanup(");
        for call in [
            "shutdown_engine_attachments(app.clone())",
            "shutdown_engine_launch_root(authority)",
        ] {
            let mapping = dispatch
                .split_once(call)
                .unwrap_or_else(|| panic!("shutdown dispatch must call {call}: {dispatch}"))
                .1
                .split_once('}')
                .expect("shutdown cleanup closure end")
                .0
                .split_whitespace()
                .collect::<String>();
            assert!(
                mapping.starts_with(".await.map_err(|error|error.diagnostic())"),
                "{call} must retain native diagnostics: {mapping}"
            );
            assert!(
                !mapping.contains(".to_string()"),
                "{call} must not redact native diagnostics: {mapping}"
            );
        }
    }

    #[test]
    fn sound_startup_keeps_all_four_outcomes_distinguishable() {
        let main = include_str!("main.rs");
        let setup = body_at_indent(main, ".setup(move |app| {");
        let startup = setup
            .split_once("// sound-startup")
            .expect("sound startup marker")
            .1
            .split_once("// sound-startup-end")
            .expect("sound startup end marker")
            .0;

        assert!(
            startup.contains("ResourceDir::for_app(app.handle())"),
            "{startup}"
        );
        assert!(
            startup.contains("open_app_owned_resource_dir("),
            "{startup}"
        );
        assert!(startup.contains("error.is_missing_entry()"), "{startup}");
        assert!(
            startup.contains("no bundled sound resources found, sound stays disabled"),
            "{startup}"
        );
        assert!(
            startup.contains("sound resource root could not be resolved"),
            "{startup}"
        );
        assert!(
            startup.contains("bundled sound resources could not be opened"),
            "{startup}"
        );
        assert!(
            startup.contains("sound server could not be started"),
            "{startup}"
        );
        assert!(startup.contains("sound::create_sound_server("), "{startup}");
        assert_eq!(startup.matches("log::warn!(").count(), 2, "{startup}");
        assert_eq!(startup.matches("log::info!(").count(), 1, "{startup}");
        assert_eq!(startup.matches("log::error!(").count(), 1, "{startup}");
        assert!(!startup.contains("BaseDirectory::Resource"), "{startup}");

        // The ungate is detected on the whole setup body, not only the delimited slice: a restored
        // platform gate placed above `// sound-startup` must redden this pin too.
        assert!(!setup.contains("SoundServerPort(0)"), "{setup}");
        let linux_gate = ["#[cfg(target_os = ", "\"linux\")]"].concat();
        assert!(!setup.contains(&linux_gate), "{setup}");
        let non_linux_gate = ["#[cfg(not(target_os = ", "\"linux\"))]"].concat();
        assert!(!setup.contains(&non_linux_gate), "{setup}");
    }

    #[test]
    fn credential_initialization_precedes_path_authority_open() {
        let main = include_str!("main.rs");
        let setup = body_at_indent(main, ".setup(move |app| {");
        let app_data = setup
            .find("let app_data = crate::infra::path_authority::AppDataDir::for_app(app.handle())")
            .expect("application data directory local");
        let credential = setup
            .find(".credentials\n                .initialize(&app_data)")
            .expect("credential initialization call");
        let authority = setup
            .find("PathAuthority::open")
            .expect("path authority initialization call");
        assert!(app_data < credential, "{setup}");
        assert!(credential < authority, "{setup}");
        // A credential store that cannot be opened disables its feature, never the start
        // (f-20261201-05): none of the three initializations may end in `?`.
        let stores = &setup[credential..authority];
        let head = &setup[..credential];
        let opener = head
            .rfind("if let Err(error) = app")
            .expect("Lichess failure arm");
        assert_eq!(
            head[opener..].split_whitespace().collect::<String>(),
            "ifletErr(error)=app.state::<StudioState>()"
        );
        // Each failure arm logs the cause in `Debug` form and lets setup continue.
        assert_eq!(stores.matches("{error:?}\"").count(), 3, "{stores}");
        assert!(!stores.contains("return"), "{stores}");
        for start in [
            "match crate::chessriddle::initialize(app.handle()) {",
            "match crate::coach::initialize(app.handle()) {",
        ] {
            assert_eq!(stores.matches(start).count(), 1, "{stores}");
        }
        assert!(!stores.contains("initialize(app.handle())?"), "{stores}");
        assert_eq!(
            setup.matches("PathAuthority::open_for_app(").count(),
            2,
            "each startup branch must use the production constructor: {setup}"
        );
        for (offset, _) in setup.match_indices("PathAuthority::open_for_app(") {
            // The registry no longer exempts app-owned spellings, so the authority takes no
            // application-data context: `AppDataDir` is canonical and so is everything under it.
            let rest = &setup[offset..];
            let call = rest.find(')').map_or(rest, |end| &rest[..end]);
            assert!(
                !call.contains("app_data"),
                "startup branch must not pass app_data to the authority constructor: {setup}"
            );
        }
        // A construction failure is logged at setup with the fixed text, like credentials.
        assert!(
            setup.contains("application data directory could not be acquired: {error}"),
            "{setup}"
        );
        // The application-data path is constructed once and shared by credential
        // initialization and the macOS launch-root setup.
        let call = &setup[app_data..authority];
        assert_eq!(call.matches("AppDataDir::for_app(").count(), 1, "{call}");
        assert!(
            call.contains(".initialize(&app_data)")
                && call.contains("initialize_engine_launch_root(&app_data)"),
            "{call}"
        );
        assert!(
            call.contains("AppDataDir::for_app(") && !call.contains("credentials\")"),
            "{call}"
        );
    }

    #[test]
    fn instance_admission_is_unconditional_and_precedes_shared_state() {
        let setup = body_at_indent(include_str!("main.rs"), ".setup(move |app| {");
        let app_data = setup.find("            let app_data = ").unwrap();
        let app_data_end = setup[app_data..].find("})?;").unwrap() + app_data + "})?;".len();
        let statement = "            let admission = crate::infra::path_authority::admit_instance(app.handle(), &app_data)\n                .map_err(|_| {\n                \"application data directory instance lock could not be acquired\"\n            })?;";
        let admission = setup
            .find(statement)
            .expect("complete setup-level propagating admission");
        assert!(setup[app_data_end..admission].trim().is_empty());
        let after_admission = &setup[admission + statement.len()..];
        assert!(after_admission
            .trim_start()
            .starts_with("let app_data_locked = match admission {"));
        let matched = body_at_indent(setup, "            let app_data_locked = match admission {");
        assert_eq!(matched.matches("=>").count(), 3);
        let variants = matched
            .lines()
            .filter(|line| line.contains("InstanceAdmission::"))
            .map(str::trim)
            .collect::<Vec<_>>();
        assert_eq!(
            variants,
            [
                "crate::infra::path_authority::InstanceAdmission::Owned(guard) => {",
                "crate::infra::path_authority::InstanceAdmission::Unguarded => false,",
                "crate::infra::path_authority::InstanceAdmission::HeldElsewhere => {",
            ]
        );
        let owned = body_at_indent(
            matched,
            "                crate::infra::path_authority::InstanceAdmission::Owned(guard) => {",
        );
        assert_eq!(
            owned.trim(),
            "crate::infra::path_authority::InstanceAdmission::Owned(guard) => {\n                    let app_data_locked = guard.app_data_locked();\n                    app.manage(guard);\n                    app_data_locked"
        );
        let held = body_at_indent(
            matched,
            "                crate::infra::path_authority::InstanceAdmission::HeldElsewhere => {",
        );
        assert!(held.trim_end().ends_with("return Ok(());"));
        // The refused launch tries to hand its game link over before it shows the dialog, and
        // leaves through the same hook-skipping exit when the running instance took the link.
        let handed = held
            .find("if infra::game_link_handoff::hand_launch_link_to_owner(&app_data) {\n                        std::process::exit(0);\n                    }")
            .expect("the refused launch hands its game link to the running instance");
        assert!(handed < held.find("use tauri_plugin_dialog::DialogExt;").unwrap());
        assert!(held.contains("use tauri_plugin_dialog::DialogExt;"));
        let compact: String = held.chars().filter(|c| !c.is_whitespace()).collect();
        let compact_contains_call = |call: &str| {
            let needle: String = call.chars().filter(|c| !c.is_whitespace()).collect();
            compact.contains(&needle) || {
                let (head, close) = needle.split_at(needle.len() - 1);
                compact.contains(&format!("{head},{close}"))
            }
        };
        assert!(
            compact_contains_call(
                ".message(\"ChessRiddle Studio is already open. Switch to its window to continue.\")"
            ),
            "{held}"
        );
        assert!(
            compact_contains_call(".title(\"ChessRiddle Studio is already running\")"),
            "{held}"
        );
        assert!(held.contains(".show(|_| std::process::exit(0));"));
        assert!(!held.contains(".parent("));
        assert!(!held
            .lines()
            .any(|line| line.trim_start().starts_with("log::")));
        // Only an admitted instance reads the volume numbers, before it keeps any file identity.
        // It then listens for handed-over links, before `app_data` is given away.
        let numbered = "app_data.load_volume_numbers().map_err(|error| {\n                log::error!(\"the volume numbers of stored folders could not be read: {error}\");\n                \"the volume numbers of stored folders could not be read\"\n            })?;";
        let listening = "app.manage(GameLinkHandoff::start(\n                app.handle(),\n                &app_data,\n                app_data_locked,\n            ));";
        assert_eq!(setup.matches("GameLinkHandoff::start(").count(), 1);
        assert!(setup[admission..]
            .split_once("\n            };\n")
            .expect("the admission match ends")
            .1
            .trim_start()
            .strip_prefix(numbered)
            .expect("the volume numbers are read directly after admission")
            .trim_start()
            .starts_with(listening));
        let returned = setup.find("return Ok(());").unwrap();
        assert!(admission < returned);
        assert!(returned < setup.find(".credentials").unwrap());
        assert!(returned < setup.find("PathAuthority::open_for_app(").unwrap());
        assert_eq!(setup.matches("admit_instance(").count(), 1);
        let setter = "authority.set_engine_image_sweep_root(app_data_locked.then_some(app_data));";
        assert_eq!(setup.matches(setter).count(), 1);
        let permitted = setup.find(setter).unwrap();
        assert!(setup.rfind("PathAuthority::open_for_app(").unwrap() < permitted);
        assert!(!setup[permitted + setter.len()..].contains("app_data"));
        assert!(permitted < setup.find(".install(authority)").unwrap());
    }

    #[test]
    fn the_archive_staging_sweep_starts_once_with_the_authority_and_the_migration_gates_in_place() {
        let setup = body_at_indent(include_str!("main.rs"), ".setup(move |app| {");
        let call = "infra::archive_staging_sweep::start(";
        assert_eq!(setup.matches(call).count(), 1, "{setup}");
        let start = setup.find(call).unwrap();
        assert!(setup.find(".raise_migration_gates(").unwrap() < start);
        assert!(setup.find(".install(authority)").unwrap() < start);
        assert!(setup[start..]
            .split(';')
            .next()
            .unwrap()
            .contains("startup_sweeps_enabled"));
        assert!(setup.contains("let startup_sweeps_enabled = app_data_locked;"));
    }

    /// Later practice deletes a note from before schema 21 with its session unless it was copied.
    #[test]
    fn the_old_puzzle_notes_are_copied_at_start_with_the_stores_in_place() {
        let setup = body_at_indent(include_str!("main.rs"), ".setup(move |app| {");
        let call = "tauri::async_runtime::spawn(coach::puzzle_notes::copy_old_notes_at_start(";
        assert_eq!(setup.matches(call).count(), 1, "{setup}");
        let start = setup.find(call).unwrap();
        for store in [".notebook\n", ".practice_sessions\n"] {
            assert!(setup.find(store).unwrap() < start, "{store}");
        }
        let guard = setup[..start].rfind("if ").unwrap();
        assert!(setup[guard..].starts_with("if app_data_locked {"));
        assert!(!setup[guard..start].contains('}'));
    }

    #[test]
    fn appimage_handler_reconciliation_runs_after_admission_and_before_launch_link_intake() {
        let setup = body_at_indent(include_str!("main.rs"), ".setup(move |app| {");
        let call = "infra::appimage_handler::reconcile_in_background();";
        assert_eq!(setup.matches(call).count(), 1, "{setup}");
        let reconcile = setup.find(call).expect("appimage handler call");
        let held = setup
            .find("crate::infra::path_authority::InstanceAdmission::HeldElsewhere => {")
            .expect("HeldElsewhere arm");
        let admission_end = setup[held..]
            .find("\n            };\n")
            .map(|offset| held + offset)
            .expect("end of admission match");
        let launch_link = setup
            .find("if let Some(link) = launch_link {")
            .expect("launch link intake");
        // What an update's restart hands over again is left out.
        let opened = setup
            .find("let launch_link =\n                infra::game_link_handoff::launch_link_to_open(&app_data, std::env::args_os());")
            .expect("launch link of this start");
        assert!(admission_end < opened && opened < launch_link, "{setup}");
        assert!(admission_end < reconcile, "{setup}");
        assert!(reconcile < launch_link, "{setup}");
    }

    #[test]
    fn the_opened_link_is_remembered_only_when_an_installer_may_follow() {
        let update = body_at_indent(include_str!("main.rs"), "async fn shut_down_before_update(");
        let released = update.find("if guard.finish() {").unwrap();
        assert!(released < update.find("remember_opened_launch_link(").unwrap());
    }

    #[test]
    fn main_window_is_created_from_config_after_the_launch_link_is_queued() {
        let setup = body_at_indent(include_str!("main.rs"), ".setup(move |app| {");
        let setup = setup.split("\n        })").next().unwrap();
        // The command-line plugin handed the first argument to the renderer; it must not return.
        assert!(!include_str!("main.rs").contains(concat!("tauri_plugin_", "cli")));
        let queued = setup.find("if let Some(link) = launch_link {").unwrap();
        assert_eq!(
            setup
                .matches("accept_game_link(app.handle(), &link)")
                .count(),
            1
        );
        // The link is queued only by a process that passed instance admission.
        assert!(setup.find("return Ok(());").unwrap() < queued);
        let config = setup.find("let main_window = app").unwrap();
        let window = setup
            .find("tauri::WebviewWindowBuilder::from_config(app.handle(), main_window)?\n")
            .unwrap();
        assert!(queued < config && config < window);
        assert!(setup[config..window].contains(".windows\n                .first()\n                .ok_or(\"main window configuration is missing\")?;"));
        // The reveal state exists before the window does, so the renderer's `close_splashscreen`
        // can always record its reveal.
        let reveal_state = setup
            .find("app.manage(MainWindowReveal::default());")
            .unwrap();
        assert!(queued < reveal_state && reveal_state < config);
        assert_eq!(setup.matches("MainWindowReveal").count(), 1);
        // The reveal fallback is armed only after the window exists, and before setup reports
        // success; nothing else may slip in between.
        let built = setup[window..].split_once(".build()?;\n").unwrap();
        assert_eq!(built.0.matches(';').count(), 0);
        assert_eq!(
            built.1.trim(),
            "second_window::allow_scripted_open(&main_window);\n            arm_main_window_reveal_fallback(app.handle().clone());\n\n            log::info!(\"Finished rust initialization\");\n\n            Ok(())"
        );
        assert_eq!(setup.matches("arm_main_window_reveal_fallback(").count(), 1);
    }

    #[test]
    fn reveal_fallback_is_spawned_with_the_bounded_delay() {
        let main = include_str!("main.rs");
        let arm = main
            .split_once(
                "fn arm_main_window_reveal_fallback<R: tauri::Runtime>(app: tauri::AppHandle<R>) {",
            )
            .expect("arm function")
            .1
            .split_once("\n}\n")
            .expect("arm function end")
            .0;
        let compact: String = arm.chars().filter(|c| !c.is_whitespace()).collect();
        assert_eq!(
            compact,
            "tauri::async_runtime::spawn(run_main_window_reveal_fallback(app,MAIN_WINDOW_REVEAL_FALLBACK,));"
        );
    }

    #[test]
    fn main_window_cloak_is_registered_before_window_state_and_lifted_before_show() {
        let main = include_str!("main.rs");
        let (builder, compact) = app_builder_plugin_chain();
        // Window-ready hooks run in plugin registration order, so the cloak must come first.
        assert_eq!(
            compact.matches(".plugin(window_cloak::plugin())").count(),
            1
        );
        assert!(
            compact.contains(
                ".plugin(window_cloak::plugin()).plugin(tauri_plugin_window_state::Builder::new()"
            ),
            "{builder}"
        );
        // Both reveal paths (renderer and native fallback) show through this one function; the
        // recorder tests in `close_splashscreen_tests` prove each of them reaches the uncloak.
        let show = main
            .split_once("fn show_labeled_main_window<R: tauri::Runtime>(")
            .expect("show function")
            .1
            .split_once("\n}\n")
            .expect("show function end")
            .0;
        let uncloak = show
            .find("window_cloak::uncloak(&window.as_ref().window());")
            .expect("reveal uncloaks the main window");
        let shown = show
            .find("window.show()?;")
            .expect("reveal shows the window");
        assert!(uncloak < shown);
    }

    /// The application's builder chain up to `.setup`, as written and with whitespace removed.
    fn app_builder_plugin_chain() -> (&'static str, String) {
        let builder = include_str!("main.rs")
            .split_once("    let app = tauri::Builder::default()")
            .expect("application builder chain")
            .1
            .split_once(".setup(move |app| {")
            .expect("setup after the plugin chain")
            .0;
        let compact = builder.chars().filter(|c| !c.is_whitespace()).collect();
        (builder, compact)
    }

    #[test]
    fn window_state_plugin_never_restores_visibility() {
        let (builder, compact) = app_builder_plugin_chain();
        assert_eq!(
            compact
                .matches("tauri_plugin_window_state::Builder::new()")
                .count(),
            1
        );
        assert!(
            compact.contains(
                "tauri_plugin_window_state::Builder::new().with_state_flags(tauri_plugin_window_state::StateFlags::all()&!tauri_plugin_window_state::StateFlags::VISIBLE,).build()"
            ),
            "{builder}"
        );
        assert!(!compact.contains("tauri_plugin_window_state::Builder::new().build()"));
        assert!(!compact.contains("tauri_plugin_window_state::Builder::default()"));
    }

    #[test]
    fn opener_plugin_never_injects_js_link_click_handler() {
        let (builder, compact) = app_builder_plugin_chain();
        assert_eq!(
            compact
                .matches(
                    "tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build()"
                )
                .count(),
            1,
            "{builder}"
        );
        assert!(
            !compact.contains("tauri_plugin_opener::init()"),
            "{builder}"
        );
    }

    #[test]
    fn main_window_config_defers_creation_until_setup() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert_eq!(config["app"]["windows"][0]["create"], false);
    }

    #[test]
    fn s1_converted_symbols_offload_their_worker_through_the_gateway() {
        let main = include_str!("main.rs");
        let workspace_commands = include_str!("workspace_commands.rs");
        let puzzle = include_str!("puzzle.rs");
        assert_offloads(main, "async fn open_app_log(", "open_app_log_blocking");
        assert_offloads(
            main,
            "async fn open_external_url(",
            "open_external_url_blocking",
        );
        for (signature, worker) in [
            (
                "async fn save_native_export(",
                "save_native_export_blocking",
            ),
            (
                "async fn get_database_workspace(",
                "get_database_workspace_blocking",
            ),
            (
                "async fn list_workspace_databases(",
                "list_workspace_databases_blocking",
            ),
            (
                "async fn create_workspace_database(",
                "create_workspace_database_blocking",
            ),
            (
                "async fn database_download_destination(",
                "database_download_destination_blocking",
            ),
            (
                "async fn get_engine_workspace(",
                "get_engine_workspace_blocking",
            ),
            (
                "async fn get_database_folder_status(",
                "get_database_folder_status_blocking",
            ),
            (
                "async fn get_engine_folder_status(",
                "get_engine_folder_status_blocking",
            ),
            ("async fn read_engine_image(", "read_engine_image_blocking"),
            (
                "async fn open_engine_workspace(",
                "open_engine_workspace_blocking",
            ),
            (
                "async fn open_database_workspace(",
                "open_database_workspace_blocking",
            ),
            (
                "async fn issue_pgn_workspace(",
                "issue_pgn_workspace_blocking",
            ),
            (
                "async fn issue_import_workspace(",
                "issue_import_workspace_blocking",
            ),
            (
                "async fn issue_pgn_export_destination(",
                "issue_pgn_export_destination_blocking",
            ),
            (
                "async fn issue_download_destination(",
                "issue_download_destination_blocking",
            ),
            (
                "async fn download_destination_is_known(",
                "download_destination_is_known_blocking",
            ),
            (
                "async fn issue_database_workspace(",
                "issue_database_workspace_blocking",
            ),
            (
                "async fn issue_engine_workspace(",
                "issue_engine_workspace_blocking",
            ),
            (
                "async fn issue_engine_binary(",
                "issue_engine_binary_blocking",
            ),
            (
                "async fn issue_engine_resource(",
                "issue_engine_resource_blocking",
            ),
            (
                "async fn engine_resource_available(",
                "engine_resource_available_blocking",
            ),
            (
                "async fn issue_opening_book(",
                "issue_opening_book_blocking",
            ),
            ("async fn add_explorer_book(", "add_explorer_book_blocking"),
            ("async fn read_opening_book(", "read_opening_book_blocking"),
        ] {
            assert_offloads(workspace_commands, signature, worker);
        }
        assert_offloads(
            include_str!("pgn_drop.rs"),
            "async fn grant_dropped_pgn_files<",
            "grant_dropped_pgn_files_blocking",
        );
        // The image command first completes the native picker and then forwards to the
        // production async wrapper. Keep the gateway assertion on that wrapper so this scan
        // follows the call chain when the offload is factored out of the command body.
        let image_command = body_at_indent(workspace_commands, "async fn issue_engine_image(");
        assert_eq!(
            image_command
                .matches("issue_engine_image_blocking_async(")
                .count(),
            1,
            "issue_engine_image must forward exactly once to its blocking wrapper: {image_command}"
        );
        assert!(
            !image_command.contains("BLOCKING_GATEWAY"),
            "{image_command}"
        );
        assert_offloads(
            workspace_commands,
            "async fn issue_engine_image_blocking_async<R:",
            "issue_engine_image_blocking",
        );
        // `get_puzzle_workspace` is the documented exception: `active_or_default_puzzle_workspace`
        // already is the blocking body, so no `*_blocking` wrapper was added (`e770bcdb`).
        for (signature, worker) in [
            (
                "pub async fn get_puzzle_workspace(",
                "active_or_default_puzzle_workspace",
            ),
            (
                "pub async fn issue_puzzle_download_destination(",
                "issue_puzzle_download_destination_blocking",
            ),
            (
                "pub async fn issue_puzzle_workspace(",
                "issue_puzzle_workspace_blocking",
            ),
            (
                "pub async fn get_puzzle_folder_status(",
                "get_puzzle_folder_status_blocking",
            ),
            (
                "pub async fn open_puzzle_workspace(",
                "open_puzzle_workspace_blocking",
            ),
            (
                "pub async fn list_puzzle_databases(",
                "list_puzzle_databases_blocking",
            ),
        ] {
            assert_offloads(puzzle, signature, worker);
        }
        let file_workspace = file_workspace_source();
        for (signature, worker) in [
            (
                "pub async fn issue_file_workspace(",
                "issue_file_workspace_blocking",
            ),
            (
                "pub async fn get_default_file_workspace(",
                "get_default_file_workspace_blocking",
            ),
            (
                "pub async fn get_file_folder_status(",
                "get_file_folder_status_blocking",
            ),
            (
                "pub async fn open_file_workspace(",
                "open_file_workspace_blocking",
            ),
            (
                "pub(crate) async fn list_file_workspace_core(",
                "collect_tree_entries",
            ),
            (
                "pub async fn create_workspace_file(",
                "create_workspace_file_blocking",
            ),
            (
                "pub async fn create_workspace_directory(",
                "create_workspace_directory_inner",
            ),
            (
                "pub async fn move_workspace_entry(",
                "move_workspace_entry_blocking",
            ),
            (
                "pub async fn rename_workspace_file(",
                "rename_workspace_file_blocking",
            ),
            (
                "pub async fn rename_folder(",
                "rename_workspace_folder_blocking",
            ),
            (
                "pub async fn write_workspace_file_metadata(",
                "write_workspace_file_metadata_blocking",
            ),
            ("pub async fn trash_workspace_entry(", "trash_entry"),
            (
                "pub async fn restore_workspace_trash_item(",
                "restore_trash_item",
            ),
            ("async fn remove_trash(", "remove_trash_blocking"),
        ] {
            assert_offloads(file_workspace, signature, worker);
        }
        let fs = fs_source();
        assert_offloads(fs, "pub async fn file_exists(", "file_exists_blocking");
        for signature in [
            "async fn save_board_snapshot(",
            "async fn save_engine_logs(",
        ] {
            let body = body_at_indent(workspace_commands, signature);
            assert!(
                body.contains("save_native_export"),
                "{signature} must forward to save_native_export: {body}"
            );
        }
        let delete_command =
            body_at_indent(file_workspace, "pub async fn delete_workspace_trash_item(");
        assert!(
            delete_command.contains("remove_trash"),
            "delete_workspace_trash_item must forward to remove_trash: {delete_command}"
        );
        let list_command = body_at_indent(file_workspace, "pub async fn list_file_workspace(");
        assert_eq!(
            list_command.matches("list_file_workspace_core(").count(),
            1,
            "list_file_workspace must forward exactly once to list_file_workspace_core: {list_command}"
        );
        assert!(
            !list_command.contains("BLOCKING_GATEWAY"),
            "list_file_workspace must not acquire BLOCKING_GATEWAY directly: {list_command}"
        );
        assert!(
            !list_command.contains("collect_tree_entries"),
            "list_file_workspace must delegate collect_tree_entries offloading to list_file_workspace_core: {list_command}"
        );
        assert!(
            !list_command.contains("count_listed_pgn_games"),
            "list_file_workspace must delegate count_listed_pgn_games to list_file_workspace_core: {list_command}"
        );
    }

    #[test]
    fn native_export_writes_through_the_held_parent_descriptor() {
        let workspace_commands = include_str!("workspace_commands.rs");
        let blocking = body_at_indent(workspace_commands, "fn save_native_export_blocking(");
        assert!(
            blocking.contains("NativeExportDest::from_save_path("),
            "save_native_export_blocking must build a NativeExportDest: {blocking}"
        );
        assert!(
            !blocking.contains("atomic_replace("),
            "save_native_export_blocking must not replace by pathname: {blocking}"
        );
        let fs = include_str!("infra/fs.rs");
        let replace = body_at_indent(fs, "pub(crate) fn replace<F>(&self, write_fn: F)");
        assert!(
            replace.contains("atomic_replace_at("),
            "NativeExportDest::replace must write relative to the held parent: {replace}"
        );
    }

    #[test]
    fn s2_dialogs_precede_blocking_gateway() {
        let workspace_commands = include_str!("workspace_commands.rs");
        let save = body_at_indent(workspace_commands, "async fn save_native_export(");
        let save_dialog = save
            .find("blocking_save_file")
            .expect("save_native_export must call blocking_save_file");
        let save_gateway = save
            .find("run_accepted_blocking")
            .expect("save_native_export must enter accepted ownership");
        assert!(
            save_dialog < save_gateway,
            "save_native_export must run blocking_save_file before accepted admission: {save}"
        );

        let image = body_at_indent(workspace_commands, "async fn issue_engine_image(");
        let picker = image
            .find("blocking_pick_file")
            .expect("issue_engine_image must call blocking_pick_file");
        let image_gateway = image
            .find("issue_engine_image_blocking_async(")
            .expect("issue_engine_image must forward to its blocking wrapper");
        assert!(
            picker < image_gateway,
            "issue_engine_image must run the picker before BLOCKING_GATEWAY: {image}"
        );

        let file_workspace = file_workspace_source();
        let puzzle = include_str!("puzzle.rs");
        for (source, signature, picker) in [
            (
                workspace_commands,
                "async fn issue_pgn_workspace(",
                "pick_pgn_or_database(",
            ),
            (
                workspace_commands,
                "async fn issue_import_workspace(",
                "pick_pgn_or_database(",
            ),
            (
                workspace_commands,
                "async fn issue_pgn_export_destination(",
                "blocking_save_file",
            ),
            (
                workspace_commands,
                "async fn issue_download_destination(",
                "blocking_pick_folder",
            ),
            (
                workspace_commands,
                "async fn issue_database_workspace(",
                "blocking_pick_folder",
            ),
            (
                workspace_commands,
                "async fn issue_engine_workspace(",
                "blocking_pick_folder",
            ),
            (
                workspace_commands,
                "async fn issue_engine_binary(",
                "blocking_pick_file",
            ),
            (
                workspace_commands,
                "async fn issue_engine_resource(",
                "blocking_pick_file",
            ),
            (
                workspace_commands,
                "async fn issue_engine_resource(",
                "blocking_pick_folder",
            ),
            (
                workspace_commands,
                "async fn issue_opening_book(",
                "blocking_pick_file",
            ),
            (
                workspace_commands,
                "async fn add_explorer_book(",
                "blocking_pick_file",
            ),
            (
                file_workspace,
                "pub async fn issue_file_workspace(",
                "blocking_pick_folder",
            ),
            (
                puzzle,
                "pub async fn issue_puzzle_workspace(",
                "blocking_pick_folder",
            ),
        ] {
            let body = body_at_indent(source, signature);
            let picker_at = body
                .find(picker)
                .unwrap_or_else(|| panic!("{signature} must call {picker}: {body}"));
            let gateway_at = body
                .find("run_accepted_blocking")
                .unwrap_or_else(|| panic!("{signature} must enter accepted ownership: {body}"));
            assert!(
                picker_at < gateway_at,
                "{signature} must run {picker} before accepted admission: {body}"
            );
        }
        let shared_picker = body_at_indent(workspace_commands, "async fn pick_pgn_or_database(");
        let spawn_at = shared_picker.find("spawn_blocking").unwrap_or_else(|| {
            panic!("the shared PGN picker must leave the runtime: {shared_picker}")
        });
        let picker_at = shared_picker
            .find("blocking_pick_file")
            .unwrap_or_else(|| panic!("the shared PGN picker must pick a file: {shared_picker}"));
        assert!(spawn_at < picker_at, "{shared_picker}");
    }

    #[test]
    fn s3_workspace_mutation_is_on_the_blocking_signatures() {
        let source = file_workspace_source();
        for signature in [
            "fn create_workspace_directory_inner(",
            "fn trash_entry(",
            "fn restore_trash_item(",
            "fn move_workspace_entry_blocking(",
            "fn rename_workspace_file_blocking(",
            "fn rename_workspace_folder_blocking(",
            "fn write_workspace_file_metadata_blocking(",
            "fn create_workspace_file_blocking(",
            "fn remove_trash_blocking(",
        ] {
            let body = body_at_indent(source, signature);
            let signature_text = body
                .split_once('{')
                .map(|(signature, _)| signature)
                .unwrap_or(body);
            assert!(
                signature_text.contains("workspace_mutation"),
                "{signature} must take workspace_mutation: {signature_text}"
            );
        }
    }

    /// A short-work permit held for a whole-database job delays the file freshness checks past
    /// their deadline, which hides the open board.
    #[test]
    fn whole_database_jobs_are_dispatched_on_the_database_scan_gateway() {
        use crate::infra::blocking::source_scan::{compact, normalise, Literals};
        let accounts = include_str!("infra/operations/accounts.rs");
        let opponents = include_str!("infra/operations/opponents.rs");
        for (source, worker) in [
            (include_str!("db/search.rs"), "worker"),
            (include_str!("db/content_validation.rs"), "scan_worker"),
            (include_str!("db/mod.rs"), "preload_reference_db_blocking"),
            (include_str!("db/mod.rs"), "create_indexes_blocking"),
            (include_str!("chess.rs"), "novelty_lookup_blocking"),
            (include_str!("db/import.rs"), "convert_import_blocking"),
            (include_str!("db/merge.rs"), "merge_databases_blocking"),
            (
                include_str!("db/game_selection.rs"),
                "copy_games_to_database_blocking",
            ),
            (
                include_str!("db/game_patterns.rs"),
                "index_game_patterns_blocking",
            ),
            (include_str!("db/export.rs"), "export_to_pgn_blocking"),
            (
                include_str!("db/deletion.rs"),
                "delete_duplicated_games_blocking",
            ),
            (
                include_str!("db/deletion.rs"),
                "delete_empty_games_blocking",
            ),
            (opponents, "import_staged_blocking"),
            (accounts, "crate::db::convert_pgn_blocking"),
            (accounts, "crate::db::delete_empty_games_blocking"),
            (include_str!("db/renumber.rs"), "renumber_games_blocking"),
        ] {
            let source = compact(&normalise(source, Literals::Blank));
            let call = source
                .match_indices(&format!("{worker}("))
                .map(|(at, _)| at)
                .find(|at| !source[..*at].ends_with("fn"))
                .unwrap_or_else(|| panic!("{worker} must be called"));
            // Work handed to the runner uses its gateway, which is checked below.
            let runner = format!("{TICKETED_CONVERSION_RUNNER}(");
            let in_runner = source[..call].rfind(&runner).is_some_and(|at| {
                closing_paren(&source, at + runner.len() - 1).is_some_and(|close| close > call)
            });
            if in_runner {
                continue;
            }
            let gateway = source[..call]
                .rfind("BLOCKING_GATEWAY.spawn")
                .unwrap_or_else(|| panic!("{worker} must be dispatched on a gateway"));
            assert!(
                source[..gateway].ends_with("DATABASE_SCAN_"),
                "{worker} must not hold a short-work permit: {}",
                &source[gateway..call]
            );
        }
        let runner = ticketed_conversion_runner();
        assert_body_offloads(runner, TICKETED_CONVERSION_RUNNER, "work");
        assert_eq!(runner.matches("BLOCKING_GATEWAY").count(), 1, "{runner}");
        assert!(
            runner.contains("DATABASE_SCAN_BLOCKING_GATEWAY"),
            "{TICKETED_CONVERSION_RUNNER} must not hold a short-work permit: {runner}"
        );
    }

    #[test]
    fn s4_database_commands_offload_through_named_blocking_functions() {
        let db = DB_SOURCES;
        let search = include_str!("db/search.rs");
        let chess = include_str!("chess.rs");
        for name in [
            "get_db_info",
            "create_indexes",
            "delete_indexes",
            "edit_db_info",
            "get_games",
            "get_player",
            "get_players",
            "get_tournaments",
            "get_tournament_cross_table_games",
            "get_player_tournaments",
            "get_player_elo_games",
            "fill_player_elos",
            "get_players_game_info",
            "delete_database",
            "delete_duplicated_games",
            "delete_empty_games",
            "export_to_pgn",
            "delete_db_game",
            "write_db_game",
            "write_db_game_headers",
            "merge_players",
            "preload_reference_db",
            "convert_pgn",
            "merge_databases",
        ] {
            // The user's import also reads native databases; `convert_pgn_blocking` stays the
            // internal PGN path of the catalog, account and opponent imports.
            let worker = if name == "convert_pgn" {
                "convert_import"
            } else {
                name
            };
            let blocking = body_at_indent(db, &blocking_fn_signature(db, worker));
            assert!(
                !blocking.trim().is_empty(),
                "{worker}_blocking must exist: {blocking}"
            );
            assert_body_offloads(
                command_dispatch_body(db, name),
                &format!("pub async fn {name}("),
                &format!("{worker}_blocking"),
            );
        }
        let search_blocking =
            body_at_indent(search, &blocking_fn_signature(search, "search_position"));
        assert!(
            !search_blocking.trim().is_empty(),
            "search_position_blocking must exist: {search_blocking}"
        );
        // Both commands pass their blocking core as the worker of this dispatcher, which hands
        // it to the one runner that offloads every position search.
        let search_wrapper = body_at_indent(search, "async fn dispatch_position_search<T, F>(");
        assert_eq!(
            search_wrapper.matches("offload_position_search(").count(),
            1,
            "{search_wrapper}"
        );
        let search_runner = body_at_indent(search, "async fn offload_position_search<R, T, F>(");
        assert_body_offloads(search_runner, "offload_position_search", "worker");
        for name in [
            "search_position",
            "search_positions_stats",
            "search_positions_counts",
        ] {
            let wrapper = body_at_indent(search, &format!("pub async fn {name}("));
            let call = format!("{name}_blocking(");
            assert_eq!(wrapper.matches(&call).count(), 1, "{wrapper}");
            let dispatch = call_arguments(wrapper, name, "dispatch_position_search");
            assert!(dispatch.contains(&call), "{wrapper}");
        }

        // The PGN command and the opponent import share one conversion core: the command's
        // blocking function hands its sources to it. The core and the database merge write
        // through `write_into_database`, which owns the progress frames.
        let convert = body_at_indent(db, &blocking_fn_signature(db, "convert_pgn"));
        assert!(
            convert.contains("convert_sources_blocking("),
            "convert_pgn_blocking must run the shared conversion core: {convert}"
        );
        let import = body_at_indent(db, &blocking_fn_signature(db, "convert_import"));
        assert!(
            import.contains("convert_sources_blocking("),
            "convert_import_blocking must run the shared conversion core: {import}"
        );
        let convert_core = body_at_indent(db, &blocking_fn_signature(db, "convert_sources"));
        assert!(
            convert_core.contains("write_into_database("),
            "convert_sources_blocking must write through write_into_database: {convert_core}"
        );
        let merge_core = body_at_indent(db, &blocking_fn_signature(db, "merge_databases"));
        assert!(
            merge_core.contains("write_into_database("),
            "merge_databases_blocking must write through write_into_database: {merge_core}"
        );
        let writer = body_at_indent(
            db,
            "pub(crate) fn write_into_database<R: tauri::Runtime, T>(",
        );
        assert!(
            writer.contains("ConversionProgress::new(") && writer.contains("progress.emit("),
            "write_into_database must report ConvertProgress: {writer}"
        );
        let emitter = body_at_indent(
            db,
            "fn emit(&self, source_file_name: Option<String>, phase: Option<crate::progress::WorkPhase>) {",
        );
        assert!(
            emitter.contains("ConvertProgress {") && emitter.contains(".emit(&self.app)"),
            "ConversionProgress must emit ConvertProgress: {emitter}"
        );
        let convert_wrapper = command_dispatch_body(db, "convert_pgn");
        let convert_dispatch = dispatch_arguments(convert_wrapper, "convert_pgn");
        assert!(
            convert_dispatch.contains("description,")
                && convert_dispatch.contains("progress_id,")
                && convert_dispatch.find("description,") < convert_dispatch.find("progress_id,"),
            "convert_pgn must forward progress_id into convert_import_blocking: {convert_wrapper}"
        );
        let duplicates_wrapper = command_dispatch_body(db, "delete_duplicated_games");
        let duplicates_dispatch = dispatch_arguments(duplicates_wrapper, "delete_duplicated_games");
        assert!(
            duplicates_dispatch.contains("progress_id)") && duplicates_dispatch.contains("token,"),
            "delete_duplicated_games must forward progress_id and the spawn token: {duplicates_wrapper}"
        );
        let merge_wrapper = command_dispatch_body(db, "merge_databases");
        let merge_dispatch = dispatch_arguments(merge_wrapper, "merge_databases");
        assert!(
            merge_dispatch.contains("progress_id,") && merge_dispatch.contains("token,"),
            "merge_databases must forward progress_id and the spawn token: {merge_wrapper}"
        );
        let players_info = body_at_indent(db, &blocking_fn_signature(db, "get_players_game_info"));
        assert!(
            players_info.contains("ProgressLease"),
            "get_players_game_info_blocking must take ProgressLease: {players_info}"
        );
        assert!(
            players_info.contains("* 100_f64"),
            "get_players_game_info_blocking must keep the 0..=100 scale: {players_info}"
        );
        for token in ["Succeeded", "Failed", "Cancelled", "complete("] {
            assert!(
                !players_info.contains(token),
                "get_players_game_info_blocking must not decide the terminal state (contains {token:?}): {players_info}"
            );
        }
        let players_wrapper = body_at_indent(db, "pub async fn get_players_game_info(");
        assert!(
            players_wrapper.contains("JobProgress::best_effort("),
            "get_players_game_info must diagnose optional progress initialization without failing data delivery: {players_wrapper}"
        );
        assert!(
            players_wrapper.contains("get_players_game_info_blocking("),
            "get_players_game_info must forward the JobProgress lease into the blocking call: {players_wrapper}"
        );
        assert!(
            !players_wrapper.contains(".ok()"),
            "get_players_game_info must not silently discard progress initialization failures: {players_wrapper}"
        );
        assert!(
            players_wrapper.contains("complete("),
            "get_players_game_info must complete the lease from the worker-owned closure: {players_wrapper}"
        );

        assert!(
            search_blocking.contains("ProgressLease"),
            "search_position_blocking must take ProgressLease: {search_blocking}"
        );
        // Both batch commands scan through `scan_position_stats`, which reports the progress.
        for name in [
            "fn search_positions_stats_blocking<R: tauri::Runtime>(",
            "fn search_positions_counts_blocking<R: tauri::Runtime>(",
        ] {
            let batch = body_at_indent(search, name);
            assert_eq!(batch.matches("scan_position_stats(").count(), 1, "{batch}");
        }
        let batch_scan = body_at_indent(search, "fn scan_position_stats<R: tauri::Runtime>(");
        for body in [search_blocking, batch_scan] {
            assert!(
                body.contains("report_position_search_progress("),
                "both position scans must use shared progress reporting: {body}"
            );
        }
        let search_progress = body_at_indent(
            search,
            "fn report_position_search_progress<R: tauri::Runtime>(",
        );
        assert!(
            search_progress.contains("search_progress_percent"),
            "shared position search progress must keep the 0..=100 scale: {search_progress}"
        );
        for token in ["Succeeded", "Failed", "Cancelled", "complete("] {
            assert!(
                !search_blocking.contains(token),
                "search_position_blocking must not decide the terminal state (contains {token:?}): {search_blocking}"
            );
        }
        assert!(
            search_wrapper.contains("JobProgress") && search_runner.contains("JobProgress<R>"),
            "search_position must hand its JobProgress to the runner that completes it: {search_wrapper}"
        );
        assert!(
            search_runner.contains("complete("),
            "the position search runner must complete the lease from the worker-owned closure: {search_runner}"
        );

        let search_signature = search_blocking
            .split_once('{')
            .map(|(signature, _)| signature)
            .unwrap_or(search_blocking);
        assert!(
            search_signature.contains("OwnedSemaphorePermit"),
            "search_position_blocking must take OwnedSemaphorePermit: {search_signature}"
        );
        let novelty = body_at_indent(chess, "fn novelty_lookup_blocking(");
        let novelty_signature = novelty
            .split_once('{')
            .map(|(signature, _)| signature)
            .unwrap_or(novelty);
        assert!(
            novelty_signature.contains("OwnedSemaphorePermit"),
            "novelty_lookup_blocking must take OwnedSemaphorePermit: {novelty_signature}"
        );
    }

    #[test]
    fn s5_staged_and_published_hash_leaves_the_guard_and_the_tokio_worker() {
        let path_authority = concat!(
            include_str!("infra/path_authority/artifacts.rs"),
            include_str!("infra/path_authority/verified.rs"),
        );
        let reserve = body_at_indent(path_authority, "fn reserve_download_artifact");
        assert!(
            !reserve.contains("sha256_file"),
            "reserve_download_artifact must not hash the staged payload: {reserve}"
        );
        assert!(
            !reserve.contains("sha256_open_file"),
            "reserve_download_artifact must not hash the staged payload: {reserve}"
        );

        for signature in ["fn prepare_download_artifact", "fn open_download_artifact"] {
            let body = body_at_indent(path_authority, signature);
            assert!(
                !body.contains("sha256_file")
                    && !body.contains("sha256_open_file")
                    && !body.contains(".read("),
                "{signature} must not read or hash payload: {body}"
            );
        }

        let commit = body_at_indent(path_authority, "fn commit_download_artifact");
        assert!(
            !commit.contains("sha256_file")
                && !commit.contains("sha256_open_file")
                && !commit.contains(".read("),
            "commit_download_artifact must not read or hash payload: {commit}"
        );

        let verify = body_at_indent(path_authority, "fn verify(");
        assert!(
            verify.contains(".sha256("),
            "verify must hash through VerifiedFile::sha256: {verify}"
        );
        let mint_hash = body_at_indent(path_authority, "fn sha256(");
        assert!(
            mint_hash.contains("sha256_open_file"),
            "VerifiedFile::sha256 must call sha256_open_file: {mint_hash}"
        );

        let hash_open = body_at_indent(path_authority, "fn sha256_open_file(");
        assert!(hash_open.contains("sha256_read_core("));
        let hash_core = body_at_indent(path_authority, "fn sha256_read_core(");
        assert!(
            hash_core.contains(".read(") && hash_core.contains("hasher.finalize()"),
            "the shared hash core must hash the descriptor: {hash_core}"
        );

        let runtime_helper = body_at_indent(
            path_authority,
            "pub(crate) async fn activate_download_artifact_runtime",
        );
        assert!(
            runtime_helper.contains("BLOCKING_GATEWAY"),
            "activate_download_artifact_runtime must offload: {runtime_helper}"
        );

        let cancellable_hash = body_at_indent(
            path_authority,
            "pub(crate) async fn hash_staged_payload_cancellable(",
        );
        assert!(
            cancellable_hash.contains("BLOCKING_GATEWAY"),
            "{cancellable_hash}"
        );
        assert!(
            cancellable_hash.contains("spawn_cancellable"),
            "{cancellable_hash}"
        );
        assert!(
            cancellable_hash.contains("sha256_reader_cancellable"),
            "{cancellable_hash}"
        );

        let fs = fs_source();
        for signature in [
            "async fn download_to_destination_inner",
            "pub(crate) async fn install_staged_pgn_artifact",
        ] {
            let body = body_at_indent(fs, signature);
            let hash = body
                .find("hash_staged_payload")
                .unwrap_or_else(|| panic!("{signature} must call hash_staged_payload: {body}"));
            let reserve = body.find("reserve_download_artifact").unwrap_or_else(|| {
                panic!("{signature} must call reserve_download_artifact: {body}")
            });
            assert!(
                hash < reserve,
                "{signature} must hash the staged payload before reserve_download_artifact: {body}"
            );
            assert!(
                body.contains("activate_download_artifact_runtime"),
                "{signature} must call activate_download_artifact_runtime: {body}"
            );
            assert!(
                !body.contains("activate_download_artifact("),
                "{signature} must not invoke synchronous activate_download_artifact: {body}"
            );
        }
    }

    #[test]
    fn s7_analyze_game_kills_the_engine_before_the_novelty_lookup() {
        let chess = include_str!("chess.rs");
        let command = body_at_indent(chess, "pub async fn analyze_game(");
        assert_eq!(command.matches("analyze_game_for(").count(), 1, "{command}");
        assert!(!command.contains("analyze_game_core("), "{command}");
        assert!(command.contains("run_native_operation("), "{command}");
        assert!(!command.contains("novelty_lookup_blocking("), "{command}");
        // Between the command and the analysis stands only the count of the player's searches.
        let counted = body_at_indent(chess, "async fn analyze_game_for<");
        assert_eq!(
            counted.matches("analyze_game_core(").count(),
            1,
            "{counted}"
        );
        assert!(!counted.contains("novelty_lookup_blocking("), "{counted}");
        let body = body_at_indent(chess, "async fn analyze_game_core<");
        assert_offloads(
            chess,
            "async fn analyze_game_core<",
            "novelty_lookup_blocking",
        );
        let position_loop = body_at_indent(chess, "async fn analyze_position_with_owner(");
        assert!(
            position_loop.contains("ingest_info_line("),
            "{position_loop}"
        );
        // The report's positions run through the shared analysis session, whose `analyze` owns the
        // production UCI position loop and whose `terminate` goes through the registration guard.
        let session_search = body_at_indent(chess, "pub async fn analyze(");
        assert!(
            session_search.contains("analyze_position_with_owner("),
            "{session_search}"
        );
        let session_terminate = body_at_indent(chess, "pub async fn terminate(self)");
        assert!(
            session_terminate.contains("terminate_now()"),
            "{session_terminate}"
        );
        let last_position = body
            .rmatch_indices(".analyze(")
            .next()
            .map(|(index, _)| index)
            .expect("analyze_game must search its positions through the analysis session");
        let first_novelty = body
            .find("novelty_lookup_blocking")
            .expect("analyze_game must call novelty_lookup_blocking");
        let terminate_between = body
            .match_indices("session.terminate()")
            .any(|(index, _)| index > last_position && index < first_novelty);
        assert!(
            terminate_between,
            "analyze_game must terminate the engine through its registration guard (terminate_now) after the UCI loop and before novelty_lookup_blocking: {body}"
        );
    }

    /// Textual proof that the early exit still exists, because no unit test in this tree
    /// can drive `novelty_lookup_blocking` without a real reference database. This is not
    /// a proof that `break` is the right bound — only that the early-exit is still in the
    /// body.
    #[test]
    fn novelty_lookup_blocking_stops_at_the_first_absent_position() {
        let chess = include_str!("chess.rs");
        let novelty = body_at_indent(chess, "fn novelty_lookup_blocking(");
        assert!(
            novelty.contains("break"),
            "novelty_lookup_blocking must stop at the first absent position: {novelty}"
        );
    }

    /// Gateway work that waits for a second permit deadlocks once every permit is held. Synchronous
    /// code drives a future to its end only through `block_on`, so production code may use it only in
    /// the start-up functions, which run on the main thread and hold no permit.
    #[test]
    fn s8_only_start_up_blocks_on_a_future() {
        let mut found = Vec::new();
        for_each_production_region(|file, _, normalised| {
            for (at, _) in normalised.match_indices("block_on") {
                let function = enclosing_function(normalised, at)
                    .map_or_else(|| "no function".to_owned(), |(_, name)| name);
                found.push(format!("{file}::{function}"));
            }
        });
        assert_eq!(
            found,
            [
                "chessriddle.rs::initialize",
                "coach/mod.rs::initialize",
                "library_sync/worker.rs::initialize",
            ],
            "block_on inside gateway work can wait for a permit that never comes free; await the \
             future on the async side instead"
        );
    }

    #[test]
    fn s9_nested_awaits_stay_on_the_async_side() {
        let source = file_workspace_source();
        for (signature, token) in [
            (
                "pub(crate) async fn list_file_workspace_core(",
                "count_listed_pgn_games",
            ),
            ("async fn remove_trash(", "retire_executables"),
        ] {
            let body = body_at_indent(source, signature);
            assert!(
                body.contains(token),
                "{signature} must keep {token} on the async side: {body}"
            );
        }
        let puzzle = include_str!("puzzle.rs");
        let list_puzzles = body_at_indent(puzzle, "pub async fn list_puzzle_databases(");
        assert!(
            list_puzzles.contains("count_puzzle_databases(")
                && body_at_indent(puzzle, "async fn count_puzzle_databases(")
                    .contains("puzzle_database_info_for_file"),
            "list_puzzle_databases must keep puzzle_database_info_for_file on the async side: {list_puzzles}"
        );
    }

    /// Helper-level tests in `infra/path_authority/tests.rs` pin that the helpers keep the split, but
    /// they do not constrain the callers. Taking `authority.with_mut(…)` around
    /// `read_engine_image_bytes` puts the whole up-to-10 MiB read back under the process-wide
    /// mutex, and those tests stay green. This is the caller-side half, and it is what goes red
    /// when a call site puts the read back under the guard — or stops going through the split
    /// at all.
    #[test]
    fn s10_engine_image_call_sites_read_outside_the_authority_guard() {
        let workspace_commands = include_str!("workspace_commands.rs");
        for signature in [
            "fn issue_engine_image_blocking<R:",
            "fn read_engine_image_blocking(",
        ] {
            let body = body_at_indent(workspace_commands, signature);
            let reader_token = "engine_image_reader_for(";
            let read_token = "read_engine_image_bytes(";
            assert_eq!(
                body.matches(reader_token).count(),
                1,
                "{signature} must call {reader_token} exactly once: {body}"
            );
            assert_eq!(
                body.matches(read_token).count(),
                1,
                "{signature} must call {read_token} exactly once: {body}"
            );
            assert!(
                body.contains("MAX_ENGINE_IMAGE_BYTES"),
                "{signature} must mention MAX_ENGINE_IMAGE_BYTES: {body}"
            );
            let reader = body.find(reader_token).unwrap();
            let read = body.find(read_token).unwrap();
            assert!(
                reader < read,
                "{signature} must call {reader_token} before {read_token}: {body}"
            );

            let open = read + "read_engine_image_bytes".len();
            let close = closing_paren(body, open).unwrap_or_else(|| {
                panic!("{signature} has an unbalanced {read_token} call: {body}")
            });
            let read_end = close + 1;

            let mut depth_at = vec![0usize; body.len()];
            let mut depth = 0usize;
            for (i, character) in body.char_indices() {
                depth_at[i] = depth;
                match character {
                    '{' => depth += 1,
                    '}' => depth = depth.saturating_sub(1),
                    _ => {}
                }
                for byte in 1..character.len_utf8() {
                    depth_at[i + byte] = depth_at[i];
                }
            }

            for acquisition in [
                ".lock(",
                ".with_mut(",
                ".with_mut_cancellable(",
                ".with_paths",
            ] {
                let mut search_from = 0;
                while let Some(rel) = body[search_from..].find(acquisition) {
                    let i = search_from + rel;
                    if i < reader {
                        // A guard taken at a strictly deeper block level than the read has
                        // provably been dropped by the time the read runs, because the block
                        // closed. A guard taken at the read's own level would still be alive.
                        assert!(
                            depth_at[i] > depth_at[reader],
                            "{signature} must drop any authority lock taken before \
                         {reader_token} before the read runs: {body}"
                        );
                    } else if i < read_end {
                        panic!(
                            "{signature} must not re-acquire an authority lock around \
                         {read_token}: {body}"
                        );
                    }
                    search_from = i + acquisition.len();
                }
            }
        }
    }

    /// Visible defaults go through one resolver. Exchanging `Databases` and `Engines` between
    /// helpers would still compile, so each call site is pinned to its own
    /// `VisibleDefaultKind` (or, for engine images, `AppOwnedDefaultRoot::EngineImages`).
    #[test]
    fn app_owned_default_roots_are_pinned_to_their_call_sites() {
        let workspace_commands = include_str!("workspace_commands.rs");
        let puzzle = include_str!("puzzle.rs");
        let file_workspace = file_workspace_source();
        let workspace_authority = include_str!("infra/path_authority/workspace.rs");
        for (source, name) in [
            (workspace_commands, "get_database_workspace"),
            (workspace_commands, "get_engine_workspace"),
            (puzzle, "get_puzzle_workspace"),
            (puzzle, "issue_puzzle_download_destination_blocking"),
            (puzzle, "list_puzzle_databases_blocking"),
            (file_workspace, "get_default_file_workspace"),
            (file_workspace, "get_file_folder_status"),
        ] {
            let body = body_at_indent(source, &fn_signature(source, name));
            assert!(
                body.contains("with_app_default_lookups("),
                "{name} must supply default lookups: {body}"
            );
            assert!(
                !body.contains(".join("),
                "{name} must not append a default leaf: {body}"
            );
        }
        let bootstrap = body_at_indent(workspace_commands, "fn get_database_workspace_blocking(");
        assert!(
            bootstrap.contains("get_default_database_workspace(authority, lookups)"),
            "{bootstrap}"
        );
        for (file, source, name, variant, leaf) in [
            (
                "workspace_commands.rs",
                workspace_commands,
                "get_default_database_workspace",
                "VisibleDefaultKind::Databases",
                "db",
            ),
            (
                "workspace_commands.rs",
                workspace_commands,
                "get_engine_workspace_blocking",
                "VisibleDefaultKind::Engines",
                "engines",
            ),
            (
                "puzzle.rs",
                puzzle,
                "active_or_default_puzzle_workspace",
                "VisibleDefaultKind::Puzzles",
                "puzzles",
            ),
            (
                "file_workspace.rs",
                file_workspace,
                "get_default_file_workspace_blocking",
                "VisibleDefaultKind::Pgn",
                "PGN",
            ),
        ] {
            let body = body_at_indent(source, &fn_signature(source, name));
            let call = "resolve_visible_default_dir(";
            let call_at = body.find(call).unwrap_or_else(|| {
                panic!("{file}::{name} must materialise its root through {call}: {body}")
            });
            assert!(
                body[call_at..].contains(variant),
                "{file}::{name} must pass {variant}: {body}"
            );
            let quoted = format!("{leaf:?}");
            // PGN passes "PGN" as the display-name argument (it has no legacy app-data leaf to join).
            if name != "get_default_file_workspace_blocking" {
                assert!(
                    !body.contains(&quoted),
                    "{file}::{name} must not join {quoted} itself: {body}"
                );
            }
        }

        let image = body_at_indent(
            workspace_commands,
            &fn_signature(workspace_commands, "issue_engine_image_blocking"),
        );
        let image_call = "ensure_app_owned_default_dir(";
        let image_at = image.find(image_call).unwrap_or_else(|| {
            panic!("issue_engine_image_blocking must materialise engine images through {image_call}: {image}")
        });
        assert!(
            image[image_at..].contains("AppOwnedDefaultRoot::EngineImages"),
            "issue_engine_image_blocking must pass EngineImages: {image}"
        );
        assert!(
            !image.contains("\"engine-images\""),
            "issue_engine_image_blocking must not join engine-images itself: {image}"
        );

        let endgame = include_str!("endgame/mod.rs");
        let tables = body_at_indent(
            endgame,
            &fn_signature(endgame, "issue_endgame_table_download_destination"),
        );
        let tables_at = tables
            .find("ensure_app_owned_default_dir(")
            .unwrap_or_else(|| {
                panic!("the table destination must use ensure_app_owned_default_dir: {tables}")
            });
        assert!(
            tables[tables_at..].contains("AppOwnedDefaultRoot::EndgameTables"),
            "the table destination must pass EndgameTables: {tables}"
        );
        let service = include_str!("endgame/service.rs");
        assert!(
            service.contains("AppOwnedDefaultRoot::EndgameTables")
                && !tables.contains("\"endgame-tables\"")
                && !service.contains("\"endgame-tables\""),
            "the endgame-tables leaf is spelled only by the path authority"
        );

        let open_default = body_at_indent(workspace_authority, "fn kind_folder_open_path(");
        let open_call = "resolve_visible_default_dir(";
        let open_at = open_default.find(open_call).unwrap_or_else(|| {
            panic!("kind_folder_open_path must materialise its root through {open_call}: {open_default}")
        });
        assert!(
            open_default[open_at..].contains("default_kind"),
            "kind_folder_open_path must pass the kind parameter to the resolver: {open_default}"
        );
        for (name, variant) in [
            ("database_folder_open_path", "VisibleDefaultKind::Databases"),
            ("engine_folder_open_path", "VisibleDefaultKind::Engines"),
            ("puzzle_folder_open_path", "VisibleDefaultKind::Puzzles"),
        ] {
            let body = body_at_indent(workspace_authority, &format!("fn {name}("));
            assert!(body.contains(variant), "{name} must pass {variant}: {body}");
        }

        // Pin the descriptor identity as the third root-registration argument. Searching the
        // whole body for `Some(` is insufficient because each helper already handles an active
        // root option before reaching this call.
        for (file, source, name, call) in [
            (
                "workspace_commands.rs",
                workspace_commands,
                "get_default_database_workspace",
                "get_or_create_database_root(",
            ),
            (
                "workspace_commands.rs",
                workspace_commands,
                "get_engine_workspace_blocking",
                "get_or_create_engine_root(",
            ),
            (
                "puzzle.rs",
                puzzle,
                "active_or_default_puzzle_workspace",
                "get_or_create_puzzle_root(",
            ),
            (
                "file_workspace.rs",
                file_workspace,
                "get_default_file_workspace_blocking",
                "get_or_create_file_workspace_root(",
            ),
        ] {
            let body = body_at_indent(source, &fn_signature(source, name));
            assert_eq!(
                body.matches(call).count(),
                1,
                "{file}::{name} must call {call} exactly once: {body}"
            );
            let call_at = body.find(call).unwrap();
            let open = call_at + call.len() - 1;
            let close = closing_paren(body, open)
                .unwrap_or_else(|| panic!("{file}::{name} has an unbalanced {call} call: {body}"));
            let arguments = &body[open + 1..close];
            let mut depth = 0usize;
            let mut commas = Vec::new();
            for (offset, character) in arguments.char_indices() {
                match character {
                    '(' => depth += 1,
                    ')' => depth = depth.saturating_sub(1),
                    ',' if depth == 0 => commas.push(offset),
                    _ => {}
                }
            }
            let trailing_comma = arguments.trim_end().ends_with(',');
            assert_eq!(
                commas.len(),
                if trailing_comma { 3 } else { 2 },
                "{file}::{name} must pass exactly three arguments to {call}: {body}"
            );
            let third_end = commas.get(2).copied().unwrap_or(arguments.len());
            let expected_identity: String = arguments[commas[1] + 1..third_end]
                .split_whitespace()
                .collect();
            assert_eq!(
                expected_identity, "Some(authorized_dir.identity())",
                "{file}::{name} must pass the descriptor identity third: {body}"
            );
        }
    }

    /// Enumerates every `#[tauri::command]` function name and byte offset in `source` (skipping
    /// `#[cfg(test)]` commands) so a newly added command cannot escape classification.
    fn enumerate_tauri_commands(source: &str) -> Vec<(String, usize)> {
        let mut commands = Vec::new();
        let mut cursor = 0usize;
        while let Some(offset) = source[cursor..].find("#[tauri::command]") {
            let attr_start = cursor + offset;
            // Ignore matches inside string literals or test helpers (not at line start).
            let line_start = source[..attr_start].rfind('\n').map_or(0, |i| i + 1);
            if !source[line_start..attr_start].trim().is_empty() {
                cursor = attr_start + "#[tauri::command]".len();
                continue;
            }
            let after_attr = &source[attr_start + "#[tauri::command]".len()..];
            let Some(fn_offset) = after_attr.find("fn ") else {
                break;
            };
            let header = &after_attr[..fn_offset];
            if header.contains("#[cfg(test)]") {
                cursor = attr_start + "#[tauri::command]".len() + fn_offset + 3;
                continue;
            }
            let name_start = fn_offset + 3;
            let name_rest = &after_attr[name_start..];
            let name_len = name_rest
                .find(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
                .unwrap_or(name_rest.len());
            if name_len > 0 {
                commands.push((name_rest[..name_len].to_owned(), attr_start));
            }
            cursor = attr_start + "#[tauri::command]".len() + name_start + name_len;
        }
        commands
    }

    fn tauri_command_body<'a>(source: &'a str, attr_start: usize, name: &str) -> &'a str {
        let tail = &source[attr_start..];
        let header_end = tail.find('{').unwrap_or(tail.len());
        let header = &tail[..header_end];
        for prefix in [
            format!("pub async fn {name}<"),
            format!("pub async fn {name}("),
            format!("pub(crate) async fn {name}<"),
            format!("pub(crate) async fn {name}("),
            format!("async fn {name}<"),
            format!("async fn {name}("),
            format!("pub fn {name}<"),
            format!("pub fn {name}("),
            format!("pub(crate) fn {name}<"),
            format!("pub(crate) fn {name}("),
            format!("fn {name}<"),
            format!("fn {name}("),
        ] {
            if header.contains(&prefix) {
                return body_at_indent(tail, &prefix);
            }
        }
        panic!("could not locate command body for {name}");
    }

    fn collect_rust_source_files(dir: &std::path::Path, out: &mut Vec<std::path::PathBuf>) {
        let mut entries: Vec<_> = std::fs::read_dir(dir)
            .expect("read src-tauri/src directory")
            .map(|entry| entry.expect("dir entry").path())
            .collect();
        entries.sort();
        for path in entries {
            if path.is_dir() {
                collect_rust_source_files(&path, out);
            } else if path.extension().and_then(|e| e.to_str()) == Some("rs") {
                out.push(path);
            }
        }
    }

    fn assert_gate_precedes_claims(label: &str, body: &str) {
        let wait_pos = [
            "wait_for_migration(",
            "wait_for_read_migration(",
            "wait_for_reserved_migration(",
        ]
        .into_iter()
        .filter_map(|needle| body.find(needle))
        // The runner waits before it claims, as its own check proves.
        .chain(body.find(&format!("{TICKETED_CONVERSION_RUNNER}(")))
        .min()
        .unwrap_or_else(|| {
            panic!("{label} must await a migration gate: {body}");
        });
        for needle in [
            ".claim_read(",
            "native_read_operation(",
            ".claim_analysis(",
            ".claim_conversion(",
            ".claim_download(",
            ".admit_engine_completion(",
            ".admit_account_completion(",
            "run_accepted_blocking(",
            ".accept(",
            "BLOCKING_GATEWAY",
            "pgn_path_authority",
            "database_repository",
            "puzzle_cache",
        ] {
            if let Some(claim_pos) = body.find(needle) {
                assert!(
                    wait_pos < claim_pos,
                    "{label} must await its migration gate (offset {wait_pos}) BEFORE `{needle}` (offset {claim_pos}): {body}"
                );
            }
        }
    }

    #[test]
    fn every_tauri_command_waits_for_migration_gate_before_claim_or_is_allowlisted() {
        let src_root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let mut rust_files = Vec::new();
        collect_rust_source_files(&src_root, &mut rust_files);
        assert!(
            !rust_files.is_empty(),
            "whole-tree scan must discover src-tauri/src/**/*.rs"
        );

        let read_rel = |rel: &str| {
            std::fs::read_to_string(src_root.join(rel))
                .unwrap_or_else(|e| panic!("failed to read {rel}: {e}"))
        };

        // Named choke points whose bodies must themselves await the migration gate BEFORE their
        // first claim/open (ORDER verified by `assert_gate_precedes_claims`).
        let conversion_runner = ticketed_conversion_runner();
        assert!(
            conversion_runner.contains("wait_for_reserved_migration(")
                && conversion_runner.contains("FolderSwitchKind::Database")
                && conversion_runner.contains("ReservationKind::Conversion"),
            "{TICKETED_CONVERSION_RUNNER} must wait on FolderSwitchKind::Database via wait_for_reserved_migration"
        );
        assert_gate_precedes_claims(
            &format!("db/mod.rs::{TICKETED_CONVERSION_RUNNER}"),
            conversion_runner,
        );
        for (rel, source, signature, worker) in [
            (
                "db/import.rs",
                include_str!("db/import.rs"),
                "async fn convert_pgn_command_core<",
                "convert_import_blocking",
            ),
            (
                "db/deletion.rs",
                include_str!("db/deletion.rs"),
                "async fn delete_duplicated_games_command_core<",
                "delete_duplicated_games_blocking",
            ),
            (
                "db/merge.rs",
                include_str!("db/merge.rs"),
                "pub async fn merge_databases(",
                "merge_databases_blocking",
            ),
            (
                "db/game_selection.rs",
                include_str!("db/game_selection.rs"),
                "pub async fn copy_games_to_database(",
                "copy_games_to_database_blocking",
            ),
            (
                "db/game_patterns.rs",
                include_str!("db/game_patterns.rs"),
                "pub async fn index_game_patterns(",
                "index_game_patterns_blocking",
            ),
        ] {
            let label = format!("{rel}::{signature}");
            let body = body_at_indent(source, signature);
            assert_eq!(
                body.matches(&format!("{TICKETED_CONVERSION_RUNNER}("))
                    .count(),
                1,
                "{label} must run through {TICKETED_CONVERSION_RUNNER}: {body}"
            );
            assert_body_offloads(body, &label, worker);
            assert_gate_precedes_claims(&label, body);
        }

        let db_search_src = read_rel("db/search.rs");
        let dispatch_search = body_at_indent(&db_search_src, "async fn dispatch_position_search<");
        assert!(
            dispatch_search.contains("wait_for_read_migration(")
                && dispatch_search.contains("FolderSwitchKind::Database"),
            "dispatch_position_search must wait on FolderSwitchKind::Database via wait_for_read_migration"
        );
        assert_gate_precedes_claims("db/search.rs::dispatch_position_search", dispatch_search);

        let coach_stats_search =
            body_at_indent(&db_search_src, "pub async fn position_stats_for_operation<");
        assert!(
            coach_stats_search.contains("wait_for_migration(")
                && coach_stats_search.contains("FolderSwitchKind::Database"),
            "position_stats_for_operation must wait on FolderSwitchKind::Database"
        );
        assert_gate_precedes_claims(
            "db/search.rs::position_stats_for_operation",
            coach_stats_search,
        );

        let fs_src = fs_source();
        let engine_install_rt = body_at_indent(
            fs_src,
            "pub(crate) async fn install_engine_workflow_runtime<",
        );
        assert!(
            engine_install_rt.contains("wait_for_reserved_migration(")
                && engine_install_rt.contains("FolderSwitchKind::Engine")
                && engine_install_rt.contains("ReservationKind::Download"),
            "install_engine_workflow_runtime must wait on FolderSwitchKind::Engine via wait_for_reserved_migration"
        );
        assert_gate_precedes_claims("fs.rs::install_engine_workflow_runtime", engine_install_rt);

        let download_file_rt = body_at_indent(fs_src, "async fn download_file_runtime<");
        assert!(
            download_file_rt.contains("wait_for_reserved_migration(")
                && download_file_rt.contains("ReservationKind::Download"),
            "download_file_runtime must wait on the destination's migrating FolderSwitchKind via wait_for_reserved_migration"
        );
        assert_gate_precedes_claims("fs.rs::download_file_runtime", download_file_rt);

        let accounts_src = read_rel("infra/operations/accounts.rs");
        let accounts_core = body_at_indent(
            &accounts_src,
            "pub(crate) async fn import_account_games_with_download<",
        );
        assert!(
            accounts_core.contains("wait_for_migration(")
                && accounts_core.contains("FolderSwitchKind::Database"),
            "import_account_games_with_download must wait on FolderSwitchKind::Database"
        );
        assert_gate_precedes_claims(
            "infra/operations/accounts.rs::import_account_games_with_download",
            accounts_core,
        );

        let opponents_src = read_rel("infra/operations/opponents.rs");
        let opponents_core = body_at_indent(
            &opponents_src,
            "pub(crate) async fn import_opponent_games_runtime<",
        );
        assert!(
            opponents_core.contains("wait_for_reserved_migration(")
                && opponents_core.contains("FolderSwitchKind::Database")
                && opponents_core.contains("ReservationKind::Download"),
            "import_opponent_games_runtime must wait on FolderSwitchKind::Database via wait_for_reserved_migration"
        );
        assert_gate_precedes_claims(
            "infra/operations/opponents.rs::import_opponent_games_runtime",
            opponents_core,
        );

        let main_src = read_rel("main.rs");
        let reconcile = body_at_indent(
            &main_src,
            "pub async fn reconcile_startup_path_owners_core(",
        );
        assert!(
            reconcile.contains("wait_for_migration(")
                && reconcile.contains("FolderSwitchKind::Engine"),
            "reconcile_startup_path_owners_core must wait on FolderSwitchKind::Engine"
        );
        assert_gate_precedes_claims("main.rs::reconcile_startup_path_owners_core", reconcile);

        let library_sync_src = read_rel("library_sync/worker.rs");
        let library_sync_scan =
            body_at_indent(&library_sync_src, "async fn scan_workspace_with_gate(");
        assert!(
            library_sync_scan.contains("wait_for_migration(")
                && library_sync_scan.contains("FolderSwitchKind::Database"),
            "library_sync::worker::scan_workspace_with_gate must wait on FolderSwitchKind::Database"
        );
        assert_gate_precedes_claims(
            "library_sync/worker.rs::scan_workspace_with_gate",
            library_sync_scan,
        );

        let library_sync_gate =
            body_at_indent(&library_sync_src, "async fn database_migration_gate(");
        assert!(
            library_sync_gate.contains("wait_for_migration(")
                && library_sync_gate.contains("FolderSwitchKind::Database"),
            "library_sync::worker::database_migration_gate must wait on FolderSwitchKind::Database"
        );
        // Every Library sync path that reads or writes a database passes the gate first.
        for function in [
            "async fn put_target(",
            "async fn pull_into(",
            "async fn create_from_website(",
        ] {
            let body = body_at_indent(&library_sync_src, function);
            let gate = body
                .find("self.database_migration_gate(")
                .unwrap_or_else(|| panic!("library_sync {function} must pass the migration gate"));
            if let Some(claim) = body.find("BLOCKING_GATEWAY") {
                assert!(
                    gate < claim,
                    "library_sync {function} must pass the migration gate before BLOCKING_GATEWAY"
                );
            }
        }

        // Commands that delegate through one of the verified choke points above or through
        // `EngineSupervisor` admission gates (whose own gate tests verify waiting before launch).
        let delegated_choke_points: &[(&str, &str)] = &[
            ("convert_pgn", "convert_pgn_command_core("),
            (
                "delete_duplicated_games",
                "delete_duplicated_games_command_core(",
            ),
            ("search_positions_stats", "dispatch_position_search("),
            ("search_positions_counts", "dispatch_position_search("),
            ("search_position", "dispatch_position_search("),
            (
                "install_engine_workflow",
                "install_engine_workflow_runtime(",
            ),
            ("download_file", "download_file_runtime("),
            ("import_account_games", "import_account_games_runtime("),
            ("import_opponent_games", "import_opponent_games_runtime("),
            (
                "reconcile_startup_path_owners",
                "reconcile_reported_path_owners(",
            ),
            ("prepare_engine_search", "prepare_engine_search("),
            ("get_best_moves", "get_best_moves_core("),
            ("get_engine_config", "get_engine_config_core("),
            ("start_game", ".start_game("),
            ("library_sync_snapshot", ".snapshot("),
            ("library_sync_turn_on", ".turn_on("),
            ("library_sync_turn_off", ".turn_off("),
            ("library_sync_set_file_selected", ".set_file_selected("),
            ("library_sync_now", ".sync_now("),
            ("library_sync_get_remote", ".get_remote("),
            ("library_sync_resolve_conflict", ".resolve_conflict("),
            (
                "library_sync_answer_database_folder",
                ".answer_database_folder(",
            ),
        ];

        // Single explicit allowlist of non-migrating commands across the entire `src-tauri/src`
        // tree, each with a verified one-line reason why it cannot touch a migrating
        // Database/Puzzle/Engine root. Any new `#[tauri::command]` in any file fails this test
        // until it either awaits its migration gate before its first claim/open or is classified.
        let non_migrating_allowlist: &[(&str, &str)] = &[
            // chesscom.rs
            (
                "get_public_chess_com_json",
                "public HTTP GET to api.chess.com only; touches no local root",
            ),
            // chessriddle.rs (remote ChessRiddle account & online puzzle training API + keychain)
            (
                "chessriddle_training_available",
                "reads in-memory ChessRiddle availability config only",
            ),
            (
                "chessriddle_training_next",
                "fetches next online puzzle from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_mistake_count",
                "fetches online mistake count from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_submit",
                "submits online puzzle attempt to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_hint",
                "requests an online puzzle hint from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_solving_aid",
                "reports shown help on an online puzzle to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_classify",
                "commits a mixed puzzle type guess to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_coordinates_submit",
                "saves a finished coordinates round to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_settings",
                "reads online training settings from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_save_training_settings",
                "saves online training settings to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_motifs",
                "reads online motif catalog from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_openings",
                "reads online opening catalog from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_open_page",
                "opens a fixed external HTTPS page in system browser only",
            ),
            (
                "chessriddle_active_run",
                "reads the running training session from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_training_plans",
                "lists saved training plans from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_start_run",
                "starts a training session on ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_read_run",
                "reads a training session from ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_submit_run",
                "saves a training session result to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_abort_run",
                "ends a training session on ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_run_feedback",
                "sends training session feedback to ChessRiddle HTTPS API only",
            ),
            (
                "chessriddle_account",
                "reads ChessRiddle account status from native credential store/API only",
            ),
            (
                "connect_chessriddle",
                "runs ChessRiddle OAuth flow and stores token in native credential store only",
            ),
            (
                "waiting_chessriddle_sign_in",
                "reads the running ChessRiddle sign-in attempt from memory only",
            ),
            (
                "cancel_sign_in",
                "cancels an in-flight sign-in attempt in memory only",
            ),
            (
                "disconnect_chessriddle",
                "clears ChessRiddle token from native credential store only",
            ),
            // coach/mod.rs
            (
                "coach_available",
                "reads Coach availability flag in memory only",
            ),
            (
                "coach_connection_handles",
                "lists Coach connection handles from app-data credential registry only",
            ),
            (
                "coach_job",
                "Coach jobs: reads the newest job from the notebook store, no folder",
            ),
            (
                "coach_job_change",
                "Coach jobs: one transition in the notebook store and a cancelled step, no folder",
            ),
            (
                "coach_connections",
                "lists Coach connections from app-data/keychain only",
            ),
            (
                "coach_save_api_connection",
                "saves Coach API connection in app-data/keychain only",
            ),
            (
                "coach_remove_connection",
                "removes Coach connection from app-data/keychain only",
            ),
            (
                "coach_sign_in_chatgpt",
                "runs ChatGPT OAuth flow in native credential store only",
            ),
            (
                "coach_begin_grok_sign_in",
                "starts Grok OAuth flow in native credential store only",
            ),
            (
                "coach_finish_grok_sign_in",
                "finishes Grok OAuth flow in native credential store only",
            ),
            (
                "coach_open_usage",
                "opens external provider usage URL in system browser only",
            ),
            (
                "coach_models",
                "queries remote Coach LLM provider models over HTTPS only",
            ),
            (
                "personal_tool_answer",
                "delivers the window's answer to a pending renderer-served Coach tool call in memory only; no filesystem access",
            ),
            (
                "scoresheet_pick_photos",
                "reads user-picked photos through one-shot ImageRead dialog grants; no Database/Puzzle/Engine root",
            ),
            (
                "scoresheet_paste_photo",
                "reads an image from the clipboard; touches no file root",
            ),
            (
                "book_open",
                "reads one user-picked PDF through a PdfBookRead dialog grant into the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "book_info",
                "reads the tab's PdfBook handle (a user-picked PDF) in the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "book_render_page",
                "reads the tab's PdfBook handle (a user-picked PDF) in the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "book_render_sharp_page",
                "reads the tab's PdfBook handle (a user-picked PDF) in the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "book_contents",
                "reads the tab's PdfBook handle (a user-picked PDF) in the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "book_search",
                "reads the tab's PdfBook handle (a user-picked PDF) in the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "book_recognize_region",
                "reads the tab's PdfBook handle (a user-picked PDF) in the book helper child; no Database/Puzzle/Engine root",
            ),
            (
                "scoresheet_take_dropped_photos",
                "reads dropped photos through one-shot ImageRead grants; no Database/Puzzle/Engine root",
            ),
            (
                "scoresheet_read",
                "sends already-read photo bytes to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_paste_picture",
                "reads an image from the clipboard; touches no file root",
            ),
            (
                "coach_choose_picture",
                "reads one user-picked image through a one-shot ImageRead dialog grant; no Database/Puzzle/Engine root",
            ),
            (
                "coach_chat_choose_pictures",
                "reads user-picked images through one-shot ImageRead dialog grants; no Database/Puzzle/Engine root",
            ),
            (
                "coach_chat_take_dropped_pictures",
                "reads dropped images through one-shot ImageRead grants; no Database/Puzzle/Engine root",
            ),
            (
                "coach_read_position",
                "sends an already-read picture to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_read_book_moves",
                "sends already-rendered book pages and a position to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_import_part",
                "sends one part of an already-read notes import to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_import_compare",
                "sends the starts of an import's proposals to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_read_game_note",
                "sends one already-read annotated game to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_read_tracking_sheet_part",
                "sends one part of an already-read tracking sheet to the Coach provider over HTTPS; touches no file root",
            ),
            (
                "coach_pick_document",
                "reads one user-picked document through a one-shot DocumentRead dialog grant; no Database/Puzzle/Engine root",
            ),
            (
                "coach_attach_material_file",
                "reads one user-picked document through a one-shot DocumentRead dialog grant and keeps its text in the app-owned Coach root; no Database/Puzzle/Engine root",
            ),
            (
                "coach_choose_material_file",
                "reads one user-picked document through a one-shot DocumentRead dialog grant and holds its text in memory for the window; no Database/Puzzle/Engine root",
            ),
            (
                "coach_attach_chosen_material_file",
                "keeps the text the window already read in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_discard_chosen_material_file",
                "drops the text the window holds in memory; touches no file root",
            ),
            (
                "coach_remove_material_file",
                "removes a material's stored text from the app-owned Coach root; touches no user file",
            ),
            (
                "coach_read_material_file",
                "reads one part of a material's stored text from the app-owned Coach root; touches no user file",
            ),
            (
                "coach_save_material_text",
                "stores edited text of a material's attached file in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_practice_session_append",
                "stores practice attempts in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_practice_session_end",
                "marks a practice session ended in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_practice_session_run",
                "stores a training session's results in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_practice_puzzle",
                "reads one recorded puzzle from the app-owned Coach root; touches no user file",
            ),
            (
                "coach_practice_attempt_note",
                "stores the player's note on a practice attempt in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_practice_attempt_note_read",
                "reads the note on a practice attempt from the app-owned Coach root; touches no user file",
            ),
            (
                "coach_chessdb_answers",
                "reads ChessDB's stored answers from the app-owned Coach root; touches no user file",
            ),
            (
                "coach_chessdb_answer_save",
                "stores one answer of ChessDB in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_conversations_list",
                "lists saved Coach conversations in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_conversation_read",
                "reads one saved Coach conversation from the app-owned Coach root; touches no user file",
            ),
            (
                "coach_conversation_save",
                "stores the window's Coach conversation in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_conversation_rename",
                "names one saved Coach conversation in the app-owned Coach root; touches no user file",
            ),
            (
                "coach_conversation_delete",
                "deletes one saved Coach conversation from the app-owned Coach root; touches no user file",
            ),
            (
                "scoresheet_store_photos",
                "stores validated scoresheet photos in app-owned ScoresheetPhotos root only; no Database/Puzzle/Engine root",
            ),
            (
                "scoresheet_read_photos",
                "reads validated 64-hex scoresheet photos from app-owned ScoresheetPhotos root only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_reconcile_source",
                "reconciles seen games in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_settled_games",
                "reads which games are settled in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_prune_sources",
                "prunes dropped sources in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_get_analysis",
                "reads stored analysis in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_put_analysis",
                "writes stored analysis in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_put_game_summary",
                "writes game summary in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_report_invalid",
                "deletes invalid document in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_query_reviewed_window",
                "queries reviewed game summaries in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "review_cache_lookup_by_analysis_key",
                "looks up visible reviewed sheets by analysis key in app-owned Coach root (reviews.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_entries",
                "lists notebook entries in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_entry",
                "creates a notebook entry in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_import_check",
                "compares import proposals with notebook entries in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_import_save",
                "creates imported notebook entries in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_update_entry",
                "updates a notebook entry in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_entry_archived",
                "archives or restores a notebook entry in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_principle_focus",
                "updates principle focus in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_entry",
                "deletes a notebook entry in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_kept_repertoire_moves",
                "lists the repertoire moves kept on purpose in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_lesson_training_items",
                "lists trainable lessons and their schedules in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_record_lesson_review",
                "stores a lesson's training schedule in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_export_markdown",
                "exports notebook entries from app-owned Coach root (notebook.db3) via native save dialog; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_damaged_status",
                "inspects restorable backups inside app-owned Coach root (backups/) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_restore_backup",
                "restores a damaged notebook from app-owned Coach backups/ only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_start_empty",
                "quarantines a damaged notebook and starts an empty one inside app-owned Coach root only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_mistake_categories",
                "lists and once-seeds mistake categories in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_mistake_category",
                "creates a mistake category in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_rename_mistake_category",
                "renames a mistake category in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_reorder_mistake_categories",
                "reorders mistake categories in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_mistake_category",
                "deletes a mistake category and clears takeaway links in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_game_notes_exist",
                "checks game notes by analysis key in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_save_game_notes",
                "creates imported game notes in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_import_game_notes",
                "creates or merges imported game notes in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_get_game_note",
                "reads a game note in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_save_game_note",
                "creates or updates a game note in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_game_note",
                "deletes a game note in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_game_notes",
                "lists and searches paged game notes in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_mistake_tally",
                "computes the mistake tally over game notes in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_principle_counts",
                "counts kept/rated game notes per principle in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_get_training_plan",
                "reads the training plan and setup dismissal in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_dismiss_training_setup",
                "records training setup dismissal in NotebookMeta in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_save_training_plan",
                "saves the training plan, areas and review questions in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_materials",
                "lists paged training materials in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_material",
                "creates a training material in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_update_material",
                "updates a training material in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_material_status",
                "sets or clears a training material's status in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_material",
                "deletes a training material and clears session-note links in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_session_notes",
                "lists paged training session notes in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_session_note",
                "creates a training session note in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_update_session_note",
                "updates a training session note in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_session_note",
                "deletes a training session note in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_training_minutes_summary",
                "sums logged training minutes per area and without area for a date range in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_get_auto_log",
                "reads whether automatic training logging is on in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_auto_log",
                "switches automatic training logging in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_log_pending_sessions",
                "reads ended and open practice sessions (coach/practice-sessions.db3) and writes training log entries in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_played_games_since",
                "reads from when on online games are logged, and sets it once, in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_log_played_games",
                "writes training log entries of the player's online games in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_record_analysis_time",
                "keeps the time spent on the player's own games and writes training log entries in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_log_account_training",
                "reads the connected account's attempts over the network and writes training log entries in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_training_review_offer_facts",
                "reads review offer facts (plan existence, first weekday, newest review end dates, session-note presence) in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_training_review",
                "creates a written training review in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_skip_training_review",
                "records a skipped training review period in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_update_training_review",
                "updates answers and ratings on an existing training review in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_fill_training_review_facts",
                "stores the computed facts of a training review that has none in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_training_review",
                "deletes a written training review in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_training_reviews",
                "lists paged written training reviews in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_get_training_review",
                "reads one written training review in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_earlier_monthly_ratings",
                "reads up to six earlier monthly reviews' rating lines in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_game_note_facts_summary",
                "sums game-note counts, takeaways by category, and principle marks for a full-date key range in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_coach_changes",
                "lists Coach change log records (all of one turn or newest 50) in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_get_player_profile",
                "reads the player's profile in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_player_profile_field",
                "writes one profile field in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_list_calendar",
                "reads dates and tasks of a day range in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_tasks",
                "writes training tasks in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_update_task",
                "updates one training task in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_task_done",
                "ticks one training task in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_set_task_comment",
                "writes one training task's comment in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_task",
                "deletes training tasks in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_create_event",
                "writes one calendar date in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_update_event",
                "updates one calendar date in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_skip_event_day",
                "leaves one week out of one weekly calendar date in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_delete_event",
                "deletes one calendar date in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_add_proposed_tasks",
                "writes the training tasks the player kept from a Coach proposal in app-owned Coach root (notebook.db3) only; no Database/Puzzle/Engine root",
            ),
            (
                "notebook_export_calendar",
                "exports calendar dates from app-owned Coach root (notebook.db3) via native save dialog; no Database/Puzzle/Engine root",
            ),
            // db/mod.rs
            (
                "clear_games",
                "clears in-memory SearchCache only; touches no filesystem root",
            ),
            // db/import.rs
            (
                "prepare_conversion",
                "mints a conversion ticket in OperationRegistry only",
            ),
            (
                "cancel_conversion",
                "cancels a conversion ticket in OperationRegistry only",
            ),
            (
                "release_conversion",
                "releases a conversion ticket in OperationRegistry only",
            ),
            // db/linked_collections.rs & batch.rs (app-data `collections/` + PGN workspaces)
            (
                "linked_collections_supported",
                "returns a compile-time capability boolean",
            ),
            (
                "edit_linked_collection",
                "edits PGN collection index in app-data `collections/`, not migrating db root",
            ),
            (
                "list_linked_collections",
                "lists PGN collections in app-data `collections/` and PGN workspace",
            ),
            (
                "rebuild_linked_collection",
                "rebuilds PGN collection index from PGN workspace in app-data `collections/`",
            ),
            (
                "reselect_linked_collection",
                "rebinds PGN collection to a PGN FileWorkspaceHandle",
            ),
            (
                "remove_missing_collection",
                "removes a PGN collection whose file is gone from app-data `collections/`",
            ),
            (
                "append_collection_games",
                "appends PGN games into app-data `collections/` index",
            ),
            // feedback.rs
            (
                "submit_feedback",
                "posts user feedback over HTTPS only; touches no migrating root",
            ),
            // file_workspace.rs (PGN file workspace + app-data trash; PGN is non-migrating)
            (
                "list_workspace_trash",
                "lists non-migrating PGN workspace trash in app-data",
            ),
            (
                "write_workspace_file_metadata",
                "writes sidecar metadata in non-migrating PGN workspace",
            ),
            (
                "get_file_folder_status",
                "reads status of non-migrating PGN file workspace",
            ),
            (
                "get_default_file_workspace",
                "resolves non-migrating PGN file workspace",
            ),
            (
                "open_file_workspace",
                "opens non-migrating PGN file workspace in OS file manager",
            ),
            (
                "issue_file_workspace",
                "user-picked non-migrating PGN file workspace",
            ),
            (
                "list_file_workspace",
                "lists files in non-migrating PGN file workspace",
            ),
            (
                "create_workspace_file",
                "creates PGN file in non-migrating PGN workspace",
            ),
            (
                "create_workspace_directory",
                "creates subfolder in non-migrating PGN workspace",
            ),
            (
                "move_workspace_entry",
                "moves entry inside non-migrating PGN workspace",
            ),
            (
                "rename_workspace_file",
                "renames entry inside non-migrating PGN workspace",
            ),
            (
                "rename_workspace_folder",
                "renames folder inside non-migrating PGN workspace",
            ),
            (
                "trash_workspace_entry",
                "moves PGN entry to non-migrating app-data trash",
            ),
            (
                "restore_workspace_trash_item",
                "restores PGN entry from non-migrating app-data trash",
            ),
            (
                "delete_workspace_trash_item",
                "deletes PGN entry from non-migrating app-data trash",
            ),
            (
                "empty_workspace_trash",
                "empties non-migrating app-data PGN trash",
            ),
            // infra/game_link.rs
            (
                "take_pending_game_links",
                "drains in-memory pending deep-link queue only",
            ),
            // infra/operations/accounts.rs (`import_account_games` is gated above)
            (
                "pending_account_completions",
                "reads in-memory AccountCompletion snapshots only",
            ),
            (
                "acknowledge_account_completion",
                "acknowledges an in-memory AccountCompletion entry only",
            ),
            // lexer.rs
            ("lex_pgn", "pure in-memory PGN lexer"),
            ("lex_pgn_games", "pure in-memory multi-game PGN lexer"),
            // clipboard_game.rs
            (
                "read_clipboard_game",
                "reads and classifies clipboard text in memory; touches no file root",
            ),
            // lichess.rs
            (
                "get_public_lichess_json",
                "public HTTP GET to lichess.org only; touches no local root",
            ),
            (
                "get_authenticated_lichess_account",
                "authenticated HTTP GET to lichess.org using native credential store only",
            ),
            (
                "get_authenticated_lichess_explorer",
                "authenticated HTTP GET to explorer.lichess.org only",
            ),
            // main.rs (`reconcile_startup_path_owners` & `reconcile_engine_attachments` are gated)
            (
                "prepare_native_read",
                "mints a read ticket in OperationRegistry only",
            ),
            (
                "cancel_native_read",
                "cancels a read ticket; must never block on migration",
            ),
            (
                "release_previous_document_operations",
                "cancels prior document's in-flight reservations on reload; must never block",
            ),
            (
                "close_splashscreen",
                "reveals main window after startup cloak; touches no filesystem root",
            ),
            (
                "open_app_log",
                "opens app log directory in OS file manager; touches no migrating root",
            ),
            (
                "open_external_url",
                "opens a validated external URL in the OS handler; touches no migrating root",
            ),
            (
                "print_webview",
                "opens the platform print dialog of the calling webview; touches no root",
            ),
            (
                "close_settled_window",
                "ends the calling window at quit; touches no root",
            ),
            (
                "set_restart_at_exit",
                "sets a flag for the end of the process; touches no root",
            ),
            (
                "shut_down_before_update",
                "ends the backend before an installer runs; must never block on migration",
            ),
            (
                "is_bmi2_compatible",
                "pure CPU feature detection in memory",
            ),
            ("memory_size", "pure OS RAM size query in memory"),
            // oauth.rs (Lichess OAuth + native credential store only)
            (
                "authenticate",
                "runs Lichess OAuth flow and stores token in native credential store only",
            ),
            (
                "get_authentication_status",
                "reads in-memory OAuth job status only",
            ),
            (
                "list_lichess_accounts",
                "lists Lichess accounts from native credential store only",
            ),
            (
                "remove_lichess_account",
                "removes Lichess account from native credential store only",
            ),
            (
                "revoke_legacy_lichess_token",
                "revokes legacy Lichess token via HTTPS only",
            ),
            (
                "migrate_legacy_lichess_token",
                "migrates Lichess token into native credential store only",
            ),
            // endgame/mod.rs (embedded tables and pools, and the app-owned endgame-tables
            // directory, which is never a switchable folder)
            (
                "endgame_catalog",
                "lists embedded endgame pools and table readiness from the app-owned endgame-tables directory only",
            ),
            (
                "endgame_next_exercise",
                "picks from embedded endgame pools and checks table readiness in the app-owned endgame-tables directory only",
            ),
            (
                "endgame_judge_move",
                "probes endgame tables from the app-owned endgame-tables directory only; touches no switchable folder",
            ),
            (
                "issue_endgame_table_download_destination",
                "registers the app-owned endgame-tables directory, which has no folder switch",
            ),
            // opening.rs (embedded ECO opening tables in memory)
            (
                "get_opening_from_name",
                "pure lookup in embedded in-memory ECO table",
            ),
            (
                "get_opening_from_fens",
                "pure lookup in embedded in-memory ECO table",
            ),
            (
                "search_opening_name",
                "pure search in embedded in-memory ECO table",
            ),
            // pgn.rs (PGN FileWorkspaceHandle operations; PGN is non-migrating)
            ("count_pgn_games", "reads non-migrating PGN FileWorkspaceHandle"),
            ("read_games", "reads non-migrating PGN FileWorkspaceHandle"),
            ("file_revision", "reads non-migrating PGN FileWorkspaceHandle"),
            ("read_game", "reads non-migrating PGN FileWorkspaceHandle"),
            ("move_games", "writes non-migrating PGN FileWorkspaceHandle"),
            ("apply_pgn_batch", "writes non-migrating PGN FileWorkspaceHandle"),
            ("delete_game", "writes non-migrating PGN FileWorkspaceHandle"),
            ("write_game", "writes non-migrating PGN FileWorkspaceHandle"),
            (
                "export_pgn_file",
                "copies a non-migrating PGN FileWorkspaceHandle to a PGN export destination",
            ),
            (
                "set_game_section",
                "writes non-migrating PGN FileWorkspaceHandle",
            ),
            (
                "set_game_orientation",
                "writes non-migrating PGN FileWorkspaceHandle",
            ),
            (
                "set_games_orientation",
                "writes non-migrating PGN FileWorkspaceHandle",
            ),
            (
                "set_game_names",
                "writes non-migrating PGN FileWorkspaceHandle",
            ),
            (
                "set_training_paused",
                "writes non-migrating PGN FileWorkspaceHandle",
            ),
            // version_history/commands.rs
            ("restore_file_version", "writes non-migrating PGN FileWorkspaceHandle"),
            (
                "version_history_overview",
                "reads only the app-owned version-history store and the authority registry",
            ),
            (
                "delete_all_versions",
                "deletes only inside the app-owned version-history store",
            ),
            (
                "delete_removed_versions",
                "deletes only inside the app-owned version-history store by bucket id",
            ),
            // practice.rs (non-migrating app-data `practice/` store)
            (
                "load_practice_deck",
                "reads non-migrating app-data `practice/` store",
            ),
            (
                "practice_epoch",
                "reads non-migrating app-data `practice/` epoch",
            ),
            (
                "record_practice_review",
                "writes non-migrating app-data `practice/` store",
            ),
            (
                "sync_practice_positions",
                "writes non-migrating app-data `practice/` store",
            ),
            (
                "reset_practice_deck",
                "writes non-migrating app-data `practice/` store",
            ),
            (
                "load_practice_reviews",
                "reads non-migrating app-data `practice/` store",
            ),
            (
                "acknowledge_practice_orphans",
                "cleans non-migrating app-data `practice/` orphans",
            ),
            (
                "repair_practice_deck",
                "repairs non-migrating app-data `practice/` store",
            ),
            (
                "create_practice_file_deck",
                "creates a file deck in non-migrating app-data `practice/` store",
            ),
            (
                "list_practice_decks",
                "lists non-migrating app-data `practice/` decks",
            ),
            // progress.rs (in-memory ProgressState only)
            ("get_progress", "reads in-memory ProgressState only"),
            (
                "failed_progress_snapshot",
                "reads in-memory ProgressState only",
            ),
            ("clear_progress", "clears in-memory ProgressState entry only"),
            // sound.rs
            (
                "get_sound_server_port",
                "returns in-memory localhost sound server port only",
            ),
            // voice.rs
            (
                "prepare_voice_clips",
                "downloads voice recordings into the app-owned voice-clips directory only",
            ),
            // speech/mod.rs (the Coach voice: the app-owned `speech/` directory, which has no
            // folder switch; besides it only the helper process and the audio device)
            (
                "speech_installed",
                "lists the app-owned speech directory only",
            ),
            (
                "speech_install",
                "downloads a signed speech archive into the app-owned speech directory only",
            ),
            (
                "speech_remove",
                "removes a tree of the app-owned speech directory only",
            ),
            (
                "speech_play",
                "reads installed speech trees and plays audio; touches no switchable folder",
            ),
            (
                "speech_playback_control",
                "controls the in-memory reading job only",
            ),
            (
                "speech_detect_language",
                "detects the language of the passed text in memory only",
            ),
            (
                "voice_input_start",
                "records the microphone into memory; reads the app-owned speech/ directory",
            ),
            (
                "voice_input_stop",
                "controls the in-memory voice input session only",
            ),
            (
                "voice_input_cancel",
                "controls the in-memory voice input session only",
            ),
            // unsaved_games.rs (non-migrating app-data `unsaved-games/` store)
            (
                "list_unsaved_games",
                "reads non-migrating app-data `unsaved-games/` store",
            ),
            (
                "remove_unsaved_game",
                "removes entry from non-migrating app-data `unsaved-games/` store",
            ),
            (
                "clear_unsaved_games",
                "clears non-migrating app-data `unsaved-games/` store",
            ),
            // workspace_session.rs (non-migrating app-data `workspace-session/` store)
            (
                "write_workspace_session_leaf",
                "writes non-migrating app-data `workspace-session/` store",
            ),
            (
                "read_workspace_session_fixed",
                "reads non-migrating app-data `workspace-session/` store",
            ),
            (
                "read_workspace_session_leaves",
                "reads non-migrating app-data `workspace-session/` store",
            ),
            (
                "list_workspace_session_names",
                "lists non-migrating app-data `workspace-session/` store",
            ),
            (
                "remove_workspace_session_leaf",
                "removes entry from non-migrating app-data `workspace-session/` store",
            ),
            (
                "quarantine_workspace_session_leaves",
                "quarantines corrupt leaves in non-migrating app-data `workspace-session/` store",
            ),
            (
                "clear_workspace_session",
                "clears non-migrating app-data `workspace-session/` store",
            ),
            // workspace_commands.rs
            (
                "issue_pgn_workspace",
                "PGN file picker; PGN is non-migrating (MANDATE 5)",
            ),
            (
                "issue_import_workspace",
                "PGN, ChessBase or SCID import picker; a database file gets a bounded ReadDatabaseSet dialog grant, never persisted",
            ),
            (
                "issue_pgn_export_destination",
                "PGN export save picker; PGN is non-migrating",
            ),
            (
                "save_board_snapshot",
                "saves a user-picked PNG export outside migrating roots",
            ),
            (
                "save_engine_logs",
                "saves a user-picked CSV export outside migrating roots",
            ),
            (
                "issue_download_destination",
                "user-picked one-file download folder outside migrating defaults",
            ),
            (
                "download_destination_is_known",
                "checks authority registry for a user-picked download PathRef",
            ),
            (
                "cancel_folder_switch",
                "stops a running move or drops a pending DialogGrant, in memory only",
            ),
            (
                "issue_engine_binary",
                "interactive OS file picker (never called at startup); a pick under a quiesced engine root is refused with Conflict by register_engine_file",
            ),
            (
                "issue_engine_resource",
                "interactive OS file/folder picker (never called at startup); any resource under a quiesced engine root is refused with Conflict at resolve/admission",
            ),
            (
                "engine_resource_available",
                "asks only whether an attached file or folder opens; answers false under a quiesced engine root and is asked again when Settings shows the entry",
            ),
            (
                "issue_engine_image",
                "copies an avatar image into non-migrating app-data `engine-images/`",
            ),
            (
                "read_engine_image",
                "reads an avatar image from non-migrating app-data `engine-images/`",
            ),
            (
                "issue_opening_book",
                "registers a user-picked opening book outside migrating roots",
            ),
            (
                "add_explorer_book",
                "registers a user-picked opening book outside migrating roots",
            ),
            (
                "read_opening_book",
                "reads a user-picked opening book outside migrating roots",
            ),
            // chess.rs (teardown/status/ticket commands; search/analysis/config are gated above)
            (
                "kill_engines",
                "terminates running engines for a tab; must never block on migration",
            ),
            (
                "retire_engine",
                "retires an engine id; must cancel parked admissions immediately",
            ),
            (
                "admit_engine_binary",
                "lets an engine start again with a program it had before; in memory only",
            ),
            (
                "retire_engine_binary",
                "retires one engine's previous program; must cancel its parked admissions immediately",
            ),
            (
                "kill_engine",
                "kills one engine key; must never block on migration",
            ),
            (
                "stop_engine",
                "stops an active search; must never block on migration",
            ),
            (
                "release_engine_search",
                "releases a search generation; must never block on migration",
            ),
            (
                "next_best_moves",
                "waits for results held in memory; reads no engine file",
            ),
            ("get_engine_logs", "reads in-memory UCI log buffer only"),
            (
                "prepare_analysis",
                "mints an analysis ticket in OperationRegistry only",
            ),
            (
                "cancel_analysis",
                "cancels an analysis ticket; must never block on migration",
            ),
            (
                "report_sacrifice_flags",
                "computes flags from the given moves in memory; touches no user file",
            ),
            // game.rs (in-flight game state/control commands; `start_game` is gated above)
            ("get_game_state", "reads in-memory GameManager state only"),
            (
                "make_game_move",
                "submits a human move to an already-started GameManager session",
            ),
            (
                "take_back_game_move",
                "takes back a move in an already-started GameManager session",
            ),
            (
                "resign_game",
                "resigns an already-started GameManager session",
            ),
            (
                "abort_game",
                "aborts an already-started GameManager session",
            ),
            (
                "get_game_engine_logs",
                "reads in-memory game engine log buffer only",
            ),
            // fs.rs (downloads/verification/tickets; `install_engine_workflow`, `download_file`, and `file_exists` are gated above)
            (
                "verify_signed_bytes",
                "pure cryptographic signature check in memory",
            ),
            (
                "pending_engine_completions",
                "reads in-memory EngineCompletion snapshots only",
            ),
            (
                "retire_engine_completion",
                "retires an in-memory EngineCompletion entry",
            ),
            (
                "acknowledge_engine_completion",
                "acknowledges an in-memory EngineCompletion entry",
            ),
            (
                "prepare_download",
                "mints a download ticket in OperationRegistry only",
            ),
            (
                "release_download",
                "releases a download ticket in OperationRegistry only",
            ),
            (
                "cancel_download",
                "cancels a download ticket; must never block on migration",
            ),
            (
                "cancel_download_for_progress",
                "cancels a download by progress id; must never block on migration",
            ),
            // db/game_patterns.rs
            (
                "list_game_patterns",
                "returns the compiled-in pattern catalogue; reads no database or file",
            ),
            // second_window.rs (window management only)
            (
                "close_second_window",
                "destroys the second window only; touches no local root",
            ),
            (
                "focus_second_window",
                "unminimizes and focuses the second window only; touches no local root",
            ),
            (
                "second_window_screen_connected",
                "compares the connected screens' names only; touches no local root",
            ),
            // spell_check.rs (the web view's spell checking only)
            (
                "set_spell_check",
                "sets the web view's spell checking; reads the system's dictionaries only",
            ),
        ];

        let mut used_allowlist: std::collections::HashSet<&str> = std::collections::HashSet::new();
        let mut total_commands = 0usize;

        for path in &rust_files {
            let rel = path
                .strip_prefix(&src_root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let source = std::fs::read_to_string(path)
                .unwrap_or_else(|e| panic!("failed to read {rel}: {e}"));
            for (name, attr_start) in enumerate_tauri_commands(&source) {
                total_commands += 1;
                if let Some(&(entry, reason)) = non_migrating_allowlist
                    .iter()
                    .find(|&&(allowed, _)| allowed == name)
                {
                    assert!(
                        !reason.trim().is_empty(),
                        "allowlist reason missing for {entry}"
                    );
                    used_allowlist.insert(entry);
                    continue;
                }
                let body = tauri_command_body(&source, attr_start, &name);
                assert!(
                    !body.contains(".claim_conversion("),
                    "{rel}::{name} must claim its conversion ticket through {TICKETED_CONVERSION_RUNNER}: {body}"
                );
                if let Some(&(_, choke_call)) =
                    delegated_choke_points.iter().find(|&&(cmd, _)| cmd == name)
                {
                    assert!(
                        body.contains(choke_call),
                        "{rel}::{name} must delegate through {choke_call}: {body}"
                    );
                    continue;
                }
                assert_gate_precedes_claims(&format!("{rel}::{name}"), body);
            }
        }
        assert!(
            total_commands >= 180,
            "whole-tree scan discovered unexpectedly few commands ({total_commands})"
        );

        // Ensure the allowlist contains no stale entries.
        for &(entry, _) in non_migrating_allowlist {
            assert!(
                used_allowlist.contains(entry),
                "stale entry in non_migrating_allowlist: {entry}"
            );
        }
    }

    #[test]
    fn native_picker_conversions_use_the_shared_redacting_helper() {
        // rustfmt puts map_err near into_path(), so cap the scan before following code if the "})" split misses.
        const CONVERSION_WINDOW_LINES: usize = 6;
        let mut sites = 0;
        for_each_production_region(|name, production, _| {
            for (offset, _) in production.match_indices(".into_path()") {
                sites += 1;
                let conversion = production[offset..].split("})").next().unwrap();
                let conversion = conversion
                    .lines()
                    .take(CONVERSION_WINDOW_LINES)
                    .collect::<Vec<_>>()
                    .join("\n");
                assert!(
                    conversion.contains("Error::native_selection("),
                    "{name}:{offset}: picker conversion must use Error::native_selection"
                );
                assert!(
                    !conversion.contains("Error::InvalidInput"),
                    "{name}:{offset}"
                );
                assert!(!conversion.contains("{error}"), "{name}:{offset}");
            }
        });
        assert_eq!(
            sites, 14,
            "Route any new picker through Error::native_selection and update the site count"
        );
        assert!(
            include_str!("puzzle.rs")
                .contains("Error::native_selection(\"invalid puzzle folder selection\""),
            "f-20261111-60: puzzle folder selection must not be mislabeled as file selection"
        );
    }

    #[test]
    fn create_workspace_file_publishes_through_exclusive_create() {
        let body = body_at_indent(
            file_workspace_source(),
            "fn create_owned_workspace_file_blocking(",
        );
        assert!(body.contains("atomic_create_at_identified_with_precommit("));
        assert!(body.contains("atomic_create_at_identified("));
        assert!(!body.contains("atomic_replace_at_identified"));
    }
}

#[cfg(test)]
mod close_settled_window_tests {
    use super::close_settled_window_with;

    /// The mock runtime neither ends a page process nor reports a destroyed window; that order is
    /// checked in the real app by `verify-app.mjs --workspace-restore`.
    #[test]
    fn closing_a_settled_window_is_accepted() {
        let app = tauri::test::mock_app();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("create main window");
        assert!(close_settled_window_with(&window).is_ok());
    }
}

#[cfg(test)]
mod print_webview_tests {
    use super::{print_failure, print_webview_with};
    use crate::error::ErrorCategory;

    #[test]
    fn print_opens_the_dialog_of_the_calling_webview() {
        let app = tauri::test::mock_app();
        let window = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("create main window");
        assert!(print_webview_with(window.as_ref()).is_ok());
    }

    /// Linux hands WebKitGTK the page margin itself; Windows and macOS take it from the stylesheet's
    /// `@page` rule. Both must stay the same margin.
    #[cfg(target_os = "linux")]
    #[test]
    fn linux_print_margin_matches_the_stylesheet_page_margin() {
        let css = include_str!("../../src/components/boards/print/PrintDocument.module.css");
        let page = css
            .split("@page")
            .nth(1)
            .expect("the print stylesheet has an @page rule");
        let block = page.split('}').next().unwrap_or_default();
        let margin = block
            .split("margin:")
            .nth(1)
            .and_then(|rest| rest.trim_start().split("mm").next())
            .and_then(|value| value.trim().parse::<f64>().ok())
            .expect("the @page rule sets one margin in mm");
        assert_eq!(margin, super::PRINT_MARGIN_MM);
    }

    #[test]
    fn a_print_failure_is_a_platform_error() {
        let error = print_failure(tauri::Error::WebviewNotFound);
        assert_eq!(error.category(), ErrorCategory::Platform);
    }
}

#[cfg(test)]
mod close_splashscreen_tests {
    use super::{
        reveal_main_window_for_renderer, run_main_window_reveal_fallback, show_labeled_main_window,
        Error, FallbackReveal, MainWindowReveal, MAIN_WINDOW_REVEAL_FALLBACK,
    };
    use crate::error::ErrorCategory;
    use std::time::Duration;
    use tauri::Manager;

    const TEST_DELAY: Duration = Duration::from_millis(1);

    fn mock_app_with_main_window() -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("create labeled main window");
        app
    }

    fn revealed(app: &tauri::App<tauri::test::MockRuntime>) -> bool {
        app.state::<MainWindowReveal>().is_revealed()
    }

    /// The cloak decisions recorded on this test's thread since the last call.
    fn cloak_calls() -> Vec<(String, bool)> {
        super::window_cloak::test_record::take()
    }

    /// A real top-level Win32 window, cloaked and uncloaked through the production primitive and
    /// read back through DWM, so the attribute, value and size passed to DWM are proven on Windows.
    #[cfg(windows)]
    #[test]
    fn hwnd_cloak_round_trips_through_dwm() {
        use super::window_cloak::set_hwnd_cloaked;
        use windows_sys::Win32::Graphics::Dwm::{
            DwmGetWindowAttribute, DWMWA_CLOAKED, DWM_CLOAKED_APP,
        };
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            CreateWindowExW, DestroyWindow, WS_POPUP,
        };

        fn cloaked_state(hwnd: windows_sys::Win32::Foundation::HWND) -> u32 {
            let mut state = 0u32;
            // SAFETY: the output pointer and size describe the local `u32` for the call's duration.
            let result = unsafe {
                DwmGetWindowAttribute(
                    hwnd,
                    DWMWA_CLOAKED as u32,
                    (&mut state as *mut u32).cast(),
                    std::mem::size_of::<u32>() as u32,
                )
            };
            assert!(result >= 0, "DwmGetWindowAttribute failed: {result:#010x}");
            state
        }

        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        // SAFETY: a hidden popup of the predefined STATIC class with no parent, menu or creation
        // data; the class name is NUL-terminated and outlives the call.
        let hwnd = unsafe {
            CreateWindowExW(
                0,
                class.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                0,
                0,
                64,
                64,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null(),
            )
        };
        assert!(!hwnd.is_null(), "CreateWindowExW failed");
        let cloak = set_hwnd_cloaked(hwnd, true);
        let cloaked = cloaked_state(hwnd);
        let uncloak = set_hwnd_cloaked(hwnd, false);
        let uncloaked = cloaked_state(hwnd);
        // SAFETY: `hwnd` was created above on this thread and is destroyed once.
        unsafe { DestroyWindow(hwnd) };
        assert!(cloak >= 0, "cloak failed: {cloak:#010x}");
        assert_eq!(cloaked & DWM_CLOAKED_APP, DWM_CLOAKED_APP);
        assert!(uncloak >= 0, "uncloak failed: {uncloak:#010x}");
        assert_eq!(uncloaked, 0);
    }

    #[test]
    fn missing_main_window_is_typed_invalid_input() {
        let app = tauri::test::mock_app();
        let error =
            show_labeled_main_window(app.handle()).expect_err("mock app has no main window");
        assert_eq!(error.category(), ErrorCategory::InvalidInput);
        let payload = serde_json::to_value(&error).expect("serialize missing-window error");
        assert_eq!(payload["tag"], "backend-error");
        assert_eq!(payload["category"], "invalid-input");
        assert_eq!(
            payload["message"],
            "Invalid input: no window labeled 'main' found"
        );
    }

    #[test]
    fn cloak_plugin_cloaks_only_the_main_window_and_the_renderer_reveal_uncloaks_it() {
        cloak_calls();
        let app = tauri::test::mock_builder()
            .plugin(super::window_cloak::plugin())
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("build app with the cloak plugin");
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("create labeled main window through the cloak hook");
        tauri::WebviewWindowBuilder::new(&app, "other", Default::default())
            .build()
            .expect("create a window the cloak hook ignores");
        assert_eq!(cloak_calls(), [("main".to_owned(), true)]);
        app.manage(MainWindowReveal::default());
        reveal_main_window_for_renderer(app.handle()).expect("renderer reveals main window");
        assert!(revealed(&app));
        assert_eq!(cloak_calls(), [("main".to_owned(), false)]);
    }

    #[test]
    fn reveal_fallback_waits_five_seconds() {
        assert_eq!(MAIN_WINDOW_REVEAL_FALLBACK, Duration::from_secs(5));
    }

    #[test]
    fn renderer_reveal_records_the_reveal_after_showing() {
        let app = mock_app_with_main_window();
        app.manage(MainWindowReveal::default());
        reveal_main_window_for_renderer(app.handle()).expect("renderer reveals main window");
        assert!(revealed(&app));
    }

    #[test]
    fn failed_renderer_reveal_is_not_recorded() {
        let app = tauri::test::mock_app();
        app.manage(MainWindowReveal::default());
        let error =
            reveal_main_window_for_renderer(app.handle()).expect_err("mock app has no main window");
        assert_eq!(error.category(), ErrorCategory::InvalidInput);
        assert!(!revealed(&app));
    }

    #[tokio::test]
    async fn fallback_reveals_a_main_window_the_renderer_never_revealed() {
        let app = mock_app_with_main_window();
        app.manage(MainWindowReveal::default());
        cloak_calls();
        let outcome = run_main_window_reveal_fallback(app.handle().clone(), TEST_DELAY).await;
        assert_eq!(outcome, FallbackReveal::Revealed);
        assert!(revealed(&app));
        assert_eq!(cloak_calls(), [("main".to_owned(), false)]);
    }

    #[tokio::test]
    async fn fallback_leaves_a_window_the_renderer_revealed_alone() {
        let app = mock_app_with_main_window();
        app.manage(MainWindowReveal::default());
        reveal_main_window_for_renderer(app.handle()).expect("renderer reveals main window");
        let outcome = run_main_window_reveal_fallback(app.handle().clone(), TEST_DELAY).await;
        assert_eq!(outcome, FallbackReveal::AlreadyRevealed);
        assert!(revealed(&app));
    }

    #[tokio::test]
    async fn fallback_reports_a_missing_main_window_without_recording_a_reveal() {
        let app = tauri::test::mock_app();
        app.manage(MainWindowReveal::default());
        let outcome = run_main_window_reveal_fallback(app.handle().clone(), TEST_DELAY).await;
        assert_eq!(outcome, FallbackReveal::Failed);
        assert!(!revealed(&app));
    }

    #[tokio::test]
    async fn fallback_without_reveal_state_still_shows_the_window() {
        let app = mock_app_with_main_window();
        let outcome = run_main_window_reveal_fallback(app.handle().clone(), TEST_DELAY).await;
        assert_eq!(outcome, FallbackReveal::Revealed);
    }

    #[tokio::test]
    async fn fallback_waits_for_its_delay_before_deciding() {
        let app = mock_app_with_main_window();
        app.manage(MainWindowReveal::default());
        let delay = Duration::from_millis(200);
        let started = std::time::Instant::now();
        let outcome = run_main_window_reveal_fallback(app.handle().clone(), delay).await;
        assert!(started.elapsed() >= delay);
        assert_eq!(outcome, FallbackReveal::Revealed);
    }

    #[test]
    fn existing_main_window_is_shown() {
        let app = tauri::test::mock_app();
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("create labeled main window");
        show_labeled_main_window(app.handle()).expect("show existing main window");
    }

    #[test]
    fn show_failure_stays_an_opaque_platform_payload() {
        let error = Error::from(tauri::Error::AssetNotFound(
            "/private/secret-tauri-asset".into(),
        ));
        assert_eq!(error.category(), ErrorCategory::Platform);
        let serialized = serde_json::to_string(&error).expect("serialize show failure");
        assert!(
            !serialized.contains("/private/secret-tauri-asset"),
            "tauri Display leaked in {serialized}"
        );
        let payload: serde_json::Value =
            serde_json::from_str(&serialized).expect("show failure is JSON");
        assert_eq!(payload["tag"], "backend-error");
        assert_eq!(payload["category"], "platform");
        assert_eq!(payload["message"], "platform failure");
    }
}

#[cfg(test)]
mod authority_unavailable_command_tests {
    use super::{reconcile_startup_path_owners, StudioState};
    use tauri::Manager;

    #[tokio::test]
    async fn unavailable_authority_commands_preserve_renderer_payloads() {
        use crate::infra::path_authority::{
            AuthorityUnavailable, DatabaseHandle, PathRef, StartupPathOwners,
        };
        for unavailable in [
            AuthorityUnavailable::Poisoned,
            AuthorityUnavailable::Uninitialized,
        ] {
            let state = StudioState::default();
            match unavailable {
                AuthorityUnavailable::Poisoned => state.pgn_path_authority.poison(),
                AuthorityUnavailable::Uninitialized => state.pgn_path_authority.uninstall(),
            }
            let app = tauri::test::mock_app();
            crate::studio_state::manage_state(&app, state);
            let accepted = reconcile_startup_path_owners(
                StartupPathOwners {
                    retained_ids: vec![],
                    trusted_families: vec![],
                },
                app.state::<StudioState>(),
            )
            .await
            .unwrap_err();
            tokio::time::timeout(
                std::time::Duration::from_secs(5),
                app.state::<StudioState>()
                    .startup_owners_reconciled
                    .notified(),
            )
            .await
            .expect("the photo sweep is told, also after a failure");
            let gateway = crate::db::create_indexes(
                DatabaseHandle::new(PathRef {
                    id: "unavailable-database".into(),
                }),
                app.state::<chessriddle_studio::AppState>(),
            )
            .await
            .unwrap_err();
            let expected = match unavailable {
                AuthorityUnavailable::Poisoned => "Conflict: path authority lock was poisoned",
                AuthorityUnavailable::Uninitialized => {
                    "Conflict: path authority is not initialized"
                }
            };
            for error in [accepted, gateway] {
                assert_eq!(
                    serde_json::to_value(error).unwrap(),
                    serde_json::json!({
                        "tag": "backend-error", "category": "conflict", "message": expected,
                    })
                );
            }
            assert!(app
                .state::<StudioState>()
                .operations
                .outstanding_labels()
                .unwrap()
                .is_empty());
        }
    }

    /// An entry only the Coach's notebook names survives the start; so does every entry while the
    /// notebook cannot be read.
    #[tokio::test]
    async fn the_start_keeps_what_the_notebook_names() {
        use crate::coach::notebook::{
            job_tests::job_of, jobs::JobGame, NotebookStore, MAX_ENTRIES,
        };
        use crate::infra::path_authority::{
            AppDataDir, FileWorkspaceHandle, PathAuthority, PathClass, PathOperation,
            PathOwnerFamily, SharedPathAuthority, StartupPathOwners,
        };
        for (named, readable, kept) in [
            (true, true, true),
            (false, true, false),
            (false, false, true),
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("puzzles.db3");
            std::fs::write(&path, b"puzzles").unwrap();
            let registry = dir.path().join("registry.json");
            let id = PathAuthority::open(registry.clone(), vec![])
                .unwrap()
                .migrate_legacy_os_path(
                    path.into_os_string(),
                    "Puzzles",
                    PathClass::PersistentFile,
                    vec![PathOperation::PuzzleRead, PathOperation::PuzzleDelete],
                )
                .unwrap()
                .id;
            let notebook = NotebookStore::for_test(
                AppDataDir::for_test(dir.path()),
                readable,
                MAX_ENTRIES,
                std::sync::Arc::new(|| 1),
            );
            if named {
                let mut job = job_of(1);
                job.items[0].game = JobGame::Chapter {
                    file: FileWorkspaceHandle::new(id.clone()),
                    chapter: 1,
                };
                notebook.create_coach_job(job).await.unwrap();
            }
            let state = StudioState {
                notebook,
                ..StudioState::with_paths(SharedPathAuthority::installed(
                    PathAuthority::open(registry, vec![]).unwrap(),
                ))
            };
            let app = tauri::test::mock_app();
            crate::studio_state::manage_state(&app, state);
            reconcile_startup_path_owners(
                StartupPathOwners {
                    retained_ids: vec![],
                    trusted_families: vec![PathOwnerFamily::PuzzleDatabase],
                },
                app.state::<StudioState>(),
            )
            .await
            .unwrap();
            let left = app
                .state::<StudioState>()
                .pgn_path_authority
                .with_mut(|authority| authority.has_persistent_id(&id.id))
                .unwrap();
            assert_eq!(left, kept, "named={named} readable={readable}");
        }
    }
}

#[cfg(test)]
mod game_link_intake_tests {
    use super::{
        accept_game_link, revealed_main_window, GameLinkHandoff, MainWindowReveal, StudioState,
    };
    use crate::infra::blocking::source_scan::body_at_indent;
    use crate::infra::game_link::{GameLinkPending, Intake};
    use crate::infra::path_authority::AppDataDir;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use tauri::{Listener as _, Manager as _};
    use tauri_specta::Event as _;

    const LINK: &str = "chessriddle-studio://import?url=https%3A%2F%2Flichess.org%2Fabcdefgh";
    const ENDPOINT_FILE: &str = "link-handoff.json";

    /// A mock application with the managed state and the "main" window of the real one, and a
    /// counter of the wake events it has announced.
    fn app() -> (tauri::App<tauri::test::MockRuntime>, Arc<AtomicUsize>) {
        let app = tauri::test::mock_app();
        tauri_specta::Builder::<tauri::test::MockRuntime>::new()
            .events(tauri_specta::collect_events!(GameLinkPending))
            .mount_events(&app);
        crate::studio_state::manage_state(&app, StudioState::default());
        app.manage(MainWindowReveal::default());
        tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("create labeled main window");
        let announced = Arc::new(AtomicUsize::new(0));
        let counter = announced.clone();
        app.listen_any(GameLinkPending::NAME, move |_| {
            counter.fetch_add(1, Ordering::SeqCst);
        });
        (app, announced)
    }

    /// What the renderer's drain would be handed now; it empties the queue.
    fn waiting(
        app: &tauri::App<tauri::test::MockRuntime>,
    ) -> Vec<crate::infra::game_link::GameLink> {
        tauri::async_runtime::block_on(crate::infra::game_link::take_pending_game_links(
            app.state::<chessriddle_studio::AppState>(),
        ))
        .expect("the drain command is infallible")
    }

    #[test]
    fn an_accepted_link_is_queued_and_announced_once() {
        let (app, announced) = app();

        assert_eq!(accept_game_link(app.handle(), LINK), Intake::Queued);

        assert_eq!(announced.load(Ordering::SeqCst), 1);
        assert_eq!(waiting(&app).len(), 1);
    }

    #[test]
    fn a_refused_link_is_neither_queued_nor_announced() {
        let (app, announced) = app();

        assert_eq!(
            accept_game_link(
                app.handle(),
                "chessriddle-studio://import?url=https%3A%2F%2Fexample.com"
            ),
            Intake::Refused
        );

        assert_eq!(announced.load(Ordering::SeqCst), 0);
        assert!(waiting(&app).is_empty());
    }

    #[test]
    fn a_link_beyond_the_queue_bound_is_not_announced() {
        let (app, announced) = app();
        let mut queued = 0;
        while accept_game_link(app.handle(), LINK) == Intake::Queued {
            queued += 1;
            assert!(queued <= 1024, "the queue has no bound");
        }

        assert_eq!(accept_game_link(app.handle(), LINK), Intake::Full);
        assert_eq!(announced.load(Ordering::SeqCst), queued);
        assert_eq!(waiting(&app).len(), queued);
    }

    #[test]
    fn a_link_without_managed_state_is_refused() {
        let app = tauri::test::mock_app();
        assert_eq!(accept_game_link(app.handle(), LINK), Intake::Refused);
    }

    #[test]
    fn the_window_is_brought_forward_only_after_the_startup_reveal() {
        let (app, _) = app();
        assert!(revealed_main_window(app.handle()).is_none());

        app.state::<MainWindowReveal>().record();

        assert_eq!(
            revealed_main_window(app.handle()).map(|window| window.label().to_owned()),
            Some("main".to_owned())
        );
        // The intake goes through that one decision and nothing else.
        let intake = body_at_indent(
            include_str!("main.rs"),
            "fn accept_game_link<R: tauri::Runtime>(",
        );
        assert!(intake.contains("if let Some(window) = revealed_main_window(app) {"));
        assert_eq!(intake.matches("get_webview_window").count(), 0);
        assert_eq!(intake.matches("set_focus").count(), 1);
    }

    #[test]
    fn only_the_holder_of_the_application_data_lock_listens() {
        let root = tempfile::tempdir().unwrap();
        let app_data = AppDataDir::for_test(root.path());
        let (app, _) = app();

        let unguarded = GameLinkHandoff::start(app.handle(), &app_data, false);
        assert!(unguarded.0.is_none());
        assert!(!root.path().join(ENDPOINT_FILE).exists());

        let owner = GameLinkHandoff::start(app.handle(), &app_data, true);
        assert!(owner.0.is_some());
        assert!(root.path().join(ENDPOINT_FILE).exists());

        tauri::async_runtime::block_on(owner.shutdown());
        assert!(!root.path().join(ENDPOINT_FILE).exists());
        // Without a listener there is nothing to stop.
        tauri::async_runtime::block_on(unguarded.shutdown());
    }

    #[cfg(unix)]
    #[test]
    fn a_listener_that_cannot_start_leaves_the_application_without_handoff() {
        let root = tempfile::tempdir().unwrap();
        // A directory in the endpoint's place: the owner cannot publish.
        std::fs::create_dir(root.path().join(ENDPOINT_FILE)).unwrap();
        let (app, _) = app();

        let handoff =
            GameLinkHandoff::start(app.handle(), &AppDataDir::for_test(root.path()), true);

        assert!(handoff.0.is_none());
        tauri::async_runtime::block_on(handoff.shutdown());
        assert!(root.path().join(ENDPOINT_FILE).is_dir());
    }

    #[test]
    fn application_exit_stops_the_handoff_before_the_backend_shuts_down() {
        let source = include_str!("main.rs");
        let cleanup = &source[source
            .find("async fn shutdown_cleanup(")
            .expect("the shutdown cleanup")..];
        let stopped = cleanup
            .find("if let Some(handoff) = app.try_state::<GameLinkHandoff>() {\n        handoff.shutdown().await;\n    }")
            .expect("the exit cleanup stops the game-link handoff");
        assert!(stopped < cleanup.find("shutdown_with_catalog_authority(").unwrap());
    }
}
