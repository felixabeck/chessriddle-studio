//! Removes the folders an engine or speech install was unpacking into when Studio was killed.
//!
//! Runs once at startup, only when this process holds the application-data instance lock, and
//! only in the active engine folder and the speech folder. `staging_folders` keeps running
//! installs out of it.

use tokio_util::sync::CancellationToken;

use crate::error::Error;
use crate::infra::blocking::BLOCKING_GATEWAY;
use crate::infra::path_authority::{
    open_existing_app_owned_default_dir, AppDataDir, AppOwnedDefaultRoot, FolderSwitchKind, Place,
    SharedPathAuthority,
};
use crate::infra::staging_folders::{sweep_leftovers, ARCHIVE_STAGING_PREFIX};
use crate::AppState;

const LABEL: &str = "sweep_archive_staging";
/// Room for a full listing and leftovers beside it, as in the database folder's sweep.
const MAX_ROOT_ENTRIES: usize = crate::infra::fs::MAX_DIRECTORY_LISTING_ENTRIES.saturating_mul(2);

/// Starts the sweep in the background. It is an accepted operation: shutdown cancels it and waits
/// for it. Without the application-data lock another process may be installing, so nothing runs.
pub(crate) fn start(
    app_data: Result<AppDataDir, Error>,
    state: &AppState,
    app_data_locked: bool,
) -> Option<tauri::async_runtime::JoinHandle<()>> {
    if !app_data_locked {
        return None;
    }
    match app_data {
        Ok(app_data) => Some(tauri::async_runtime::spawn(run(app_data, state.clone()))),
        Err(error) => {
            log::warn!("archive staging sweep skipped: {}", error.category());
            None
        }
    }
}

async fn run(app_data: AppDataDir, state: AppState) {
    // Before the operation is accepted: one that only waits would refuse a folder move.
    let engines_settled = match state
        .folder_switch
        .wait_for_migration(FolderSwitchKind::Engine, None)
        .await
    {
        Ok(()) => true,
        Err(error) => {
            log::warn!(
                "archive staging sweep leaves out the engine folder: {}",
                error.category()
            );
            false
        }
    };
    let lease = match state.operations.accept(LABEL) {
        Ok(lease) => lease,
        Err(error) => {
            log::warn!("archive staging sweep skipped: {}", error.category());
            return;
        }
    };
    let cancellation = lease.token();
    // The sweep logs what it could not remove, and the operation logs a panic.
    let _ = crate::infra::operations::run_native_operation(lease, LABEL, async move {
        BLOCKING_GATEWAY
            .spawn(move || {
                sweep_speech(&app_data, &cancellation);
                if engines_settled {
                    sweep_engines(&state.pgn_path_authority, &cancellation);
                }
                Ok(())
            })
            .await
    })
    .await;
}

fn sweep_speech(app_data: &AppDataDir, cancellation: &CancellationToken) {
    let speech = open_existing_app_owned_default_dir(app_data, AppOwnedDefaultRoot::Speech, true);
    match speech {
        Ok(Some(speech)) => sweep_root("speech", speech.descriptor(), cancellation),
        Ok(None) => {}
        Err(error) => log_unopened("speech", &error),
    }
}

fn sweep_engines(authority: &SharedPathAuthority, cancellation: &CancellationToken) {
    let opener = authority
        .with_paths(
            &[Place::ActiveRoot(FolderSwitchKind::Engine)],
            |authority| authority.engine_folder_for_sweep(),
        )
        .and_then(|result| result);
    let engines = match opener {
        // The authority's lock, which every command needs, is released here.
        Ok(Some(open)) => open(),
        Ok(None) => return,
        Err(error) => Err(error),
    };
    match engines {
        Ok(engines) => sweep_root("engine", &engines, cancellation),
        Err(error) => log_unopened("engine", &error),
    }
}

fn sweep_root(label: &str, root: &std::fs::File, cancellation: &CancellationToken) {
    let removed = sweep_leftovers(
        label,
        root,
        &[ARCHIVE_STAGING_PREFIX],
        MAX_ROOT_ENTRIES,
        cancellation,
    );
    if removed > 0 {
        log::info!("removed {removed} folder(s) of interrupted installs from the {label} folder");
    }
}

