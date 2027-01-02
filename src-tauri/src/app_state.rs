//! The state every command shares, and the ways a command waits on it before it reads.

use std::sync::Arc;

use tauri::WebviewWindow;
use tokio::sync::Semaphore;

use crate::{
    db,
    engine::EngineSupervisor,
    error::Error,
    game::GameManager,
    infra::{
        self,
        operations::{OperationLease, OperationRegistry},
    },
    oauth::AuthLifecycle,
    progress, SearchCache,
};

#[derive(Clone)]
pub struct AppState {
    pub database_repository: Arc<db::DatabaseRepository>,
    pub new_request: Arc<Semaphore>,
    pub search_cache: Arc<SearchCache>,
    pub pgn_repository: crate::pgn::PgnRepository,
    pub pgn_path_authority: crate::infra::path_authority::SharedPathAuthority,
    pub folder_switch: crate::infra::path_authority::FolderSwitchCoordinator,
    pub workspace_mutation: Arc<std::sync::Mutex<()>>,
    /// Told once the renderer's owners were reconciled; the photo sweep waits for it.
    pub startup_owners_reconciled: Arc<tokio::sync::Notify>,

    pub engine_supervisor: Arc<EngineSupervisor>,
    /// The engine searches of the player that run now; background work gives way to them.
    pub player_searches: crate::engine::PlayerSearches,
    /// What the interactive searches found and the window has not taken yet.
    pub live_results: crate::engine::LiveResults,
    pub auth: Arc<AuthLifecycle>,
    /// Every sign-in that waits for a person in a browser, of all accounts and of the Coach.
    pub sign_ins: Arc<infra::sign_in_attempts::SignInAttempts>,
    pub credentials: Arc<crate::credentials::CredentialManager>,
    pub game_manager: Arc<GameManager>,
    pub progress_state: progress::ProgressStore,
    pub operations: OperationRegistry,
    pub puzzle_cache: Arc<tokio::sync::Mutex<crate::puzzle::PuzzleCache>>,
    pub http_transport: Arc<dyn crate::infra::net::DownloadTransport>,
    pub json_http_client: Arc<reqwest::Client>,
    pub speech: Arc<crate::speech::SpeechService>,
    /// Game links accepted from the operating system that the renderer has not taken yet.
    pub game_links: Arc<infra::game_link::PendingGameLinks>,
    /// Whether the one-shot database atomic-orphan sweep has been scheduled in this process.
    pub database_atomic_orphan_sweep_scheduled: Arc<std::sync::atomic::AtomicBool>,
}

impl AppState {
    pub fn try_new(credentials: Arc<crate::credentials::CredentialManager>) -> Result<Self, Error> {
        Self::try_new_with_builders(
            credentials,
            reqwest::Client::builder(),
            reqwest::Client::builder(),
        )
    }

    pub fn try_new_with_builders(
        credentials: Arc<crate::credentials::CredentialManager>,
        download_builder: reqwest::ClientBuilder,
        json_builder: reqwest::ClientBuilder,
    ) -> Result<Self, Error> {
        let http_transport = Arc::new(crate::infra::net::ProdTransport::new(download_builder)?);
        let json_http_client = Arc::new(crate::infra::net::native_json_http_client(json_builder)?);
        let operations = OperationRegistry::default();
        let folder_switch = crate::infra::path_authority::FolderSwitchCoordinator::default();
        let engine_supervisor =
            Arc::new(EngineSupervisor::with_folder_switch(folder_switch.clone()));
        let player_searches = crate::engine::PlayerSearches::default();
        Ok(Self {
            database_repository: Arc::new(db::DatabaseRepository::with_operations(
                operations.clone(),
            )),
            new_request: Arc::new(Semaphore::new(2)),
            search_cache: Arc::new(SearchCache::default()),
            pgn_repository: Default::default(),
            pgn_path_authority: crate::infra::path_authority::SharedPathAuthority::uninitialized(),
            folder_switch,
            workspace_mutation: Arc::new(std::sync::Mutex::new(())),
            startup_owners_reconciled: Arc::default(),
            engine_supervisor,
            player_searches: player_searches.clone(),
            live_results: Default::default(),
            auth: Arc::new(AuthLifecycle::default()),
            sign_ins: Arc::default(),
            credentials,
            game_manager: Arc::new(GameManager::with_player_searches(player_searches)),
            progress_state: Default::default(),
            operations,
            puzzle_cache: Arc::new(tokio::sync::Mutex::new(crate::puzzle::PuzzleCache::new())),
            http_transport,
            json_http_client,
            speech: Arc::default(),
            game_links: Arc::default(),
            database_atomic_orphan_sweep_scheduled: Arc::new(std::sync::atomic::AtomicBool::new(
                false,
            )),
        })
    }
}

