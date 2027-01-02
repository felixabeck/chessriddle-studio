//! Installing engine and speech archives, and the completions a finished install leaves behind.
use super::*;
use crate::infra::path_authority::{CatalogAdoption, IncompleteTree, PreparedCatalogTree};

#[cfg(test)]
pub(super) fn resolve_engine_archive_destination(
    state: &AppState,
    destination: &crate::infra::path_authority::PathRef,
    directory_name: &std::ffi::OsStr,
) -> Result<(OpClass, crate::infra::path_authority::ResolvedPath), Error> {
    resolve_engine_archive_destination_cancellable(
        state,
        destination,
        directory_name,
        &CancellationToken::new(),
    )
}

pub(super) fn resolve_engine_archive_destination_cancellable(
    state: &AppState,
    destination: &crate::infra::path_authority::PathRef,
    directory_name: &std::ffi::OsStr,
    cancellation: &CancellationToken,
) -> Result<(OpClass, crate::infra::path_authority::ResolvedPath), Error> {
    use crate::infra::path_authority::{with_engine_root_probe, PathOperation};
    with_engine_root_probe(
        &state.pgn_path_authority,
        destination,
        PathOperation::DownloadArchive,
        cancellation,
        |authority, probe| {
            let operations = authority.download_operations(destination)?;
            let op = OpClass::from_operations(&operations)?;
            if op != OpClass::Engine {
                return Err(Error::InvalidInput(
                    "engine archive requires an engine destination".into(),
                ));
            }
            let resolved = authority.resolve_with_engine_probe(
                destination,
                crate::infra::path_authority::PathOperation::DownloadArchive,
                &[directory_name.to_os_string()],
                probe,
            )?;
            Ok((op, resolved))
        },
    )
}

pub(super) fn create_engine_archive_staging(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    destination: &crate::infra::path_authority::PathRef,
    resolved: &crate::infra::path_authority::ResolvedPath,
    cancellation: &CancellationToken,
) -> Result<crate::infra::fs::OwnedStagingDir, Error> {
    resolved
        .create_archive_staging(OpClass::Engine.new_entry_access())
        .map_err(|error| {
            crate::infra::path_authority::probe_engine_root_failure(
                authority,
                destination,
                error,
                cancellation,
            )
        })
}

