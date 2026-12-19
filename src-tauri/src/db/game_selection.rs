//! Copying games selected in a game list into another database.

use super::*;
use std::io::Seek;

/// Copies the selected games of `source` into `target` in the list's order, as Add games adds a
/// PGN: one transaction, a version first, progress frames under `progress_id`, Cancel through the
/// conversion ticket, duplicates added. Returns how many games were added.
#[tauri::command]
#[specta::specta]
#[allow(clippy::too_many_arguments)] // IPC contract is generated and intentionally stable.
pub async fn copy_games_to_database(
    progress_id: String,
    source: DatabaseHandle,
    selection: GameSelection,
    target: DatabaseHandle,
    ticket: Option<String>,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<u32, Error> {
    let query = selection.into_query()?;
    let owner = window.label();
    crate::wait_for_reserved_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Database,
        ticket.as_deref(),
        owner,
        crate::infra::operations::ReservationKind::Conversion,
    )
    .await?;
    let operation = match ticket.as_deref() {
        Some(ticket) => state.operations.claim_conversion(ticket, owner)?,
        None => state.operations.accept("copy_games_to_database")?,
    };
    let cancellation = operation.token();
    let authority = state.pgn_path_authority.clone();
    let repository = Arc::clone(&state.database_repository);
    let search_cache = Arc::clone(&state.search_cache);
    crate::infra::operations::run_native_operation(
        operation,
        "copy_games_to_database",
        async move {
            DATABASE_SCAN_BLOCKING_GATEWAY
                .spawn_cancellable(cancellation, move |token| {
                    copy_games_to_database_blocking(
                        &authority,
                        &repository,
                        &search_cache,
                        source,
                        query,
                        target,
                        app,
                        progress_id,
                        token,
                    )
                })
                .await
        },
    )
    .await
}

#[allow(clippy::too_many_arguments)] // The shared stores, the request and the operation's context.
pub(crate) fn copy_games_to_database_blocking<R: tauri::Runtime>(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    repository: &DatabaseRepository,
    search_cache: &Arc<SearchCache>,
    source: DatabaseHandle,
    query: GameQuery,
    target: DatabaseHandle,
    app: tauri::AppHandle<R>,
    progress_id: String,
    cancellation: &CancellationToken,
) -> Result<u32, Error> {
    #[cfg(test)]
    database_command_checkpoint("copy_games_to_database", &target);
    let written = resolve_database(authority, &target, PathOperation::DatabaseCreate)?;
    let read = resolve_database(authority, &source, PathOperation::DatabaseRead)?;
    if read.path() == written.path() {
        return Err(Error::InvalidInput(
            "games cannot be copied into the database they come from".into(),
        ));
    }
    // The selection is written to a private temporary PGN first, so the source is read before
    // the target's write lock is taken; the file is removed when it drops, on every exit.
    let mut staged = tempfile::tempfile()?;
    let selected = export::write_selection_pgn(
        authority,
        repository,
        &source,
        query,
        &mut staged,
        cancellation,
    )?;
    staged.flush()?;
    staged.seek(std::io::SeekFrom::Start(0))?;
    let imported = convert_sources_blocking(
        authority,
        repository,
        search_cache,
        // Unnamed: the progress entry keeps the renderer's translated "Selected games".
        vec![ImportSource::Staged {
            name: None,
            reader: Box::new(staged),
        }],
        target,
        None,
        app,
        String::new(),
        None,
        progress_id,
        cancellation,
        |_| Ok(()),
    )?
    .map_or(0, |converted| converted.games.iter().sum::<usize>());
    log::debug!("copied {imported} of {selected} selected games");
    u32::try_from(imported).map_err(|_| Error::ResourceLimit("too many games copied".into()))
}
