//! Reconciles the path entries the renderer still owns, once per start.

use crate::{
    error::Error,
    infra::path_authority::{PathRef, StartupPathOwners},
    AppState,
};

/// Reconciles the owners the renderer reports together with the entries native records refer to
/// (`native`); `None` when those could not be read, and then every candidate entry is kept.
pub async fn reconcile_reported_path_owners(
    mut owners: StartupPathOwners,
    native: Option<Vec<PathRef>>,
    state: &AppState,
) -> Result<(), Error> {
    match native {
        Some(native) => owners.retained_ids.extend(native),
        None => owners.trusted_families.clear(),
    }
    let reconciled = reconcile_startup_path_owners_core(owners, state).await;
    // Also after a failure: no entry is held then, so the sweep keeps every file and root folder.
    state.startup_owners_reconciled.notify_one();
    reconciled
}

pub async fn reconcile_startup_path_owners_core(
    owners: StartupPathOwners,
    state: &AppState,
) -> Result<(), Error> {
    state
        .folder_switch
        .wait_for_migration(crate::infra::path_authority::FolderSwitchKind::Engine, None)
        .await?;
    let authority = state.pgn_path_authority.clone();
    let pgn_repository = state.pgn_repository.clone();
    crate::infra::operations::run_accepted_blocking(
        &state.operations,
        "reconcile_startup_path_owners",
        move || {
            // Versions and the history switch are keyed by an entry's storage key and no renderer
            // owner reports them. Without a readable store every candidate entry is kept.
            let tracked = pgn_repository
                .version_store()
                .and_then(|store| store.map(|store| store.tracked_keys()).transpose())
                .unwrap_or_else(|error| {
                    log::warn!(
                        "startup path owners: version history is unreadable, keeping its files: {}",
                        error.diagnostic()
                    );
                    None
                });
            let keeps_storage_key =
                |key: &str| tracked.as_ref().is_none_or(|tracked| tracked.contains(key));
            authority.with_paths_unasked(|authority| {
                crate::infra::path_authority::require_durable(
                    authority.reconcile_startup_owners(owners, &keeps_storage_key)?,
                )?;
                // Owner reconciliation already committed. Maintenance failure must retain retry
                // state without rejecting unrelated startup ownership work.
                if let Err(error) = authority.collect_catalog_installs() {
                    log::warn!(
                        "catalog install startup cleanup failed: {}",
                        error.diagnostic()
                    );
                }
                Ok(())
            })?
        },
    )
    .await
}