/// Downloads and atomically installs an engine archive into an authority-managed directory.
/// Archive extraction occurs entirely in a private staging directory; the sealed authority API
/// commits the completed tree only after all archive validation succeeds.
#[allow(clippy::too_many_arguments)]
pub(super) async fn download_engine_archive_core<R: tauri::Runtime>(
    progress_lease: ProgressLease,
    url: String,
    destination: crate::infra::path_authority::PathRef,
    directory_name: String,
    executable: String,
    job_id: String,
    integrity: ArtifactIntegrity,
    app: tauri::AppHandle<R>,
    state: AppState,
    cancellation: CancellationToken,
    commit_gate: crate::infra::operations::OperationCommitGate,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<(), Error> {
    let result = async {
        let directory_name = std::ffi::OsString::from(directory_name);
        let resolution_state = state.clone();
        let resolution_destination = destination.clone();
        let resolution_cancellation = cancellation.clone();
        let (op, mut resolved) = crate::infra::blocking::BLOCKING_GATEWAY
            .spawn(move || {
                resolve_engine_archive_destination_cancellable(
                    &resolution_state,
                    &resolution_destination,
                    &directory_name,
                    &resolution_cancellation,
                )
            })
            .await?;
        validate_integrity(op, &url, &integrity)?;
        if cancellation.is_cancelled() {
            return Err(Error::Cancellation);
        }
        // Adopt an existing tree only when it holds the expected executable. Never replace
        // a registered tree because an engine may still be executing from it: a tree without the
        // executable only gets the files back that it lost.
        let adoption_authority = state.pgn_path_authority.clone();
        let adoption_destination = destination.clone();
        let adoption_cancellation = cancellation.clone();
        let (adoption, resolved) = crate::infra::blocking::BLOCKING_GATEWAY
            .spawn(move || {
                let adoption = crate::infra::path_authority::with_engine_root_probe(
                    &adoption_authority,
                    &adoption_destination,
                    crate::infra::path_authority::PathOperation::DownloadArchive,
                    &adoption_cancellation,
                    |authority, probe| {
                        authority.adopt_catalog_archive_with_probe(
                            &adoption_destination,
                            &mut resolved,
                            &executable,
                            probe,
                        )
                    },
                )?;
                Ok((adoption, resolved))
            })
            .await?;
        if adoption == CatalogAdoption::Present {
            commit_gate.begin_commit()?;
            return Ok(());
        }
        let archive_target = resolved
            .target()
            .ok_or_else(|| {
                Error::InvalidInput("archive destination needs a target directory".into())
            })?
            .to_path_buf();
        let resolved = std::sync::Arc::new(resolved);
        let staging_authority = resolved.clone();
        let staging_registry = state.pgn_path_authority.clone();
        let staging_destination = destination.clone();
        let staging_cancellation = cancellation.clone();
        let (prepared_tx, prepared_rx) = tokio::sync::oneshot::channel();
        let (publish_tx, publish_rx) = tokio::sync::oneshot::channel();
        let publication_authority = state.pgn_path_authority.clone();
        let progress_error_diagnosed = AtomicBool::new(false);
        let deadline = DownloadDeadline::for_download();
        let producer = prepare_archive_download(
            ArchiveDownloadRequest {
                op,
                url: &url,
                transport: state.http_transport.as_ref(),
                token: None,
                total_size: None,
                deadline: &deadline,
                expected_sha256: Some(&integrity.sha256),
            },
            &archive_target,
            move |_prefix| {
                create_engine_archive_staging(
                    &staging_registry,
                    &staging_destination,
                    &staging_authority,
                    &staging_cancellation,
                )
            },
            cancellation.clone(),
            |progress| {
                report_running_download_progress(
                    &state,
                    &app,
                    &progress_lease,
                    progress * DOWNLOAD_PROGRESS_SHARE,
                    &progress_error_diagnosed,
                    &cancellation,
                )
            },
            move |mut staging, _pin, token| {
                // The worker retains the owner while the async side ends its preparation
                // deadline. A dropped/expired awaiter closes the permit and cleanup runs here.
                if prepared_tx.send(()).is_err()
                    || publish_rx.blocking_recv().is_err()
                    || token.is_cancelled()
                {
                    return Err(Error::Cancellation);
                }
                commit_gate.begin_commit()?;
                if let CatalogAdoption::Incomplete(incomplete) = adoption {
                    return complete_engine_archive_tree(
                        &publication_authority,
                        &destination,
                        &resolved,
                        &mut staging,
                        incomplete,
                    );
                }
                publish_engine_archive_tree(
                    &publication_authority,
                    &destination,
                    &resolved,
                    &mut staging,
                )
            },
        );
        let admission = async move {
            if prepared_rx.await.is_ok() {
                let _ = publish_tx.send(());
            } else {
                drop(publish_tx);
            }
        };
        let install_result = await_staging_deadline_with_admission(
            &deadline,
            &cancellation,
            "engine archive download deadline exceeded",
            producer,
            admission,
        )
        .await;
        if let Err(error) = install_result {
            report_download_error(&state, &app, &progress_lease, &job_id, &error);
            return Err(error);
        }
        Ok(())
    }
    .await;
    result.map_err(log_and_sanitize_download_error)
}

#[tauri::command]
#[specta::specta]
pub async fn install_engine_workflow(
    id: String,
    request: crate::infra::operations::completions::EngineInstallRequest,
    job_id: String,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<crate::infra::operations::completions::EngineCompletion, Error> {
    install_engine_workflow_runtime(
        id,
        request,
        job_id,
        app,
        window.label().to_owned(),
        state.inner().clone(),
    )
    .await
}

pub(crate) async fn install_engine_workflow_runtime<R: tauri::Runtime>(
    id: String,
    request: crate::infra::operations::completions::EngineInstallRequest,
    job_id: String,
    app: tauri::AppHandle<R>,
    owner: String,
    state: AppState,
) -> Result<crate::infra::operations::completions::EngineCompletion, Error> {
    crate::wait_for_reserved_migration(
        &state,
        crate::infra::path_authority::FolderSwitchKind::Engine,
        Some(&job_id),
        &owner,
        crate::infra::operations::ReservationKind::Download,
    )
    .await?;
    let (snapshot, lease) = state.operations.admit_engine_completion(
        &id,
        &owner,
        &job_id,
        request,
        MAX_ACTIVE_DOWNLOADS,
    )?;
    let Some(lease) = lease else {
        return Ok(snapshot);
    };
    run_engine_install_completion(
        snapshot,
        lease,
        app,
        state.clone(),
        production_integrity_validator(),
        owner.clone(),
    )
    .await
}

/// The command receiver owns no continuation. Both result retention and all native tails run
/// inside the accepted operation, including when that receiver disappears after publication.
pub(super) async fn run_engine_install_completion<R: tauri::Runtime>(
    snapshot: crate::infra::operations::completions::EngineCompletion,
    lease: crate::infra::operations::OperationLease,
    app: tauri::AppHandle<R>,
    state: AppState,
    validate_integrity: ArtifactIntegrityValidator,
    owner: String,
) -> Result<crate::infra::operations::completions::EngineCompletion, Error> {
    use futures_util::FutureExt as _;
    use tauri_specta::Event as _;
    let cancellation = lease.token();
    let commit_gate = lease.commit_gate();
    crate::infra::operations::run_native_operation(lease, "install_engine_workflow", async move {
        let id = &snapshot.id;
        let request = &snapshot.request;
        let progress = begin_progress(&state.progress_state, &app, request.progress_id.clone());
        let result = match &progress {
            Ok(progress) => {
                state
                    .operations
                    .set_engine_completion_progress(id, progress.clone())?;
                match std::panic::AssertUnwindSafe(engine_install_workflow_core(
                    &snapshot,
                    &app,
                    &state,
                    cancellation,
                    commit_gate,
                    progress.clone(),
                    validate_integrity,
                ))
                .catch_unwind()
                .await
                {
                    Ok(result) => result,
                    Err(_) => Err(Error::Conflict("engine completion worker panicked".into())),
                }
            }
            Err(_) => Err(Error::Conflict(
                "engine completion progress unavailable".into(),
            )),
        };
        let terminal = state.operations.finish_engine_completion(id, &result)?;
        if let (Err(error), Ok(progress)) = (&result, &progress) {
            report_download_error(&state, &app, progress, id, error);
        }
        if let Err(error) =
            (crate::infra::operations::completions::CompletionChanged { id: id.clone() })
                .emit_to(&app, owner)
        {
            log::warn!("completion {id} notification failed: {error}");
        }
        // Errors retain the renderer-safe payload for recovery, and are fully logged natively.
        if let Err(error) = result {
            log::error!("engine completion {id} failed: {}", error.diagnostic());
        }
        Ok(terminal)
    })
    .await
}

const MAX_RETAINED_ENGINE_CONFIGURATION_BYTES: usize = 256 * 1024;
// Download reports occupy the first 90 percent of the bar. Configuration is marked at 95
// so the last slice stays available for renderer application.
pub(super) const DOWNLOAD_PROGRESS_SHARE: f32 = 0.9;
const CONFIGURATION_READY_PROGRESS: f32 = 95.0;

async fn engine_install_workflow_core<R: tauri::Runtime>(
    snapshot: &crate::infra::operations::completions::EngineCompletion,
    app: &tauri::AppHandle<R>,
    state: &AppState,
    cancellation: CancellationToken,
    commit_gate: crate::infra::operations::OperationCommitGate,
    progress: ProgressLease,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<crate::infra::operations::completions::InstalledEngineResult, Error> {
    use crate::infra::operations::completions::EngineInstallIntent;
    let id = &snapshot.id;
    let request = &snapshot.request;
    let root = request.root.clone();
    let old = match &request.intent {
        EngineInstallIntent::Upgrade { expected, .. } => Some(expected.id.clone()),
        _ => None,
    };
    let authority = state.pgn_path_authority.clone();
    let workflow_id = id.to_owned();
    let destination = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            let mut resources = vec![root.id.clone()];
            resources.extend(old);
            authority.with_mut(|authority| {
                authority.retain_completion_resources(&workflow_id, resources)
            })??;
            crate::workspace_commands::engine_archive_destination_blocking(&authority, root)
        })
        .await?;
    let archive = request
        .url
        .rsplit('/')
        .next()
        .ok_or_else(|| Error::InvalidInput("engine archive URL unavailable".into()))?;
    let directory = format!("{archive}-{}", request.sha256.to_ascii_lowercase());
    download_engine_archive_core(
        progress.clone(),
        request.url.clone(),
        destination,
        directory.clone(),
        request.relative_path.clone(),
        id.to_owned(),
        ArtifactIntegrity {
            sha256: request.sha256.clone(),
            signature: request.signature.clone(),
        },
        app.clone(),
        state.clone(),
        cancellation,
        commit_gate,
        validate_integrity,
    )
    .await?;
    // Publication is the irreversible commit gate. Registration and probing are its accepted tail.
    let authority = state.pgn_path_authority.clone();
    let root = request.root.clone();
    let relative = format!("{directory}/{}", request.relative_path);
    let workflow_id = id.to_owned();
    let old = match &request.intent {
        EngineInstallIntent::Upgrade { expected, .. } => Some(expected.id.clone()),
        _ => None,
    };
    let handle = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            let handle = crate::workspace_commands::register_installed_engine_blocking(
                &authority,
                root.clone(),
                relative,
            )?;
            let mut resources = vec![root.id, handle.id.clone()];
            resources.extend(old);
            authority.with_mut(|authority| {
                authority.retain_completion_resources(&workflow_id, resources)
            })??;
            Ok(handle)
        })
        .await?;
    let config = crate::chess::get_engine_config_core(handle.clone(), state).await?;
    if serde_json::to_vec(&config)
        .map_err(|_| {
            Error::Conflict("engine completion configuration could not be encoded".into())
        })?
        .len()
        > MAX_RETAINED_ENGINE_CONFIGURATION_BYTES
    {
        return Err(Error::ResourceLimit(
            "engine completion configuration exceeds its limit".into(),
        ));
    }
    if let Err(error) = update_progress_with_state(
        &state.progress_state,
        app,
        &progress,
        CONFIGURATION_READY_PROGRESS,
        ProgressState::Running,
    ) {
        log::warn!(
            "engine completion {id} progress notification failed: {}",
            error.diagnostic()
        );
    }
    Ok(
        crate::infra::operations::completions::InstalledEngineResult {
            handle,
            config,
            filename: request
                .relative_path
                .rsplit('/')
                .next()
                .unwrap_or(&request.name)
                .to_owned(),
        },
    )
}

