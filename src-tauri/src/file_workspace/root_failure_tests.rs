use super::*;
use crate::error::{ErrorCategory, RootFailure};
use crate::infra::path_authority::{probe_listing_root_failure, SystemClock};

fn root_failure_fixture() -> (
    tempfile::TempDir,
    SharedPathAuthority,
    FileWorkspaceHandle,
    PathBuf,
) {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().join("workspace");
    fs::create_dir(&root).unwrap();
    let mut registry = PathAuthority::open_with_clock(
        directory.path().join("registry.json"),
        vec![],
        Arc::new(SystemClock),
        2,
    )
    .unwrap();
    let id = registry
        .migrate_legacy_os_path(
            root.clone().into_os_string(),
            "workspace",
            PathClass::PersistentCustomRoot,
            vec![PathOperation::ReadPgn, PathOperation::WritePgn],
        )
        .unwrap()
        .id;
    (
        directory,
        SharedPathAuthority::installed(registry),
        FileWorkspaceHandle::new(id),
        root,
    )
}

#[cfg(unix)]
#[tokio::test]
async fn listing_child_root_stream_failure_labels_the_command_and_preserves_registry() {
    use crate::infra::fs::{scoped_test_removal_injector, RemovalFaultPoint, RemovalInjector};
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct StreamPermission(Arc<AtomicUsize>);
    impl RemovalInjector for StreamPermission {
        fn inject(&self, point: RemovalFaultPoint) -> std::io::Result<Option<u64>> {
            if point == RemovalFaultPoint::BeforeDirOpen {
                self.0.fetch_add(1, Ordering::SeqCst);
                return Err(std::io::ErrorKind::PermissionDenied.into());
            }
            Ok(None)
        }
    }

    let (directory, registry, workspace, root) = root_failure_fixture();
    fs::write(root.join("known.pgn"), b"*").unwrap();
    collect_tree_for_test(&registry, &workspace, &CancellationToken::new()).unwrap();
    let before = fs::read(directory.path().join("registry.json")).unwrap();
    fs::write(root.join("new.pgn"), b"*").unwrap();
    let attempts = Arc::new(AtomicUsize::new(0));
    let _guard = scoped_test_removal_injector(Arc::new(StreamPermission(attempts.clone())));
    let result = list_file_workspace_core(
        &workspace,
        &registry,
        &Arc::default(),
        &pgn::PgnRepository::default(),
        &CancellationToken::new(),
    )
    .await;
    let error = result.unwrap_err();
    assert_eq!(error.category(), ErrorCategory::Permission);
    assert_eq!(error.root_failure(), Some(RootFailure::Permission));
    assert_eq!(
        attempts.load(Ordering::SeqCst),
        2,
        "the listing and the root probe must both reach the directory stream"
    );
    assert_eq!(
        fs::read(directory.path().join("registry.json")).unwrap(),
        before
    );
}

#[tokio::test]
async fn root_failure_files_failed_listing_cancels_at_probe_is_unlabelled() {
    use crate::infra::path_authority::{ListingRootFailureHookGuard, LISTING_ROOT_FAILURE_HOOKS};

    let (_directory, registry, workspace, root) = root_failure_fixture();
    fs::remove_dir(&root).unwrap();
    let token = CancellationToken::new();
    let cancel = token.clone();
    let _hook = ListingRootFailureHookGuard(workspace.path_ref().id.clone());
    LISTING_ROOT_FAILURE_HOOKS.arm(
        workspace.path_ref().id.clone(),
        Box::new(move |original| {
            assert!(
                matches!(original, Error::Io(error) if error.kind() == std::io::ErrorKind::NotFound)
            );
            assert_eq!(original.root_failure(), None);
            cancel.cancel();
        }),
    );
    let error = list_file_workspace_core(
        &workspace,
        &registry,
        &Arc::default(),
        &pgn::PgnRepository::default(),
        &token,
    )
    .await
    .unwrap_err();
    assert!(
        token.is_cancelled(),
        "the failed listing must reach its probe"
    );
    assert!(matches!(error, Error::Cancellation));
    assert_eq!(error.root_failure(), None);
}