#[cfg(any(test, feature = "test-support"))]
impl Default for AppState {
    fn default() -> Self {
        Self::try_new(Arc::new(crate::credentials::CredentialManager::default()))
            .expect("test AppState HTTP clients must be constructible")
    }
}

#[tauri::command]
#[specta::specta]
pub fn prepare_native_read(
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<String, Error> {
    state.operations.prepare_read(window.label())
}

#[tauri::command]
#[specta::specta]
pub fn cancel_native_read(
    ticket: String,
    window: WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    state.operations.cancel_read(&ticket, window.label())
}

/// Parks a prepared reservation ticket (read, analysis, download, or conversion) on a startup
/// migration gate, awaits the gate under that ticket's cancellation token, and refreshes the
/// reservation's `created_at` on exit so long migrations never cause spurious TTL expiry.
pub async fn wait_for_reserved_migration(
    state: &AppState,
    kind: crate::infra::path_authority::FolderSwitchKind,
    ticket: Option<&str>,
    owner: &str,
    reservation: crate::infra::operations::ReservationKind<'_>,
) -> Result<(), Error> {
    let parked = match ticket {
        Some(ticket) => state
            .operations
            .park_reserved_for_migration(ticket, owner, reservation)?,
        None => None,
    };
    let (cancellation, _park_guard) = match parked {
        Some((token, guard)) => (Some(token), Some(guard)),
        None => (None, None),
    };
    state
        .folder_switch
        .wait_for_migration(kind, cancellation.as_ref())
        .await
}

pub async fn wait_for_read_migration(
    state: &AppState,
    kind: crate::infra::path_authority::FolderSwitchKind,
    ticket: Option<&str>,
    owner: &str,
) -> Result<(), Error> {
    wait_for_reserved_migration(
        state,
        kind,
        ticket,
        owner,
        crate::infra::operations::ReservationKind::Read,
    )
    .await
}

pub fn native_read_operation(
    ticket: Option<String>,
    window: &WebviewWindow,
    state: &AppState,
    label: &str,
) -> Result<OperationLease, Error> {
    native_read_operation_for_owner(ticket, window.label(), state, label)
}

pub fn native_read_operation_for_owner(
    ticket: Option<String>,
    owner: &str,
    state: &AppState,
    label: &str,
) -> Result<OperationLease, Error> {
    match ticket {
        Some(ticket) => state.operations.claim_read(&ticket, owner, label),
        None => state.operations.accept(label),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    fn test_credentials() -> Arc<crate::credentials::CredentialManager> {
        Arc::new(crate::credentials::CredentialManager::default())
    }

    fn failing_client_builder() -> reqwest::ClientBuilder {
        reqwest::Client::builder().user_agent("\n")
    }

    #[test]
    fn app_state_constructs_both_http_clients() {
        assert!(AppState::try_new(test_credentials()).is_ok());
    }

    #[test]
    fn app_state_propagates_download_client_construction_failure() {
        assert!(AppState::try_new_with_builders(
            test_credentials(),
            failing_client_builder(),
            reqwest::Client::builder(),
        )
        .is_err());
    }

    #[test]
    fn app_state_propagates_json_client_failure_after_download_client_succeeds() {
        assert!(AppState::try_new_with_builders(
            test_credentials(),
            reqwest::Client::builder(),
            failing_client_builder(),
        )
        .is_err());
    }

    #[test]
    fn raw_read_claims_reject_wrong_owner_duplicate_and_expired_without_accepted_fallback() {
        let mut state = AppState::default();
        let ticket = state.operations.prepare_read("owner").unwrap();
        assert!(
            native_read_operation_for_owner(Some(ticket.clone()), "wrong", &state, "raw read")
                .is_err()
        );
        assert!(state.operations.outstanding_labels().unwrap().is_empty());
        let lease =
            native_read_operation_for_owner(Some(ticket.clone()), "owner", &state, "raw read")
                .unwrap();
        assert!(
            native_read_operation_for_owner(Some(ticket), "owner", &state, "raw read").is_err()
        );
        drop(lease);

        state.operations = OperationRegistry::with_reservation_ttl(Duration::ZERO);
        let expired = state.operations.prepare_read("owner").unwrap();
        assert!(
            native_read_operation_for_owner(Some(expired), "owner", &state, "raw read").is_err()
        );
        assert!(state.operations.outstanding_labels().unwrap().is_empty());

        let accepted =
            native_read_operation_for_owner(None, "owner", &state, "accepted read").unwrap();
        assert_eq!(
            state.operations.outstanding_labels().unwrap(),
            vec!["accepted read"]
        );
        drop(accepted);
    }
}
