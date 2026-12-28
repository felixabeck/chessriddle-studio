//! The teardown that runs before the process may exit.

use std::time::Duration;

use crate::{
    engine::EngineSupervisor,
    error::Error,
    game::GameManager,
    infra::{blocking::BLOCKING_GATEWAY, operations::OperationRegistry},
    sound,
};

/// Whole-process budget for shutdown cleanup. Independent resources are reaped
/// concurrently; this remains a backstop for a teardown that never completes.
pub const SHUTDOWN_BUDGET: Duration = Duration::from_secs(15);

pub struct SoundServerLifecycle {
    pub shutdown: sound::SoundShutdownTx,
    pub join: tokio::sync::Mutex<Option<tauri::async_runtime::JoinHandle<()>>>,
}

impl SoundServerLifecycle {
    // One loopback sound route on every platform; setup publishes either a live lifecycle or a
    // disabled one, so this is constructed in production wherever the app starts.
    pub fn new(
        shutdown: Option<tokio::sync::oneshot::Sender<()>>,
        join: Option<tauri::async_runtime::JoinHandle<()>>,
    ) -> Self {
        Self {
            shutdown: sound::SoundShutdownTx(std::sync::Mutex::new(shutdown)),
            join: tokio::sync::Mutex::new(join),
        }
    }

    async fn shutdown_and_join(&self) -> Result<(), String> {
        let shutdown = self
            .shutdown
            .0
            .lock()
            .map_err(|_| "sound shutdown lock was poisoned".to_string())?
            .take();
        if let Some(shutdown) = shutdown {
            let _ = shutdown.send(());
            // `scripts/verify-app.mjs` asserts this line: it is the only externally
            // observable evidence that the signal was sent rather than the sender
            // merely dropped. `b663a122` moved this teardown inside the shutdown
            // budget and deleted the log with the block it replaced, while adding
            // the assertion for it, so the check has been failing ever since.
            log::info!("Sound server shutdown signalled");
        }
        let join = self.join.lock().await.take();
        if let Some(join) = join {
            join.await
                .map_err(|error| format!("sound server join failed: {error}"))?;
        }
        Ok(())
    }
}

/// Every teardown the process owns. Awaited before the event loop is allowed to
/// exit, because tao exits the process from inside `run()` — no `Drop` runs
/// afterwards and any child that was not reaped here is re-parented to init.
pub async fn shutdown_backend_with_attachments<F, L>(
    supervisor: &EngineSupervisor,
    games: &GameManager,
    sound: Option<&SoundServerLifecycle>,
    operations: &OperationRegistry,
    attachments: F,
    launch_reclaim: L,
    budget: Duration,
) -> bool
where
    F: std::future::Future<Output = Result<(), String>>,
    L: std::future::Future<Output = Result<(), String>>,
{
    log::info!("Shutdown requested: terminating engines and live games");
    let seal_failure = operations
        .seal_and_request_cancellation()
        .err()
        .map(|error| format!("native operation admission seal failed: {error}"));
    let operations_for_drain = operations.clone();
    let cleanup = async {
        let engines = supervisor.terminate_all();
        // Reserve half of the process-wide budget for the direct engine
        // fallback used when a game loop ignores its shutdown signal.
        let games = games.shutdown_all(budget / 2);
        let sound = async {
            if let Some(sound) = sound {
                sound.shutdown_and_join().await
            } else {
                Ok(())
            }
        };
        let native_operations =
            tokio::task::spawn_blocking(move || operations_for_drain.wait_for_drain(budget));
        let (engines, games, sound, attachments, native_operations) =
            tokio::join!(engines, games, sound, attachments, native_operations);
        let mut failures = seal_failure.into_iter().collect::<Vec<_>>();
        if let Err(error) = engines {
            failures.push(format!("engine teardown failed: {error}"));
        }
        if let Err(error) = games {
            failures.push(format!("game teardown failed: {error}"));
        }
        if let Err(error) = sound {
            failures.push(error);
        }
        if let Err(error) = attachments {
            failures.push(format!("engine attachment teardown failed: {error}"));
        }
        match native_operations {
            Ok(Ok(true)) => {}
            Ok(Ok(false)) => failures.push("native operation drain timed out".into()),
            Ok(Err(error)) => failures.push(format!("native operation drain failed: {error}")),
            Err(error) => failures.push(format!("native operation drain task failed: {error}")),
        }
        if let Err(error) = launch_reclaim.await {
            failures.push(format!("engine launch-root teardown failed: {error}"));
        }
        failures
    };
    match tokio::time::timeout(budget, cleanup).await {
        Ok(failures) if failures.is_empty() => {
            log::info!("Shutdown cleanup finished");
            true
        }
        Ok(failures) => {
            log::error!("Shutdown cleanup failed: {}", failures.join("; "));
            false
        }
        Err(_) => {
            log::error!(
                "Shutdown budget of {budget:?} elapsed with native operations {:?}",
                operations
                    .outstanding_diagnostics()
                    .unwrap_or_else(|error| vec![format!("diagnostics unavailable: {error}")])
            );
            false
        }
    }
}

