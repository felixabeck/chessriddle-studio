//! Specta IPC commands for Studio Library sync (S-6).

use crate::{
    infra::path_authority::FileWorkspaceHandle,
    library_sync::{
        worker::ResolutionRequest, LibrarySyncDatabaseFolderAnswer, LibrarySyncError,
        LibrarySyncHandle, LibrarySyncOwner, LibrarySyncResolution, LibrarySyncSnapshot,
        LibrarySyncTurnOffMode,
    },
    StudioState,
};

fn sync_owner(state: &StudioState) -> Result<&LibrarySyncOwner, LibrarySyncError> {
    state
        .library_sync
        .get()
        .ok_or(LibrarySyncError::Unavailable)
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_snapshot(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?.snapshot(workspace).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_turn_on(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
    deselected: Vec<LibrarySyncHandle>,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?.turn_on(workspace, deselected).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_turn_off(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
    mode: LibrarySyncTurnOffMode,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?.turn_off(workspace, mode).await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_set_file_selected(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
    file: LibrarySyncHandle,
    selected: bool,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?
        .set_file_selected(workspace, file, selected)
        .await
}

#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_now(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?.sync_now(workspace).await
}

/// Gets the synced website files `ids` onto this device (Library sync on several devices).
#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_get_remote(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
    ids: Vec<String>,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?.get_remote(workspace, ids).await
}

/// Answers the conflict of `file`. `server_version` and `local_sha` come unchanged from the
/// conflict status the user answered, so an answer to an outdated conflict changes nothing.
#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_resolve_conflict(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
    file: LibrarySyncHandle,
    choice: LibrarySyncResolution,
    server_version: u32,
    local_sha: String,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?
        .resolve_conflict(
            workspace,
            file,
            ResolutionRequest {
                choice,
                server_version,
                local_sha,
            },
        )
        .await
}

/// Answers the question a changed Databases folder raised: keep or remove the website copies of the
/// synced databases that are not in it. Without that question it changes nothing.
#[tauri::command]
#[specta::specta]
pub(crate) async fn library_sync_answer_database_folder(
    state: tauri::State<'_, StudioState>,
    workspace: FileWorkspaceHandle,
    answer: LibrarySyncDatabaseFolderAnswer,
) -> Result<LibrarySyncSnapshot, LibrarySyncError> {
    sync_owner(&state)?
        .answer_database_folder(workspace, answer)
        .await
}