#[tauri::command]
#[specta::specta]
pub fn pending_engine_completions(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<Vec<crate::infra::operations::completions::EngineCompletion>, Error> {
    state.operations.engine_completions(window.label())
}

#[tauri::command]
#[specta::specta]
pub async fn retire_engine_completion(
    id: String,
    current: Option<crate::infra::path_authority::EngineHandle>,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    retire_engine_completion_runtime(
        id,
        current,
        window.label().to_owned(),
        state.inner().clone(),
    )
    .await
}

pub(crate) async fn retire_engine_completion_runtime(
    id: String,
    current: Option<crate::infra::path_authority::EngineHandle>,
    owner: String,
    state: AppState,
) -> Result<(), Error> {
    use crate::infra::operations::completions::{
        CompletionOutcome, EngineApplicationStep, EngineInstallIntent,
    };
    let (application, start) = state.operations.begin_engine_application(
        &id,
        &owner,
        EngineApplicationStep::Retirement,
    )?;
    if let Some(start) = start {
        crate::infra::operations::run_completion_application(
            start.lease,
            start.result,
            "retire_engine_completion",
            async move {
                let (
                    EngineInstallIntent::Upgrade {
                        engine_id,
                        expected,
                    },
                    CompletionOutcome::Succeeded(installed),
                ) = (start.snapshot.request.intent, start.snapshot.outcome)
                else {
                    return Err(Error::Conflict(
                        "completion is not an installed upgrade".into(),
                    ));
                };
                let transition = current.as_ref() == Some(&installed.handle);
                let captured = start
                    .retirement
                    .get_or_try_init(|| {
                        state.engine_supervisor.capture_binary_retirement(
                            engine_id,
                            expected.id,
                            installed.handle.id,
                            transition,
                        )
                    })
                    .await?;
                state
                    .engine_supervisor
                    .resume_binary_retirement(captured)
                    .await?;
                state.operations.finish_engine_retirement(&id, &owner)
            },
        );
    }
    application.await.map_err(Error::Shared)
}

#[tauri::command]
#[specta::specta]
pub async fn acknowledge_engine_completion(
    id: String,
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, AppState>,
) -> Result<(), Error> {
    acknowledge_engine_completion_runtime(id, app, window.label().to_owned(), state.inner().clone())
        .await
}

pub(crate) async fn acknowledge_engine_completion_runtime<R: tauri::Runtime>(
    id: String,
    app: tauri::AppHandle<R>,
    owner: String,
    state: AppState,
) -> Result<(), Error> {
    use crate::infra::operations::completions::EngineApplicationStep;
    let (application, start) = state.operations.begin_engine_application(
        &id,
        &owner,
        EngineApplicationStep::Acknowledgement,
    )?;
    if let Some(start) = start {
        crate::infra::operations::run_completion_application(
            start.lease,
            start.result,
            "acknowledge_engine_completion",
            async move {
                crate::infra::blocking::BLOCKING_GATEWAY
                    .spawn(move || {
                        let progress = state.pgn_path_authority.with_mut(|authority| {
                            let progress = state
                                .operations
                                .acknowledge_engine_completion(&id, &owner)?;
                            authority.release_completion_resources(&id);
                            Ok::<_, Error>(progress)
                        })??;
                        if let Some(progress) = progress {
                            // Failed/cancelled progress is terminal-sticky and cannot become success here.
                            if let Err(error) = update_progress_with_state(
                                &state.progress_state,
                                &app,
                                &progress,
                                100.0,
                                ProgressState::Succeeded,
                            ) {
                                log::warn!(
                                    "completion {id} final progress failed: {}",
                                    error.diagnostic()
                                );
                            }
                        }
                        Ok(())
                    })
                    .await
            },
        );
    }
    application.await.map_err(Error::Shared)
}

/// Publishes a fully extracted engine archive onto its authority-resolved destination. Split out
/// from `download_engine_archive` so ownership can pass directly from preparation into inventory
/// and the retained-parent commit. The caller keeps the owner on its blocking worker.
pub(crate) fn publish_engine_archive_tree(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    destination: &crate::infra::path_authority::PathRef,
    resolved: &crate::infra::path_authority::ResolvedPath,
    staging_dir: &mut crate::infra::fs::OwnedStagingDir,
) -> Result<(), Error> {
    install_engine_archive_tree(
        authority,
        destination,
        resolved,
        staging_dir,
        PreparedCatalogTree::of_archive,
    )
}

/// Gives an installed tree that lost its executable the missing files back from the same archive.
/// A tree that holds anything the archive does not is refused and stays as it is.
pub(crate) fn complete_engine_archive_tree(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    destination: &crate::infra::path_authority::PathRef,
    resolved: &crate::infra::path_authority::ResolvedPath,
    staging_dir: &mut crate::infra::fs::OwnedStagingDir,
    incomplete: IncompleteTree,
) -> Result<(), Error> {
    install_engine_archive_tree(
        authority,
        destination,
        resolved,
        staging_dir,
        |staging, probe| PreparedCatalogTree::completing(resolved, staging, incomplete, probe),
    )
}

/// Files are read, hashed and synced while the authority is free, because every command that
/// resolves a path waits for it. Only the record and the renames hold it.
fn install_engine_archive_tree(
    authority: &crate::infra::path_authority::SharedPathAuthority,
    destination: &crate::infra::path_authority::PathRef,
    resolved: &crate::infra::path_authority::ResolvedPath,
    staging_dir: &mut crate::infra::fs::OwnedStagingDir,
    prepare: impl FnOnce(
        &crate::infra::fs::OwnedStagingDir,
        &mut crate::infra::path_authority::EngineRootProbe,
    ) -> Result<PreparedCatalogTree, Error>,
) -> Result<(), Error> {
    use crate::infra::path_authority::{
        with_engine_root_probe, with_unlocked_engine_root_probe, PathOperation,
    };
    let operation = PathOperation::DownloadArchive;
    let cancellation = CancellationToken::new();
    let prepared = with_unlocked_engine_root_probe(
        authority,
        destination,
        operation,
        &cancellation,
        |probe| prepare(staging_dir, probe),
    )?;
    let publication = with_engine_root_probe(
        authority,
        destination,
        operation,
        &cancellation,
        |authority, probe| {
            authority.place_catalog_tree(destination, resolved, staging_dir, prepared, probe)
        },
    )?;
    let verified = with_unlocked_engine_root_probe(
        authority,
        destination,
        operation,
        &cancellation,
        |probe| publication.verify(probe),
    )?;
    with_engine_root_probe(
        authority,
        destination,
        operation,
        &cancellation,
        |authority, probe| authority.confirm_catalog_publication(&verified, probe),
    )
}

/// Installs one speech catalog artefact (the speech helper, the recognizer or a voice) as the
/// directory `directory` of the app-owned speech root. The entry signature over URL and SHA-256 is
/// checked before the transfer; the archive is unpacked into a private staging directory beside
/// the target and published only complete, so a stopped or failed install leaves nothing behind.
/// `executable`, the helper's file name, gets its execute bit before publication.
#[allow(clippy::too_many_arguments)]
pub(crate) async fn install_speech_archive<R: tauri::Runtime>(
    progress_id: String,
    url: String,
    root: crate::infra::path_authority::PathRef,
    directory: String,
    executable: Option<String>,
    app: &tauri::AppHandle<R>,
    owner: &str,
    state: &AppState,
    job_id: String,
    integrity: ArtifactIntegrity,
) -> Result<(), Error> {
    install_speech_archive_runtime(
        progress_id,
        url,
        root,
        directory,
        executable,
        app,
        owner,
        state,
        job_id,
        integrity,
        production_integrity_validator(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn install_speech_archive_runtime<R: tauri::Runtime>(
    progress_id: String,
    url: String,
    root: crate::infra::path_authority::PathRef,
    directory: String,
    executable: Option<String>,
    app: &tauri::AppHandle<R>,
    owner: &str,
    state: &AppState,
    job_id: String,
    integrity: ArtifactIntegrity,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<(), Error> {
    let lease = state.operations.claim_download(
        &job_id,
        owner,
        "speech install",
        &progress_id,
        &progress_id,
        false,
        MAX_ACTIVE_DOWNLOADS,
    )?;
    let cancellation = lease.token();
    let commit_gate = lease.commit_gate();
    let app = app.clone();
    let state = state.clone();
    crate::infra::operations::run_native_operation(lease, "speech install", async move {
        let progress_lease = crate::progress::begin_progress_with_count(
            &state.progress_state,
            &app,
            progress_id.clone(),
            None,
        )?;
        let result = install_speech_archive_core(
            &progress_lease,
            &url,
            root,
            directory,
            executable,
            &app,
            &state,
            cancellation,
            commit_gate,
            &integrity,
            validate_integrity,
        )
        .await;
        match &result {
            Ok(()) => report_download_success(&state, &app, &progress_lease, &job_id),
            Err(error) => report_download_error(&state, &app, &progress_lease, &job_id, error),
        }
        result.map_err(log_and_sanitize_download_error)
    })
    .await
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn install_speech_archive_core<R: tauri::Runtime>(
    progress_lease: &ProgressLease,
    url: &str,
    root: crate::infra::path_authority::PathRef,
    directory: String,
    executable: Option<String>,
    app: &tauri::AppHandle<R>,
    state: &AppState,
    cancellation: CancellationToken,
    commit_gate: crate::infra::operations::OperationCommitGate,
    integrity: &ArtifactIntegrity,
    validate_integrity: ArtifactIntegrityValidator,
) -> Result<(), Error> {
    let authority = state.pgn_path_authority.clone();
    let leaf = std::ffi::OsString::from(directory);
    let (op, resolved) = crate::infra::blocking::BLOCKING_GATEWAY
        .spawn(move || {
            authority.with_paths(&[Place::Stored(&root)], |authority| {
                let operations = authority.download_operations(&root)?;
                let op = OpClass::from_operations(&operations)?;
                if op != OpClass::Speech {
                    return Err(Error::InvalidInput(
                        "a speech install needs the speech root".into(),
                    ));
                }
                let resolved = authority.resolve(
                    &root,
                    crate::infra::path_authority::PathOperation::DownloadArchive,
                    &[leaf],
                )?;
                Ok((op, resolved))
            })?
        })
        .await?;
    validate_integrity(op, url, integrity)?;
    if cancellation.is_cancelled() {
        return Err(Error::Cancellation);
    }
    let archive_target = resolved
        .target()
        .ok_or_else(|| Error::InvalidInput("speech install needs a target directory".into()))?
        .to_path_buf();
    let resolved = std::sync::Arc::new(resolved);
    let staging_resolved = resolved.clone();
    let diagnosed = AtomicBool::new(false);
    let digest = integrity.sha256.to_ascii_lowercase();
    let deadline = DownloadDeadline::for_download();
    let producer = prepare_archive_download(
        ArchiveDownloadRequest {
            op,
            url,
            transport: state.http_transport.as_ref(),
            token: None,
            total_size: None,
            deadline: &deadline,
            expected_sha256: Some(&integrity.sha256),
        },
        &archive_target,
        move |_prefix| staging_resolved.create_archive_staging(op.new_entry_access()),
        cancellation.clone(),
        |progress| {
            report_running_download_progress(
                state,
                app,
                progress_lease,
                progress * DOWNLOAD_PROGRESS_SHARE,
                &diagnosed,
                &cancellation,
            )
        },
        move |mut staging, _pin, token| {
            if token.is_cancelled() {
                return Err(Error::Cancellation);
            }
            if let Some(executable) = &executable {
                mark_staged_executable(&staging, std::ffi::OsStr::new(executable))?;
            }
            // The full digest travels with the tree: its name carries only a prefix.
            let mut record = staging
                .create_relative_regular(std::path::Path::new(crate::speech::store::DIGEST_FILE))?;
            std::io::Write::write_all(&mut record, digest.as_bytes())?;
            record.sync_all()?;
            drop(record);
            commit_gate.begin_commit()?;
            resolved.atomic_install_download_dir(&mut staging)
        },
    );
    await_staging_deadline(
        &deadline,
        &cancellation,
        "speech download deadline exceeded",
        producer,
    )
    .await
}

/// Gives the helper in a staged speech tree its execute bit. It is opened through the staging
/// directory without following links and must be a regular file, so an archive without the helper
/// is refused before anything is published.
fn mark_staged_executable(
    staging: &crate::infra::fs::OwnedStagingDir,
    executable: &std::ffi::OsStr,
) -> Result<(), Error> {
    let file = crate::infra::fs::open_regular_at(
        staging.directory()?,
        executable,
        crate::infra::fs::RegularFileAccess::ReadOnly,
    )
    .map_err(|_| Error::InvalidInput("the speech archive has no helper program".into()))?;
    #[cfg(unix)]
    {
        use rustix::fs::{fchmod, fstat, Mode};
        let stat = fstat(&file).map_err(|error| Error::from(std::io::Error::from(error)))?;
        let mode = (stat.st_mode as u32 & 0o7777) | 0o111;
        fchmod(
            &file,
            Mode::from_raw_mode(crate::infra::fs::raw_mode_from(mode)?),
        )
        .map_err(|error| Error::from(std::io::Error::from(error)))?;
    }
    // Windows runs any regular file it is asked to; there is no bit to set.
    #[cfg(not(unix))]
    drop(file);
    Ok(())
}