fn log_unopened(label: &str, error: &Error) {
    log::warn!(
        "archive staging sweep cannot open the {label} folder: {}",
        error.category()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::infra::fs::{NewEntryAccess, OwnedStagingDir};
    use crate::infra::path_authority::{ensure_app_owned_default_dir, PathAuthority};
    use std::path::{Path, PathBuf};

    struct Fixture {
        temp: tempfile::TempDir,
        engines: PathBuf,
        speech: PathBuf,
        state: AppState,
    }

    impl Fixture {
        fn new() -> Self {
            let temp = tempfile::tempdir().unwrap();
            let engines = temp.path().join("engines");
            std::fs::create_dir(&engines).unwrap();
            let mut authority =
                PathAuthority::open(temp.path().join("registry.json"), vec![]).unwrap();
            let root = authority
                .get_or_create_engine_root(&engines, "Engines", None)
                .unwrap();
            authority.set_active_engine_root(&root).unwrap();
            let state = AppState::default();
            state.pgn_path_authority.install(authority).unwrap();
            let speech = ensure_app_owned_default_dir(
                &AppDataDir::for_test(&temp.path().join("app")),
                AppOwnedDefaultRoot::Speech,
            )
            .unwrap()
            .path()
            .to_path_buf();
            Self {
                temp,
                engines,
                speech,
                state,
            }
        }

        fn app_data(&self) -> AppDataDir {
            AppDataDir::for_test(&self.temp.path().join("app"))
        }

        async fn run(&self) {
            start(Ok(self.app_data()), &self.state, true)
                .expect("the sweep starts")
                .await
                .unwrap();
        }
    }

    /// What a killed process leaves: the folder without anything that would remove it.
    fn leak(root: &Path) -> PathBuf {
        let folder = root.join(format!("{ARCHIVE_STAGING_PREFIX}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join("engine"), b"half unpacked").unwrap();
        folder
    }

    #[tokio::test]
    async fn a_start_removes_interrupted_installs_from_both_folders_and_nothing_else() {
        let fixture = Fixture::new();
        let mut kept = Vec::new();
        let mut running = Vec::new();
        let mut leaked = Vec::new();
        for root in [&fixture.engines, &fixture.speech] {
            leaked.push(leak(root));
            for name in [".archive", ".archive-notes", "stockfish"] {
                std::fs::create_dir(root.join(name)).unwrap();
                kept.push(root.join(name));
            }
            let parent = crate::infra::fs::open_parent_no_follow(&root.join("any")).unwrap();
            let install = OwnedStagingDir::create_in(
                &parent,
                ARCHIVE_STAGING_PREFIX,
                NewEntryAccess::Private,
            )
            .unwrap();
            kept.push(root.join(install.binding().1));
            running.push(install);
        }

        fixture.run().await;

        for folder in leaked {
            assert!(!folder.exists(), "{}", folder.display());
        }
        for folder in kept {
            assert!(folder.is_dir(), "{}", folder.display());
        }
    }

    #[tokio::test]
    async fn a_folder_move_or_a_lost_engine_folder_leaves_the_speech_sweep_working() {
        let fixture = Fixture::new();
        let engine = leak(&fixture.engines);
        let identity = crate::infra::path_authority::opened_file_identity(
            &crate::infra::fs::open_parent_no_follow(&fixture.engines.join("any")).unwrap(),
        )
        .unwrap();
        let moving = fixture
            .state
            .pgn_path_authority
            .with_mut(|authority| authority.quiesce_engine_root(identity))
            .unwrap();
        let speech = leak(&fixture.speech);
        fixture.run().await;
        assert!(engine.is_dir());
        assert!(!speech.exists());

        moving.lift();
        let away = fixture.temp.path().join("unplugged");
        std::fs::rename(&fixture.engines, &away).unwrap();
        let speech = leak(&fixture.speech);
        fixture.run().await;
        assert!(away.join(engine.file_name().unwrap()).is_dir());
        assert!(!speech.exists());
    }

    #[tokio::test]
    async fn nothing_runs_without_the_application_data_lock() {
        let fixture = Fixture::new();
        let leaked = [leak(&fixture.engines), leak(&fixture.speech)];
        assert!(start(Ok(fixture.app_data()), &fixture.state, false).is_none());
        assert!(leaked.iter().all(|folder| folder.is_dir()));
    }

    #[tokio::test]
    async fn the_speech_folder_is_swept_when_the_engine_migration_does_not_settle() {
        let fixture = Fixture::new();
        let engine = leak(&fixture.engines);
        let speech = leak(&fixture.speech);
        let _gate = fixture
            .state
            .folder_switch
            .raise_migration_gate(FolderSwitchKind::Engine, Default::default());
        fixture.state.folder_switch.cancel_migrations();
        fixture.run().await;
        assert!(engine.is_dir());
        assert!(!speech.exists());
    }

    #[tokio::test]
    async fn a_first_start_creates_no_folder() {
        let temp = tempfile::tempdir().unwrap();
        let app_data = temp.path().join("app");
        std::fs::create_dir(&app_data).unwrap();
        let state = AppState::default();
        state
            .pgn_path_authority
            .install(PathAuthority::open(temp.path().join("registry.json"), vec![]).unwrap())
            .unwrap();
        run(AppDataDir::for_test(&app_data), state).await;
        assert_eq!(std::fs::read_dir(&app_data).unwrap().count(), 0);
    }
}