/// One process-wide deadline includes the post-teardown durable catalog clear. A false,
/// timed-out or panicked teardown never invokes it. Cancel queued native access on every exit.
pub async fn shutdown_with_catalog_clear<T, C, F>(teardown: T, clear: F, budget: Duration) -> bool
where
    T: std::future::Future<Output = bool>,
    C: std::future::Future<Output = Result<(), Error>>,
    F: FnOnce(tokio_util::sync::CancellationToken) -> C,
{
    let cancellation = tokio_util::sync::CancellationToken::new();
    let _cancel_on_exit = cancellation.clone().drop_guard();
    let mut phase = "teardown";
    let cleanup = async {
        if !teardown.await {
            return false;
        }
        phase = "catalog install session clear";
        match clear(cancellation).await {
            Ok(()) => true,
            Err(error) => {
                log::error!(
                    "catalog install session clear failed: {}",
                    error.diagnostic()
                );
                false
            }
        }
    };
    match tokio::time::timeout(budget, cleanup).await {
        Ok(success) => success,
        Err(error) => {
            log::error!("shutdown {phase} exceeded {budget:?}: {error}");
            false
        }
    }
}

/// Production shutdown boundary shared by RunEvent and durable catalog integration tests.
pub async fn shutdown_with_catalog_authority<T>(
    teardown: T,
    authority: crate::infra::path_authority::SharedPathAuthority,
    budget: Duration,
) -> bool
where
    T: std::future::Future<Output = bool>,
{
    shutdown_with_catalog_clear(
        teardown,
        |cancellation| async move {
            BLOCKING_GATEWAY
                .spawn(move || {
                    authority.with_mut_cancellable(&cancellation, |authority| {
                        if cancellation.is_cancelled() {
                            return Err(Error::Cancellation);
                        }
                        authority.clear_catalog_session_use()
                    })??
                })
                .await
        },
        budget,
    )
    .await
}