#[tokio::test]
async fn root_failure_files_root_removed_or_replaced_before_listing_keeps_original_error() {
    for reason in [
        RootFailure::Missing,
        RootFailure::Changed,
        RootFailure::Unusable,
    ] {
        let (directory, registry, workspace, root) = root_failure_fixture();
        fs::rename(&root, directory.path().join("old-root")).unwrap();
        match reason {
            RootFailure::Missing => {}
            RootFailure::Changed => fs::create_dir(&root).unwrap(),
            RootFailure::Unusable => fs::write(&root, b"not a directory").unwrap(),
            _ => unreachable!(),
        }
        let original =
            collect_tree_for_test(&registry, &workspace, &CancellationToken::new()).unwrap_err();
        assert_eq!(original.root_failure(), None);
        if reason == RootFailure::Unusable {
            assert!(
                matches!(&original, Error::InvalidInput(message) if message == "root authority must be a directory")
            );
            assert_eq!(original.category(), ErrorCategory::InvalidInput);
            assert_eq!(
                original.to_string(),
                "Invalid input: root authority must be a directory"
            );
        }
        let error = list_file_workspace_core(
            &workspace,
            &registry,
            &Arc::default(),
            &pgn::PgnRepository::default(),
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.root_failure(), Some(reason));
        assert_eq!(error.category(), original.category());
        assert_eq!(error.to_string(), original.to_string());
        assert_eq!(error.diagnostic(), original.diagnostic());
        let before = serde_json::to_value(&original).unwrap();
        let after = serde_json::to_value(&error).unwrap();
        assert_eq!(after["category"], before["category"]);
        assert_eq!(after["message"], before["message"]);
        assert_eq!(after["rootFailure"], serde_json::to_value(reason).unwrap());
    }
}

#[tokio::test]
async fn root_failure_child_pgn_removed_or_replaced_between_walk_and_count_is_unlabelled() {
    for replace in [false, true] {
        let (directory, registry, workspace, root) = root_failure_fixture();
        fs::write(root.join("child.pgn"), b"*").unwrap();
        let saved = directory.path().join("old.pgn");
        ROOT_FAILURE_POST_WALK_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move || {
                fs::rename(root.join("child.pgn"), saved).unwrap();
                if replace {
                    fs::write(root.join("child.pgn"), b"*").unwrap();
                }
            }));
        });
        let error = list_file_workspace_core(
            &workspace,
            &registry,
            &Arc::default(),
            &pgn::PgnRepository::default(),
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.root_failure(), None, "{error:?}");
        assert_eq!(
            error.category(),
            if replace {
                ErrorCategory::Conflict
            } else {
                ErrorCategory::MissingResource
            }
        );
        assert_eq!(
            error.to_string(),
            if replace {
                "Conflict: path authority is unavailable because its object changed"
            } else {
                "I/O failure"
            }
        );
    }
}