pub async fn shutdown_engine_launch_root(
    authority: crate::infra::path_authority::SharedPathAuthority,
) -> Result<(), Error> {
    #[cfg(target_os = "macos")]
    {
        let report = BLOCKING_GATEWAY
            .spawn(move || {
                authority.with_mut(|authority| Ok(authority.engine_launch_root()?.reclaim()))?
            })
            .await?;
        for (leaf, error) in &report.failed {
            log::error!(
                "engine launch leaf reclaim failed at exit for key={} engine_id={} category={}",
                leaf.engine_key,
                leaf.engine_id,
                error.category()
            );
        }
        if report.failed.is_empty() {
            Ok(())
        } else {
            Err(Error::Conflict(format!(
                "{} engine launch leaves could not be reclaimed",
                report.failed.len()
            )))
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = authority;
        Ok(())
    }
}

pub async fn seal_and_drain_engine_image_issuances(
    authority: crate::infra::path_authority::SharedPathAuthority,
) -> Result<(), Error> {
    let authority_for_seal = authority.clone();
    let active_issuances = BLOCKING_GATEWAY
        .spawn(move || {
            authority_for_seal.with_mut(|authority| {
                authority.seal_engine_attachments();
                Ok::<_, Error>(authority.active_image_issuances())
            })?
        })
        .await?;
    active_issuances.wait_for_zero().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Barrier, Mutex};

    use super::*;
    use crate::{engine, game, workspace_commands};

    #[tokio::test]
    async fn catalog_install_shutdown_clear_runs_after_complete_success() {
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        let order = std::cell::RefCell::new(Vec::new());
        assert!(
            shutdown_with_catalog_clear(
                async {
                    let success = shutdown_backend_with_attachments(
                        &supervisor,
                        &games,
                        None,
                        &operations,
                        std::future::ready(Ok(())),
                        std::future::ready(Ok(())),
                        Duration::from_secs(1),
                    )
                    .await;
                    order.borrow_mut().push("teardown complete");
                    success
                },
                |_| async {
                    assert_eq!(*order.borrow(), vec!["teardown complete"]);
                    assert!(operations.prepare_download("sealed").is_err());
                    order.borrow_mut().push("clear complete");
                    Ok(())
                },
                Duration::from_secs(1)
            )
            .await
        );
        assert_eq!(*order.borrow(), vec!["teardown complete", "clear complete"]);
    }

    #[tokio::test]
    async fn catalog_install_shutdown_false_teardown_never_clears() {
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        assert!(
            !shutdown_with_catalog_clear(
                shutdown_backend_with_attachments(
                    &supervisor,
                    &games,
                    None,
                    &operations,
                    std::future::ready(Err("catalog teardown refusal".into())),
                    std::future::ready(Ok(())),
                    Duration::from_secs(1),
                ),
                |_| async { panic!("false teardown cannot clear markers") },
                Duration::from_secs(1)
            )
            .await
        );
    }

    #[tokio::test]
    async fn catalog_install_shutdown_pending_clear_is_bounded_and_cancels_access() {
        let token = std::cell::RefCell::new(None);
        let capture = crate::error::LogCaptureScope::start();
        let success = tokio::time::timeout(
            Duration::from_secs(1),
            shutdown_with_catalog_clear(
                std::future::ready(true),
                |cancellation| {
                    *token.borrow_mut() = Some(cancellation);
                    std::future::pending::<Result<(), Error>>()
                },
                Duration::from_millis(20),
            ),
        )
        .await
        .expect("pending clear cannot prevent exit");
        assert!(!success);
        assert!(token.borrow().as_ref().unwrap().is_cancelled());
        assert!(capture.records().iter().any(|record| {
            record
                .message
                .contains("catalog install session clear exceeded")
        }));
    }

    #[tokio::test]
    async fn catalog_install_shutdown_clear_failure_is_returned_and_logged() {
        let capture = crate::error::LogCaptureScope::start();
        assert!(
            !shutdown_with_catalog_clear(
                std::future::ready(true),
                |_| async { Err(Error::InvalidInput("catalog-clear-proof-failure".into())) },
                Duration::from_secs(1)
            )
            .await
        );
        assert!(capture
            .records()
            .iter()
            .any(|record| record.message.contains("catalog-clear-proof-failure")));
    }

    #[tokio::test]
    async fn catalog_install_shutdown_timed_out_or_panicked_teardown_never_clears() {
        assert!(
            !shutdown_with_catalog_clear(
                std::future::pending::<bool>(),
                |_| async { panic!("timed-out teardown cannot clear markers") },
                Duration::from_millis(20)
            )
            .await
        );
        let panic = tokio::spawn(shutdown_with_catalog_clear(
            async { panic!("catalog teardown panic") },
            |_| async { panic!("panicked teardown cannot clear markers") },
            Duration::from_secs(1),
        ))
        .await
        .unwrap_err();
        assert!(panic.is_panic());
    }

    #[tokio::test]
    async fn shutdown_with_nothing_running_is_a_no_op_and_repeatable() {
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        assert!(
            shutdown_backend_with_attachments(
                &supervisor,
                &games,
                None,
                &operations,
                std::future::ready(Ok(())),
                std::future::ready(Ok(())),
                Duration::from_secs(30),
            )
            .await
        );
        assert!(
            shutdown_backend_with_attachments(
                &supervisor,
                &games,
                None,
                &operations,
                std::future::ready(Ok(())),
                std::future::ready(Ok(())),
                Duration::from_secs(30),
            )
            .await
        );
    }

    #[tokio::test]
    async fn retained_cleanup_native_shutdown_reports_production_game_failure_within_budget() {
        let supervisor = Arc::new(EngineSupervisor::default());
        let games = Arc::new(GameManager::new());
        games
            .install_failed_production_cleanup_test_session(
                supervisor.clone(),
                "retained-native-shutdown",
            )
            .await;
        let operations = OperationRegistry::default();
        let result = tokio::time::timeout(
            SHUTDOWN_BUDGET,
            shutdown_backend_with_attachments(
                &supervisor,
                &games,
                None,
                &operations,
                std::future::ready(Ok(())),
                std::future::ready(Ok(())),
                SHUTDOWN_BUDGET,
            ),
        )
        .await
        .expect("retained failed game cannot extend process shutdown budget");
        assert!(
            !result,
            "native shutdown must report the production loop's retained failure after supervisor recovery"
        );
        let key =
            game::game_side_engine_key("retained-native-shutdown", 1, "white", "failed-shutdown")
                .unwrap();
        assert!(supervisor.get_exact(&key).is_none());
    }

    #[cfg(target_os = "macos")]
    #[tokio::test(flavor = "current_thread")]
    async fn shutdown_engine_launch_root_reclaims_released_leaves_and_reports_failure() {
        use crate::infra::path_authority::{EngineLaunchRoot, PathAuthority};

        let directory = tempfile::tempdir().unwrap();
        let root = EngineLaunchRoot::for_test(directory.path()).unwrap();
        let source = directory.path().join("source");
        std::fs::write(&source, b"released").unwrap();
        let mut leaf = root
            .reserve_leaves(1, "shutdown:success", "shutdown-engine")
            .unwrap()
            .pop()
            .unwrap();
        leaf.create_from(
            &std::fs::File::open(&source).unwrap(),
            crate::infra::path_authority::ENGINE_RESOURCE_LEAF_MODE,
            &|| false,
        )
        .unwrap();
        let leaf_path = leaf.path();
        drop(leaf);
        let authority = crate::infra::path_authority::SharedPathAuthority::installed(
            PathAuthority::open_with_launch_root(
                directory.path().join("registry.json"),
                Vec::new(),
                root.clone(),
            )
            .unwrap(),
        );
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        assert!(
            shutdown_backend_with_attachments(
                &supervisor,
                &games,
                None,
                &operations,
                std::future::ready(Ok::<(), String>(())),
                async move {
                    shutdown_engine_launch_root(authority)
                        .await
                        .map_err(|error| error.to_string())
                },
                Duration::from_secs(2),
            )
            .await
        );
        assert!(!leaf_path.exists());

        let failure_directory = tempfile::tempdir().unwrap();
        let failure_root = EngineLaunchRoot::for_test(failure_directory.path()).unwrap();
        let failure_source = failure_directory.path().join("source");
        std::fs::write(&failure_source, b"retained").unwrap();
        let mut failure_leaf = failure_root
            .reserve_leaves(1, "shutdown:failure", "shutdown-engine")
            .unwrap()
            .pop()
            .unwrap();
        failure_leaf
            .create_from(
                &std::fs::File::open(&failure_source).unwrap(),
                crate::infra::path_authority::ENGINE_RESOURCE_LEAF_MODE,
                &|| false,
            )
            .unwrap();
        drop(failure_leaf);
        let failure_authority = crate::infra::path_authority::SharedPathAuthority::installed(
            PathAuthority::open_with_launch_root(
                failure_directory.path().join("registry.json"),
                Vec::new(),
                failure_root,
            )
            .unwrap(),
        );
        crate::infra::fs::set_test_removal_injector(Some(Arc::new(
            crate::infra::fs::RemovalFault(crate::infra::fs::RemovalFaultPoint::BeforeTopOpen),
        )));
        let capture = crate::error::LogCaptureScope::start();
        let failed = shutdown_backend_with_attachments(
            &EngineSupervisor::default(),
            &GameManager::new(),
            None,
            &OperationRegistry::default(),
            std::future::ready(Ok::<(), String>(())),
            async move {
                shutdown_engine_launch_root(failure_authority)
                    .await
                    .map_err(|error| error.to_string())
            },
            Duration::from_secs(2),
        )
        .await;
        crate::infra::fs::set_test_removal_injector(None);
        assert!(!failed);
        assert!(capture
            .messages()
            .iter()
            .any(|message| message.contains("engine launch-root teardown failed")));
    }

    #[tokio::test]
    async fn shutdown_seals_cancels_and_drains_a_real_native_owned_tail() {
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        let read_ticket = operations.prepare_read("main").unwrap();
        let read = operations
            .claim_read(&read_ticket, "main", "shutdown read")
            .unwrap();
        let read_token = read.token();
        let accepted = operations.accept("shutdown tail").unwrap();
        let accepted_token = accepted.token();
        let (entered_tx, entered_rx) = tokio::sync::oneshot::channel();
        let (release_tx, release_rx) = tokio::sync::oneshot::channel();
        let caller = tokio::spawn(crate::infra::operations::run_native_operation(
            accepted,
            "shutdown tail",
            async move {
                let _ = entered_tx.send(());
                let _ = release_rx.await;
                Ok::<(), Error>(())
            },
        ));
        tokio::time::timeout(Duration::from_secs(1), entered_rx)
            .await
            .unwrap()
            .unwrap();
        caller.abort();
        let release = tokio::spawn(async move {
            accepted_token.cancelled().await;
            assert!(read_token.is_cancelled());
            drop(read);
            release_tx.send(()).unwrap();
        });

        assert!(
            shutdown_backend_with_attachments(
                &supervisor,
                &games,
                None,
                &operations,
                std::future::ready(Ok(())),
                std::future::ready(Ok(())),
                Duration::from_secs(2),
            )
            .await
        );
        tokio::time::timeout(Duration::from_secs(1), release)
            .await
            .unwrap()
            .unwrap();
        assert!(operations.accept("late mutation").is_err());
        assert!(operations.prepare_read("main").is_err());
        assert!(operations.wait_for_drain(Duration::ZERO).unwrap());
    }

    #[tokio::test]
    async fn shutdown_aggregates_attachment_failure_without_skipping_other_teardown() {
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        let (sound_shutdown, sound_signal) = tokio::sync::oneshot::channel();
        let sound_joined = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sound_joined_clone = sound_joined.clone();
        let sound_join = tauri::async_runtime::spawn(async move {
            let _ = sound_signal.await;
            sound_joined_clone.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let sound = SoundServerLifecycle::new(Some(sound_shutdown), Some(sound_join));
        assert!(
            !shutdown_backend_with_attachments(
                &supervisor,
                &games,
                Some(&sound),
                &operations,
                std::future::ready(Err("cleanup failed".into())),
                std::future::ready(Ok(())),
                Duration::from_secs(30),
            )
            .await
        );
        assert!(sound_joined.load(std::sync::atomic::Ordering::SeqCst));
    }

    #[tokio::test]
    async fn poisoned_operation_registry_does_not_skip_independent_shutdown_cleanup() {
        let supervisor = EngineSupervisor::default();
        let key = engine::EngineKey::new("shutdown".into(), "poisoned-registry".into()).unwrap();
        let (actor, _) = engine::EngineActor::recording_test_actor(&[]);
        supervisor
            .replace_handle(
                key.clone(),
                actor,
                "test-engine".into(),
                crate::infra::path_authority::PathRef {
                    id: "shutdown-test-engine".into(),
                },
            )
            .await
            .unwrap();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        operations.poison_for_test();
        let (sound_shutdown, sound_signal) = tokio::sync::oneshot::channel();
        let sound_joined = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let sound_joined_clone = Arc::clone(&sound_joined);
        let sound_join = tauri::async_runtime::spawn(async move {
            let _ = sound_signal.await;
            sound_joined_clone.store(true, std::sync::atomic::Ordering::SeqCst);
        });
        let sound = SoundServerLifecycle::new(Some(sound_shutdown), Some(sound_join));
        let attachments_ran = Arc::new(std::sync::atomic::AtomicBool::new(false));
        let attachments_ran_clone = Arc::clone(&attachments_ran);

        assert!(
            !shutdown_backend_with_attachments(
                &supervisor,
                &games,
                Some(&sound),
                &operations,
                async move {
                    attachments_ran_clone.store(true, std::sync::atomic::Ordering::SeqCst);
                    Ok(())
                },
                std::future::ready(Ok(())),
                Duration::from_secs(2),
            )
            .await
        );
        assert!(sound_joined.load(std::sync::atomic::Ordering::SeqCst));
        assert!(attachments_ran.load(std::sync::atomic::Ordering::SeqCst));
        assert!(supervisor.get_exact(&key).is_none());
    }

    #[tokio::test]
    async fn shutdown_timeout_still_runs_sound_teardown_when_attachments_are_pending() {
        let supervisor = EngineSupervisor::default();
        let games = GameManager::new();
        let operations = OperationRegistry::default();
        let (sound_shutdown, sound_signal) = tokio::sync::oneshot::channel();
        let (sound_seen_tx, sound_seen_rx) = tokio::sync::oneshot::channel();
        let sound_join = tauri::async_runtime::spawn(async move {
            if sound_signal.await.is_ok() {
                let _ = sound_seen_tx.send(());
            }
        });
        let sound = SoundServerLifecycle::new(Some(sound_shutdown), Some(sound_join));
        // Pending attachment forces the 5 ms timeout path; join/shutdown slots and the oneshot prove sound teardown without racing the budget.
        assert!(
            !shutdown_backend_with_attachments(
                &supervisor,
                &games,
                Some(&sound),
                &operations,
                std::future::pending::<Result<(), String>>(),
                std::future::ready(Ok(())),
                Duration::from_millis(5),
            )
            .await
        );
        assert!(
            sound.join.try_lock().unwrap().is_none(),
            "sound teardown took its join handle"
        );
        assert!(
            sound.shutdown.0.lock().unwrap().is_none(),
            "sound teardown took its shutdown sender"
        );
        assert_eq!(
            tokio::time::timeout(Duration::from_secs(10), sound_seen_rx).await,
            Ok(Ok(()))
        );
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn shutdown_drains_real_image_issue_before_seal_rejection_cleanup() {
        let directory = tempfile::tempdir().unwrap();
        let registry = directory.path().join("registry.json");
        let app_data = directory.path().join("app-data");
        let source = directory.path().join("source.png");
        let late_source = directory.path().join("late.png");
        let png = b"\x89PNG\r\n\x1a\n";
        std::fs::write(&source, png).unwrap();
        std::fs::write(&late_source, png).unwrap();
        let authority = crate::infra::path_authority::SharedPathAuthority::installed(
            crate::infra::path_authority::PathAuthority::open(registry, vec![]).unwrap(),
        );
        let entered = Arc::new(Barrier::new(2));
        let release = Arc::new(Barrier::new(2));
        *workspace_commands::IMAGE_ISSUANCE_TEST_GATE
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap() = Some(workspace_commands::ImageIssuanceTestGate {
            entered: entered.clone(),
            release: release.clone(),
        });
        let app = tauri::test::mock_app();
        let issuing_authority = authority.clone();
        let issuing_app = app.handle().clone();
        let issuing = tokio::spawn(workspace_commands::issue_engine_image_blocking_async(
            issuing_authority,
            issuing_app,
            source,
            Some(crate::infra::path_authority::AppDataDir::for_test(
                &app_data,
            )),
        ));
        // The production blocking issuer has acquired its RAII lease but has not copied bytes.
        entered.wait();

        let mut draining = tokio::spawn(seal_and_drain_engine_image_issuances(authority.clone()));
        tokio::time::timeout(Duration::from_secs(1), async {
            loop {
                if authority
                    .raw_for_test()
                    .lock()
                    .unwrap()
                    .as_ref()
                    .unwrap()
                    .engine_attachments_are_sealed()
                {
                    break;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .expect("shutdown seals while the real copy is paused");
        assert!(!app_data.join("engine-images").exists());

        assert!(
            tokio::time::timeout(Duration::from_millis(10), &mut draining)
                .await
                .is_err()
        );
        issuing.abort();
        assert!(issuing
            .await
            .expect_err("issuer awaiter must be cancelled")
            .is_cancelled());
        assert!(
            tokio::time::timeout(Duration::from_millis(10), &mut draining)
                .await
                .is_err(),
            "cancelling the async caller must not release the blocking issuance lease"
        );
        let refusal = workspace_commands::issue_engine_image_blocking_async(
            authority.clone(),
            app.handle().clone(),
            late_source,
            Some(crate::infra::path_authority::AppDataDir::for_test(
                &app_data,
            )),
        )
        .await
        .expect_err("new image work must refuse before opening or copying after seal");
        assert!(matches!(refusal, Error::Conflict(message) if message.contains("sealed")));
        assert!(!app_data.join("engine-images").exists());

        // Let the already-leased production issue finish. Registration now observes the seal,
        // and its real orphan-cleanup path must remove the copied UUID leaf before the drain ends.
        release.wait();
        draining.await.unwrap().unwrap();
        let image_dir = crate::infra::path_authority::ensure_app_owned_default_dir(
            &crate::infra::path_authority::AppDataDir::for_test(&app_data),
            crate::infra::path_authority::AppOwnedDefaultRoot::EngineImages,
        )
        .unwrap();
        assert_eq!(std::fs::read_dir(image_dir.path()).unwrap().count(), 0);
    }
}