#[tokio::test]
async fn root_failure_root_removed_or_replaced_during_files_listing_keeps_original_error() {
    for replace in [false, true] {
        let (directory, registry, workspace, root) = root_failure_fixture();
        fs::write(root.join("child.pgn"), b"*").unwrap();
        let saved = directory.path().join("old-root");
        ROOT_FAILURE_POST_WALK_HOOK.with(|slot| {
            *slot.borrow_mut() = Some(Box::new(move || {
                fs::rename(&root, saved).unwrap();
                if replace {
                    fs::create_dir(&root).unwrap();
                }
            }));
        });
        let error = list_file_workspace_core(
            &workspace,
            &registry,
            &Arc::default(),
            &pgn::PgnRepository::default(),
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(
            error.root_failure(),
            Some(if replace {
                RootFailure::Changed
            } else {
                RootFailure::Missing
            }),
            "{error:?}"
        );
        // The missing child is the original failure, even when the probe finds a changed root.
        assert_eq!(error.category(), ErrorCategory::MissingResource);
        assert_eq!(error.to_string(), "I/O failure");
    }
}

#[tokio::test]
async fn root_failure_files_listing_authority_poison_and_initialization_stay_unlabelled() {
    for poison in [false, true] {
        let (_directory, registry, workspace, _root) = root_failure_fixture();
        if poison {
            registry.poison();
        } else {
            registry.uninstall();
        }
        let error = list_file_workspace_core(
            &workspace,
            &registry,
            &Arc::default(),
            &pgn::PgnRepository::default(),
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.root_failure(), None);
        assert_eq!(
            error.to_string(),
            if poison {
                "Conflict: path authority lock was poisoned"
            } else {
                "Conflict: path authority is not initialized"
            }
        );
        let original = Error::InvalidInput("original child failure".into());
        let probed = probe_listing_root_failure(
            &registry,
            workspace.path_ref(),
            PathOperation::ReadPgn,
            original,
            &CancellationToken::new(),
        );
        assert_eq!(probed.root_failure(), None);
        assert_eq!(probed.to_string(), "Invalid input: original child failure");
    }
}

#[tokio::test]
async fn root_failure_files_bounds_keep_category_and_message() {
    for depth in [false, true] {
        let (_directory, registry, workspace, root) = root_failure_fixture();
        if depth {
            let mut child = root;
            for _ in 0..=MAX_WORKSPACE_LISTING_DEPTH {
                child = child.join("d");
                fs::create_dir(&child).unwrap();
            }
        } else {
            for index in 0..=MAX_DIRECTORY_LISTING_ENTRIES {
                fs::write(root.join(index.to_string()), b"").unwrap();
            }
        }
        let error = list_file_workspace_core(
            &workspace,
            &registry,
            &Arc::default(),
            &pgn::PgnRepository::default(),
            &CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert_eq!(error.root_failure(), Some(RootFailure::TooLarge));
        assert_eq!(error.category(), ErrorCategory::ResourceLimit);
        assert_eq!(
            error.to_string(),
            if depth {
                format!(
                    "Resource limit: workspace listing exceeded {MAX_WORKSPACE_LISTING_DEPTH} levels"
                )
            } else {
                format!(
                    "Resource limit: directory listing exceeded {MAX_DIRECTORY_LISTING_ENTRIES} entries"
                )
            }
        );
    }
}

#[test]
fn file_picker_registers_a_folder_replaced_at_the_same_path() {
    let (directory, registry, workspace, root) = root_failure_fixture();
    // The fixture already persisted this picker path.
    fs::rename(&root, directory.path().join("old-root")).unwrap();
    fs::create_dir(&root).unwrap();
    let picked = issue_file_workspace_blocking(&registry, root.clone()).unwrap();
    let again = issue_file_workspace_blocking(&registry, root).unwrap();
    assert_eq!(picked.handle, again.handle);
    assert_ne!(picked.handle, workspace);
    collect_tree_for_test(&registry, &picked.handle, &CancellationToken::new()).unwrap();
    let error = collect_tree_for_test(&registry, &workspace, &CancellationToken::new())
        .err()
        .unwrap();
    assert!(
        matches!(error.unlabelled(), Error::Conflict(_)),
        "{error:?}"
    );
}

#[cfg(unix)]
#[test]
fn root_failure_listing_child_stat_miss_is_omitted_without_a_root_failure() {
    let (_directory, registry, workspace, root) = root_failure_fixture();
    fs::write(root.join("child.pgn"), b"*").unwrap();
    fs::write(root.join("intact.pgn"), b"*").unwrap();
    collect_tree_for_test(&registry, &workspace, &CancellationToken::new()).unwrap();
    let child = root.join("child.pgn");
    crate::infra::fs::set_read_directory_pre_stat_hook(Some(Box::new(move |name| {
        if name == OsStr::new("child.pgn") {
            fs::remove_file(&child).unwrap();
        }
    })));
    let listing = collect_tree_for_test(&registry, &workspace, &CancellationToken::new());
    crate::infra::fs::set_read_directory_pre_stat_hook(None);
    let (listing, _) = listing.unwrap();
    assert!(listing.unread.is_empty());
    assert_eq!(listing.entries.len(), 1);
    assert_eq!(listing.entries[0].name, "intact");
}
